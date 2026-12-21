import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  FixedAssetMaintenanceService,
  maintenanceExpectedReturnIsAllowed,
  maintenanceReturnedDateIsAllowed,
  maintenanceSentDateIsAllowed,
} from "../src/fixed-assets/fixed-asset-maintenance-service.js";

const context = { companyId: 7n, userId: 3n };

function assetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 90n,
    companyId: 7n,
    branchId: 1n,
    acquisitionDate: new Date("2026-03-01T00:00:00.000Z"),
    status: "IN_STORAGE",
    version: 2,
    ...overrides,
  };
}

function recordRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 41n,
    companyId: 7n,
    fixedAssetId: 90n,
    activeFixedAssetId: 90n,
    sentDate: new Date("2026-12-01T00:00:00.000Z"),
    expectedReturnDate: new Date("2026-12-10T00:00:00.000Z"),
    returnedDate: null,
    vendorName: "ورشة النور",
    description: "إصلاح المحرك",
    cost: new Prisma.Decimal("750"),
    status: "OPEN",
    previousStatus: "IN_STORAGE",
    cancelReason: null,
    assetVersion: 3,
    openedById: 3n,
    closedById: null,
    version: 0,
    createdAt: new Date("2026-12-01T09:00:00.000Z"),
    openedBy: { id: 3n, displayName: "المعتصم" },
    closedBy: null,
    ...overrides,
  };
}

function setup(options: {
  asset?: Record<string, unknown> | null;
  record?: Record<string, unknown> | null;
  openExists?: boolean;
  scope?: bigint[];
} = {}) {
  const audit = vi.fn().mockResolvedValue({ id: 1n });
  const asset = options.asset === null ? null : assetRow(options.asset ?? {});
  const record = options.record === null ? null : recordRow(options.record ?? {});
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 90n }]),
    userBranchAccess: {
      findMany: vi.fn().mockResolvedValue((options.scope ?? []).map((branchId) => ({ branchId }))),
    },
    fixedAsset: {
      findFirst: vi.fn().mockResolvedValue(asset),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    fixedAssetMaintenanceRecord: {
      findFirst: vi.fn(async ({ where }: { where: { activeFixedAssetId?: bigint } }) =>
        where.activeFixedAssetId !== undefined
          ? (options.openExists ? { id: 41n } : null)
          : record),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => recordRow({ ...data })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) =>
        recordRow({ ...data, version: 1, closedBy: { id: 3n, displayName: "المعتصم" } })),
      findMany: vi.fn().mockResolvedValue(record ? [record] : []),
      count: vi.fn().mockResolvedValue(record ? 1 : 0),
    },
    auditLog: { create: audit },
    organizationAuditLog: { create: vi.fn() },
  };
  const prisma = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
  return { service: new FixedAssetMaintenanceService(prisma as never), tx, audit };
}

const open = {
  version: 2,
  sentDate: "2026-12-01",
  expectedReturnDate: "2026-12-10",
  vendorName: " ورشة النور ",
  description: " إصلاح المحرك ",
  cost: "750",
};

