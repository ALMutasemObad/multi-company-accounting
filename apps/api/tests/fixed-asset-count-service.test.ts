import { describe, expect, it, vi } from "vitest";
import {
  countSummary,
  FixedAssetCountService,
  sameText,
  scanResult,
} from "../src/fixed-assets/fixed-asset-count-service.js";

const context = { companyId: 7n, userId: 3n };
const reference = (id: bigint, code: string) => ({ id, code, nameAr: code, nameEn: null });

type Row = Record<string, unknown>;

function countRow(overrides: Row = {}) {
  return {
    id: 40n,
    companyId: 7n,
    branchId: 1n,
    categoryId: null,
    code: "FAK-000001",
    locationFilter: null,
    notes: null,
    status: "OPEN",
    applyMoves: false,
    cancelReason: null,
    openedById: 3n,
    completedById: null,
    completedAt: null,
    version: 0,
    createdAt: new Date("2026-12-17T08:00:00.000Z"),
    updatedAt: new Date("2026-12-17T08:00:00.000Z"),
    branch: reference(1n, "BR-000001"),
    category: null,
    ...overrides,
  };
}

function assetRow(overrides: Row = {}) {
  return {
    id: 90n,
    companyId: 7n,
    branchId: 1n,
    code: "FA-000007",
    serialNumber: "SN-1",
    location: "مكتب 12",
    custodianName: "محمد",
    status: "IN_USE",
    version: 2,
    ...overrides,
  };
}

function setup(options: {
  count?: Row | null;
  openCount?: boolean;
  assets?: Row[];
  scanned?: Row | null;
  line?: Row | null;
  elsewhere?: Row[];
  scope?: bigint[];
  serialRegistered?: boolean;
} = {}) {
  const audit = vi.fn().mockResolvedValue({ id: 1n });
  const count = options.count === null ? null : countRow(options.count ?? {});
  const assets = options.assets ?? [assetRow()];
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 1n, prefix: "FAK-", padding: 6, nextNumber: 2n }]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    branch: {
      findFirst: vi.fn(async ({ where }: { where: { id?: bigint; isHeadOffice?: boolean } }) =>
        where.isHeadOffice ? { id: 1n, isActive: true } : { id: where.id, isActive: true }),
    },
    userBranchAccess: {
      findMany: vi.fn().mockResolvedValue((options.scope ?? []).map((branchId) => ({ branchId }))),
    },
    fixedAssetCategory: { findFirst: vi.fn().mockResolvedValue(null) },
    fixedAssetCount: {
      findFirst: vi.fn(async ({ where }: { where: { status?: string } }) =>
        where.status === "OPEN" ? (options.openCount ? { id: 39n } : null) : count),
      findFirstOrThrow: vi.fn(async () => ({ ...count, status: "COMPLETED", version: 1 })),
      findMany: vi.fn().mockResolvedValue(count ? [count] : []),
      count: vi.fn().mockResolvedValue(count ? 1 : 0),
      create: vi.fn(async ({ data }: { data: Row }) => countRow({ ...data, id: 41n })),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    fixedAssetCountLine: {
      findFirst: vi.fn().mockResolvedValue(options.line ?? null),
      findMany: vi.fn(async ({ where }: { where: { result?: string } }) =>
        where.result === "FOUND_ELSEWHERE" ? (options.elsewhere ?? []) : []),
      create: vi.fn(async ({ data }: { data: Row }) => ({ id: 70n, asset: null, ...data })),
      createMany: vi.fn().mockResolvedValue({ count: assets.length }),
      update: vi.fn(async ({ data }: { data: Row }) => ({ ...options.line, ...data })),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      delete: vi.fn().mockResolvedValue({}),
    },
    fixedAsset: {
      findFirst: vi.fn(async ({ where }: { where: { serialNumber?: string; OR?: unknown } }) => {
        if (where.OR) return options.scanned === undefined ? assetRow() : options.scanned;
        if (where.serialNumber !== undefined) return options.serialRegistered ? { id: 55n } : null;
        return null;
      }),
      findMany: vi.fn().mockResolvedValue(assets),
      findFirstOrThrow: vi.fn(async ({ where }: { where: { id: bigint } }) =>
        assetRow({ id: where.id, code: `FA-${where.id}`, branchId: where.id === 92n ? 5n : 2n })),
      update: vi.fn().mockResolvedValue({}),
    },
    fixedAssetMovement: { create: vi.fn().mockResolvedValue({ id: 80n }) },
    auditLog: { create: audit },
    organizationAuditLog: { create: vi.fn() },
  };
  const prisma = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
  return { service: new FixedAssetCountService(prisma as never), tx, audit };
}

