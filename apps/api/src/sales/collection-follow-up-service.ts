import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { tableToCsv, tableToPdf, tableToXlsx } from "../reports/financial-statement-exporter.js";

/**
 * ADR-078: a collector's log of contacting customers about overdue balances.
 * The log never posts, never changes receivables and never contacts anyone.
 * The overview reads overdue balances from the receivables aging calculation.
 */
export type CollectionFollowUpErrorReason =
  | "NOT_FOUND"
  | "CUSTOMER_NOT_FOUND"
  | "INVOICE_NOT_FOUND"
  | "INVOICE_CUSTOMER_MISMATCH"
  | "INVOICE_NOT_POSTED"
  | "CONTACT_DATE_IN_FUTURE"
  | "PROMISE_REQUIRED"
  | "PROMISE_NOT_ALLOWED"
  | "DATE_BEFORE_CONTACT"
  | "ALREADY_VOIDED"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class CollectionFollowUpError extends Error {
  constructor(public readonly reason: CollectionFollowUpErrorReason) {
    super(reason);
  }
}

export type CollectionChannel = "CALL" | "EMAIL" | "VISIT" | "MESSAGE" | "OTHER";
export type CollectionOutcome = "PROMISED_TO_PAY" | "DISPUTED" | "NO_ANSWER" | "PAYMENT_CLAIMED" | "OTHER";

export type RecordFollowUpInput = {
  salesInvoiceId?: bigint | undefined;
  contactedOn: string;
  channel: CollectionChannel;
  outcome: CollectionOutcome;
  note: string;
  promisedPaymentDate?: string | undefined;
  promisedAmount?: string | undefined;
  nextFollowUpOn?: string | undefined;
};

/** The part of the receivables aging report that the overview reads. */
export type ReceivablesAgingReader = (
  context: ActorContext,
  input: { asOf: string },
) => Promise<{
  baseCurrency: { code: string };
  data: {
    customerId: string;
    customerCode: string;
    customerName: string;
    current: string;
    total: string;
    invoices: { ageDays: number; dueDate: string; outstanding: string }[];
  }[];
}>;

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDate = (value: Date) => value.toISOString().slice(0, 10);
// The latest calendar date anywhere (UTC+14), so a company ahead of UTC can log "today".
const todayIso = () => new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10);

const followUpInclude = {
  salesInvoice: { select: { id: true, accountingDocument: { select: { documentNumber: true } } } },
  createdBy: { select: { id: true, displayName: true } },
  voidedBy: { select: { id: true, displayName: true } },
} as const;
type FollowUpRecord = Prisma.CustomerCollectionFollowUpGetPayload<{ include: typeof followUpInclude }>;

