import { createHash, randomUUID } from "node:crypto";
import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PrismaAccountingAccountQueryAdapter } from "../src/accounts/prisma-account-query-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { userBranchScope } from "../src/branches/branch-reference.js";
import { createDatabase } from "../src/database.js";
import { FixedAssetDepreciationService } from "../src/fixed-assets/fixed-asset-depreciation-service.js";
import { FixedAssetDisposalApprovalAdapter } from "../src/fixed-assets/fixed-asset-disposal-approval-adapter.js";
import { FixedAssetDisposalService } from "../src/fixed-assets/fixed-asset-disposal-service.js";
import { FixedAssetRegisterReportService } from "../src/fixed-assets/fixed-asset-register-report-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

// ADR-049: the register as of a date, in a fiscal year of the test's own
// (IT-FAR-2069). Asset A costs 12,000 with 3,000 opening depreciation and a
// 12-month life from 2069-01, so each month charges (12,000-3,000)/12 = 750.
// January and February post, March posts and is reversed, and A is sold on
// 2069-04-15. Asset B costs 2,400 with no opening figure, 200 a month, and
// stays. A third card is voided and never appears. The category filter keeps
// the assertions to this test's assets, since depreciation runs are
// company-wide.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-FAR-2069";
const DECIDER_EMAIL = "it-far.decider@mcap.local";
const ROLE = "IT_FAR_DECIDER";

