import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmployeeExpenseCostCenterAdapter } from "../src/accounts/employee-expense-cost-center-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { EmployeeExpenseCurrencyAdapter } from "../src/companies/employee-expense-currency-adapter.js";
import { PayrollCompanyAdapter } from "../src/companies/payroll-company-adapter.js";
import { createPaymentService } from "../src/composition/create-financial-document-services.js";
import { SourceAccrualPostingService } from "../src/core-accounting/source-accruals/source-accrual-posting.js";
import { createDatabase } from "../src/database.js";
import { EmployeeExpenseApprovalAdapter } from "../src/employee-expenses/employee-expense-approval-adapter.js";
import { EmployeeExpenseService } from "../src/employee-expenses/employee-expense-service.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { EmployeeExpenseEmployeeAdapter } from "../src/hr/employee-expense-employee-adapter.js";
import { PayrollEmployeeAdapter } from "../src/hr/payroll-employee-adapter.js";
import type { PaymentService } from "../src/payments/payment-service.js";
import { SourcePaymentDraftAdapter } from "../src/payments/source-payment-draft-adapter.js";
import { PayrollApprovalAdapter } from "../src/payroll/payroll-approval-adapter.js";
import { PayrollService } from "../src/payroll/payroll-service.js";
import { PayrollVault } from "../src/payroll/payroll-vault.js";
import { TreasuryService } from "../src/treasury/treasury-service.js";
import { PayrollOwnerAdapter } from "../src/users/payroll-owner-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const db = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const key = () => randomUUID();
const NAME = "IT-ADR090";

