import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { logEvent } from "../operations/logger.js";
import type { OutboxAppender } from "../outbox/outbox.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { tableToPdf } from "../reports/financial-statement-exporter.js";
import type { CollectionFollowUpService } from "./collection-follow-up-service.js";
import {
  PermanentReminderDeliveryError,
  type CollectionReminderMailer,
} from "./collection-reminder-mailer.js";
import {
  defaultBodyTemplate,
  defaultSubjectTemplate,
  formatAmount,
  renderReminder,
  reminderPlaceholders,
  unknownPlaceholders,
  type ReminderValues,
  type StatementLine,
} from "./collection-reminder-template.js";

/**
 * ADR-140: scheduled collection reminders. A reminder is queued with an outbox
 * event in one transaction and emailed afterwards by the outbox handler, outside
 * any transaction. Nothing here posts or changes receivables.
 */
export const COLLECTION_REMINDER_QUEUED = "CollectionReminderQueued";
export const COLLECTION_REMINDER_AGGREGATE = "CollectionReminder";

export type CollectionReminderErrorReason =
  | "CUSTOMER_NOT_FOUND"
  | "CUSTOMER_HAS_NO_EMAIL"
  | "CUSTOMER_OPTED_OUT"
  | "CUSTOMER_NOT_OVERDUE"
  | "ALREADY_REMINDED_TODAY"
  | "CUSTOMER_ALREADY_OPTED_OUT"
  | "CUSTOMER_NOT_OPTED_OUT"
  | "VERSION_CONFLICT"
  | "TEMPLATE_PLACEHOLDER_UNKNOWN"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class CollectionReminderError extends Error {
  constructor(public readonly reason: CollectionReminderErrorReason, public readonly details?: Record<string, unknown>) {
    super(reason);
  }
}

/** The whole-company receivables aging (ADR-140 reads it with no user branch scope). */
export type CompanyAgingReader = (
  companyId: bigint,
  input: { asOf: string; customerId?: bigint | undefined },
) => Promise<{
  baseCurrency: { code: string };
  data: {
    customerId: string;
    customerCode: string;
    customerName: string;
    current: string;
    total: string;
    invoices: { id: string; documentNumber: string; documentDate: string; dueDate: string; total: string; outstanding: string; ageDays: number }[];
  }[];
}>;

export type ReminderPolicyInput = {
  version: number;
  enabled: boolean;
  firstReminderDays: number;
  repeatEveryDays: number;
  minPastDueAmount?: string | null | undefined;
  pauseWhilePromised: boolean;
  sendHour: number;
  subjectTemplate: string;
  bodyTemplate: string;
  replyToEmail?: string | null | undefined;
};

type ReminderStatus = "QUEUED" | "SENT" | "SIMULATED" | "SKIPPED" | "FAILED";
type OverviewRow = Awaited<ReturnType<CollectionFollowUpService["summarize"]>>["data"][number];

const DAY_MS = 86_400_000;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDate = (value: Date) => value.toISOString().slice(0, 10);
const addDays = (value: string, days: number) => isoDate(new Date(day(value).getTime() + days * DAY_MS));

/** The company's calendar date and hour now, from its IANA time zone (UTC if the zone is unknown). */
export function companyClock(timezone: string, now: Date): { date: string; hour: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  }
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "00";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, hour: Number(part("hour")) % 24 };
}

const policySelect = {
  enabled: true,
  firstReminderDays: true,
  repeatEveryDays: true,
  minPastDueAmount: true,
  pauseWhilePromised: true,
  sendHour: true,
  subjectTemplate: true,
  bodyTemplate: true,
  replyToEmail: true,
  lastRunOn: true,
  version: true,
  updatedAt: true,
  updatedBy: { select: { id: true, displayName: true } },
} as const;
type PolicyRecord = Prisma.CollectionReminderPolicyGetPayload<{ select: typeof policySelect }>;
type PolicyRules = Pick<PolicyRecord, "firstReminderDays" | "repeatEveryDays" | "minPastDueAmount" | "pauseWhilePromised" | "subjectTemplate" | "bodyTemplate" | "replyToEmail">;

