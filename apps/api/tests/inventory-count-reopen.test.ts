import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { AuthService } from "../src/auth/auth-service.js";
import { InventoryCountError, InventoryCountService } from "../src/inventory/inventory-count/inventory-count-service.js";
import { createInventoryMovementRouter } from "../src/inventory/inventory-movement-router.js";
import type { InventoryMovementService } from "../src/inventory/inventory-movement-service.js";

const context = { companyId: 7n, userId: 11n };

type Stored = {
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "SETTLED";
  version: number;
  approvedByName: string | null;
  approvedAt: Date | null;
  approvalSnapshotHashSha256: Uint8Array | null;
  approvalVarianceValueBase: Prisma.Decimal | null;
};

const reopenedRow = {
  id: 90n, warehouseId: 3n, countDate: new Date("2026-12-10T00:00:00Z"), snapshotAt: new Date("2026-12-10T06:00:00Z"),
  status: "DRAFT", version: 5, lastReceiptMovementId: null, lastReceiptMovementNumber: null, lastIssueMovementId: null,
  lastIssueMovementNumber: null, submittedAt: null, approvedAt: null, approvedByName: null, settlementDate: null,
  surplusMovementId: null, shortageMovementId: null, settledAt: null, approvalVarianceValueBase: null, approvalSnapshotHashSha256: null,
};

const reopenService = (stored: Stored | null, updatedCount = 1) => {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    stockCountSession: {
      findFirst: vi.fn().mockResolvedValueOnce(stored).mockResolvedValueOnce(reopenedRow),
      updateMany: vi.fn().mockResolvedValue({ count: updatedCount }),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
  const service = Object.create(InventoryCountService.prototype) as InventoryCountService;
  Object.assign(service, { transactions: { execute: async (_options: unknown, work: (value: unknown) => unknown) => work(tx) } });
  return { service, tx };
};

const approved: Stored = {
  status: "APPROVED", version: 4, approvedByName: "لجنة الجرد", approvedAt: new Date("2026-12-15T09:00:00Z"),
  approvalSnapshotHashSha256: new Uint8Array(32).fill(1), approvalVarianceValueBase: new Prisma.Decimal("750"),
};

describe("ADR-043 reopening a count session", () => {
  it("takes an approved, unsettled count back to DRAFT and clears every sign-off", async () => {
    const { service, tx } = reopenService(approved);
    const result = await service.reopen(context, 90n, 4, "  خطأ في عدّ الرف 12  ");
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.stockCountSession.updateMany).toHaveBeenCalledWith({
      where: { id: 90n, companyId: 7n, version: 4, status: "APPROVED" },
      data: {
        status: "DRAFT", submittedById: null, submittedAt: null, approvedById: null, approvedByName: null, approvedAt: null,
        approvalSnapshotHashSha256: null, approvalVarianceValueBase: null, version: { increment: 1 },
      },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "STOCK_COUNT_REOPENED",
      entityType: "STOCK_COUNT_SESSION",
      entityId: "90",
      details: {
        previousStatus: "APPROVED", previousVersion: 4, reason: "خطأ في عدّ الرف 12",
        previousApproverName: "لجنة الجرد", previousApprovedAt: "2026-12-15T09:00:00.000Z",
        approvedThroughEngine: true, approvedVarianceValueBase: "750.0000",
      },
    }) });
    expect(result).toMatchObject({ id: "90", status: "DRAFT", version: 5, varianceApproval: null, approvedByName: null });
  });

  it("takes a submitted count with no engine request back to DRAFT", async () => {
    const { service, tx } = reopenService({ ...approved, status: "SUBMITTED", approvedByName: null, approvedAt: null, approvalSnapshotHashSha256: null, approvalVarianceValueBase: null });
    await service.reopen(context, 90n, 4, "نقص في الإدخال");
    expect(tx.stockCountSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: "SUBMITTED" }) }));
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ details: expect.objectContaining({ previousStatus: "SUBMITTED", approvedThroughEngine: false }) }) });
  });

  it("refuses a submitted count that the approval engine still holds", async () => {
    const { service, tx } = reopenService({ ...approved, status: "SUBMITTED", approvedByName: null, approvedAt: null });
    await expect(service.reopen(context, 90n, 4, "سبب")).rejects.toMatchObject({ reason: "APPROVAL_PENDING" });
    expect(tx.stockCountSession.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("keeps settled and draft counts as they are", async () => {
    for (const status of ["SETTLED", "DRAFT"] as const) {
      const { service, tx } = reopenService({ ...approved, status });
      await expect(service.reopen(context, 90n, 4, "سبب")).rejects.toMatchObject({ reason: "INVALID_STATE" });
      expect(tx.stockCountSession.updateMany).not.toHaveBeenCalled();
    }
  });

  it("refuses a missing session, a stale version, a lost race and an empty reason", async () => {
    await expect(reopenService(null).service.reopen(context, 90n, 4, "سبب")).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(reopenService(approved).service.reopen(context, 90n, 3, "سبب")).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await expect(reopenService(approved, 0).service.reopen(context, 90n, 4, "سبب")).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    const { service, tx } = reopenService(approved);
    await expect(service.reopen(context, 90n, 4, "   ")).rejects.toMatchObject({ reason: "INVALID_REOPEN_REASON" });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("ADR-043 reopen route", () => {
  const fixture = (reopen = vi.fn().mockResolvedValue({ id: "90", status: "DRAFT", version: 5 })) => {
    const authorize = vi.fn().mockResolvedValue(context);
    const app = express();
    app.use(express.json());
    app.use(createInventoryMovementRouter({ authorize } as unknown as AuthService, { inventoryCount: { reopen } } as unknown as InventoryMovementService));
    app.use(((error, _request, response, _next) => { response.status(500).json({ error: String(error) }); }) satisfies ErrorRequestHandler);
    return { app, authorize, reopen };
  };

  it("lets count managers reopen with CSRF and a reason", async () => {
    const { app, authorize, reopen } = fixture();
    const response = await request(app).post("/inventory-count-sessions/90/reopen").set("Cookie", "sid=fixture").send({ expectedVersion: 4, reason: "تصحيح" });
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "inventory_counts.manage", requireCsrf: true }));
    expect(reopen).toHaveBeenCalledWith(context, 90n, 4, "تصحيح");
  });

  it("rejects a body without a reason before it reaches the service", async () => {
    const { app, reopen } = fixture();
    for (const body of [{ expectedVersion: 4 }, { expectedVersion: 4, reason: "" }, { expectedVersion: 4, reason: "x".repeat(501) }]) {
      expect((await request(app).post("/inventory-count-sessions/90/reopen").set("Cookie", "sid=fixture").send(body)).status).toBe(400);
    }
    expect(reopen).not.toHaveBeenCalled();
  });

  it("answers a pending engine request with a conflict", async () => {
    const { app } = fixture(vi.fn().mockRejectedValue(new InventoryCountError("APPROVAL_PENDING")));
    const response = await request(app).post("/inventory-count-sessions/90/reopen").set("Cookie", "sid=fixture").send({ expectedVersion: 4, reason: "تصحيح" });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ reason: "APPROVAL_PENDING" });
  });
});