describe.runIf(enabled)("ADR-090 payroll deductions and adjustments", () => {
  let organizationId: bigint;
  let companyId: bigint;
  let ownerId: bigint;
  let preparerId: bigint;
  let employeeUserId: bigint;
  let payrollEmployeeId: string;
  let cashBankAccountId: bigint;
  let cashMethodId: bigint;
  const accounts: Record<string, bigint> = {};
  let payroll: PayrollService;
  let expenses: EmployeeExpenseService;
  let approvals: ApprovalService;
  let payments: PaymentService;
  const owner = () => ({ companyId, userId: ownerId });
  const preparer = () => ({ companyId, userId: preparerId });

  async function ledgerFor(documentNumber: string, documentType: "PAYROLL_ACCRUAL" | "EMPLOYEE_EXPENSE_ACCRUAL" = "PAYROLL_ACCRUAL") {
    const document = await db!.accountingDocument.findFirstOrThrow({
      where: { companyId, documentNumber, documentType },
      include: { journalEntries: { include: { lines: { orderBy: { lineNumber: "asc" } } } } },
    });
    return { document, lines: document.journalEntries.flatMap((entry) => entry.lines) };
  }

  beforeAll(async () => {
    ownerId = (await db!.user.create({ data: { emailNormalized: `adr090-owner-${key()}@example.test`, displayName: "ADR-030 owner" } })).id;
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    organizationId = (await db!.organization.create({ data: { name: `${NAME}-${key()}` } })).id;
    await db!.organizationMembership.create({ data: { organizationId, userId: ownerId, role: "OWNER" } });
    companyId = (await db!.company.create({ data: { organizationId, baseCurrencyId: sar.id, name: `${NAME}-${key()}`, timezone: "Asia/Riyadh" } })).id;
    await db!.companyCurrency.create({ data: { companyId, currencyId: sar.id, isActive: true } });
    preparerId = (await db!.user.create({ data: { emailNormalized: `adr090-prep-${key()}@example.test`, displayName: "ADR-030 preparer" } })).id;
    employeeUserId = (await db!.user.create({ data: { emailNormalized: `adr090-emp-${key()}@example.test`, displayName: "ADR-030 employee" } })).id;
    await db!.userCompany.createMany({ data: [ownerId, preparerId, employeeUserId].map((userId) => ({ companyId, userId })) });
    // ADR-052: the service verifies decision eligibility, so the decider
    // needs approvals.decide in this company, not membership alone.
    const deciderRole = await db!.role.create({ data: { companyId: companyId, code: `IT-ADR090-DECIDER-${key()}`, nameAr: "معتمد اختبار" } });
    const decidePermission = await db!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await db!.rolePermission.create({ data: { roleId: deciderRole.id, permissionId: decidePermission.id } });
    await db!.userCompanyRole.create({ data: { userId: ownerId, companyId: companyId, roleId: deciderRole.id } });

    const types = Object.fromEntries((await db!.accountType.findMany()).map((type) => [type.code, type.id]));
    const create = async (code: string, type: string, name: string) => {
      accounts[name] = (await db!.account.create({ data: { companyId, accountTypeId: types[type]!, code, nameAr: name, nameEn: name, level: 1, allowsPosting: true } })).id;
    };
    await create("1110", "ASSET", "cash");
    await create("5120", "EXPENSE", "salary");
    await create("2140", "LIABILITY", "salariesPayable");
    await create("5510", "EXPENSE", "misc");
    await create("2130", "LIABILITY", "accrued");
    await create("5999", "EXPENSE", "otherExpense");
    await create("2150", "LIABILITY", "deductionsPayable");
    for (const [mappingKey, account] of [
      ["PAYROLL_EXPENSE", "salary"], ["PAYROLL_PAYABLE", "salariesPayable"],
      ["EMPLOYEE_EXPENSE_DEFAULT", "misc"], ["EMPLOYEE_REIMBURSEMENT_PAYABLE", "accrued"],
      ["PAYROLL_DEDUCTIONS_PAYABLE", "deductionsPayable"],
    ] as const) {
      await db!.companyAccountingDefaultMapping.create({ data: { companyId, key: mappingKey, accountId: accounts[account]!, source: "MANUAL" } });
    }
    await db!.fiscalYear.create({ data: { companyId, name: `${NAME}-2064`, startDate: new Date("2064-01-01"), endDate: new Date("2064-12-31"),
      periods: { create: [
        { periodNumber: 1, name: "H1", startDate: new Date("2064-01-01"), endDate: new Date("2064-06-30") },
        { periodNumber: 2, name: "H2", startDate: new Date("2064-07-01"), endDate: new Date("2064-12-31") },
      ] } } });
    cashBankAccountId = (await db!.cashBankAccount.create({ data: { companyId, ledgerAccountId: accounts.cash!, accountType: "CASH", code: "ADR090-CASH", nameAr: "صندوق" } })).id;
    cashMethodId = (await db!.paymentMethod.findFirstOrThrow({ where: { code: "CASH", companyId: null } })).id;
    payrollEmployeeId = (await db!.employee.create({ data: { companyId, employeeNumber: "ADR090-1", nameAr: "موظف الرواتب", employmentType: "FULL_TIME",
      hireDate: new Date("2063-01-01"), createdById: ownerId, updatedById: ownerId } })).publicId;
    await db!.employee.create({ data: { companyId, userId: employeeUserId, employeeNumber: "ADR090-2", nameAr: "موظف المصروفات", employmentType: "FULL_TIME",
      hireDate: new Date("2063-01-01"), createdById: ownerId, updatedById: ownerId } });

    payments = createPaymentService(db!, { treasury: new TreasuryService(db!, new PrismaAccountReferenceLockAdapter()) });
    const ports = { accruals: new SourceAccrualPostingService(), payments: new SourcePaymentDraftAdapter(payments) };
    payroll = new PayrollService(db!, new PayrollCompanyAdapter(), new PayrollOwnerAdapter(), new PayrollEmployeeAdapter(),
      new PayrollVault("test", { test: Buffer.alloc(32, 7).toString("base64") }, "test"), ports);
    expenses = new EmployeeExpenseService(db!, new EmployeeExpenseEmployeeAdapter(), new EmployeeExpenseCostCenterAdapter(db!),
      new EmployeeExpenseCurrencyAdapter(), ports);
    const unused: ApprovalSubjectPort = {
      request: async () => { throw new Error("unused"); }, approve: async () => { throw new Error("unused"); }, reject: async () => { throw new Error("unused"); },
    };
    approvals = new ApprovalService(db!, { FINANCIAL_CLOSE_RUN: unused, PROFESSIONAL_TIMESHEET: unused,
      EMPLOYEE_EXPENSE_CLAIM: new EmployeeExpenseApprovalAdapter(expenses), PAYROLL_RUN: new PayrollApprovalAdapter(payroll) });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });


  async function newRun(month: string) {
    const run = await payroll.createRun(preparer(), { periodStart: `2064-${month}-01`, periodEndExclusive: `2064-${String(Number(month) + 1).padStart(2, "0")}-01`, idempotencyKey: key() });
    return { run };
  }
  async function calculateAndApprove(runId: string, version: number) {
    await payroll.calculateRun(preparer(), runId, { expectedVersion: version, idempotencyKey: key() });
    const approval = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: runId, subjectVersion: version + 1, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });
    return version + 3;
  }

  it("rejects a fixed deduction above basic salary plus allowance", async () => {
    await expect(payroll.createAgreement(owner(), { employeeId: payrollEmployeeId, startsOn: "2063-01-01", basicSalary: "1000.00",
      fixedAllowance: "100.00", fixedDeduction: "1100.01", idempotencyKey: key() })).rejects.toMatchObject({ code: "NEGATIVE_NET_PAYABLE" });
  });

  it("posts expense net of absence, net payable and withholdings, and pays only the net", async () => {
    await payroll.createAgreement(owner(), { employeeId: payrollEmployeeId, startsOn: "2064-01-01", basicSalary: "5000.00",
      fixedAllowance: "1000.00", fixedDeduction: "450.00", idempotencyKey: key() });
    const agreements = await payroll.listAgreements(owner(), 1, 10);
    expect(agreements.data[0]).toMatchObject({ fixedDeduction: "450.00" });
    expect(() => parseOpenApiResponseBody("listPayrollAgreements", 200, agreements)).not.toThrow();
    const { run } = await newRun("02");
    await expect(payroll.setAdjustments(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key(), adjustments: [] }))
      .rejects.toMatchObject({ reason: "OWNER_REQUIRED" });
    const adjusted = await payroll.setAdjustments(owner(), run.id, { expectedVersion: 0, idempotencyKey: key(), adjustments: [
      { employeeId: payrollEmployeeId, category: "BONUS", amount: "500.00", note: "Quarter bonus" },
      { employeeId: payrollEmployeeId, category: "ABSENCE", amount: "200.00" },
      { employeeId: payrollEmployeeId, category: "WITHHOLDING", amount: "100.00", note: null },
    ] });
    expect(adjusted.version).toBe(1);
    const draft = await payroll.getRun(owner(), run.id);
    expect(draft.adjustments).toHaveLength(3);
    expect(() => parseOpenApiResponseBody("getPayrollRun", 200, draft)).not.toThrow();
    expect((await payroll.getRun(preparer(), run.id)).adjustments).toBeNull();

    const version = await calculateAndApprove(run.id, 1);
    const approved = await payroll.getRun(owner(), run.id);
    expect(approved.details).toMatchObject({ schemaVersion: 2, grossEarnings: "6500.00", expenseReductions: "200.00",
      withholdings: "550.00", totalDeductions: "750.00", netPayable: "5750.00" });
    expect(() => parseOpenApiResponseBody("getPayrollRun", 200, approved)).not.toThrow();
    await expect(payroll.setAdjustments(owner(), run.id, { expectedVersion: version, idempotencyKey: key(), adjustments: [] }))
      .rejects.toMatchObject({ reason: "INVALID_STATE" });

    await payroll.postRun(owner(), run.id, { expectedVersion: version, idempotencyKey: key() });
    const posted = await payroll.getRun(owner(), run.id);
    const accrual = await ledgerFor(posted.financial.accrual!.documentNumber);
    expect(accrual.lines.map((line) => [line.accountId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)])).toEqual([
      [accounts.salary, "6300.0000", "0.0000"],
      [accounts.salariesPayable, "0.0000", "5750.0000"],
      [accounts.deductionsPayable, "0.0000", "550.0000"],
    ]);
    const payment = await payroll.preparePayment(owner(), run.id, { expectedVersion: version + 1, documentDate: "2064-03-01",
      cashBankAccountId, paymentMethodId: cashMethodId, idempotencyKey: key() });
    const voucher = await payments.get(owner(), BigInt(payment.paymentId));
    expect(voucher.counterAccountId).toBe(accounts.salariesPayable);
    expect(voucher.amount.toFixed(4)).toBe("5750.0000");
  });

  it("returns a calculated run to draft when its adjustments change", async () => {
    const { run } = await newRun("04");
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key() });
    expect((await payroll.getRun(owner(), run.id)).run.status).toBe("CALCULATED");
    await payroll.setAdjustments(owner(), run.id, { expectedVersion: 1, idempotencyKey: key(), adjustments: [
      { employeeId: payrollEmployeeId, category: "OVERTIME", amount: "300.00" },
    ] });
    const view = await payroll.getRun(owner(), run.id);
    expect(view.run).toMatchObject({ status: "DRAFT", version: 2, employeeCount: 0 });
    expect(view.details).toBeNull();
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 2, idempotencyKey: key() });
    expect((await payroll.getRun(owner(), run.id)).details).toMatchObject({ grossEarnings: "6300.00", netPayable: "5850.00" });
  });

  it("refuses deductions above earnings and adjustments with too many decimals", async () => {
    const { run } = await newRun("06");
    await expect(payroll.setAdjustments(owner(), run.id, { expectedVersion: 0, idempotencyKey: key(), adjustments: [
      { employeeId: payrollEmployeeId, category: "PENALTY", amount: "1.001" },
    ] })).rejects.toMatchObject({ reason: "INVALID_ADJUSTMENT" });
    await payroll.setAdjustments(owner(), run.id, { expectedVersion: 0, idempotencyKey: key(), adjustments: [
      { employeeId: payrollEmployeeId, category: "PENALTY", amount: "6000.00" },
    ] });
    await expect(payroll.calculateRun(preparer(), run.id, { expectedVersion: 1, idempotencyKey: key() }))
      .rejects.toMatchObject({ code: "NEGATIVE_NET_PAYABLE" });
  });

  it("refuses to post withholdings while their liability mapping is missing", async () => {
    const { run } = await newRun("08");
    const version = await calculateAndApprove(run.id, 0);
    await db!.companyAccountingDefaultMapping.delete({ where: { companyId_key: { companyId, key: "PAYROLL_DEDUCTIONS_PAYABLE" } } });
    await expect(payroll.postRun(owner(), run.id, { expectedVersion: version, idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "ACCOUNTING_DEFAULT_MAPPING_REQUIRED" });
  });
});