const defaultRules: PolicyRules = {
  firstReminderDays: 7,
  repeatEveryDays: 7,
  minPastDueAmount: null,
  pauseWhilePromised: true,
  subjectTemplate: defaultSubjectTemplate,
  bodyTemplate: defaultBodyTemplate,
  replyToEmail: null,
};

const reminderInclude = {
  customer: { select: { id: true, code: true, nameAr: true } },
  requestedBy: { select: { id: true, displayName: true } },
} as const;
type ReminderRecord = Prisma.CollectionReminderGetPayload<{ include: typeof reminderInclude }>;

/**
 * Why a customer on the overview gets no scheduled reminder today, or null when it does.
 * `lastDelivered` is the run date of the customer's latest queued, sent or simulated reminder.
 */
export function scheduledSkipReason(
  row: Pick<OverviewRow, "pastDue" | "oldestDaysOverdue" | "promise" | "reminderOptedOut" | "hasEmail">,
  rules: Pick<PolicyRules, "firstReminderDays" | "repeatEveryDays" | "minPastDueAmount" | "pauseWhilePromised">,
  today: string,
  lastDelivered: string | null,
): "CUSTOMER_OPTED_OUT" | "CUSTOMER_HAS_NO_EMAIL" | "TOO_RECENT_OVERDUE" | "BELOW_MINIMUM" | "PROMISE_PENDING" | "REMINDED_RECENTLY" | null {
  if (row.reminderOptedOut) return "CUSTOMER_OPTED_OUT";
  if (!row.hasEmail) return "CUSTOMER_HAS_NO_EMAIL";
  if (row.oldestDaysOverdue < rules.firstReminderDays) return "TOO_RECENT_OVERDUE";
  if (rules.minPastDueAmount && new Prisma.Decimal(row.pastDue).lt(rules.minPastDueAmount)) return "BELOW_MINIMUM";
  if (rules.pauseWhilePromised && row.promise?.status === "PENDING") return "PROMISE_PENDING";
  if (lastDelivered && addDays(lastDelivered, rules.repeatEveryDays) > today) return "REMINDED_RECENTLY";
  return null;
}

