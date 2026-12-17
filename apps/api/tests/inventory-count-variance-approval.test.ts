import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { ApprovalSubjectError } from "../src/approvals/approval-subject-port.js";
import type { AuthService } from "../src/auth/auth-service.js";
import {
  settlementApprovalRefusal,
  varianceNeedsApproval,
  varianceSnapshotHash,
  varianceValueBase,
  type VarianceLine,
} from "../src/inventory/inventory-count/count-variance-approval.js";
import { InventoryCountService } from "../src/inventory/inventory-count/inventory-count-service.js";
import { StockCountApprovalAdapter } from "../src/inventory/inventory-count/stock-count-approval-adapter.js";
import { createInventoryMovementRouter } from "../src/inventory/inventory-movement-router.js";
import {
  InventoryMovementError,
  InventoryMovementService,
  type InventoryMovementErrorReason,
} from "../src/inventory/inventory-movement-service.js";

const D = (value: string | number) => new Prisma.Decimal(value);
const line = (item: number, counted: string, variance: string, cost: string): VarianceLine => ({
  inventoryItemId: BigInt(item),
  countedQuantity: D(counted),
  variance: D(variance),
  unitCostBase: D(cost),
});
const context = { companyId: 7n, userId: 11n };

describe("ADR-042 variance value and fingerprint", () => {
  it("adds surpluses and shortages as absolute values so they never cancel out", () => {
    expect(varianceValueBase([line(1, "12", "2", "10"), line(2, "3", "-2", "10")]).toFixed(4)).toBe("40.0000");
    expect(varianceValueBase([line(1, "1", "0.333333", "1.00005")]).toFixed(4)).toBe("0.3333");
    expect(varianceValueBase([]).toFixed(4)).toBe("0.0000");
  });

  it("fingerprints the same variances the same way in any line order, and differently when anything moves", () => {
    const lines = [line(2, "3", "-2", "10"), line(1, "12", "2", "10")];
    const hash = varianceSnapshotHash(90n, lines);
    expect(hash).toHaveLength(32);
    expect(varianceSnapshotHash(90n, [...lines].reverse()).equals(hash)).toBe(true);
    expect(varianceSnapshotHash(91n, lines).equals(hash)).toBe(false);
    expect(varianceSnapshotHash(90n, [line(2, "4", "-1", "10"), line(1, "12", "2", "10")]).equals(hash)).toBe(false);
    expect(varianceSnapshotHash(90n, [line(2, "3", "-2", "11"), line(1, "12", "2", "10")]).equals(hash)).toBe(false);
  });

  it("needs approval only when the control is on and the value is above the threshold", () => {
    expect(varianceNeedsApproval(null, D("1000000"))).toBe(false);
    expect(varianceNeedsApproval(D("500"), D("500"))).toBe(false);
    expect(varianceNeedsApproval(D("500"), D("500.0001"))).toBe(true);
  });
});

describe("ADR-042 settlement guard", () => {
  const pinned = varianceSnapshotHash(90n, [line(1, "12", "2", "10")]);
  const facts = {
    threshold: D("100"),
    settlementValueBase: D("150"),
    approvalSnapshotHashSha256: new Uint8Array(pinned),
    approvalVarianceValueBase: D("150"),
    currentSnapshotHash: pinned,
  };

  it("lets a settlement at or under the threshold through without an approval", () => {
    expect(settlementApprovalRefusal({ ...facts, settlementValueBase: D("100"), approvalSnapshotHashSha256: null, approvalVarianceValueBase: null })).toBeNull();
    expect(settlementApprovalRefusal({ ...facts, threshold: null, approvalSnapshotHashSha256: null, approvalVarianceValueBase: null })).toBeNull();
  });

  it("refuses a settlement above the threshold that has no engine approval", () => {
    expect(settlementApprovalRefusal({ ...facts, approvalSnapshotHashSha256: null, approvalVarianceValueBase: null })).toBe("VARIANCE_APPROVAL_REQUIRED");
  });

  it("refuses when the variances changed after approval was requested", () => {
    expect(settlementApprovalRefusal({ ...facts, currentSnapshotHash: varianceSnapshotHash(90n, [line(1, "13", "3", "10")]) }))
      .toBe("VARIANCE_CHANGED_SINCE_APPROVAL");
  });

  it("refuses settlement costs that push the value above both the threshold and the approved value", () => {
    expect(settlementApprovalRefusal(facts)).toBeNull();
    expect(settlementApprovalRefusal({ ...facts, settlementValueBase: D("150.0001") })).toBe("VARIANCE_APPROVAL_REQUIRED");
  });
});

