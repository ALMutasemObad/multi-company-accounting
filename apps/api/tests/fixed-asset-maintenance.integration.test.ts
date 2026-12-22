import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { FixedAssetMaintenanceService } from "../src/fixed-assets/fixed-asset-maintenance-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

// ADR-065: maintenance log against MariaDB, in its own IT-FMT data.
describe.runIf(enabled)("fixed-asset maintenance (ADR-065) with MariaDB", () => {
  let companyId: bigint, userId: bigint;
  let branchId: bigint, categoryId: bigint, assetId: bigint;
  let service: FixedAssetMaintenanceService;
  const context = () => ({ companyId, userId });
  const card = () => prisma!.fixedAsset.findFirstOrThrow({ where: { id: assetId, companyId } });

  async function clean() {
    const assets = await prisma!.fixedAsset.findMany({
      where: { companyId, code: { startsWith: "IT-FMT-" } },
      select: { id: true },
    });
    const assetIds = assets.map((asset) => asset.id);
    await prisma!.fixedAssetMaintenanceRecord.deleteMany({
      where: { companyId, fixedAssetId: { in: assetIds } },
    });
    await prisma!.auditLog.deleteMany({
      where: { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
    });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    await prisma!.fixedAsset.deleteMany({ where: { companyId, id: { in: assetIds } } });
    await prisma!.fixedAssetCategory.deleteMany({
      where: { companyId, code: { startsWith: "IT-FMT-" } },
    });
    await prisma!.branch.deleteMany({ where: { companyId, code: { startsWith: "IT-FMT-" } } });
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
      data: { companyId, code: "IT-FMT-B1", nameAr: "فرع الصيانة" },
    })).id;
    const assetAccount = await prisma!.account.findFirstOrThrow({
      where: { companyId, code: "1210" },
    });
    categoryId = (await prisma!.fixedAssetCategory.create({
      data: {
        companyId, code: "IT-FMT-C1", nameAr: "فئة الصيانة", assetAccountId: assetAccount.id,
      },
    })).id;
    assetId = (await prisma!.fixedAsset.create({
      data: {
        companyId,
        branchId,
        categoryId,
        code: "IT-FMT-A1",
        nameAr: "أصل الصيانة",
        acquisitionDate: new Date("2026-01-15T00:00:00.000Z"),
        acquisitionCost: "9000",
        status: "IN_STORAGE",
      },
    })).id;
    service = new FixedAssetMaintenanceService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("opens, refuses a second open record, returns and restores the status, with no journal", async () => {
    const journalsBefore = await prisma!.journalEntry.count({ where: { companyId } });
    const record = await service.open(context(), assetId, {
      version: 0,
      sentDate: "2026-02-01",
      expectedReturnDate: "2026-02-10",
      vendorName: "ورشة النور",
      description: "إصلاح المحرك",
      cost: "750",
    });
    expect(FixedAssetMaintenanceService.json(record)).toMatchObject({
      status: "OPEN",
      previousStatus: "IN_STORAGE",
      cost: "750.0000",
      assetVersion: 1,
    });
    expect(await card()).toMatchObject({ status: "UNDER_MAINTENANCE", version: 1 });

    await expect(service.open(context(), assetId, {
      version: 1, sentDate: "2026-02-02", vendorName: "ورشة أخرى", description: "فحص ثانٍ",
    })).rejects.toMatchObject({ reason: "MAINTENANCE_ALREADY_OPEN" });

    const returned = await service.returnFromMaintenance(context(), assetId, record.id, {
      version: 1, returnedDate: "2026-02-05", cost: "800",
    });
    expect(FixedAssetMaintenanceService.json(returned)).toMatchObject({
      status: "RETURNED", returnedDate: "2026-02-05", cost: "800.0000", assetVersion: 2,
    });
    expect(await card()).toMatchObject({ status: "IN_STORAGE", version: 2 });
    expect(await prisma!.journalEntry.count({ where: { companyId } })).toBe(journalsBefore);

    await expect(service.returnFromMaintenance(context(), assetId, record.id, {
      version: 2, returnedDate: "2026-02-06",
    })).rejects.toMatchObject({ reason: "MAINTENANCE_NOT_OPEN" });

    const listed = await service.list(context(), assetId, { page: 1, pageSize: 25 });
    expect(listed.total).toBe(1);
    expect(await prisma!.auditLog.count({
      where: {
        companyId,
        entityId: assetId.toString(),
        action: { in: ["FIXED_ASSET_MAINTENANCE_OPENED", "FIXED_ASSET_MAINTENANCE_RETURNED"] },
      },
    })).toBe(2);
  });

  it("cancelling restores the previous status too", async () => {
    const record = await service.open(context(), assetId, {
      version: 2, sentDate: "2026-03-01", vendorName: "ورشة النور", description: "فحص دوري",
    });
    expect(await card()).toMatchObject({ status: "UNDER_MAINTENANCE", version: 3 });
    const cancelled = await service.cancel(context(), assetId, record.id, {
      version: 3, reason: "لم يُرسل فعلًا",
    });
    expect(FixedAssetMaintenanceService.json(cancelled)).toMatchObject({
      status: "CANCELLED", cancelReason: "لم يُرسل فعلًا", assetVersion: 4,
    });
    expect(await card()).toMatchObject({ status: "IN_STORAGE", version: 4 });
  });

  it("refuses bad dates and a voided or disposed card", async () => {
    await expect(service.open(context(), assetId, {
      version: 4, sentDate: "2026-01-01", vendorName: "ورشة", description: "قبل الاقتناء",
    })).rejects.toMatchObject({ reason: "INVALID_MAINTENANCE_DATE" });
    await prisma!.fixedAsset.updateMany({
      where: { id: assetId, companyId },
      data: { status: "VOIDED", voidReason: "IT-FMT" },
    });
    await expect(service.open(context(), assetId, {
      version: 4, sentDate: "2026-03-02", vendorName: "ورشة", description: "ملغاة",
    })).rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    await prisma!.fixedAsset.updateMany({
      where: { id: assetId, companyId },
      data: { status: "DISPOSED", voidReason: null },
    });
    await expect(service.open(context(), assetId, {
      version: 4, sentDate: "2026-03-02", vendorName: "ورشة", description: "مستبعدة",
    })).rejects.toMatchObject({ reason: "ASSET_DISPOSED" });
  });
});
