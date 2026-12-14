import { Prisma, type PrismaClient } from "@prisma/client";
import type { ActorContext } from "../../platform/actor-context.js";
import type { PosSaleDetailQueryPort, PosSaleDetailView, PosSaleQueryPort } from "../pos-types.js";

export class PrismaPosSaleQueryAdapter implements PosSaleQueryPort, PosSaleDetailQueryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async list(
    context: ActorContext,
    input: { page: number; pageSize: number },
  ) {
    const where = { companyId: context.companyId };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.posSale.findMany({
        where,
        include: {
          completedBy: { select: { id: true, displayName: true } },
          salesInvoice: { include: { accountingDocument: true } },
          receipt: { include: { accountingDocument: true } },
        },
        orderBy: [{ completedAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.posSale.count({ where }),
    ]);
    return {
      total,
      data: rows.map((row) => ({
        id: row.id,
        completedAt: row.completedAt,
        completedBy: row.completedBy,
        invoice: {
          id: row.salesInvoice.id,
          documentNumber: row.salesInvoice.accountingDocument.documentNumber,
          documentDate: row.salesInvoice.accountingDocument.documentDate,
          status: row.salesInvoice.accountingDocument.status,
          customerName: row.salesInvoice.customerNameSnapshot,
          total: row.salesInvoice.total,
          baseTotal: row.salesInvoice.baseTotal,
        },
        receipt: {
          id: row.receipt.id,
          documentNumber: row.receipt.accountingDocument.documentNumber,
          status: row.receipt.accountingDocument.status,
        },
      })),
    };
  }

  async get(context: ActorContext, saleId: bigint): Promise<PosSaleDetailView | null> {
    const row = await this.prisma.posSale.findFirst({
      where: { id: saleId, companyId: context.companyId },
      include: {
        completedBy: { select: { id: true, displayName: true } },
        salesInvoice: { include: { accountingDocument: true, lines: { orderBy: { lineNumber: "asc" } } } },
        receipt: { include: { accountingDocument: true } },
        returns: {
          orderBy: [{ completedAt: "asc" }, { id: "asc" }],
          include: {
            lines: true,
            creditNote: { include: { accountingDocument: true } },
            customerRefund: { include: { accountingDocument: true } },
          },
        },
      },
    });
    if (!row) return null;
    const returned = new Map<number, Prisma.Decimal>();
    for (const item of row.returns) {
      for (const line of item.lines) {
        returned.set(line.sourceLineNumber, (returned.get(line.sourceLineNumber) ?? new Prisma.Decimal(0)).add(line.quantity));
      }
    }
    return {
      id: row.id,
      completedAt: row.completedAt,
      completedBy: row.completedBy,
      currencyId: row.salesInvoice.currencyId,
      invoice: {
        id: row.salesInvoice.id,
        documentNumber: row.salesInvoice.accountingDocument.documentNumber,
        documentDate: row.salesInvoice.accountingDocument.documentDate,
        status: row.salesInvoice.accountingDocument.status,
        customerName: row.salesInvoice.customerNameSnapshot,
        total: row.salesInvoice.total,
        baseTotal: row.salesInvoice.baseTotal,
      },
      receipt: {
        id: row.receipt.id,
        documentNumber: row.receipt.accountingDocument.documentNumber,
        status: row.receipt.accountingDocument.status,
      },
      lines: row.salesInvoice.lines.map((line) => ({
        lineNumber: line.lineNumber,
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discountAmount: line.discountAmount,
        taxAmount: line.taxAmount,
        totalAmount: line.totalAmount,
        returnedQuantity: returned.get(line.lineNumber) ?? new Prisma.Decimal(0),
      })),
      returns: row.returns.map((item) => ({
        id: item.id,
        completedAt: item.completedAt,
        reason: item.reason,
        creditNote: {
          id: item.creditNote.id,
          documentNumber: item.creditNote.accountingDocument.documentNumber,
          status: item.creditNote.accountingDocument.status,
          total: item.creditNote.total,
        },
        refund: {
          id: item.customerRefund.id,
          documentNumber: item.customerRefund.accountingDocument.documentNumber,
          status: item.customerRefund.accountingDocument.status,
          amount: item.customerRefund.amount,
        },
      })),
    };
  }

  async soldLines(tx: Prisma.TransactionClient, companyId: bigint, salesInvoiceId: bigint) {
    return tx.salesInvoiceLine.findMany({
      where: { companyId, salesInvoiceId },
      select: { lineNumber: true, quantity: true },
      orderBy: { lineNumber: "asc" },
    });
  }
}
