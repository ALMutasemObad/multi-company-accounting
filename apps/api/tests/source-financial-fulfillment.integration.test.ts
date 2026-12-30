import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmployeeExpenseCostCenterAdapter } from "../src/accounts/employee-expense-cost-center-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { EmployeeExpenseCurrencyAdapter } from "../src/companies/employee-expense-currency-adapter.js";
import { PayrollCompanyAdapter } from "../src/companies/payroll-company-adapter.js";
import { createPaymentService } from "../src/composition/create-financial-document-services.js";
import { AccountingDefaultMappingService } from "../src/core-accounting/default-mappings/accounting-default-mapping-service.js";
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
const NAME = "IT-ADR030";

describe.runIf(enabled)("ADR-030 payroll and expense claim fulfillment", () => {
  let organizationId: bigint;
  let companyId: bigint;
  let ownerId: bigint;
  let preparerId: bigint;
  let employeeUserId: bigint;
  let payrollEmployeeId: string;
  let costCenterId: bigint;
  let cashBankAccountId: bigint;
  let cashMethodId: bigint;
  const accounts: Record<string, bigint> = {};
  let payroll: PayrollService;
  let expenses: EmployeeExpenseService;
  let approvals: ApprovalService;
  let payments: PaymentService;
  let mappings: AccountingDefaultMappingService;
  const owner = () => ({ companyId, userId: ownerId });
  const preparer = () => ({ companyId, userId: preparerId });
  const employee = () => ({ companyId, userId: employeeUserId });

  async function ledgerFor(documentNumber: string, documentType: "PAYROLL_ACCRUAL" | "EMPLOYEE_EXPENSE_ACCRUAL" = "PAYROLL_ACCRUAL") {
    const document = await db!.accountingDocument.findFirstOrThrow({
      where: { companyId, documentNumber, documentType },
      include: { journalEntries: { include: { lines: { orderBy: { lineNumber: "asc" } } } } },
    });
    return { document, lines: document.journalEntries.flatMap((entry) => entry.lines) };
  }

  beforeAll(async () => {
    ownerId = (await db!.user.create({ data: { emailNormalized: `adr030-owner-${key()}@example.test`, displayName: "ADR-030 owner" } })).id;
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    organizationId = (await db!.organization.create({ data: { name: `${NAME}-${key()}` } })).id;
    await db!.organizationMembership.create({ data: { organizationId, userId: ownerId, role: "OWNER" } });
    companyId = (await db!.company.create({ data: { organizationId, baseCurrencyId: sar.id, name: `${NAME}-${key()}`, timezone: "Asia/Riyadh" } })).id;
    await db!.companyCurrency.create({ data: { companyId, currencyId: sar.id, isActive: true } });
    preparerId = (await db!.user.create({ data: { emailNormalized: `adr030-prep-${key()}@example.test`, displayName: "ADR-030 preparer" } })).id;
    employeeUserId = (await db!.user.create({ data: { emailNormalized: `adr030-emp-${key()}@example.test`, displayName: "ADR-030 employee" } })).id;
    await db!.userCompany.createMany({ data: [ownerId, preparerId, employeeUserId].map((userId) => ({ companyId, userId })) });
    // ADR-052: the service verifies decision eligibility, so the decider
    // needs approvals.decide in this company, not membership alone.
    const deciderRole = await db!.role.create({ data: { companyId, code: `IT-ADR030-DECIDER-${key()}`, nameAr: "معتمد اختبار" } });
    const decidePermission = await db!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await db!.rolePermission.create({ data: { roleId: deciderRole.id, permissionId: decidePermission.id } });
    await db!.userCompanyRole.create({ data: { userId: ownerId, companyId, roleId: deciderRole.id } });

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
    for (const [mappingKey, account] of [
      ["PAYROLL_EXPENSE", "salary"], ["PAYROLL_PAYABLE", "salariesPayable"],
      ["EMPLOYEE_EXPENSE_DEFAULT", "misc"], ["EMPLOYEE_REIMBURSEMENT_PAYABLE", "accrued"],
    ] as const) {
      await db!.companyAccountingDefaultMapping.create({ data: { companyId, key: mappingKey, accountId: accounts[account]!, source: "MANUAL" } });
    }
    await db!.fiscalYear.create({ data: { companyId, name: `${NAME}-2063`, startDate: new Date("2063-01-01"), endDate: new Date("2063-12-31"),
      periods: { create: [
        { periodNumber: 1, name: "H1", startDate: new Date("2063-01-01"), endDate: new Date("2063-06-30") },
        { periodNumber: 2, name: "H2", startDate: new Date("2063-07-01"), endDate: new Date("2063-12-31") },
      ] } } });
    cashBankAccountId = (await db!.cashBankAccount.create({ data: { companyId, ledgerAccountId: accounts.cash!, accountType: "CASH", code: "ADR030-CASH", nameAr: "صندوق" } })).id;
    cashMethodId = (await db!.paymentMethod.findFirstOrThrow({ where: { code: "CASH", companyId: null } })).id;
    costCenterId = (await db!.costCenter.create({ data: { companyId, code: "ADR030-CC", nameAr: "مركز", nameEn: "Center" } })).id;
    payrollEmployeeId = (await db!.employee.create({ data: { companyId, employeeNumber: "ADR030-1", nameAr: "موظف الرواتب", employmentType: "FULL_TIME",
      hireDate: new Date("2062-01-01"), createdById: ownerId, updatedById: ownerId } })).publicId;
    await db!.employee.create({ data: { companyId, userId: employeeUserId, employeeNumber: "ADR030-2", nameAr: "موظف المصروفات", employmentType: "FULL_TIME",
      hireDate: new Date("2062-01-01"), createdById: ownerId, updatedById: ownerId } });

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
    mappings = new AccountingDefaultMappingService(db!);
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it("posts the payroll total, prepares its payment and blocks reversal while the voucher is live", async () => {
    await payroll.createAgreement(owner(), { employeeId: payrollEmployeeId, startsOn: "2063-01-01", basicSalary: "5000.00", fixedAllowance: "250.25", idempotencyKey: key() });
    const run = await payroll.createRun(preparer(), { periodStart: "2063-03-01", periodEndExclusive: "2063-04-01", idempotencyKey: key() });
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key() });
    const approval = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: run.id, subjectVersion: 1, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });

    await expect(payroll.postRun(preparer(), run.id, { expectedVersion: 3, idempotencyKey: key() })).rejects.toMatchObject({ reason: "OWNER_REQUIRED" });
    const postInput = { expectedVersion: 3, idempotencyKey: key() };
    const posted = await payroll.postRun(owner(), run.id, postInput);
    expect(posted.version).toBe(4);
    expect(await payroll.postRun(owner(), run.id, postInput)).toEqual(posted);

    const view = await payroll.getRun(owner(), run.id);
    expect(view.run.status).toBe("POSTED");
    expect(view.financial.accrual).toMatchObject({ status: "POSTED", documentDate: "2063-03-31" });
    expect(() => parseOpenApiResponseBody("getPayrollRun", 200, view)).not.toThrow();
    const accrual = await ledgerFor(view.financial.accrual!.documentNumber);
    expect(accrual.document.documentType).toBe("PAYROLL_ACCRUAL");
    expect(accrual.lines.map((line) => [line.accountId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)])).toEqual([
      [accounts.salary, "5250.2500", "0.0000"],
      [accounts.salariesPayable, "0.0000", "5250.2500"],
    ]);
    // Aggregate only: no employee name or number reaches the ledger.
    expect(JSON.stringify(accrual, (_k, v) => typeof v === "bigint" ? v.toString() : v)).not.toContain("ADR030-1");

    const payment = await payroll.preparePayment(owner(), run.id, { expectedVersion: 4, documentDate: "2063-04-02",
      cashBankAccountId, paymentMethodId: cashMethodId, idempotencyKey: key() });
    const voucher = await payments.get(owner(), BigInt(payment.paymentId));
    expect(voucher.accountingDocument.status).toBe("DRAFT");
    expect(voucher.counterAccountId).toBe(accounts.salariesPayable);
    expect(voucher.amount.toFixed(4)).toBe("5250.2500");
    await expect(payroll.preparePayment(owner(), run.id, { expectedVersion: 5, documentDate: "2063-04-02",
      cashBankAccountId, paymentMethodId: cashMethodId, idempotencyKey: key() })).rejects.toMatchObject({ reason: "PAYMENT_EXISTS" });
    await expect(payroll.reverseRun(owner(), run.id, { expectedVersion: 5, reversalDate: "2063-04-03", idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "PAYMENT_EXISTS" });

    await payments.post(owner(), voucher.id, voucher.accountingDocument.version, key());
    expect((await payroll.getRun(preparer(), run.id)).financial.payment).toMatchObject({ status: "POSTED" });
    expect((await payroll.getRun(preparer(), run.id)).details).toBeNull();
  });

  it("reverses an unpaid payroll accrual back to APPROVED and allows posting again", async () => {
    const run = await payroll.createRun(preparer(), { periodStart: "2063-05-01", periodEndExclusive: "2063-06-01", idempotencyKey: key() });
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key() });
    const approval = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: run.id, subjectVersion: 1, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });
    await payroll.postRun(owner(), run.id, { expectedVersion: 3, idempotencyKey: key() });
    const first = (await payroll.getRun(owner(), run.id)).financial.accrual!.documentNumber;
    await payroll.reverseRun(owner(), run.id, { expectedVersion: 4, reversalDate: "2063-06-01", idempotencyKey: key() });
    const reversed = await payroll.getRun(owner(), run.id);
    expect(reversed.run.status).toBe("APPROVED");
    expect(reversed.financial.accrual).toBeNull();
    expect((await ledgerFor(first)).document.status).toBe("REVERSED");
    await payroll.postRun(owner(), run.id, { expectedVersion: 5, idempotencyKey: key() });
    expect((await payroll.getRun(owner(), run.id)).financial.accrual?.documentNumber).not.toBe(first);
  });

  it("refuses to post when a mapping is missing and accepts an administrator's replacement", async () => {
    const run = await payroll.createRun(preparer(), { periodStart: "2063-07-01", periodEndExclusive: "2063-08-01", idempotencyKey: key() });
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key() });
    const approval = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: run.id, subjectVersion: 1, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });
    await db!.companyAccountingDefaultMapping.delete({ where: { companyId_key: { companyId, key: "PAYROLL_EXPENSE" } } });
    await expect(payroll.postRun(owner(), run.id, { expectedVersion: 3, idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "ACCOUNTING_DEFAULT_MAPPING_REQUIRED" });
    expect((await db!.accountingDocument.count({ where: { companyId, documentType: "PAYROLL_ACCRUAL", status: "DRAFT" } }))).toBe(0);

    await expect(mappings.replace(owner(), "PAYROLL_EXPENSE", { accountId: accounts.salariesPayable!, expectedVersion: null }))
      .rejects.toMatchObject({ reason: "ACCOUNT_NOT_ELIGIBLE" });
    const set = await mappings.replace(owner(), "PAYROLL_EXPENSE", { accountId: accounts.otherExpense!, expectedVersion: null });
    expect(set.version).toBe(0);
    await expect(mappings.replace(owner(), "PAYROLL_EXPENSE", { accountId: accounts.salary!, expectedVersion: null }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    expect((await mappings.replace(owner(), "PAYROLL_EXPENSE", { accountId: accounts.salary!, expectedVersion: 0 })).version).toBe(1);
    const listed = await mappings.list(owner());
    expect(listed.data.find((row) => row.key === "PAYROLL_EXPENSE")).toMatchObject({ status: "CONFIGURED", version: 1 });
    expect(() => parseOpenApiResponseBody("listAccountingDefaultMappings", 200, listed)).not.toThrow();

    await payroll.postRun(owner(), run.id, { expectedVersion: 3, idempotencyKey: key() });
  });

  it("posts an approved claim per line with cost centers and pays the employee through a draft voucher", async () => {
    const created = await expenses.create(employee(), { purpose: `${NAME} travel claim`, idempotencyKey: key(), lines: [
      { incurredOn: "2063-02-10", merchant: "Rail", description: "Train", costCenterId, amount: "120.50" },
      { incurredOn: "2063-02-11", merchant: "Hotel", description: "Night", costCenterId, amount: "300.00" },
    ] });
    const claimId = created.claim.id;
    const approval = await approvals.request(employee(), { subjectType: "EMPLOYEE_EXPENSE_CLAIM", subjectId: claimId, subjectVersion: 0, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });
    const ready = await db!.employeeExpenseClaim.findUniqueOrThrow({ where: { publicId: claimId } });
    expect(ready.status).toBe("READY_FOR_PAYMENT");

    await expect(expenses.postClaim(owner(), claimId, { version: ready.version, documentDate: "2063-02-10", idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "ACCRUAL_BEFORE_EXPENSE" });
    const posted = await expenses.postClaim(owner(), claimId, { version: ready.version, documentDate: "2063-02-15", idempotencyKey: key() });
    const listed = await expenses.list(owner(), { page: 1, pageSize: 25, scope: "company", status: "POSTED" });
    const row = listed.data.find((claim) => claim.id === claimId)!;
    expect(row.financial.accrual).toMatchObject({ status: "POSTED", documentDate: "2063-02-15" });
    expect(() => parseOpenApiResponseBody("listEmployeeExpenseClaims", 200, listed)).not.toThrow();
    const accrual = await ledgerFor(row.financial.accrual!.documentNumber, "EMPLOYEE_EXPENSE_ACCRUAL");
    expect(accrual.lines.map((line) => [line.accountId, line.costCenterId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)])).toEqual([
      [accounts.misc, costCenterId, "120.5000", "0.0000"],
      [accounts.misc, costCenterId, "300.0000", "0.0000"],
      [accounts.accrued, null, "0.0000", "420.5000"],
    ]);

    await expect(expenses.preparePayment(owner(), claimId, { version: posted.version, documentDate: "2063-02-14",
      cashBankAccountId, paymentMethodId: cashMethodId, idempotencyKey: key() })).rejects.toMatchObject({ reason: "PAYMENT_BEFORE_ACCRUAL" });
    const prepared = await expenses.preparePayment(owner(), claimId, { version: posted.version, documentDate: "2063-02-16",
      cashBankAccountId, paymentMethodId: cashMethodId, idempotencyKey: key() });
    const voucher = await payments.get(owner(), BigInt(prepared.paymentId));
    expect(voucher.counterAccountId).toBe(accounts.accrued);
    expect(voucher.counterpartyNameSnapshot).toBe("موظف المصروفات");
    expect(voucher.amount.toFixed(4)).toBe("420.5000");

    // A cancelled voucher frees the claim for a new one or for reversal.
    await payments.cancel(owner(), voucher.id, voucher.accountingDocument.version, "wrong cash box");
    await expenses.reverseClaim(owner(), claimId, { version: prepared.version, reversalDate: "2063-02-17", idempotencyKey: key() });
    const back = await db!.employeeExpenseClaim.findUniqueOrThrow({ where: { publicId: claimId } });
    expect(back.status).toBe("READY_FOR_PAYMENT");
    expect(back.accrualDocumentId).toBeNull();
    expect((await ledgerFor(accrual.document.documentNumber, "EMPLOYEE_EXPENSE_ACCRUAL")).document.status).toBe("REVERSED");
  });

  it("serializes concurrent postings of the same payroll run into a single accrual", async () => {
    const run = await payroll.createRun(preparer(), { periodStart: "2063-09-01", periodEndExclusive: "2063-10-01", idempotencyKey: key() });
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key() });
    const approval = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: run.id, subjectVersion: 1, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });
    const attempts = await Promise.allSettled([1, 2].map(() => payroll.postRun(owner(), run.id, { expectedVersion: 3, idempotencyKey: key() })));
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const runRow = await db!.payrollRun.findUniqueOrThrow({ where: { publicId: run.id } });
    expect(await db!.accountingDocument.count({ where: { companyId, documentType: "PAYROLL_ACCRUAL", documentDate: new Date("2063-09-30") } })).toBe(1);
    expect(runRow.accrualDocumentId).not.toBeNull();
  });
});
