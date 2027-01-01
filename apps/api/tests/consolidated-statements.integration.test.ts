import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { OrganizationConsolidationRateAdapter } from "../src/companies/organization-consolidation-rate-adapter.js";
import { OrganizationOwnerTenantAdapter } from "../src/companies/organization-owner-tenant-adapter.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { ConsolidationError } from "../src/organizations/consolidation-ports.js";
import { ConsolidationService } from "../src/organizations/consolidation-service.js";
import { OrganizationConsolidationLedgerAdapter } from "../src/reports/organization-consolidation-ledger-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

type Fixture = { id: bigint; customerId: bigint; supplierId: bigint; periodId: bigint; accounts: Record<"cash" | "ar" | "ap" | "capital" | "revenue" | "expense", bigint> };

describe.runIf(enabled)("ADR-121 consolidated statements on MariaDB", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  let organizationId: bigint;
  let userId: bigint;
  const companies: Fixture[] = [];
  const grants = new Map<string, Set<string>>();
  let service: ConsolidationService;

  async function post(index: number, date: string, lines: Array<{ account: keyof Fixture["accounts"]; debit?: string; credit?: string; tagged?: boolean }>) {
    const company = companies[index]!;
    const row = await prisma!.company.findUniqueOrThrow({ where: { id: company.id } });
    const document = await prisma!.accountingDocument.create({ data: {
      branchId: await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, company.id)), companyId: company.id, fiscalPeriodId: company.periodId,
      documentType: "MANUAL_JOURNAL", documentNumber: `CS-${randomUUID().slice(0, 8)}`, documentDate: new Date(`${date}T00:00:00.000Z`),
      description: "قيد اختبار القوائم الموحدة", status: "POSTED", createdBy: userId, postedBy: userId, postedAt: new Date(),
    } });
    const entry = await prisma!.journalEntry.create({ data: { companyId: company.id, accountingDocumentId: document.id, entryNumber: 1, entryDate: document.documentDate, description: document.description } });
    await prisma!.journalLine.createMany({ data: lines.map((line, lineIndex) => ({
      companyId: company.id, journalEntryId: entry.id, lineNumber: lineIndex + 1, accountId: company.accounts[line.account],
      customerId: line.tagged && line.account === "ar" ? company.customerId : null,
      supplierId: line.tagged && line.account === "ap" ? company.supplierId : null,
      currencyId: row.baseCurrencyId, exchangeRate: "1.00000000",
      debitAmount: line.debit ?? "0.0000", creditAmount: line.credit ?? "0.0000",
      baseDebitAmount: line.debit ?? "0.0000", baseCreditAmount: line.credit ?? "0.0000",
    })) });
  }

  const row = (statement: { rows: Array<{ code: string; amounts: Array<{ amount: string }>; elimination: string; consolidated: string }> }, code: string) =>
    statement.rows.find((item) => item.code === code);

  beforeAll(async () => {
    const [sar, usd] = await Promise.all(["SAR", "USD"].map((code) => prisma!.currency.upsert({
      where: { scopeKey_code: { scopeKey: "GLOBAL", code } }, update: {},
      create: { code, nameAr: code, decimals: 2, scope: "GLOBAL", scopeKey: "GLOBAL" },
    })));
    organizationId = (await prisma!.organization.create({ data: { code: `CS-ORG-${suffix}`, name: "مجموعة القوائم الموحدة" } })).id;
    userId = (await prisma!.user.create({ data: { emailNormalized: `cs-owner-${suffix}@example.test`, passwordHash: "not-used", displayName: "CS owner" } })).id;
    const types = Object.fromEntries(await Promise.all(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"].map(async (code) =>
      [code, (await prisma!.accountType.findUniqueOrThrow({ where: { code } })).id] as const)));
    const chart = [["cash", "1100", "ASSET", "النقد"], ["ar", "1200", "ASSET", "الذمم المدينة"], ["ap", "2100", "LIABILITY", "الذمم الدائنة"],
      ["capital", "3100", "EQUITY", "رأس المال"], ["revenue", "4100", "REVENUE", "الإيرادات"], ["expense", "5100", "EXPENSE", "المصروفات"]] as const;
    for (const [index, currency] of [sar!, sar!, usd!].entries()) {
      const company = await prisma!.company.create({ data: { organizationId, baseCurrencyId: currency.id, code: `CS${index}-${suffix}`, name: `شركة ${index + 1}`, timezone: "Asia/Riyadh" } });
      const accounts = Object.fromEntries(await Promise.all(chart.map(async ([key, code, type, nameAr]) =>
        [key, (await prisma!.account.create({ data: { companyId: company.id, accountTypeId: types[type]!, code, nameAr, level: 1, allowsPosting: true } })).id] as const))) as Fixture["accounts"];
      const customer = await prisma!.customer.create({ data: { companyId: company.id, receivableAccountId: accounts.ar, code: "C-1", nameAr: "شركة شقيقة" } });
      const supplier = await prisma!.supplier.create({ data: { companyId: company.id, payableAccountId: accounts.ap, code: "S-1", nameAr: "شركة شقيقة" } });
      const year = await prisma!.fiscalYear.create({ data: { companyId: company.id, name: "سنة", startDate: new Date("2057-01-01T00:00:00.000Z"), endDate: new Date("2057-12-31T00:00:00.000Z"),
        periods: { create: { periodNumber: 1, name: "الفترة", startDate: new Date("2057-01-01T00:00:00.000Z"), endDate: new Date("2057-12-31T00:00:00.000Z") } } }, include: { periods: true } });
      companies.push({ id: company.id, customerId: customer.id, supplierId: supplier.id, periodId: year.periods[0]!.id, accounts });
    }
    await prisma!.userCompany.createMany({ data: companies.map(({ id }) => ({ userId, companyId: id, isActive: true })) });
    await prisma!.organizationMembership.create({ data: { organizationId, userId, role: "VIEWER" } });
    const [a, b] = companies;
    await prisma!.intercompanyCounterparty.createMany({ data: [
      { organizationId, companyId: a!.id, counterpartyCompanyId: b!.id, customerId: a!.customerId, supplierId: a!.supplierId },
      { organizationId, companyId: b!.id, counterpartyCompanyId: a!.id, customerId: b!.customerId, supplierId: b!.supplierId },
    ] });
    const all = new Set(companies.map(({ id }) => id.toString()));
    grants.set("reports.financial_position.view", new Set(all));
    grants.set("reports.income_statement.view", new Set(all));
    service = new ConsolidationService(prisma!, {
      tenant: new OrganizationOwnerTenantAdapter(prisma!),
      permissions: { permittedCompanies: async (_user, ids, permission) => ids.filter((id) => grants.get(permission)?.has(id.toString())) },
      ledger: new OrganizationConsolidationLedgerAdapter(prisma!),
      rates: new OrganizationConsolidationRateAdapter(prisma!),
    });

    await post(0, "2057-01-05", [{ account: "cash", debit: "5000.0000" }, { account: "capital", credit: "5000.0000" }]);
    await post(1, "2057-01-05", [{ account: "cash", debit: "3000.0000" }, { account: "capital", credit: "3000.0000" }]);
    await post(2, "2057-01-05", [{ account: "cash", debit: "100.0000" }, { account: "capital", credit: "100.0000" }]);
    // A sells to B for 1,000; B books the same expense.
    await post(0, "2057-02-01", [{ account: "ar", debit: "1000.0000", tagged: true }, { account: "revenue", credit: "1000.0000" }]);
    await post(1, "2057-02-01", [{ account: "expense", debit: "1000.0000" }, { account: "ap", credit: "1000.0000", tagged: true }]);
    // B pays 600 of it.
    await post(1, "2057-02-10", [{ account: "ap", debit: "600.0000", tagged: true }, { account: "cash", credit: "600.0000" }]);
    await post(0, "2057-02-10", [{ account: "cash", debit: "600.0000" }, { account: "ar", credit: "600.0000", tagged: true }]);
    // A also sells 200 outside the group.
    await post(0, "2057-02-15", [{ account: "cash", debit: "200.0000" }, { account: "revenue", credit: "200.0000" }]);
    // In March B records another 50 payment that A never received.
    await post(1, "2057-03-05", [{ account: "ap", debit: "50.0000", tagged: true }, { account: "cash", credit: "50.0000" }]);
  });

  afterAll(async () => {
    if (!prisma) return;
    const ids = companies.map(({ id }) => id);
    await prisma.intercompanyCounterparty.deleteMany({ where: { organizationId } });
    await prisma.organizationMembership.deleteMany({ where: { organizationId } });
    await prisma.userCompany.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.journalLine.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.journalEntry.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.accountingDocument.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.customer.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.supplier.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.fiscalPeriod.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.fiscalYear.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.account.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.branch.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.masterDataCodeSequence.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.company.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  it("adds the same-currency companies, removes the intercompany balance and sale, and balances", async () => {
    const statement = await service.statement(userId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-02-28" });
    expect(() => parseOpenApiResponseBody("getConsolidatedFinancialPosition", 200, statement)).not.toThrow();
    expect(statement.currencyCode).toBe("SAR");
    expect(statement.companies.map(({ included, exclusionReason }) => [included, exclusionReason])).toEqual([[true, null], [true, null], [false, "RATE_MISSING"]]);
    expect(statement.pairs).toEqual([{ companyId: companies[0]!.id.toString(), counterpartyCompanyId: companies[1]!.id.toString(), eliminated: true }]);
    expect(row(statement, "1100")).toMatchObject({ amounts: [{ amount: "5800.0000" }, { amount: "2400.0000" }], elimination: "0.0000", consolidated: "8200.0000" });
    expect(row(statement, "1200")).toMatchObject({ elimination: "-400.0000", consolidated: "0.0000" });
    expect(row(statement, "2100")).toMatchObject({ elimination: "-400.0000", consolidated: "0.0000" });
    expect(row(statement, "4100")).toMatchObject({ amounts: [{ amount: "1200.0000" }, { amount: "0.0000" }], elimination: "-1000.0000", consolidated: "200.0000" });
    expect(row(statement, "5100")).toMatchObject({ elimination: "-1000.0000", consolidated: "0.0000" });
    expect(statement.netIncome).toBe("200.0000");
    expect(statement.intercompanyDifference).toEqual({ balanceSheet: "0.0000", income: "0.0000" });
    expect(statement.balanced).toBe(true);
  });

  it("shows a settlement recorded on one side only as a balance-sheet difference", async () => {
    const statement = await service.statement(userId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-03-31" });
    expect(row(statement, "1200")).toMatchObject({ elimination: "-400.0000" });
    expect(row(statement, "2100")).toMatchObject({ elimination: "-350.0000" });
    expect(statement.intercompanyDifference.balanceSheet).toBe("-50.0000");
    expect(statement.balanced).toBe(false);
  });

  it("builds the income statement for a period and can present another currency", async () => {
    const income = await service.statement(userId, organizationId, { statement: "INCOME_STATEMENT", dateFrom: "2057-02-01", dateTo: "2057-02-28" });
    expect(() => parseOpenApiResponseBody("getConsolidatedIncomeStatement", 200, income)).not.toThrow();
    expect(income.rows.map(({ code }) => code)).toEqual(["4100", "5100"]);
    expect(income.totals).toMatchObject({ REVENUE: { consolidated: "200.0000", elimination: "-1000.0000" }, EXPENSE: { consolidated: "0.0000" } });
    expect(income.netIncome).toBe("200.0000");

    const usd = await service.statement(userId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-02-28", currencyCode: "USD" });
    expect(usd.companies.filter(({ included }) => included).map(({ id }) => id)).toEqual([companies[2]!.id.toString()]);
    expect(row(usd, "1100")?.consolidated).toBe("100.0000");
    await expect(service.statement(userId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-02-28", currencyCode: "EUR" }))
      .rejects.toEqual(new ConsolidationError("CONSOLIDATION_CURRENCY_NOT_AVAILABLE"));
    await expect(service.statement(userId, organizationId, { statement: "INCOME_STATEMENT", dateFrom: "2057-03-01", dateTo: "2057-02-01" }))
      .rejects.toEqual(new ConsolidationError("CONSOLIDATION_INVALID_RANGE"));
  });

  it("leaves out a company without the statement permission and does not eliminate one-sided links", async () => {
    const [a, b] = companies;
    grants.get("reports.financial_position.view")!.delete(b!.id.toString());
    try {
      const statement = await service.statement(userId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-02-28" });
      expect(statement.companies.find(({ id }) => id === b!.id.toString())).toMatchObject({ included: false, exclusionReason: "PERMISSION" });
      expect(statement.rows.every((item) => item.amounts.every(({ companyId }) => companyId !== b!.id.toString()))).toBe(true);
      expect(row(statement, "1200")).toMatchObject({ elimination: "0.0000", consolidated: "400.0000" });
    } finally {
      grants.get("reports.financial_position.view")!.add(b!.id.toString());
    }

    await prisma!.intercompanyCounterparty.deleteMany({ where: { companyId: b!.id, counterpartyCompanyId: a!.id } });
    const oneSided = await service.statement(userId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-02-28" });
    expect(oneSided.pairs[0]).toMatchObject({ eliminated: false });
    expect(row(oneSided, "1200")).toMatchObject({ elimination: "0.0000", consolidated: "400.0000" });
    expect(oneSided.balanced).toBe(true);
  });
});
