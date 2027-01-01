import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaAccountingAccountQueryAdapter } from "../src/accounts/prisma-account-query-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { createDatabase } from "../src/database.js";
import { FixedAssetCountService } from "../src/fixed-assets/fixed-asset-count-service.js";
import { FixedAssetDisposalApprovalAdapter } from "../src/fixed-assets/fixed-asset-disposal-approval-adapter.js";
import { FixedAssetDisposalService } from "../src/fixed-assets/fixed-asset-disposal-service.js";
import { FixedAssetMaintenanceService } from "../src/fixed-assets/fixed-asset-maintenance-service.js";
import { subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const YEAR = "IT-FGF-2071";
const DECIDER_EMAIL = "it-fgf.decider@mcap.local";
const ROLE = "IT_FGF_DECIDER";

// Task 30: the two gaps between counts, movements and maintenance. A count
// that applies its moves writes ADR-064 movement rows, and a card with an
// open ADR-065 maintenance record cannot be disposed of (ADR-047), neither
// at creation nor at posting. Own IT-FGF data and fiscal year.
describe.runIf(enabled)("fixed-asset gap fixes (task 30) with MariaDB", () => {
  let companyId: bigint, adminId: bigint, deciderId: bigint;
  let countedBranchId: bigint, otherBranchId: bigint, categoryId: bigint;
  let gainLossAccountId: bigint;
  let counts: FixedAssetCountService;
  let maintenance: FixedAssetMaintenanceService;
  let disposals: FixedAssetDisposalService;
  let approvals: ApprovalService;
  const keys: string[] = [];
  const key = () => {
    const value = `it-fgf-${randomUUID()}`;
    keys.push(value);
    return value;
  };
  const context = () => ({ companyId, userId: adminId });

  async function assetIds() {
    const assets = await prisma!.fixedAsset.findMany({
      where: { companyId, code: { startsWith: "IT-FGF-" } },
      select: { id: true },
    });
    return assets.map((asset) => asset.id);
  }

  async function removeYear() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (!year) return;
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
    const rows = await prisma!.fixedAssetDisposal.findMany({ where: inYear, select: { id: true } });
    const requests = await prisma!.approvalRequest.findMany({
      where: { companyId, subjectType: "FIXED_ASSET_DISPOSAL", subjectId: { in: rows.map(({ id }) => id.toString()) } },
      select: { id: true, publicId: true },
    });
    await prisma!.notification.deleteMany({ where: { companyId, approvalRequestId: { in: requests.map(({ id }) => id) } } });
    await prisma!.approvalDecision.deleteMany({ where: { companyId, approvalRequestId: { in: requests.map(({ id }) => id) } } });
    await prisma!.approvalRequest.deleteMany({ where: { companyId, id: { in: requests.map(({ id }) => id) } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "APPROVAL_REQUEST", entityId: { in: requests.map(({ publicId }) => publicId) } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "FIXED_ASSET_DISPOSAL", entityId: { in: rows.map(({ id }) => id.toString()) } } });
    await prisma!.fixedAssetDisposal.deleteMany({ where: inYear });
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: inYear } });
    await prisma!.journalEntry.deleteMany({ where: inYear });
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

  async function clean() {
    await removeYear();
    await removeDecider();
    const ids = await assetIds();
    const branches = await prisma!.branch.findMany({
      where: { companyId, code: { startsWith: "IT-FGF-" } },
      select: { id: true },
    });
    const branchIds = branches.map((branch) => branch.id);
    const countRows = await prisma!.fixedAssetCount.findMany({
      where: { companyId, branchId: { in: branchIds } },
      select: { id: true },
    });
    await prisma!.fixedAssetMaintenanceRecord.deleteMany({ where: { companyId, fixedAssetId: { in: ids } } });
    await prisma!.fixedAssetMovement.deleteMany({ where: { companyId, fixedAssetId: { in: ids } } });
    await prisma!.fixedAssetCountLine.deleteMany({ where: { companyId, countId: { in: countRows.map(({ id }) => id) } } });
    await prisma!.fixedAssetCount.deleteMany({ where: { companyId, id: { in: countRows.map(({ id }) => id) } } });
    await prisma!.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "FIXED_ASSET", entityId: { in: ids.map(String) } },
          { companyId, entityType: "FIXED_ASSET_COUNT", entityId: { in: countRows.map(({ id }) => id.toString()) } },
        ],
      },
    });
    await prisma!.fixedAsset.deleteMany({ where: { companyId, id: { in: ids } } });
    await prisma!.fixedAssetCategory.deleteMany({ where: { companyId, code: { startsWith: "IT-FGF-" } } });
    await prisma!.branch.deleteMany({ where: { companyId, id: { in: branchIds } } });
  }

  async function makeAsset(code: string, branchId: bigint, location: string, custodianName: string) {
    return prisma!.fixedAsset.create({
      data: {
        companyId,
        branchId,
        categoryId,
        code,
        nameAr: `أصل ${code}`,
        acquisitionDate: new Date("2026-01-15T00:00:00.000Z"),
        acquisitionCost: "1200",
        location,
        custodianName,
        status: "IN_USE",
      },
    });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    adminId = admin.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    await clean();
    await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2071-01-01T00:00:00.000Z"),
        endDate: new Date("2071-12-31T00:00:00.000Z"),
        periods: { create: [{ periodNumber: 1, name: "2071", startDate: new Date("2071-01-01T00:00:00.000Z"), endDate: new Date("2071-12-31T00:00:00.000Z") }] },
      },
    });
    const decider = await prisma!.user.create({ data: { emailNormalized: DECIDER_EMAIL, displayName: "IT-FGF Decider", passwordHash: admin.passwordHash } });
    deciderId = decider.id;
    await prisma!.userCompany.create({ data: { userId: deciderId, companyId } });
    const role = await prisma!.role.create({ data: { companyId, code: ROLE, nameAr: "IT-FGF معتمد" } });
    const decide = await prisma!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await prisma!.rolePermission.create({ data: { roleId: role.id, permissionId: decide.id } });
    await prisma!.userCompanyRole.create({ data: { userId: deciderId, companyId, roleId: role.id } });

    countedBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FGF-B1", nameAr: "فرع جرد الفجوات" },
    })).id;
    otherBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FGF-B2", nameAr: "فرع آخر للفجوات" },
    })).id;
    const account = async (code: string) => (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id;
    categoryId = (await prisma!.fixedAssetCategory.create({
      data: {
        companyId,
        code: "IT-FGF-C1",
        nameAr: "فئة الفجوات",
        assetAccountId: await account("1210"),
        accumulatedDepreciationAccountId: await account("1291"),
        depreciationExpenseAccountId: await account("5410"),
      },
    })).id;
    gainLossAccountId = await account("5410");

    counts = new FixedAssetCountService(prisma!);
    maintenance = new FixedAssetMaintenanceService(prisma!);
    disposals = new FixedAssetDisposalService(
      prisma!,
      new PrismaAccountReferenceLockAdapter(),
      new PrismaAccountingAccountQueryAdapter(),
    );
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
  });

  afterAll(async () => {
    if (!prisma) return;
    const hashes = keys.map((value) => createHash("sha256").update(value).digest());
    if (hashes.length) await prisma.idempotencyRecord.deleteMany({ where: { companyId, keyHash: { in: hashes } } });
    await clean();
    await prisma.$disconnect();
  });

  it("a count applying its moves writes a movement row per moved card and none for the skipped card", async () => {
    const first = await makeAsset("IT-FGF-A1", otherBranchId, "مخزن 1", "سعد");
    const second = await makeAsset("IT-FGF-A2", otherBranchId, "مخزن 2", "ليلى");
    const skippedCard = await makeAsset("IT-FGF-A3", otherBranchId, "مخزن 3", "عمر");

    const opened = await counts.open(context(), { branchId: countedBranchId });
    for (const [card, location, custodian] of [
      [first, "مكتب 1", "نورة"],
      [second, "مكتب 2", "خالد"],
      [skippedCard, "مكتب 3", "ريم"],
    ] as const) {
      const line = await counts.scan(context(), opened.count.id, {
        code: card.code,
        observedLocation: location,
        observedCustodian: custodian,
      });
      expect(line.result).toBe("FOUND_ELSEWHERE");
    }
    // Voided after it was seen: the completion skips it instead of moving it.
    await prisma!.fixedAsset.updateMany({
      where: { id: skippedCard.id, companyId },
      data: { status: "VOIDED", voidReason: "IT-FGF" },
    });

    const completed = await counts.complete(context(), opened.count.id, {
      version: opened.count.version,
      applyMoves: true,
    });
    expect(completed.moved).toEqual([first.code, second.code]);
    expect(completed.skipped).toEqual([skippedCard.code]);

    const movements = await prisma!.fixedAssetMovement.findMany({
      where: { companyId, fixedAssetId: { in: [first.id, second.id, skippedCard.id] } },
      orderBy: { fixedAssetId: "asc" },
    });
    expect(movements).toHaveLength(2);
    expect(movements[0]).toMatchObject({
      fixedAssetId: first.id,
      fromBranchId: otherBranchId,
      toBranchId: countedBranchId,
      fromLocation: "مخزن 1",
      toLocation: "مكتب 1",
      fromCustodianName: "سعد",
      toCustodianName: "نورة",
      assetVersion: first.version + 1,
      actorUserId: adminId,
    });
    expect(movements[1]).toMatchObject({
      fixedAssetId: second.id,
      fromBranchId: otherBranchId,
      toBranchId: countedBranchId,
      fromLocation: "مخزن 2",
      toLocation: "مكتب 2",
      fromCustodianName: "ليلى",
      toCustodianName: "خالد",
      assetVersion: second.version + 1,
      actorUserId: adminId,
    });
    for (const movement of movements) {
      expect(movement.reason).toContain(opened.count.code);
      expect(movement.effectiveDate.toISOString().slice(0, 10))
        .toBe(completed.count.completedAt!.toISOString().slice(0, 10));
    }

    // The audited card update stays, next to the movement row.
    const trail = await prisma!.auditLog.findMany({
      where: {
        companyId,
        action: "FIXED_ASSET_UPDATED",
        entityId: { in: [first.id.toString(), second.id.toString(), skippedCard.id.toString()] },
      },
    });
    expect(trail.map((row) => row.entityId).sort()).toEqual([first.id.toString(), second.id.toString()].sort());
    for (const row of trail) expect(row.details).toMatchObject({ countCode: opened.count.code });

    const untouched = await prisma!.fixedAsset.findFirstOrThrow({ where: { id: skippedCard.id, companyId } });
    expect(untouched).toMatchObject({
      branchId: otherBranchId,
      location: "مخزن 3",
      custodianName: "عمر",
      version: skippedCard.version,
    });
  });

  it("refuses creating and posting a disposal while a maintenance record is open", async () => {
    const card = await makeAsset("IT-FGF-A4", countedBranchId, "مكتب 4", "سارة");
    const writeOff = () => disposals.create(context(), {
      fixedAssetId: card.id,
      disposalKind: "WRITE_OFF",
      disposalDate: "2071-03-15",
      gainLossAccountId,
    });

    const opened = await maintenance.open(context(), card.id, {
      version: card.version,
      sentDate: "2026-02-01",
      vendorName: "ورشة النور",
      description: "إصلاح",
    });
    await expect(writeOff()).rejects.toMatchObject({ reason: "MAINTENANCE_OPEN" });
    expect(await prisma!.fixedAssetDisposal.count({ where: { companyId, fixedAssetId: card.id } })).toBe(0);

    await maintenance.returnFromMaintenance(context(), card.id, opened.id, {
      version: card.version + 1,
      returnedDate: "2026-02-05",
    });
    const disposal = await writeOff();
    const requested = await approvals.request(context(), {
      subjectType: "FIXED_ASSET_DISPOSAL",
      subjectId: disposal.id.toString(),
      subjectVersion: disposal.accountingDocument.version,
      idempotencyKey: key(),
    });
    await approvals.approve(
      { companyId, userId: deciderId },
      requested.approvalRequest.id,
      { version: requested.approvalRequest.version, idempotencyKey: key() },
    );
    const approved = await disposals.get(context(), disposal.id);
    expect(approved.approvalStatus).toBe("APPROVED");

    // Maintenance opened after the approval still blocks the posting.
    const current = await prisma!.fixedAsset.findFirstOrThrow({ where: { id: card.id, companyId } });
    const reopened = await maintenance.open(context(), card.id, {
      version: current.version,
      sentDate: "2026-03-01",
      vendorName: "ورشة النور",
      description: "فحص ثانٍ",
    });
    await expect(disposals.post(context(), disposal.id, approved.accountingDocument.version, key()))
      .rejects.toMatchObject({ reason: "MAINTENANCE_OPEN" });
    const stillDraft = await disposals.get(context(), disposal.id);
    expect(stillDraft.accountingDocument.status).toBe("DRAFT");
    const after = await prisma!.fixedAsset.findFirstOrThrow({ where: { id: card.id, companyId } });
    expect(after.status).toBe("UNDER_MAINTENANCE");

    await maintenance.returnFromMaintenance(context(), card.id, reopened.id, {
      version: after.version,
      returnedDate: "2026-03-05",
    });
  });
});
