import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { branchesBelongToCompany, userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { tableToCsv, tableToPdf, tableToXlsx } from "../reports/financial-statement-exporter.js";

/**
 * ADR-083: the open sales-order backlog. Read-only: every line of a confirmed,
 * unclosed order with what was delivered (ADR-080), what was invoiced
 * (ADR-075), what remains for each, and the remaining value in the order's own
 * currency. Totals are per currency; currencies are never added together.
 */
export class SalesOrderBacklogError extends Error {
  constructor(public readonly reason: "NOT_FOUND" | "BRANCH_ACCESS_DENIED") {
    super(reason);
  }
}

export type SalesOrderBacklogQuery = {
  asOf?: string | undefined;
  customerId?: bigint | undefined;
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
export function backlogLineFigures(line: {
  quantity: Prisma.Decimal.Value;
  netAmount: Prisma.Decimal.Value;
  deliveredQuantity: Prisma.Decimal.Value;
  invoicedQuantity: Prisma.Decimal.Value;
}) {
  const ordered = decimal(line.quantity);
  const delivered = decimal(line.deliveredQuantity);
  const invoiced = decimal(line.invoicedQuantity);
  const remainingDelivery = Prisma.Decimal.max(ordered.minus(delivered), 0);
  const remainingInvoice = Prisma.Decimal.max(ordered.minus(invoiced), 0);
  const valueOf = (remaining: Prisma.Decimal) =>
    ordered.isZero() ? decimal(0) : decimal(line.netAmount).times(remaining).dividedBy(ordered);
  return {
    orderedQuantity: quantity(ordered),
    deliveredQuantity: quantity(delivered),
    invoicedQuantity: quantity(invoiced),
    remainingDeliveryQuantity: quantity(remainingDelivery),
    remainingInvoiceQuantity: quantity(remainingInvoice),
    remainingDeliveryValue: money(valueOf(remainingDelivery)),
    remainingValue: money(valueOf(remainingInvoice)),
  };
}

export async function salesOrderBacklog(prisma: PrismaClient, context: ActorContext, query: SalesOrderBacklogQuery) {
  const scope = await userBranchScope(prisma, context.companyId, context.userId);
  if (query.branchId != null) {
    if (!(await branchesBelongToCompany(prisma, context.companyId, [query.branchId], false))) {
      throw new SalesOrderBacklogError("NOT_FOUND");
    }
    if (scope !== null && !scope.includes(query.branchId)) throw new SalesOrderBacklogError("BRANCH_ACCESS_DENIED");
  }
  // The branch of an order is its warehouse's branch (ADR-035); a user limited
  // to some branches only ever sees orders from those branches' warehouses.
  const branchIds = query.branchId != null ? [query.branchId] : scope;
  const asOfEnd = query.asOf ? new Date(`${query.asOf}T23:59:59.999Z`) : null;
  const asOfDay = query.asOf ? new Date(`${query.asOf}T00:00:00.000Z`) : null;
  const orders = await prisma.salesOrder.findMany({
    where: {
      companyId: context.companyId,
      status: "CONFIRMED",
      ...(query.customerId != null ? { customerId: query.customerId } : {}),
      ...(branchIds !== null ? { warehouse: { branchId: { in: branchIds } } } : {}),
      ...(asOfEnd ? { confirmedAt: { lte: asOfEnd } } : {}),
    },
    orderBy: [{ quotationDate: "asc" }, { id: "asc" }],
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
          salesInvoice: { select: { accountingDocument: { select: { status: true, documentDate: true } } } },
        },
      },
      deliveries: { include: { lines: true } },
    },
  });

  const rows = orders.flatMap((order) => {
    const delivered = new Map<bigint, Prisma.Decimal>();
    for (const delivery of order.deliveries) {
      if (delivery.status !== "DELIVERED") continue;
      if (asOfDay && delivery.deliveryDate > asOfDay) continue;
      for (const line of delivery.lines) {
        delivered.set(line.salesOrderLineId, (delivered.get(line.salesOrderLineId) ?? decimal(0)).add(line.quantity));
      }
    }
    const invoiced = new Map<bigint, Prisma.Decimal>();
    for (const invoice of order.invoices) {
      const document = invoice.salesInvoice.accountingDocument;
      if (dead.includes(document.status)) continue;
      if (asOfDay && document.documentDate > asOfDay) continue;
      for (const line of invoice.lines) {
        invoiced.set(line.salesOrderLineId, (invoiced.get(line.salesOrderLineId) ?? decimal(0)).add(line.quantity));
      }
    }
    return order.lines.map((line) => ({
      orderId: order.id.toString(),
      orderCode: order.orderCode,
      quotationCode: order.quotationCode,
      customerId: order.customerId.toString(),
      customerName: order.customerNameSnapshot,
      branch: order.warehouse?.branch
        ? { ...order.warehouse.branch, id: order.warehouse.branch.id.toString() }
        : null,
      warehouse: order.warehouse
        ? { id: order.warehouse.id.toString(), code: order.warehouse.code, nameAr: order.warehouse.nameAr }
        : null,
      quotationDate: day(order.quotationDate)!,
      confirmedAt: order.confirmedAt?.toISOString() ?? null,
      currency: { id: order.currency.id.toString(), code: order.currency.code },
      lineNumber: line.lineNumber,
      description: line.description,
      unitPrice: money(line.unitPrice),
      netAmount: money(line.netAmount),
      ...backlogLineFigures({
        quantity: line.quantity,
        netAmount: line.netAmount,
        deliveredQuantity: delivered.get(line.id) ?? decimal(0),
        invoicedQuantity: invoiced.get(line.id) ?? decimal(0),
      }),
    }));
  });

  const totals = new Map<string, { orders: Set<string>; lineCount: number; delivery: Prisma.Decimal; invoice: Prisma.Decimal }>();
  for (const row of rows) {
    const total = totals.get(row.currency.code) ?? { orders: new Set<string>(), lineCount: 0, delivery: decimal(0), invoice: decimal(0) };
    total.orders.add(row.orderId);
    total.lineCount += 1;
    total.delivery = total.delivery.add(row.remainingDeliveryValue);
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
        remainingDeliveryValue: money(total.delivery),
        remainingValue: money(total.invoice),
      })),
  };
}

