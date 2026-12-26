import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { PrismaAuditAppendAdapter } from "../src/audit/prisma-audit-append-adapter.js";
import { OrganizationOwnerTenantAdapter } from "../src/companies/organization-owner-tenant-adapter.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { IntercompanyError } from "../src/organizations/intercompany-ports.js";
import { IntercompanyService } from "../src/organizations/intercompany-service.js";
import { OrganizationIntercompanyBalanceAdapter } from "../src/reports/organization-intercompany-balance-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("ADR-120 intercompany balances on MariaDB", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  let organizationId: bigint;
  let ownerId: bigint;
  let viewerId: bigint;
  const companies: Array<{ id: bigint; customerId: bigint; supplierId: bigint; receivableId: bigint; payableId: bigint; offsetId: bigint; periodId: bigint }> = [];
  // Which companies the fake RBAC port grants, per permission.
  const grants = new Map<string, Set<string>>();
  let service: IntercompanyService;

  async function post(index: number, date: string, lines: Array<{ accountId: bigint; debit?: string; credit?: string; customerId?: bigint; supplierId?: bigint }>, status: "POSTED" | "DRAFT" = "POSTED") {
    const company = companies[index]!;
    const companyRow = await prisma!.company.findUniqueOrThrow({ where: { id: company.id } });
    const document = await prisma!.accountingDocument.create({ data: {
      branchId: await ensureHeadOfficeBranch(prisma!, company.id), companyId: company.id, fiscalPeriodId: company.periodId,
      documentType: "MANUAL_JOURNAL", documentNumber: `IC-${randomUUID().slice(0, 8)}`, documentDate: new Date(`${date}T00:00:00.000Z`),
      description: "قيد بين الشركات", status, createdBy: ownerId, ...(status === "POSTED" ? { postedBy: ownerId, postedAt: new Date() } : {}),
    } });
    const entry = await prisma!.journalEntry.create({ data: { companyId: company.id, accountingDocumentId: document.id, entryNumber: 1, entryDate: document.documentDate, description: document.description } });
    await prisma!.journalLine.createMany({ data: lines.map((line, lineIndex) => ({
      companyId: company.id, journalEntryId: entry.id, lineNumber: lineIndex + 1, accountId: line.accountId,
      customerId: line.customerId ?? null, supplierId: line.supplierId ?? null,
      currencyId: companyRow.baseCurrencyId, exchangeRate: "1.00000000",
      debitAmount: line.debit ?? "0.0000", creditAmount: line.credit ?? "0.0000",
      baseDebitAmount: line.debit ?? "0.0000", baseCreditAmount: line.credit ?? "0.0000",
    })) });
  }

  beforeAll(async () => {
    const [sar, usd] = await Promise.all(["SAR", "USD"].map((code) => prisma!.currency.upsert({
      where: { scopeKey_code: { scopeKey: "GLOBAL", code } },
      update: {},
      create: { code, nameAr: code, decimals: 2, scope: "GLOBAL", scopeKey: "GLOBAL" },
    })));
    const organization = await prisma!.organization.create({ data: { code: `IC-ORG-${suffix}`, name: "مجموعة الاختبار" } });
    organizationId = organization.id;
    const [owner, viewer] = await Promise.all(["owner", "viewer"].map((name) => prisma!.user.create({
      data: { emailNormalized: `ic-${name}-${suffix}@example.test`, passwordHash: "not-used", displayName: `IC ${name}` },
    })));
    ownerId = owner!.id;
    viewerId = viewer!.id;
    const [assetType, liabilityType, equityType] = await Promise.all(["ASSET", "LIABILITY", "EQUITY"].map((code) =>
      prisma!.accountType.findUniqueOrThrow({ where: { code } })));
    for (const [index, currency] of [sar!, sar!, usd!].entries()) {
      const company = await prisma!.company.create({ data: {
        organizationId, baseCurrencyId: currency.id, code: `IC${index}-${suffix}`, name: `شركة ${index + 1}`, timezone: "Asia/Riyadh",
      } });
      const [receivable, payable, offset] = await Promise.all([
        prisma!.account.create({ data: { companyId: company.id, accountTypeId: assetType!.id, code: "1200", nameAr: "ذمم مدينة", level: 1, allowsPosting: true } }),
        prisma!.account.create({ data: { companyId: company.id, accountTypeId: liabilityType!.id, code: "2100", nameAr: "ذمم دائنة", level: 1, allowsPosting: true } }),
        prisma!.account.create({ data: { companyId: company.id, accountTypeId: equityType!.id, code: "3100", nameAr: "حساب مقابل", level: 1, allowsPosting: true } }),
      ]);
      const [customer, supplier] = await Promise.all([
        prisma!.customer.create({ data: { companyId: company.id, receivableAccountId: receivable.id, code: "C-1", nameAr: "عميل من المجموعة" } }),
        prisma!.supplier.create({ data: { companyId: company.id, payableAccountId: payable.id, code: "S-1", nameAr: "مورد من المجموعة" } }),
      ]);
      const year = await prisma!.fiscalYear.create({ data: { companyId: company.id, name: "سنة الاختبار",
        startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z"),
        periods: { create: { periodNumber: 1, name: "الفترة", startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z") } } },
      include: { periods: true } });
      companies.push({ id: company.id, customerId: customer.id, supplierId: supplier.id, receivableId: receivable.id, payableId: payable.id, offsetId: offset.id, periodId: year.periods[0]!.id });
    }
    await prisma!.userCompany.createMany({ data: [
      ...companies.map(({ id }) => ({ userId: ownerId, companyId: id, isActive: true })),
      { userId: viewerId, companyId: companies[0]!.id, isActive: true },
    ] });
    await prisma!.organizationMembership.createMany({ data: [
      { organizationId, userId: ownerId, role: "OWNER" },
      { organizationId, userId: viewerId, role: "VIEWER" },
    ] });
    const all = new Set(companies.map(({ id }) => id.toString()));
    grants.set("reports.ledger.view", new Set(all));
    grants.set("customers.manage", new Set(all));
    grants.set("suppliers.manage", new Set(all));
    service = new IntercompanyService(prisma!, {
      tenant: new OrganizationOwnerTenantAdapter(prisma!),
      permissions: { permittedCompanies: async (_userId, ids, permission) => ids.filter((id) => grants.get(permission)?.has(id.toString())) },
      balances: new OrganizationIntercompanyBalanceAdapter(prisma!),
      audit: new PrismaAuditAppendAdapter(),
    });

    const [a, b] = companies;
    // A sold 1,000 to B on credit; B booked the same purchase as 900 (a mismatch of 100).
    await post(0, "2058-02-01", [{ accountId: a!.receivableId, debit: "1000.0000", customerId: a!.customerId }, { accountId: a!.offsetId, credit: "1000.0000" }]);
    await post(1, "2058-02-02", [{ accountId: b!.offsetId, debit: "900.0000" }, { accountId: b!.payableId, credit: "900.0000", supplierId: b!.supplierId }]);
    // A bought 250 from B; B billed A 250.
    await post(0, "2058-02-03", [{ accountId: a!.offsetId, debit: "250.0000" }, { accountId: a!.payableId, credit: "250.0000", supplierId: a!.supplierId }]);
    await post(1, "2058-02-03", [{ accountId: b!.receivableId, debit: "250.0000", customerId: b!.customerId }, { accountId: b!.offsetId, credit: "250.0000" }]);
    // Drafts and later dates stay out.
    await post(0, "2058-02-04", [{ accountId: a!.receivableId, debit: "5000.0000", customerId: a!.customerId }, { accountId: a!.offsetId, credit: "5000.0000" }], "DRAFT");
    await post(1, "2058-03-10", [{ accountId: b!.offsetId, debit: "100.0000" }, { accountId: b!.payableId, credit: "100.0000", supplierId: b!.supplierId }]);
  });

  afterAll(async () => {
    if (!prisma) return;
    const ids = companies.map(({ id }) => id);
    await prisma.intercompanyCounterparty.deleteMany({ where: { organizationId } });
    await prisma.organizationAuditLog.deleteMany({ where: { organizationId } });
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
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, viewerId] } } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  it("links both sides, reads posted balances up to the date and flags the difference", async () => {
    const [a, b] = companies;
    const first = await service.setCounterparty(ownerId, organizationId, { companyId: a!.id, counterpartyCompanyId: b!.id, customerId: a!.customerId, supplierId: a!.supplierId });
    await service.setCounterparty(ownerId, organizationId, { companyId: b!.id, counterpartyCompanyId: a!.id, customerId: b!.customerId, supplierId: b!.supplierId });
    expect(first.link?.version).toBe(1);

    const overview = await service.overview(ownerId, organizationId, "2058-02-28");
    expect(() => parseOpenApiResponseBody("getIntercompanyOverview", 200, overview)).not.toThrow();
    const aSide = overview.links.find((link) => link.companyId === a!.id.toString())!;
    const bSide = overview.links.find((link) => link.companyId === b!.id.toString())!;
    expect(aSide).toMatchObject({ receivable: "1000.0000", payable: "250.0000", net: "750.0000", currencyCode: "SAR" });
    expect(bSide).toMatchObject({ receivable: "250.0000", payable: "900.0000", net: "-650.0000" });
    expect(overview.pairs).toEqual([{ companyId: a!.id.toString(), counterpartyCompanyId: b!.id.toString(), companyNet: "750.0000", counterpartyNet: "-650.0000", difference: "100.0000", status: "MISMATCHED" }]);
    expect(await prisma!.organizationAuditLog.count({ where: { organizationId, action: "INTERCOMPANY_COUNTERPARTY_SET" } })).toBe(2);

    // After B's March entry of 100, B's payable is 1,000 and both books agree.
    const later = await service.overview(ownerId, organizationId, "2058-03-31");
    expect(later.pairs[0]).toMatchObject({ difference: "0.0000", status: "MATCHED" });
  });

  it("keeps different currencies apart and shows a one-sided link", async () => {
    const [a, , c] = companies;
    await service.setCounterparty(ownerId, organizationId, { companyId: c!.id, counterpartyCompanyId: a!.id, customerId: c!.customerId, supplierId: null });
    const overview = await service.overview(ownerId, organizationId, "2058-02-28");
    expect(overview.pairs.find((pair) => pair.counterpartyCompanyId === c!.id.toString())).toMatchObject({ status: "ONE_SIDED", difference: null });
    await service.setCounterparty(ownerId, organizationId, { companyId: a!.id, counterpartyCompanyId: c!.id, customerId: null, supplierId: null })
      .then((result) => expect(result.link).toBeNull());
  });

  it("refuses foreign parties, reused parties, stale versions, viewers and missing permissions", async () => {
    const [a, b, c] = companies;
    await expect(service.setCounterparty(ownerId, organizationId, { companyId: c!.id, counterpartyCompanyId: b!.id, customerId: a!.customerId, supplierId: null }))
      .rejects.toEqual(new IntercompanyError("INTERCOMPANY_PARTY_NOT_FOUND"));
    await expect(service.setCounterparty(ownerId, organizationId, { companyId: a!.id, counterpartyCompanyId: c!.id, customerId: a!.customerId, supplierId: null }))
      .rejects.toEqual(new IntercompanyError("INTERCOMPANY_PARTY_IN_USE"));
    await expect(service.setCounterparty(ownerId, organizationId, { companyId: a!.id, counterpartyCompanyId: b!.id, customerId: a!.customerId, supplierId: null, version: 9 }))
      .rejects.toEqual(new IntercompanyError("VERSION_CONFLICT"));
    await expect(service.setCounterparty(ownerId, organizationId, { companyId: a!.id, counterpartyCompanyId: a!.id, customerId: a!.customerId, supplierId: null }))
      .rejects.toEqual(new IntercompanyError("INTERCOMPANY_SAME_COMPANY"));
    await expect(service.setCounterparty(viewerId, organizationId, { companyId: a!.id, counterpartyCompanyId: b!.id, customerId: null, supplierId: null }))
      .rejects.toEqual(new IntercompanyError("ORGANIZATION_ACCESS_DENIED"));
    grants.get("suppliers.manage")!.delete(a!.id.toString());
    try {
      await expect(service.setCounterparty(ownerId, organizationId, { companyId: a!.id, counterpartyCompanyId: b!.id, customerId: a!.customerId, supplierId: null, version: 1 }))
        .rejects.toEqual(new IntercompanyError("INTERCOMPANY_PERMISSION_REQUIRED"));
      const options = await service.options(ownerId, organizationId, a!.id);
      expect(options).toMatchObject({ canLinkCustomers: true, canLinkSuppliers: false, suppliers: [] });
    } finally {
      grants.get("suppliers.manage")!.add(a!.id.toString());
    }
  });

  it("hides a company's side from a member without its ledger permission or assignment", async () => {
    const [a, b] = companies;
    const viewerOverview = await service.overview(viewerId, organizationId, "2058-02-28");
    expect(viewerOverview.companies.map(({ id }) => id)).toEqual([a!.id.toString()]);
    expect(viewerOverview.links).toEqual([]);
    expect(viewerOverview.canManage).toBe(false);

    grants.get("reports.ledger.view")!.delete(b!.id.toString());
    try {
      const overview = await service.overview(ownerId, organizationId, "2058-02-28");
      expect(overview.links.every((link) => link.companyId !== b!.id.toString())).toBe(true);
      expect(overview.pairs.find((pair) => pair.counterpartyCompanyId === b!.id.toString())).toMatchObject({ status: "HIDDEN", counterpartyNet: null, difference: null });
    } finally {
      grants.get("reports.ledger.view")!.add(b!.id.toString());
    }
  });
});