describe("fixed-asset count rules (ADR-038)", () => {
  it("compares locations and custodians as people type them", () => {
    expect(sameText("  Office   12 ", "office 12")).toBe(true);
    expect(sameText(null, "")).toBe(true);
    expect(sameText("Office 12", "Office 14")).toBe(false);
  });

  it("marks a card found only when nothing observed contradicts the register", () => {
    const base = { inScope: true, expectedLocation: "مكتب 12", expectedCustodian: "محمد", observedLocation: null, observedCustodian: null };
    expect(scanResult(base)).toBe("FOUND");
    expect(scanResult({ ...base, observedLocation: " مكتب 12 " })).toBe("FOUND");
    expect(scanResult({ ...base, observedLocation: "مستودع" })).toBe("FOUND_ELSEWHERE");
    expect(scanResult({ ...base, observedCustodian: "سارة" })).toBe("FOUND_ELSEWHERE");
    expect(scanResult({ ...base, inScope: false })).toBe("FOUND_ELSEWHERE");
  });

  it("summarises lines without counting finds without a card as expected", () => {
    expect(countSummary([
      { result: "FOUND", inScope: true, assetId: 1n },
      { result: "PENDING", inScope: true, assetId: 2n },
      { result: "MISSING", inScope: true, assetId: 3n },
      { result: "FOUND_ELSEWHERE", inScope: false, assetId: 4n },
      { result: "UNREGISTERED", inScope: true, assetId: null },
    ])).toEqual({ expected: 3, pending: 1, found: 1, foundElsewhere: 1, missing: 1, unregistered: 1, outOfScope: 1 });
  });
});

