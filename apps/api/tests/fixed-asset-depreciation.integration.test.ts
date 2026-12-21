import { randomUUID } from "node:crypto";
import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PrismaAccountingAccountQueryAdapter } from "../src/accounts/prisma-account-query-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { BranchService } from "../src/branches/branch-service.js";
import { createDatabase } from "../src/database.js";
import { FixedAssetDepreciationService } from "../src/fixed-assets/fixed-asset-depreciation-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-046: monthly straight-line depreciation runs against the database. The
// runs fall in a fiscal year of the test's own (2067), so its months never meet
// real data; every asset of the company that is due in those months takes part,
// so the assertions look at this test's assets only.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-FAD-2067";

describe.runIf(enabled)("Fixed-asset depreciation runs", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const branchIds: bigint[] = [];
  let assetA: { id: string; version: number };
  let assetB: { id: string; version: number };
  let assetC: { id: string; version: number };
  let secondBranchId = "";
  const account = async (code: string) => (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();

  async function removeYear() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (!year) return;
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
    await prisma!.fixedAssetDepreciationLine.deleteMany({ where: { companyId, run: inYear } });
    await prisma!.fixedAssetDepreciationRun.deleteMany({ where: inYear });
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: inYear } });
    await prisma!.journalEntry.updateMany({ where: inYear, data: { reversalOfJournalEntryId: null } });
    await prisma!.journalEntry.deleteMany({ where: inYear });
    await prisma!.accountingDocument.updateMany({
      where: { companyId, fiscalPeriod: { fiscalYearId: year.id }, status: "REVERSED" },
      data: { status: "CANCELLED", postedBy: null, postedAt: null, reversedByDocumentId: null },
    });
    await prisma!.documentPrintArchive.deleteMany({ where: inYear });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: year.id } } });
    await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: year.id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: year.id } });
    await prisma!.fiscalYear.delete({ where: { id: year.id } });
  }

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
    await removeYear();
    await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2067-01-01"),
        endDate: new Date("2067-12-31"),
        periods: {
          create: [{ periodNumber: 1, name: "2067", startDate: new Date("2067-01-01"), endDate: new Date("2067-12-31") }],
        },
      },
    });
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
      branches: new BranchService(prisma!),
      fixedAssets: new FixedAssetService(prisma!, new PrismaAccountReferenceLockAdapter(), new PrismaAccountingAccountQueryAdapter()),
      fixedAssetDepreciation: new FixedAssetDepreciationService(prisma!),
    });
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf").expect(200)).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login")
      .set("X-CSRF-Token", csrf)
      .send({ email: "admin@mcap.local", password })
      .expect(200)).body.csrfToken;
    await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context")
      .set("X-CSRF-Token", csrf)
      .send({ companyId: companyId.toString() })
      .expect(204);

    const category = async (body: Record<string, unknown>) => {
      const response = await agent.post("/api/v1/fixed-asset-categories").set("X-CSRF-Token", csrf).send(body).expect(201);
      categoryIds.push(BigInt(response.body.id));
      return response.body.id as string;
    };
    const depreciating = await category({
      nameAr: "أجهزة للإهلاك",
      assetAccountId: await account("1210"),
      accumulatedDepreciationAccountId: await account("1291"),
      depreciationExpenseAccountId: await account("5410"),
      usefulLifeMonths: 12,
    });
    const withoutAccounts = await category({ nameAr: "فئة بلا حسابات إهلاك", assetAccountId: await account("1210"), usefulLifeMonths: 12 });
    const branch = (await agent.post("/api/v1/branches").set("X-CSRF-Token", csrf).send({ nameAr: "فرع الإهلاك" }).expect(201)).body;
    branchIds.push(BigInt(branch.id));
    secondBranchId = branch.id;
    const asset = async (body: Record<string, unknown>) => {
      const response = await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send(body).expect(201);
      assetIds.push(BigInt(response.body.id));
      return response.body as { id: string; version: number };
    };
    assetA = await asset({
      categoryId: depreciating,
      nameAr: "خادم",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "1200.0000",
      depreciationStartDate: "2067-01-01",
    });
    assetB = await asset({
      categoryId: depreciating,
      branchId: secondBranchId,
      nameAr: "سيارة",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "2600.0000",
      depreciationStartDate: "2067-01-10",
      usefulLifeMonths: 24,
      residualValue: "200.0000",
    });
    assetC = await asset({
      categoryId: withoutAccounts,
      nameAr: "أثاث",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "500.0000",
      depreciationStartDate: "2067-01-01",
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await removeYear();
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_CATEGORY", entityId: { in: categoryIds.map(String) } },
          { companyId, entityType: "BRANCH", entityId: { in: branchIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_DEPRECIATION_RUN" },
        ],
      },
    });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds }, companyId } });
    await prisma.$disconnect();
  });

  const line = (body: { lines: Array<{ fixedAsset: { id: string }; amount: string }> }, assetId: string) =>
    body.lines.find((value) => value.fixedAsset.id === assetId);

  it("keeps the depreciation figures on the card and refuses a residual above the cost", async () => {
    const card = (await agent.get(`/api/v1/fixed-assets/${assetB.id}`).expect(200)).body;
    expect(card).toMatchObject({
      depreciationStartDate: "2067-01-10",
      usefulLifeMonths: 24,
      residualValue: "200.0000",
      openingAccumulatedDepreciation: "0.0000",
    });
    const wrong = await agent.patch(`/api/v1/fixed-assets/${assetB.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: card.version, residualValue: "3000.0000" })
      .expect(422);
    expect(wrong.body.reason).toBe("INVALID_DEPRECIATION_VALUES");
  });

  it("previews a month with each asset's charge and the reason an asset is left out", async () => {
    const preview = (await agent.get("/api/v1/fixed-asset-depreciation-runs/preview?month=2067-01").expect(200)).body;
    expect(preview.documentDate).toBe("2067-01-31");
    expect(line(preview, assetA.id)?.amount).toBe("100.0000");
    expect(line(preview, assetB.id)?.amount).toBe("100.0000");
    expect(preview.skipped).toContainEqual({ fixedAsset: expect.objectContaining({ id: assetC.id }), reason: "NO_DEPRECIATION_ACCOUNTS" });
    await agent.get("/api/v1/fixed-asset-depreciation-runs/preview?month=2067-13").expect(400);
  });

  it("creates a draft, allows one live run per month and posts it as one entry by branch", async () => {
    const created = (await agent.post("/api/v1/fixed-asset-depreciation-runs")
      .set("X-CSRF-Token", csrf)
      .send({ month: "2067-01" })
      .expect(201)).body;
    expect(created).toMatchObject({ month: "2067-01", document: { documentType: "FIXED_ASSET_DEPRECIATION", status: "DRAFT", documentDate: "2067-01-31" } });
    expect(line(created, assetA.id)?.amount).toBe("100.0000");

    const twice = await agent.post("/api/v1/fixed-asset-depreciation-runs").set("X-CSRF-Token", csrf).send({ month: "2067-01" }).expect(409);
    expect(twice.body.reason).toBe("DEPRECIATION_MONTH_ACTIVE");

    const card = (await agent.get(`/api/v1/fixed-assets/${assetA.id}`).expect(200)).body;
    const voided = await agent.post(`/api/v1/fixed-assets/${assetA.id}/void`)
      .set("X-CSRF-Token", csrf)
      .send({ version: card.version, reason: "أُدخل بالخطأ" })
      .expect(422);
    expect(voided.body.reason).toBe("DEPRECIATION_POSTED");

    const key = `it-fad-post-${randomUUID()}`;
    const posted = (await agent.post(`/api/v1/fixed-asset-depreciation-runs/${created.id}/post`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", key)
      .send({ version: created.document.version })
      .expect(200)).body;
    expect(posted.document.status).toBe("POSTED");
    expect(posted.generatedJournalEntryIds).toHaveLength(1);

    const lines = await prisma!.journalLine.findMany({
      where: { companyId, journalEntryId: BigInt(posted.generatedJournalEntryIds[0]) },
      include: { account: { select: { code: true } } },
    });
    const debit = lines.reduce((sum, value) => sum + Number(value.baseDebitAmount), 0);
    const credit = lines.reduce((sum, value) => sum + Number(value.baseCreditAmount), 0);
    expect(debit).toBeCloseTo(credit, 4);
    expect(debit).toBeCloseTo(Number(created.totalAmount), 4);
    const branchLines = lines.filter((value) => value.branchId === BigInt(secondBranchId));
    expect(branchLines.map((value) => [value.account.code, value.baseDebitAmount.toFixed(4), value.baseCreditAmount.toFixed(4)]))
      .toEqual(expect.arrayContaining([["5410", "100.0000", "0.0000"], ["1291", "0.0000", "100.0000"]]));

    // The same key replays the result instead of posting again.
    const replay = (await agent.post(`/api/v1/fixed-asset-depreciation-runs/${created.id}/post`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", key)
      .send({ version: created.document.version })
      .expect(200)).body;
    expect(replay.generatedJournalEntryIds).toEqual(posted.generatedJournalEntryIds);
  });

  it("runs months in order and frees a cancelled month", async () => {
    const earlier = await agent.post("/api/v1/fixed-asset-depreciation-runs").set("X-CSRF-Token", csrf).send({ month: "2066-12" }).expect(422);
    expect(earlier.body.reason).toBe("DEPRECIATION_MONTH_ORDER");

    const draft = (await agent.post("/api/v1/fixed-asset-depreciation-runs").set("X-CSRF-Token", csrf).send({ month: "2067-02" }).expect(201)).body;
    // February builds on January's posted 100: the server has 1,100 left over 11 months.
    expect(line(draft, assetA.id)).toMatchObject({ amount: "100.0000", accumulatedBefore: "100.0000", remainingMonthsBefore: 11 });
    const cancelled = (await agent.post(`/api/v1/fixed-asset-depreciation-runs/${draft.id}/cancel`)
      .set("X-CSRF-Token", csrf)
      .send({ version: draft.document.version, reason: "إعادة الحساب" })
      .expect(200)).body;
    expect(cancelled.document.status).toBe("CANCELLED");

    const again = (await agent.post("/api/v1/fixed-asset-depreciation-runs").set("X-CSRF-Token", csrf).send({ month: "2067-02" }).expect(201)).body;
    await agent.post(`/api/v1/fixed-asset-depreciation-runs/${again.id}/post`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-fad-post-${randomUUID()}`)
      .send({ version: again.document.version })
      .expect(200);

    const summary = (await agent.get(`/api/v1/fixed-assets/${assetA.id}/depreciation`).expect(200)).body;
    expect(summary).toMatchObject({ postedDepreciation: "200.0000", accumulatedDepreciation: "200.0000", netBookValue: "1000.0000", usefulLifeMonths: 12 });
    expect(summary.lines.map((value: { month: string; status: string }) => [value.month, value.status]))
      .toEqual([["2067-02", "POSTED"], ["2067-02", "CANCELLED"], ["2067-01", "POSTED"]]);
  });

  it("reverses only the latest posted month and lets it run again", async () => {
    const runs = (await agent.get("/api/v1/fixed-asset-depreciation-runs?status=POSTED").expect(200)).body.data as Array<{ id: string; month: string; document: { version: number } }>;
    const january = runs.find((run) => run.month === "2067-01")!;
    const february = runs.find((run) => run.month === "2067-02")!;
    const notLatest = await agent.post(`/api/v1/fixed-asset-depreciation-runs/${january.id}/reverse`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-fad-rev-${randomUUID()}`)
      .send({ version: january.document.version, reversalDate: "2067-02-28", reason: "تصحيح" })
      .expect(422);
    expect(notLatest.body.reason).toBe("DEPRECIATION_NOT_LATEST");

    const reversed = (await agent.post(`/api/v1/fixed-asset-depreciation-runs/${february.id}/reverse`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-fad-rev-${randomUUID()}`)
      .send({ version: february.document.version, reversalDate: "2067-02-28", reason: "تصحيح" })
      .expect(200)).body;
    expect(reversed.generatedJournalEntryIds).toHaveLength(1);
    expect((await agent.get(`/api/v1/fixed-asset-depreciation-runs/${february.id}`).expect(200)).body.document.status).toBe("REVERSED");

    const summary = (await agent.get(`/api/v1/fixed-assets/${assetA.id}/depreciation`).expect(200)).body;
    expect(summary.netBookValue).toBe("1100.0000");
    await agent.post("/api/v1/fixed-asset-depreciation-runs").set("X-CSRF-Token", csrf).send({ month: "2067-02" }).expect(201);
  });

  it("keeps another company's runs out of reach", async () => {
    const other = await prisma!.fixedAssetDepreciationRun.findFirst({ where: { companyId: { not: companyId } } });
    const missing = other ? other.id.toString() : "999999999";
    await agent.get(`/api/v1/fixed-asset-depreciation-runs/${missing}`).expect(404);
  });
});