const varianceFixture = (overrides: Record<string, unknown> = {}) => {
  const hash = varianceSnapshotHash(90n, [line(1, "12", "2", "300")]);
  const session = { id: 90n, status: "SUBMITTED", version: 3, approvalSnapshotHashSha256: null as Uint8Array | null, approvalVarianceValueBase: null as Prisma.Decimal | null, ...overrides };
  return { session, valueBase: D("600"), snapshotHash: hash, threshold: D("500") as Prisma.Decimal | null };
};

const movementService = (variance: ReturnType<typeof varianceFixture>, tx: Record<string, unknown>) => {
  const service = Object.create(InventoryMovementService.prototype) as InventoryMovementService;
  Object.assign(service, { countVariance: vi.fn().mockResolvedValue(variance) });
  const client = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 90n }]),
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    ...tx,
  };
  return { service, client };
};

describe("ADR-042 approval port on the inventory service", () => {
  it("pins the submitted variances and their value without changing the session status", async () => {
    const variance = varianceFixture();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const { service, client } = movementService(variance, { stockCountSession: { updateMany } });
    const reference = await service.requestCountApprovalInTransaction(client as never, context, 90n, 3);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, status: "SUBMITTED", version: 3 },
      data: { approvalSnapshotHashSha256: Uint8Array.from(variance.snapshotHash), approvalVarianceValueBase: D("600"), version: { increment: 1 } },
    });
    expect(reference).toEqual({ subjectId: "90", subjectVersion: 4, subjectSnapshotHashSha256: variance.snapshotHash });
    expect(client.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "STOCK_COUNT_VARIANCE_APPROVAL_REQUESTED", companyId: 7n }) });
  });

  it.each([
    ["a stale version", varianceFixture({ version: 2 }), "VERSION_CONFLICT"],
    ["a draft", varianceFixture({ status: "DRAFT" }), "INVALID_STATE"],
    ["a request already pending", varianceFixture({ approvalSnapshotHashSha256: new Uint8Array(32) }), "INVALID_STATE"],
    ["variances at or under the threshold", { ...varianceFixture(), valueBase: D("500") }, "NO_VARIANCE_APPROVAL_NEEDED"],
    ["a company with the control off", { ...varianceFixture(), threshold: null }, "NO_VARIANCE_APPROVAL_NEEDED"],
  ] as const)("refuses to request approval for %s", async (_label, variance, reason) => {
    const { service, client } = movementService(variance, { stockCountSession: { updateMany: vi.fn() } });
    await expect(service.requestCountApprovalInTransaction(client as never, context, 90n, 3)).rejects.toMatchObject({ reason });
  });

  it("approves with the approver's own name only when the variances still match the pinned fingerprint", async () => {
    const pinnedVariance = varianceFixture({ version: 4 });
    pinnedVariance.session.approvalSnapshotHashSha256 = Uint8Array.from(pinnedVariance.snapshotHash);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const { service, client } = movementService(pinnedVariance, {
      stockCountSession: { updateMany },
      user: { findUnique: vi.fn().mockResolvedValue({ displayName: "مدير المستودعات" }) },
    });
    await service.approveCountInTransaction(client as never, context, { subjectId: "90", subjectVersion: 4, subjectSnapshotHashSha256: pinnedVariance.snapshotHash });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 90n, companyId: 7n, status: "SUBMITTED", version: 4 },
      data: expect.objectContaining({ status: "APPROVED", approvedById: 11n, approvedByName: "مدير المستودعات" }),
    }));

    const moved = { ...pinnedVariance, snapshotHash: varianceSnapshotHash(90n, [line(1, "13", "3", "300")]) };
    const changed = movementService(moved, { stockCountSession: { updateMany: vi.fn() }, user: { findUnique: vi.fn() } });
    await expect(changed.service.approveCountInTransaction(changed.client as never, context, {
      subjectId: "90", subjectVersion: 4, subjectSnapshotHashSha256: pinnedVariance.snapshotHash,
    })).rejects.toMatchObject({ reason: "VARIANCE_CHANGED_SINCE_APPROVAL" });
  });

  it("sends a rejected count back to draft and clears the pinned fingerprint", async () => {
    const hash = new Uint8Array(32).fill(7);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const { service, client } = movementService(varianceFixture(), { stockCountSession: {
      findFirst: vi.fn().mockResolvedValue({ status: "SUBMITTED", version: 4, approvalSnapshotHashSha256: hash }),
      updateMany,
    } });
    await service.rejectCountInTransaction(client as never, context, { subjectId: "90", subjectVersion: 4, subjectSnapshotHashSha256: hash, reason: "أعد عدّ الرف 12" });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "DRAFT", approvalSnapshotHashSha256: null, approvalVarianceValueBase: null }),
    }));
    expect(client.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "STOCK_COUNT_VARIANCE_REJECTED", details: { reason: "أعد عدّ الرف 12" } }) });
  });

  it("keeps the committee approval by name for small variances and refuses it above the threshold or while pending", async () => {
    const gate = (variance: ReturnType<typeof varianceFixture>) => {
      const { service, client } = movementService(variance, {});
      return (service as unknown as { assertCommitteeMayApprove: (tx: unknown, companyId: bigint, sessionId: bigint) => Promise<void> })
        .assertCommitteeMayApprove(client, 7n, 90n);
    };
    await expect(gate({ ...varianceFixture(), valueBase: D("499") })).resolves.toBeUndefined();
    await expect(gate(varianceFixture())).rejects.toMatchObject({ reason: "VARIANCE_APPROVAL_REQUIRED" });
    await expect(gate(varianceFixture({ approvalSnapshotHashSha256: new Uint8Array(32) }))).rejects.toMatchObject({ reason: "APPROVAL_PENDING" });
  });
});

