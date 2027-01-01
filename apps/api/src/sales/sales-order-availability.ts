import { Prisma, type PrismaClient } from "@prisma/client";
import { userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";

/**
 * ADR-180: stock availability for a sales order, computed on read.
 *
 * Nothing is stored. Whether a shortage blocks the confirmation is the company's
 * choice (ADR-181). A confirmed order reserves, in its
 * warehouse, the part of each stocked line that is not yet on a POSTED sales
 * invoice, because stock leaves at invoice posting (ADR-080 keeps delivery notes
 * operational only). Draft invoices still reserve; cancelled and reversed ones
 * never consume. A CLOSED order keeps reserving what its live draft invoices
 * still hold, because those drafts take stock when they post. Availability for an order is the warehouse's on-hand quantity
 * minus what every OTHER confirmed order reserves, allocated to this order's
 * lines in line order, so two lines of the same item share one pool.
 */
export class SalesOrderAvailabilityError extends Error {
  constructor(public readonly reason: "NOT_FOUND" | "BRANCH_ACCESS_DENIED") {
    super(reason);
  }
}

/** Inventory-owned read of on-hand quantities. Every query names the company. */
export interface SalesOrderStockPort {
  onHand(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    warehouseId: bigint,
    itemIds: readonly bigint[],
  ): Promise<ReadonlyMap<bigint, Prisma.Decimal>>;
}

const zero = () => new Prisma.Decimal(0);
const qty = (value: Prisma.Decimal) => value.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP).toFixed(6);

export type AvailabilityLineInput = Readonly<{
  lineNumber: number;
  inventoryItemId: bigint | null;
  quantity: Prisma.Decimal.Value;
  postedInvoicedQuantity: Prisma.Decimal.Value;
}>;

export type AvailabilityLine = Readonly<{
  lineNumber: number;
  inventoryItemId: string | null;
  /** Ordered minus already posted on invoices; what this line still needs. */
  requiredQuantity: string;
  onHandQuantity: string | null;
  reservedByOtherOrders: string | null;
  /** On hand minus other orders minus earlier lines of this order, never below zero. */
  availableQuantity: string | null;
  shortageQuantity: string;
  status: "NOT_STOCKED" | "NO_WAREHOUSE" | "AVAILABLE" | "SHORT";
}>;

/** Pure allocation; exported for unit tests. */
export function allocateAvailability(
  lines: readonly AvailabilityLineInput[],
  onHand: ReadonlyMap<bigint, Prisma.Decimal>,
  reservedByOthers: ReadonlyMap<bigint, Prisma.Decimal>,
): AvailabilityLine[] {
  const pool = new Map<bigint, Prisma.Decimal>();
  return [...lines]
    .sort((left, right) => left.lineNumber - right.lineNumber)
    .map((line) => {
      const required = Prisma.Decimal.max(
        new Prisma.Decimal(line.quantity).minus(line.postedInvoicedQuantity),
        0,
      );
      if (line.inventoryItemId === null) {
        return Object.freeze({
          lineNumber: line.lineNumber, inventoryItemId: null, requiredQuantity: qty(required),
          onHandQuantity: null, reservedByOtherOrders: null, availableQuantity: null,
          shortageQuantity: qty(zero()), status: "NOT_STOCKED" as const,
        });
      }
      const item = line.inventoryItemId;
      const stock = onHand.get(item) ?? zero();
      const others = reservedByOthers.get(item) ?? zero();
      if (!pool.has(item)) pool.set(item, stock.minus(others));
      const before = Prisma.Decimal.max(pool.get(item)!, 0);
      const shortage = Prisma.Decimal.max(required.minus(before), 0);
      pool.set(item, pool.get(item)!.minus(required));
      return Object.freeze({
        lineNumber: line.lineNumber,
        inventoryItemId: item.toString(),
        requiredQuantity: qty(required),
        onHandQuantity: qty(stock),
        reservedByOtherOrders: qty(others),
        availableQuantity: qty(before),
        shortageQuantity: qty(shortage),
        status: shortage.isZero() ? ("AVAILABLE" as const) : ("SHORT" as const),
      });
    });
}

const postedQuantities = (invoices: readonly {
  lines: readonly { salesOrderLineId: bigint; quantity: Prisma.Decimal }[];
  salesInvoice: { accountingDocument: { status: string } };
}[]) => {
  const posted = new Map<bigint, Prisma.Decimal>();
  for (const invoice of invoices) {
    if (invoice.salesInvoice.accountingDocument.status !== "POSTED") continue;
    for (const line of invoice.lines) {
      posted.set(line.salesOrderLineId, (posted.get(line.salesOrderLineId) ?? zero()).plus(line.quantity));
    }
  }
  return posted;
};

const draftedQuantities = (invoices: readonly {
  lines: readonly { salesOrderLineId: bigint; quantity: Prisma.Decimal }[];
  salesInvoice: { accountingDocument: { status: string } };
}[]) => {
  const drafted = new Map<bigint, Prisma.Decimal>();
  for (const invoice of invoices) {
    if (invoice.salesInvoice.accountingDocument.status !== "DRAFT") continue;
    for (const line of invoice.lines) {
      drafted.set(line.salesOrderLineId, (drafted.get(line.salesOrderLineId) ?? zero()).plus(line.quantity));
    }
  }
  return drafted;
};

