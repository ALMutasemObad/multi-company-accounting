import { Prisma } from "@prisma/client";

// ADR-100: the stock-card arithmetic, kept pure so it is unit-tested without
// a database. A movement line has up to two faces in scope: an OUT face at
// its from-warehouse and an IN face at its to-warehouse. A transfer between
// two in-scope warehouses therefore expands to an OUT row then an IN row;
// a face whose warehouse is outside the scope never appears, and the running
// balance reflects the visible scope. Reversed movements and their reversals
// are both ordinary lines here, so the running balance stays true.

export const MAX_STOCK_CARD_ROWS = 20_000;

export type StockCardWarehouseRef = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
};

export type StockCardLine = {
  movementId: string;
  movementNumber: string;
  movementType: string;
  status: "POSTED" | "REVERSED";
  sourceType: string | null;
  sourceDocumentNumber: string | null;
  date: string;
  fromWarehouse: StockCardWarehouseRef | null;
  toWarehouse: StockCardWarehouseRef | null;
  quantity: Prisma.Decimal;
  unitCostBase: Prisma.Decimal;
  totalCostBase: Prisma.Decimal;
  isCostInitialized: boolean;
};

export type StockCardRow = {
  date: string;
  movementId: string;
  movementNumber: string;
  movementType: string;
  status: "POSTED" | "REVERSED";
  sourceType: string | null;
  sourceDocumentNumber: string | null;
  warehouse: StockCardWarehouseRef;
  direction: "IN" | "OUT";
  quantityIn: string;
  quantityOut: string;
  unitCostBase: string;
  valueBase: string;
  isCostInitialized: boolean;
  runningQuantity: string;
  runningValueBase: string;
};

const quantity = (value: Prisma.Decimal) =>
  value.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP).toFixed(6);
const money = (value: Prisma.Decimal) =>
  value.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4);
const unitCost = (value: Prisma.Decimal) =>
  value.toDecimalPlaces(8, Prisma.Decimal.ROUND_HALF_UP).toFixed(8);

type Face = {
  line: StockCardLine;
  warehouse: StockCardWarehouseRef;
  direction: "IN" | "OUT";
  signedQuantity: Prisma.Decimal;
  signedValue: Prisma.Decimal;
};

function faces(line: StockCardLine, inScope: ReadonlySet<string>): Face[] {
  const result: Face[] = [];
  if (line.fromWarehouse && inScope.has(line.fromWarehouse.id)) {
    result.push({
      line,
      warehouse: line.fromWarehouse,
      direction: "OUT",
      signedQuantity: line.quantity.negated(),
      signedValue: line.totalCostBase.negated(),
    });
  }
  if (line.toWarehouse && inScope.has(line.toWarehouse.id)) {
    result.push({
      line,
      warehouse: line.toWarehouse,
      direction: "IN",
      signedQuantity: line.quantity,
      signedValue: line.totalCostBase,
    });
  }
  return result;
}

/** Signed quantity and value of every in-scope face of the given lines. */
export function stockCardOpening(
  lines: ReadonlyArray<StockCardLine>,
  inScopeWarehouseIds: ReadonlySet<string>,
) {
  let openingQuantity = new Prisma.Decimal(0);
  let openingValue = new Prisma.Decimal(0);
  for (const line of lines) {
    for (const face of faces(line, inScopeWarehouseIds)) {
      openingQuantity = openingQuantity.plus(face.signedQuantity);
      openingValue = openingValue.plus(face.signedValue);
    }
  }
  return { quantity: openingQuantity, valueBase: openingValue };
}

export function buildStockCard(input: {
  openingQuantity: Prisma.Decimal;
  openingValueBase: Prisma.Decimal;
  lines: ReadonlyArray<StockCardLine>;
  inScopeWarehouseIds: ReadonlySet<string>;
}) {
  let runningQuantity = input.openingQuantity;
  let runningValue = input.openingValueBase;
  let totalIn = new Prisma.Decimal(0);
  let totalOut = new Prisma.Decimal(0);
  let valueIn = new Prisma.Decimal(0);
  let valueOut = new Prisma.Decimal(0);
  const rows: StockCardRow[] = [];
  for (const line of input.lines) {
    for (const face of faces(line, input.inScopeWarehouseIds)) {
      runningQuantity = runningQuantity.plus(face.signedQuantity);
      runningValue = runningValue.plus(face.signedValue);
      if (face.direction === "IN") {
        totalIn = totalIn.plus(line.quantity);
        valueIn = valueIn.plus(line.totalCostBase);
      } else {
        totalOut = totalOut.plus(line.quantity);
        valueOut = valueOut.plus(line.totalCostBase);
      }
      rows.push({
        date: line.date,
        movementId: line.movementId,
        movementNumber: line.movementNumber,
        movementType: line.movementType,
        status: line.status,
        sourceType: line.sourceType,
        sourceDocumentNumber: line.sourceDocumentNumber,
        warehouse: face.warehouse,
        direction: face.direction,
        quantityIn: quantity(face.direction === "IN" ? line.quantity : new Prisma.Decimal(0)),
        quantityOut: quantity(face.direction === "OUT" ? line.quantity : new Prisma.Decimal(0)),
        unitCostBase: unitCost(line.unitCostBase),
        valueBase: money(face.signedValue),
        isCostInitialized: line.isCostInitialized,
        runningQuantity: quantity(runningQuantity),
        runningValueBase: money(runningValue),
      });
    }
  }
  return {
    opening: {
      quantity: quantity(input.openingQuantity),
      valueBase: money(input.openingValueBase),
    },
    rows,
    closing: {
      quantity: quantity(runningQuantity),
      valueBase: money(runningValue),
    },
    totals: {
      rowCount: rows.length,
      quantityIn: quantity(totalIn),
      quantityOut: quantity(totalOut),
      valueInBase: money(valueIn),
      valueOutBase: money(valueOut),
    },
  };
}
