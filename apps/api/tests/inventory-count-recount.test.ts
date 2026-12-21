import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { AuthService } from "../src/auth/auth-service.js";
import {
  lineAwaitsRecount,
  lineNeedsRecount,
  parseRecountThreshold,
  pendingRecountSql,
  recountConfirmsLine,
} from "../src/inventory/inventory-count/count-recount.js";
import { InventoryCountError, InventoryCountService } from "../src/inventory/inventory-count/inventory-count-service.js";
import { createInventoryMovementRouter } from "../src/inventory/inventory-movement-router.js";
import type { InventoryMovementService } from "../src/inventory/inventory-movement-service.js";

const D = (value: string) => new Prisma.Decimal(value);
const context = { companyId: 7n, userId: 11n };

const line = (overrides: Partial<{
  countedQuantity: Prisma.Decimal | null; varianceQuantity: Prisma.Decimal | null; countedById: bigint | null;
  recountQuantity: Prisma.Decimal | null; recountById: bigint | null;
}> = {}) => ({
  countedQuantity: D("40"), varianceQuantity: D("-60"), countedById: 21n, recountQuantity: null, recountById: null, ...overrides,
});

describe("ADR-044 recount rule", () => {
  it("asks for a recount only above a set threshold, in either direction", () => {
    expect(lineNeedsRecount(null, line())).toBe(false);
    expect(lineNeedsRecount(D("50"), line())).toBe(true);
    expect(lineNeedsRecount(D("50"), line({ varianceQuantity: D("60") }))).toBe(true);
    expect(lineNeedsRecount(D("60"), line())).toBe(false);
    expect(lineNeedsRecount(D("50"), line({ varianceQuantity: null }))).toBe(false);
  });

  it("lets only an equal recount by another person confirm the line", () => {
    expect(recountConfirmsLine(line({ recountQuantity: D("40"), recountById: 22n }))).toBe(true);
    expect(recountConfirmsLine(line({ recountQuantity: D("40.000000"), recountById: 22n }))).toBe(true);
    expect(recountConfirmsLine(line({ recountQuantity: D("41"), recountById: 22n }))).toBe(false);
    expect(recountConfirmsLine(line({ recountQuantity: D("40"), recountById: 21n }))).toBe(false);
    expect(recountConfirmsLine(line({ recountQuantity: D("40"), recountById: null }))).toBe(false);
    // The counter edited the line after the recount: the old recount no longer matches.
    expect(recountConfirmsLine(line({ countedQuantity: D("45"), recountQuantity: D("40"), recountById: 22n }))).toBe(false);
    expect(lineAwaitsRecount(D("50"), line({ recountQuantity: D("40"), recountById: 22n }))).toBe(false);
    expect(lineAwaitsRecount(D("50"), line({ recountQuantity: D("39"), recountById: 22n }))).toBe(true);
    expect(lineAwaitsRecount(null, line())).toBe(false);
  });

  it("counts the same rule in SQL, null-safe on the counter", () => {
    const sql = pendingRecountSql(7n, 90n, D("50"));
    expect(sql.sql).toContain("ABS(variance_quantity) >");
    expect(sql.sql).toContain("NOT (recount_by_id <=> counted_by_id)");
    expect(sql.values).toEqual([7n, 90n, "50.000000"]);
  });

  it("reads a threshold as a positive quantity or nothing", () => {
    expect(parseRecountThreshold(null)).toBeNull();
    expect(parseRecountThreshold("25")).toEqual(D("25"));
    expect(parseRecountThreshold("0.5")).toEqual(D("0.5"));
    for (const value of ["0", "-5", "1.1234567", "abc", "1e5", ""]) expect(parseRecountThreshold(value)).toBe("INVALID");
  });
});

type StoredLine = { countedQuantity: Prisma.Decimal | null; countedById: bigint | null; recountQuantity: Prisma.Decimal | null };

const recountService = (options: {
  status?: "DRAFT" | "SUBMITTED" | null;
  line?: StoredLine | null;
  threshold?: Prisma.Decimal | null;
} = {}) => {
  const storedLine = options.line === undefined ? { countedQuantity: D("40"), countedById: 21n, recountQuantity: null } : options.line;
  const status = options.status === undefined ? "DRAFT" : options.status;
  const threshold = options.threshold === undefined ? D("50") : options.threshold;
  const tx = {
    $queryRaw: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ pending: 0n }]),
    stockCountSession: { findFirst: vi.fn().mockResolvedValue(status ? { status } : null) },
    stockCountLine: {
      findFirst: vi.fn().mockResolvedValue(storedLine),
      update: vi.fn().mockResolvedValue({}),
      findFirstOrThrow: vi.fn().mockImplementation(async () => {
        const data = tx.stockCountLine.update.mock.calls[0]?.[0]?.data as Record<string, unknown> | undefined;
        return {
          countedQuantity: storedLine?.countedQuantity ?? null, varianceQuantity: D("-60"), countedById: storedLine?.countedById ?? null,
          recountQuantity: data?.recountQuantity ?? null, recountById: data?.recountById ?? null,
          recountByNameSnapshot: data?.recountByNameSnapshot ?? null, recountAt: data?.recountAt ?? null,
        };
      }),
      count: vi.fn().mockResolvedValue(1),
      aggregate: vi.fn().mockResolvedValue({ _sum: { countedQuantity: D("40") } }),
    },
    inventoryCountSettings: { findFirst: vi.fn().mockResolvedValue(threshold ? { recountVarianceQuantity: threshold } : null) },
    user: { findUnique: vi.fn().mockResolvedValue({ displayName: "سالم المراجع" }) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
  const service = Object.create(InventoryCountService.prototype) as InventoryCountService;
  Object.assign(service, { transactions: { execute: async (_options: unknown, work: (value: unknown) => unknown) => work(tx) } });
  return { service, tx };
};