describe("ADR-042 approval subject adapter", () => {
  it.each([
    ["NOT_FOUND", "SUBJECT_NOT_FOUND"],
    ["VERSION_CONFLICT", "SUBJECT_VERSION_CONFLICT"],
    ["INVALID_STATE", "SUBJECT_INVALID_STATE"],
    ["NO_VARIANCE_APPROVAL_NEEDED", "SUBJECT_NOT_READY"],
    ["VARIANCE_CHANGED_SINCE_APPROVAL", "SUBJECT_CHANGED"],
  ] as const)("translates %s to %s", async (reason, translated) => {
    const inventory = { requestCountApprovalInTransaction: vi.fn().mockRejectedValue(new InventoryMovementError(reason as InventoryMovementErrorReason)) };
    const adapter = new StockCountApprovalAdapter(inventory as never);
    await expect(adapter.request({} as never, context, { subjectId: "90", expectedVersion: 3 })).rejects.toEqual(new ApprovalSubjectError(translated));
    expect(inventory.requestCountApprovalInTransaction).toHaveBeenCalledWith({}, context, 90n, 3);
  });

  it("treats an id that is not a positive integer as a missing subject", async () => {
    const inventory = { requestCountApprovalInTransaction: vi.fn() };
    const adapter = new StockCountApprovalAdapter(inventory as never);
    await expect(adapter.request({} as never, context, { subjectId: "db98e719-b9f2-443a-adb2-58ae58128c38", expectedVersion: 0 }))
      .rejects.toEqual(new ApprovalSubjectError("SUBJECT_NOT_FOUND"));
    expect(inventory.requestCountApprovalInTransaction).not.toHaveBeenCalled();
  });
});

