import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { branchesBelongToCompany, userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { tableToCsv, tableToPdf, tableToXlsx } from "../reports/financial-statement-exporter.js";

/**
 * ADR-084: the open purchase-order backlog, the purchasing counterpart of
 * ADR-083. Read-only: every line of an approved, unclosed order with what was
 * received (ADR-034), what was invoiced (ADR-033), what remains for each, and
 * the remaining value in the order's own currency. Totals are per currency;
 * currencies are never added together.
 */
export class PurchaseOrderBacklogError extends Error {
  constructor(public readonly reason: "NOT_FOUND" | "BRANCH_ACCESS_DENIED") {
    super(reason);
  }
}

export type PurchaseOrderBacklogQuery = {
  asOf?: string | undefined;
  supplierId?: bigint | undefined;
  branchId?: bigint | undefined;
};

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const quantity = (value: Prisma.Decimal) => value.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP).toFixed(6);
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4);
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const dead = ["CANCELLED", "REVERSED"];

/**
 * Remaining quantities and values for one order line. A remaining value is the
 * line's net amount (after its discount) in proportion to the remaining
 * quantity, rounded half-up to four decimals. Remaining never goes negative.
 */
export function purchaseBacklogLineFigures(line: {
  quantity: Prisma.Decimal.Value;
  netAmount: Prisma.Decimal.Value;
  receivedQuantity: Prisma.Decimal.Value;
  invoicedQuantity: Prisma.Decimal.Value;
}) {
  const ordered = decimal(line.quantity);
  const received = decimal(line.receivedQuantity);
  const invoiced = decimal(line.invoicedQuantity);
  const remainingReceipt = Prisma.Decimal.max(ordered.minus(received), 0);
  const remainingInvoice = Prisma.Decimal.max(ordered.minus(invoiced), 0);
  const valueOf = (remaining: Prisma.Decimal) =>
    ordered.isZero() ? decimal(0) : decimal(line.netAmount).times(remaining).dividedBy(ordered);
  return {
    orderedQuantity: quantity(ordered),
    receivedQuantity: quantity(received),
    invoicedQuantity: quantity(invoiced),
    remainingReceiptQuantity: quantity(remainingReceipt),
    remainingInvoiceQuantity: quantity(remainingInvoice),
    remainingReceiptValue: money(valueOf(remainingReceipt)),
    remainingValue: money(valueOf(remainingInvoice)),
  };
}

export async function purchaseOrderBacklog(prisma: PrismaClient, context: ActorContext, query: PurchaseOrderBacklogQuery) {
  const scope = await userBranchScope(prisma, context.companyId, context.userId);
  if (query.branchId != null) {
    if (!(await branchesBelongToCompany(prisma, context.companyId, [query.branchId], false))) {
      throw new PurchaseOrderBacklogError("NOT_FOUND");
    }
    if (scope !== null && !scope.includes(query.branchId)) throw new PurchaseOrderBacklogError("BRANCH_ACCESS_DENIED");
  }
  // The branch of an order is its warehouse's branch (ADR-035); a user limited
  // to some branches only ever sees orders from those branches' warehouses.
  const branchIds = query.branchId != null ? [query.branchId] : scope;
  const asOfEnd = query.asOf ? new Date(`${query.asOf}T23:59:59.999Z`) : null;
  const asOfDay = query.asOf ? new Date(`${query.asOf}T00:00:00.000Z`) : null;
  const orders = await prisma.purchaseOrder.findMany({
    where: {
      companyId: context.companyId,
      status: "APPROVED",
      ...(query.supplierId != null ? { supplierId: query.supplierId } : {}),
      ...(branchIds !== null ? { warehouse: { branchId: { in: branchIds } } } : {}),
      ...(asOfEnd ? { approvedAt: { lte: asOfEnd } } : {}),
    },
    orderBy: [{ orderDate: "asc" }, { id: "asc" }],
    include: {
      lines: { orderBy: { lineNumber: "asc" } },
      currency: { select: { id: true, code: true } },
      warehouse: {
        select: {
          id: true, code: true, nameAr: true,
          branch: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        },
      },
      invoices: {
        include: {
          lines: true,
          purchaseInvoice: { select: { accountingDocument: { select: { status: true, documentDate: true } } } },
        },
      },
      receipts: { include: { lines: true } },
    },
  });

  const rows = orders.flatMap((order) => {
    const received = new Map<bigint, Prisma.Decimal>();
    for (const receipt of order.receipts) {
      if (receipt.status !== "RECEIVED") continue;
      if (asOfDay && receipt.receiptDate > asOfDay) continue;
      for (const line of receipt.lines) {
        received.set(line.purchaseOrderLineId, (received.get(line.purchaseOrderLineId) ?? decimal(0)).add(line.quantity));
      }
    }
    const invoiced = new Map<bigint, Prisma.Decimal>();
    for (const invoice of order.invoices) {
      const document = invoice.purchaseInvoice.accountingDocument;
      if (dead.includes(document.status)) continue;
      if (asOfDay && document.documentDate > asOfDay) continue;
      for (const line of invoice.lines) {
        invoiced.set(line.purchaseOrderLineId, (invoiced.get(line.purchaseOrderLineId) ?? decimal(0)).add(line.quantity));
      }
    }
    return order.lines.map((line) => ({
      orderId: order.id.toString(),
      code: order.code,
      supplierId: order.supplierId.toString(),
      supplierName: order.supplierNameSnapshot,
      branch: order.warehouse?.branch
        ? { ...order.warehouse.branch, id: order.warehouse.branch.id.toString() }
        : null,
      warehouse: order.warehouse
        ? { id: order.warehouse.id.toString(), code: order.warehouse.code, nameAr: order.warehouse.nameAr }
        : null,
      orderDate: day(order.orderDate)!,
      expectedDate: day(order.expectedDate),
      approvedAt: order.approvedAt?.toISOString() ?? null,
      currency: { id: order.currency.id.toString(), code: order.currency.code },
      lineNumber: line.lineNumber,
      description: line.description,
      unitPrice: money(line.unitPrice),
      netAmount: money(line.netAmount),
      ...purchaseBacklogLineFigures({
        quantity: line.quantity,
        netAmount: line.netAmount,
        receivedQuantity: received.get(line.id) ?? decimal(0),
        invoicedQuantity: invoiced.get(line.id) ?? decimal(0),
      }),
    }));
  });

  const totals = new Map<string, { orders: Set<string>; lineCount: number; receipt: Prisma.Decimal; invoice: Prisma.Decimal }>();
  for (const row of rows) {
    const total = totals.get(row.currency.code) ?? { orders: new Set<string>(), lineCount: 0, receipt: decimal(0), invoice: decimal(0) };
    total.orders.add(row.orderId);
    total.lineCount += 1;
    total.receipt = total.receipt.add(row.remainingReceiptValue);
    total.invoice = total.invoice.add(row.remainingValue);
    totals.set(row.currency.code, total);
  }
  return {
    asOf: query.asOf ?? null,
    rows,
    totalsByCurrency: [...totals.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([currencyCode, total]) => ({
        currencyCode,
        orderCount: total.orders.size,
        lineCount: total.lineCount,
        remainingReceiptValue: money(total.receipt),
        remainingValue: money(total.invoice),
      })),
  };
}