describe("ADR-044 recounting a line", () => {
  it("saves a matching recount by a second person and clears the line", async () => {
    const { service, tx } = recountService();
    const result = await service.recountLine(context, 90n, 500n, "40");
    expect(tx.stockCountLine.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 500n, companyId: 7n, sessionId: 90n } }));
    expect(tx.stockCountLine.update).toHaveBeenCalledWith({
      where: { id: 500n },
      data: { recountQuantity: D("40"), recountById: 11n, recountByNameSnapshot: "سالم المراجع", recountAt: expect.any(Date) },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "STOCK_COUNT_LINE_RECOUNTED",
      entityType: "STOCK_COUNT_LINE",
      entityId: "500",
      details: { sessionId: "90", countedQuantity: "40", recountQuantity: "40", previousRecountQuantity: null, matches: true },
    }) });
    expect(result).toMatchObject({ lineId: "500", countedQuantity: "40", recountQuantity: "40", recountByName: "سالم المراجع", matches: true, recountRequired: true, recountPending: false });
    expect(result.summary).toMatchObject({ recountPending: 0 });
  });

  it("keeps a recount that differs so the committee sees both figures", async () => {
    const { service, tx } = recountService({ line: { countedQuantity: D("40"), countedById: 21n, recountQuantity: D("38") } });
    const result = await service.recountLine(context, 90n, 500n, "42");
    expect(tx.stockCountLine.update).toHaveBeenCalledOnce();
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      details: expect.objectContaining({ recountQuantity: "42", previousRecountQuantity: "38", matches: false }),
    }) });
    expect(result).toMatchObject({ matches: false, recountPending: true });
  });

  it("refuses the person who counted the line", async () => {
    const { service, tx } = recountService({ line: { countedQuantity: D("40"), countedById: 11n, recountQuantity: null } });
    await expect(service.recountLine(context, 90n, 500n, "40")).rejects.toMatchObject({ reason: "SAME_COUNTER" });
    expect(tx.stockCountLine.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("refuses a closed session, an uncounted or missing line and a bad quantity", async () => {
    await expect(recountService({ status: "SUBMITTED" }).service.recountLine(context, 90n, 500n, "40")).rejects.toMatchObject({ reason: "INVALID_STATE" });
    await expect(recountService({ status: null }).service.recountLine(context, 90n, 500n, "40")).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(recountService({ line: null }).service.recountLine(context, 90n, 500n, "40")).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(recountService({ line: { countedQuantity: null, countedById: null, recountQuantity: null } }).service.recountLine(context, 90n, 500n, "40"))
      .rejects.toMatchObject({ reason: "INVALID_STATE" });
    const { service, tx } = recountService();
    await expect(service.recountLine(context, 90n, 500n, "-1")).rejects.toBeInstanceOf(InventoryCountError);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("ADR-044 submit gate", () => {
  const submitService = (pending: number, threshold: Prisma.Decimal | null = D("50")) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ pending: BigInt(pending) }]),
      stockCountSession: {
        findFirst: vi.fn().mockResolvedValueOnce({ status: "DRAFT", version: 3 }).mockResolvedValue({
          id: 90n, warehouseId: 3n, countDate: new Date("2026-12-10T00:00:00Z"), snapshotAt: new Date("2026-12-10T06:00:00Z"),
          status: "SUBMITTED", version: 4, lastReceiptMovementId: null, lastReceiptMovementNumber: null, lastIssueMovementId: null,
          lastIssueMovementNumber: null, submittedAt: new Date(), approvedAt: null, approvedByName: null, settlementDate: null,
          surplusMovementId: null, shortageMovementId: null, settledAt: null, approvalVarianceValueBase: null, approvalSnapshotHashSha256: null,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      stockCountLine: { count: vi.fn().mockResolvedValue(0) },
      inventoryCountSettings: { findFirst: vi.fn().mockResolvedValue(threshold ? { recountVarianceQuantity: threshold } : null) },
    };
    const service = Object.create(InventoryCountService.prototype) as InventoryCountService;
    Object.assign(service, { transactions: { execute: async (_options: unknown, work: (value: unknown) => unknown) => work(tx) } });
    return { service, tx };
  };

  it("holds the count in DRAFT while a large variance waits for its recount", async () => {
    const { service, tx } = submitService(2);
    await expect(service.submit(context, 90n, 3)).rejects.toMatchObject({ reason: "RECOUNT_REQUIRED" });
    expect(tx.stockCountSession.updateMany).not.toHaveBeenCalled();
  });

  it("submits once every recount is confirmed, or when the control is off", async () => {
    const confirmed = submitService(0);
    await expect(confirmed.service.submit(context, 90n, 3)).resolves.toMatchObject({ status: "SUBMITTED" });
    const off = submitService(5, null);
    await expect(off.service.submit(context, 90n, 3)).resolves.toMatchObject({ status: "SUBMITTED" });
    expect(off.tx.$queryRaw).toHaveBeenCalledOnce();
  });
});

describe("ADR-044 recount threshold setting", () => {
  const settingsService = (current: { version: number; varianceApprovalThresholdBase: Prisma.Decimal | null; recountVarianceQuantity: Prisma.Decimal | null } | null) => {
    const tx = {
      inventoryCountSettings: {
        findFirst: vi.fn().mockResolvedValueOnce(current).mockResolvedValueOnce({
          varianceApprovalThresholdBase: null, recountVarianceQuantity: D("25"), version: (current?.version ?? 0) + 1, updatedAt: new Date("2026-12-17T10:00:00Z"),
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const service = Object.create(InventoryCountService.prototype) as InventoryCountService;
    Object.assign(service, { transactions: { execute: async (_options: unknown, work: (value: unknown) => unknown) => work(tx) } });
    return { service, tx };
  };

  it("sets the recount threshold and audits the old and new values", async () => {
    const { service, tx } = settingsService({ version: 1, varianceApprovalThresholdBase: null, recountVarianceQuantity: D("10") });
    const saved = await service.updateSettings(context, { expectedVersion: 1, varianceApprovalThresholdBase: null, recountVarianceQuantity: "25" });
    expect(tx.inventoryCountSettings.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ recountVarianceQuantity: D("25") }) }));
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      details: expect.objectContaining({ previousRecountVarianceQuantity: "10.000000", recountVarianceQuantity: "25.000000" }),
    }) });
    expect(saved).toMatchObject({ recountVarianceQuantity: "25.000000" });
  });

  it("keeps the recount threshold when the field is absent and turns it off with null", async () => {
    const kept = settingsService({ version: 1, varianceApprovalThresholdBase: null, recountVarianceQuantity: D("10") });
    await kept.service.updateSettings(context, { expectedVersion: 1, varianceApprovalThresholdBase: "100" });
    expect(kept.tx.inventoryCountSettings.updateMany.mock.calls[0]?.[0]?.data).not.toHaveProperty("recountVarianceQuantity");
    const off = settingsService({ version: 1, varianceApprovalThresholdBase: null, recountVarianceQuantity: D("10") });
    await off.service.updateSettings(context, { expectedVersion: 1, varianceApprovalThresholdBase: null, recountVarianceQuantity: null });
    expect(off.tx.inventoryCountSettings.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ recountVarianceQuantity: null }) }));
  });

  it("refuses a recount threshold that is not a positive quantity", async () => {
    for (const value of ["0", "-1", "1.1234567", "abc"]) {
      await expect(settingsService(null).service.updateSettings(context, { expectedVersion: 0, varianceApprovalThresholdBase: null, recountVarianceQuantity: value }))
        .rejects.toMatchObject({ reason: "INVALID_THRESHOLD" });
    }
  });
});

