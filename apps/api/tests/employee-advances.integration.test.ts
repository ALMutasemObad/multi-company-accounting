import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmployeeExpenseCostCenterAdapter } from "../src/accounts/employee-expense-cost-center-adapter.js";
import { EmployeeExpenseCurrencyAdapter } from "../src/companies/employee-expense-currency-adapter.js";
import { SourceAccrualPostingService } from "../src/core-accounting/source-accruals/source-accrual-posting.js";
import { createDatabase } from "../src/database.js";
import { EmployeeAdvanceService } from "../src/employee-advances/employee-advance-service.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { EmployeeAdvanceEmployeeAdapter } from "../src/hr/employee-advance-employee-adapter.js";
import { EmployeeAdvanceCashAdapter } from "../src/treasury/employee-advance-cash-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const db = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const key = () => randomUUID();
const NAME = "IT-ADR093";

describe.runIf(enabled)("ADR-093 employee advances", () => {
  let companyId: bigint;
  let userId: bigint;
  let limitedUserId: bigint;
  let employeeId: string;
  let terminatedId: string;
  let costCenterId: bigint;
  let cashId: bigint;
  let branchCashId: bigint;
  let chequesId: bigint;
  let branchId: bigint;
  const accounts: Record<string, bigint> = {};
  let advances: EmployeeAdvanceService;
  const actor = () => ({ companyId, userId });

  const find = async (id: string) => (await advances.list(actor(), { page: 1, pageSize: 100 })).data.find((row) => row.id === id)!;
  const create = (amount: string, overrides: { kind?: "ADVANCE" | "CUSTODY"; dueOn?: string } = {}) => advances.create(actor(), {
    employeeId, kind: "ADVANCE", amount, purpose: "Salary advance", idempotencyKey: key(), ...overrides });
  const pay = (id: string, version = 0, cashBankAccountId = cashId) =>
    advances.pay(actor(), id, { version, paidOn: "2064-02-01", cashBankAccountId, idempotencyKey: key() });
  const journal = async (documentNumber: string) => {
    const document = await db!.accountingDocument.findFirstOrThrow({
      where: { companyId, documentNumber, documentType: "EMPLOYEE_ADVANCE" },
      include: { journalEntries: { include: { lines: { orderBy: { lineNumber: "asc" } } } } },
    });
    const names = new Map(Object.entries(accounts).map(([name, id]) => [id, name]));
    return {
      document,
      lines: document.journalEntries.flatMap((entry) => entry.lines)
        .map((line) => [names.get(line.accountId), line.debitAmount.toFixed(2), line.creditAmount.toFixed(2)]),
    };
  };
  /** The ledger is the truth the advance balances must agree with. */
  const ledgerBalance = async (account: string) => {
    const sum = await db!.journalLine.aggregate({
      where: { companyId, accountId: accounts[account]!, journalEntry: { accountingDocument: { status: { in: ["POSTED", "REVERSED"] } } } },
      _sum: { baseDebitAmount: true, baseCreditAmount: true },
    });
    return Number(sum._sum.baseDebitAmount ?? 0) - Number(sum._sum.baseCreditAmount ?? 0);
  };

  beforeAll(async () => {
    const user = (label: string) => db!.user.create({ data: { emailNormalized: `adr093-${label}-${key()}@example.test`, displayName: label } });
    userId = (await user("cashier")).id;
    limitedUserId = (await user("limited")).id;
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    const organization = await db!.organization.create({ data: { name: `${NAME}-${key()}` } });
    companyId = (await db!.company.create({ data: { organizationId: organization.id, baseCurrencyId: sar.id, name: `${NAME}-${key()}`, timezone: "Asia/Riyadh" } })).id;
    await db!.companyCurrency.create({ data: { companyId, currencyId: sar.id, isActive: true } });
    await db!.userCompany.createMany({ data: [userId, limitedUserId].map((id) => ({ companyId, userId: id })) });
    const types = Object.fromEntries((await db!.accountType.findMany()).map((type) => [type.code, type.id]));
    for (const [name, code, type] of [["cash", "1110", "ASSET"], ["branchCash", "1111", "ASSET"], ["cheques", "1112", "ASSET"], ["advances", "1170", "ASSET"],
      ["deductions", "2150", "LIABILITY"], ["expense", "5510", "EXPENSE"]] as const) {
      accounts[name] = (await db!.account.create({ data: { companyId, accountTypeId: types[type]!, code, nameAr: name, level: 1, allowsPosting: true } })).id;
    }
    for (const [mappingKey, account] of [["EMPLOYEE_ADVANCES", "advances"], ["PAYROLL_DEDUCTIONS_PAYABLE", "deductions"], ["EMPLOYEE_EXPENSE_DEFAULT", "expense"]] as const) {
      await db!.companyAccountingDefaultMapping.create({ data: { companyId, key: mappingKey, accountId: accounts[account]!, source: "MANUAL" } });
    }
    await db!.fiscalYear.create({ data: { companyId, name: "2064", startDate: new Date("2064-01-01"), endDate: new Date("2064-12-31"),
      periods: { create: [{ periodNumber: 1, name: "2064", startDate: new Date("2064-01-01"), endDate: new Date("2064-12-31") }] } } });
    await db!.branch.create({ data: { companyId, code: "BR-000001", nameAr: "الرئيسي", isHeadOffice: true, headOfficeKey: true } });
    branchId = (await db!.branch.create({ data: { companyId, code: "BR-000002", nameAr: "فرع" } })).id;
    const other = await db!.branch.create({ data: { companyId, code: "BR-000003", nameAr: "فرع آخر" } });
    await db!.userBranchAccess.create({ data: { companyId, userId: limitedUserId, branchId: other.id } });
    const cash = async (code: string, account: string, extra: object = {}) =>
      (await db!.cashBankAccount.create({ data: { companyId, ledgerAccountId: accounts[account]!, accountType: "CASH", code, nameAr: code, ...extra } })).id;
    cashId = await cash("ADV-CASH", "cash");
    branchCashId = await cash("ADV-BRANCH", "branchCash", { branchId });
    chequesId = await cash("ADV-CHEQUES", "cheques", { holdsCheques: true });
    costCenterId = (await db!.costCenter.create({ data: { companyId, code: "ADV-CC", nameAr: "مركز" } })).id;
    const employee = async (employeeNumber: string, status: "ACTIVE" | "TERMINATED") => (await db!.employee.create({ data: {
      companyId, employeeNumber, nameAr: `موظف ${employeeNumber}`, employmentType: "FULL_TIME", hireDate: new Date("2063-01-01"), status,
      ...(status === "TERMINATED" ? { terminationDate: new Date("2063-12-31"), terminationReason: "Resigned" } : {}), createdById: userId, updatedById: userId } })).publicId;
    employeeId = await employee("ADV-1", "ACTIVE");
    terminatedId = await employee("ADV-2", "TERMINATED");
    advances = new EmployeeAdvanceService(db!, new EmployeeAdvanceEmployeeAdapter(), new EmployeeExpenseCostCenterAdapter(db!),
      new EmployeeExpenseCurrencyAdapter(), new EmployeeAdvanceCashAdapter(), new SourceAccrualPostingService());
  });

  afterAll(async () => { await db?.$disconnect(); });

  it("pays an advance once and clears it by salary deduction, expense and returned cash", async () => {
    const { id } = await create("1000.00", { dueOn: "2064-06-30" });
    expect(await find(id)).toMatchObject({ status: "DRAFT", outstandingAmount: "0.0000", documentNumber: null });

    const payInput = { version: 0, paidOn: "2064-02-01", cashBankAccountId: cashId, idempotencyKey: key() };
    const paid = await advances.pay(actor(), id, payInput);
    expect(await advances.pay(actor(), id, payInput)).toEqual(paid);
    await expect(pay(id, 1)).rejects.toMatchObject({ reason: "ADVANCE_INVALID_STATE" });
    const row = await find(id);
    expect(row).toMatchObject({ status: "PAID", outstandingAmount: "1000.0000", paidOn: "2064-02-01" });
    expect((await journal(row.documentNumber!)).lines).toEqual([["advances", "1000.00", "0.00"], ["cash", "0.00", "1000.00"]]);

    const settle = (version: number, input: object) => advances.settle(actor(), id, {
      version, settledOn: "2064-03-01", description: "Settlement", idempotencyKey: key(), ...input } as never);
    await settle(1, { kind: "SALARY_DEDUCTION", amount: "400.00" });
    await settle(2, { kind: "EXPENSE", amount: "350.25", costCenterId });
    await expect(settle(3, { kind: "CASH_RETURN", amount: "249.76", cashBankAccountId: cashId })).rejects.toMatchObject({ reason: "SETTLEMENT_EXCEEDS_BALANCE" });
    await expect(settle(3, { kind: "CASH_RETURN", amount: "1.00" })).rejects.toMatchObject({ reason: "INVALID_CASH_BANK_ACCOUNT" });
    await expect(settle(3, { kind: "SALARY_DEDUCTION", amount: "1.00", settledOn: "2064-01-31" })).rejects.toMatchObject({ reason: "SETTLEMENT_BEFORE_PAYMENT" });
    await expect(settle(2, { kind: "SALARY_DEDUCTION", amount: "1.00" })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await settle(3, { kind: "CASH_RETURN", amount: "249.75", cashBankAccountId: cashId });

    const settled = await find(id);
    expect(settled).toMatchObject({ settledAmount: "1000.0000", outstandingAmount: "0.0000" });
    const lines = await Promise.all(settled.settlements.map((item) => journal(item.documentNumber)));
    expect(lines.map((item) => item.lines)).toEqual([
      [["deductions", "400.00", "0.00"], ["advances", "0.00", "400.00"]],
      [["expense", "350.25", "0.00"], ["advances", "0.00", "350.25"]],
      [["cash", "249.75", "0.00"], ["advances", "0.00", "249.75"]],
    ]);
    expect(lines[1]!.document.journalEntries[0]!.lines[0]!.costCenterId).toBe(costCenterId);
    expect(await ledgerBalance("advances")).toBe(0);
    const list = await advances.list(actor(), { page: 1, pageSize: 10, status: "SETTLED" });
    expect(list.data.map((item) => item.id)).toEqual([id]);
    expect((await advances.list(actor(), { page: 1, pageSize: 10, status: "PAID" })).data).toEqual([]);
    expect(() => parseOpenApiResponseBody("listEmployeeAdvances", 200, list)).not.toThrow();
  });

  it("reverses a settlement, then the payment, and keeps balances equal to the ledger", async () => {
    const { id } = await create("500.00", { kind: "CUSTODY", dueOn: "2064-05-01" });
    await pay(id);
    await advances.settle(actor(), id, { version: 1, kind: "SALARY_DEDUCTION", amount: "200.00", settledOn: "2064-03-01", description: "March", idempotencyKey: key() });
    const balances = await advances.balances(actor());
    expect(balances.data).toEqual([{ employee: { employeeNumber: "ADV-1", nameAr: "موظف ADV-1" }, currency: { code: "SAR", decimals: 2 },
      openCount: 1, outstandingAmount: "300.0000", earliestDueOn: "2064-05-01" }]);
    expect(() => parseOpenApiResponseBody("listEmployeeAdvanceBalances", 200, balances)).not.toThrow();
    expect(await ledgerBalance("advances")).toBe(300);

    const reverse = (version: number, reversalDate: string) => advances.reverse(actor(), id, { version, reversalDate, reason: "Paid by mistake", idempotencyKey: key() });
    await expect(reverse(2, "2064-04-01")).rejects.toMatchObject({ reason: "SETTLEMENTS_EXIST" });
    const settlementId = (await find(id)).settlements[0]!.id;
    const undo = (version: number, reversalDate: string) => advances.reverseSettlement(actor(), id, settlementId, { version, reversalDate, idempotencyKey: key() });
    await expect(undo(2, "2064-02-28")).rejects.toMatchObject({ reason: "REVERSAL_BEFORE_DOCUMENT" });
    await undo(2, "2064-04-01");
    await expect(undo(3, "2064-04-01")).rejects.toMatchObject({ reason: "ADVANCE_INVALID_STATE" });
    expect(await find(id)).toMatchObject({ outstandingAmount: "500.0000", settlements: [{ reversedOn: "2064-04-01" }] });
    await expect(reverse(3, "2064-03-31")).rejects.toMatchObject({ reason: "REVERSAL_BEFORE_DOCUMENT" });
    await reverse(3, "2064-04-02");
    expect(await find(id)).toMatchObject({ status: "CANCELLED", outstandingAmount: "0.0000", cancelReason: "Paid by mistake" });
    expect(await ledgerBalance("advances")).toBe(0);
    expect((await advances.balances(actor())).data).toEqual([]);
  });

  it("files the journal under the cash account's branch and refuses accounts outside the user's branches", async () => {
    const { id } = await create("100.00");
    const limited = { companyId, userId: limitedUserId };
    await expect(advances.pay(limited, id, { version: 0, paidOn: "2064-02-01", cashBankAccountId: branchCashId, idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "INVALID_CASH_BANK_ACCOUNT" });
    await expect(pay(id, 0, chequesId)).rejects.toMatchObject({ reason: "INVALID_CASH_BANK_ACCOUNT" });
    await pay(id, 0, branchCashId);
    await advances.settle(actor(), id, { version: 1, kind: "SALARY_DEDUCTION", amount: "100.00", settledOn: "2064-03-01", description: "March", idempotencyKey: key() });
    const row = await find(id);
    for (const number of [row.documentNumber!, row.settlements[0]!.documentNumber]) {
      expect((await journal(number)).document.branchId).toBe(branchId);
    }
  });

  it("cancels drafts, validates input and never reaches another company", async () => {
    await expect(create("10.005")).rejects.toMatchObject({ reason: "INVALID_ADVANCE_AMOUNT" });
    await expect(advances.create(actor(), { employeeId: terminatedId, kind: "ADVANCE", amount: "10.00", purpose: "Late", idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "ADVANCE_EMPLOYEE_INACTIVE" });
    const { id } = await create("10.00");
    await expect(advances.pay(actor(), id, { version: 0, paidOn: "2070-01-01", cashBankAccountId: cashId, idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "POSTING_PERIOD_CLOSED" });
    const stranger = { companyId: 1n, userId };
    await expect(advances.cancel(stranger, id, { version: 0, reason: "Not mine", idempotencyKey: key() })).rejects.toMatchObject({ reason: "ADVANCE_NOT_FOUND" });
    expect((await advances.list(stranger, { page: 1, pageSize: 100, search: "ADV-1" })).data).toEqual([]);
    await advances.cancel(actor(), id, { version: 0, reason: "No longer needed", idempotencyKey: key() });
    await expect(pay(id, 1)).rejects.toMatchObject({ reason: "ADVANCE_INVALID_STATE" });
    const options = await advances.options(actor());
    expect(options.employees.map((row) => row.employeeNumber)).toEqual(["ADV-1"]);
    expect(() => parseOpenApiResponseBody("listEmployeeAdvanceOptions", 200, options)).not.toThrow();
  });

  it("lets only one of two simultaneous settlements take the last balance", async () => {
    const { id } = await create("100.00");
    await pay(id);
    const settle = () => advances.settle(actor(), id, { version: 1, kind: "SALARY_DEDUCTION", amount: "80.00", settledOn: "2064-03-01", description: "Race", idempotencyKey: key() });
    const results = await Promise.allSettled([settle(), settle()]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect((await find(id)).outstandingAmount).toBe("20.0000");
  });

  it("exports the register with the screen filters and figures, without payroll data", async () => {
    const csv = await advances.exportList(actor(), { status: "PAID", search: "ADV-1" }, "csv");
    expect(csv.filename).toBe("employee-advances.csv");
    expect(csv.rowCount).toBe(1);
    const text = csv.content.toString("utf8");
    expect(text).toContain("100.0000");
    expect(text).toContain("80.0000");
    expect(text).toContain("20.0000");
    expect(text).not.toContain("1000.0000");
    const settled = await advances.exportList(actor(), { status: "SETTLED" }, "csv");
    expect(settled.content.toString("utf8")).toContain("1000.0000");
    const xlsx = await advances.exportList(actor(), {}, "xlsx");
    expect(xlsx.content.subarray(0, 2).toString()).toBe("PK");
    const pdf = await advances.exportList(actor(), {}, "pdf");
    expect(pdf.content.subarray(0, 4).toString()).toBe("%PDF");
    expect((await advances.exportList({ companyId: 1n, userId }, {}, "csv")).rowCount).toBe(0);
  });
});
