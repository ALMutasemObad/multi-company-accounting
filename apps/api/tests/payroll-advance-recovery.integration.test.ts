import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmployeeExpenseCostCenterAdapter } from "../src/accounts/employee-expense-cost-center-adapter.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { EmployeeExpenseCurrencyAdapter } from "../src/companies/employee-expense-currency-adapter.js";
import { PayrollCompanyAdapter } from "../src/companies/payroll-company-adapter.js";
import { SourceAccrualPostingService } from "../src/core-accounting/source-accruals/source-accrual-posting.js";
import { createDatabase } from "../src/database.js";
import { EmployeeAdvanceService } from "../src/employee-advances/employee-advance-service.js";
import { PayrollAdvanceAdapter } from "../src/employee-advances/payroll-advance-adapter.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { EmployeeAdvanceEmployeeAdapter } from "../src/hr/employee-advance-employee-adapter.js";
import { PayrollEmployeeAdapter } from "../src/hr/payroll-employee-adapter.js";
import type { SourcePaymentDraftPort } from "../src/payments/source-payment-draft-port.js";
import { PayrollApprovalAdapter } from "../src/payroll/payroll-approval-adapter.js";
import { PayrollService } from "../src/payroll/payroll-service.js";
import { PayrollVault } from "../src/payroll/payroll-vault.js";
import { EmployeeAdvanceCashAdapter } from "../src/treasury/employee-advance-cash-adapter.js";
import { PayrollOwnerAdapter } from "../src/users/payroll-owner-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const db = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const key = () => randomUUID();
const NAME = "IT-ADR109";

