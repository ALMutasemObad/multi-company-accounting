import { describe, expect, it, vi } from "vitest";
import {
  FixedAssetMovementService,
  movementChangesPlace,
  movementDateIsAllowed,
  movementTarget,
} from "../src/fixed-assets/fixed-asset-movement-service.js";

const context = { companyId: 7n, userId: 3n };
const reference = (id: bigint, code: string) => ({ id, code, nameAr: code, nameEn: null });

function assetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 90n,
    companyId: 7n,
    branchId: 1n,
    location: "مكتب 12",
    custodianName: "محمد",
    acquisitionDate: new Date("2026-03-01T00:00:00.000Z"),
    status: "IN_USE",
    version: 2,
    ...overrides,
  };
}

function setup(options: { asset?: Record<string, unknown> | null; scope?: bigint[] } = {}) {
  const audit = vi.fn().mockResolvedValue({ id: 1n });
  const asset = options.asset === null ? null : assetRow(options.asset ?? {});
  const movement = {
    id: 41n,
    companyId: 7n,
    fixedAssetId: 90n,
    effectiveDate: new Date("2026-12-01T00:00:00.000Z"),
    fromBranchId: 1n,
    toBranchId: 5n,
    fromLocation: "مكتب 12",
    toLocation: "مستودع ب",
    fromCustodianName: "محمد",
    toCustodianName: "سارة",
    reason: "نقل تشغيلي",
    assetVersion: 3,
    actorUserId: 3n,
    createdAt: new Date("2026-12-01T09:00:00.000Z"),
    fromBranch: reference(1n, "BR-000001"),
    toBranch: reference(5n, "BR-000005"),
    actor: { id: 3n, displayName: "المعتصم" },
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 90n }]),
    branch: {
      findFirst: vi.fn(async ({ where }: { where: { id?: bigint; isHeadOffice?: boolean } }) =>
        where.isHeadOffice ? { id: 1n } : { id: where.id, isActive: where.id !== 99n }),
    },
    userBranchAccess: {
      findMany: vi.fn().mockResolvedValue((options.scope ?? []).map((branchId) => ({ branchId }))),
    },
    fixedAsset: {
      findFirst: vi.fn().mockResolvedValue(asset),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    fixedAssetMovement: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...movement, ...data })),
      findMany: vi.fn().mockResolvedValue([movement]),
      count: vi.fn().mockResolvedValue(1),
    },
    auditLog: { create: audit },
    organizationAuditLog: { create: vi.fn() },
  };
  const prisma = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
  return { service: new FixedAssetMovementService(prisma as never), tx, audit };
}

const move = {
  version: 2,
  effectiveDate: "2026-12-01",
  toBranchId: 5n,
  toLocation: "مستودع ب",
  toCustodianName: "سارة",
  reason: " نقل تشغيلي ",
};