describe.runIf(enabled)("Fixed-asset register report (IT-FAR-2069)", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let adminId: bigint;
  let deciderId: bigint;
  let approvals: ApprovalService;
  let categoryId = "";
  let assetA = "";
  let assetB = "";
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const keys: string[] = [];
  const key = () => {
    const value = `it-far-${randomUUID()}`;
    keys.push(value);
    return value;
  };
  const account = async (code: string) =>
    (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();

  async function removeYear() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (!year) return;
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
    const disposals = await prisma!.fixedAssetDisposal.findMany({ where: inYear, select: { id: true } });
    const requests = await prisma!.approvalRequest.findMany({
      where: { companyId, subjectType: "FIXED_ASSET_DISPOSAL", subjectId: { in: disposals.map(({ id }) => id.toString()) } },
      select: { id: true, publicId: true },
    });
    await prisma!.notification.deleteMany({ where: { companyId, approvalRequestId: { in: requests.map(({ id }) => id) } } });
    await prisma!.approvalDecision.deleteMany({ where: { companyId, approvalRequestId: { in: requests.map(({ id }) => id) } } });
    await prisma!.approvalRequest.deleteMany({ where: { companyId, id: { in: requests.map(({ id }) => id) } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "APPROVAL_REQUEST", entityId: { in: requests.map(({ publicId }) => publicId) } } });
    await prisma!.fixedAssetDepreciationLine.deleteMany({ where: { companyId, run: inYear } });
    await prisma!.fixedAssetDepreciationRun.deleteMany({ where: inYear });
    await prisma!.fixedAssetDisposal.deleteMany({ where: inYear });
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

  async function removeDecider() {
    const user = await prisma!.user.findFirst({ where: { emailNormalized: DECIDER_EMAIL } });
    if (user) {
      await prisma!.idempotencyRecord.deleteMany({ where: { userId: user.id } });
      await prisma!.notification.deleteMany({ where: { recipientUserId: user.id } });
      await prisma!.auditLog.deleteMany({ where: { actorUserId: user.id } });
      await prisma!.userCompanyRole.deleteMany({ where: { userId: user.id } });
      await prisma!.userCompany.deleteMany({ where: { userId: user.id } });
      await prisma!.user.delete({ where: { id: user.id } });
    }
    const role = await prisma!.role.findFirst({ where: { companyId, code: ROLE } });
    if (role) {
      await prisma!.rolePermission.deleteMany({ where: { roleId: role.id } });
      await prisma!.role.delete({ where: { id: role.id } });
    }
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    adminId = admin.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    await removeYear();
    await removeDecider();
    await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2069-01-01"),
        endDate: new Date("2069-12-31"),
        periods: { create: [{ periodNumber: 1, name: "2069", startDate: new Date("2069-01-01"), endDate: new Date("2069-12-31") }] },
      },
    });
    const decider = await prisma!.user.create({ data: { emailNormalized: DECIDER_EMAIL, displayName: "IT-FAR Decider", passwordHash: admin.passwordHash } });
    deciderId = decider.id;
    await prisma!.userCompany.create({ data: { userId: deciderId, companyId } });
    const role = await prisma!.role.create({ data: { companyId, code: ROLE, nameAr: "IT-FAR معتمد" } });
    const decide = await prisma!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await prisma!.rolePermission.create({ data: { roleId: role.id, permissionId: decide.id } });
    await prisma!.userCompanyRole.create({ data: { userId: deciderId, companyId, roleId: role.id } });

    const locks = new PrismaAccountReferenceLockAdapter();
    const queries = new PrismaAccountingAccountQueryAdapter();
    const disposals = new FixedAssetDisposalService(prisma!, locks, queries);
    const unused: ApprovalSubjectPort = {
      request: async () => { throw new Error("unused"); },
      approve: async () => undefined,
      reject: async () => undefined,
    };
    approvals = new ApprovalService(prisma!, {
      FINANCIAL_CLOSE_RUN: unused,
      PROFESSIONAL_TIMESHEET: unused,
      EMPLOYEE_EXPENSE_CLAIM: unused,
      FIXED_ASSET_DISPOSAL: new FixedAssetDisposalApprovalAdapter(disposals),
    }, subscribedApprovalEligibility());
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
      fixedAssetDisposals: disposals,
      fixedAssetRegisterReport: new FixedAssetRegisterReportService(prisma!, userBranchScope),
    });
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf").expect(200)).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf).send({ email: "admin@mcap.local", password }).expect(200)).body.csrfToken;
    await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", csrf).send({ companyId: companyId.toString() }).expect(204);

    const category = (await agent.post("/api/v1/fixed-asset-categories").set("X-CSRF-Token", csrf).send({
      nameAr: "معدات تقرير السجل",
      assetAccountId: await account("1210"),
      accumulatedDepreciationAccountId: await account("1291"),
      depreciationExpenseAccountId: await account("5410"),
      usefulLifeMonths: 12,
    }).expect(201)).body;
    categoryId = category.id;
    categoryIds.push(BigInt(category.id));

    const asset = async (body: Record<string, unknown>) => {
      const response = await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send(body).expect(201);
      assetIds.push(BigInt(response.body.id));
      return response.body as { id: string; version: number };
    };
    assetA = (await asset({
      categoryId,
      nameAr: "خادم التقرير",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "12000.0000",
      depreciationStartDate: "2069-01-01",
      openingAccumulatedDepreciation: "3000.0000",
    })).id;
    const createdB = await asset({
      categoryId,
      nameAr: "طابعة التقرير",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "2400.0000",
      depreciationStartDate: "2069-01-01",
    });
    assetB = createdB.id;
    await agent.patch(`/api/v1/fixed-assets/${assetB}`).set("X-CSRF-Token", csrf)
      .send({ version: createdB.version, status: "IN_STORAGE" }).expect(200);
    const voided = await asset({
      categoryId,
      nameAr: "بطاقة ملغاة",
      acquisitionDate: "2026-01-15",
      acquisitionCost: "500.0000",
      depreciationStartDate: "2069-01-01",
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
          { companyId, entityType: "FIXED_ASSET_DISPOSAL" },
        ],
      },
    });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    await removeDecider();
    await prisma.$disconnect();
  });

  const report = async (query: string) =>
    (await agent.get(`/api/v1/fixed-asset-register-report?categoryId=${categoryId}&${query}`).expect(200)).body;
  const row = (body: { data: Array<{ id: string }> }, id: string) =>
    body.data.find((value) => value.id === id) as Record<string, string> | undefined;

  async function postMonth(month: string) {
    const created = (await agent.post("/api/v1/fixed-asset-depreciation-runs")
      .set("X-CSRF-Token", csrf).send({ month }).expect(201)).body;
    await agent.post(`/api/v1/fixed-asset-depreciation-runs/${created.id}/post`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key())
      .send({ version: created.document.version }).expect(200);
    return created as { id: string; document: { version: number } };
  }

  it("reports opening plus posted months, with the reversed month at zero", async () => {
    await postMonth("2069-01");
    await postMonth("2069-02");
    const march = await postMonth("2069-03");
    const marchCard = (await agent.get(`/api/v1/fixed-asset-depreciation-runs/${march.id}`).expect(200)).body;
    await agent.post(`/api/v1/fixed-asset-depreciation-runs/${march.id}/reverse`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key())
      .send({ version: marchCard.document.version, reversalDate: "2069-03-31", reason: "تصحيح" }).expect(200);

    // Mid-January the January month has not ended, so only the opening counts.
    const midJanuary = await report("asOf=2069-01-15");
    expect(row(midJanuary, assetA)).toMatchObject({
      status: "IN_USE",
      acquisitionCost: "12000.0000",
      openingAccumulatedDepreciation: "3000.0000",
      postedDepreciation: "0.0000",
      accumulatedDepreciation: "3000.0000",
      netBookValue: "9000.0000",
    });
    const endJanuary = await report("asOf=2069-01-31");
    expect(row(endJanuary, assetA)).toMatchObject({ postedDepreciation: "750.0000", accumulatedDepreciation: "3750.0000", netBookValue: "8250.0000" });

    const endFebruary = await report("asOf=2069-02-28");
    expect(endFebruary.asOf).toBe("2069-02-28");
    expect(endFebruary.data).toHaveLength(2);
    expect(row(endFebruary, assetA)).toMatchObject({ postedDepreciation: "1500.0000", accumulatedDepreciation: "4500.0000", netBookValue: "7500.0000" });
    expect(row(endFebruary, assetB)).toMatchObject({ status: "IN_STORAGE", postedDepreciation: "400.0000", accumulatedDepreciation: "400.0000", netBookValue: "2000.0000" });
    expect(endFebruary.totals).toEqual({
      rowCount: 2,
      acquisitionCost: "14400.0000",
      accumulatedDepreciation: "4900.0000",
      netBookValue: "9500.0000",
    });
    expect(endFebruary.meta).toMatchObject({ page: 1, total: 2, totalPages: 1 });

    // March was reversed, so it adds nothing; and the report now equals the
    // asset's own depreciation summary, every posted month having ended.
    const endMarch = await report("asOf=2069-03-31");
    expect(row(endMarch, assetA)).toMatchObject({ accumulatedDepreciation: "4500.0000", netBookValue: "7500.0000" });
    const summary = (await agent.get(`/api/v1/fixed-assets/${assetA}/depreciation`).expect(200)).body;
    expect(summary.accumulatedDepreciation).toBe(row(endMarch, assetA)!.accumulatedDepreciation);
    expect(summary.netBookValue).toBe(row(endMarch, assetA)!.netBookValue);

    // Paging slices the rows; totals stay on the whole matching set.
    const secondPage = await report("asOf=2069-02-28&page=2&pageSize=1");
    expect(secondPage.data).toHaveLength(1);
    expect(secondPage.meta).toMatchObject({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
    expect(secondPage.totals).toEqual(endFebruary.totals);

    const stored = await report("asOf=2069-02-28&status=IN_STORAGE");
    expect(stored.data.map((value: { id: string }) => value.id)).toEqual([assetB]);

    await agent.get("/api/v1/fixed-asset-register-report").expect(400);
    await agent.get(`/api/v1/fixed-asset-register-report?asOf=2069-02-30&categoryId=${categoryId}`).expect(400);
    await agent.get(`/api/v1/fixed-asset-register-report?asOf=2069-02-28&status=DISPOSED&categoryId=${categoryId}`).expect(400);
  });

  it("keeps a disposed asset before its disposal date and drops it from that date", async () => {
    const created = (await agent.post("/api/v1/fixed-asset-disposals").set("X-CSRF-Token", csrf).send({
      fixedAssetId: assetA,
      disposalKind: "SALE",
      disposalDate: "2069-04-15",
      proceeds: "8000.0000",
      proceedsAccountId: await account("1120"),
      gainLossAccountId: await account("4220"),
    }).expect(201)).body;
    expect(created).toMatchObject({ cost: "12000.0000", accumulatedDepreciation: "4500.0000", netBookValue: "7500.0000", gainLoss: "500.0000" });
    const requested = await approvals.request({ companyId, userId: adminId }, {
      subjectType: "FIXED_ASSET_DISPOSAL",
      subjectId: created.id,
      subjectVersion: created.document.version,
      idempotencyKey: key(),
    });
    await approvals.approve({ companyId, userId: deciderId }, requested.approvalRequest.id, {
      version: requested.approvalRequest.version,
      idempotencyKey: key(),
    });
    const approved = (await agent.get(`/api/v1/fixed-asset-disposals/${created.id}`).expect(200)).body;
    await agent.post(`/api/v1/fixed-asset-disposals/${created.id}/post`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key())
      .send({ version: approved.document.version }).expect(200);
    expect((await agent.get(`/api/v1/fixed-assets/${assetA}`).expect(200)).body.status).toBe("DISPOSED");

    const before = await report("asOf=2069-04-14");
    expect(row(before, assetA)).toMatchObject({ status: "IN_USE", accumulatedDepreciation: "4500.0000", netBookValue: "7500.0000" });
    const onTheDay = await report("asOf=2069-04-15");
    expect(row(onTheDay, assetA)).toBeUndefined();
    expect(onTheDay.data.map((value: { id: string }) => value.id)).toEqual([assetB]);
    expect(onTheDay.totals).toEqual({
      rowCount: 1,
      acquisitionCost: "2400.0000",
      accumulatedDepreciation: "400.0000",
      netBookValue: "2000.0000",
    });

    const workbook = await agent
      .get(`/api/v1/fixed-asset-register-report.xlsx?asOf=2069-04-14&categoryId=${categoryId}`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        const stream = response as unknown as NodeJS.ReadableStream;
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(workbook.headers["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(workbook.headers["content-disposition"]).toContain("fixed-asset-register-2069-04-14.xlsx");
    expect((workbook.body as Buffer).subarray(0, 2).toString()).toBe("PK");
  });
});
