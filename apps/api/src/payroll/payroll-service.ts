import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient, type PayrollRun } from "@prisma/client";
import { z } from "zod";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { calculateCoveredPayrollPreview } from "./payroll-earnings-preview.js";
import {
  payrollAccrualLines, payrollAdjustmentKind, payrollBranchAllocations, payrollEmployeeExpense, payrollAdjustmentsSchema, payrollComponents, payrollLines, payrollPostingTotals,
  PAYROLL_PAYABLE_LINE_NUMBER, type PayrollAdjustment, type PayrollAdjustmentCategory, type PayrollTerms,
} from "./payroll-deductions.js";
import { PayrollAdvanceError, type PayrollAdvancePort, type PayrollOpenAdvance } from "./payroll-advance-port.js";
import type { PayrollCompanyPort, PayrollEmployeePort, PayrollOwnerPort } from "./payroll-reference-ports.js";
import { PayrollVault } from "./payroll-vault.js";
import type { ApprovalSubjectReference } from "../approvals/approval-subject-port.js";
import { SourceAccrualError, type SourceAccrualPort } from "../core-accounting/source-accruals/source-accrual-port.js";
import { SourcePaymentDraftError, type SourcePaymentDraftPort } from "../payments/source-payment-draft-port.js";

export type PayrollFinancialPorts = { accruals: SourceAccrualPort; payments: SourcePaymentDraftPort; advances?: PayrollAdvancePort };
const SETTLED_PAYMENT_STATES = new Set(["CANCELLED", "REVERSED"]);

// ADR-090: fixedDeduction is optional so agreements sealed before deductions still open.
const termsSchema = z.object({ basicSalary: z.string(), fixedAllowance: z.string().nullable(), fixedDeduction: z.string().nullable().optional() })
  .strict().transform((terms): PayrollTerms => ({ ...terms, fixedDeduction: terms.fixedDeduction ?? null }));
const snapshotV1Schema = z.object({
  schemaVersion: z.literal(1), currencyCode: z.string(), grossEarnings: z.string(), netPayable: z.string(),
  employees: z.array(z.object({ employeeId: z.string(), employeeNumber: z.string(), nameAr: z.string(),
    agreementId: z.string(), agreementVersion: z.number().int(), basicSalary: z.string(), fixedAllowance: z.string().nullable(), netPayable: z.string() }).strict()),
}).strict();
const snapshotAdjustmentSchema = z.object({ category: z.string(), kind: z.enum(["EARNING", "DEDUCTION"]), amount: z.string(), note: z.string().nullable(),
  advanceId: z.string().optional() }).strict();
const snapshotV2Schema = z.object({
  schemaVersion: z.literal(2), currencyCode: z.string(), grossEarnings: z.string(), expenseReductions: z.string(), withholdings: z.string(),
  totalDeductions: z.string(), netPayable: z.string(),
  employees: z.array(z.object({ employeeId: z.string(), employeeNumber: z.string(), nameAr: z.string(),
    agreementId: z.string(), agreementVersion: z.number().int(), basicSalary: z.string(), fixedAllowance: z.string().nullable(),
    fixedDeduction: z.string().nullable(), adjustments: z.array(snapshotAdjustmentSchema), grossEarnings: z.string(),
    totalDeductions: z.string(), netPayable: z.string() }).strict()),
}).strict();
export const payrollSnapshotSchema = z.union([snapshotV1Schema, snapshotV2Schema]);
const snapshotSchema = payrollSnapshotSchema;
type PayrollSnapshot = z.infer<typeof snapshotSchema>;
/** A v1 snapshot predates deductions: gross equals net and nothing is withheld. */
const accrualTotals = (snapshot: PayrollSnapshot) => snapshot.schemaVersion === 1
  ? { grossEarnings: snapshot.grossEarnings, expenseReductions: "0", withholdings: "0", netPayable: snapshot.netPayable }
  : { grossEarnings: snapshot.grossEarnings, expenseReductions: snapshot.expenseReductions, withholdings: snapshot.withholdings, netPayable: snapshot.netPayable };
/** The part of each employee's withholdings that recovers an advance (ADR-109). */
const advanceRecoveries = (snapshot: PayrollSnapshot) => snapshot.schemaVersion === 1 ? [] : snapshot.employees.flatMap(row =>
  row.adjustments.flatMap(item => item.advanceId ? [{ advanceId: item.advanceId, employeeId: row.employeeId, amount: item.amount }] : []));
const lastDay = (run: PayrollRun) => new Date(run.periodEndExclusive.getTime() - 86_400_000);
const ADJUSTABLE_STATES = new Set(["DRAFT", "CALCULATED"]);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const date = (value: string) => {
  const result = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(result.getTime()) || iso(result) !== value) throw new PayrollError("INVALID_PERIOD");
  return result;
};
const metadata = (run: PayrollRun) => ({ id: run.publicId, periodStart: iso(run.periodStart),
  periodEndExclusive: iso(run.periodEndExclusive), status: run.status, version: run.version,
  employeeCount: run.employeeCount, makerUserId: String(run.makerUserId),
  approvedByUserId: run.approvedByUserId === null ? null : String(run.approvedByUserId) });

export class PayrollError extends Error {
  constructor(readonly reason: string) { super(reason); this.name = "PayrollError"; }
}

