import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { AuthService } from "../src/auth/auth-service.js";
import { InventoryCountService } from "../src/inventory/inventory-count/inventory-count-service.js";
import { createInventoryMovementRouter } from "../src/inventory/inventory-movement-router.js";
import type { InventoryMovementService } from "../src/inventory/inventory-movement-service.js";

const context = { companyId: 7n, userId: 11n };

const openLinesService = (
  sessions: Array<{ id: bigint; warehouseId: bigint; status: string; countDate: Date }>,
  lines: Array<{ sessionId: bigint; inventoryItemId: bigint; countedQuantity: Prisma.Decimal | null }>,
) => {
  const prisma = {
    stockCountSession: { findMany: vi.fn().mockResolvedValue(sessions) },
    stockCountLine: { findMany: vi.fn().mockResolvedValue(lines) },
  };
  const service = Object.create(InventoryCountService.prototype) as InventoryCountService;
  Object.assign(service, { prisma });
  return { service, prisma };
};

describe("ADR-045 open count lines for a movement", () => {
  const sessions = [
    { id: 90n, warehouseId: 3n, status: "DRAFT", countDate: new Date("2026-12-15T00:00:00Z") },
    { id: 91n, warehouseId: 4n, status: "APPROVED", countDate: new Date("2026-12-10T00:00:00Z") },
  ];
  const lines = [
    { sessionId: 90n, inventoryItemId: 500n, countedQuantity: new Prisma.Decimal("12") },
    { sessionId: 90n, inventoryItemId: 501n, countedQuantity: null },
    { sessionId: 91n, inventoryItemId: 500n, countedQuantity: new Prisma.Decimal("4") },
  ];

  it("looks only at unsettled sessions in the movement's warehouses, then their lines for the items", async () => {
    const { service, prisma } = openLinesService(sessions, lines);
    await service.openCountLines(context, { itemIds: [500n, 501n], warehouseIds: [3n, 4n], movementDate: null });
    expect(prisma.stockCountSession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 7n, warehouseId: { in: [3n, 4n] }, status: { in: ["DRAFT", "SUBMITTED", "APPROVED"] } },
    }));
    expect(prisma.stockCountLine.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 7n, sessionId: { in: [90n, 91n] }, inventoryItemId: { in: [500n, 501n] } },
    }));
  });

  it("marks a counted line as late only when the movement is dated before its count day", async () => {
    const { service } = openLinesService(sessions, lines);
    const result = await service.openCountLines(context, { itemIds: [500n, 501n], warehouseIds: [3n, 4n], movementDate: "2026-12-12" });
    expect(result.data).toEqual([
      { inventoryItemId: "500", warehouseId: "3", sessionId: "90", sessionStatus: "DRAFT", countDate: "2026-12-15", counted: true, late: true },
      { inventoryItemId: "501", warehouseId: "3", sessionId: "90", sessionStatus: "DRAFT", countDate: "2026-12-15", counted: false, late: false },
      { inventoryItemId: "500", warehouseId: "4", sessionId: "91", sessionStatus: "APPROVED", countDate: "2026-12-10", counted: true, late: false },
    ]);
    const onCountDay = await service.openCountLines(context, { itemIds: [500n], warehouseIds: [3n], movementDate: "2026-12-15" });
    expect(onCountDay.data[0]).toMatchObject({ late: false });
  });

  it("does not query lines when nothing is open or nothing was asked", async () => {
    const empty = openLinesService([], lines);
    await expect(empty.service.openCountLines(context, { itemIds: [500n], warehouseIds: [3n], movementDate: null })).resolves.toEqual({ data: [] });
    expect(empty.prisma.stockCountLine.findMany).not.toHaveBeenCalled();
    const none = openLinesService(sessions, lines);
    await expect(none.service.openCountLines(context, { itemIds: [], warehouseIds: [3n], movementDate: null })).resolves.toEqual({ data: [] });
    expect(none.prisma.stockCountSession.findMany).not.toHaveBeenCalled();
  });
});

describe("ADR-045 open count lines route", () => {
  const fixture = () => {
    const authorize = vi.fn().mockResolvedValue(context);
    const openCountLines = vi.fn().mockResolvedValue({ data: [] });
    const app = express();
    app.use(express.json());
    app.use(createInventoryMovementRouter({ authorize } as unknown as AuthService, { inventoryCount: { openCountLines } } as unknown as InventoryMovementService));
    app.use(((error, _request, response, _next) => { response.status(500).json({ error: String(error) }); }) satisfies ErrorRequestHandler);
    return { app, authorize, openCountLines };
  };

  it("lets anyone who can view movements ask, without CSRF, and de-duplicates ids", async () => {
    const { app, authorize, openCountLines } = fixture();
    const response = await request(app).get("/inventory-count-open-lines?itemIds=500,501,500&warehouseIds=3&movementDate=2026-12-12").set("Cookie", "sid=fixture");
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "inventory_movements.view", requireCsrf: false }));
    expect(openCountLines).toHaveBeenCalledWith(context, { itemIds: [500n, 501n], warehouseIds: [3n], movementDate: "2026-12-12" });
  });

  it("rejects missing, malformed or oversized id lists before the service", async () => {
    const { app, openCountLines } = fixture();
    const tooMany = Array.from({ length: 51 }, (_, index) => index + 1).join(",");
    for (const query of [
      "warehouseIds=3",
      "itemIds=500",
      "itemIds=500,abc&warehouseIds=3",
      "itemIds=0&warehouseIds=3",
      `itemIds=${tooMany}&warehouseIds=3`,
      "itemIds=500&warehouseIds=3&movementDate=12-12-2026",
    ]) {
      expect((await request(app).get(`/inventory-count-open-lines?${query}`).set("Cookie", "sid=fixture")).status).toBe(400);
    }
    expect(openCountLines).not.toHaveBeenCalled();
  });
});