describe("ADR-042 count settings", () => {
  const settingsService = (current: { version: number; varianceApprovalThresholdBase: Prisma.Decimal | null } | null) => {
    const tx = {
      inventoryCountSettings: {
        findFirst: vi.fn()
          .mockResolvedValueOnce(current)
          .mockResolvedValueOnce({ varianceApprovalThresholdBase: D("2500"), version: (current?.version ?? 0) + 1, updatedAt: new Date("2026-12-17T10:00:00Z") }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const service = Object.create(InventoryCountService.prototype) as InventoryCountService;
    Object.assign(service, { transactions: { execute: async (_options: unknown, work: (value: unknown) => unknown) => work(tx) } });
    return { service, tx };
  };

  it("creates the company's threshold on first save and audits the change", async () => {
    const { service, tx } = settingsService(null);
    const saved = await service.updateSettings(context, { expectedVersion: 0, varianceApprovalThresholdBase: "2500" });
    expect(tx.inventoryCountSettings.create).toHaveBeenCalledWith({ data: { companyId: 7n, varianceApprovalThresholdBase: D("2500"), recountVarianceQuantity: null, updatedById: 11n, version: 1 } });
    expect(saved).toMatchObject({ varianceApprovalThresholdBase: "2500.0000", version: 1 });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "INVENTORY_COUNT_SETTINGS_UPDATED", details: { previousThresholdBase: null, thresholdBase: "2500.0000", previousRecountVarianceQuantity: null, recountVarianceQuantity: null } }) });
  });

  it("refuses a stale version and a threshold that is not a positive amount", async () => {
    await expect(settingsService({ version: 2, varianceApprovalThresholdBase: null }).service.updateSettings(context, { expectedVersion: 1, varianceApprovalThresholdBase: null }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    for (const value of ["0", "-5", "1.12345", "abc", "1e5"]) {
      await expect(settingsService(null).service.updateSettings(context, { expectedVersion: 0, varianceApprovalThresholdBase: value }))
        .rejects.toMatchObject({ reason: "INVALID_THRESHOLD" });
    }
  });
});

describe("ADR-042 routes", () => {
  const fixture = () => {
    const authorize = vi.fn().mockResolvedValue(context);
    const inventoryCount = {
      getSettings: vi.fn().mockResolvedValue({ varianceApprovalThresholdBase: null, version: 0, updatedAt: null }),
      updateSettings: vi.fn().mockResolvedValue({ varianceApprovalThresholdBase: "2500.0000", version: 1, updatedAt: "2026-12-17T10:00:00.000Z" }),
      approve: vi.fn().mockRejectedValue(new InventoryMovementError("APPROVAL_PENDING")),
    };
    const countVarianceApproval = vi.fn().mockResolvedValue({
      sessionId: "90", thresholdBase: "500.0000", varianceValueBase: "600.0000", approvalRequired: true,
      pending: false, approvedThroughEngine: false, approvedVarianceValueBase: null,
    });
    const app = express();
    app.use(express.json());
    app.use(createInventoryMovementRouter({ authorize } as unknown as AuthService, { inventoryCount, countVarianceApproval } as unknown as InventoryMovementService));
    app.use(((error, _request, response, _next) => { response.status(500).json({ error: String(error) }); }) satisfies ErrorRequestHandler);
    return { app, authorize, inventoryCount, countVarianceApproval };
  };

  it("shows the variance value against the threshold to count managers", async () => {
    const { app, authorize, countVarianceApproval } = fixture();
    const response = await request(app).get("/inventory-count-sessions/90/variance-approval").set("Cookie", "sid=fixture");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ approvalRequired: true, varianceValueBase: "600.0000" });
    expect(countVarianceApproval).toHaveBeenCalledWith(context, 90n);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "inventory_counts.manage", requireCsrf: false }));
  });

  it("lets only accounting-defaults managers change the threshold, with CSRF", async () => {
    const { app, authorize, inventoryCount } = fixture();
    const response = await request(app).put("/inventory-count-settings").set("Cookie", "sid=fixture").send({ expectedVersion: 0, varianceApprovalThresholdBase: "2500" });
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "accounting_defaults.manage", requireCsrf: true }));
    expect(inventoryCount.updateSettings).toHaveBeenCalledWith(context, { expectedVersion: 0, varianceApprovalThresholdBase: "2500" });
    const invalid = await request(app).put("/inventory-count-settings").set("Cookie", "sid=fixture").send({ expectedVersion: 0, varianceApprovalThresholdBase: "-1" });
    expect(invalid.status).toBe(400);
  });

  it("answers a committee approval of a pending count with a conflict", async () => {
    const { app } = fixture();
    const response = await request(app).post("/inventory-count-sessions/90/approve").set("Cookie", "sid=fixture").send({ expectedVersion: 4, approverName: "لجنة الجرد" });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ reason: "APPROVAL_PENDING" });
  });
});