export class PayrollService {
  private readonly commands: IdempotentCommandExecutor;
  constructor(private readonly prisma: PrismaClient, private readonly company: PayrollCompanyPort,
    private readonly owners: PayrollOwnerPort, private readonly employees: PayrollEmployeePort,
    private readonly vault: PayrollVault, private readonly financial?: PayrollFinancialPorts) { this.commands = new IdempotentCommandExecutor(prisma); }

  private ports() {
    if (!this.financial) throw new PayrollError("FINANCIAL_POSTING_UNAVAILABLE");
    return this.financial;
  }
  private advances() {
    const advances = this.ports().advances;
    if (!advances) throw new PayrollError("ADVANCE_RECOVERY_UNAVAILABLE");
    return advances;
  }
  private async financialState(tx: Prisma.TransactionClient, run: PayrollRun) {
    const accrual = run.accrualDocumentId && this.financial
      ? await this.financial.accruals.find(tx, run.companyId, run.accrualDocumentId) : null;
    const payment = run.paymentId && this.financial
      ? await this.financial.payments.find(tx, run.companyId, run.paymentId) : null;
    return {
      accrual: accrual ? { documentNumber: accrual.documentNumber, status: accrual.status, documentDate: accrual.documentDate } : null,
      payment: payment ? { id: payment.paymentId.toString(), documentNumber: payment.documentNumber, status: payment.status } : null,
    };
  }
  private async lockedRun(tx: Prisma.TransactionClient, context: ActorContext, publicId: string, expectedVersion: number) {
    const run = await tx.payrollRun.findFirst({ where: { companyId: context.companyId, publicId } });
    if (!run) throw new PayrollError("NOT_FOUND");
    if (run.version !== expectedVersion) throw new PayrollError("VERSION_CONFLICT");
    if (run.encryptedSnapshot && this.vault.snapshotHash(run.encryptedSnapshot) !== run.snapshotHash) throw new PayrollError("SNAPSHOT_CHANGED");
    return run;
  }
  private async translateFinancial<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (error) {
      if (error instanceof PayrollAdvanceError) throw new PayrollError(error.reason === "SETTLEMENT_EXCEEDS_BALANCE" ? "ADVANCE_BALANCE_CHANGED" : error.reason);
      if (error instanceof SourceAccrualError) throw new PayrollError(error.reason);
      if (error instanceof SourcePaymentDraftError) throw new PayrollError(`PAYMENT_${error.reason}`);
      throw error;
    }
  }

  /** ADR-030: owner posts the aggregate accrual of an approved run. */
  postRun(context: ActorContext, publicId: string, input: { expectedVersion: number; idempotencyKey: string }) {
    const ports = this.ports();
    return this.command(context, "POST_PAYROLL_RUN", input.idempotencyKey, { publicId, ...input }, async tx => this.translateFinancial(async () => {
      await this.configuration(tx, context, true);
      await this.scope(tx, context.companyId);
      const run = await this.lockedRun(tx, context, publicId, input.expectedVersion);
      if (run.status !== "APPROVED" || !run.encryptedSnapshot || run.accrualDocumentId) throw new PayrollError("INVALID_STATE");
      const snapshot = this.vault.open({ companyId: context.companyId, kind: "RUN", publicId }, run.encryptedSnapshot, snapshotSchema);
      const period = iso(run.periodStart).slice(0, 7);
      const documentDate = lastDay(run);
      // ADR-090: expense net of absence/penalty, payable net, withholdings to their liability.
      const lines = payrollAccrualLines(accrualTotals(snapshot), await this.branchAllocations(tx, context.companyId, snapshot));
      if (!lines.length) throw new PayrollError("NOTHING_TO_POST");
      // ADR-109: advance rows are locked before the period and documents, as every advance command does.
      const recoveries = advanceRecoveries(snapshot);
      if (recoveries.length) await this.advances().recover(tx, context, { payrollRunId: publicId, settledOn: documentDate,
        description: `Payroll ${period}`, recoveries });
      const accrual = await ports.accruals.post(tx, { companyId: context.companyId, actorUserId: context.userId,
        documentType: "PAYROLL_ACCRUAL", documentDate, description: `Payroll ${period}`, lines });
      const changed = await tx.payrollRun.updateMany({ where: { id: run.id, companyId: context.companyId, version: input.expectedVersion },
        data: { status: "POSTED", accrualDocumentId: accrual.documentId, version: { increment: 1 } } });
      if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_RUN_POSTED", publicId, run.version + 1);
      return { id: publicId, version: run.version + 1 };
    }));
  }

  /** ADR-035 phase 3b-3: each branch's share of the run's salary expense, by the employees' current branches. */
  private async branchAllocations(tx: Prisma.TransactionClient, companyId: bigint, snapshot: PayrollSnapshot) {
    const branches = await this.employees.branches(tx, companyId, snapshot.employees.map(row => row.employeeId));
    try {
      return payrollBranchAllocations(snapshot.employees.map(row => ({
        branchId: branches.get(row.employeeId) ?? null,
        // A v1 snapshot predates deductions: the expense is the net pay.
        expense: "adjustments" in row ? payrollEmployeeExpense(row.grossEarnings, row.adjustments) : row.netPayable,
      })));
    } catch (error) {
      // An employee whose reductions exceed their earnings has no expense of their
      // own to allocate: the whole run then stays in the head office.
      if (error instanceof Error && error.message === "NEGATIVE_PAYROLL_EXPENSE") return [];
      throw error;
    }
  }

  /** ADR-030: reverse the accrual while no payment voucher is live, returning the run to APPROVED. */
  reverseRun(context: ActorContext, publicId: string, input: { expectedVersion: number; reversalDate: string; idempotencyKey: string }) {
    const ports = this.ports();
    return this.command(context, "REVERSE_PAYROLL_RUN", input.idempotencyKey, { publicId, ...input }, async tx => this.translateFinancial(async () => {
      await this.configuration(tx, context, true);
      await this.scope(tx, context.companyId);
      const run = await this.lockedRun(tx, context, publicId, input.expectedVersion);
      if (run.status !== "POSTED" || !run.accrualDocumentId) throw new PayrollError("INVALID_STATE");
      if (run.paymentId) {
        const payment = await ports.payments.find(tx, context.companyId, run.paymentId);
        if (payment && !SETTLED_PAYMENT_STATES.has(payment.status)) throw new PayrollError("PAYMENT_EXISTS");
      }
      await ports.advances?.undo(tx, context, { payrollRunId: publicId, reversalDate: date(input.reversalDate) });
      await ports.accruals.reverse(tx, { companyId: context.companyId, actorUserId: context.userId,
        documentId: run.accrualDocumentId, reversalDate: date(input.reversalDate),
        description: `Payroll ${iso(run.periodStart).slice(0, 7)} reversal` });
      const changed = await tx.payrollRun.updateMany({ where: { id: run.id, companyId: context.companyId, version: input.expectedVersion },
        data: { status: "APPROVED", accrualDocumentId: null, paymentId: null, version: { increment: 1 } } });
      if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_RUN_REVERSED", publicId, run.version + 1);
      return { id: publicId, version: run.version + 1 };
    }));
  }

  /** ADR-030: prepare a DRAFT payment voucher for the net payable; Payments posts it. */
  preparePayment(context: ActorContext, publicId: string, input: { expectedVersion: number; documentDate: string;
    cashBankAccountId: bigint; paymentMethodId: bigint; referenceNumber?: string | null | undefined; idempotencyKey: string }) {
    const ports = this.ports();
    const fingerprint = { publicId, ...input, cashBankAccountId: input.cashBankAccountId.toString(), paymentMethodId: input.paymentMethodId.toString() };
    return this.command(context, "PREPARE_PAYROLL_PAYMENT", input.idempotencyKey, fingerprint, async tx => this.translateFinancial(async () => {
      await this.configuration(tx, context, true);
      await this.scope(tx, context.companyId);
      const run = await this.lockedRun(tx, context, publicId, input.expectedVersion);
      if (run.status !== "POSTED" || !run.accrualDocumentId || !run.encryptedSnapshot) throw new PayrollError("INVALID_STATE");
      if (run.paymentId) {
        const existing = await ports.payments.find(tx, context.companyId, run.paymentId);
        if (existing && !SETTLED_PAYMENT_STATES.has(existing.status)) throw new PayrollError("PAYMENT_EXISTS");
      }
      const snapshot = this.vault.open({ companyId: context.companyId, kind: "RUN", publicId }, run.encryptedSnapshot, snapshotSchema);
      if (!/[1-9]/.test(snapshot.netPayable)) throw new PayrollError("NOTHING_TO_PAY");
      const accrual = await ports.accruals.find(tx, context.companyId, run.accrualDocumentId, { settlementLineNumber: PAYROLL_PAYABLE_LINE_NUMBER });
      if (!accrual || accrual.status !== "POSTED" || !accrual.liabilityAccountId) throw new PayrollError("INVALID_STATE");
      if (date(input.documentDate) < date(accrual.documentDate)) throw new PayrollError("PAYMENT_BEFORE_ACCRUAL");
      const period = iso(run.periodStart).slice(0, 7);
      const payment = await ports.payments.createDraft(tx, context, { documentDate: input.documentDate,
        description: `Payroll ${period}`, counterAccountId: accrual.liabilityAccountId,
        cashBankAccountId: input.cashBankAccountId, paymentMethodId: input.paymentMethodId,
        amount: snapshot.netPayable, referenceNumber: input.referenceNumber ?? null, counterpartyName: `Payroll ${period}` });
      const changed = await tx.payrollRun.updateMany({ where: { id: run.id, companyId: context.companyId, version: input.expectedVersion },
        data: { paymentId: payment.paymentId, version: { increment: 1 } } });
      if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_PAYMENT_PREPARED", publicId, run.version + 1);
      return { id: publicId, version: run.version + 1, paymentId: payment.paymentId.toString() };
    }));
  }

  private adjustments(companyId: bigint, run: PayrollRun): PayrollAdjustment[] {
    return run.encryptedAdjustments
      ? this.vault.open({ companyId, kind: "RUN_ADJUSTMENTS", publicId: run.publicId }, run.encryptedAdjustments, payrollAdjustmentsSchema)
      : [];
  }

  /**
   * ADR-090: owner replaces the run's one-off earnings and deductions while it is
   * DRAFT or CALCULATED. Any change returns a calculated run to DRAFT so the
   * approved snapshot always reflects the inputs.
   */
  setAdjustments(context: ActorContext, publicId: string, input: { expectedVersion: number; idempotencyKey: string;
    adjustments: { employeeId: string; category: PayrollAdjustmentCategory; amount: string; note?: string | null | undefined;
      advanceId?: string | null | undefined }[] }) {
    return this.command(context, "SET_PAYROLL_RUN_ADJUSTMENTS", input.idempotencyKey, { publicId, ...input }, async tx => {
      const config = await this.configuration(tx, context, true);
      await this.scope(tx, context.companyId);
      const run = await this.lockedRun(tx, context, publicId, input.expectedVersion);
      if (!ADJUSTABLE_STATES.has(run.status)) throw new PayrollError("INVALID_STATE");
      const adjustments = payrollAdjustmentsSchema.safeParse(input.adjustments.map(row => ({ id: randomUUID(), employeeId: row.employeeId,
        category: row.category, amount: row.amount, note: row.note?.trim() ? row.note.trim() : null,
        ...(row.advanceId ? { advanceId: row.advanceId } : {}) })));
      if (!adjustments.success) throw new PayrollError("INVALID_ADJUSTMENT");
      const scale = config.currencyDecimals;
      for (const row of adjustments.data) {
        if (!/[1-9]/.test(row.amount) || (row.amount.split(".")[1]?.length ?? 0) > scale) throw new PayrollError("INVALID_ADJUSTMENT");
        const employee = await this.employees.find(tx, context.companyId, row.employeeId);
        if (!employee) throw new PayrollError("EMPLOYEE_NOT_FOUND");
      }
      await this.assertRecoverable(tx, context.companyId, run, adjustments.data, config.currencyCode);
      const sealed = adjustments.data.length
        ? this.vault.seal({ companyId: context.companyId, kind: "RUN_ADJUSTMENTS", publicId }, adjustments.data) : Prisma.DbNull;
      const changed = await tx.payrollRun.updateMany({ where: { id: run.id, companyId: context.companyId, version: input.expectedVersion },
        data: { status: "DRAFT", encryptedAdjustments: sealed, encryptedSnapshot: Prisma.DbNull, snapshotHash: null, employeeCount: 0,
          version: { increment: 1 } } });
      if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_RUN_ADJUSTMENTS_SET", publicId, run.version + 1);
      return { id: publicId, version: run.version + 1 };
    });
  }

  /**
   * ADR-109: balances this run may still recover. What other unposted runs plan to
   * recover is taken off, because an approved run can no longer be changed.
   */
  private async recoverableAdvances(tx: Prisma.TransactionClient, companyId: bigint, run: PayrollRun, currencyCode: string) {
    const planned = new Map<string, Prisma.Decimal>();
    const others = await tx.payrollRun.findMany({ where: { companyId, id: { not: run.id }, status: { not: "POSTED" } } });
    for (const other of others) {
      for (const row of this.adjustments(companyId, other)) {
        if (row.advanceId) planned.set(row.advanceId, (planned.get(row.advanceId) ?? new Prisma.Decimal(0)).add(row.amount));
      }
    }
    return (await this.advances().open(tx, companyId, lastDay(run)))
      .filter(row => row.currencyCode === currencyCode)
      .map(row => ({ ...row, available: new Prisma.Decimal(row.outstandingAmount).sub(planned.get(row.advanceId) ?? 0) }))
      .filter(row => row.available.gt(0));
  }

  private async assertRecoverable(tx: Prisma.TransactionClient, companyId: bigint, run: PayrollRun, adjustments: readonly PayrollAdjustment[], currencyCode: string) {
    const recoveries = adjustments.filter(row => row.category === "ADVANCE_RECOVERY" || row.advanceId);
    if (!recoveries.length) return;
    // One line per advance keeps one settlement per advance and run.
    if (recoveries.some(row => row.category !== "ADVANCE_RECOVERY" || !row.advanceId)
      || new Set(recoveries.map(row => row.advanceId)).size !== recoveries.length) throw new PayrollError("INVALID_ADJUSTMENT");
    const open = new Map((await this.recoverableAdvances(tx, companyId, run, currencyCode)).map(row => [row.advanceId, row]));
    for (const row of recoveries) {
      const advance = open.get(row.advanceId!);
      if (!advance || advance.employeeId !== row.employeeId || advance.available.lt(row.amount)) throw new PayrollError("ADVANCE_RECOVERY_INVALID");
    }
  }

  /** ADR-109: open advances of the run's employees, with the amount to withhold this month. */
  openAdvances(context: ActorContext, publicId: string) {
    return this.prisma.$transaction(async tx => {
      const config = await this.configuration(tx, context, true);
      const run = await tx.payrollRun.findFirst({ where: { companyId: context.companyId, publicId } });
      if (!run) throw new PayrollError("NOT_FOUND");
      const agreements = await tx.payrollPayAgreement.findMany({ where: { companyId: context.companyId,
        startsOn: { lt: run.periodEndExclusive }, OR: [{ endsBefore: null }, { endsBefore: { gt: run.periodStart } }] }, select: { employeeId: true } });
      const paid = new Map<string, { employeeNumber: string; nameAr: string }>();
      for (const { employeeId } of agreements) {
        const employee = await this.employees.findById(tx, context.companyId, employeeId);
        if (employee) paid.set(employee.publicId, employee);
      }
      const suggested = (row: PayrollOpenAdvance & { available: Prisma.Decimal }) =>
        Prisma.Decimal.min(row.available, row.installmentAmount ?? row.available);
      return { data: (await this.recoverableAdvances(tx, context.companyId, run, config.currencyCode)).flatMap(row => {
        const employee = paid.get(row.employeeId);
        return employee ? [{ advanceId: row.advanceId, employeeId: row.employeeId, employeeNumber: employee.employeeNumber, nameAr: employee.nameAr,
          purpose: row.purpose, dueOn: row.dueOn, outstandingAmount: row.outstandingAmount,
          availableAmount: row.available.toFixed(config.currencyDecimals), suggestedAmount: suggested(row).toFixed(config.currencyDecimals) }] : [];
      }) };
    });
  }

  private async scope(tx: Prisma.TransactionClient, companyId: bigint) {
    await tx.payrollCompanyScope.upsert({ where: { companyId }, create: { companyId }, update: {} });
    await tx.$queryRaw`SELECT company_id FROM payroll_company_scopes WHERE company_id = ${companyId} FOR UPDATE`;
  }
  private async configuration(tx: Prisma.TransactionClient, context: ActorContext, ownerRequired = false) {
    const config = await this.company.get(tx, context.companyId);
    if (!config) throw new PayrollError("COMPANY_UNAVAILABLE");
    const isOwner = await this.owners.isOwner(tx, context, config.organizationId);
    if (ownerRequired && !isOwner) throw new PayrollError("OWNER_REQUIRED");
    return { ...config, isOwner };
  }
  private command<T>(context: ActorContext, operation: string, key: string, input: unknown, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.commands.execute({ context, operation, key, fingerprint: this.vault.fingerprint(JSON.stringify(input)),
      errors: { mismatch: () => new PayrollError("IDEMPOTENCY_MISMATCH"), inProgress: () => new PayrollError("IDEMPOTENCY_IN_PROGRESS") } }, work);
  }
  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: string, version: number) {
    return appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId, action,
      entityType: "PAYROLL", entityId: id, details: { version } } });
  }

  capabilities(context: ActorContext) {
    return this.prisma.$transaction(async tx => {
      const config = await this.configuration(tx, context);
      return { canReadPrivate: config.isOwner, currencyCode: config.currencyCode, currencyDecimals: config.currencyDecimals };
    });
  }
  listEmployees(context: ActorContext, search?: string) {
    return this.prisma.$transaction(async tx => {
      await this.configuration(tx, context, true);
      const rows = await this.employees.list(tx, context.companyId, search);
      return { data: rows.map(row => ({ id: row.publicId, employeeNumber: row.employeeNumber, nameAr: row.nameAr })) };
    });
  }

  async createAgreement(context: ActorContext, input: { employeeId: string; startsOn: string; endsBefore?: string | null;
    basicSalary: string; fixedAllowance?: string | null; fixedDeduction?: string | null; idempotencyKey: string }) {
    // Authorization is repeated before idempotency lookup, including a replay after owner revocation.
    await this.prisma.$transaction(tx => this.configuration(tx, context, true));
    return this.command(context, "CREATE_PAYROLL_AGREEMENT", input.idempotencyKey, input, async tx => {
      const config = await this.configuration(tx, context, true);
      await this.scope(tx, context.companyId);
      const employee = await this.employees.find(tx, context.companyId, input.employeeId);
      if (!employee) throw new PayrollError("EMPLOYEE_NOT_FOUND");
      const locked = (await this.employees.lock(tx, context.companyId, [employee.id]))[0];
      // Approved leave does not stop pay (ADR-050); an unpaid absence is an ABSENCE adjustment.
      if (!locked || locked.status === "TERMINATED") throw new PayrollError("EMPLOYEE_NOT_ELIGIBLE");
      const startsOn = date(input.startsOn);
      const endsBefore = input.endsBefore ? date(input.endsBefore) : null;
      if (startsOn < locked.hireDate || (endsBefore && endsBefore <= startsOn)) throw new PayrollError("INVALID_PERIOD");
      if (await tx.payrollRun.findFirst({ where: { companyId: context.companyId, status: { not: "DRAFT" },
        periodEndExclusive: { gt: startsOn }, ...(endsBefore ? { periodStart: { lt: endsBefore } } : {}) }, select: { id: true } })) {
        throw new PayrollError("CALCULATED_PERIOD_PROTECTED");
      }
      const overlap = await tx.payrollPayAgreement.findFirst({ where: { companyId: context.companyId, employeeId: employee.id,
        ...(endsBefore ? { startsOn: { lt: endsBefore } } : {}), OR: [{ endsBefore: null }, { endsBefore: { gt: startsOn } }] }, select: { id: true } });
      if (overlap) throw new PayrollError("AGREEMENT_OVERLAP");
      // Use the exact-money kernel for input validation without claiming a payable payroll period.
      const terms: PayrollTerms = { basicSalary: input.basicSalary, fixedAllowance: input.fixedAllowance ?? null, fixedDeduction: input.fixedDeduction ?? null };
      const syntheticEnd = new Date(startsOn.getTime() + 86_400_000);
      // ADR-090: the fixed deduction may not exceed basic salary plus fixed allowance.
      calculateCoveredPayrollPreview({ companyId: String(context.companyId), currencyCode: config.currencyCode,
        currencyDecimals: config.currencyDecimals, periodStart: iso(startsOn), periodEndExclusive: iso(syntheticEnd),
        components: payrollComponents,
        employees: [{ employeeId: employee.publicId, agreementVersion: 1, currencyCode: config.currencyCode, lines: payrollLines(terms, []) }] }, [{ employeeId: employee.publicId, employmentStart: iso(locked.hireDate), employmentEndExclusive: null,
          agreementStart: iso(startsOn), agreementEndExclusive: null }]);
      const publicId = randomUUID();
      await tx.payrollPayAgreement.create({ data: { publicId, companyId: context.companyId, employeeId: employee.id,
        currencyId: config.currencyId, startsOn, endsBefore, createdById: context.userId,
        encryptedTerms: this.vault.seal({ companyId: context.companyId, kind: "AGREEMENT", publicId }, terms) } });
      await this.audit(tx, context, "PAYROLL_AGREEMENT_CREATED", publicId, 0);
      return { id: publicId, version: 0 };
    });
  }

  async endAgreement(context: ActorContext, publicId: string, input: { expectedVersion: number; endsBefore: string; idempotencyKey: string }) {
    await this.prisma.$transaction(tx => this.configuration(tx, context, true));
    return this.command(context, "END_PAYROLL_AGREEMENT", input.idempotencyKey, { publicId, ...input }, async tx => {
      await this.configuration(tx, context, true);
      await this.scope(tx, context.companyId);
      const agreement = await tx.payrollPayAgreement.findFirst({ where: { companyId: context.companyId, publicId } });
      if (!agreement) throw new PayrollError("NOT_FOUND");
      if (agreement.version !== input.expectedVersion) throw new PayrollError("VERSION_CONFLICT");
      const endsBefore = date(input.endsBefore);
      if (endsBefore <= agreement.startsOn || (agreement.endsBefore && endsBefore >= agreement.endsBefore)) throw new PayrollError("INVALID_PERIOD");
      // Do not retrospectively change coverage of a calculated or submitted payroll.
      const affectedRun = await tx.payrollRun.findFirst({ where: { companyId: context.companyId,
        status: { not: "DRAFT" }, periodEndExclusive: { gt: endsBefore },
        ...(agreement.endsBefore ? { periodStart: { lt: agreement.endsBefore } } : {}) }, select: { id: true } });
      if (affectedRun) throw new PayrollError("CALCULATED_PERIOD_PROTECTED");
      const changed = await tx.payrollPayAgreement.updateMany({ where: { id: agreement.id, companyId: context.companyId, version: input.expectedVersion },
        data: { endsBefore, version: { increment: 1 } } });
      if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_AGREEMENT_ENDED", publicId, agreement.version + 1);
      return { id: publicId, version: agreement.version + 1 };
    });
  }

  listAgreements(context: ActorContext, page: number, pageSize: number) {
    return this.prisma.$transaction(async tx => {
      await this.configuration(tx, context, true);
      const where = { companyId: context.companyId };
      const [rows, total] = await Promise.all([tx.payrollPayAgreement.findMany({ where, orderBy: { id: "desc" },
        skip: (page - 1) * pageSize, take: pageSize }), tx.payrollPayAgreement.count({ where })]);
      const data = [];
      for (const row of rows) {
        const employee = await this.employees.findById(tx, context.companyId, row.employeeId);
        if (!employee) throw new PayrollError("EMPLOYEE_NOT_FOUND");
        const terms = this.vault.open({ companyId: context.companyId, kind: "AGREEMENT", publicId: row.publicId }, row.encryptedTerms, termsSchema);
        data.push({ id: row.publicId, employeeId: employee.publicId, employeeNumber: employee.employeeNumber, nameAr: employee.nameAr, startsOn: iso(row.startsOn),
          endsBefore: row.endsBefore ? iso(row.endsBefore) : null, version: row.version, ...terms });
      }
      return { data, meta: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
    });
  }

  createRun(context: ActorContext, input: { periodStart: string; periodEndExclusive: string; idempotencyKey: string }) {
    return this.command(context, "CREATE_PAYROLL_RUN", input.idempotencyKey, input, async tx => {
      const config = await this.configuration(tx, context);
      await this.scope(tx, context.companyId);
      const start = date(input.periodStart), end = date(input.periodEndExclusive);
      const expectedEnd = new Date(start); expectedEnd.setUTCMonth(expectedEnd.getUTCMonth() + 1);
      if (start.getUTCDate() !== 1 || iso(expectedEnd) !== iso(end)) throw new PayrollError("FULL_MONTH_REQUIRED");
      if (await tx.payrollRun.findFirst({ where: { companyId: context.companyId,
        periodStart: { lt: end }, periodEndExclusive: { gt: start } }, select: { id: true } })) throw new PayrollError("RUN_OVERLAP");
      const run = await tx.payrollRun.create({ data: { companyId: context.companyId, currencyId: config.currencyId,
        periodStart: start, periodEndExclusive: end, makerUserId: context.userId } });
      await this.audit(tx, context, "PAYROLL_RUN_CREATED", run.publicId, run.version);
      return { id: run.publicId, version: run.version };
    });
  }

  listRuns(context: ActorContext, page: number, pageSize: number) {
    return this.prisma.$transaction(async tx => {
      await this.configuration(tx, context);
      const where = { companyId: context.companyId };
      const [rows, total] = await Promise.all([tx.payrollRun.findMany({ where, orderBy: { id: "desc" },
        skip: (page - 1) * pageSize, take: pageSize }), tx.payrollRun.count({ where })]);
      return { data: rows.map(metadata), meta: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
    });
  }
  getRun(context: ActorContext, publicId: string) {
    return this.prisma.$transaction(async tx => {
      const config = await this.configuration(tx, context);
      const run = await tx.payrollRun.findFirst({ where: { companyId: context.companyId, publicId } });
      if (!run) throw new PayrollError("NOT_FOUND");
      if (run.encryptedSnapshot && this.vault.snapshotHash(run.encryptedSnapshot) !== run.snapshotHash) throw new PayrollError("SNAPSHOT_CHANGED");
      const details = config.isOwner && run.encryptedSnapshot
        ? this.vault.open({ companyId: context.companyId, kind: "RUN", publicId }, run.encryptedSnapshot, snapshotSchema) : null;
      let adjustments: (PayrollAdjustment & { employeeNumber: string; nameAr: string })[] | null = null;
      if (config.isOwner) {
        adjustments = [];
        for (const row of this.adjustments(context.companyId, run)) {
          const employee = await this.employees.find(tx, context.companyId, row.employeeId);
          adjustments.push({ ...row, employeeNumber: employee?.employeeNumber ?? "", nameAr: employee?.nameAr ?? "" });
        }
      }
      return { run: metadata(run), details, adjustments, financial: await this.financialState(tx, run) };
    });
  }

  calculateRun(context: ActorContext, publicId: string, input: { expectedVersion: number; idempotencyKey: string }) {
    return this.command(context, "CALCULATE_PAYROLL_RUN", input.idempotencyKey, { publicId, ...input }, async tx => {
      const config = await this.configuration(tx, context);
      await this.scope(tx, context.companyId);
      const run = await tx.payrollRun.findFirst({ where: { companyId: context.companyId, publicId } });
      if (!run) throw new PayrollError("NOT_FOUND");
      if (run.version !== input.expectedVersion) throw new PayrollError("VERSION_CONFLICT");
      if (run.makerUserId !== context.userId) throw new PayrollError("MAKER_REQUIRED");
      if (!["DRAFT", "CALCULATED"].includes(run.status)) throw new PayrollError("INVALID_STATE");
      if (run.currencyId !== config.currencyId) throw new PayrollError("CURRENCY_CHANGED");
      const agreements = await tx.payrollPayAgreement.findMany({ where: { companyId: context.companyId,
        startsOn: { lt: run.periodEndExclusive }, OR: [{ endsBefore: null }, { endsBefore: { gt: run.periodStart } }] },
        orderBy: [{ employeeId: "asc" }, { id: "asc" }], take: 201 });
      if (!agreements.length || agreements.length > 200) throw new PayrollError("AGREEMENTS_REQUIRED_OR_LIMIT");
      const employees = await this.employees.lock(tx, context.companyId, agreements.map(row => row.employeeId));
      const adjustments = this.adjustments(context.companyId, run);
      const rows = agreements.map(agreement => {
        const employee = employees.find(item => item.id === agreement.employeeId);
        if (!employee || employee.status === "TERMINATED" || employee.terminationDate) throw new PayrollError("EMPLOYEE_NOT_ELIGIBLE");
        if (agreement.currencyId !== config.currencyId) throw new PayrollError("CURRENCY_CHANGED");
        const terms = this.vault.open({ companyId: context.companyId, kind: "AGREEMENT", publicId: agreement.publicId }, agreement.encryptedTerms, termsSchema);
        return { employee, agreement, terms, adjustments: adjustments.filter(row => row.employeeId === employee.publicId) };
      });
      // ADR-090: an adjustment for an employee outside this run's agreements is a stale input, not a silent drop.
      if (adjustments.some(row => !rows.some(item => item.employee.publicId === row.employeeId))) throw new PayrollError("ADJUSTMENT_EMPLOYEE_NOT_IN_RUN");
      const calculation = calculateCoveredPayrollPreview({ companyId: String(context.companyId), currencyCode: config.currencyCode,
        currencyDecimals: config.currencyDecimals, periodStart: iso(run.periodStart), periodEndExclusive: iso(run.periodEndExclusive),
        components: payrollComponents,
        employees: rows.map(({ employee, agreement, terms, adjustments: own }) => ({ employeeId: employee.publicId, agreementVersion: agreement.version + 1,
          currencyCode: config.currencyCode, lines: payrollLines(terms, own) })) },
      rows.map(({ employee, agreement }) => ({ employeeId: employee.publicId, employmentStart: iso(employee.hireDate), employmentEndExclusive: null,
        agreementStart: iso(agreement.startsOn), agreementEndExclusive: agreement.endsBefore ? iso(agreement.endsBefore) : null })));
      const totals = payrollPostingTotals(calculation);
      const snapshot = { schemaVersion: 2 as const, currencyCode: config.currencyCode, grossEarnings: calculation.grossEarnings,
        expenseReductions: totals.expenseReductions, withholdings: totals.withholdings, totalDeductions: calculation.totalDeductions,
        netPayable: calculation.netPayable, employees: rows.map(({ employee, agreement, terms, adjustments: own }) => {
          const calculated = calculation.employees.find(item => item.employeeId === employee.publicId)!;
          return { employeeId: employee.publicId, employeeNumber: employee.employeeNumber, nameAr: employee.nameAr,
            agreementId: agreement.publicId, agreementVersion: agreement.version, ...terms,
            adjustments: own.map(row => ({ category: row.category, kind: payrollAdjustmentKind(row.category), amount: row.amount, note: row.note,
              ...(row.advanceId ? { advanceId: row.advanceId } : {}) })),
            grossEarnings: calculated.grossEarnings, totalDeductions: calculated.totalDeductions, netPayable: calculated.netPayable };
        }) };
      const encryptedSnapshot = this.vault.seal({ companyId: context.companyId, kind: "RUN", publicId }, snapshot);
      await tx.payrollRunSnapshot.create({ data: { runId: run.id, companyId: context.companyId, runVersion: run.version + 1,
        encryptedSnapshot, snapshotHash: this.vault.snapshotHash(encryptedSnapshot) } });
      const changed = await tx.payrollRun.updateMany({ where: { id: run.id, companyId: context.companyId, version: input.expectedVersion },
        data: { status: "CALCULATED", employeeCount: rows.length, encryptedSnapshot,
          snapshotHash: this.vault.snapshotHash(encryptedSnapshot), version: { increment: 1 } } });
      if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_RUN_CALCULATED", publicId, run.version + 1);
      return { id: publicId, version: run.version + 1 };
    });
  }

  async requestApprovalInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: { subjectId: string; expectedVersion: number }) {
    await this.configuration(tx, context);
    await this.scope(tx, context.companyId);
    const run = await tx.payrollRun.findFirst({ where: { companyId: context.companyId, publicId: input.subjectId } });
    if (!run) throw new PayrollError("NOT_FOUND");
    if (run.makerUserId !== context.userId) throw new PayrollError("MAKER_REQUIRED");
    if (run.version !== input.expectedVersion) throw new PayrollError("VERSION_CONFLICT");
    if (run.status !== "CALCULATED" || !run.snapshotHash || !run.encryptedSnapshot) throw new PayrollError("INVALID_STATE");
    await tx.payrollRun.update({ where: { id: run.id }, data: { status: "AWAITING_APPROVAL", version: { increment: 1 } } });
    await this.audit(tx, context, "PAYROLL_RUN_SUBMITTED", run.publicId, run.version + 1);
    return { subjectId: run.publicId, subjectVersion: run.version + 1,
      subjectSnapshotHashSha256: Buffer.from(run.snapshotHash, "hex") };
  }

  async decideInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference, approve: boolean) {
    await this.configuration(tx, context, true);
    await this.scope(tx, context.companyId);
    const run = await tx.payrollRun.findFirst({ where: { companyId: context.companyId, publicId: input.subjectId } });
    if (!run) throw new PayrollError("NOT_FOUND");
    if (run.makerUserId === context.userId) throw new PayrollError("MAKER_CHECKER_VIOLATION");
    if (run.version !== input.subjectVersion) throw new PayrollError("VERSION_CONFLICT");
    if (run.status !== "AWAITING_APPROVAL" || !run.snapshotHash || !run.encryptedSnapshot) throw new PayrollError("INVALID_STATE");
    if (run.snapshotHash !== Buffer.from(input.subjectSnapshotHashSha256).toString("hex")) throw new PayrollError("SNAPSHOT_CHANGED");
    if (this.vault.snapshotHash(run.encryptedSnapshot) !== run.snapshotHash) throw new PayrollError("SNAPSHOT_CHANGED");
    const snapshot = this.vault.open({ companyId: context.companyId, kind: "RUN", publicId: run.publicId }, run.encryptedSnapshot, snapshotSchema);
    if (approve) {
      const employeeIds: bigint[] = [];
      for (const row of snapshot.employees) {
        const employee = await this.employees.find(tx, context.companyId, row.employeeId);
        if (!employee) throw new PayrollError("EMPLOYEE_NOT_ELIGIBLE");
        employeeIds.push(employee.id);
      }
      const employees = await this.employees.lock(tx, context.companyId, employeeIds);
      if (employees.length !== snapshot.employees.length || employees.some(employee => employee.status === "TERMINATED"
        || employee.terminationDate !== null || employee.hireDate > run.periodStart)) throw new PayrollError("EMPLOYEE_NOT_ELIGIBLE");
    }
    const changed = await tx.payrollRun.updateMany({ where: { id: run.id, companyId: context.companyId, version: input.subjectVersion }, data: {
      status: approve ? "APPROVED" : "DRAFT", approvedByUserId: approve ? context.userId : null,
      ...(approve ? {} : { encryptedSnapshot: Prisma.DbNull, snapshotHash: null, employeeCount: 0 }), version: { increment: 1 },
    } });
    if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
    await this.audit(tx, context, approve ? "PAYROLL_RUN_APPROVED" : "PAYROLL_RUN_RETURNED", run.publicId, run.version + 1);
  }
}
