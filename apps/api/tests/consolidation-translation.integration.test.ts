import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaAuditAppendAdapter } from "../src/audit/prisma-audit-append-adapter.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { OrganizationConsolidationRateAdapter } from "../src/companies/organization-consolidation-rate-adapter.js";
import { OrganizationOwnerTenantAdapter } from "../src/companies/organization-owner-tenant-adapter.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { ConsolidationOwnershipService } from "../src/organizations/consolidation-ownership-service.js";
import { ConsolidationError } from "../src/organizations/consolidation-ports.js";
import { ConsolidationService } from "../src/organizations/consolidation-service.js";
import { OrganizationConsolidationLedgerAdapter } from "../src/reports/organization-consolidation-ledger-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

type Fixture = { id: bigint; customerId: bigint; supplierId: bigint; periodId: bigint; accounts: Record<"cash" | "ar" | "ap" | "capital" | "revenue" | "expense", bigint> };
type Statement = Awaited<ReturnType<ConsolidationService["statement"]>>;

/**
 * ADR-124: Riyadh reports in SAR and keeps the group's USD rates; Dallas keeps its books in USD;
 * Berlin keeps EUR, for which no rate is recorded.
 */
describe.runIf(enabled)("ADR-124 consolidation across currencies and ownership on MariaDB", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  let organizationId: bigint;
  let ownerId: bigint;
  let viewerId: bigint;
  const companies: Fixture[] = [];
  let service: ConsolidationService;
  let ownership: ConsolidationOwnershipService;

  async function post(index: number, date: string, lines: Array<{ account: keyof Fixture["accounts"]; debit?: string; credit?: string; tagged?: boolean }>) {
    const company = companies[index]!;
    const row = await prisma!.company.findUniqueOrThrow({ where: { id: company.id } });
    const document = await prisma!.accountingDocument.create({ data: {
      branchId: await ensureHeadOfficeBranch(prisma!, company.id), companyId: company.id, fiscalPeriodId: company.periodId,
      documentType: "MANUAL_JOURNAL", documentNumber: `FX-${randomUUID().slice(0, 8)}`, documentDate: new Date(`${date}T00:00:00.000Z`),
      description: "قيد اختبار ترجمة القوائم الموحدة", status: "POSTED", createdBy: ownerId, postedBy: ownerId, postedAt: new Date(),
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

  const row = (statement: Statement, code: string) => statement.rows.find((item) => item.code === code);
  const company = (statement: Statement, index: number) => statement.companies.find(({ id }) => id === companies[index]!.id.toString());
  const amountOf = (statement: Statement, code: string, index: number) =>
    row(statement, code)?.amounts.find(({ companyId }) => companyId === companies[index]!.id.toString())?.amount;

  beforeAll(async () => {
    const [sar, usd, eur] = await Promise.all(["SAR", "USD", "EUR"].map((code) => prisma!.currency.upsert({
      where: { scopeKey_code: { scopeKey: "GLOBAL", code } }, update: {},
      create: { code, nameAr: code, decimals: 2, scope: "GLOBAL", scopeKey: "GLOBAL" },
    })));
    organizationId = (await prisma!.organization.create({ data: { code: `FX-ORG-${suffix}`, name: "مجموعة العملات" } })).id;
    ownerId = (await prisma!.user.create({ data: { emailNormalized: `fx-owner-${suffix}@example.test`, passwordHash: "not-used", displayName: "FX owner" } })).id;
    viewerId = (await prisma!.user.create({ data: { emailNormalized: `fx-viewer-${suffix}@example.test`, passwordHash: "not-used", displayName: "FX viewer" } })).id;
    const types = Object.fromEntries(await Promise.all(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"].map(async (code) =>
      [code, (await prisma!.accountType.findUniqueOrThrow({ where: { code } })).id] as const)));
    const chart = [["cash", "1100", "ASSET", "النقد"], ["ar", "1200", "ASSET", "الذمم المدينة"], ["ap", "2100", "LIABILITY", "الذمم الدائنة"],
      ["capital", "3100", "EQUITY", "رأس المال"], ["revenue", "4100", "REVENUE", "الإيرادات"], ["expense", "5100", "EXPENSE", "المصروفات"]] as const;
    for (const [index, currency] of [sar!, usd!, eur!].entries()) {
      const company = await prisma!.company.create({ data: { organizationId, baseCurrencyId: currency.id, code: `FX${index}-${suffix}`, name: `شركة ${currency.code}`, timezone: "Asia/Riyadh" } });
      const accounts = Object.fromEntries(await Promise.all(chart.map(async ([key, code, type, nameAr]) =>
        [key, (await prisma!.account.create({ data: { companyId: company.id, accountTypeId: types[type]!, code, nameAr, level: 1, allowsPosting: true } })).id] as const))) as Fixture["accounts"];
      const customer = await prisma!.customer.create({ data: { companyId: company.id, receivableAccountId: accounts.ar, code: "C-1", nameAr: "شركة شقيقة" } });
      const supplier = await prisma!.supplier.create({ data: { companyId: company.id, payableAccountId: accounts.ap, code: "S-1", nameAr: "شركة شقيقة" } });
      const year = await prisma!.fiscalYear.create({ data: { companyId: company.id, name: "سنة", startDate: new Date("2057-01-01T00:00:00.000Z"), endDate: new Date("2057-12-31T00:00:00.000Z"),
        periods: { create: { periodNumber: 1, name: "الفترة", startDate: new Date("2057-01-01T00:00:00.000Z"), endDate: new Date("2057-12-31T00:00:00.000Z") } } }, include: { periods: true } });
      companies.push({ id: company.id, customerId: customer.id, supplierId: supplier.id, periodId: year.periods[0]!.id, accounts });
    }
    const [riyadh, dallas, berlin] = companies;
    await prisma!.userCompany.createMany({ data: [
      ...companies.map(({ id }) => ({ userId: ownerId, companyId: id, isActive: true })),
      { userId: viewerId, companyId: dallas!.id, isActive: true },
    ] });
    await prisma!.organizationMembership.createMany({ data: [
      { organizationId, userId: ownerId, role: "OWNER" },
      { organizationId, userId: viewerId, role: "VIEWER" },
    ] });
    await prisma!.intercompanyCounterparty.createMany({ data: [
      { organizationId, companyId: riyadh!.id, counterpartyCompanyId: dallas!.id, customerId: riyadh!.customerId, supplierId: riyadh!.supplierId },
      { organizationId, companyId: dallas!.id, counterpartyCompanyId: riyadh!.id, customerId: dallas!.customerId, supplierId: dallas!.supplierId },
    ] });
    // Riyadh's USD rates (SAR per 1 USD); Berlin's EUR has no rate anywhere.
    await prisma!.companyCurrency.create({ data: { companyId: riyadh!.id, currencyId: usd!.id } });
    await prisma!.companyExchangeRate.createMany({ data: [["2057-01-10", "3.70000000"], ["2057-02-10", "3.80000000"], ["2057-03-10", "3.90000000"]].map(([date, rate]) => ({
      companyId: riyadh!.id, currencyId: usd!.id, rateDate: new Date(`${date}T00:00:00.000Z`), rate: rate!, updatedById: ownerId,
    })) });
    // Dallas's own SAR rate (USD per 1 SAR) is used only when the group presents in USD.
    await prisma!.companyCurrency.create({ data: { companyId: dallas!.id, currencyId: sar!.id } });
    await prisma!.companyExchangeRate.create({ data: { companyId: dallas!.id, currencyId: sar!.id, rateDate: new Date("2057-01-01T00:00:00.000Z"), rate: "0.20000000", updatedById: ownerId } });
    void berlin;

    const grants = new Set(companies.map(({ id }) => id.toString()));
    const tenant = new OrganizationOwnerTenantAdapter(prisma!);
    service = new ConsolidationService(prisma!, {
      tenant,
      permissions: { permittedCompanies: async (_user, ids) => ids.filter((id) => grants.has(id.toString())) },
      ledger: new OrganizationConsolidationLedgerAdapter(prisma!),
      rates: new OrganizationConsolidationRateAdapter(prisma!),
    });
    ownership = new ConsolidationOwnershipService(prisma!, { tenant, audit: new PrismaAuditAppendAdapter() });

    await post(0, "2057-01-05", [{ account: "cash", debit: "10000.0000" }, { account: "capital", credit: "10000.0000" }]);
    await post(1, "2057-01-05", [{ account: "cash", debit: "1000.0000" }, { account: "capital", credit: "1000.0000" }]);
    await post(2, "2057-01-05", [{ account: "cash", debit: "500.0000" }, { account: "capital", credit: "500.0000" }]);
    // Dallas sells to Riyadh for 200 USD; Riyadh books 760 SAR at that day's 3.80.
    await post(1, "2057-02-01", [{ account: "ar", debit: "200.0000", tagged: true }, { account: "revenue", credit: "200.0000" }]);
    await post(0, "2057-02-01", [{ account: "expense", debit: "760.0000" }, { account: "ap", credit: "760.0000", tagged: true }]);
    // Dallas also sells 300 outside the group and spends 100.
    await post(1, "2057-02-15", [{ account: "cash", debit: "300.0000" }, { account: "revenue", credit: "300.0000" }]);
    await post(1, "2057-02-20", [{ account: "expense", debit: "100.0000" }, { account: "cash", credit: "100.0000" }]);
  });

  afterAll(async () => {
    if (!prisma) return;
    const ids = companies.map(({ id }) => id);
    await prisma.organizationAuditLog.deleteMany({ where: { organizationId } });
    await prisma.organizationCompanyOwnership.deleteMany({ where: { companyId: { in: ids }, organizationId } });
    await prisma.intercompanyCounterparty.deleteMany({ where: { organizationId } });
    await prisma.organizationMembership.deleteMany({ where: { organizationId } });
    await prisma.userCompany.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.companyExchangeRate.deleteMany({ where: { companyId: { in: ids } } });
    await prisma.companyCurrency.deleteMany({ where: { companyId: { in: ids } } });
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
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, viewerId] } } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  it("translates balances at the closing rate and profit at the year's average, with the difference on its own line", async () => {
    const statement = await service.statement(ownerId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-03-31", currencyCode: "SAR" });
    expect(() => parseOpenApiResponseBody("getConsolidatedFinancialPosition", 200, statement)).not.toThrow();
    const [riyadh, dallas, berlin] = companies.map(({ id }) => id.toString());
    expect([0, 1, 2].map((index) => company(statement, index)).map((item) => [item?.included, item?.exclusionReason, item?.missingRateDate]))
      .toEqual([[true, null, null], [true, null, null], [false, "RATE_MISSING", "2057-03-31"]]);
    expect(statement.translation).toEqual({
      method: "CURRENT_RATE",
      rateSourceCompanyId: riyadh,
      companies: [{
        companyId: dallas, currencyCode: "USD",
        closingRate: { rate: "3.90000000", rateDate: "2057-03-10" },
        averageRates: [{ dateFrom: "2057-01-01", dateTo: "2057-03-31", rate: "3.80000000", ratesCount: 3, fallbackRateDate: null }],
        difference: "40.0000",
      }],
      difference: "40.0000",
    });
    void berlin;
    // Dallas: cash 1,200 USD and receivable 200 at 3.90; capital 1,000 at 3.90; revenue 500 and expense 100 at 3.80.
    expect(amountOf(statement, "1100", 1)).toBe("4680.0000");
    expect(amountOf(statement, "3100", 1)).toBe("3900.0000");
    expect(amountOf(statement, "4100", 1)).toBe("1900.0000");
    expect(amountOf(statement, "5100", 1)).toBe("380.0000");
    // The intercompany sale is removed on both sides after translation.
    expect(row(statement, "1200")).toMatchObject({ elimination: "-780.0000", consolidated: "0.0000" });
    expect(row(statement, "2100")).toMatchObject({ elimination: "-760.0000", consolidated: "0.0000" });
    expect(row(statement, "4100")).toMatchObject({ elimination: "-760.0000", consolidated: "1140.0000" });
    expect(row(statement, "5100")).toMatchObject({ elimination: "-760.0000", consolidated: "380.0000" });
    expect(statement.netIncome).toBe("760.0000");
    expect(statement.totalEquity).toBe("14700.0000");
    // Dallas's receivable moved to 3.90 while Riyadh's payable stays at 3.80: shown, never hidden.
    expect(statement.intercompanyDifference).toEqual({ balanceSheet: "-20.0000", income: "0.0000" });
    expect(statement.balanced).toBe(false);
    expect(statement.nonControllingInterest).toEqual({ companies: [], equity: "0.0000", profit: "0.0000" });
    expect(statement.attributableToOwners).toEqual({ equity: "14700.0000", profit: "760.0000" });
  });

  it("translates the income statement at the period's average and falls back to the closing rate", async () => {
    const income = await service.statement(ownerId, organizationId, { statement: "INCOME_STATEMENT", dateFrom: "2057-02-01", dateTo: "2057-02-28", currencyCode: "SAR" });
    expect(() => parseOpenApiResponseBody("getConsolidatedIncomeStatement", 200, income)).not.toThrow();
    expect(income.translation.companies[0]).toMatchObject({
      closingRate: { rate: "3.80000000", rateDate: "2057-02-10" },
      averageRates: [{ dateFrom: "2057-02-01", dateTo: "2057-02-28", rate: "3.80000000", ratesCount: 1, fallbackRateDate: null }],
      difference: null,
    });
    expect(income.translation.difference).toBeNull();
    expect(row(income, "4100")).toMatchObject({ elimination: "-760.0000", consolidated: "1140.0000" });
    expect(income.netIncome).toBe("760.0000");
    expect(income.intercompanyDifference).toEqual({ balanceSheet: null, income: "0.0000" });

    const quiet = await service.statement(ownerId, organizationId, { statement: "INCOME_STATEMENT", dateFrom: "2057-03-15", dateTo: "2057-03-31", currencyCode: "SAR" });
    expect(quiet.translation.companies[0]?.averageRates).toEqual([
      { dateFrom: "2057-03-15", dateTo: "2057-03-31", rate: "3.90000000", ratesCount: 0, fallbackRateDate: "2057-03-10" },
    ]);
  });

  it("leaves a company out when the rate table has no rate on or before the date, and reads the presentation company's table", async () => {
    const early = await service.statement(ownerId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-01-05", currencyCode: "SAR" });
    expect(company(early, 1)).toMatchObject({ included: false, exclusionReason: "RATE_MISSING", missingRateDate: "2057-01-05" });
    expect(early.translation.companies).toEqual([]);
    expect(early.rows.every((item) => item.amounts.length === 1)).toBe(true);
    expect(early.balanced).toBe(true);

    // Presented in USD, the rates come from Dallas's table instead: 0.20 USD per SAR for Riyadh.
    const usd = await service.statement(ownerId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-03-31", currencyCode: "USD" });
    expect(usd.translation.rateSourceCompanyId).toBe(companies[1]!.id.toString());
    expect([0, 1, 2].map((index) => company(usd, index)?.exclusionReason)).toEqual([null, null, "RATE_MISSING"]);
    expect(usd.translation.companies).toMatchObject([{ companyId: companies[0]!.id.toString(), currencyCode: "SAR", closingRate: { rate: "0.20000000", rateDate: "2057-01-01" } }]);
    expect(amountOf(usd, "1100", 0)).toBe("2000.0000");
    expect(amountOf(usd, "1100", 1)).toBe("1200.0000");
  });

  it("stores the group's ownership with versions and audit, and only an owner or admin may change it", async () => {
    const dallas = companies[1]!.id;
    const before = await ownership.list(ownerId, organizationId);
    expect(() => parseOpenApiResponseBody("getOrganizationOwnership", 200, before)).not.toThrow();
    expect(before.canManage).toBe(true);
    expect(before.companies).toHaveLength(3);
    expect(before.companies.every(({ ownershipPercent, version }) => ownershipPercent === "100.0000" && version === null)).toBe(true);

    const saved = await ownership.set(ownerId, organizationId, { companyId: dallas, ownershipPercent: "60" });
    expect(() => parseOpenApiResponseBody("setOrganizationOwnership", 200, saved)).not.toThrow();
    expect(saved).toMatchObject({ companyId: dallas.toString(), ownershipPercent: "60.0000", version: 1 });
    await expect(ownership.set(ownerId, organizationId, { companyId: dallas, ownershipPercent: "70" }))
      .rejects.toEqual(new ConsolidationError("VERSION_CONFLICT"));
    const again = await ownership.set(ownerId, organizationId, { companyId: dallas, ownershipPercent: "60.0000", version: 1 });
    expect(again.version).toBe(2);
    const audit = await prisma!.organizationAuditLog.findMany({ where: { organizationId, action: "ORGANIZATION_OWNERSHIP_SET" }, orderBy: { id: "asc" } });
    expect(audit.map(({ details }) => details)).toEqual([
      { companyId: dallas.toString(), ownershipPercent: "60.0000", previousPercent: "100.0000" },
      { companyId: dallas.toString(), ownershipPercent: "60.0000", previousPercent: "60.0000" },
    ]);

    for (const value of ["0", "0.0000", "100.0001", "100.5"]) {
      await expect(ownership.set(ownerId, organizationId, { companyId: dallas, ownershipPercent: value, version: 2 }))
        .rejects.toEqual(new ConsolidationError("OWNERSHIP_INVALID_PERCENT"));
    }
    await expect(ownership.set(viewerId, organizationId, { companyId: dallas, ownershipPercent: "50", version: 2 }))
      .rejects.toEqual(new ConsolidationError("ORGANIZATION_ACCESS_DENIED"));
    const viewer = await ownership.list(viewerId, organizationId);
    expect(viewer).toMatchObject({ canManage: false, companies: [{ companyId: dallas.toString(), ownershipPercent: "60.0000", version: 2 }] });
    await prisma!.organizationMembership.update({ where: { organizationId_userId: { organizationId, userId: viewerId } }, data: { role: "ADMIN" } });
    try {
      await expect(ownership.set(viewerId, organizationId, { companyId: companies[0]!.id, ownershipPercent: "50" }))
        .rejects.toEqual(new ConsolidationError("OWNERSHIP_COMPANY_NOT_AVAILABLE"));
    } finally {
      await prisma!.organizationMembership.update({ where: { organizationId_userId: { organizationId, userId: viewerId } }, data: { role: "VIEWER" } });
    }
    await expect(ownership.list(ownerId, 999_999_999n)).rejects.toEqual(new ConsolidationError("ORGANIZATION_ACCESS_DENIED"));
  });

  it("consolidates a 60% company in full and shows the non-controlling interest in equity and profit", async () => {
    const statement = await service.statement(ownerId, organizationId, { statement: "FINANCIAL_POSITION", asOf: "2057-03-31", currencyCode: "SAR" });
    const dallas = companies[1]!.id.toString();
    expect(company(statement, 1)).toMatchObject({ ownershipPercent: "60.0000", included: true });
    expect(amountOf(statement, "1100", 1)).toBe("4680.0000");
    // Dallas's net assets 5,460 SAR (cash 4,680 + receivable 780), profit 1,520 SAR; 40% belongs to others.
    expect(statement.nonControllingInterest).toEqual({
      companies: [{ companyId: dallas, ownershipPercent: "60.0000", netAssets: "5460.0000", profit: "1520.0000", equity: "2184.0000", profitShare: "608.0000" }],
      equity: "2184.0000",
      profit: "608.0000",
    });
    expect(statement.totalEquity).toBe("14700.0000");
    expect(statement.attributableToOwners).toEqual({ equity: "12516.0000", profit: "152.0000" });
    expect(() => parseOpenApiResponseBody("getConsolidatedFinancialPosition", 200, statement)).not.toThrow();

    const income = await service.statement(ownerId, organizationId, { statement: "INCOME_STATEMENT", dateFrom: "2057-02-01", dateTo: "2057-02-28", currencyCode: "SAR" });
    expect(income.nonControllingInterest).toEqual({
      companies: [{ companyId: dallas, ownershipPercent: "60.0000", netAssets: null, profit: "1520.0000", equity: null, profitShare: "608.0000" }],
      equity: null,
      profit: "608.0000",
    });
    expect(income.attributableToOwners).toEqual({ equity: null, profit: "152.0000" });
    expect(income.totalEquity).toBeNull();
  });
});
