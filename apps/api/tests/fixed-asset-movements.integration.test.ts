import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { FixedAssetMovementService } from "../src/fixed-assets/fixed-asset-movement-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

// ADR-064: movement history against MariaDB, in its own IT-FAM data.
describe.runIf(enabled)("fixed-asset movements (ADR-064) with MariaDB", () => {
  let companyId: bigint, userId: bigint;
  let branchId: bigint, otherBranchId: bigint, categoryId: bigint, assetId: bigint;
  let service: FixedAssetMovementService;
  const context = () => ({ companyId, userId });

  async function clean() {
    const assets = await prisma!.fixedAsset.findMany({
      where: { companyId, code: { startsWith: "IT-FAM-" } },
      select: { id: true },
    });
    const assetIds = assets.map((asset) => asset.id);
    await prisma!.fixedAssetMovement.deleteMany({
      where: { companyId, fixedAssetId: { in: assetIds } },
    });
    await prisma!.auditLog.deleteMany({
      where: { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
    });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    await prisma!.fixedAsset.deleteMany({ where: { companyId, id: { in: assetIds } } });
    await prisma!.fixedAssetCategory.deleteMany({
      where: { companyId, code: { startsWith: "IT-FAM-" } },
    });
    await prisma!.branch.deleteMany({ where: { companyId, code: { startsWith: "IT-FAM-" } } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({
      where: { emailNormalized: "admin@mcap.local" },
    })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({
      where: { userId, isActive: true },
    })).companyId;
    await clean();
    branchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FAM-B1", nameAr: "فرع الحركات الأول" },
    })).id;
    otherBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FAM-B2", nameAr: "فرع الحركات الثاني" },
    })).id;
    const assetAccount = await prisma!.account.findFirstOrThrow({
      where: { companyId, code: "1210" },
    });
    categoryId = (await prisma!.fixedAssetCategory.create({
      data: {
        companyId, code: "IT-FAM-C1", nameAr: "فئة الحركات", assetAccountId: assetAccount.id,
      },
    })).id;
    assetId = (await prisma!.fixedAsset.create({
      data: {
        companyId,
        branchId,
        categoryId,
        code: "IT-FAM-A1",
        nameAr: "أصل الحركات",
        acquisitionDate: new Date("2026-01-15T00:00:00.000Z"),
        acquisitionCost: "9000",
        location: "مكتب 1",
        custodianName: "خالد",
      },
    })).id;
    service = new FixedAssetMovementService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("moves the card, records the movement and writes no journal", async () => {
    const journalsBefore = await prisma!.journalEntry.count({ where: { companyId } });
    const movement = await service.move(context(), assetId, {
      version: 0,
      effectiveDate: "2026-02-01",
      toBranchId: otherBranchId,
      toLocation: "مستودع ب",
      toCustodianName: "منى",
      reason: "نقل إلى الفرع الثاني",
    });
    expect(FixedAssetMovementService.json(movement)).toMatchObject({
      effectiveDate: "2026-02-01",
      fromBranch: { code: "IT-FAM-B1" },
      toBranch: { code: "IT-FAM-B2" },
      fromLocation: "مكتب 1",
      toLocation: "مستودع ب",
      fromCustodianName: "خالد",
      toCustodianName: "منى",
      assetVersion: 1,
    });
    const card = await prisma!.fixedAsset.findFirstOrThrow({ where: { id: assetId, companyId } });
    expect(card).toMatchObject({
      branchId: otherBranchId, location: "مستودع ب", custodianName: "منى", version: 1,
    });
    expect(await prisma!.journalEntry.count({ where: { companyId } })).toBe(journalsBefore);
    expect(await prisma!.auditLog.count({
      where: { companyId, action: "FIXED_ASSET_MOVED", entityId: assetId.toString() },
    })).toBe(1);

    const listed = await service.list(context(), assetId, { page: 1, pageSize: 25 });
    expect(listed.total).toBe(1);
    expect(listed.data[0]!.id).toBe(movement.id);
  });

  it("refuses a stale version, a no-change move and a date before acquisition", async () => {
    await expect(service.move(context(), assetId, {
      version: 0, effectiveDate: "2026-02-02", toLocation: "مكان آخر", reason: "نسخة قديمة",
    })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await expect(service.move(context(), assetId, {
      version: 1, effectiveDate: "2026-02-02", toBranchId: otherBranchId, reason: "لا تغيير",
    })).rejects.toMatchObject({ reason: "INVALID_MOVEMENT" });
    await expect(service.move(context(), assetId, {
      version: 1, effectiveDate: "2026-01-01", toLocation: "مكان آخر", reason: "قبل الاقتناء",
    })).rejects.toMatchObject({ reason: "INVALID_MOVEMENT_DATE" });
  });

  it("needs access to both branches", async () => {
    await prisma!.userBranchAccess.create({ data: { companyId, userId, branchId } });
    try {
      // The card now sits in the other branch, outside this user's scope.
      await expect(service.list(context(), assetId, { page: 1, pageSize: 25 }))
        .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
      await expect(service.move(context(), assetId, {
        version: 1, effectiveDate: "2026-02-03", toBranchId: branchId, reason: "عودة",
      })).rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    }
  });

  it("does not move a voided or disposed card", async () => {
    await prisma!.fixedAsset.updateMany({
      where: { id: assetId, companyId },
      data: { status: "VOIDED", voidReason: "IT-FAM" },
    });
    await expect(service.move(context(), assetId, {
      version: 1, effectiveDate: "2026-02-04", toLocation: "مكان آخر", reason: "ملغاة",
    })).rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    await prisma!.fixedAsset.updateMany({
      where: { id: assetId, companyId },
      data: { status: "DISPOSED", voidReason: null },
    });
    await expect(service.move(context(), assetId, {
      version: 1, effectiveDate: "2026-02-04", toLocation: "مكان آخر", reason: "مستبعدة",
    })).rejects.toMatchObject({ reason: "ASSET_DISPOSED" });
  });
});