describe("fixed-asset maintenance (ADR-065)", () => {
  it("opens a record, sets UNDER_MAINTENANCE and remembers the previous status", async () => {
    const { service, tx, audit } = setup();
    const record = await service.open(context, 90n, open);

    expect(tx.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, version: 2, status: { notIn: ["VOIDED", "DISPOSED"] } },
      data: { status: "UNDER_MAINTENANCE", version: { increment: 1 } },
    });
    expect(tx.fixedAssetMaintenanceRecord.create.mock.calls[0]![0].data).toMatchObject({
      companyId: 7n,
      fixedAssetId: 90n,
      activeFixedAssetId: 90n,
      vendorName: "ورشة النور",
      previousStatus: "IN_STORAGE",
      assetVersion: 3,
      openedById: 3n,
    });
    expect(audit.mock.calls[0]![0].data).toMatchObject({
      action: "FIXED_ASSET_MAINTENANCE_OPENED",
      entityType: "FIXED_ASSET",
      entityId: "90",
    });
    expect(FixedAssetMaintenanceService.json(record as never)).toMatchObject({
      status: "OPEN",
      previousStatus: "IN_STORAGE",
      cost: "750.0000",
      openedBy: { id: "3", name: "المعتصم" },
      closedBy: null,
    });
  });

  it("returns the asset and restores its previous status", async () => {
    const { service, tx, audit } = setup({ asset: { status: "UNDER_MAINTENANCE", version: 3 } });
    const record = await service.returnFromMaintenance(context, 90n, 41n, {
      version: 3, returnedDate: "2026-12-05", cost: "800",
    });

    expect(tx.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, version: 3 },
      data: { status: "IN_STORAGE", version: { increment: 1 } },
    });
    expect(tx.fixedAssetMaintenanceRecord.update.mock.calls[0]![0].data).toMatchObject({
      status: "RETURNED",
      activeFixedAssetId: null,
      assetVersion: 4,
      closedById: 3n,
    });
    expect(audit.mock.calls[0]![0].data.action).toBe("FIXED_ASSET_MAINTENANCE_RETURNED");
    expect(FixedAssetMaintenanceService.json(record as never)).toMatchObject({ status: "RETURNED" });
  });

  it("cancels a record and restores the previous status", async () => {
    const { service, tx } = setup({ asset: { status: "UNDER_MAINTENANCE", version: 3 } });
    await service.cancel(context, 90n, 41n, { version: 3, reason: "فُتح بالخطأ" });
    expect(tx.fixedAsset.updateMany.mock.calls[0]![0].data).toMatchObject({ status: "IN_STORAGE" });
    expect(tx.fixedAssetMaintenanceRecord.update.mock.calls[0]![0].data).toMatchObject({
      status: "CANCELLED", activeFixedAssetId: null, cancelReason: "فُتح بالخطأ",
    });
  });

  it("refuses a second open record, closing a closed one and voided or disposed cards", async () => {
    await expect(setup({ openExists: true }).service.open(context, 90n, open))
      .rejects.toMatchObject({ reason: "MAINTENANCE_ALREADY_OPEN" });
    await expect(setup({ asset: { status: "UNDER_MAINTENANCE", version: 3 }, record: { status: "RETURNED" } })
      .service.returnFromMaintenance(context, 90n, 41n, { version: 3, returnedDate: "2026-12-05" }))
      .rejects.toMatchObject({ reason: "MAINTENANCE_NOT_OPEN" });
    await expect(setup({ asset: { status: "VOIDED" } }).service.open(context, 90n, open))
      .rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    await expect(setup({ asset: { status: "DISPOSED" } }).service.open(context, 90n, open))
      .rejects.toMatchObject({ reason: "ASSET_DISPOSED" });
    await expect(setup({ asset: null }).service.open(context, 90n, open))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(setup({ scope: [5n] }).service.open(context, 90n, open))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
    await expect(setup().service.open(context, 90n, { ...open, version: 9 }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
  });

  it("validates the maintenance dates", async () => {
    await expect(setup().service.open(context, 90n, { ...open, sentDate: "2026-02-01" }))
      .rejects.toMatchObject({ reason: "INVALID_MAINTENANCE_DATE" });
    await expect(setup().service.open(context, 90n, { ...open, expectedReturnDate: "2026-11-30" }))
      .rejects.toMatchObject({ reason: "INVALID_MAINTENANCE_DATE" });
    await expect(setup({ asset: { status: "UNDER_MAINTENANCE", version: 3 } })
      .service.returnFromMaintenance(context, 90n, 41n, { version: 3, returnedDate: "2026-11-30" }))
      .rejects.toMatchObject({ reason: "INVALID_MAINTENANCE_DATE" });

    const now = new Date("2026-12-21T09:00:00.000Z");
    expect(maintenanceSentDateIsAllowed("2026-03-01", "2026-03-01", now)).toBe(true);
    expect(maintenanceSentDateIsAllowed("2026-12-23", "2026-03-01", now)).toBe(false);
    expect(maintenanceExpectedReturnIsAllowed("2027-01-15", "2026-12-01")).toBe(true);
    expect(maintenanceReturnedDateIsAllowed("2026-12-21", "2026-12-01", now)).toBe(true);
    expect(maintenanceReturnedDateIsAllowed("2026-02-30", "2026-01-01", now)).toBe(false);
  });

  it("lists records newest first within the user's branch scope", async () => {
    const { service, tx } = setup();
    const result = await service.list(context, 90n, { page: 1, pageSize: 25 });
    expect(result.total).toBe(1);
    expect(tx.fixedAssetMaintenanceRecord.findMany.mock.calls[0]![0]).toMatchObject({
      where: { companyId: 7n, fixedAssetId: 90n },
      orderBy: [{ sentDate: "desc" }, { id: "desc" }],
    });
    await expect(setup({ scope: [5n] }).service.list(context, 90n, { page: 1, pageSize: 25 }))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
  });
});