describe("fixed-asset counts (ADR-038)", () => {
  it("opens a count that snapshots the branch's cards, after locking the branch", async () => {
    const { service, tx, audit } = setup({ assets: [assetRow(), assetRow({ id: 91n, location: null })] });

    const opened = await service.open(context, { location: "  ", notes: " الدور الأول " });

    expect(tx.fixedAsset.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 7n, branchId: 1n, status: { notIn: ["VOIDED", "DISPOSED"] } },
    }));
    expect(tx.fixedAssetCount.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ code: expect.stringMatching(/^FAK-\d{6}$/), branchId: 1n, locationFilter: null, notes: "الدور الأول", openedById: 3n }),
    }));
    expect(tx.fixedAssetCountLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ countId: 41n, assetId: 90n, expectedLocation: "مكتب 12", expectedCustodian: "محمد" }),
        expect.objectContaining({ countId: 41n, assetId: 91n, expectedLocation: null }),
      ],
    });
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "FIXED_ASSET_COUNT_OPENED", details: expect.objectContaining({ expected: 2 }) }) });
    expect(opened.count.code).toMatch(/^FAK-/);
  });

  it("keeps one open count per branch", async () => {
    const { service, tx } = setup({ openCount: true });
    await expect(service.open(context, {})).rejects.toMatchObject({ reason: "COUNT_ALREADY_OPEN" });
    expect(tx.fixedAssetCount.create).not.toHaveBeenCalled();
  });

  it("refuses a category that is not the company's", async () => {
    const { service } = setup();
    await expect(service.open(context, { categoryId: 5n })).rejects.toMatchObject({ reason: "CATEGORY_NOT_FOUND" });
  });

  it("marks an expected card found when scanned where the register says", async () => {
    const line = { id: 60n, inScope: true, expectedLocation: "مكتب 12", expectedCustodian: "محمد", result: "PENDING" };
    const { service, tx } = setup({ line });

    await service.scan(context, 40n, { code: " FA-000007 ", observedLocation: "مكتب 12" });

    expect(tx.fixedAsset.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 7n, OR: [{ code: "FA-000007" }, { serialNumber: "FA-000007" }] },
    }));
    expect(tx.fixedAssetCountLine.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 60n, companyId: 7n },
      data: expect.objectContaining({ result: "FOUND", observedLocation: "مكتب 12", scannedById: 3n }),
    }));
  });

  it("adds a card from outside the count as found elsewhere, seen at the counted location", async () => {
    const { service, tx } = setup({ count: { locationFilter: "مستودع" }, scanned: assetRow({ id: 95n, branchId: 2n }) });

    await service.scan(context, 40n, { code: "SN-1" });

    expect(tx.fixedAssetCountLine.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assetId: 95n, inScope: false, expectedBranchId: 2n, result: "FOUND_ELSEWHERE", observedLocation: "مستودع" }),
    }));
  });

  it("refuses an unknown or voided card and a count that is closed", async () => {
    await expect(setup({ scanned: null }).service.scan(context, 40n, { code: "X" })).rejects.toMatchObject({ reason: "ASSET_NOT_FOUND" });
    await expect(setup({ scanned: assetRow({ status: "VOIDED" }) }).service.scan(context, 40n, { code: "X" }))
      .rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    await expect(setup({ count: { status: "COMPLETED" } }).service.scan(context, 40n, { code: "X" }))
      .rejects.toMatchObject({ reason: "COUNT_NOT_OPEN" });
    await expect(setup({ count: null }).service.scan(context, 40n, { code: "X" })).rejects.toMatchObject({ reason: "NOT_FOUND" });
  });

  it("records a find without a card, but not one whose serial is registered", async () => {
    const { service, tx } = setup();
    await service.unregistered(context, 40n, { description: " طابعة ", serialNumber: " " });
    expect(tx.fixedAssetCountLine.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ result: "UNREGISTERED", unregisteredDescription: "طابعة", unregisteredSerial: null }),
    }));

    await expect(setup({ serialRegistered: true }).service.unregistered(context, 40n, { description: "طابعة", serialNumber: "SN-1" }))
      .rejects.toMatchObject({ reason: "SERIAL_REGISTERED" });
  });

  it("resets an expected line to pending and removes any other line", async () => {
    const expected = setup({ line: { id: 60n, inScope: true, result: "FOUND" } });
    await expected.service.resetLine(context, 40n, 60n);
    expect(expected.tx.fixedAssetCountLine.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ result: "PENDING", observedLocation: null, scannedAt: null }),
    }));

    const extra = setup({ line: { id: 61n, inScope: false, result: "FOUND_ELSEWHERE" } });
    await expect(extra.service.resetLine(context, 40n, 61n)).resolves.toBeNull();
    expect(extra.tx.fixedAssetCountLine.delete).toHaveBeenCalledWith({ where: { id: 61n, companyId: 7n } });

    await expect(setup().service.resetLine(context, 40n, 62n)).rejects.toMatchObject({ reason: "LINE_NOT_FOUND" });
  });

  it("completes a count by marking unseen cards missing, without moving anything unless asked", async () => {
    const { service, tx, audit } = setup({ elsewhere: [{ id: 63n, assetId: 91n, observedLocation: "مستودع", observedCustodian: null }] });

    const done = await service.complete(context, 40n, { version: 0, applyMoves: false });

    expect(tx.fixedAssetCountLine.updateMany).toHaveBeenCalledWith({
      where: { companyId: 7n, countId: 40n, result: "PENDING" },
      data: { result: "MISSING" },
    });
    expect(tx.fixedAsset.update).not.toHaveBeenCalled();
    expect(tx.fixedAssetCount.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 40n, companyId: 7n, version: 0, status: "OPEN" },
      data: expect.objectContaining({ status: "COMPLETED", applyMoves: false, completedById: 3n }),
    }));
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "FIXED_ASSET_COUNT_COMPLETED" }) });
    expect(done.moved).toEqual([]);
  });

  it("moves cards found elsewhere to the counted branch, skipping a branch the user may not change", async () => {
    const { service, tx, audit } = setup({
      scope: [1n, 2n],
      elsewhere: [
        { id: 63n, assetId: 91n, observedLocation: "مستودع", observedCustodian: null },
        { id: 64n, assetId: 92n, observedLocation: null, observedCustodian: null },
      ],
    });

    const done = await service.complete(context, 40n, { version: 0, applyMoves: true });

    expect(tx.fixedAsset.update).toHaveBeenCalledTimes(1);
    expect(tx.fixedAsset.update).toHaveBeenCalledWith({
      where: { id: 91n, companyId: 7n },
      data: { branchId: 1n, location: "مستودع", custodianName: "محمد", version: { increment: 1 } },
    });
    // Task 30: the moved card also gets its ADR-064 movement row, in the
    // same transaction; the skipped card gets none.
    expect(tx.fixedAssetMovement.create).toHaveBeenCalledTimes(1);
    expect(tx.fixedAssetMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: 7n,
        fixedAssetId: 91n,
        fromBranchId: 2n,
        toBranchId: 1n,
        fromLocation: "مكتب 12",
        toLocation: "مستودع",
        fromCustodianName: "محمد",
        toCustodianName: "محمد",
        reason: expect.stringContaining("FAK-000001"),
        assetVersion: 3,
        actorUserId: 3n,
      }),
    });
    const movement = tx.fixedAssetMovement.create.mock.calls[0]![0].data;
    expect(movement.effectiveDate.toISOString().slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
    const moved = audit.mock.calls.find(([call]) => call.data.action === "FIXED_ASSET_UPDATED")![0].data;
    expect(moved.details).toMatchObject({ countId: "40", countCode: "FAK-000001", fromVersion: 2, toVersion: 3 });
    expect(done).toMatchObject({ moved: ["FA-91"], skipped: ["FA-92"] });
  });

  it("rejects a stale version on completion and cancellation", async () => {
    await expect(setup().service.complete(context, 40n, { version: 3, applyMoves: false }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await expect(setup().service.cancel(context, 40n, { version: 3, reason: "خطأ" }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
  });

  it("cancels an open count with its reason", async () => {
    const { service, tx, audit } = setup();
    await service.cancel(context, 40n, { version: 0, reason: " فُتح بالخطأ " });
    expect(tx.fixedAssetCount.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "CANCELLED", cancelReason: "فُتح بالخطأ" }),
    }));
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "FIXED_ASSET_COUNT_CANCELLED" }) });
  });

  it("lists only counts in the user's branches", async () => {
    const { service, tx } = setup({ scope: [2n] });
    await service.list(context, { page: 1, pageSize: 20, branchId: 1n });
    expect(tx.fixedAssetCount.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 7n, branchId: { in: [] } },
    }));
  });

  it("serialises a count with its summary", () => {
    const json = FixedAssetCountService.detailJson({
      count: countRow() as never,
      lines: [{ id: 60n, assetId: 90n, inScope: true, result: "MISSING", asset: { id: 90n, code: "FA-000007", nameAr: "حاسب", nameEn: null, serialNumber: null, status: "IN_USE" }, scannedAt: null } as never],
    });
    expect(json).toMatchObject({ id: "40", code: "FAK-000001", summary: { expected: 1, missing: 1 }, lines: [{ id: "60", asset: { code: "FA-000007" } }] });
  });
});
