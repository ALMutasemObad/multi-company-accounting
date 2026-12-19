import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { JournalCreateInput } from "./manual-journal-service.js";

/**
 * ADR-076: a recurring journal template drafts one manual journal per due date,
 * when a user asks for it. The draft is an ordinary manual journal: it is posted
 * through PostingEngine, edited or cancelled on the manual journal path. The
 * template itself writes nothing to the ledger.
 */
export type RecurringJournalErrorReason =
  | "NOT_FOUND"
  | "DUPLICATE_NAME"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "INVALID_DATE"
  | "INVALID_LINE"
  | "INVALID_ACCOUNT"
  | "INVALID_COST_CENTER"
  | "UNBALANCED"
  | "NOT_DUE"
  | "NO_OPEN_PERIOD"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class RecurringJournalError extends Error {
  constructor(public readonly reason: RecurringJournalErrorReason) {
    super(reason);
  }
}

export type Frequency = "MONTHLY" | "QUARTERLY" | "YEARLY";
type Status = "ACTIVE" | "PAUSED" | "ENDED";

export type RecurringJournalLineInput = {
  accountId: bigint;
  costCenterId?: bigint | null | undefined;
  description?: string | null | undefined;
  debitAmount: string;
  creditAmount: string;
};

export type RecurringJournalInput = {
  name: string;
  description: string;
  frequency: Frequency;
  startDate: string;
  endDate?: string | null | undefined;
  lines: RecurringJournalLineInput[];
};

/** The port this service needs from manual journals: draft inside the caller's transaction. */
export type ManualJournalDraftPort = {
  createDraftInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: JournalCreateInput): Promise<{ id: bigint; documentNumber: string }>;
};

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const isoDay = /^\d{4}-\d{2}-\d{2}$/u;
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const day = (value: Date) => value.toISOString().slice(0, 10);
const months: Record<Frequency, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

/** The calendar day in the company's own time zone, as YYYY-MM-DD. */
export function companyToday(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const field = (name: string) => parts.find((part) => part.type === name)?.value;
  return `${field("year")}-${field("month")}-${field("day")}`;
}

/**
 * The due date of run number `index` (0 is the start date). Each date is counted from
 * the start date, so a template that starts on the 31st falls on the last day of
 * shorter months and returns to the 31st afterwards, with no drift.
 */
export function runDate(startDate: string, frequency: Frequency, index: number) {
  const [year, month, dayOfMonth] = startDate.split("-").map(Number) as [number, number, number];
  const monthIndex = month - 1 + index * months[frequency];
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(dayOfMonth, lastDay))).toISOString().slice(0, 10);
}

/** The next due date after `runCount` runs, or null when it passes the end date. */
export function nextDueDate(startDate: string, endDate: string | null, frequency: Frequency, runCount: number) {
  const next = runDate(startDate, frequency, runCount);
  return endDate !== null && next > endDate ? null : next;
}

const include = {
  lines: { orderBy: { lineNumber: "asc" as const } },
  runs: {
    orderBy: { runDate: "desc" as const },
    take: 24,
    include: { accountingDocument: { select: { id: true, documentNumber: true, status: true } } },
  },
} satisfies Prisma.RecurringJournalTemplateInclude;

type TemplateRecord = Prisma.RecurringJournalTemplateGetPayload<{ include: typeof include }>;

