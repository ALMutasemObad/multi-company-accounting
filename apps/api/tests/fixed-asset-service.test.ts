import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PostingAccountReference } from "../src/accounts/account-query-port.js";
import { FixedAssetAccountUsageQueryAdapter } from "../src/fixed-assets/fixed-asset-account-usage-query-adapter.js";
import {
  acquisitionDateIsAllowed,
  changesBetween,
  FixedAssetService,
} from "../src/fixed-assets/fixed-asset-service.js";

const context = { companyId: 7n, userId: 3n };

const accounts: Record<string, PostingAccountReference> = {
  "1210": { id: 1210n, companyId: 7n, code: "1210", isActive: true, allowsPosting: true, accountClass: "ASSET", childCount: 0 },
  "1291": { id: 1291n, companyId: 7n, code: "1291", isActive: true, allowsPosting: true, accountClass: "ASSET", childCount: 0 },
  "5410": { id: 5410n, companyId: 7n, code: "5410", isActive: true, allowsPosting: true, accountClass: "EXPENSE", childCount: 0 },
  "4100": { id: 4100n, companyId: 7n, code: "4100", isActive: true, allowsPosting: true, accountClass: "REVENUE", childCount: 0 },
};

const reference = (id: bigint, code: string) => ({ id, code, nameAr: code, nameEn: null });

function categoryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 11n,
    companyId: 7n,
    code: "FAC-0001",
    nameAr: "أجهزة حاسب",
    nameEn: null,
    assetAccountId: 1210n,
    accumulatedDepreciationAccountId: 1291n,
    depreciationExpenseAccountId: 5410n,
    usefulLifeMonths: 48,
    isActive: true,
    version: 0,
    assetAccount: reference(1210n, "1210"),
    accumulatedDepreciationAccount: reference(1291n, "1291"),
    depreciationExpenseAccount: reference(5410n, "5410"),
    ...overrides,
  };
}

function assetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 90n,
    companyId: 7n,
    branchId: 1n,
    categoryId: 11n,
    code: "FA-000007",
    nameAr: "حاسب محمول",
    nameEn: null,
    description: null,
    serialNumber: "SN-1",
    acquisitionDate: new Date("2026-03-01T00:00:00.000Z"),
    acquisitionCost: new Prisma.Decimal("4500"),
    depreciationStartDate: null,
    usefulLifeMonths: null,
    residualValue: new Prisma.Decimal("0"),
    openingAccumulatedDepreciation: new Prisma.Decimal("0"),
    location: "مكتب 12",
    custodianName: "محمد",
    status: "IN_USE",
    voidReason: null,
    version: 2,
    branch: reference(1n, "BR-000001"),
    category: reference(11n, "FAC-0001"),
    ...overrides,
  };
}

