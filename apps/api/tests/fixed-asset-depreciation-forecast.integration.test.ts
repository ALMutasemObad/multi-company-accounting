import { createHash, randomUUID } from "node:crypto";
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
import { FixedAssetDepreciationForecastService } from "../src/fixed-assets/fixed-asset-depreciation-forecast-service.js";
import { FixedAssetDepreciationService } from "../src/fixed-assets/fixed-asset-depreciation-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-102: the depreciation forecast, in a fiscal year of the test's own
// (IT-FDF-2070). Asset A costs 12,000 with 3,000 opening depreciation and a
// 12-month life from 2070-01, so 750 a month. Asset B costs 2,400 with a 400
// salvage value and a 10-month life, so 200 a month until October. January
// and February post, so the default forecast starts 2070-03. A voided card
// and a card whose category has no depreciation accounts never appear. The
// category filter keeps the assertions to this test's assets, since
// depreciation runs are company-wide.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-FDF-2070";

describe.runIf(enabled)("Fixed-asset depreciation forecast (IT-FDF-2070)", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let categoryId = "";
  let noAccountsCategoryId = "";
  let assetA = "";
  let assetB = "";
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const keys: string[] = [];
  const key = () => {
    const value = `it-fdf-${randomUUID()}`;
    keys.push(value);
    return value;
  };
  const account = async (code: string) =>
    (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();

  async function removeYear() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (!year) return;
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
    await prisma!.fixedAssetDepreciationLine.deleteMany({ where: { companyId, run: inYear } });
    await prisma!.fixedAssetDepreciationRun.deleteMany({ where: inYear });
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: inYear } });
    await prisma!.journalEntry.deleteMany({ where: inYear });
    await prisma!.documentPrintArchive.deleteMany({ where: inYear });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: year.id } } });
    await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: year.id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: year.id } });
    await prisma!.fiscalYear.delete({ where: { id: year.id } });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    await removeYear();
    await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2070-01-01"),
        endDate: new Date("2070-12-31"),
        periods: { create: [{ periodNumber: 1, name: "2070", startDate: new Date("2070-01-01"), endDate: new Date("2070-12-31") }] },
      },
    });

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
      fixedAssetDepreciation: new FixedAssetDepreciationService(prisma!),
      fixedAssetDepreciationForecast: new FixedAssetDepreciationForecastService(prisma!, userBranchScope),
    });
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf").expect(200)).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf).send({ email: "admin@mcap.local", password }).expect(200)).body.csrfToken;
    await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", csrf).send({ companyId: companyId.toString() }).expect(204);

    const category = async (body: Record<string, unknown>) => {
      const created = (await agent.post("/api/v1/fixed-asset-categories").set("X-CSRF-Token", csrf).send(body).expect(201)).body;
      categoryIds.push(BigInt(created.id));
      return created.id as string;
    };
    categoryId = await category({
      nameAr: "معدات توقع الإهلاك",
      assetAccountId: await account("1210"),
      accumulatedDepreciationAccountId: await account("1291"),
      depreciationExpenseAccountId: await account("5410"),
      usefulLifeMonths: 12,
    });
    noAccountsCategoryId = await category({
      nameAr: "أثاث بلا حسابات إهلاك",
      assetAccountId: await account("1210"),
      usefulLifeMonths: 12,
    });

    const asset = async (body: Record<string, unknown>) => {
      const response = await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send(body).expect(201);
      assetIds.push(BigInt(response.body.id));
      return response.body as { id: string; version: number };
    };
    assetA = (await asset({
      categoryId,
      nameAr: "خادم التوقع",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "12000.0000",
      depreciationStartDate: "2070-01-01",
      openingAccumulatedDepreciation: "3000.0000",
    })).id;
    assetB = (await asset({
      categoryId,
      nameAr: "طابعة التوقع",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "2400.0000",
      depreciationStartDate: "2070-01-01",
      usefulLifeMonths: 10,
      residualValue: "400.0000",
    })).id;
    await asset({
      categoryId: noAccountsCategoryId,
      nameAr: "مكتب التوقع",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "500.0000",
      depreciationStartDate: "2070-01-01",
    });
    const voided = await asset({
      categoryId,
      nameAr: "بطاقة توقع ملغاة",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "500.0000",
      depreciationStartDate: "2070-01-01",
    });
    await agent.post(`/api/v1/fixed-assets/${voided.id}/void`).set("X-CSRF-Token", csrf)
      .send({ version: voided.version, reason: "أُدخلت بالخطأ" }).expect(200);
  });

  afterAll(async () => {
    if (!prisma) return;
    await removeYear();
    const hashes = keys.map((value) => createHash("sha256").update(value).digest());
    if (hashes.length) await prisma.idempotencyRecord.deleteMany({ where: { companyId, keyHash: { in: hashes } } });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_CATEGORY", entityId: { in: categoryIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_DEPRECIATION_RUN" },
        ],
      },
    });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    await prisma.$disconnect();
  });

  const forecast = async (query: string) =>
    (await agent.get(`/api/v1/reports/fixed-asset-depreciation-forecast?categoryId=${categoryId}&${query}`).expect(200)).body;
  const row = (body: { data: Array<{ id: string }> }, id: string) =>
    body.data.find((value) => value.id === id) as Record<string, unknown> | undefined;

  async function postMonth(month: string) {
    const created = (await agent.post("/api/v1/fixed-asset-depreciation-runs")
      .set("X-CSRF-Token", csrf).send({ month }).expect(201)).body;
    await agent.post(`/api/v1/fixed-asset-depreciation-runs/${created.id}/post`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key())
      .send({ version: created.document.version }).expect(200);
  }

  it("projects from the month after the last posted run until salvage value", async () => {
    await postMonth("2070-01");
    await postMonth("2070-02");
    const runsBefore = await prisma!.fixedAssetDepreciationRun.count({ where: { companyId } });

    const report = await forecast("fromMonth=2070-03&months=9");
    expect(report.fromMonth).toBe("2070-03");
    expect(report.monthList).toEqual([
      "2070-03", "2070-04", "2070-05", "2070-06", "2070-07",
      "2070-08", "2070-09", "2070-10", "2070-11",
    ]);
    expect(report.data).toHaveLength(2);
    expect(row(report, assetA)).toMatchObject({
      netBookValueAtStart: "7500.0000",
      monthlyAmounts: Array(9).fill("750.0000"),
      totalForecast: "6750.0000",
      netBookValueAtEnd: "750.0000",
      residualValue: "0.0000",
    });
    // B reaches its 400 salvage value in October and charges zero after it.
    expect(row(report, assetB)).toMatchObject({
      netBookValueAtStart: "2000.0000",
      monthlyAmounts: [...Array(8).fill("200.0000"), "0.0000"],
      totalForecast: "1600.0000",
      netBookValueAtEnd: "400.0000",
      residualValue: "400.0000",
    });
    expect(report.totals.rowCount).toBe(2);
    expect(report.totals.totalForecast).toBe("8350.0000");
    expect(report.totals.byMonth).toEqual([
      ...["2070-03", "2070-04", "2070-05", "2070-06", "2070-07", "2070-08", "2070-09", "2070-10"]
        .map((month) => ({ month, amount: "950.0000" })),
      { month: "2070-11", amount: "750.0000" },
    ]);
    expect(report.totals.byCategory).toEqual([
      { category: expect.objectContaining({ id: categoryId }), amount: "8350.0000" },
    ]);
    expect(report.totals.byBranch).toEqual([
      { branch: expect.objectContaining({ id: (row(report, assetA)!.branch as { id: string }).id }), amount: "8350.0000" },
    ]);

    // No fromMonth: the month after the last posted run (2070-02).
    const byDefault = await forecast("months=2");
    expect(byDefault.fromMonth).toBe("2070-03");
    expect(row(byDefault, assetA)).toMatchObject({ monthlyAmounts: ["750.0000", "750.0000"] });
    expect(row(byDefault, assetB)).toMatchObject({ monthlyAmounts: ["200.0000", "200.0000"] });

    // The card whose category has no depreciation accounts is left out.
    const noAccounts = (await agent
      .get(`/api/v1/reports/fixed-asset-depreciation-forecast?categoryId=${noAccountsCategoryId}&fromMonth=2070-03&months=3`)
      .expect(200)).body;
    expect(noAccounts.data).toEqual([]);
    expect(noAccounts.totals.totalForecast).toBe("0.0000");

    await agent.get(`/api/v1/reports/fixed-asset-depreciation-forecast?fromMonth=2070-13&categoryId=${categoryId}`).expect(400);
    await agent.get(`/api/v1/reports/fixed-asset-depreciation-forecast?months=0&categoryId=${categoryId}`).expect(400);
    await agent.get(`/api/v1/reports/fixed-asset-depreciation-forecast?months=61&categoryId=${categoryId}`).expect(400);

    const workbook = await agent
      .get(`/api/v1/reports/fixed-asset-depreciation-forecast.xlsx?fromMonth=2070-03&months=9&categoryId=${categoryId}`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        const stream = response as unknown as NodeJS.ReadableStream;
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(workbook.headers["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(workbook.headers["content-disposition"]).toContain("fixed-asset-depreciation-forecast-2070-03.xlsx");
    expect((workbook.body as Buffer).subarray(0, 2).toString()).toBe("PK");

    // Read-only: the forecast created no run.
    expect(await prisma!.fixedAssetDepreciationRun.count({ where: { companyId } })).toBe(runsBefore);
  });
});