export class RecurringJournalService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly journals: ManualJournalDraftPort,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: Status | undefined; dueOnly?: boolean | undefined }) {
    const today = await this.today(this.prisma, context.companyId);
    const where: Prisma.RecurringJournalTemplateWhereInput = {
      companyId: context.companyId,
      ...(input.dueOnly ? { status: "ACTIVE", nextRunDate: { lte: asDate(today) } } : input.status ? { status: input.status } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.recurringJournalTemplate.findMany({
        where,
        include,
        orderBy: [{ status: "asc" }, { nextRunDate: "asc" }, { id: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.recurringJournalTemplate.count({ where }),
    ]);
    return { data: rows.map((row) => RecurringJournalService.json(row, today)), total };
  }

  async get(context: ActorContext, id: bigint) {
    const row = await this.prisma.recurringJournalTemplate.findFirst({ where: { id, companyId: context.companyId }, include });
    if (!row) throw new RecurringJournalError("NOT_FOUND");
    return RecurringJournalService.json(row, await this.today(this.prisma, context.companyId));
  }

  async create(context: ActorContext, input: RecurringJournalInput) {
    return this.uniqueName(() => this.prisma.$transaction(async (tx) => {
      const lines = await this.prepare(tx, context.companyId, input);
      const created = await tx.recurringJournalTemplate.create({
        data: {
          companyId: context.companyId,
          name: input.name.trim(),
          description: input.description.trim(),
          frequency: input.frequency,
          startDate: asDate(input.startDate),
          endDate: input.endDate ? asDate(input.endDate) : null,
          nextRunDate: asDate(input.startDate),
          createdById: context.userId,
        },
      });
      await tx.recurringJournalTemplateLine.createMany({ data: lines.map((line) => ({ ...line, companyId: context.companyId, templateId: created.id })) });
      await this.audit(tx, context, "RECURRING_JOURNAL_CREATED", created.id);
      return this.load(tx, context.companyId, created.id);
    }));
  }

  /** Lines, name, description and end date can change; the schedule only before the first run. */
  async update(context: ActorContext, id: bigint, version: number, input: RecurringJournalInput) {
    return this.uniqueName(() => this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status === "ENDED") throw new RecurringJournalError("INVALID_STATE");
      if (current.version !== version) throw new RecurringJournalError("VERSION_CONFLICT");
      if (current.runCount > 0 && (input.startDate !== day(current.startDate) || input.frequency !== current.frequency)) {
        throw new RecurringJournalError("INVALID_STATE");
      }
      const lines = await this.prepare(tx, context.companyId, input);
      const next = nextDueDate(input.startDate, input.endDate ?? null, input.frequency, current.runCount);
      await tx.recurringJournalTemplateLine.deleteMany({ where: { templateId: id, companyId: context.companyId } });
      await tx.recurringJournalTemplate.update({
        where: { id_companyId: { id, companyId: context.companyId } },
        data: {
          name: input.name.trim(),
          description: input.description.trim(),
          frequency: input.frequency,
          startDate: asDate(input.startDate),
          endDate: input.endDate ? asDate(input.endDate) : null,
          nextRunDate: next ? asDate(next) : null,
          ...(next ? {} : { status: "ENDED" }),
          version: { increment: 1 },
        },
      });
      await tx.recurringJournalTemplateLine.createMany({ data: lines.map((line) => ({ ...line, companyId: context.companyId, templateId: id })) });
      await this.audit(tx, context, "RECURRING_JOURNAL_UPDATED", id);
      return this.load(tx, context.companyId, id);
    }));
  }