function setup(options: {
  category?: Record<string, unknown> | null;
  asset?: Record<string, unknown> | null;
  serialTaken?: boolean;
  scope?: bigint[];
  categoryHoldsAssets?: boolean;
  liveDepreciation?: number;
} = {}) {
  const audit = vi.fn().mockResolvedValue({ id: 1n });
  const category = options.category === null ? null : categoryRow(options.category ?? {});
  const asset = options.asset === null ? null : assetRow(options.asset ?? {});
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 1n, prefix: "FA-", padding: 6, nextNumber: 8n }]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    branch: {
      findFirst: vi.fn(async ({ where }: { where: { id?: bigint; isHeadOffice?: boolean } }) =>
        where.isHeadOffice ? { id: 1n } : { id: where.id, isActive: where.id !== 99n }),
    },
    userBranchAccess: {
      findMany: vi.fn().mockResolvedValue((options.scope ?? []).map((branchId) => ({ branchId }))),
    },
    fixedAssetCategory: {
      findFirst: vi.fn().mockResolvedValue(category),
      findFirstOrThrow: vi.fn(async () => ({ ...category, version: (category?.version ?? 0) + 1 })),
      findMany: vi.fn().mockResolvedValue(category ? [category] : []),
      count: vi.fn().mockResolvedValue(category ? 1 : 0),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => categoryRow({ ...data, id: 12n })),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    fixedAsset: {
      findFirst: vi.fn(async ({ where }: { where: { serialNumber?: string; categoryId?: bigint } }) => {
        if (where.serialNumber !== undefined) return options.serialTaken ? { id: 55n } : null;
        if (where.categoryId !== undefined) return options.categoryHoldsAssets ? { id: 90n } : null;
        return asset;
      }),
      findFirstOrThrow: vi.fn(),
      findMany: vi.fn().mockResolvedValue(asset ? [asset] : []),
      count: vi.fn().mockResolvedValue(asset ? 1 : 0),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => assetRow({ ...data, id: 91n, version: 0 })),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    fixedAssetDepreciationLine: {
      count: vi.fn().mockResolvedValue(options.liveDepreciation ?? 0),
    },
    fixedAssetMaintenanceRecord: {
      count: vi.fn().mockResolvedValue(0),
    },
    auditLog: { create: audit },
    organizationAuditLog: { create: vi.fn() },
  };
  const prisma = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
  const locks = {
    lockPostingAccount: vi.fn(async (_tx: unknown, companyId: bigint, accountId: bigint) =>
      Object.values(accounts).some((account) => account.id === accountId)
        ? { eligible: true as const, accountId, companyId }
        : { eligible: false as const, reason: "NOT_FOUND" as const }),
  };
  const accountQueries = {
    findById: vi.fn(async (_tx: unknown, _companyId: bigint, accountId: bigint) =>
      Object.values(accounts).find((account) => account.id === accountId) ?? null),
    findByCode: vi.fn(),
  };
  const service = new FixedAssetService(prisma as never, locks, accountQueries);
  return { service, tx, audit, locks };
}

describe("fixed-asset categories (ADR-037)", () => {
  it("creates a category after locking its accounts in id order", async () => {
    const { service, tx, locks, audit } = setup();

    const created = await service.createCategory(context, {
      nameAr: " أجهزة حاسب ",
      assetAccountId: 1210n,
      accumulatedDepreciationAccountId: 1291n,
      depreciationExpenseAccountId: 5410n,
      usefulLifeMonths: 48,
    });

    expect(locks.lockPostingAccount.mock.calls.map(([, , id]) => id)).toEqual([1210n, 1291n, 5410n]);
    expect(tx.fixedAssetCategory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ companyId: 7n, code: "FA-000007", nameAr: "أجهزة حاسب", assetAccountId: 1210n }),
    }));
    expect(FixedAssetService.categoryJson(created as never)).toMatchObject({ assetAccount: { code: "1210" }, usefulLifeMonths: 48 });
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "FIXED_ASSET_CATEGORY_CREATED", entityType: "FIXED_ASSET_CATEGORY" }) });
  });

  it("refuses an account whose class does not fit its role", async () => {
    const { service, tx } = setup();

    await expect(service.createCategory(context, { nameAr: "مركبات", assetAccountId: 4100n }))
      .rejects.toMatchObject({ reason: "INVALID_ACCOUNT" });
    await expect(service.createCategory(context, { nameAr: "مركبات", assetAccountId: 1210n, depreciationExpenseAccountId: 1291n }))
      .rejects.toMatchObject({ reason: "INVALID_ACCOUNT" });
    await expect(service.createCategory(context, { nameAr: "مركبات", assetAccountId: 1210n, accumulatedDepreciationAccountId: 1210n }))
      .rejects.toMatchObject({ reason: "INVALID_ACCOUNT" });
    await expect(service.createCategory(context, { nameAr: "مركبات", assetAccountId: 1n }))
      .rejects.toMatchObject({ reason: "INVALID_ACCOUNT" });
    expect(tx.fixedAssetCategory.create).not.toHaveBeenCalled();
  });

  it("keeps the asset account of a category that already holds assets", async () => {
    const { service, tx } = setup({ categoryHoldsAssets: true });

    await expect(service.updateCategory(context, 11n, { version: 0, assetAccountId: 1291n }))
      .rejects.toMatchObject({ reason: "CATEGORY_IN_USE" });
    expect(tx.fixedAssetCategory.updateMany).not.toHaveBeenCalled();
  });

  it("renames a category without touching its accounts and records what changed", async () => {
    const { service, tx, locks, audit } = setup();

    await service.updateCategory(context, 11n, { version: 0, nameAr: "حواسب" });

    expect(locks.lockPostingAccount).not.toHaveBeenCalled();
    expect(tx.fixedAssetCategory.updateMany).toHaveBeenCalledWith({
      where: { id: 11n, companyId: 7n, version: 0 },
      data: { nameAr: "حواسب", version: { increment: 1 } },
    });
    expect(audit.mock.calls[0]![0].data.details).toMatchObject({ fromVersion: 0, toVersion: 1 });
  });

  it("rejects a stale category version", async () => {
    const { service } = setup();
    await expect(service.updateCategory(context, 11n, { version: 4, nameAr: "حواسب" }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
  });
});

