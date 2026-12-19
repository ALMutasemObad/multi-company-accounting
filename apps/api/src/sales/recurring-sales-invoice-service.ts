import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { companyToday, nextDueDate, type Frequency } from "../journals/recurring-journal-service.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { SalesInvoiceInput } from "./sales-invoice-ports.js";

/**
 * ADR-079: a recurring sales invoice template drafts one sales invoice per due date,
 * when a user asks for it. The draft is an ordinary sales invoice: it is checked,
 * numbered, edited, posted through PostingEngine and cancelled on the sales invoice
 * path. The template itself writes nothing to the ledger or the receivables.
 */
export type RecurringSalesInvoiceErrorReason =
  | "NOT_FOUND"
  | "DUPLICATE_NAME"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "INVALID_DATE"
  | "INVALID_LINE"
  | "NOT_DUE"
  | "NO_OPEN_PERIOD"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class RecurringSalesInvoiceError extends Error {
  constructor(public readonly reason: RecurringSalesInvoiceErrorReason) {
    super(reason);
  }
}

type Status = "ACTIVE" | "PAUSED" | "ENDED";

export type RecurringSalesInvoiceLineInput = {
  description: string;
  quantity: string;
  unitPrice: string;
  discountAmount?: string | undefined;
  revenueAccountId: bigint;
  costCenterId?: bigint | null | undefined;
  taxRateId?: bigint | null | undefined;
};

export type RecurringSalesInvoiceInput = {
  name: string;
  customerId: bigint;
  description: string;
  notes?: string | null | undefined;
  dueDays: number;
  frequency: Frequency;
  startDate: string;
  endDate?: string | null | undefined;
  lines: RecurringSalesInvoiceLineInput[];
};

/** The port this service needs from sales invoices: check and draft inside the caller's transaction. */
export type SalesInvoiceRecurringDraftPort = {
  validateRecurringDraft(tx: Prisma.TransactionClient, companyId: bigint, input: SalesInvoiceInput): Promise<void>;
  createRecurringDraft(tx: Prisma.TransactionClient, context: ActorContext, input: SalesInvoiceInput): Promise<{ id: bigint; documentNumber: string }>;
};

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const isoDay = /^\d{4}-\d{2}-\d{2}$/u;
const amount = /^\d{1,15}(\.\d{1,4})?$/u;
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const day = (value: Date) => value.toISOString().slice(0, 10);
const addDays = (value: string, days: number) => day(new Date(asDate(value).getTime() + days * 86_400_000));

const include = {
  customer: { select: { id: true, code: true, nameAr: true } },
  lines: { orderBy: { lineNumber: "asc" as const } },
  runs: {
    orderBy: { runDate: "desc" as const },
    take: 24,
    include: { salesInvoice: { select: { id: true, total: true, accountingDocument: { select: { documentNumber: true, status: true } } } } },
  },
} satisfies Prisma.RecurringSalesInvoiceTemplateInclude;

type TemplateRecord = Prisma.RecurringSalesInvoiceTemplateGetPayload<{ include: typeof include }>;
type PreparedLine = {
  lineNumber: number;
  description: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  revenueAccountId: bigint;
  costCenterId: bigint | null;
  taxRateId: bigint | null;
};

