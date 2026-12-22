import { Prisma, type EmployeeAdvanceSettlementKind, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import {
  SourceAccrualError,
  type SourceAccrualLine,
  type SourceAccrualPort,
} from "../core-accounting/source-accruals/source-accrual-port.js";
import type { ActorContext } from "../platform/actor-context.js";
import { tableToCsv, tableToPdf, tableToXlsx } from "../reports/financial-statement-exporter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import type {
  EmployeeAdvanceCashPort,
  EmployeeAdvanceCostCenterPort,
  EmployeeAdvanceCurrencyPort,
  EmployeeAdvanceEmployeePort,
} from "./employee-advance-reference-ports.js";

export type EmployeeAdvanceFailureReason =
  | "ADVANCE_NOT_FOUND"
  | "SETTLEMENT_NOT_FOUND"
  | "ADVANCE_EMPLOYEE_NOT_FOUND"
  | "ADVANCE_EMPLOYEE_INACTIVE"
  | "BASE_CURRENCY_NOT_FOUND"
  | "CURRENCY_CHANGED"
  | "INVALID_ADVANCE_AMOUNT"
  | "INVALID_CASH_BANK_ACCOUNT"
  | "ADVANCE_INVALID_STATE"
  | "VERSION_CONFLICT"
  | "SETTLEMENT_EXCEEDS_BALANCE"
  | "SETTLEMENT_BEFORE_PAYMENT"
  | "SETTLEMENTS_EXIST"
  | "SETTLEMENT_FROM_PAYROLL"
  | "INVALID_INSTALLMENT_AMOUNT"
  | "REVERSAL_BEFORE_DOCUMENT"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS"
  | `POSTING_${string}`;

export class EmployeeAdvanceError extends Error {
  constructor(public readonly reason: EmployeeAdvanceFailureReason) {
    super(reason);
    this.name = "EmployeeAdvanceError";
  }
}

type Command = { version: number; idempotencyKey: string };
export type EmployeeAdvanceSettlementInput = Command & {
  kind: EmployeeAdvanceSettlementKind;
  amount: string;
  settledOn: string;
  description: string;
  cashBankAccountId?: bigint | undefined;
  costCenterId?: bigint | undefined;
};

const advanceInclude = {
  document: { select: { documentNumber: true } },
  settlements: { orderBy: { id: "asc" as const }, include: { document: { select: { documentNumber: true } } } },
} as const;
type AdvanceRow = Prisma.EmployeeAdvanceGetPayload<{ include: typeof advanceInclude }>;

const dateValue = (value: string) => new Date(`${value}T00:00:00.000Z`);
const dateString = (value: Date) => value.toISOString().slice(0, 10);
const fingerprintJson = (value: unknown) => JSON.stringify(value, (_name, item) => typeof item === "bigint" ? item.toString() : item);

function advanceJson(row: AdvanceRow) {
  return {
    id: row.publicId,
    employee: { employeeNumber: row.employeeNumberSnapshot, nameAr: row.employeeNameSnapshot },
    kind: row.kind,
    status: row.status,
    currency: { code: row.currencyCode, decimals: row.currencyDecimals },
    amount: row.amount.toFixed(4),
    installmentAmount: row.installmentAmount?.toFixed(4) ?? null,
    settledAmount: row.settledAmount.toFixed(4),
    // Only money that left the cash account is owed back.
    outstandingAmount: (row.status === "PAID" ? row.amount.sub(row.settledAmount) : new Prisma.Decimal(0)).toFixed(4),
    purpose: row.purpose,
    dueOn: row.dueOn ? dateString(row.dueOn) : null,
    paidOn: row.paidOn ? dateString(row.paidOn) : null,
    documentNumber: row.document?.documentNumber ?? null,
    cancelReason: row.cancelReason,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    settlements: row.settlements.map((item) => ({
      id: item.publicId,
      kind: item.kind,
      amount: item.amount.toFixed(4),
      settledOn: dateString(item.settledOn),
      description: item.description,
      documentNumber: item.document.documentNumber,
      reversedOn: item.reversedOn ? dateString(item.reversedOn) : null,
      fromPayroll: item.payrollRunPublicId !== null,
    })),
  };
}