export class CollectionReminderService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly followUps: CollectionFollowUpService,
    private readonly aging: CompanyAgingReader,
    private readonly outbox: OutboxAppender,
    private readonly mailer: CollectionReminderMailer,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  get deliveryMode() {
    return this.mailer.mode;
  }

  // ---------------------------------------------------------------- policy

  async policy(context: ActorContext) {
    const [company, policy] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { timezone: true } }),
      this.prisma.collectionReminderPolicy.findFirst({ where: { companyId: context.companyId }, select: policySelect }),
    ]);
    return this.policyJson(policy, company.timezone);
  }

  async savePolicy(context: ActorContext, input: ReminderPolicyInput) {
    const unknown = [...new Set([...unknownPlaceholders(input.subjectTemplate), ...unknownPlaceholders(input.bodyTemplate)])];
    if (unknown.length) throw new CollectionReminderError("TEMPLATE_PLACEHOLDER_UNKNOWN", { placeholders: unknown });
    const data = {
      enabled: input.enabled,
      firstReminderDays: input.firstReminderDays,
      repeatEveryDays: input.repeatEveryDays,
      minPastDueAmount: input.minPastDueAmount ? new Prisma.Decimal(input.minPastDueAmount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP) : null,
      pauseWhilePromised: input.pauseWhilePromised,
      sendHour: input.sendHour,
      subjectTemplate: input.subjectTemplate.trim(),
      bodyTemplate: input.bodyTemplate.replace(/\r\n/gu, "\n").trim(),
      replyToEmail: input.replyToEmail?.trim() ? input.replyToEmail.trim() : null,
      updatedById: context.userId,
    };
    try {
      await this.transactions.execute({ operation: "SAVE_COLLECTION_REMINDER_POLICY", companyId: context.companyId }, async (tx) => {
        const current = await tx.collectionReminderPolicy.findFirst({ where: { companyId: context.companyId }, select: { version: true } });
        if (!current) {
          if (input.version !== 0) throw new CollectionReminderError("VERSION_CONFLICT");
          await tx.collectionReminderPolicy.create({ data: { companyId: context.companyId, ...data } });
        } else {
          const updated = await tx.collectionReminderPolicy.updateMany({
            where: { companyId: context.companyId, version: input.version },
            data: { ...data, version: { increment: 1 } },
          });
          if (updated.count !== 1) throw new CollectionReminderError("VERSION_CONFLICT");
        }
        await this.audit(tx, context, "COLLECTION_REMINDER_POLICY_SAVED", "COLLECTION_REMINDER_POLICY", context.companyId.toString(), {
          enabled: data.enabled,
          firstReminderDays: data.firstReminderDays,
          repeatEveryDays: data.repeatEveryDays,
          sendHour: data.sendHour,
          pauseWhilePromised: data.pauseWhilePromised,
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new CollectionReminderError("VERSION_CONFLICT");
      throw error;
    }
    return this.policy(context);
  }

  private policyJson(policy: PolicyRecord | null, timezone: string) {
    const rules = policy ?? defaultRules;
    return {
      enabled: policy?.enabled ?? false,
      firstReminderDays: rules.firstReminderDays,
      repeatEveryDays: rules.repeatEveryDays,
      minPastDueAmount: rules.minPastDueAmount?.toFixed(4) ?? null,
      pauseWhilePromised: rules.pauseWhilePromised,
      sendHour: policy?.sendHour ?? 9,
      subjectTemplate: rules.subjectTemplate,
      bodyTemplate: rules.bodyTemplate,
      replyToEmail: rules.replyToEmail,
      lastRunOn: policy?.lastRunOn ? isoDate(policy.lastRunOn) : null,
      version: policy?.version ?? 0,
      updatedAt: policy?.updatedAt.toISOString() ?? null,
      updatedBy: policy ? { id: policy.updatedBy.id.toString(), displayName: policy.updatedBy.displayName } : null,
      timezone,
      deliveryMode: this.mailer.mode,
      placeholders: [...reminderPlaceholders],
    };
  }

  // ---------------------------------------------------------------- opt-outs

  async optOuts(context: ActorContext) {
    const rows = await this.prisma.collectionReminderOptOut.findMany({
      where: { companyId: context.companyId },
      include: { customer: { select: { id: true, code: true, nameAr: true } }, createdBy: { select: { id: true, displayName: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
    });
    return {
      data: rows.map((row) => ({
        customerId: row.customerId.toString(),
        customerCode: row.customer.code,
        customerName: row.customer.nameAr,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
        createdBy: { id: row.createdBy.id.toString(), displayName: row.createdBy.displayName },
      })),
    };
  }

  async optOut(context: ActorContext, customerId: bigint, reason: string) {
    try {
      await this.transactions.execute({ operation: "COLLECTION_REMINDER_OPT_OUT", companyId: context.companyId }, async (tx) => {
        const customer = await tx.customer.findFirst({ where: { companyId: context.companyId, id: customerId }, select: { id: true } });
        if (!customer) throw new CollectionReminderError("CUSTOMER_NOT_FOUND");
        const existing = await tx.collectionReminderOptOut.findFirst({ where: { companyId: context.companyId, customerId }, select: { id: true } });
        if (existing) throw new CollectionReminderError("CUSTOMER_ALREADY_OPTED_OUT");
        await tx.collectionReminderOptOut.create({ data: { companyId: context.companyId, customerId, reason: reason.trim(), createdById: context.userId } });
        await this.audit(tx, context, "COLLECTION_REMINDER_OPTED_OUT", "CUSTOMER", customerId.toString(), { reason: reason.trim() });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new CollectionReminderError("CUSTOMER_ALREADY_OPTED_OUT");
      throw error;
    }
    return (await this.optOuts(context)).data.find((row) => row.customerId === customerId.toString())!;
  }

  async optIn(context: ActorContext, customerId: bigint) {
    await this.transactions.execute({ operation: "COLLECTION_REMINDER_OPT_IN", companyId: context.companyId }, async (tx) => {
      const removed = await tx.collectionReminderOptOut.deleteMany({ where: { companyId: context.companyId, customerId } });
      if (removed.count !== 1) throw new CollectionReminderError("CUSTOMER_NOT_OPTED_OUT");
      await this.audit(tx, context, "COLLECTION_REMINDER_OPT_OUT_REMOVED", "CUSTOMER", customerId.toString(), {});
    });
  }

  // ---------------------------------------------------------------- log

  async list(context: ActorContext, input: { page: number; pageSize: number; customerId?: bigint | undefined; status?: ReminderStatus | undefined }) {
    const where: Prisma.CollectionReminderWhereInput = {
      companyId: context.companyId,
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.status ? { status: input.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.collectionReminder.findMany({
        where,
        include: reminderInclude,
        orderBy: [{ runDate: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.collectionReminder.count({ where }),
    ]);
    return { data: rows.map(CollectionReminderService.json), total };
  }

  static json(value: ReminderRecord) {
    return {
      id: value.publicId,
      customerId: value.customerId.toString(),
      customerCode: value.customer.code,
      customerName: value.customer.nameAr,
      runDate: isoDate(value.runDate),
      trigger: value.trigger,
      requestedBy: value.requestedBy ? { id: value.requestedBy.id.toString(), displayName: value.requestedBy.displayName } : null,
      recipientEmail: value.recipientEmail,
      pastDue: value.pastDue.toFixed(4),
      totalOutstanding: value.totalOutstanding.toFixed(4),
      overdueInvoices: value.overdueInvoices,
      oldestDaysOverdue: value.oldestDaysOverdue,
      currencyCode: value.currencyCode,
      status: value.status,
      failureCode: value.failureCode,
      processedAt: value.processedAt?.toISOString() ?? null,
      createdAt: value.createdAt.toISOString(),
    };
  }

  // ---------------------------------------------------------------- preview and manual send

  /** The reminder exactly as it would be built today, without queueing anything. */
  async preview(context: ActorContext, customerId: bigint) {
    const today = await this.companyToday(context.companyId);
    const built = await this.build(context.companyId, customerId, today);
    return {
      asOf: today,
      recipientEmail: built.email,
      replyToEmail: built.rules.replyToEmail,
      subject: built.rendered.subject,
      text: built.rendered.text,
      lines: built.lines,
      pastDue: built.row?.pastDue ?? "0.0000",
      totalOutstanding: built.row?.totalOutstanding ?? "0.0000",
      currency: built.currency,
      optedOut: built.optedOut,
      deliveryMode: this.mailer.mode,
      problem: built.optedOut ? "CUSTOMER_OPTED_OUT" as const : !built.email ? "CUSTOMER_HAS_NO_EMAIL" as const : !built.row ? "CUSTOMER_NOT_OVERDUE" as const : null,
    };
  }

  async sendNow(context: ActorContext, customerId: bigint, key: string) {
    // The balance is read before the transaction, so no transaction waits on the aging read.
    const today = await this.companyToday(context.companyId);
    const row = await this.overdueRow(context.companyId, customerId, today);
    return this.commands.execute(
      {
        context,
        operation: "SEND_COLLECTION_REMINDER",
        key,
        responseStatus: 201,
        fingerprint: JSON.stringify({ customerId: customerId.toString() }),
        errors: {
          mismatch: () => new CollectionReminderError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new CollectionReminderError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        const customer = await tx.customer.findFirst({ where: { companyId: context.companyId, id: customerId }, select: { id: true, email: true } });
        if (!customer) throw new CollectionReminderError("CUSTOMER_NOT_FOUND");
        const optedOut = await tx.collectionReminderOptOut.findFirst({ where: { companyId: context.companyId, customerId }, select: { id: true } });
        if (optedOut) throw new CollectionReminderError("CUSTOMER_OPTED_OUT");
        const email = customer.email?.trim();
        if (!email) throw new CollectionReminderError("CUSTOMER_HAS_NO_EMAIL");
        if (!row) throw new CollectionReminderError("CUSTOMER_NOT_OVERDUE");
        const existing = await tx.collectionReminder.findFirst({ where: { companyId: context.companyId, customerId, runDate: day(today) }, select: { id: true } });
        if (existing) throw new CollectionReminderError("ALREADY_REMINDED_TODAY");
        const created = await tx.collectionReminder.create({
          data: this.reminderData(context.companyId, row, today, email, "MANUAL", context.userId),
          include: reminderInclude,
        });
        await this.enqueue(tx, context.companyId, created.publicId);
        await this.audit(tx, context, "COLLECTION_REMINDER_REQUESTED", "COLLECTION_REMINDER", created.publicId, { customerId: customerId.toString(), runDate: today });
        return CollectionReminderService.json(created);
      },
    ).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new CollectionReminderError("ALREADY_REMINDED_TODAY");
      throw error;
    });
  }

  // ---------------------------------------------------------------- scheduler

  /**
   * One pass of the scheduler: every active company with an enabled policy whose
   * send hour has come and whose day has not run yet. Returns the reminders queued.
   */
  async runDue(): Promise<number> {
    const now = this.now();
    const companies = await this.prisma.company.findMany({
      where: { isActive: true, collectionReminderPolicy: { is: { enabled: true } } },
      select: { id: true, timezone: true, collectionReminderPolicy: { select: { sendHour: true, lastRunOn: true } } },
    });
    let queued = 0;
    for (const company of companies) {
      const policy = company.collectionReminderPolicy;
      if (!policy) continue;
      const clock = companyClock(company.timezone, now);
      if (clock.hour < policy.sendHour) continue;
      if (policy.lastRunOn && isoDate(policy.lastRunOn) >= clock.date) continue;
      try {
        queued += await this.runCompany(company.id, clock.date);
      } catch (error) {
        logEvent("error", "collection_reminder_run_failed", {
          companyId: company.id.toString(),
          error: error instanceof Error ? error.message.slice(0, 120) : "UNKNOWN",
        });
      }
    }
    return queued;
  }

  /** Queues the day's scheduled reminders for one company, once per company day. */
  async runCompany(companyId: bigint, today: string): Promise<number> {
    const policy = await this.prisma.collectionReminderPolicy.findFirst({ where: { companyId }, select: policySelect });
    if (!policy?.enabled) return 0;
    if (policy.lastRunOn && isoDate(policy.lastRunOn) >= today) return 0;
    // Reads happen before the transaction; the claim below makes the day's run happen once.
    const report = await this.aging(companyId, { asOf: today });
    const overview = await this.followUps.summarize(companyId, today, report);
    const customerIds = overview.data.map((row) => BigInt(row.customerId));
    const [contacts, delivered] = customerIds.length
      ? await Promise.all([
          this.prisma.customer.findMany({ where: { companyId, id: { in: customerIds } }, select: { id: true, email: true } }),
          this.prisma.collectionReminder.findMany({
            where: { companyId, customerId: { in: customerIds }, status: { in: ["QUEUED", "SENT", "SIMULATED"] }, runDate: { lte: day(today) } },
            orderBy: [{ runDate: "desc" }],
            select: { customerId: true, runDate: true },
          }),
        ])
      : [[], []];
    const emails = new Map(contacts.map((row) => [row.id.toString(), row.email?.trim() ?? ""]));
    const lastDelivered = new Map<string, string>();
    for (const row of delivered) if (!lastDelivered.has(row.customerId.toString())) lastDelivered.set(row.customerId.toString(), isoDate(row.runDate));
    const due = overview.data.filter((row) => scheduledSkipReason(row, policy, today, lastDelivered.get(row.customerId) ?? null) === null && emails.get(row.customerId));

    return this.transactions.execute(
      { operation: "QUEUE_COLLECTION_REMINDERS", companyId, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, deadlineMs: 30_000, timeoutMs: 25_000 },
      async (tx) => {
        const claimed = await tx.collectionReminderPolicy.updateMany({
          where: { companyId, enabled: true, OR: [{ lastRunOn: null }, { lastRunOn: { lt: day(today) } }] },
          data: { lastRunOn: day(today) },
        });
        if (claimed.count !== 1) return 0;
        if (due.length === 0) return 0;
        await tx.collectionReminder.createMany({
          data: due.map((row) => this.reminderData(companyId, { ...row, currency: report.baseCurrency.code }, today, emails.get(row.customerId)!, "SCHEDULED", null)),
          skipDuplicates: true,
        });
        const created = await tx.collectionReminder.findMany({
          where: { companyId, runDate: day(today), trigger: "SCHEDULED", status: "QUEUED", customerId: { in: due.map((row) => BigInt(row.customerId)) } },
          select: { publicId: true },
        });
        // The reminder rows (trigger SCHEDULED) are the record of the run; it has no user to audit.
        for (const reminder of created) await this.enqueue(tx, companyId, reminder.publicId);
        return created.length;
      },
    );
  }

  // ---------------------------------------------------------------- delivery (outbox handler)

  /**
   * Emails one queued reminder. Called by the outbox handler outside any transaction.
   * `lastAttempt` turns a temporary provider failure into FAILED instead of a retry.
   */
  async deliver(companyId: bigint, publicId: string, options: { lastAttempt: boolean; signal?: AbortSignal | undefined }) {
    const reminder = await this.prisma.collectionReminder.findFirst({
      where: { companyId, publicId },
      select: { id: true, customerId: true, runDate: true, status: true },
    });
    if (!reminder) return "MISSING" as const;
    if (reminder.status !== "QUEUED") return reminder.status;
    const today = isoDate(reminder.runDate);
    const built = await this.build(companyId, reminder.customerId, today);
    if (built.optedOut) return this.finish(companyId, reminder.id, { status: "SKIPPED", failureCode: "CUSTOMER_OPTED_OUT" });
    if (!built.email) return this.finish(companyId, reminder.id, { status: "SKIPPED", failureCode: "CUSTOMER_HAS_NO_EMAIL" });
    if (!built.row) return this.finish(companyId, reminder.id, { status: "SKIPPED", failureCode: "CUSTOMER_NOT_OVERDUE" });
    const pdf = await this.statementPdf(built.companyName, built.customerName, built.customerCode, today, built.currency, built.lines, built.row);
    try {
      const delivery = await this.mailer.send({
        reference: publicId,
        to: built.email,
        replyTo: built.rules.replyToEmail ?? undefined,
        subject: built.rendered.subject,
        text: built.rendered.text,
        html: built.rendered.html,
        attachment: { filename: `statement-${built.customerCode}-${today}.pdf`, content: pdf },
      }, options.signal);
      return this.finish(companyId, reminder.id, delivery.mode === "EMAIL"
        ? { status: "SENT", providerMessageId: delivery.messageId, recipientEmail: built.email }
        : { status: "SIMULATED", recipientEmail: built.email });
    } catch (error) {
      const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,79}$/u.test(error.message) ? error.message : "COLLECTION_REMINDER_DELIVERY_FAILED";
      if (error instanceof PermanentReminderDeliveryError || options.lastAttempt) {
        await this.finish(companyId, reminder.id, { status: "FAILED", failureCode: code.slice(0, 80) });
      }
      throw error;
    }
  }

  private async finish(
    companyId: bigint,
    id: bigint,
    result: { status: Exclude<ReminderStatus, "QUEUED">; failureCode?: string; providerMessageId?: string; recipientEmail?: string },
  ) {
    await this.prisma.collectionReminder.updateMany({
      where: { companyId, id, status: "QUEUED" },
      data: {
        status: result.status,
        failureCode: result.failureCode ?? null,
        providerMessageId: result.providerMessageId ?? null,
        ...(result.recipientEmail ? { recipientEmail: result.recipientEmail } : {}),
        processedAt: this.now(),
      },
    });
    return result.status;
  }

  // ---------------------------------------------------------------- shared

  private async build(companyId: bigint, customerId: bigint, today: string) {
    const [company, customer, policy, optOut] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { name: true } }),
      this.prisma.customer.findFirst({ where: { companyId, id: customerId }, select: { id: true, code: true, nameAr: true, email: true } }),
      this.prisma.collectionReminderPolicy.findFirst({ where: { companyId }, select: policySelect }),
      this.prisma.collectionReminderOptOut.findFirst({ where: { companyId, customerId }, select: { id: true } }),
    ]);
    if (!customer) throw new CollectionReminderError("CUSTOMER_NOT_FOUND");
    const rules = policy ?? defaultRules;
    const report = await this.aging(companyId, { asOf: today, customerId });
    const overview = await this.followUps.summarize(companyId, today, report);
    const row = overview.data.find((item) => item.customerId === customerId.toString()) ?? null;
    const invoices = report.data.find((item) => item.customerId === customerId.toString())?.invoices ?? [];
    const lines: StatementLine[] = invoices.map((invoice) => ({
      documentNumber: invoice.documentNumber,
      documentDate: invoice.documentDate,
      dueDate: invoice.dueDate,
      daysOverdue: invoice.dueDate < today ? invoice.ageDays : 0,
      total: invoice.total,
      outstanding: invoice.outstanding,
    }));
    const values: ReminderValues = {
      customerName: customer.nameAr,
      companyName: company.name,
      pastDue: formatAmount(row?.pastDue ?? "0"),
      totalOutstanding: formatAmount(row?.totalOutstanding ?? "0"),
      currency: report.baseCurrency.code,
      asOf: today,
      oldestDaysOverdue: String(row?.oldestDaysOverdue ?? 0),
    };
    return {
      companyName: company.name,
      customerName: customer.nameAr,
      customerCode: customer.code,
      email: customer.email?.trim() || null,
      optedOut: optOut !== null,
      currency: report.baseCurrency.code,
      rules,
      row,
      lines,
      rendered: renderReminder({ subjectTemplate: rules.subjectTemplate, bodyTemplate: rules.bodyTemplate, values, lines }),
    };
  }

  private async overdueRow(companyId: bigint, customerId: bigint, today: string) {
    const report = await this.aging(companyId, { asOf: today, customerId });
    const overview = await this.followUps.summarize(companyId, today, report);
    const row = overview.data.find((item) => item.customerId === customerId.toString());
    return row ? { ...row, currency: report.baseCurrency.code } : null;
  }

  private reminderData(
    companyId: bigint,
    row: Pick<OverviewRow, "customerId" | "pastDue" | "totalOutstanding" | "overdueInvoices" | "oldestDaysOverdue"> & { currency: string },
    today: string,
    email: string,
    trigger: "SCHEDULED" | "MANUAL",
    requestedById: bigint | null,
  ): Prisma.CollectionReminderCreateManyInput {
    return {
      companyId,
      customerId: BigInt(row.customerId),
      runDate: day(today),
      trigger,
      requestedById,
      recipientEmail: email,
      pastDue: new Prisma.Decimal(row.pastDue),
      totalOutstanding: new Prisma.Decimal(row.totalOutstanding),
      overdueInvoices: row.overdueInvoices,
      oldestDaysOverdue: row.oldestDaysOverdue,
      currencyCode: row.currency,
    };
  }

  private enqueue(tx: Prisma.TransactionClient, companyId: bigint, publicId: string) {
    return this.outbox.append(tx, {
      eventType: COLLECTION_REMINDER_QUEUED,
      schemaVersion: 1,
      aggregateType: COLLECTION_REMINDER_AGGREGATE,
      aggregateId: publicId,
      companyId,
      payload: { reminderId: publicId },
    });
  }

  private async companyToday(companyId: bigint) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
    return companyClock(company.timezone, this.now()).date;
  }

  private statementPdf(
    companyName: string,
    customerName: string,
    customerCode: string,
    asOf: string,
    currency: string,
    lines: StatementLine[],
    row: { pastDue: string; totalOutstanding: string },
  ) {
    // The first three rows are the banner the shared PDF exporter reserves.
    const table = [
      [{ value: companyName, style: 1 }],
      [{ value: `كشف حساب: ${customerName} (${customerCode})`, style: 1 }],
      [{ value: `كما في ${asOf}` }, { value: `العملة: ${currency}` }],
      ["رقم الفاتورة", "تاريخها", "تاريخ الاستحقاق", "أيام التأخير", "قيمتها", "المتبقي"].map((value) => ({ value, style: 2 })),
      ...lines.map((line) => [
        { value: line.documentNumber },
        { value: line.documentDate },
        { value: line.dueDate },
        { value: line.daysOverdue > 0 ? String(line.daysOverdue) : "", numeric: line.daysOverdue > 0, style: 4 },
        { value: new Prisma.Decimal(line.total).toFixed(2), numeric: true, style: 4 },
        { value: new Prisma.Decimal(line.outstanding).toFixed(2), numeric: true, style: 4 },
      ]),
      [
        { value: "المتأخر", style: 3 },
        { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 },
        { value: new Prisma.Decimal(row.pastDue).toFixed(2), numeric: true, style: 5 },
      ],
      [
        { value: "إجمالي المستحق", style: 3 },
        { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 },
        { value: new Prisma.Decimal(row.totalOutstanding).toFixed(2), numeric: true, style: 5 },
      ],
    ];
    return tableToPdf(table, `كشف حساب ${customerName} كما في ${asOf}`, companyName);
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, entityType: string, entityId: string, details: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: { companyId: context.companyId, actorUserId: context.userId, action, entityType, entityId, details },
    });
  }
}