describe("fixed-asset cards (ADR-037)", () => {
  const input = {
    categoryId: 11n,
    nameAr: "حاسب محمول",
    serialNumber: " SN-9 ",
    acquisitionDate: "2026-03-01",
    acquisitionCost: "4500.0000",
  };

  it("files a new asset under the head office when no branch is given", async () => {
    const { service, tx, audit } = setup();

    const created = await service.create(context, input);

    expect(tx.fixedAsset.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        branchId: 1n,
        categoryId: 11n,
        serialNumber: "SN-9",
        acquisitionDate: new Date("2026-03-01T00:00:00.000Z"),
        status: "IN_USE",
      }),
    }));
    expect(FixedAssetService.json(created as never)).toMatchObject({
      acquisitionDate: "2026-03-01",
      acquisitionCost: "4500.0000",
      branch: { code: "BR-000001" },
    });
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "FIXED_ASSET_CREATED", entityType: "FIXED_ASSET" }) });
  });

  it("catches a duplicate manufacturer serial before saving", async () => {
    const { service, tx } = setup({ serialTaken: true });
    await expect(service.create(context, input)).rejects.toMatchObject({ reason: "DUPLICATE_SERIAL" });
    expect(tx.fixedAsset.create).not.toHaveBeenCalled();
  });

  it("refuses an inactive category, an inactive branch and a future date", async () => {
    await expect(setup({ category: { isActive: false } }).service.create(context, input))
      .rejects.toMatchObject({ reason: "CATEGORY_INACTIVE" });
    await expect(setup().service.create(context, { ...input, branchId: 99n }))
      .rejects.toMatchObject({ reason: "BRANCH_INACTIVE" });
    await expect(setup().service.create(context, { ...input, acquisitionDate: "2999-01-01" }))
      .rejects.toMatchObject({ reason: "INVALID_ACQUISITION_DATE" });
  });

  it("refuses a branch the user may not work in", async () => {
    const { service } = setup({ scope: [4n] });
    await expect(service.create(context, { ...input, branchId: 5n })).rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
  });

  it("lists only the branches the user may work in", async () => {
    const { service, tx } = setup({ scope: [4n, 5n] });

    await service.list(context, { page: 1, pageSize: 25, branchId: 6n });
    await service.list(context, { page: 1, pageSize: 25 });

    expect(tx.fixedAsset.findMany.mock.calls[0]![0].where).toMatchObject({ companyId: 7n, branchId: { in: [] } });
    expect(tx.fixedAsset.findMany.mock.calls[1]![0].where).toMatchObject({ companyId: 7n, branchId: { in: [4n, 5n] } });
  });

  it("moves an asset to another branch and custodian and records both changes", async () => {
    const { service, tx, audit } = setup();
    tx.fixedAsset.findFirstOrThrow.mockResolvedValue(assetRow({ branchId: 5n, custodianName: "سارة", version: 3 }));

    await service.update(context, 90n, { version: 2, branchId: 5n, custodianName: "سارة" });

    expect(tx.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, version: 2, status: { notIn: ["VOIDED", "DISPOSED"] } },
      data: expect.objectContaining({ branchId: 5n, custodianName: "سارة", version: { increment: 1 } }),
    });
    expect(audit.mock.calls[0]![0].data.details).toEqual({
      fromVersion: 2,
      toVersion: 3,
      changes: {
        branchId: { from: "1", to: "5" },
        custodianName: { from: "محمد", to: "سارة" },
      },
    });
  });

  it("does not change a voided card", async () => {
    const { service, tx } = setup({ asset: { status: "VOIDED", voidReason: "إدخال مكرر" } });
    await expect(service.update(context, 90n, { version: 2, location: "المستودع" }))
      .rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    await expect(service.void(context, 90n, { version: 2, reason: "مرة أخرى" }))
      .rejects.toMatchObject({ reason: "ASSET_VOIDED" });
    expect(tx.fixedAsset.updateMany).not.toHaveBeenCalled();
  });

  it("voids a card entered by mistake with its reason", async () => {
    const { service, tx, audit } = setup();
    tx.fixedAsset.findFirstOrThrow.mockResolvedValue(assetRow({ status: "VOIDED", voidReason: "إدخال مكرر", version: 3 }));

    const voided = await service.void(context, 90n, { version: 2, reason: " إدخال مكرر " });

    expect(tx.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, version: 2, status: { notIn: ["VOIDED", "DISPOSED"] } },
      data: { status: "VOIDED", voidReason: "إدخال مكرر", activePurchaseInvoiceLineId: null, version: { increment: 1 } },
    });
    expect(FixedAssetService.json(voided as never)).toMatchObject({ status: "VOIDED", voidReason: "إدخال مكرر" });
    expect(audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "FIXED_ASSET_VOIDED" }) });
  });

  it("refuses to void a card with live depreciation (ADR-046)", async () => {
    const { service, tx } = setup({ liveDepreciation: 1 });
    await expect(service.void(context, 90n, { version: 2, reason: "إدخال مكرر" })).rejects.toMatchObject({ reason: "DEPRECIATION_POSTED" });
    expect(tx.fixedAsset.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a residual value above the cost or opening depreciation above what can be depreciated (ADR-046)", async () => {
    const { service } = setup();
    await expect(service.update(context, 90n, { version: 2, residualValue: "5000.0000" })).rejects.toMatchObject({ reason: "INVALID_DEPRECIATION_VALUES" });
    await expect(service.update(context, 90n, { version: 2, residualValue: "500.0000", openingAccumulatedDepreciation: "4100.0000" }))
      .rejects.toMatchObject({ reason: "INVALID_DEPRECIATION_VALUES" });
    await expect(service.update(context, 90n, { version: 2, usefulLifeMonths: 0 })).rejects.toMatchObject({ reason: "INVALID_DEPRECIATION_VALUES" });
  });

  it("hides an asset of another company and refuses a stale version", async () => {
    await expect(setup({ asset: null }).service.get(context, 90n)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(setup().service.update(context, 90n, { version: 9, location: "x" })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
  });
});

describe("fixed-asset helpers", () => {
  it("allows today in every time zone but not a later day", () => {
    const now = new Date("2026-12-17T20:00:00.000Z");
    expect(acquisitionDateIsAllowed("2026-12-18", now)).toBe(true);
    expect(acquisitionDateIsAllowed("2026-12-19", now)).toBe(false);
    expect(acquisitionDateIsAllowed("1899-12-31", now)).toBe(false);
  });

  it("lists only the fields that changed", () => {
    expect(changesBetween({ a: "1", b: null, c: 2 }, { a: "1", b: "x", c: 3 })).toEqual({
      b: { from: null, to: "x" },
      c: { from: 2, to: 3 },
    });
  });

  it("reports category account mappings as current account usage", async () => {
    const count = vi.fn().mockResolvedValue(2);
    await expect(new FixedAssetAccountUsageQueryAdapter().queryAccountUsage({ fixedAssetCategory: { count } } as never, 7n, 1210n))
      .resolves.toEqual([{ category: "FIXED_ASSET_CATEGORY_ACCOUNT", count: 2, hasImmutableHistory: false }]);
    expect(count).toHaveBeenCalledWith({
      where: {
        companyId: 7n,
        OR: [{ assetAccountId: 1210n }, { accumulatedDepreciationAccountId: 1210n }, { depreciationExpenseAccountId: 1210n }],
      },
    });
  });
});