  /** Template names are unique per company; a clash is a conflict, not a server error. */
  private async uniqueName<T>(work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new RecurringJournalError("DUPLICATE_NAME");
      throw error;
    }
  }

  pause(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["ACTIVE"], "PAUSED", "RECURRING_JOURNAL_PAUSED");
  }

  resume(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["PAUSED"], "ACTIVE", "RECURRING_JOURNAL_RESUMED");
  }

  end(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["ACTIVE", "PAUSED"], "ENDED", "RECURRING_JOURNAL_ENDED");
  }

  /**
   * Drafts the manual journal for the template's next due date, once that date has
   * arrived in the company's calendar, and moves the template to the following date.
   * One draft per template and due date; a cancelled draft is not redrafted.
   */
  generate(context: ActorContext, id: bigint, idempotencyKey: string) {
    return this.commands.execute(
      {
        context,
        operation: "GENERATE_RECURRING_JOURNAL",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ id: id.toString() }),
        errors: {
          mismatch: () => new RecurringJournalError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new RecurringJournalError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
      },
      async (tx) => {
        // Lock order: idempotency record, this template, then the manual journal's period, sequence and accounts.
        const current = await this.lock(tx, context.companyId, id);
        if (current.status !== "ACTIVE" || !current.nextRunDate) throw new RecurringJournalError("INVALID_STATE");
        const due = day(current.nextRunDate);
        if (due > await this.today(tx, context.companyId)) throw new RecurringJournalError("NOT_DUE");
        const period = await tx.fiscalPeriod.findFirst({
          where: { companyId: context.companyId, status: { not: "CLOSED" }, startDate: { lte: asDate(due) }, endDate: { gte: asDate(due) } },
          orderBy: { id: "asc" },
          select: { id: true },
        });
        if (!period) throw new RecurringJournalError("NO_OPEN_PERIOD");
        const template = await tx.recurringJournalTemplate.findUniqueOrThrow({
          where: { id_companyId: { id, companyId: context.companyId } },
          include: { lines: { orderBy: { lineNumber: "asc" } } },
        });
        const baseCurrencyId = (await tx.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { baseCurrencyId: true } })).baseCurrencyId;
        const description = `${template.description} — ${due}`;
        const draft = await this.journals.createDraftInTransaction(tx, context, {
          fiscalPeriodId: period.id,
          documentDate: due,
          description,
          entries: [{
            entryNumber: 1,
            entryDate: due,
            description,
            lines: template.lines.map((line) => ({
              lineNumber: line.lineNumber,
              accountId: line.accountId,
              costCenterId: line.costCenterId,
              description: line.description,
              currencyId: baseCurrencyId,
              exchangeRate: "1",
              debitAmount: line.debitAmount.toFixed(4),
              creditAmount: line.creditAmount.toFixed(4),
            })),
          }],
        });
        await tx.recurringJournalRun.create({
          data: { companyId: context.companyId, templateId: id, runDate: asDate(due), accountingDocumentId: draft.id, createdById: context.userId },
        });
        const runCount = current.runCount + 1;
        const next = nextDueDate(day(template.startDate), template.endDate ? day(template.endDate) : null, template.frequency, runCount);
        await tx.recurringJournalTemplate.update({
          where: { id_companyId: { id, companyId: context.companyId } },
          data: { runCount, nextRunDate: next ? asDate(next) : null, ...(next ? {} : { status: "ENDED" }), version: { increment: 1 } },
        });
        await this.audit(tx, context, "RECURRING_JOURNAL_GENERATED", id, { runDate: due, accountingDocumentId: draft.id.toString() });
        return { manualJournalId: draft.id.toString(), documentNumber: draft.documentNumber, template: await this.load(tx, context.companyId, id) };
      },
    );
  }

  private async transition(context: ActorContext, id: bigint, version: number, from: Status[], to: Status, action: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (!from.includes(current.status)) throw new RecurringJournalError("INVALID_STATE");
      if (current.version !== version) throw new RecurringJournalError("VERSION_CONFLICT");
      await tx.recurringJournalTemplate.update({
        where: { id_companyId: { id, companyId: context.companyId } },
        data: { status: to, version: { increment: 1 } },
      });
      await this.audit(tx, context, action, id);
      return this.load(tx, context.companyId, id);
    });
  }

  private async load(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const row = await tx.recurringJournalTemplate.findUniqueOrThrow({ where: { id_companyId: { id, companyId } }, include });
    return RecurringJournalService.json(row, await this.today(tx, companyId));
  }

  private async lock(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM recurring_journal_templates WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
    if (!rows[0]) throw new RecurringJournalError("NOT_FOUND");
    return tx.recurringJournalTemplate.findUniqueOrThrow({
      where: { id_companyId: { id, companyId } },
      select: { id: true, status: true, version: true, runCount: true, startDate: true, frequency: true, nextRunDate: true },
    });
  }

  private async today(tx: Prisma.TransactionClient | PrismaClient, companyId: bigint) {
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
    return companyToday(this.clock(), company.timezone);
  }

  private async prepare(tx: Prisma.TransactionClient, companyId: bigint, input: RecurringJournalInput) {
    if (!isoDay.test(input.startDate) || (input.endDate && (!isoDay.test(input.endDate) || input.endDate < input.startDate))) {
      throw new RecurringJournalError("INVALID_DATE");
    }
    if (!input.name.trim() || !input.description.trim()) throw new RecurringJournalError("INVALID_LINE");
    if (input.lines.length < 2 || input.lines.length > 200) throw new RecurringJournalError("INVALID_LINE");
    let debit = decimal(0);
    let credit = decimal(0);
    const lines = input.lines.map((line, index) => {
      const debitAmount = decimal(line.debitAmount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      const creditAmount = decimal(line.creditAmount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      if (debitAmount.lt(0) || creditAmount.lt(0) || debitAmount.gt(0) === creditAmount.gt(0)) throw new RecurringJournalError("INVALID_LINE");
      debit = debit.add(debitAmount);
      credit = credit.add(creditAmount);
      return {
        lineNumber: index + 1,
        accountId: line.accountId,
        costCenterId: line.costCenterId ?? null,
        description: line.description?.trim() || null,
        debitAmount,
        creditAmount,
      };
    });
    if (!debit.eq(credit)) throw new RecurringJournalError("UNBALANCED");
    const accountIds = [...new Set(lines.map((line) => line.accountId))];
    const accounts = await tx.account.count({ where: { companyId, id: { in: accountIds }, isActive: true, allowsPosting: true } });
    if (accounts !== accountIds.length) throw new RecurringJournalError("INVALID_ACCOUNT");
    const costCenterIds = [...new Set(lines.flatMap((line) => line.costCenterId ? [line.costCenterId] : []))];
    if (costCenterIds.length && (await tx.costCenter.count({ where: { companyId, id: { in: costCenterIds }, isActive: true } })) !== costCenterIds.length) {
      throw new RecurringJournalError("INVALID_COST_CENTER");
    }
    return lines;
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details?: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "RECURRING_JOURNAL",
        entityId: id.toString(),
        ...(details === undefined ? {} : { details }),
      },
    });
  }

  static json(row: TemplateRecord, today: string) {
    const next = row.nextRunDate ? day(row.nextRunDate) : null;
    return {
      id: row.id.toString(),
      name: row.name,
      description: row.description,
      frequency: row.frequency,
      startDate: day(row.startDate),
      endDate: row.endDate ? day(row.endDate) : null,
      nextRunDate: next,
      due: row.status === "ACTIVE" && next !== null && next <= today,
      runCount: row.runCount,
      status: row.status,
      version: row.version,
      total: row.lines.reduce((sum, line) => sum.add(line.debitAmount), decimal(0)).toFixed(4),
      lines: row.lines.map((line) => ({
        lineNumber: line.lineNumber,
        accountId: line.accountId.toString(),
        costCenterId: line.costCenterId?.toString() ?? null,
        description: line.description,
        debitAmount: line.debitAmount.toFixed(4),
        creditAmount: line.creditAmount.toFixed(4),
      })),
      runs: row.runs.map((run) => ({
        runDate: day(run.runDate),
        manualJournalId: run.accountingDocument.id.toString(),
        documentNumber: run.accountingDocument.documentNumber,
        status: run.accountingDocument.status,
      })),
    };
  }
}