export class CollectionFollowUpService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly aging: ReceivablesAgingReader,
    private readonly today: () => string = todayIso,
  ) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(
    context: ActorContext,
    customerId: bigint,
    input: { page: number; pageSize: number; includeVoided?: boolean | undefined },
  ) {
    const customer = await this.prisma.customer.findFirst({ where: { companyId: context.companyId, id: customerId }, select: { id: true } });
    if (!customer) throw new CollectionFollowUpError("CUSTOMER_NOT_FOUND");
    const where: Prisma.CustomerCollectionFollowUpWhereInput = {
      companyId: context.companyId,
      customerId,
      ...(input.includeVoided ? {} : { status: "ACTIVE" }),
    };
    const [data, total] = await Promise.all([
      this.prisma.customerCollectionFollowUp.findMany({
        where,
        include: followUpInclude,
        orderBy: [{ contactedOn: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.customerCollectionFollowUp.count({ where }),
    ]);
    return { data, total };
  }

  async record(context: ActorContext, customerId: bigint, input: RecordFollowUpInput, key: string) {
    this.validate(input);
    return this.commands.execute(
      {
        context,
        operation: "RECORD_COLLECTION_FOLLOW_UP",
        key,
        responseStatus: 201,
        fingerprint: JSON.stringify({
          customerId: customerId.toString(),
          salesInvoiceId: input.salesInvoiceId?.toString() ?? null,
          contactedOn: input.contactedOn,
          channel: input.channel,
          outcome: input.outcome,
          note: input.note,
          promisedPaymentDate: input.promisedPaymentDate ?? null,
          promisedAmount: input.promisedAmount ? new Prisma.Decimal(input.promisedAmount).toFixed(4) : null,
          nextFollowUpOn: input.nextFollowUpOn ?? null,
        }),
        errors: {
          mismatch: () => new CollectionFollowUpError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new CollectionFollowUpError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        const customer = await tx.customer.findFirst({ where: { companyId: context.companyId, id: customerId }, select: { id: true } });
        if (!customer) throw new CollectionFollowUpError("CUSTOMER_NOT_FOUND");
        if (input.salesInvoiceId !== undefined) {
          const invoice = await tx.salesInvoice.findFirst({
            where: { companyId: context.companyId, id: input.salesInvoiceId },
            select: { customerId: true, accountingDocument: { select: { documentType: true, status: true } } },
          });
          if (!invoice || invoice.accountingDocument.documentType !== "SALES_INVOICE") throw new CollectionFollowUpError("INVOICE_NOT_FOUND");
          if (invoice.customerId !== customerId) throw new CollectionFollowUpError("INVOICE_CUSTOMER_MISMATCH");
          if (invoice.accountingDocument.status !== "POSTED") throw new CollectionFollowUpError("INVOICE_NOT_POSTED");
        }
        const created = await tx.customerCollectionFollowUp.create({
          data: {
            companyId: context.companyId,
            customerId,
            salesInvoiceId: input.salesInvoiceId ?? null,
            contactedOn: date(input.contactedOn),
            channel: input.channel,
            outcome: input.outcome,
            note: input.note,
            promisedPaymentDate: input.promisedPaymentDate ? date(input.promisedPaymentDate) : null,
            promisedAmount: input.promisedAmount ? new Prisma.Decimal(input.promisedAmount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP) : null,
            nextFollowUpOn: input.nextFollowUpOn ? date(input.nextFollowUpOn) : null,
            createdById: context.userId,
          },
          include: followUpInclude,
        });
        await this.audit(tx, context, "COLLECTION_FOLLOW_UP_RECORDED", created.id, {
          customerId: customerId.toString(),
          outcome: input.outcome,
          promised: input.outcome === "PROMISED_TO_PAY",
        });
        return CollectionFollowUpService.json(created);
      },
    );
  }

  async void(context: ActorContext, id: bigint, input: { version: number; reason: string }, key: string) {
    return this.commands.execute(
      {
        context,
        operation: "VOID_COLLECTION_FOLLOW_UP",
        key,
        fingerprint: JSON.stringify({ id: id.toString(), version: input.version, reason: input.reason }),
        errors: {
          mismatch: () => new CollectionFollowUpError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new CollectionFollowUpError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        const current = await tx.customerCollectionFollowUp.findFirst({ where: { companyId: context.companyId, id }, select: { status: true } });
        if (!current) throw new CollectionFollowUpError("NOT_FOUND");
        if (current.status === "VOIDED") throw new CollectionFollowUpError("ALREADY_VOIDED");
        const updated = await tx.customerCollectionFollowUp.updateMany({
          where: { companyId: context.companyId, id, version: input.version, status: "ACTIVE" },
          data: { status: "VOIDED", voidedById: context.userId, voidedAt: new Date(), voidReason: input.reason, version: { increment: 1 } },
        });
        if (updated.count !== 1) throw new CollectionFollowUpError("VERSION_CONFLICT");
        await this.audit(tx, context, "COLLECTION_FOLLOW_UP_VOIDED", id, { reason: input.reason });
        const record = await tx.customerCollectionFollowUp.findFirstOrThrow({ where: { companyId: context.companyId, id }, include: followUpInclude });
        return CollectionFollowUpService.json(record);
      },
    );
  }

  /** Customers with a balance past its due date on `asOf`, with their latest follow-up and promise. */
  async overview(context: ActorContext, input: { asOf: string }) {
    return this.summarize(context.companyId, input.asOf, await this.aging(context, { asOf: input.asOf }));
  }

  /**
   * The overview rows from an aging report. ADR-140 reminders call this with the
   * whole-company aging, so the reminder and the screen agree on who is overdue.
   */
  async summarize(companyId: bigint, asOf: string, report: Awaited<ReturnType<ReceivablesAgingReader>>) {
    const input = { asOf };
    const context = { companyId };
    const overdue = report.data
      .map((row) => {
        const pastDue = new Prisma.Decimal(row.total).sub(row.current);
        const late = row.invoices.filter((invoice) => invoice.ageDays > 0 && invoice.dueDate < input.asOf);
        return { row, pastDue, oldestDaysOverdue: late.reduce((max, invoice) => Math.max(max, invoice.ageDays), 0), overdueInvoices: late.length };
      })
      .filter((entry) => entry.pastDue.gt(0));
    const customerIds = overdue.map((entry) => BigInt(entry.row.customerId));
    const followUps = customerIds.length
      ? await this.prisma.customerCollectionFollowUp.findMany({
          where: { companyId: context.companyId, customerId: { in: customerIds }, status: "ACTIVE", contactedOn: { lte: date(input.asOf) } },
          orderBy: [{ contactedOn: "desc" }, { id: "desc" }],
          select: { customerId: true, contactedOn: true, channel: true, outcome: true, nextFollowUpOn: true, promisedPaymentDate: true, promisedAmount: true },
        })
      : [];
    const [reminders, optOuts, contacts] = customerIds.length
      ? await Promise.all([
          this.prisma.collectionReminder.findMany({
            where: { companyId: context.companyId, customerId: { in: customerIds }, runDate: { lte: date(input.asOf) } },
            orderBy: [{ runDate: "desc" }, { id: "desc" }],
            select: { customerId: true, runDate: true, status: true, trigger: true },
          }),
          this.prisma.collectionReminderOptOut.findMany({ where: { companyId: context.companyId, customerId: { in: customerIds } }, select: { customerId: true } }),
          this.prisma.customer.findMany({ where: { companyId: context.companyId, id: { in: customerIds } }, select: { id: true, email: true } }),
        ])
      : [[], [], []];
    const lastReminder = new Map<string, (typeof reminders)[number]>();
    for (const reminder of reminders) if (!lastReminder.has(reminder.customerId.toString())) lastReminder.set(reminder.customerId.toString(), reminder);
    const optedOut = new Set(optOuts.map((row) => row.customerId.toString()));
    const withEmail = new Set(contacts.filter((row) => (row.email ?? "").trim() !== "").map((row) => row.id.toString()));
    const byCustomer = new Map<string, typeof followUps>();
    for (const followUp of followUps) {
      const key = followUp.customerId.toString();
      byCustomer.set(key, [...(byCustomer.get(key) ?? []), followUp]);
    }
    const data = overdue.map(({ row, pastDue, oldestDaysOverdue, overdueInvoices }) => {
      const history = byCustomer.get(row.customerId) ?? [];
      const latest = history[0] ?? null;
      const nextFollowUpOn = latest?.nextFollowUpOn ? isoDate(latest.nextFollowUpOn) : null;
      const promise = history.find((followUp) => followUp.outcome === "PROMISED_TO_PAY") ?? null;
      const promiseDate = promise?.promisedPaymentDate ? isoDate(promise.promisedPaymentDate) : null;
      return {
        customerId: row.customerId,
        customerCode: row.customerCode,
        customerName: row.customerName,
        totalOutstanding: new Prisma.Decimal(row.total).toFixed(4),
        pastDue: pastDue.toFixed(4),
        overdueInvoices,
        oldestDaysOverdue,
        lastFollowUp: latest
          ? { contactedOn: isoDate(latest.contactedOn), channel: latest.channel, outcome: latest.outcome }
          : null,
        nextFollowUpOn,
        followUpDue: nextFollowUpOn === null || nextFollowUpOn <= input.asOf,
        promise: promise && promiseDate
          ? { date: promiseDate, amount: promise.promisedAmount!.toFixed(4), status: promiseDate >= input.asOf ? "PENDING" as const : "MISSED" as const }
          : null,
        lastReminder: (() => {
          const reminder = lastReminder.get(row.customerId);
          return reminder ? { runDate: isoDate(reminder.runDate), status: reminder.status, trigger: reminder.trigger } : null;
        })(),
        reminderOptedOut: optedOut.has(row.customerId),
        hasEmail: withEmail.has(row.customerId),
      };
    });
    data.sort((left, right) =>
      Number(right.followUpDue) - Number(left.followUpDue)
      || right.oldestDaysOverdue - left.oldestDaysOverdue
      || left.customerCode.localeCompare(right.customerCode));
    const totalPastDue = overdue.reduce((sum, entry) => sum.add(entry.pastDue), new Prisma.Decimal(0));
    return {
      asOf: input.asOf,
      currency: report.baseCurrency.code,
      totals: {
        customers: data.length,
        pastDue: totalPastDue.toFixed(4),
        followUpsDue: data.filter((row) => row.followUpDue).length,
        missedPromises: data.filter((row) => row.promise?.status === "MISSED").length,
      },
      data,
    };
  }

  /** CSV/XLSX/PDF of the overview exactly as the screen shows it, audited like the budget-variance export. */
  async exportOverview(context: ActorContext, input: { asOf: string }, format: "csv" | "xlsx" | "pdf") {
    const [report, company] = await Promise.all([
      this.overview(context, input),
      this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { name: true } }),
    ]);
    const channel = (value: string) => ({ CALL: "اتصال هاتفي", EMAIL: "بريد إلكتروني", VISIT: "زيارة", MESSAGE: "رسالة", OTHER: "أخرى" }[value] ?? value);
    const outcome = (value: string) => ({ PROMISED_TO_PAY: "وعد بالسداد", DISPUTED: "يعترض على الرصيد", NO_ANSWER: "لم يرد", PAYMENT_CLAIMED: "يقول إنه دفع", OTHER: "أخرى" }[value] ?? value);
    // The first three rows are the banner the shared PDF exporter reserves.
    const table = [
      [{ value: company.name, style: 1 }],
      [{ value: "نظرة التحصيل والمتأخرات", style: 1 }],
      [{ value: `كما في ${report.asOf}` }, { value: `العملة: ${report.currency}` }],
      ["رمز العميل", "العميل", "إجمالي المستحق", "المتأخر", "فواتير متأخرة", "أقدم تأخير (يوم)", "آخر متابعة", "نتيجة آخر متابعة", "المتابعة التالية", "متابعة مستحقة", "وعد بالدفع", "مبلغ الوعد", "حالة الوعد"].map((value) => ({ value, style: 2 })),
      ...report.data.map((row) => [
        { value: row.customerCode },
        { value: row.customerName },
        { value: row.totalOutstanding, numeric: true, style: 4 },
        { value: row.pastDue, numeric: true, style: 4 },
        { value: String(row.overdueInvoices), numeric: true, style: 4 },
        { value: String(row.oldestDaysOverdue), numeric: true, style: 4 },
        { value: row.lastFollowUp ? `${row.lastFollowUp.contactedOn} (${channel(row.lastFollowUp.channel)})` : "" },
        { value: row.lastFollowUp ? outcome(row.lastFollowUp.outcome) : "" },
        { value: row.nextFollowUpOn ?? "" },
        { value: row.followUpDue ? "نعم" : "لا" },
        { value: row.promise?.date ?? "" },
        { value: row.promise?.amount ?? "", numeric: row.promise != null, style: 4 },
        { value: row.promise ? (row.promise.status === "PENDING" ? "قائم" : "فات") : "" },
      ]),
      [
        { value: "الإجمالي", style: 3 },
        { value: `${report.totals.customers} عميل`, style: 3 },
        { value: "", style: 3 },
        { value: report.totals.pastDue, numeric: true, style: 5 },
        { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 },
        { value: "", style: 3 },
        { value: `${report.totals.followUpsDue} مستحقة`, style: 3 },
        { value: "", style: 3 }, { value: "", style: 3 },
        { value: `${report.totals.missedPromises} وعد فائت`, style: 3 },
      ],
    ];
    const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "نظرة التحصيل") : await tableToPdf(table, `نظرة التحصيل والمتأخرات كما في ${report.asOf}`, company.name);
    await appendAudit(this.prisma, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action: "COLLECTIONS_OVERVIEW_EXPORTED",
        entityType: "COLLECTIONS_OVERVIEW",
        entityId: report.asOf,
        details: { format: format.toUpperCase(), customers: report.totals.customers },
      },
    });
    return { content, filename: `collections-overview-${report.asOf}.${format}` };
  }

  private validate(input: RecordFollowUpInput) {
    if (input.contactedOn > this.today()) throw new CollectionFollowUpError("CONTACT_DATE_IN_FUTURE");
    const promised = input.outcome === "PROMISED_TO_PAY";
    const hasPromise = input.promisedPaymentDate !== undefined || input.promisedAmount !== undefined;
    if (promised && (input.promisedPaymentDate === undefined || input.promisedAmount === undefined)) {
      throw new CollectionFollowUpError("PROMISE_REQUIRED");
    }
    if (!promised && hasPromise) throw new CollectionFollowUpError("PROMISE_NOT_ALLOWED");
    if (promised && new Prisma.Decimal(input.promisedAmount!).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).lte(0)) {
      throw new CollectionFollowUpError("PROMISE_REQUIRED");
    }
    if (input.promisedPaymentDate !== undefined && input.promisedPaymentDate < input.contactedOn) throw new CollectionFollowUpError("DATE_BEFORE_CONTACT");
    if (input.nextFollowUpOn !== undefined && input.nextFollowUpOn < input.contactedOn) throw new CollectionFollowUpError("DATE_BEFORE_CONTACT");
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "CUSTOMER_COLLECTION_FOLLOW_UP",
        entityId: id.toString(),
        details,
      },
    });
  }

  static json(value: FollowUpRecord) {
    return {
      id: value.id.toString(),
      customerId: value.customerId.toString(),
      salesInvoiceId: value.salesInvoiceId?.toString() ?? null,
      salesInvoiceNumber: value.salesInvoice?.accountingDocument.documentNumber ?? null,
      contactedOn: isoDate(value.contactedOn),
      channel: value.channel,
      outcome: value.outcome,
      note: value.note,
      promisedPaymentDate: value.promisedPaymentDate ? isoDate(value.promisedPaymentDate) : null,
      promisedAmount: value.promisedAmount?.toFixed(4) ?? null,
      nextFollowUpOn: value.nextFollowUpOn ? isoDate(value.nextFollowUpOn) : null,
      status: value.status,
      version: value.version,
      createdBy: { id: value.createdBy.id.toString(), displayName: value.createdBy.displayName },
      createdAt: value.createdAt.toISOString(),
      voidedBy: value.voidedBy ? { id: value.voidedBy.id.toString(), displayName: value.voidedBy.displayName } : null,
      voidedAt: value.voidedAt?.toISOString() ?? null,
      voidReason: value.voidReason,
    };
  }
}