export type SalesOrderBacklogReport = Awaited<ReturnType<typeof salesOrderBacklog>>;

/**
 * The backlog as a downloadable file, on the same pattern as the budget
 * variance export: same parameters and figures as the report, rendered with
 * the shared table exporters, and audited.
 */
export async function exportSalesOrderBacklog(
  prisma: PrismaClient,
  context: ActorContext,
  query: SalesOrderBacklogQuery,
  format: "csv" | "xlsx" | "pdf",
) {
  const report = await salesOrderBacklog(prisma, context, query);
  const company = await prisma.company.findUnique({ where: { id: context.companyId }, select: { name: true } });
  if (!company) throw new SalesOrderBacklogError("NOT_FOUND");
  const title = `أوامر البيع المفتوحة${report.asOf ? ` حتى ${report.asOf}` : ""}`;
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
    [{ value: "أوامر البيع المفتوحة", style: 1 }],
    [{ value: report.asOf ? `حتى ${report.asOf}` : "كما هي الآن" }],
    ["الأمر", "العميل", "الفرع", "تاريخ العرض", "البند", "الوصف", "العملة", "المطلوب", "المسلّم", "المفوتر", "المتبقي للتسليم", "المتبقي للفوترة", "سعر الوحدة", "صافي البند", "قيمة المتبقي للتسليم", "قيمة المتبقي للفوترة"]
      .map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: row.orderCode ?? row.quotationCode },
      { value: row.customerName },
      { value: row.branch ? `${row.branch.code} - ${row.branch.nameAr}` : "" },
      { value: row.quotationDate },
      numeric(String(row.lineNumber)),
      { value: row.description },
      { value: row.currency.code },
      quantityCell(row.orderedQuantity),
      quantityCell(row.deliveredQuantity),
      quantityCell(row.invoicedQuantity),
      quantityCell(row.remainingDeliveryQuantity),
      quantityCell(row.remainingInvoiceQuantity),
      numeric(row.unitPrice),
      numeric(row.netAmount),
      numeric(row.remainingDeliveryValue),
      numeric(row.remainingValue),
    ]),
    ...report.totalsByCurrency.map((total) => [
      { value: `الإجمالي (${total.currencyCode})`, style: 3 },
      { value: `${total.orderCount} أمر / ${total.lineCount} بند`, style: 3 },
      ...Array.from({ length: 12 }, () => ({ value: "", style: 3 })),
      numeric(total.remainingDeliveryValue, 5),
      numeric(total.remainingValue, 5),
    ]),
  ];
  const content =
    format === "csv" ? tableToCsv(table)
    : format === "xlsx" ? tableToXlsx(table, "أوامر البيع المفتوحة")
    : await tableToPdf(table, title, company.name);
  await appendAudit(prisma, {
    data: {
      companyId: context.companyId,
      actorUserId: context.userId,
      action: "SALES_ORDER_BACKLOG_EXPORTED",
      entityType: "REPORT",
      entityId: "SALES_ORDER_BACKLOG",
      details: {
        format: format.toUpperCase(),
        asOf: query.asOf ?? null,
        customerId: query.customerId?.toString() ?? null,
        branchId: query.branchId?.toString() ?? null,
        rowCount: report.rows.length,
      },
    },
  });
  return { content, filename: `sales-order-backlog${report.asOf ? `-${report.asOf}` : ""}.${format}` };
}
