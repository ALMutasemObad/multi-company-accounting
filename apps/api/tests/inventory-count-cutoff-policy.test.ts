import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  businessDate,
  expectedQuantityAtCount,
  type CutoffMovementLine,
} from "../src/inventory/inventory-count/count-cutoff-policy.js";

const warehouseId = 3n;
const itemId = 101n;
const cutoffAt = new Date("2026-09-22T09:00:00.000Z");

const line = (overrides: Partial<CutoffMovementLine>): CutoffMovementLine => ({
  inventoryItemId: itemId,
  fromWarehouseId: null,
  toWarehouseId: warehouseId,
  quantity: new Prisma.Decimal(1),
  movementId: 1n,
  movementNumber: "IMV-1",
  createdAt: new Date("2026-09-22T10:00:00.000Z"),
  movementDate: new Date("2026-09-22T00:00:00.000Z"),
  ...overrides,
});

const expected = (onHandNow: number, movements: CutoffMovementLine[]) => expectedQuantityAtCount({
  warehouseId,
  inventoryItemId: itemId,
  onHandNow: new Prisma.Decimal(onHandNow),
  cutoffAt,
  cutoffBusinessDate: "2026-09-22",
  movements,
});

describe("stock count cut-off policy", () => {
  it("reads the business date in the company's time zone", () => {
    expect(businessDate(new Date("2026-09-21T22:30:00.000Z"), "Asia/Riyadh")).toBe("2026-09-22");
    expect(businessDate(new Date("2026-09-21T22:30:00.000Z"), "UTC")).toBe("2026-09-21");
  });

  it("removes receipts and issues recorded after the cut-off", () => {
    const result = expected(12, [
      line({ movementId: 1n, quantity: new Prisma.Decimal(5) }),
      line({ movementId: 2n, fromWarehouseId: warehouseId, toWarehouseId: null, quantity: new Prisma.Decimal(3) }),
    ]);
    expect(result.netAfterCutoff.toFixed(6)).toBe("2.000000");
    expect(result.expectedQuantity.toFixed(6)).toBe("10.000000");
    expect(result.lateMovements).toEqual([]);
  });

  it("counts a transfer by its direction for the counted warehouse", () => {
    const result = expected(7, [
      line({ movementId: 3n, fromWarehouseId: warehouseId, toWarehouseId: 4n, quantity: new Prisma.Decimal(3) }),
      line({ movementId: 4n, fromWarehouseId: 5n, toWarehouseId: warehouseId, quantity: new Prisma.Decimal(1) }),
    ]);
    expect(result.expectedQuantity.toFixed(6)).toBe("9.000000");
  });

  it("keeps movements recorded at or before the cut-off inside the book", () => {
    const result = expected(10, [
      line({ createdAt: cutoffAt, quantity: new Prisma.Decimal(4) }),
      line({ createdAt: new Date("2026-09-22T08:00:00.000Z"), quantity: new Prisma.Decimal(2) }),
    ]);
    expect(result.netAfterCutoff.isZero()).toBe(true);
    expect(result.expectedQuantity.toFixed(6)).toBe("10.000000");
  });

  it("ignores other items and warehouses", () => {
    const result = expected(10, [
      line({ inventoryItemId: 999n, quantity: new Prisma.Decimal(4) }),
      line({ toWarehouseId: 8n, quantity: new Prisma.Decimal(4) }),
    ]);
    expect(result.expectedQuantity.toFixed(6)).toBe("10.000000");
  });

  it("treats a back-dated movement recorded after the cut-off as late and keeps it in the book", () => {
    const result = expected(6, [
      line({
        movementId: 9n,
        movementNumber: "IMV-9",
        fromWarehouseId: warehouseId,
        toWarehouseId: null,
        quantity: new Prisma.Decimal(4),
        movementDate: new Date("2026-09-21T00:00:00.000Z"),
      }),
    ]);
    expect(result.expectedQuantity.toFixed(6)).toBe("6.000000");
    expect(result.lateMovements).toEqual([{
      movementId: 9n,
      inventoryItemId: itemId,
      movementNumber: "IMV-9",
      movementDate: "2026-09-21",
      recordedAt: new Date("2026-09-22T10:00:00.000Z"),
      netQuantity: new Prisma.Decimal(-4),
    }]);
  });

  it("keeps decimal precision without floating point", () => {
    const result = expected(1.000001, [line({ quantity: new Prisma.Decimal("0.333333") })]);
    expect(result.expectedQuantity.toFixed(6)).toBe("0.666668");
  });
});