const invoiceInclude = {
  lines: { select: { salesOrderLineId: true, quantity: true } },
  salesInvoice: { select: { accountingDocument: { select: { status: true } } } },
} as const;

const orderSelect = {
  id: true, status: true, warehouseId: true,
  lines: { select: { id: true, lineNumber: true, inventoryItemId: true, quantity: true } },
  invoices: { include: invoiceInclude },
} satisfies Prisma.SalesOrderSelect;

/** Loads what the computation needs; null when the order is not this company's. */
export function loadOrderForAvailability(tx: Prisma.TransactionClient, companyId: bigint, orderId: bigint) {
  return tx.salesOrder.findFirst({ where: { id: orderId, companyId }, select: orderSelect });
}

/** The read route: loads the order and keeps a branch-limited user to their warehouses. */
export async function salesOrderAvailability(
  prisma: PrismaClient,
  stock: SalesOrderStockPort,
  context: ActorContext,
  orderId: bigint,
) {
  return prisma.$transaction(async (tx) => {
    const order = await loadOrderForAvailability(tx, context.companyId, orderId);
    if (!order) throw new SalesOrderAvailabilityError("NOT_FOUND");
    // A user limited to some branches only reads warehouses of those branches (ADR-035).
    if (order.warehouseId !== null) {
      const scope = await userBranchScope(prisma, context.companyId, context.userId);
      if (scope !== null) {
        const warehouse = await tx.warehouse.findFirst({ where: { id: order.warehouseId, companyId: context.companyId }, select: { branchId: true } });
        if (!warehouse || warehouse.branchId === null || !scope.includes(warehouse.branchId)) throw new SalesOrderAvailabilityError("BRANCH_ACCESS_DENIED");
      }
    }
    return computeOrderAvailability(tx, stock, context.companyId, order);
  });
}

/**
 * The one computation behind the read route (ADR-180) and the check at confirmation
 * (ADR-181). It runs in the caller's transaction and checks no access: a route that
 * returns its figures must do that first.
 */
export async function computeOrderAvailability(
  tx: Prisma.TransactionClient,
  stock: SalesOrderStockPort,
  companyId: bigint,
  order: NonNullable<Awaited<ReturnType<typeof loadOrderForAvailability>>>,
) {
  const posted = postedQuantities(order.invoices);
  const inputs = [...order.lines].sort((left, right) => left.lineNumber - right.lineNumber).map((line) => ({
    lineNumber: line.lineNumber,
    inventoryItemId: line.inventoryItemId,
    quantity: line.quantity,
    postedInvoicedQuantity: posted.get(line.id) ?? zero(),
  }));
  // Without a warehouse there is no pool to measure against.
  if (order.warehouseId === null) {
    return {
      orderId: order.id.toString(),
      orderStatus: order.status,
      warehouseId: null,
      hasShortage: false,
      lines: allocateAvailability(inputs.map((line) => ({ ...line, inventoryItemId: null })), new Map(), new Map())
        .map((line, index) => (inputs[index]!.inventoryItemId === null ? line : Object.freeze({ ...line, inventoryItemId: inputs[index]!.inventoryItemId!.toString(), status: "NO_WAREHOUSE" as const }))),
    };
  }
  const itemIds = [...new Set(order.lines.flatMap((line) => (line.inventoryItemId === null ? [] : [line.inventoryItemId])))];
  const reserved = new Map<bigint, Prisma.Decimal>();
  if (itemIds.length > 0) {
    const others = await tx.salesOrder.findMany({
      where: {
        companyId,
        warehouseId: order.warehouseId,
        status: { in: ["CONFIRMED", "CLOSED"] },
        id: { not: order.id },
        lines: { some: { inventoryItemId: { in: itemIds } } },
      },
      select: {
        status: true,
        lines: { where: { inventoryItemId: { in: itemIds } }, select: { id: true, inventoryItemId: true, quantity: true } },
        invoices: { include: invoiceInclude },
      },
    });
    for (const other of others) {
      const otherPosted = postedQuantities(other.invoices);
      const otherDrafted = draftedQuantities(other.invoices);
      for (const line of other.lines) {
        // A confirmed order holds what is not yet posted; a closed one only
        // what its live draft invoices will still take when they post.
        const open = other.status === "CLOSED"
          ? otherDrafted.get(line.id) ?? zero()
          : Prisma.Decimal.max(line.quantity.minus(otherPosted.get(line.id) ?? zero()), 0);
        const item = line.inventoryItemId!;
        reserved.set(item, (reserved.get(item) ?? zero()).plus(open));
      }
    }
  }
  const onHand = itemIds.length > 0
    ? await stock.onHand(tx, companyId, order.warehouseId, itemIds)
    : new Map<bigint, Prisma.Decimal>();
  const lines = allocateAvailability(inputs, onHand, reserved);
  return {
    orderId: order.id.toString(),
    orderStatus: order.status,
    warehouseId: order.warehouseId.toString(),
    hasShortage: lines.some((line) => line.status === "SHORT"),
    lines,
  };
}

/** Without inventory read rights a user sees only whether each line is short. */
export function withoutStockFigures<T extends { lines: readonly AvailabilityLine[] }>(result: T): T {
  return {
    ...result,
    lines: result.lines.map((line) => Object.freeze({ ...line, onHandQuantity: null, reservedByOtherOrders: null, availableQuantity: null })),
  };
}