describe("fixed-asset movements (ADR-064)", () => {
  it("moves the card and writes the movement and audit in one transaction", async () => {
    const { service, tx, audit } = setup();
    const movement = await service.move(context, 90n, move);

    expect(tx.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, version: 2, status: { notIn: ["VOIDED", "DISPOSED"] } },
      data: { branchId: 5n, location: "مستودع ب", custodianName: "سارة", version: { increment: 1 } },
    });
    expect(tx.fixedAssetMovement.create.mock.calls[0]![0].data).toMatchObject({
      companyId: 7n,
      fixedAssetId: 90n,
      fromBranchId: 1n,
      toBranchId: 5n,
      fromLocation: "مكتب 12",
      toLocation: "مستودع ب",
      fromCustodianName: "محمد",
      toCustodianName: "سارة",
      reason: "نقل تشغيلي",
      assetVersion: 3,
      actorUserId: 3n,
    });
    expect(audit.mock.calls[0]![0].data).toMatchObject({
      action: "FIXED_ASSET_MOVED",
      entityType: "FIXED_ASSET",
      entityId: "90",
    });
    expect(FixedAssetMovementService.json(movement as never)).toMatchObject({
      effectiveDate: "2026-12-01",
      fromBranch: { id: "1" },
      toBranch: { id: "5" },
      actor: { id: "3", name: "المعتصم" },
      assetVersion: 3,
    });
  });

  it("keeps absent fields and clears a field sent as null", async () => {
    const { service, tx } = setup();
    await service.move(context, 90n, {
      version: 2, effectiveDate: "2026-12-01", toLocation: null, reason: "إخلاء الموقع",
    });
    expect(tx.fixedAsset.updateMany.mock.calls[0]![0].data).toMatchObject({
      branchId: 1n, location: null, custodianName: "محمد",
    });
  });

  it("refuses a move that changes nothing, a stale version and a bad date", async () => {
    await expect(setup().service.move(context, 90n, {
      version: 2, effectiveDate: "2026-12-01", toBranchId: 1n, toLocation: "مكتب 12", reason: "لا شيء",
    })).rejects.toMatchObject({ reason: "INVALID_MOVEMENT" });
    await expect(setup().service.move(context, 90n, { ...move, version: 9 }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await expect(setup().service.move(context, 90n, { ...move, effectiveDate: "2026-02-01" }))
      .rejects.toMatchObject({ reason: "INVALID_MOVEMENT_DATE" });
    await expect(setup().service.move(context, 90n, { ...move, effectiveDate: "2999-01-01" }))
      .rejects.toMatchObject({ reason: "INVALID_MOVEMENT_DATE" });
  });

  it("needs access to both branches and refuses voided or disposed cards", async () => {
    // Scoped to the current branch only: the target branch is out of reach.
    await expect(setup({ scope: [1n] }).service.move(context, 90n, move))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
    // Scoped to the target only: the current branch is out of reach.
    await expect(setup({ scope: [5n] }).service.move(context, 90n, move))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
    await expect(setup().service.move(context, 90n, { ...move, toBranchId: 99n }))
      .rejects.toMatchObject({ reason: "BRANCH_INACTIVE" });
    await expect(setup({ asset: { status: "VOIDED" } }).service.move(context, 90n, move))
      .rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    await expect(setup({ asset: { status: "DISPOSED" } }).service.move(context, 90n, move))
      .rejects.toMatchObject({ reason: "ASSET_DISPOSED" });
    await expect(setup({ asset: null }).service.move(context, 90n, move))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
  });

  it("lists movements newest first within the user's branch scope", async () => {
    const { service, tx } = setup();
    const result = await service.list(context, 90n, { page: 1, pageSize: 25 });
    expect(result.total).toBe(1);
    expect(tx.fixedAssetMovement.findMany.mock.calls[0]![0]).toMatchObject({
      where: { companyId: 7n, fixedAssetId: 90n },
      orderBy: [{ effectiveDate: "desc" }, { id: "desc" }],
    });
    await expect(setup({ scope: [5n] }).service.list(context, 90n, { page: 1, pageSize: 25 }))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
  });

  it("computes the target place and validates effective dates", () => {
    const current = { branchId: 1n, location: "مكتب 12", custodianName: "محمد" };
    expect(movementTarget(current, { version: 0, effectiveDate: "2026-12-01", reason: "x" })).toEqual(current);
    expect(movementChangesPlace(current, current)).toBe(false);
    expect(movementChangesPlace(current, { ...current, custodianName: null })).toBe(true);
    const now = new Date("2026-12-21T09:00:00.000Z");
    expect(movementDateIsAllowed("2026-03-01", "2026-03-01", now)).toBe(true);
    expect(movementDateIsAllowed("2026-02-28", "2026-03-01", now)).toBe(false);
    expect(movementDateIsAllowed("2026-12-21", "2026-03-01", now)).toBe(true);
    expect(movementDateIsAllowed("2026-12-23", "2026-03-01", now)).toBe(false);
    expect(movementDateIsAllowed("2026-02-30", "2026-01-01", now)).toBe(false);
  });
});
