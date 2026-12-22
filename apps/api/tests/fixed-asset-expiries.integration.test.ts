import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PrismaAccountingAccountQueryAdapter } from "../src/accounts/prisma-account-query-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { userBranchScope } from "../src/branches/branch-reference.js";
import { createDatabase } from "../src/database.js";
import { FixedAssetExpiriesService } from "../src/fixed-assets/fixed-asset-expiries-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-103: warranty and insurance on the card, in a fiscal year of the
// test's own (IT-FWI-2070). Cover dates are relative to today (UTC): asset A
// has a warranty ending in 10 days and a policy in 20, B's warranty ended
// 5 days ago with a policy 400 days out, C's warranty ends in 90 days, and
// a voided card, a disposed card and a card in another branch all carry
// cover ending inside the window that must stay out of the rows they do
// not belong in. The category filter keeps the assertions to this test's
// assets.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-FWI-2070";
const SCOPED_EMAIL = "it-fwi.scoped@mcap.local";
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

describe.runIf(enabled)("Fixed-asset warranty and insurance expiries (IT-FWI-2070)", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let adminId: bigint;
  let categoryId = "";
  let assetA = "";
  let assetB = "";
  let assetC = "";
  let otherBranchId: bigint;
  let mainBranchId = "";
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const foreignIds: { companyId?: bigint; branchId?: bigint; categoryId?: bigint; assetId?: bigint; accountId?: bigint } = {};

  async function removeYear() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (!year) return;
    await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: year.id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: year.id } });
    await prisma!.fiscalYear.delete({ where: { id: year.id } });
  }

  async function removeScoped() {
    const user = await prisma!.user.findFirst({ where: { emailNormalized: SCOPED_EMAIL } });
    if (!user) return;
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId: user.id } });
    await prisma!.userCompany.deleteMany({ where: { userId: user.id } });
    await prisma!.user.delete({ where: { id: user.id } });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    adminId = admin.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    await removeYear();
    await removeScoped();
    await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2070-01-01"),
        endDate: new Date("2070-12-31"),
        periods: { create: [{ periodNumber: 1, name: "2070", startDate: new Date("2070-01-01"), endDate: new Date("2070-12-31") }] },
      },
    });
    otherBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FWI-B2", nameAr: "فرع انتهاءات الضمان" },
    })).id;

    const locks = new PrismaAccountReferenceLockAdapter();
    const queries = new PrismaAccountingAccountQueryAdapter();
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp({
      NODE_ENV: "test",
      PORT: 3000,
      WEB_ORIGIN: "http://localhost:5173",
      SESSION_COOKIE_SECURE: false,
      PRE_AUTH_TTL_MINUTES: 10,
      SESSION_TTL_HOURS: 12,
      DATABASE_URL: databaseUrl,
    }, {
      auth,
      fixedAssets: new FixedAssetService(prisma!, locks, queries),
      fixedAssetExpiries: new FixedAssetExpiriesService(prisma!, userBranchScope),
    });
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf").expect(200)).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf).send({ email: "admin@mcap.local", password }).expect(200)).body.csrfToken;
    await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", csrf).send({ companyId: companyId.toString() }).expect(204);

    const account = async (code: string) =>
      (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();
    const category = (await agent.post("/api/v1/fixed-asset-categories").set("X-CSRF-Token", csrf).send({
      nameAr: "معدات الضمان والتأمين",
      assetAccountId: await account("1210"),
    }).expect(201)).body;
    categoryId = category.id;
    categoryIds.push(BigInt(category.id));

    const asset = async (body: Record<string, unknown>) => {
      const response = await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send(body).expect(201);
      assetIds.push(BigInt(response.body.id));
      return response.body as { id: string; version: number; branch: { id: string } };
    };
    const base = { categoryId, acquisitionDate: "2026-01-15", acquisitionCost: "1000.0000" };
    const createdA = await asset({
      ...base,
      nameAr: "خادم مضمون ومؤمّن",
      warrantyEndDate: day(10),
      insurerName: "  شركة التأمين  ",
      insurancePolicyNumber: " POL-103 ",
      insuranceEndDate: day(20),
    });
    assetA = createdA.id;
    mainBranchId = createdA.branch.id;
    assetB = (await asset({
      ...base,
      nameAr: "طابعة انتهى ضمانها",
      warrantyEndDate: day(-5),
      insurerName: "شركة التأمين",
      insurancePolicyNumber: "POL-104",
      insuranceEndDate: day(400),
    })).id;
    assetC = (await asset({ ...base, nameAr: "سيارة ضمانها بعيد", warrantyEndDate: day(90) })).id;
    const voided = await asset({ ...base, nameAr: "بطاقة ملغاة مغطاة", warrantyEndDate: day(5) });
    await agent.post(`/api/v1/fixed-assets/${voided.id}/void`).set("X-CSRF-Token", csrf)
      .send({ version: voided.version, reason: "أُدخلت بالخطأ" }).expect(200);
    const disposed = await asset({ ...base, nameAr: "أصل مستبعد مغطى", insuranceEndDate: day(5) });
    await prisma!.fixedAsset.update({ where: { id: BigInt(disposed.id) }, data: { status: "DISPOSED" } });
    await asset({
      ...base,
      nameAr: "أصل فرع آخر",
      branchId: otherBranchId.toString(),
      warrantyEndDate: day(7),
    });
    await asset({ ...base, nameAr: "أصل بلا غطاء" });
  });

  afterAll(async () => {
    if (!prisma) return;
    await removeYear();
    await removeScoped();
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_CATEGORY", entityId: { in: categoryIds.map(String) } },
        ],
      },
    });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    await prisma.branch.deleteMany({ where: { companyId, code: "IT-FWI-B2" } });
    if (foreignIds.assetId) await prisma.fixedAsset.deleteMany({ where: { id: foreignIds.assetId } });
    if (foreignIds.categoryId) await prisma.fixedAssetCategory.deleteMany({ where: { id: foreignIds.categoryId } });
    if (foreignIds.branchId) await prisma.branch.deleteMany({ where: { id: foreignIds.branchId } });
    if (foreignIds.accountId) await prisma.account.deleteMany({ where: { id: foreignIds.accountId } });
    if (foreignIds.companyId) await prisma.company.deleteMany({ where: { id: foreignIds.companyId } });
    await prisma.$disconnect();
  });

  const report = async (query: string) =>
    (await agent.get(`/api/v1/reports/fixed-asset-expiries?categoryId=${categoryId}&${query}`).expect(200)).body;

  it("shows the cover on the card, trimmed, and clears it on edit", async () => {
    const card = (await agent.get(`/api/v1/fixed-assets/${assetA}`).expect(200)).body;
    expect(card).toMatchObject({
      warrantyEndDate: day(10),
      insurerName: "شركة التأمين",
      insurancePolicyNumber: "POL-103",
      insuranceEndDate: day(20),
    });
    const bare = (await agent.get(`/api/v1/fixed-assets/${assetC}`).expect(200)).body;
    expect(bare).toMatchObject({
      warrantyEndDate: day(90),
      insurerName: null,
      insurancePolicyNumber: null,
      insuranceEndDate: null,
    });

    const edited = (await agent.patch(`/api/v1/fixed-assets/${assetC}`).set("X-CSRF-Token", csrf)
      .send({ version: bare.version, insurerName: "شركة أخرى", insuranceEndDate: day(30) }).expect(200)).body;
    expect(edited).toMatchObject({ warrantyEndDate: day(90), insurerName: "شركة أخرى", insuranceEndDate: day(30) });
    const cleared = (await agent.patch(`/api/v1/fixed-assets/${assetC}`).set("X-CSRF-Token", csrf)
      .send({ version: edited.version, insurerName: null, insurancePolicyNumber: " ", insuranceEndDate: null }).expect(200)).body;
    expect(cleared).toMatchObject({ insurerName: null, insurancePolicyNumber: null, insuranceEndDate: null });

    await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send({
      categoryId, nameAr: "تاريخ فاسد", acquisitionDate: "2026-01-15", acquisitionCost: "1.0000",
      warrantyEndDate: "2027-02-30",
    }).expect(400);
    await agent.patch(`/api/v1/fixed-assets/${assetA}`).set("X-CSRF-Token", csrf)
      .send({ version: card.version, insurerName: "x".repeat(161) }).expect(400);
  });

  it("lists cover ending in the window soonest first, with totals on the whole set", async () => {
    const body = await report("");
    expect(body.withinDays).toBe(60);
    expect(body.includeExpired).toBe(false);
    expect(body.asOf).toBe(day(0));
    expect(body.data.map((row: { id: string; kind: string }) => `${row.id}:${row.kind}`)).toEqual([
      `${assetIds[5]}:WARRANTY`,
      `${assetA}:WARRANTY`,
      `${assetA}:INSURANCE`,
    ]);
    expect(body.data[1]).toMatchObject({
      endDate: day(10), daysRemaining: 10, insurerName: null, insurancePolicyNumber: null, status: "IN_USE",
    });
    expect(body.data[2]).toMatchObject({
      endDate: day(20), daysRemaining: 20, insurerName: "شركة التأمين", insurancePolicyNumber: "POL-103",
    });
    expect(body.totals).toEqual({ rowCount: 3, warrantyCount: 2, insuranceCount: 1, expiredCount: 0 });
    expect(body.meta).toMatchObject({ page: 1, total: 3, totalPages: 1 });

    const secondPage = await report("page=2&pageSize=2");
    expect(secondPage.data).toHaveLength(1);
    expect(secondPage.totals).toEqual(body.totals);

    const branchOnly = await report(`branchId=${otherBranchId}`);
    expect(branchOnly.data.map((row: { id: string }) => row.id)).toEqual([assetIds[5]!.toString()]);
  });

  it("includes already-ended cover only with includeExpired, and honours the window bounds", async () => {
    const withExpired = await report("includeExpired=true");
    expect(withExpired.data[0]).toMatchObject({ id: assetB, kind: "WARRANTY", endDate: day(-5), daysRemaining: -5 });
    expect(withExpired.totals).toEqual({ rowCount: 4, warrantyCount: 3, insuranceCount: 1, expiredCount: 1 });

    const todayOnly = await report("withinDays=0");
    expect(todayOnly.data).toEqual([]);
    const week = await report("withinDays=7");
    expect(week.data.map((row: { id: string }) => row.id)).toEqual([assetIds[5]!.toString()]);
    const year = await report("withinDays=365");
    expect(year.data.map((row: { id: string; kind: string }) => `${row.id}:${row.kind}`)).toEqual([
      `${assetIds[5]}:WARRANTY`,
      `${assetA}:WARRANTY`,
      `${assetA}:INSURANCE`,
      `${assetC}:WARRANTY`,
    ]);

    await agent.get(`/api/v1/reports/fixed-asset-expiries?categoryId=${categoryId}&withinDays=366`).expect(400);
    await agent.get(`/api/v1/reports/fixed-asset-expiries?categoryId=${categoryId}&withinDays=-1`).expect(400);
    await agent.get(`/api/v1/reports/fixed-asset-expiries?categoryId=${categoryId}&includeExpired=yes`).expect(400);
  });

  it("keeps branch scope and company isolation, and exports Excel", async () => {
    const service = new FixedAssetExpiriesService(prisma!, userBranchScope);
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    const scoped = await prisma!.user.create({
      data: { emailNormalized: SCOPED_EMAIL, displayName: "IT-FWI Scoped", passwordHash: admin.passwordHash },
    });
    await prisma!.userCompany.create({ data: { userId: scoped.id, companyId } });
    await prisma!.userBranchAccess.create({
      data: { companyId, userId: scoped.id, branchId: BigInt(mainBranchId) },
    });
    const scopedReport = await service.report(
      { companyId, userId: scoped.id },
      { withinDays: 60, includeExpired: false, categoryId: BigInt(categoryId) },
    );
    expect(scopedReport.rows.map((row) => row.id)).toEqual([assetA, assetA]);

    const base = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    const foreign = await prisma!.company.create({
      data: { organizationId: base.organizationId, baseCurrencyId: base.baseCurrencyId, name: "IT-FWI Foreign", timezone: "Asia/Riyadh" },
    });
    foreignIds.companyId = foreign.id;
    const foreignBranch = await prisma!.branch.create({
      data: { companyId: foreign.id, code: "IT-FWI-FB", nameAr: "فرع أجنبي" },
    });
    foreignIds.branchId = foreignBranch.id;
    const accountType = await prisma!.accountType.findFirstOrThrow();
    const foreignAccount = await prisma!.account.create({
      data: { companyId: foreign.id, accountTypeId: accountType.id, code: "IT-FWI-ACC", nameAr: "حساب أجنبي", level: 1, allowsPosting: true },
    });
    foreignIds.accountId = foreignAccount.id;
    const foreignCategory = await prisma!.fixedAssetCategory.create({
      data: { companyId: foreign.id, code: "IT-FWI-CAT", nameAr: "فئة أجنبية", assetAccountId: foreignAccount.id },
    });
    foreignIds.categoryId = foreignCategory.id;
    const foreignAsset = await prisma!.fixedAsset.create({
      data: {
        companyId: foreign.id,
        branchId: foreignBranch.id,
        categoryId: foreignCategory.id,
        code: "IT-FWI-FA",
        nameAr: "أصل شركة أخرى",
        acquisitionDate: new Date("2026-01-15"),
        acquisitionCost: "1000",
        warrantyEndDate: new Date(`${day(3)}T00:00:00.000Z`),
      },
    });
    foreignIds.assetId = foreignAsset.id;
    const isolated = await service.report(
      { companyId, userId: adminId },
      { withinDays: 60, includeExpired: false },
    );
    expect(isolated.rows.some((row) => row.id === foreignAsset.id.toString())).toBe(false);
    const foreignReport = await service.report(
      { companyId: foreign.id, userId: adminId },
      { withinDays: 60, includeExpired: false },
    );
    expect(foreignReport.rows.map((row) => row.id)).toEqual([foreignAsset.id.toString()]);

    const workbook = await agent
      .get(`/api/v1/reports/fixed-asset-expiries.xlsx?categoryId=${categoryId}&includeExpired=true`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        const stream = response as unknown as NodeJS.ReadableStream;
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(workbook.headers["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(workbook.headers["content-disposition"]).toContain(`fixed-asset-expiries-${day(0)}.xlsx`);
    expect((workbook.body as Buffer).subarray(0, 2).toString()).toBe("PK");
  });
});