export class RecurringSalesInvoiceService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly invoices: SalesInvoiceRecurringDraftPort,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: Status | undefined; dueOnly?: boolean | undefined; customerId?: bigint | undefined }) {
    const today = await this.today(this.prisma, context.companyId);
    const where: Prisma.RecurringSalesInvoiceTemplateWhereInput = {
      companyId: context.companyId,
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.dueOnly ? { status: "ACTIVE", nextRunDate: { lte: asDate(today) } } : input.status ? { status: input.status } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.recurringSalesInvoiceTemplate.findMany({
        where,
        include,
        orderBy: [{ status: "asc" }, { nextRunDate: "asc" }, { id: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.recurringSalesInvoiceTemplate.count({ where }),
    ]);
    return { data: rows.map((row) => RecurringSalesInvoiceService.json(row, today)), total };
  }

  async get(context: ActorContext, id: bigint) {
    const row = await this.prisma.recurringSalesInvoiceTemplate.findFirst({ where: { id, companyId: context.companyId }, include });
    if (!row) throw new RecurringSalesInvoiceError("NOT_FOUND");
    return RecurringSalesInvoiceService.json(row, await this.today(this.prisma, context.companyId));
  }

  async create(context: ActorContext, input: RecurringSalesInvoiceInput) {
    return this.uniqueName(() => this.prisma.$transaction(async (tx) => {
      const lines = await this.prepare(tx, context.companyId, input);
      const created = await tx.recurringSalesInvoiceTemplate.create({
        data: {
          companyId: context.companyId,
          name: input.name.trim(),
          customerId: input.customerId,
          description: input.description.trim(),
          notes: input.notes?.trim() || null,
          dueDays: input.dueDays,
          frequency: input.frequency,
          startDate: asDate(input.startDate),
          endDate: input.endDate ? asDate(input.endDate) : null,
          nextRunDate: asDate(input.startDate),
          createdById: context.userId,
        },
      });
      await tx.recurringSalesInvoiceTemplateLine.createMany({ data: lines.map((line) => ({ ...line, companyId: context.companyId, templateId: created.id })) });
      await this.audit(tx, context, "RECURRING_SALES_INVOICE_CREATED", created.id);
      return this.load(tx, context.companyId, created.id);
    }));
  }

  /** Lines, customer, terms and end date can change; the schedule only before the first run. */
  async update(context: ActorContext, id: bigint, version: number, input: RecurringSalesInvoiceInput) {
    return this.uniqueName(() => this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status === "ENDED") throw new RecurringSalesInvoiceError("INVALID_STATE");
      if (current.version !== version) throw new RecurringSalesInvoiceError("VERSION_CONFLICT");
      if (current.runCount > 0 && (input.startDate !== day(current.startDate) || input.frequency !== current.frequency)) {
        throw new RecurringSalesInvoiceError("INVALID_STATE");
      }
      const lines = await this.prepare(tx, context.companyId, input);
      const next = nextDueDate(input.startDate, input.endDate ?? null, input.frequency, current.runCount);
      await tx.recurringSalesInvoiceTemplateLine.deleteMany({ where: { templateId: id, companyId: context.companyId } });
      await tx.recurringSalesInvoiceTemplate.update({
        where: { id_companyId: { id, companyId: context.companyId } },
        data: {
          name: input.name.trim(),
          customerId: input.customerId,
          description: input.description.trim(),
          notes: input.notes?.trim() || null,
          dueDays: input.dueDays,
          frequency: input.frequency,
          startDate: asDate(input.startDate),
          endDate: input.endDate ? asDate(input.endDate) : null,
          nextRunDate: next ? asDate(next) : null,
          ...(next ? {} : { status: "ENDED" }),
          version: { increment: 1 },
        },
      });
      await tx.recurringSalesInvoiceTemplateLine.createMany({ data: lines.map((line) => ({ ...line, companyId: context.companyId, templateId: id })) });
      await this.audit(tx, context, "RECURRING_SALES_INVOICE_UPDATED", id);
      return this.load(tx, context.companyId, id);
    }));
  }

  pause(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["ACTIVE"], "PAUSED", "RECURRING_SALES_INVOICE_PAUSED");
  }

  resume(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["PAUSED"], "ACTIVE", "RECURRING_SALES_INVOICE_RESUMED");
  }

  end(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["ACTIVE", "PAUSED"], "ENDED", "RECURRING_SALES_INVOICE_ENDED");
  }

  /**
   * Drafts the sales invoice for the template's next due date, once that date has
   * arrived in the company's calendar, and moves the template to the following date.
   * One draft per template and due date; a cancelled draft is not redrafted.
   */
  generate(context: ActorContext, id: bigint, idempotencyKey: string) {
    return this.commands.execute(
      {
        context,
        operation: "GENERATE_RECURRING_SALES_INVOICE",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ id: id.toString() }),
        errors: {
          mismatch: () => new RecurringSalesInvoiceError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new RecurringSalesInvoiceError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
      },
      async (tx) => {
        // Lock order: idempotency record, this template, then the sales invoice draft's sequence and revenue accounts.
        const current = await this.lock(tx, context.companyId, id);
        if (current.status !== "ACTIVE" || !current.nextRunDate) throw new RecurringSalesInvoiceError("INVALID_STATE");
        const due = day(current.nextRunDate);
        if (due > await this.today(tx, context.companyId)) throw new RecurringSalesInvoiceError("NOT_DUE");
        const period = await tx.fiscalPeriod.findFirst({
          where: { companyId: context.companyId, status: { not: "CLOSED" }, startDate: { lte: asDate(due) }, endDate: { gte: asDate(due) } },
          orderBy: { id: "asc" },
          select: { id: true },
        });
        if (!period) throw new RecurringSalesInvoiceError("NO_OPEN_PERIOD");
        const template = await tx.recurringSalesInvoiceTemplate.findUniqueOrThrow({
          where: { id_companyId: { id, companyId: context.companyId } },
          include: { lines: { orderBy: { lineNumber: "asc" } } },
        });
        const input = await this.invoiceInput(tx, context.companyId, {
          customerId: template.customerId,
          description: `${template.description} — ${due}`,
          notes: template.notes,
          dueDays: template.dueDays,
          documentDate: due,
          fiscalPeriodId: period.id,
          lines: template.lines,
        });
        const draft = await this.invoices.createRecurringDraft(tx, context, input);
        await tx.recurringSalesInvoiceRun.create({
          data: { companyId: context.companyId, templateId: id, runDate: asDate(due), salesInvoiceId: draft.id, createdById: context.userId },
        });
        const runCount = current.runCount + 1;
        const next = nextDueDate(day(template.startDate), template.endDate ? day(template.endDate) : null, template.frequency, runCount);
        await tx.recurringSalesInvoiceTemplate.update({
          where: { id_companyId: { id, companyId: context.companyId } },
          data: { runCount, nextRunDate: next ? asDate(next) : null, ...(next ? {} : { status: "ENDED" }), version: { increment: 1 } },
        });
        await this.audit(tx, context, "RECURRING_SALES_INVOICE_GENERATED", id, { runDate: due, salesInvoiceId: draft.id.toString() });
        return { salesInvoiceId: draft.id.toString(), documentNumber: draft.documentNumber, template: await this.load(tx, context.companyId, id) };
      },
    );
  }

  private async transition(context: ActorContext, id: bigint, version: number, from: Status[], to: Status, action: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (!from.includes(current.status)) throw new RecurringSalesInvoiceError("INVALID_STATE");
      if (current.version !== version) throw new RecurringSalesInvoiceError("VERSION_CONFLICT");
      await tx.recurringSalesInvoiceTemplate.update({
        where: { id_companyId: { id, companyId: context.companyId } },
        data: { status: to, version: { increment: 1 } },
      });
      await this.audit(tx, context, action, id);
      return this.load(tx, context.companyId, id);
    });
  }

  /** Template names are unique per company; a clash is a conflict, not a server error. */
  private async uniqueName<T>(work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new RecurringSalesInvoiceError("DUPLICATE_NAME");
      throw error;
    }
  }

  /** The template's invoice, in the company's base currency, as the sales invoice path takes it. */
  private async invoiceInput(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    value: {
      customerId: bigint;
      description: string;
      notes: string | null;
      dueDays: number;
      documentDate: string;
      fiscalPeriodId: bigint;
      lines: Array<Omit<PreparedLine, "lineNumber"> & { lineNumber?: number }>;
    },
  ): Promise<SalesInvoiceInput> {
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { baseCurrencyId: true } });
    return {
      documentType: "SALES_INVOICE",
      fiscalPeriodId: value.fiscalPeriodId,
      documentDate: value.documentDate,
      dueDate: addDays(value.documentDate, value.dueDays),
      description: value.description,
      customerId: value.customerId,
      warehouseId: null,
      sourceInvoiceId: null,
      currencyId: company.baseCurrencyId,
      exchangeRate: "1",
      customerAddress: null,
      notes: value.notes,
      lines: value.lines.map((line) => ({
        inventoryItemId: null,
        description: line.description,
        quantity: line.quantity.toFixed(4),
        unitPrice: line.unitPrice.toFixed(4),
        discountAmount: line.discountAmount.toFixed(4),
        revenueAccountId: line.revenueAccountId,
        costCenterId: line.costCenterId,
        taxRateId: line.taxRateId,
      })),
    };
  }

  private async load(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const row = await tx.recurringSalesInvoiceTemplate.findUniqueOrThrow({ where: { id_companyId: { id, companyId } }, include });
    return RecurringSalesInvoiceService.json(row, await this.today(tx, companyId));
  }

  private async lock(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM recurring_sales_invoice_templates WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
    if (!rows[0]) throw new RecurringSalesInvoiceError("NOT_FOUND");
    return tx.recurringSalesInvoiceTemplate.findUniqueOrThrow({
      where: { id_companyId: { id, companyId } },
      select: { id: true, status: true, version: true, runCount: true, startDate: true, frequency: true, nextRunDate: true },
    });
  }

  private async today(tx: Prisma.TransactionClient | PrismaClient, companyId: bigint) {
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
    return companyToday(this.clock(), company.timezone);
  }

  /**
   * Checks dates and amounts here, then the customer, accounts, cost centers and tax
   * rates through the sales invoice path, so a template saves only what would draft.
   */
  private async prepare(tx: Prisma.TransactionClient, companyId: bigint, input: RecurringSalesInvoiceInput): Promise<PreparedLine[]> {
    if (!isoDay.test(input.startDate) || (input.endDate && (!isoDay.test(input.endDate) || input.endDate < input.startDate))) {
      throw new RecurringSalesInvoiceError("INVALID_DATE");
    }
    if (!Number.isInteger(input.dueDays) || input.dueDays < 0 || input.dueDays > 365) throw new RecurringSalesInvoiceError("INVALID_DATE");
    if (!input.name.trim() || !input.description.trim()) throw new RecurringSalesInvoiceError("INVALID_LINE");
    if (input.lines.length < 1 || input.lines.length > 200) throw new RecurringSalesInvoiceError("INVALID_LINE");
    const lines = input.lines.map((line, index): PreparedLine => {
      const discount = line.discountAmount ?? "0";
      if (!line.description.trim() || ![line.quantity, line.unitPrice, discount].every((value) => amount.test(value))) {
        throw new RecurringSalesInvoiceError("INVALID_LINE");
      }
      const quantity = decimal(line.quantity);
      const unitPrice = decimal(line.unitPrice);
      const discountAmount = decimal(discount);
      if (quantity.lte(0) || discountAmount.gt(quantity.mul(unitPrice))) throw new RecurringSalesInvoiceError("INVALID_LINE");
      return {
        lineNumber: index + 1,
        description: line.description.trim(),
        quantity,
        unitPrice,
        discountAmount,
        revenueAccountId: line.revenueAccountId,
        costCenterId: line.costCenterId ?? null,
        taxRateId: line.taxRateId ?? null,
      };
    });
    const period = await tx.fiscalPeriod.findFirst({ where: { companyId }, orderBy: { id: "asc" }, select: { id: true } });
    await this.invoices.validateRecurringDraft(tx, companyId, await this.invoiceInput(tx, companyId, {
      customerId: input.customerId,
      description: input.description.trim(),
      notes: input.notes?.trim() || null,
      dueDays: input.dueDays,
      documentDate: input.startDate,
      fiscalPeriodId: period?.id ?? 0n,
      lines,
    }));
    return lines;
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details?: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "RECURRING_SALES_INVOICE",
        entityId: id.toString(),
        ...(details === undefined ? {} : { details }),
      },
    });
  }

  static json(row: TemplateRecord, today: string) {
    const next = row.nextRunDate ? day(row.nextRunDate) : null;
    const subtotal = row.lines.reduce((sum, line) => sum.add(line.quantity.mul(line.unitPrice).sub(line.discountAmount)), decimal(0));
    return {
      id: row.id.toString(),
      name: row.name,
      customer: { id: row.customer.id.toString(), code: row.customer.code, nameAr: row.customer.nameAr },
      description: row.description,
      notes: row.notes,
      dueDays: row.dueDays,
      frequency: row.frequency,
      startDate: day(row.startDate),
      endDate: row.endDate ? day(row.endDate) : null,
      nextRunDate: next,
      due: row.status === "ACTIVE" && next !== null && next <= today,
      runCount: row.runCount,
      status: row.status,
      version: row.version,
      subtotal: subtotal.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4),
      lines: row.lines.map((line) => ({
        lineNumber: line.lineNumber,
        description: line.description,
        quantity: line.quantity.toFixed(4),
        unitPrice: line.unitPrice.toFixed(4),
        discountAmount: line.discountAmount.toFixed(4),
        revenueAccountId: line.revenueAccountId.toString(),
        costCenterId: line.costCenterId?.toString() ?? null,
        taxRateId: line.taxRateId?.toString() ?? null,
      })),
      runs: row.runs.map((run) => ({
        runDate: day(run.runDate),
        salesInvoiceId: run.salesInvoice.id.toString(),
        documentNumber: run.salesInvoice.accountingDocument.documentNumber,
        status: run.salesInvoice.accountingDocument.status,
        total: run.salesInvoice.total.toFixed(4),
      })),
    };
  }
}