describe.runIf(enabled)("ADR-109 advances recovered through payroll", () => {
  let companyId: bigint, ownerId: bigint, preparerId: bigint, cashBankAccountId: bigint;
  let employeeId: string, otherEmployeeId: string;
  const accounts: Record<string, bigint> = {};
  let payroll: PayrollService, advances: EmployeeAdvanceService, approvals: ApprovalService;
  const owner = () => ({ companyId, userId: ownerId });
  const preparer = () => ({ companyId, userId: preparerId });

  beforeAll(async () => {
    const user = async (name: string) => (await db!.user.create({ data: { emailNormalized: `adr109-${name}-${key()}@example.test`, displayName: `ADR-109 ${name}` } })).id;
    ownerId = await user("owner");
    preparerId = await user("preparer");
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    const organizationId = (await db!.organization.create({ data: { name: `${NAME}-${key()}` } })).id;
    await db!.organizationMembership.create({ data: { organizationId, userId: ownerId, role: "OWNER" } });
    companyId = (await db!.company.create({ data: { organizationId, baseCurrencyId: sar.id, name: `${NAME}-${key()}`, timezone: "Asia/Riyadh" } })).id;
    await db!.companyCurrency.create({ data: { companyId, currencyId: sar.id, isActive: true } });
    await db!.userCompany.createMany({ data: [ownerId, preparerId].map((userId) => ({ companyId, userId })) });
    // ADR-052: the service verifies decision eligibility, so the decider
    // needs approvals.decide in this company, not membership alone.
    const deciderRole = await db!.role.create({ data: { companyId: companyId, code: `IT-ADR109-DECIDER-${key()}`, nameAr: "معتمد اختبار" } });
    const decidePermission = await db!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await db!.rolePermission.create({ data: { roleId: deciderRole.id, permissionId: decidePermission.id } });
    await db!.userCompanyRole.create({ data: { userId: ownerId, companyId: companyId, roleId: deciderRole.id } });
    const branchId = await db!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId));
    const types = Object.fromEntries((await db!.accountType.findMany()).map((type) => [type.code, type.id]));
    for (const [code, type, name, mappingKey] of [
      ["1110", "ASSET", "cash", null], ["1190", "ASSET", "advances", "EMPLOYEE_ADVANCES"],
      ["5120", "EXPENSE", "salary", "PAYROLL_EXPENSE"], ["2140", "LIABILITY", "payable", "PAYROLL_PAYABLE"],
      ["2150", "LIABILITY", "deductions", "PAYROLL_DEDUCTIONS_PAYABLE"],
    ] as const) {
      accounts[name] = (await db!.account.create({ data: { companyId, accountTypeId: types[type]!, code, nameAr: name, level: 1, allowsPosting: true } })).id;
      if (mappingKey) await db!.companyAccountingDefaultMapping.create({ data: { companyId, key: mappingKey, accountId: accounts[name]!, source: "MANUAL" } });
    }
    await db!.fiscalYear.create({ data: { companyId, name: `${NAME}-2064`, startDate: new Date("2064-01-01"), endDate: new Date("2064-12-31"),
      periods: { create: [{ periodNumber: 1, name: "2064", startDate: new Date("2064-01-01"), endDate: new Date("2064-12-31") }] } } });
    cashBankAccountId = (await db!.cashBankAccount.create({ data: { companyId, branchId, ledgerAccountId: accounts.cash!, accountType: "CASH", code: "ADR109-CASH", nameAr: "صندوق" } })).id;
    const employee = async (number: string) => (await db!.employee.create({ data: { companyId, employeeNumber: number, nameAr: `موظف ${number}`, employmentType: "FULL_TIME",
      hireDate: new Date("2063-01-01"), createdById: ownerId, updatedById: ownerId } })).publicId;
    employeeId = await employee("ADR109-1");
    otherEmployeeId = await employee("ADR109-2");

    const accruals = new SourceAccrualPostingService();
    advances = new EmployeeAdvanceService(db!, new EmployeeAdvanceEmployeeAdapter(), new EmployeeExpenseCostCenterAdapter(db!),
      new EmployeeExpenseCurrencyAdapter(), new EmployeeAdvanceCashAdapter(), accruals);
    payroll = new PayrollService(db!, new PayrollCompanyAdapter(), new PayrollOwnerAdapter(), new PayrollEmployeeAdapter(),
      new PayrollVault("test", { test: Buffer.alloc(32, 7).toString("base64") }, "test"),
      { accruals, payments: {} as SourcePaymentDraftPort, advances: new PayrollAdvanceAdapter(advances) });
    const unused = {} as ApprovalSubjectPort;
    approvals = new ApprovalService(db!, { FINANCIAL_CLOSE_RUN: unused, PROFESSIONAL_TIMESHEET: unused, EMPLOYEE_EXPENSE_CLAIM: unused, PAYROLL_RUN: new PayrollApprovalAdapter(payroll) });
    await payroll.createAgreement(owner(), { employeeId, startsOn: "2064-01-01", basicSalary: "5000.00", idempotencyKey: key() });
  });

  afterAll(async () => { await db?.$disconnect(); });

  async function advance(amount: string, options: { installmentAmount?: string; employee?: string; kind?: "ADVANCE" | "CUSTODY"; paidOn?: string } = {}) {
    const { id, version } = await advances.create(owner(), { employeeId: options.employee ?? employeeId, kind: options.kind ?? "ADVANCE", amount,
      purpose: "سلفة اختبار", installmentAmount: options.installmentAmount, idempotencyKey: key() });
    await advances.pay(owner(), id, { version, paidOn: options.paidOn ?? "2064-01-05", cashBankAccountId, idempotencyKey: key() });
    return id;
  }
  const run = (month: number) => payroll.createRun(preparer(), { idempotencyKey: key(),
    periodStart: `2064-${String(month).padStart(2, "0")}-01`, periodEndExclusive: `2064-${String(month + 1).padStart(2, "0")}-01` });
  const plan = (runId: string, expectedVersion: number, rows: { advanceId?: string; amount: string; employeeId?: string }[]) =>
    payroll.setAdjustments(owner(), runId, { expectedVersion, idempotencyKey: key(),
      adjustments: rows.map((row) => ({ employeeId, category: "ADVANCE_RECOVERY" as const, ...row })) });
  async function approve(runId: string, version: number) {
    await payroll.calculateRun(preparer(), runId, { expectedVersion: version, idempotencyKey: key() });
    const { approvalRequest } = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: runId, subjectVersion: version + 1, idempotencyKey: key() });
    await approvals.approve(owner(), approvalRequest.id, { version: 0, idempotencyKey: key() });
    return version + 3;
  }
  const find = async (id: string) => (await advances.list(owner(), { page: 1, pageSize: 100 })).data.find((row) => row.id === id)!;
  /** Debit less credit on an account, over every posted journal of the company. */
  async function balance(name: string) {
    const sum = await db!.journalLine.aggregate({ where: { companyId, accountId: accounts[name]! }, _sum: { baseDebitAmount: true, baseCreditAmount: true } });
    return sum._sum.baseDebitAmount!.sub(sum._sum.baseCreditAmount!).toFixed(2);
  }

  it("suggests the installment, settles the advance when the run is posted, and undoes both together", async () => {
    const id = await advance("1000.00", { installmentAmount: "300.00" });
    await advance("50.00", { kind: "CUSTODY" });
    await advance("70.00", { employee: otherEmployeeId });
    const february = await run(2);
    await expect(payroll.openAdvances(preparer(), february.id)).rejects.toMatchObject({ reason: "OWNER_REQUIRED" });
    // Custody and employees outside the run are not offered.
    const open = await payroll.openAdvances(owner(), february.id);
    expect(open.data).toMatchObject([{ advanceId: id, employeeNumber: "ADR109-1", outstandingAmount: "1000.00", availableAmount: "1000.00", suggestedAmount: "300.00" }]);
    expect(() => parseOpenApiResponseBody("listPayrollRunOpenAdvances", 200, open)).not.toThrow();

    await plan(february.id, 0, [{ advanceId: id, amount: "300.00" }]);
    const version = await approve(february.id, 1);
    expect(await find(id)).toMatchObject({ outstandingAmount: "1000.0000", installmentAmount: "300.0000" });
    const detail = await payroll.getRun(owner(), february.id);
    expect(detail.details).toMatchObject({ withholdings: "300.00", netPayable: "4700.00" });
    expect(() => parseOpenApiResponseBody("getPayrollRun", 200, detail)).not.toThrow();

    const post = { expectedVersion: version, idempotencyKey: key() };
    const posted = await payroll.postRun(owner(), february.id, post);
    expect(await payroll.postRun(owner(), february.id, post)).toEqual(posted);
    const settled = await find(id);
    expect(settled).toMatchObject({ outstandingAmount: "700.0000", settlements: [{ kind: "SALARY_DEDUCTION", amount: "300.0000", settledOn: "2064-02-29", fromPayroll: true, reversedOn: null }] });
    expect(() => parseOpenApiResponseBody("listEmployeeAdvances", 200, { data: [settled], meta: { page: 1, pageSize: 25, total: 1, totalPages: 1 } })).not.toThrow();
    // The withholding is cleared by the settlement; the payable keeps the net only.
    expect([await balance("deductions"), await balance("payable"), await balance("salary")]).toEqual(["0.00", "-4700.00", "5000.00"]);

    await expect(advances.reverseSettlement(owner(), id, settled.settlements[0]!.id, { version: settled.version, reversalDate: "2064-03-01", idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "SETTLEMENT_FROM_PAYROLL" });
    await payroll.reverseRun(owner(), february.id, { expectedVersion: posted.version, reversalDate: "2064-03-01", idempotencyKey: key() });
    expect(await find(id)).toMatchObject({ outstandingAmount: "1000.0000", settlements: [{ reversedOn: "2064-03-01" }] });
    expect([await balance("deductions"), await balance("payable"), await balance("salary")]).toEqual(["0.00", "0.00", "0.00"]);
    // Posting it again settles again.
    await payroll.postRun(owner(), february.id, { expectedVersion: posted.version + 1, idempotencyKey: key() });
    expect(await find(id)).toMatchObject({ outstandingAmount: "700.0000" });
  });

  it("refuses recoveries that do not match an open advance, and keeps back what another run already planned", async () => {
    const id = await advance("400.00");
    const other = await advance("90.00", { employee: otherEmployeeId });
    const custody = await advance("90.00", { kind: "CUSTODY" });
    const late = await advance("90.00", { paidOn: "2064-06-15" });
    const april = await run(4);
    for (const rows of [
      [{ advanceId: id, amount: "400.01" }], [{ advanceId: other, amount: "10.00" }], [{ advanceId: custody, amount: "10.00" }],
      [{ advanceId: late, amount: "10.00" }], [{ advanceId: key(), amount: "10.00" }], [{ advanceId: id, amount: "10.00", employeeId: otherEmployeeId }],
    ]) await expect(plan(april.id, 0, rows)).rejects.toMatchObject({ reason: "ADVANCE_RECOVERY_INVALID" });
    await expect(plan(april.id, 0, [{ amount: "10.00" }])).rejects.toMatchObject({ reason: "INVALID_ADJUSTMENT" });
    await expect(plan(april.id, 0, [{ advanceId: id, amount: "10.00" }, { advanceId: id, amount: "10.00" }])).rejects.toMatchObject({ reason: "INVALID_ADJUSTMENT" });

    await plan(april.id, 0, [{ advanceId: id, amount: "250.00" }]);
    const may = await run(5);
    expect((await payroll.openAdvances(owner(), may.id)).data.find((row) => row.advanceId === id))
      .toMatchObject({ outstandingAmount: "400.00", availableAmount: "150.00", suggestedAmount: "150.00" });
    await expect(plan(may.id, 0, [{ advanceId: id, amount: "150.01" }])).rejects.toMatchObject({ reason: "ADVANCE_RECOVERY_INVALID" });
  });

  it("does not post a run whose advance was settled elsewhere after approval, until that settlement is reversed", async () => {
    const id = await advance("200.00");
    const july = await run(7);
    await plan(july.id, 0, [{ advanceId: id, amount: "200.00" }]);
    const version = await approve(july.id, 1);
    const paid = await find(id);
    await advances.settle(owner(), id, { version: paid.version, kind: "CASH_RETURN", amount: "50.00", settledOn: "2064-07-10", description: "رد نقدي", cashBankAccountId, idempotencyKey: key() });
    await expect(payroll.postRun(owner(), july.id, { expectedVersion: version, idempotencyKey: key() })).rejects.toMatchObject({ reason: "ADVANCE_BALANCE_CHANGED" });
    expect(await payroll.getRun(owner(), july.id)).toMatchObject({ run: { status: "APPROVED" }, financial: { accrual: null } });
    const changed = await find(id);
    await advances.reverseSettlement(owner(), id, changed.settlements[0]!.id, { version: changed.version, reversalDate: "2064-07-10", idempotencyKey: key() });
    await payroll.postRun(owner(), july.id, { expectedVersion: version, idempotencyKey: key() });
    expect(await find(id)).toMatchObject({ outstandingAmount: "0.0000" });
  });

  it("accepts an installment for an advance only, up to its amount", async () => {
    const create = (kind: "ADVANCE" | "CUSTODY", installmentAmount: string) => advances.create(owner(), { employeeId, kind, amount: "100.00", purpose: "قسط", installmentAmount, idempotencyKey: key() });
    await expect(create("ADVANCE", "100.01")).rejects.toMatchObject({ reason: "INVALID_INSTALLMENT_AMOUNT" });
    await expect(create("CUSTODY", "10.00")).rejects.toMatchObject({ reason: "INVALID_INSTALLMENT_AMOUNT" });
  });
});