export type PurchaseOrderBacklogReport = Awaited<ReturnType<typeof purchaseOrderBacklog>>;

/**
 * The backlog as a downloadable file, on the same pattern as the budget
 * variance export: same parameters and figures as the report, rendered with
 * the shared table exporters, and audited.
 */
export async function exportPurchaseOrderBacklog(
  prisma: PrismaClient,
  context: ActorContext,
  query: PurchaseOrderBacklogQuery,
  format: "csv" | "xlsx" | "pdf",
) {
  const report = await purchaseOrderBacklog(prisma, context, query);
  const company = await prisma.company.findUnique({ where: { id: context.companyId }, select: { name: true } });
  if (!company) throw new PurchaseOrderBacklogError("NOT_FOUND");
  const title = `أوامر الشراء المفتوحة${report.asOf ? ` حتى ${report.asOf}` : ""}`;
  const numeric = (value: string, style = 4) => ({ value, numeric: true, style });
  // Quantities carry six decimals, but the PDF profile prints at most four, so
  // drop trailing zeros and keep a quantity that still needs more as text.
  const quantityCell = (value: string) => {
    const trimmed = value.includes(".") ? value.replace(/0+$/u, "").replace(/\.$/u, "") : value;
    return (trimmed.split(".")[1] ?? "").length <= 4 ? numeric(trimmed) : { value: trimmed, style: 4 };
  };
  // The first three rows are the banner the shared PDF exporter reserves.
  const table = [
    [{ value: company.name, style: 1 }],
    [{ value: "أوامر الشراء المفتوحة", style: 1 }],
    [{ value: report.asOf ? `حتى ${report.asOf}` : "كما هي الآن" }],
    ["الأمر", "المورد", "الفرع", "تاريخ الأمر", "التوريد المتوقع", "البند", "الوصف", "العملة", "المطلوب", "المستلم", "المفوتر", "المتبقي للاستلام", "المتبقي للفوترة", "سعر الوحدة", "صافي البند", "قيمة المتبقي للاستلام", "قيمة المتبقي للفوترة"]
      .map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: row.code },
      { value: row.supplierName },
      { value: row.branch ? `${row.branch.code} - ${row.branch.nameAr}` : "" },
      { value: row.orderDate },
      { value: row.expectedDate ?? "" },
      numeric(String(row.lineNumber)),
      { value: row.description },
      { value: row.currency.code },
      quantityCell(row.orderedQuantity),
      quantityCell(row.receivedQuantity),
      quantityCell(row.invoicedQuantity),
      quantityCell(row.remainingReceiptQuantity),
      quantityCell(row.remainingInvoiceQuantity),
      numeric(row.unitPrice),
      numeric(row.netAmount),
      numeric(row.remainingReceiptValue),
      numeric(row.remainingValue),
    ]),
    ...report.totalsByCurrency.map((total) => [
      { value: `الإجمالي (${total.currencyCode})`, style: 3 },
      { value: `${total.orderCount} أمر / ${total.lineCount} بند`, style: 3 },
      ...Array.from({ length: 13 }, () => ({ value: "", style: 3 })),
      numeric(total.remainingReceiptValue, 5),
      numeric(total.remainingValue, 5),
    ]),
  ];
  const content =
    format === "csv" ? tableToCsv(table)
    : format === "xlsx" ? tableToXlsx(table, "أوامر الشراء المفتوحة")
    : await tableToPdf(table, title, company.name);
  await appendAudit(prisma, {
    data: {
      companyId: context.companyId,
      actorUserId: context.userId,
      action: "PURCHASE_ORDER_BACKLOG_EXPORTED",
      entityType: "REPORT",
      entityId: "PURCHASE_ORDER_BACKLOG",
      details: {
        format: format.toUpperCase(),
        asOf: query.asOf ?? null,
        supplierId: query.supplierId?.toString() ?? null,
        branchId: query.branchId?.toString() ?? null,
        rowCount: report.rows.length,
      },
    },
  });
  return { content, filename: `purchase-order-backlog${report.asOf ? `-${report.asOf}` : ""}.${format}` };
}