/**
 * ADR-093: money handed to an employee and how it comes back. Every movement is
 * one EMPLOYEE_ADVANCE journal posted by Core Accounting against the
 * EMPLOYEE_ADVANCES account; this context never writes ledger tables.
 */
export class EmployeeAdvanceService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly employees: EmployeeAdvanceEmployeePort,
    private readonly costCenters: EmployeeAdvanceCostCenterPort,
    private readonly currencies: EmployeeAdvanceCurrencyPort,
    private readonly cash: EmployeeAdvanceCashPort,
    private readonly accruals: SourceAccrualPort,
  ) {
    this.commands = new IdempotentCommandExecutor(prisma, new TransactionExecutor(prisma));
  }

  private listWhere(context: ActorContext, input: {
    status?: "DRAFT" | "PAID" | "SETTLED" | "CANCELLED" | undefined;
    search?: string | undefined;
  }): Prisma.EmployeeAdvanceWhereInput {
    // SETTLED is a PAID advance with nothing left; the row keeps one lifecycle state.
    const settled = this.prisma.employeeAdvance.fields.settledAmount;
    return {
      companyId: context.companyId,
      ...(input.status === "SETTLED" ? { status: "PAID", amount: { equals: settled } }
        : input.status === "PAID" ? { status: "PAID", amount: { gt: settled } }
          : input.status ? { status: input.status } : {}),
      ...(input.search ? { OR: [
        { employeeNameSnapshot: { contains: input.search } },
        { employeeNumberSnapshot: { contains: input.search } },
      ] } : {}),
    };
  }

  async list(context: ActorContext, input: {
    page: number;
    pageSize: number;
    status?: "DRAFT" | "PAID" | "SETTLED" | "CANCELLED" | undefined;
    search?: string | undefined;
  }) {
    const where = this.listWhere(context, input);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.employeeAdvance.findMany({
        where,
        include: advanceInclude,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      });
      const total = await tx.employeeAdvance.count({ where });
      return {
        data: rows.map(advanceJson),
        meta: { page: input.page, pageSize: input.pageSize, total, totalPages: Math.ceil(total / input.pageSize) },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /**
   * CSV/XLSX/PDF of every advance matching the screen filters, with the same
   * amount, settled and outstanding figures as the list. No payroll or salary
   * data: only the advance register itself.
   */
  async exportList(
    context: ActorContext,
    input: { status?: "DRAFT" | "PAID" | "SETTLED" | "CANCELLED" | undefined; search?: string | undefined },
    format: "csv" | "xlsx" | "pdf",
  ) {
    const [rows, company] = await Promise.all([
      this.prisma.employeeAdvance.findMany({
        where: this.listWhere(context, input),
        include: { document: { select: { documentNumber: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { name: true } }),
    ]);
    const status = (row: (typeof rows)[number]) => row.status === "PAID" && row.amount.equals(row.settledAmount)
      ? "مسوّاة"
      : { DRAFT: "مسودة", PAID: "مصروفة وعليها رصيد", CANCELLED: "ملغاة" }[row.status];
    // The first three rows are the banner the shared PDF exporter reserves.
    const table = [
      [{ value: company.name, style: 1 }],
      [{ value: "سجل السلف والعهد", style: 1 }],
      [{ value: `${rows.length} سلفة أو عهدة` }],
      ["رقم الموظف", "الموظف", "النوع", "الغرض", "الحالة", "العملة", "المبلغ", "المسوّى", "المتبقي", "تاريخ الصرف", "موعد التسوية", "المستند"]
        .map((value) => ({ value, style: 2 })),
      ...rows.map((row) => [
        { value: row.employeeNumberSnapshot },
        { value: row.employeeNameSnapshot },
        { value: row.kind === "ADVANCE" ? "سلفة" : "عهدة" },
        { value: row.purpose },
        { value: status(row) },
        { value: row.currencyCode },
        { value: row.amount.toFixed(4), numeric: true, style: 4 },
        { value: row.settledAmount.toFixed(4), numeric: true, style: 4 },
        // Only money that left the cash account is owed back, as on screen.
        { value: (row.status === "PAID" ? row.amount.sub(row.settledAmount) : new Prisma.Decimal(0)).toFixed(4), numeric: true, style: 4 },
        { value: row.paidOn ? dateString(row.paidOn) : "" },
        { value: row.dueOn ? dateString(row.dueOn) : "" },
        { value: row.document?.documentNumber ?? "" },
      ]),
    ];
    const content = format === "csv" ? tableToCsv(table)
      : format === "xlsx" ? tableToXlsx(table, "سجل السلف والعهد")
        : await tableToPdf(table, "سجل السلف والعهد", company.name);
    return { content, filename: `employee-advances.${format}`, rowCount: rows.length };
  }

  /** What each employee still owes, from paid advances that are not fully settled. */
  async balances(context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const settled = this.prisma.employeeAdvance.fields.settledAmount;
      const where = { companyId: context.companyId, status: "PAID" as const, amount: { gt: settled } };
      const groups = await tx.employeeAdvance.groupBy({
        by: ["employeeId", "currencyCode", "currencyDecimals"],
        where,
        _sum: { amount: true, settledAmount: true },
        _min: { dueOn: true },
        _count: { _all: true },
      });
      const employees = new Map((await this.employees.byIds(tx, context.companyId, groups.map((group) => group.employeeId)))
        .map((employee) => [employee.id, employee]));
      const rows = groups.map((group) => {
        const employee = employees.get(group.employeeId)!;
        return {
          employee: { employeeNumber: employee.employeeNumber, nameAr: employee.nameAr },
          currency: { code: group.currencyCode, decimals: group.currencyDecimals },
          openCount: group._count._all,
          outstandingAmount: new Prisma.Decimal(group._sum.amount ?? 0).sub(group._sum.settledAmount ?? 0).toFixed(4),
          earliestDueOn: group._min.dueOn ? dateString(group._min.dueOn) : null,
        };
      });
      rows.sort((left, right) => left.employee.employeeNumber < right.employee.employeeNumber ? -1 : 1);
      return { data: rows };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async options(context: ActorContext, search?: string) {
    const [employees, costCenters] = await Promise.all([
      this.prisma.$transaction((tx) => this.employees.search(tx, context.companyId, search)),
      this.costCenters.listActiveInCompany(context.companyId),
    ]);
    return {
      employees: employees.map((row) => ({ id: row.publicId, employeeNumber: row.employeeNumber, nameAr: row.nameAr })),
      costCenters: costCenters.map((row) => ({ id: row.id.toString(), code: row.code, nameAr: row.nameAr, nameEn: row.nameEn })),
    };
  }

  create(context: ActorContext, input: {
    employeeId: string;
    kind: "ADVANCE" | "CUSTODY";
    amount: string;
    purpose: string;
    dueOn?: string | null | undefined;
    installmentAmount?: string | null | undefined;
    idempotencyKey: string;
  }) {
    return this.execute(context, "CREATE_EMPLOYEE_ADVANCE", input, 201, async (tx) => {
      const employee = await this.employees.lock(tx, context.companyId, input.employeeId);
      if (!employee) throw new EmployeeAdvanceError("ADVANCE_EMPLOYEE_NOT_FOUND");
      if (employee.status === "TERMINATED") throw new EmployeeAdvanceError("ADVANCE_EMPLOYEE_INACTIVE");
      const currency = await this.currencies.findBaseCurrency(tx, context.companyId);
      if (!currency) throw new EmployeeAdvanceError("BASE_CURRENCY_NOT_FOUND");
      const amount = this.amount(input.amount, currency.decimals);
      const installmentAmount = input.installmentAmount ? this.amount(input.installmentAmount, currency.decimals) : null;
      // Payroll recovers advances only; custody is accounted for by spending or returning it.
      if (installmentAmount && (input.kind !== "ADVANCE" || installmentAmount.gt(amount))) throw new EmployeeAdvanceError("INVALID_INSTALLMENT_AMOUNT");
      const row = await tx.employeeAdvance.create({
        data: {
          companyId: context.companyId,
          employeeId: employee.id,
          employeeNumberSnapshot: employee.employeeNumber,
          employeeNameSnapshot: employee.nameAr,
          kind: input.kind,
          currencyCode: currency.code,
          currencyDecimals: currency.decimals,
          amount,
          installmentAmount,
          purpose: input.purpose,
          dueOn: input.dueOn ? dateValue(input.dueOn) : null,
          createdById: context.userId,
        },
      });
      await this.audit(tx, context, "EMPLOYEE_ADVANCE_CREATED", row.publicId, {
        employeeNumber: employee.employeeNumber, kind: input.kind, amount: amount.toFixed(4),
      });
      return { id: row.publicId, version: row.version };
    });
  }

  cancel(context: ActorContext, publicId: string, input: Command & { reason: string }) {
    return this.execute(context, "CANCEL_EMPLOYEE_ADVANCE", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      if (row.status !== "DRAFT") throw new EmployeeAdvanceError("ADVANCE_INVALID_STATE");
      return this.save(tx, context, row, "EMPLOYEE_ADVANCE_CANCELLED",
        { status: "CANCELLED", cancelledAt: new Date(), cancelReason: input.reason }, { reason: input.reason });
    });
  }

  /** Dr EMPLOYEE_ADVANCES, Cr the cash or bank account. */
  pay(context: ActorContext, publicId: string, input: Command & { paidOn: string; cashBankAccountId: bigint }) {
    return this.execute(context, "PAY_EMPLOYEE_ADVANCE", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      if (row.status !== "DRAFT") throw new EmployeeAdvanceError("ADVANCE_INVALID_STATE");
      await this.assertCurrency(tx, context, row);
      const cash = await this.cashAccount(tx, context, input.cashBankAccountId);
      const amount = row.amount.toFixed(4);
      const document = await this.post(tx, context, {
        documentDate: input.paidOn,
        branchId: cash.branchId,
        description: `Employee advance ${row.employeeNumberSnapshot}`,
        lines: [
          { key: "EMPLOYEE_ADVANCES", side: "DEBIT", amount },
          { accountId: cash.ledgerAccountId, side: "CREDIT", amount },
        ],
      });
      return this.save(tx, context, row, "EMPLOYEE_ADVANCE_PAID", {
        status: "PAID", documentId: document.documentId, paidOn: dateValue(input.paidOn), cashBankAccountId: cash.id,
      }, { documentNumber: document.documentNumber, amount });
    });
  }

  /** Reverses the payment of an advance that has no live settlement; the advance ends cancelled. */
  reverse(context: ActorContext, publicId: string, input: Command & { reversalDate: string; reason: string }) {
    return this.execute(context, "REVERSE_EMPLOYEE_ADVANCE", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      if (row.status !== "PAID" || !row.documentId || !row.paidOn) throw new EmployeeAdvanceError("ADVANCE_INVALID_STATE");
      if (row.settledAmount.gt(0)) throw new EmployeeAdvanceError("SETTLEMENTS_EXIST");
      // Undone settlements still moved the account on their own dates.
      const latest = row.settlements.reduce((date, item) => item.reversedOn && item.reversedOn > date ? item.reversedOn : date, row.paidOn);
      const reversal = await this.reverseDocument(tx, context, row.documentId, latest, input.reversalDate,
        `Employee advance ${row.employeeNumberSnapshot} reversal`);
      return this.save(tx, context, row, "EMPLOYEE_ADVANCE_REVERSED",
        { status: "CANCELLED", cancelledAt: new Date(), cancelReason: input.reason },
        { documentNumber: reversal.reversalDocumentNumber, reason: input.reason });
    });
  }

  /** Cr EMPLOYEE_ADVANCES against returned cash, a payroll withholding, or company spending. */
  settle(context: ActorContext, publicId: string, input: EmployeeAdvanceSettlementInput) {
    return this.execute(context, "SETTLE_EMPLOYEE_ADVANCE", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      return this.settleLocked(tx, context, row, input);
    });
  }

  /** ADR-109: paid advances with a balance, for the payroll run to withhold from. */
  async openForPayroll(tx: Prisma.TransactionClient, companyId: bigint, paidOnOrBefore: Date) {
    const rows = await tx.employeeAdvance.findMany({
      where: { companyId, kind: "ADVANCE", status: "PAID", paidOn: { lte: paidOnOrBefore }, amount: { gt: this.prisma.employeeAdvance.fields.settledAmount } },
      orderBy: [{ paidOn: "asc" }, { id: "asc" }],
    });
    const employees = new Map((await this.employees.byIds(tx, companyId, [...new Set(rows.map((row) => row.employeeId))]))
      .map((employee) => [employee.id, employee.publicId]));
    return rows.map((row) => ({
      advanceId: row.publicId,
      employeeId: employees.get(row.employeeId)!,
      currencyCode: row.currencyCode,
      purpose: row.purpose,
      dueOn: row.dueOn ? dateString(row.dueOn) : null,
      outstandingAmount: row.amount.sub(row.settledAmount).toFixed(row.currencyDecimals),
      installmentAmount: row.installmentAmount?.toFixed(row.currencyDecimals) ?? null,
    }));
  }

  /** ADR-109: one SALARY_DEDUCTION settlement per advance, in the transaction that posts the payroll run. */
  async recoverFromPayroll(tx: Prisma.TransactionClient, context: ActorContext, input: {
    payrollRunId: string; settledOn: Date; description: string; recoveries: readonly { advanceId: string; employeeId: string; amount: string }[];
  }) {
    const rows = await this.lockAll(tx, context, input.recoveries.map((item) => item.advanceId));
    const employees = new Map((await this.employees.byIds(tx, context.companyId, rows.map((row) => row.employeeId)))
      .map((employee) => [employee.id, employee.publicId]));
    for (const row of rows) {
      const recovery = input.recoveries.find((item) => item.advanceId === row.publicId)!;
      if (row.kind !== "ADVANCE" || employees.get(row.employeeId) !== recovery.employeeId) throw new EmployeeAdvanceError("ADVANCE_INVALID_STATE");
      await this.settleLocked(tx, context, row, {
        kind: "SALARY_DEDUCTION", amount: recovery.amount, settledOn: dateString(input.settledOn), description: input.description,
      }, input.payrollRunId);
    }
  }

  /** ADR-109: reverses what a payroll run recovered, with the run's own reversal. */
  async undoPayrollRecovery(tx: Prisma.TransactionClient, context: ActorContext, input: { payrollRunId: string; reversalDate: Date }) {
    const linked = await tx.employeeAdvance.findMany({
      where: { companyId: context.companyId, settlements: { some: { payrollRunPublicId: input.payrollRunId, reversedOn: null } } },
      select: { publicId: true },
    });
    for (const row of await this.lockAll(tx, context, linked.map((item) => item.publicId))) {
      const settlement = row.settlements.find((item) => item.payrollRunPublicId === input.payrollRunId && !item.reversedOn);
      if (settlement) await this.reverseSettlementLocked(tx, context, row, settlement, dateString(input.reversalDate));
    }
  }

  private async settleLocked(tx: Prisma.TransactionClient, context: ActorContext, row: AdvanceRow,
    input: Omit<EmployeeAdvanceSettlementInput, keyof Command>, payrollRunPublicId: string | null = null) {
    if (row.status !== "PAID" || !row.paidOn) throw new EmployeeAdvanceError("ADVANCE_INVALID_STATE");
    await this.assertCurrency(tx, context, row);
    const amount = this.amount(input.amount, row.currencyDecimals);
    if (row.settledAmount.add(amount).gt(row.amount)) throw new EmployeeAdvanceError("SETTLEMENT_EXCEEDS_BALANCE");
    if (dateValue(input.settledOn) < row.paidOn) throw new EmployeeAdvanceError("SETTLEMENT_BEFORE_PAYMENT");
    const cash = input.kind === "CASH_RETURN" ? await this.cashAccount(tx, context, input.cashBankAccountId) : null;
    const costCenterId = input.kind === "EXPENSE" ? input.costCenterId ?? null : null;
    const value = amount.toFixed(4);
    const debit: SourceAccrualLine = cash
      ? { accountId: cash.ledgerAccountId, side: "DEBIT", amount: value }
      : input.kind === "SALARY_DEDUCTION"
        ? { key: "PAYROLL_DEDUCTIONS_PAYABLE", side: "DEBIT", amount: value }
        : { key: "EMPLOYEE_EXPENSE_DEFAULT", side: "DEBIT", amount: value, costCenterId, description: input.description };
    const document = await this.post(tx, context, {
      documentDate: input.settledOn,
      // The payment's branch carries the balance, so non-cash settlements clear it there.
      branchId: cash?.branchId ?? await this.paymentBranch(tx, context, row),
      description: `Employee advance ${row.employeeNumberSnapshot} settlement`,
      lines: [debit, { key: "EMPLOYEE_ADVANCES", side: "CREDIT", amount: value }],
    });
    const settlement = await tx.employeeAdvanceSettlement.create({
      data: {
        companyId: context.companyId,
        advanceId: row.id,
        kind: input.kind,
        amount,
        settledOn: dateValue(input.settledOn),
        description: input.description,
        cashBankAccountId: cash?.id ?? null,
        costCenterId,
        payrollRunPublicId,
        documentId: document.documentId,
        createdById: context.userId,
      },
    });
    return this.save(tx, context, row, "EMPLOYEE_ADVANCE_SETTLED", { settledAmount: row.settledAmount.add(amount) },
      { settlementId: settlement.publicId, kind: input.kind, amount: value, documentNumber: document.documentNumber,
        ...(payrollRunPublicId ? { payrollRunId: payrollRunPublicId } : {}) });
  }

  reverseSettlement(context: ActorContext, publicId: string, settlementId: string, input: Command & { reversalDate: string }) {
    return this.execute(context, "REVERSE_EMPLOYEE_ADVANCE_SETTLEMENT", { publicId, settlementId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      const settlement = row.settlements.find((item) => item.publicId === settlementId);
      if (!settlement) throw new EmployeeAdvanceError("SETTLEMENT_NOT_FOUND");
      // The payroll run withheld this money: undoing only this half would leave the withholding unsettled.
      if (settlement.payrollRunPublicId) throw new EmployeeAdvanceError("SETTLEMENT_FROM_PAYROLL");
      return this.reverseSettlementLocked(tx, context, row, settlement, input.reversalDate);
    });
  }

  private async reverseSettlementLocked(tx: Prisma.TransactionClient, context: ActorContext, row: AdvanceRow,
    settlement: AdvanceRow["settlements"][number], reversalDate: string) {
    if (row.status !== "PAID" || settlement.reversedOn) throw new EmployeeAdvanceError("ADVANCE_INVALID_STATE");
    const reversal = await this.reverseDocument(tx, context, settlement.documentId, settlement.settledOn, reversalDate,
      `Employee advance ${row.employeeNumberSnapshot} settlement reversal`);
    await tx.employeeAdvanceSettlement.updateMany({
      where: { id: settlement.id, companyId: context.companyId, reversedOn: null },
      data: { reversedOn: dateValue(reversalDate) },
    });
    return this.save(tx, context, row, "EMPLOYEE_ADVANCE_SETTLEMENT_REVERSED", { settledAmount: row.settledAmount.sub(settlement.amount) },
      { settlementId: settlement.publicId, amount: settlement.amount.toFixed(4), documentNumber: reversal.reversalDocumentNumber });
  }

  private amount(value: string, decimals: number) {
    const amount = new Prisma.Decimal(value);
    if (!amount.isFinite() || !amount.gt(0) || amount.decimalPlaces() > Math.min(decimals, 4)) throw new EmployeeAdvanceError("INVALID_ADVANCE_AMOUNT");
    return amount;
  }

  private async assertCurrency(tx: Prisma.TransactionClient, context: ActorContext, row: AdvanceRow) {
    const currency = await this.currencies.findBaseCurrency(tx, context.companyId);
    if (currency?.code !== row.currencyCode) throw new EmployeeAdvanceError("CURRENCY_CHANGED");
  }

  private async cashAccount(tx: Prisma.TransactionClient, context: ActorContext, id: bigint | undefined) {
    const cash = id === undefined ? null : await this.cash.resolve(tx, context, id);
    if (!cash) throw new EmployeeAdvanceError("INVALID_CASH_BANK_ACCOUNT");
    return cash;
  }

  private async paymentBranch(tx: Prisma.TransactionClient, context: ActorContext, row: AdvanceRow) {
    return (await this.translate(() => this.accruals.find(tx, context.companyId, row.documentId!)))?.branchId ?? null;
  }

  private post(tx: Prisma.TransactionClient, context: ActorContext, input: {
    documentDate: string; branchId: bigint | null; description: string; lines: SourceAccrualLine[];
  }) {
    return this.translate(() => this.accruals.post(tx, {
      companyId: context.companyId,
      actorUserId: context.userId,
      documentType: "EMPLOYEE_ADVANCE",
      documentDate: dateValue(input.documentDate),
      branchId: input.branchId,
      description: input.description,
      lines: input.lines,
    }));
  }

  private reverseDocument(tx: Prisma.TransactionClient, context: ActorContext, documentId: bigint, notBefore: Date, reversalDate: string, description: string) {
    if (dateValue(reversalDate) < notBefore) throw new EmployeeAdvanceError("REVERSAL_BEFORE_DOCUMENT");
    return this.translate(() => this.accruals.reverse(tx, {
      companyId: context.companyId,
      actorUserId: context.userId,
      documentId,
      reversalDate: dateValue(reversalDate),
      description,
    }));
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SourceAccrualError) throw new EmployeeAdvanceError(`POSTING_${error.reason}`);
      throw error;
    }
  }

  private async lock(tx: Prisma.TransactionClient, context: ActorContext, publicId: string, version: number): Promise<AdvanceRow> {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id FROM employee_advances
      WHERE public_id = ${publicId} AND company_id = ${context.companyId}
      FOR UPDATE`);
    if (rows.length !== 1) throw new EmployeeAdvanceError("ADVANCE_NOT_FOUND");
    const row = await tx.employeeAdvance.findFirstOrThrow({
      where: { id: rows[0]!.id, companyId: context.companyId },
      include: advanceInclude,
    });
    if (row.version !== version) throw new EmployeeAdvanceError("VERSION_CONFLICT");
    return row;
  }

  /** Locks several advances in id order, so two payroll commands cannot wait on each other. */
  private async lockAll(tx: Prisma.TransactionClient, context: ActorContext, publicIds: readonly string[]): Promise<AdvanceRow[]> {
    if (!publicIds.length) return [];
    const locked = await tx.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id FROM employee_advances
      WHERE public_id IN (${Prisma.join([...publicIds])}) AND company_id = ${context.companyId}
      ORDER BY id FOR UPDATE`);
    if (locked.length !== new Set(publicIds).size) throw new EmployeeAdvanceError("ADVANCE_NOT_FOUND");
    return tx.employeeAdvance.findMany({
      where: { companyId: context.companyId, id: { in: locked.map((row) => row.id) } },
      include: advanceInclude,
      orderBy: { id: "asc" },
    });
  }

  private async save(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    row: AdvanceRow,
    action: string,
    data: Prisma.EmployeeAdvanceUncheckedUpdateManyInput,
    details: Prisma.InputJsonObject,
  ) {
    const changed = await tx.employeeAdvance.updateMany({
      where: { id: row.id, companyId: context.companyId, version: row.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new EmployeeAdvanceError("VERSION_CONFLICT");
    await this.audit(tx, context, action, row.publicId, details);
    return { id: row.publicId, version: row.version + 1 };
  }

  private execute<T>(context: ActorContext, operation: string, input: { idempotencyKey: string; [field: string]: unknown }, responseStatus: number,
    work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.commands.execute({
      context,
      operation,
      key: input.idempotencyKey,
      fingerprint: fingerprintJson(input),
      responseStatus,
      errors: {
        mismatch: () => new EmployeeAdvanceError("IDEMPOTENCY_MISMATCH"),
        inProgress: () => new EmployeeAdvanceError("IDEMPOTENCY_IN_PROGRESS"),
      },
    }, work);
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, entityId: string, details: Prisma.InputJsonObject) {
    return appendAudit(tx, {
      data: { companyId: context.companyId, actorUserId: context.userId, action, entityType: "EMPLOYEE_ADVANCE", entityId, details },
    });
  }
}
