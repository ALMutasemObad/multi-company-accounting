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
import { createDatabase } from "../src/database.js";
import { FixedAssetDepreciationService } from "../src/fixed-assets/fixed-asset-depreciation-service.js";
import { FixedAssetDisposalApprovalAdapter } from "../src/fixed-assets/fixed-asset-disposal-approval-adapter.js";
import { FixedAssetDisposalService } from "../src/fixed-assets/fixed-asset-disposal-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

// ADR-047: disposal and sale of fixed assets, approved by someone other than
// its author and posted through the PostingEngine. The disposals are dated in a
// fiscal year of the test's own (2068).
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-FAX-2068";
const DECIDER_EMAIL = "it-fax.decider@mcap.local";
const ROLE = "IT_FAX_DECIDER";

describe.runIf(enabled)("Fixed-asset disposals", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let adminId: bigint;
  let deciderId: bigint;
  let approvals: ApprovalService;
  let proceedsAccountId = "";
  let gainLossAccountId = "";
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const keys: string[] = [];
  const key = () => {
    const value = `it-fax-${randomUUID()}`;
    keys.push(value);
    return value;
  };
  const account = async (code: string) => (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();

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
        startDate: new Date("2068-01-01"),
        endDate: new Date("2068-12-31"),
        periods: { create: [{ periodNumber: 1, name: "2068", startDate: new Date("2068-01-01"), endDate: new Date("2068-12-31") }] },
      },
    });
    const decider = await prisma!.user.create({ data: { emailNormalized: DECIDER_EMAIL, displayName: "IT-FAX Decider", passwordHash: admin.passwordHash } });
    deciderId = decider.id;
    await prisma!.userCompany.create({ data: { userId: deciderId, companyId } });
    const role = await prisma!.role.create({ data: { companyId, code: ROLE, nameAr: "IT-FAX معتمد" } });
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
    });
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf").expect(200)).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf).send({ email: "admin@mcap.local", password }).expect(200)).body.csrfToken;
    await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", csrf).send({ companyId: companyId.toString() }).expect(204);

    const category = (await agent.post("/api/v1/fixed-asset-categories").set("X-CSRF-Token", csrf).send({
      nameAr: "معدات للاستبعاد",
      assetAccountId: await account("1210"),
      accumulatedDepreciationAccountId: await account("1291"),
      depreciationExpenseAccountId: await account("5410"),
      usefulLifeMonths: 12,
    }).expect(201)).body;
    categoryIds.push(BigInt(category.id));
    proceedsAccountId = await account("1120");
    gainLossAccountId = await account("4220");
    for (const nameAr of ["رافعة", "مولد"]) {
      const asset = (await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send({
        categoryId: category.id,
        nameAr,
        acquisitionDate: "2026-01-15",
        acquisitionCost: "1200.0000",
        depreciationStartDate: "2069-01-01",
        openingAccumulatedDepreciation: "300.0000",
      }).expect(201)).body;
      assetIds.push(BigInt(asset.id));
    }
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
          { companyId, entityType: "FIXED_ASSET_DISPOSAL" },
        ],
      },
    });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    await removeDecider();
    await prisma.$disconnect();
  });

  const sale = (assetId: bigint, overrides: Record<string, unknown> = {}) => agent.post("/api/v1/fixed-asset-disposals")
    .set("X-CSRF-Token", csrf)
    .send({
      fixedAssetId: assetId.toString(),
      disposalKind: "SALE",
      disposalDate: "2068-03-15",
      proceeds: "1000.0000",
      proceedsAccountId,
      gainLossAccountId,
      ...overrides,
    });

  async function approve(disposal: { id: string; document: { version: number } }) {
    const requested = await approvals.request({ companyId, userId: adminId }, {
      subjectType: "FIXED_ASSET_DISPOSAL",
      subjectId: disposal.id,
      subjectVersion: disposal.document.version,
      idempotencyKey: key(),
    });
    return requested.approvalRequest;
  }

  it("pins the sale's figures, allows one live disposal per asset and waits for approval", async () => {
    const created = (await sale(assetIds[0]!).expect(201)).body;
    expect(created).toMatchObject({
      disposalKind: "SALE",
      cost: "1200.0000",
      accumulatedDepreciation: "300.0000",
      netBookValue: "900.0000",
      gainLoss: "100.0000",
      approvalStatus: "NOT_REQUESTED",
      document: { documentType: "FIXED_ASSET_DISPOSAL", status: "DRAFT", documentDate: "2068-03-15" },
    });
    expect((await sale(assetIds[0]!).expect(409)).body.reason).toBe("DISPOSAL_ACTIVE");
    const early = await agent.post(`/api/v1/fixed-asset-disposals/${created.id}/post`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key()).send({ version: created.document.version }).expect(422);
    expect(early.body.reason).toBe("DISPOSAL_NOT_APPROVED");
  });

  it("is approved by someone else and posts one balanced entry that takes the asset out", async () => {
    const [disposal] = (await agent.get(`/api/v1/fixed-asset-disposals?fixedAssetId=${assetIds[0]}`).expect(200)).body.data;
    const pending = await approve(disposal);
    await expect(approvals.approve({ companyId, userId: adminId }, pending.id, { version: pending.version, idempotencyKey: key() }))
      .rejects.toBeTruthy();
    await approvals.approve({ companyId, userId: deciderId }, pending.id, { version: pending.version, idempotencyKey: key() });
    const approved = (await agent.get(`/api/v1/fixed-asset-disposals/${disposal.id}`).expect(200)).body;
    expect(approved.approvalStatus).toBe("APPROVED");

    const posted = (await agent.post(`/api/v1/fixed-asset-disposals/${disposal.id}/post`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key()).send({ version: approved.document.version }).expect(200)).body;
    expect(posted.document.status).toBe("POSTED");
    const lines = await prisma!.journalLine.findMany({
      where: { companyId, journalEntryId: BigInt(posted.generatedJournalEntryIds[0]) },
      include: { account: { select: { code: true } } },
      orderBy: { lineNumber: "asc" },
    });
    expect(lines.map((line) => [line.account.code, line.baseDebitAmount.toFixed(4), line.baseCreditAmount.toFixed(4)])).toEqual([
      ["1291", "300.0000", "0.0000"],
      ["1120", "1000.0000", "0.0000"],
      ["1210", "0.0000", "1200.0000"],
      ["4220", "0.0000", "100.0000"],
    ]);

    const card = (await agent.get(`/api/v1/fixed-assets/${assetIds[0]}`).expect(200)).body;
    expect(card.status).toBe("DISPOSED");
    const edit = await agent.patch(`/api/v1/fixed-assets/${assetIds[0]}`).set("X-CSRF-Token", csrf).send({ version: card.version, description: "x" }).expect(422);
    expect(edit.body.reason).toBe("ASSET_DISPOSED");
  });

  it("refuses to approve a write-off whose asset changed after the request, then cancels it once rejected", async () => {
    const created = (await agent.post("/api/v1/fixed-asset-disposals").set("X-CSRF-Token", csrf).send({
      fixedAssetId: assetIds[1]!.toString(),
      disposalKind: "WRITE_OFF",
      disposalDate: "2068-04-10",
      gainLossAccountId: await account("5410"),
    }).expect(201)).body;
    expect(created).toMatchObject({ proceeds: "0.0000", proceedsAccount: null, gainLoss: "-900.0000" });
    const pending = await approve(created);

    const card = (await agent.get(`/api/v1/fixed-assets/${assetIds[1]}`).expect(200)).body;
    await agent.patch(`/api/v1/fixed-assets/${assetIds[1]}`).set("X-CSRF-Token", csrf).send({ version: card.version, description: "تغيّر بعد الطلب" }).expect(200);
    await expect(approvals.approve({ companyId, userId: deciderId }, pending.id, { version: pending.version, idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "SUBJECT_CHANGED" });

    const stillPending = (await agent.get(`/api/v1/fixed-asset-disposals/${created.id}`).expect(200)).body;
    await agent.post(`/api/v1/fixed-asset-disposals/${created.id}/cancel`).set("X-CSRF-Token", csrf)
      .send({ version: stillPending.document.version, reason: "تغيّر الأصل" }).expect(422);
    await approvals.reject({ companyId, userId: deciderId }, pending.id, {
      version: pending.version,
      reason: "تغيّرت بطاقة الأصل بعد الطلب",
      idempotencyKey: key(),
    });
    const rejected = (await agent.get(`/api/v1/fixed-asset-disposals/${created.id}`).expect(200)).body;
    expect(rejected.approvalStatus).toBe("REJECTED");
    const cancelled = (await agent.post(`/api/v1/fixed-asset-disposals/${created.id}/cancel`).set("X-CSRF-Token", csrf)
      .send({ version: rejected.document.version, reason: "تغيّر الأصل" }).expect(200)).body;
    expect(cancelled.document.status).toBe("CANCELLED");
    // The asset is free for a new disposal.
    expect((await sale(assetIds[1]!).expect(201)).body.approvalStatus).toBe("NOT_REQUESTED");
  });

  it("reverses a posted disposal and puts the asset back in use", async () => {
    const [disposal] = (await agent.get(`/api/v1/fixed-asset-disposals?fixedAssetId=${assetIds[0]}&status=POSTED`).expect(200)).body.data;
    const reversed = (await agent.post(`/api/v1/fixed-asset-disposals/${disposal.id}/reverse`)
      .set("X-CSRF-Token", csrf).set("Idempotency-Key", key())
      .send({ version: disposal.document.version, reversalDate: "2068-03-31", reason: "أُلغي البيع" })
      .expect(200)).body;
    expect(reversed.generatedJournalEntryIds).toHaveLength(1);
    expect((await agent.get(`/api/v1/fixed-assets/${assetIds[0]}`).expect(200)).body.status).toBe("IN_USE");
  });
});