describe("ADR-044 recount route", () => {
  const fixture = (recountLine = vi.fn().mockResolvedValue({ lineId: "500", matches: true })) => {
    const authorize = vi.fn().mockResolvedValue(context);
    const app = express();
    app.use(express.json());
    app.use(createInventoryMovementRouter({ authorize } as unknown as AuthService, { inventoryCount: { recountLine } } as unknown as InventoryMovementService));
    app.use(((error, _request, response, _next) => { response.status(500).json({ error: String(error) }); }) satisfies ErrorRequestHandler);
    return { app, authorize, recountLine };
  };

  it("lets counters enter a recount with CSRF", async () => {
    const { app, authorize, recountLine } = fixture();
    const response = await request(app).post("/inventory-count-sessions/90/lines/500/recount").set("Cookie", "sid=fixture").send({ quantity: "40" });
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "inventory_counts.enter", requireCsrf: true }));
    expect(recountLine).toHaveBeenCalledWith(context, 90n, 500n, "40");
  });

  it("rejects a body without a quantity before it reaches the service", async () => {
    const { app, recountLine } = fixture();
    for (const body of [{}, { quantity: "" }, { quantity: 40, extra: true }]) {
      expect((await request(app).post("/inventory-count-sessions/90/lines/500/recount").set("Cookie", "sid=fixture").send(body)).status).toBe(400);
    }
    expect(recountLine).not.toHaveBeenCalled();
  });

  it("answers the original counter with a business-rule error", async () => {
    const { app } = fixture(vi.fn().mockRejectedValue(new InventoryCountError("SAME_COUNTER")));
    const response = await request(app).post("/inventory-count-sessions/90/lines/500/recount").set("Cookie", "sid=fixture").send({ quantity: "40" });
    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ reason: "SAME_COUNTER" });
  });
});
