import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  buildStockCard,
  stockCardOpening,
  type StockCardLine,
} from "../src/inventory/stock-card/stock-card-calculator.js";
import { inventoryStockCardXlsx } from "../src/inventory/stock-card/stock-card-xlsx.js";
import type { InventoryStockCard } from "../src/inventory/stock-card/stock-card-service.js";

const warehouse = (id: string, code: string) => ({
  id,
  code,
  nameAr: `مستودع ${code}`,
  nameEn: null,
});
const w1 = warehouse("1", "W1");
const w2 = warehouse("2", "W2");

function line(partial: Partial<StockCardLine>): StockCardLine {
  return {
    movementId: "10",
    movementNumber: "MOV-10",
    movementType: "RECEIPT",
    status: "POSTED",
    sourceType: null,
    sourceDocumentNumber: null,
    date: "2026-02-01",
    fromWarehouse: null,
    toWarehouse: w1,
    quantity: new Prisma.Decimal("1"),
    unitCostBase: new Prisma.Decimal("2"),
    totalCostBase: new Prisma.Decimal("2"),
    isCostInitialized: true,
    ...partial,
  };
}

describe("inventory stock card calculator (ADR-100)", () => {
  it("expands a transfer into an out row then an in row and restores the running balance", () => {
    const card = buildStockCard({
      openingQuantity: new Prisma.Decimal("10"),
      openingValueBase: new Prisma.Decimal("20"),
      lines: [line({
        movementType: "TRANSFER",
        fromWarehouse: w1,
        toWarehouse: w2,
        quantity: new Prisma.Decimal("2"),
        totalCostBase: new Prisma.Decimal("4"),
      })],
      inScopeWarehouseIds: new Set(["1", "2"]),
    });
    expect(card.rows.map((row) => [row.direction, row.warehouse.code, row.runningQuantity, row.runningValueBase]))
      .toEqual([
        ["OUT", "W1", "8.000000", "16.0000"],
        ["IN", "W2", "10.000000", "20.0000"],
      ]);
    expect(card.rows[0]).toMatchObject({ quantityIn: "0.000000", quantityOut: "2.000000", valueBase: "-4.0000" });
    expect(card.closing).toEqual({ quantity: "10.000000", valueBase: "20.0000" });
    expect(card.totals).toMatchObject({ rowCount: 2, quantityIn: "2.000000", quantityOut: "2.000000" });
  });

  it("shows only the in-scope face when the other warehouse is outside the scope", () => {
    const card = buildStockCard({
      openingQuantity: new Prisma.Decimal(0),
      openingValueBase: new Prisma.Decimal(0),
      lines: [line({
        movementType: "TRANSFER",
        fromWarehouse: w1,
        toWarehouse: w2,
        quantity: new Prisma.Decimal("2"),
        totalCostBase: new Prisma.Decimal("4"),
      })],
      inScopeWarehouseIds: new Set(["2"]),
    });
    expect(card.rows).toHaveLength(1);
    expect(card.rows[0]).toMatchObject({ direction: "IN", runningQuantity: "2.000000" });
  });

  it("keeps a reversed movement and its reversal, so the running balance returns", () => {
    const card = buildStockCard({
      openingQuantity: new Prisma.Decimal(0),
      openingValueBase: new Prisma.Decimal(0),
      lines: [
        line({ status: "REVERSED", quantity: new Prisma.Decimal("5"), totalCostBase: new Prisma.Decimal("15") }),
        line({
          movementId: "11",
          movementNumber: "MOV-11",
          movementType: "ISSUE",
          fromWarehouse: w1,
          toWarehouse: null,
          quantity: new Prisma.Decimal("5"),
          totalCostBase: new Prisma.Decimal("15"),
        }),
      ],
      inScopeWarehouseIds: new Set(["1"]),
    });
    expect(card.rows.map((row) => row.runningQuantity)).toEqual(["5.000000", "0.000000"]);
    expect(card.rows[0]!.status).toBe("REVERSED");
    expect(card.closing).toEqual({ quantity: "0.000000", valueBase: "0.0000" });
  });

  it("computes the opening from in-scope faces only, with signed value", () => {
    const opening = stockCardOpening([
      line({ quantity: new Prisma.Decimal("10"), totalCostBase: new Prisma.Decimal("20") }),
      line({
        movementType: "TRANSFER",
        fromWarehouse: w1,
        toWarehouse: w2,
        quantity: new Prisma.Decimal("3"),
        totalCostBase: new Prisma.Decimal("6"),
      }),
    ], new Set(["1"]));
    expect(opening.quantity.toFixed(6)).toBe("7.000000");
    expect(opening.valueBase.toFixed(4)).toBe("14.0000");
  });

  it("rounds half up at the stored scales", () => {
    const card = buildStockCard({
      openingQuantity: new Prisma.Decimal("0.0000005"),
      openingValueBase: new Prisma.Decimal("0.00005"),
      lines: [],
      inScopeWarehouseIds: new Set(["1"]),
    });
    expect(card.opening).toEqual({ quantity: "0.000001", valueBase: "0.0001" });
  });

  it("renders an xlsx workbook", () => {
    const card = {
      inventoryItem: {
        id: "1", code: "IT-ISC-1", primaryBarcode: null, nameAr: "صنف", nameEn: null,
        unitOfMeasure: { id: "1", code: "EA", nameAr: "حبة", nameEn: null, decimalPlaces: 0 },
      },
      warehouse: null,
      from: "2026-02-01",
      to: "2026-02-28",
      ...buildStockCard({
        openingQuantity: new Prisma.Decimal(0),
        openingValueBase: new Prisma.Decimal(0),
        lines: [line({})],
        inScopeWarehouseIds: new Set(["1"]),
      }),
    } satisfies InventoryStockCard;
    const buffer = inventoryStockCardXlsx(card);
    expect(buffer.subarray(0, 2).toString()).toBe("PK");
    expect(buffer.length).toBeGreaterThan(1_000);
  });
});
