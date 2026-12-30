import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { PayrollCompanyAdapter } from "../src/companies/payroll-company-adapter.js";
import { createPaymentService } from "../src/composition/create-financial-document-services.js";
import { SourceAccrualPostingService } from "../src/core-accounting/source-accruals/source-accrual-posting.js";
import { resolveDocumentBranch } from "../src/branches/branch-reference.js";
import { createDatabase } from "../src/database.js";
import { EmployeeExpenseEmployeeAdapter } from "../src/hr/employee-expense-employee-adapter.js";
import { PayrollEmployeeAdapter } from "../src/hr/payroll-employee-adapter.js";
import { SourcePaymentDraftAdapter } from "../src/payments/source-payment-draft-adapter.js";
import { PayrollApprovalAdapter } from "../src/payroll/payroll-approval-adapter.js";
import { PayrollService } from "../src/payroll/payroll-service.js";
import { PayrollVault } from "../src/payroll/payroll-vault.js";
import { TreasuryService } from "../src/treasury/treasury-service.js";
import { PayrollOwnerAdapter } from "../src/users/payroll-owner-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const db = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const key = () => randomUUID();
const NAME = "IT-ADR035-3B3";

describe.runIf(enabled)("ADR-035 phase 3b-3 payroll and expense branches", () => {
  let companyId: bigint;
  let ownerId: bigint;
  let preparerId: bigint;
  let branchId: bigint;
  let headOfficeId: bigint;
  const accounts: Record<string, bigint> = {};
  const employees: string[] = [];
  const employeeIds: bigint[] = [];
  let payroll: PayrollService;
  let approvals: ApprovalService;
  const accruals = new SourceAccrualPostingService();
  const owner = () => ({ companyId, userId: ownerId });
  const preparer = () => ({ companyId, userId: preparerId });

  beforeAll(async () => {
    ownerId = (await db!.user.create({ data: { emailNormalized: `b3b3-owner-${key()}@example.test`, displayName: "owner" } })).id;
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    const organizationId = (await db!.organization.create({ data: { name: `${NAME}-${key()}` } })).id;
    await db!.organizationMembership.create({ data: { organizationId, userId: ownerId, role: "OWNER" } });
    companyId = (await db!.company.create({ data: { organizationId, baseCurrencyId: sar.id, name: `${NAME}-${key()}`, timezone: "Asia/Riyadh" } })).id;
    await db!.companyCurrency.create({ data: { companyId, currencyId: sar.id, isActive: true } });
    preparerId = (await db!.user.create({ data: { emailNormalized: `b3b3-prep-${key()}@example.test`, displayName: "preparer" } })).id;
    await db!.userCompany.createMany({ data: [ownerId, preparerId].map((userId) => ({ companyId, userId })) });
    // ADR-052: the service verifies decision eligibility, so the decider
    // needs approvals.decide in this company, not membership alone.
    const deciderRole = await db!.role.create({ data: { companyId: companyId, code: `IT-B3B3-DECIDER-${key()}`, nameAr: "معتمد اختبار" } });
    const decidePermission = await db!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await db!.rolePermission.create({ data: { roleId: deciderRole.id, permissionId: decidePermission.id } });
    await db!.userCompanyRole.create({ data: { userId: ownerId, companyId: companyId, roleId: deciderRole.id } });
    headOfficeId = (await db!.branch.create({ data: { companyId, code: "BR-1", nameAr: "الرئيسي", isHeadOffice: true, headOfficeKey: true } })).id;
    branchId = (await db!.branch.create({ data: { companyId, code: "BR-2", nameAr: "فرع جدة" } })).id;

    const types = Object.fromEntries((await db!.accountType.findMany()).map((type) => [type.code, type.id]));
    const create = async (code: string, type: string, name: string) => {
      accounts[name] = (await db!.account.create({ data: { companyId, accountTypeId: types[type]!, code, nameAr: name, nameEn: name, level: 1, allowsPosting: true } })).id;
    };
    await create("5120", "EXPENSE", "salary");
    await create("2140", "LIABILITY", "salariesPayable");
    await create("5510", "EXPENSE", "misc");
    await create("2130", "LIABILITY", "accrued");
    for (const [mappingKey, account] of [
      ["PAYROLL_EXPENSE", "salary"], ["PAYROLL_PAYABLE", "salariesPayable"],
      ["EMPLOYEE_EXPENSE_DEFAULT", "misc"], ["EMPLOYEE_REIMBURSEMENT_PAYABLE", "accrued"],
    ] as const) {
      await db!.companyAccountingDefaultMapping.create({ data: { companyId, key: mappingKey, accountId: accounts[account]!, source: "MANUAL" } });
    }
    await db!.fiscalYear.create({ data: { companyId, name: `${NAME}-2065`, startDate: new Date("2065-01-01"), endDate: new Date("2065-12-31"),
      periods: { create: [{ periodNumber: 1, name: "Y", startDate: new Date("2065-01-01"), endDate: new Date("2065-12-31") }] } } });
    for (const [index, branch] of [branchId, branchId, null, null].entries()) {
      const employee = await db!.employee.create({ data: { companyId, employeeNumber: `B3B3-${index}`, nameAr: `موظف ${index}`, employmentType: "FULL_TIME",
        hireDate: new Date("2064-01-01"), branchId: branch, createdById: ownerId, updatedById: ownerId } });
      employees.push(employee.publicId);
      employeeIds.push(employee.id);
    }

    const payments = createPaymentService(db!, { treasury: new TreasuryService(db!, new PrismaAccountReferenceLockAdapter()) });
    payroll = new PayrollService(db!, new PayrollCompanyAdapter(), new PayrollOwnerAdapter(), new PayrollEmployeeAdapter(),
      new PayrollVault("test", { test: Buffer.alloc(32, 7).toString("base64") }, "test"),
      { accruals, payments: new SourcePaymentDraftAdapter(payments) });
    const unused: ApprovalSubjectPort = {
      request: async () => { throw new Error("unused"); }, approve: async () => { throw new Error("unused"); }, reject: async () => { throw new Error("unused"); },
    };
    approvals = new ApprovalService(db!, { FINANCIAL_CLOSE_RUN: unused, PROFESSIONAL_TIMESHEET: unused,
      EMPLOYEE_EXPENSE_CLAIM: unused, PAYROLL_RUN: new PayrollApprovalAdapter(payroll) });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it("charges each branch with two or more employees its own salary expense", async () => {
    for (const [index, employeeId] of employees.entries()) {
      await payroll.createAgreement(owner(), { employeeId, startsOn: "2065-01-01", basicSalary: `${(index + 1) * 1000}.00`,
        fixedAllowance: null, idempotencyKey: key() });
    }
    const run = await payroll.createRun(preparer(), { periodStart: "2065-02-01", periodEndExclusive: "2065-03-01", idempotencyKey: key() });
    await payroll.calculateRun(preparer(), run.id, { expectedVersion: 0, idempotencyKey: key() });
    const approval = await approvals.request(preparer(), { subjectType: "PAYROLL_RUN", subjectId: run.id, subjectVersion: 1, idempotencyKey: key() });
    await approvals.approve(owner(), approval.approvalRequest.id, { version: 0, idempotencyKey: key() });
    await payroll.postRun(owner(), run.id, { expectedVersion: 3, idempotencyKey: key() });

    const posted = await payroll.getRun(owner(), run.id);
    const document = await db!.accountingDocument.findFirstOrThrow({
      where: { companyId, documentNumber: posted.financial.accrual!.documentNumber, documentType: "PAYROLL_ACCRUAL" },
      include: { journalEntries: { include: { lines: { orderBy: { lineNumber: "asc" } } } } },
    });
    expect(document.branchId).toBe(headOfficeId);
    expect(document.journalEntries.flatMap((entry) => entry.lines).map((line) =>
      [line.accountId, line.branchId, line.debitAmount.toFixed(2), line.creditAmount.toFixed(2)])).toEqual([
      [accounts.salary, headOfficeId, "7000.00", "0.00"],
      [accounts.salariesPayable, headOfficeId, "0.00", "10000.00"],
      [accounts.salary, branchId, "3000.00", "0.00"],
    ]);
  });

  it("files an expense accrual under the employee's branch and numbers it there", async () => {
    const adapter = new EmployeeExpenseEmployeeAdapter();
    const document = await db!.$transaction(async (tx) => accruals.post(tx, {
      companyId, actorUserId: ownerId, documentType: "EMPLOYEE_EXPENSE_ACCRUAL", documentDate: new Date("2065-04-10"),
      description: "claim", branchId: await adapter.branchOf(tx, companyId, employeeIds[0]!),
      lines: [
        { key: "EMPLOYEE_EXPENSE_DEFAULT", side: "DEBIT", amount: "150.0000" },
        { key: "EMPLOYEE_REIMBURSEMENT_PAYABLE", side: "CREDIT", amount: "150.0000" },
      ],
    }));
    expect(document.documentNumber).toMatch(/^BR2-/);
    const lines = await db!.journalLine.findMany({ where: { companyId, journalEntry: { accountingDocumentId: document.documentId } } });
    expect(lines.map((line) => line.branchId)).toEqual([branchId, branchId]);
    expect(await db!.$transaction((tx) => adapter.branchOf(tx, companyId, employeeIds[2]!))).toBeNull();
  });

  it("refuses a restricted user a warehouse of another branch but not a shared cash account", async () => {
    const warehouse = await db!.warehouse.create({ data: { companyId, branchId, code: "B3B3-W", nameAr: "مستودع جدة" } });
    const shared = await db!.cashBankAccount.create({ data: { companyId, ledgerAccountId: accounts.misc!, accountType: "CASH", code: "B3B3-CASH", nameAr: "صندوق مشترك" } });
    await db!.userBranchAccess.create({ data: { companyId, userId: preparerId, branchId: headOfficeId } });
    try {
      await expect(db!.$transaction((tx) => resolveDocumentBranch(tx, preparer(), { warehouseIds: [warehouse.id] })))
        .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
      await expect(db!.$transaction((tx) => resolveDocumentBranch(tx, preparer(), { cashBankAccountIds: [shared.id] })))
        .resolves.toBe(headOfficeId);
      await expect(db!.$transaction((tx) => resolveDocumentBranch(tx, owner(), { warehouseIds: [warehouse.id] })))
        .resolves.toBe(branchId);
    } finally {
      await db!.userBranchAccess.deleteMany({ where: { companyId, userId: preparerId } });
    }
  });

  it("refuses an inactive branch", async () => {
    const closed = (await db!.branch.create({ data: { companyId, code: "BR-3", nameAr: "مغلق", isActive: false } })).id;
    await expect(db!.$transaction(async (tx) => accruals.post(tx, {
      companyId, actorUserId: ownerId, documentType: "EMPLOYEE_EXPENSE_ACCRUAL", documentDate: new Date("2065-04-10"),
      description: "claim", branchId: closed,
      lines: [
        { key: "EMPLOYEE_EXPENSE_DEFAULT", side: "DEBIT", amount: "1.0000" },
        { key: "EMPLOYEE_REIMBURSEMENT_PAYABLE", side: "CREDIT", amount: "1.0000" },
      ],
    }))).rejects.toMatchObject({ reason: "INVALID_BRANCH" });
  });
});
