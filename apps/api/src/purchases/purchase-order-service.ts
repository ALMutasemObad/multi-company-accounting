import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import type { PurchaseInvoiceImportPort } from "./purchase-invoice-ports.js";
import { exportPurchaseOrderBacklog, purchaseOrderBacklog, type PurchaseOrderBacklogQuery } from "./purchase-order-backlog.js";

/**
 * ADR-033: a purchase order is a supplier commitment with no ledger effect.
 * Invoices are drafted from approved orders through the Purchases invoice port;
 * the order only remembers which quantities each draft consumed.
 *
 * ADR-034: goods receipts record what physically arrived against an approved
 * order. They move no stock and post nothing; stock and value still enter at
 * purchase invoice posting. Their job is the three-way match: a stocked line
 * cannot be invoiced beyond what was received.
 */
export type PurchaseOrderErrorReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "INVALID_SUPPLIER"
  | "INVALID_CURRENCY"
  | "INVALID_WAREHOUSE"
  | "INVALID_INVENTORY_ITEM"
  | "INVALID_ACCOUNT"
  | "INVALID_COST_CENTER"
  | "INVALID_TAX_RATE"
  | "INVALID_LINE"
  | "INVALID_DISCOUNT"
  | "INVALID_DATE"
  | "INVOICE_EXCEEDS_ORDER"
  | "INVOICE_EXCEEDS_RECEIPT"
  | "RECEIPT_EXCEEDS_ORDER"
  | "RECEIPT_ALREADY_INVOICED"
  | "RECEIPT_NOT_FOUND"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class PurchaseOrderError extends Error {
  constructor(public readonly reason: PurchaseOrderErrorReason) {
    super(reason);
  }
}

export type PurchaseOrderLineInput = {
  inventoryItemId?: bigint | null | undefined;
  description: string;
  quantity: string;
  unitPrice: string;
  discountAmount: string;
  debitAccountId: bigint;
  costCenterId?: bigint | null | undefined;
  taxRateId?: bigint | null | undefined;
};

export type PurchaseOrderInput = {
  supplierId: bigint;
  warehouseId?: bigint | null | undefined;
  currencyId: bigint;
  orderDate: string;
  expectedDate?: string | null | undefined;
  notes?: string | null | undefined;
  lines: PurchaseOrderLineInput[];
};

export type PurchaseReceiptInput = {
  receiptDate: string;
  supplierDeliveryNote?: string | null | undefined;
  notes?: string | null | undefined;
  lines: Array<{ lineNumber: number; quantity: string }>;
};

export type PurchaseOrderInvoiceInput = {
  fiscalPeriodId: bigint;
  documentDate: string;
  dueDate: string;
  exchangeRate: string;
  supplierInvoiceNumber?: string | null | undefined;
  lines: Array<{ lineNumber: number; quantity: string }>;
};

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const money = (value: Prisma.Decimal.Value) => decimal(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const optionalId = (value: bigint | null | undefined) => value ?? null;
const live = { notIn: ["CANCELLED", "REVERSED"] as Array<"CANCELLED" | "REVERSED"> };

const include = {
  lines: { orderBy: { lineNumber: "asc" as const } },
  currency: { select: { id: true, code: true } },
  warehouse: { select: { id: true, code: true, nameAr: true } },
  invoices: {
    orderBy: { id: "asc" as const },
    include: {
      lines: true,
      purchaseInvoice: { select: { id: true, total: true, accountingDocument: { select: { documentNumber: true, status: true } } } },
    },
  },
  receipts: { orderBy: { id: "asc" as const }, include: { lines: true } },
} satisfies Prisma.PurchaseOrderInclude;

type OrderRecord = Prisma.PurchaseOrderGetPayload<{ include: typeof include }>;

export class PurchaseOrderService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly invoices: PurchaseInvoiceImportPort) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: OrderRecord["status"] | undefined; supplierId?: bigint | undefined; search?: string | undefined }) {
    const where: Prisma.PurchaseOrderWhereInput = {
      companyId: context.companyId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.supplierId ? { supplierId: input.supplierId } : {}),
      ...(input.search ? { OR: [{ code: { contains: input.search } }, { supplierNameSnapshot: { contains: input.search } }] } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchaseOrder.findMany({
        where,
        include,
        orderBy: [{ orderDate: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    return { data: rows.map(PurchaseOrderService.json), total };
  }

  /** ADR-084: the open purchase-order backlog report and its export. */
  backlog(context: ActorContext, query: PurchaseOrderBacklogQuery) {
    return purchaseOrderBacklog(this.prisma, context, query);
  }

  exportBacklog(context: ActorContext, query: PurchaseOrderBacklogQuery, format: "csv" | "xlsx" | "pdf") {
    return exportPurchaseOrderBacklog(this.prisma, context, query, format);
  }

  async get(context: ActorContext, id: bigint) {
    const row = await this.prisma.purchaseOrder.findFirst({ where: { id, companyId: context.companyId }, include });
    if (!row) throw new PurchaseOrderError("NOT_FOUND");
    return PurchaseOrderService.json(row);
  }

  async create(context: ActorContext, input: PurchaseOrderInput) {
    return this.prisma.$transaction((tx) => this.createDraftInTransaction(tx, context, input));
  }

  /**
   * Creates a draft order on the caller's transaction. ADR-092 uses it to turn an approved
   * purchase request into an order atomically with the request's own transition.
   */
  async createDraftInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: PurchaseOrderInput, details?: Record<string, string>) {
    const prepared = await this.prepare(tx, context.companyId, input);
    const code = await reserveMasterDataCode(tx, context.companyId, "PURCHASE_ORDER");
    const created = await tx.purchaseOrder.create({
      data: { companyId: context.companyId, code, ...prepared.header, createdById: context.userId },
    });
    await tx.purchaseOrderLine.createMany({ data: prepared.lines.map((line) => ({ ...line, companyId: context.companyId, purchaseOrderId: created.id })) });
    const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id: created.id, companyId: context.companyId } }, include });
    await this.audit(tx, context, "PURCHASE_ORDER_CREATED", order.id, { code, ...details });
    return PurchaseOrderService.json(order);
  }

  async update(context: ActorContext, id: bigint, version: number, input: PurchaseOrderInput) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "DRAFT") throw new PurchaseOrderError("INVALID_STATE");
      if (current.version !== version) throw new PurchaseOrderError("VERSION_CONFLICT");
      const prepared = await this.prepare(tx, context.companyId, input);
      await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id, companyId: context.companyId } });
      await tx.purchaseOrder.update({ where: { id_companyId: { id, companyId: context.companyId } }, data: { ...prepared.header, version: { increment: 1 } } });
      await tx.purchaseOrderLine.createMany({ data: prepared.lines.map((line) => ({ ...line, companyId: context.companyId, purchaseOrderId: id })) });
      const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
      await this.audit(tx, context, "PURCHASE_ORDER_UPDATED", order.id);
      return PurchaseOrderService.json(order);
    });
  }

  approve(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["DRAFT"], "APPROVED", "PURCHASE_ORDER_APPROVED", {
      approvedById: context.userId,
      approvedAt: new Date(),
    });
  }

  close(context: ActorContext, id: bigint, version: number) {
    return this.transition(context, id, version, ["APPROVED"], "CLOSED", "PURCHASE_ORDER_CLOSED", { closedAt: new Date() });
  }

  cancel(context: ActorContext, id: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      // An order that already fed a live invoice is closed, not cancelled, so its history stays true.
      if (current.status === "APPROVED" && await this.hasLiveInvoices(tx, context.companyId, id)) throw new PurchaseOrderError("INVALID_STATE");
      return this.applyTransition(tx, context, current, version, ["DRAFT", "APPROVED"], "CANCELLED", "PURCHASE_ORDER_CANCELLED", {
        cancelledAt: new Date(),
        cancelReason: reason.trim(),
      });
    });
  }

  /** Drafts one purchase invoice from the chosen open quantities of an approved order. */
  createInvoice(context: ActorContext, id: bigint, input: PurchaseOrderInvoiceInput, idempotencyKey: string) {
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "CREATE_PURCHASE_ORDER_INVOICE",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ id: id.toString(), ...input, fiscalPeriodId: input.fiscalPeriodId.toString(), supplierInvoiceNumber: input.supplierInvoiceNumber ?? null }),
        errors: {
          mismatch: () => new PurchaseOrderError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PurchaseOrderError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        // Lock order: idempotency record, then this order, then the invoice's period and sequence.
        const current = await this.lock(tx, context.companyId, id);
        if (current.status !== "APPROVED") throw new PurchaseOrderError("INVALID_STATE");
        const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
        if (input.lines.length === 0 || new Set(input.lines.map((line) => line.lineNumber)).size !== input.lines.length) {
          throw new PurchaseOrderError("INVALID_LINE");
        }
        const used = PurchaseOrderService.invoicedByLine(order);
        const received = PurchaseOrderService.receivedByLine(order);
        const chosen = input.lines.map((requested) => {
          const line = order.lines.find((candidate) => candidate.lineNumber === requested.lineNumber);
          const quantity = decimal(requested.quantity);
          if (!line || quantity.lte(0)) throw new PurchaseOrderError("INVALID_LINE");
          const after = (used.get(line.id) ?? decimal(0)).add(quantity);
          if (after.gt(line.quantity)) throw new PurchaseOrderError("INVOICE_EXCEEDS_ORDER");
          // Three-way match (ADR-034): stocked lines are billed only for what arrived.
          if (line.inventoryItemId && after.gt(received.get(line.id) ?? decimal(0))) throw new PurchaseOrderError("INVOICE_EXCEEDS_RECEIPT");
          const full = quantity.eq(line.quantity);
          return {
            line,
            quantity,
            // A partial quantity takes a proportional share of the line discount.
            discount: full ? line.discountAmount : money(line.discountAmount.mul(quantity).div(line.quantity)),
          };
        });
        const draft = await this.invoices.createImportedDraft(tx, context, {
          documentType: "PURCHASE_INVOICE",
          fiscalPeriodId: input.fiscalPeriodId,
          documentDate: input.documentDate,
          dueDate: input.dueDate,
          description: `${order.code} — ${order.supplierNameSnapshot}`,
          supplierId: order.supplierId,
          warehouseId: order.warehouseId,
          supplierInvoiceNumber: input.supplierInvoiceNumber ?? null,
          currencyId: order.currencyId,
          exchangeRate: input.exchangeRate,
          notes: `PO ${order.code}`,
          lines: chosen.map(({ line, quantity, discount }) => ({
            inventoryItemId: line.inventoryItemId,
            description: line.description,
            quantity: quantity.toFixed(6),
            unitPrice: line.unitPrice.toFixed(4),
            discountAmount: discount.toFixed(4),
            debitAccountId: line.debitAccountId,
            costCenterId: line.costCenterId,
            taxRateId: line.taxRateId,
          })),
        }, "PURCHASE_ORDER");
        const link = await tx.purchaseOrderInvoice.create({
          data: { companyId: context.companyId, purchaseOrderId: id, purchaseInvoiceId: draft.id, createdById: context.userId },
        });
        await tx.purchaseOrderInvoiceLine.createMany({
          data: chosen.map(({ line, quantity }) => ({
            companyId: context.companyId,
            purchaseOrderInvoiceId: link.id,
            purchaseOrderLineId: line.id,
            quantity,
          })),
        });
        await this.audit(tx, context, "PURCHASE_ORDER_INVOICED", id, { purchaseInvoiceId: draft.id.toString() });
        const refreshed = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
        return { purchaseInvoiceId: draft.id.toString(), order: PurchaseOrderService.json(refreshed) };
      },
    );
  }

  /** Records goods that arrived against an approved order (ADR-034). No stock or ledger effect. */
  createReceipt(context: ActorContext, id: bigint, input: PurchaseReceiptInput, idempotencyKey: string) {
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "CREATE_PURCHASE_RECEIPT",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ id: id.toString(), ...input, supplierDeliveryNote: input.supplierDeliveryNote ?? null, notes: input.notes ?? null }),
        errors: {
          mismatch: () => new PurchaseOrderError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PurchaseOrderError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        // Lock order: idempotency record, then this order, then the code sequence.
        const current = await this.lock(tx, context.companyId, id);
        if (current.status !== "APPROVED") throw new PurchaseOrderError("INVALID_STATE");
        const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
        if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.receiptDate) || asDate(input.receiptDate) < order.orderDate) throw new PurchaseOrderError("INVALID_DATE");
        if (input.lines.length === 0 || new Set(input.lines.map((line) => line.lineNumber)).size !== input.lines.length) {
          throw new PurchaseOrderError("INVALID_LINE");
        }
        const received = PurchaseOrderService.receivedByLine(order);
        const chosen = input.lines.map((requested) => {
          const line = order.lines.find((candidate) => candidate.lineNumber === requested.lineNumber);
          const quantity = decimal(requested.quantity);
          if (!line || quantity.lte(0)) throw new PurchaseOrderError("INVALID_LINE");
          if ((received.get(line.id) ?? decimal(0)).add(quantity).gt(line.quantity)) throw new PurchaseOrderError("RECEIPT_EXCEEDS_ORDER");
          return { line, quantity };
        });
        const code = await reserveMasterDataCode(tx, context.companyId, "PURCHASE_RECEIPT");
        const receipt = await tx.purchaseReceipt.create({
          data: {
            companyId: context.companyId,
            purchaseOrderId: id,
            code,
            receiptDate: asDate(input.receiptDate),
            supplierDeliveryNote: input.supplierDeliveryNote?.trim() || null,
            notes: input.notes?.trim() || null,
            createdById: context.userId,
          },
        });
        await tx.purchaseReceiptLine.createMany({
          data: chosen.map(({ line, quantity }) => ({ companyId: context.companyId, purchaseReceiptId: receipt.id, purchaseOrderLineId: line.id, quantity })),
        });
        await this.audit(tx, context, "PURCHASE_ORDER_RECEIVED", id, { purchaseReceiptId: receipt.id.toString(), code });
        const refreshed = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
        return { purchaseReceiptId: receipt.id.toString(), order: PurchaseOrderService.json(refreshed) };
      },
    );
  }

  /** Cancels a receipt unless live invoices already rely on its quantities. */
  cancelReceipt(context: ActorContext, id: bigint, receiptId: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "APPROVED") throw new PurchaseOrderError("INVALID_STATE");
      const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
      const receipt = order.receipts.find((candidate) => candidate.id === receiptId);
      if (!receipt) throw new PurchaseOrderError("RECEIPT_NOT_FOUND");
      if (receipt.status !== "RECEIVED") throw new PurchaseOrderError("INVALID_STATE");
      if (receipt.version !== version) throw new PurchaseOrderError("VERSION_CONFLICT");
      const received = PurchaseOrderService.receivedByLine(order);
      const invoiced = PurchaseOrderService.invoicedByLine(order);
      for (const line of receipt.lines) {
        const orderLine = order.lines.find((candidate) => candidate.id === line.purchaseOrderLineId);
        if (!orderLine?.inventoryItemId) continue;
        const left = (received.get(line.purchaseOrderLineId) ?? decimal(0)).sub(line.quantity);
        if (left.lt(invoiced.get(line.purchaseOrderLineId) ?? decimal(0))) throw new PurchaseOrderError("RECEIPT_ALREADY_INVOICED");
      }
      await tx.purchaseReceipt.update({
        where: { id_companyId: { id: receiptId, companyId: context.companyId } },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: context.userId, cancelReason: reason.trim(), version: { increment: 1 } },
      });
      await this.audit(tx, context, "PURCHASE_RECEIPT_CANCELLED", id, { purchaseReceiptId: receiptId.toString() });
      const refreshed = await tx.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId: context.companyId } }, include });
      return PurchaseOrderService.json(refreshed);
    });
  }

  private async transition(
    context: ActorContext,
    id: bigint,
    version: number,
    from: OrderRecord["status"][],
    to: OrderRecord["status"],
    action: string,
    data: Prisma.PurchaseOrderUncheckedUpdateInput,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      return this.applyTransition(tx, context, current, version, from, to, action, data);
    });
  }

  private async applyTransition(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    current: { id: bigint; status: OrderRecord["status"]; version: number },
    version: number,
    from: OrderRecord["status"][],
    to: OrderRecord["status"],
    action: string,
    data: Prisma.PurchaseOrderUncheckedUpdateInput,
  ) {
    if (!from.includes(current.status)) throw new PurchaseOrderError("INVALID_STATE");
    if (current.version !== version) throw new PurchaseOrderError("VERSION_CONFLICT");
    const order = await tx.purchaseOrder.update({
      where: { id_companyId: { id: current.id, companyId: context.companyId } },
      data: { ...data, status: to, version: { increment: 1 } },
      include,
    });
    await this.audit(tx, context, action, order.id);
    return PurchaseOrderService.json(order);
  }

  private async lock(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const rows = await tx.$queryRaw<Array<{ id: bigint; status: OrderRecord["status"]; version: number }>>(
      Prisma.sql`SELECT id, status, version FROM purchase_orders WHERE id=${id} AND company_id=${companyId} FOR UPDATE`,
    );
    const row = rows[0];
    if (!row) throw new PurchaseOrderError("NOT_FOUND");
    return { ...row, version: Number(row.version) };
  }

  private async hasLiveInvoices(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    return (await tx.purchaseOrderInvoice.count({
      where: { companyId, purchaseOrderId: id, purchaseInvoice: { accountingDocument: { status: live } } },
    })) > 0;
  }

  private async prepare(tx: Prisma.TransactionClient, companyId: bigint, input: PurchaseOrderInput) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.orderDate) || (input.expectedDate && input.expectedDate < input.orderDate)) {
      throw new PurchaseOrderError("INVALID_DATE");
    }
    if (input.lines.length === 0 || input.lines.length > 200) throw new PurchaseOrderError("INVALID_LINE");
    const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, companyId, isActive: true }, select: { id: true, nameAr: true } });
    if (!supplier) throw new PurchaseOrderError("INVALID_SUPPLIER");
    if (!(await tx.currency.findUnique({ where: { id: input.currencyId }, select: { id: true } }))) throw new PurchaseOrderError("INVALID_CURRENCY");
    const warehouseId = optionalId(input.warehouseId);
    if (warehouseId && !(await tx.warehouse.findFirst({ where: { id: warehouseId, companyId, isActive: true }, select: { id: true } }))) {
      throw new PurchaseOrderError("INVALID_WAREHOUSE");
    }
    const ids = (pick: (line: PurchaseOrderLineInput) => bigint | null | undefined) =>
      [...new Set(input.lines.map(pick).filter((value): value is bigint => value !== null && value !== undefined))];
    const expect = async (count: Promise<number>, wanted: number, reason: PurchaseOrderErrorReason) => {
      if ((await count) !== wanted) throw new PurchaseOrderError(reason);
    };
    const items = ids((line) => line.inventoryItemId);
    const accounts = ids((line) => line.debitAccountId);
    const centers = ids((line) => line.costCenterId);
    const taxes = ids((line) => line.taxRateId);
    if (items.length && !warehouseId) throw new PurchaseOrderError("INVALID_WAREHOUSE");
    await expect(tx.inventoryItem.count({ where: { companyId, id: { in: items }, isActive: true } }), items.length, "INVALID_INVENTORY_ITEM");
    await expect(tx.account.count({ where: { companyId, id: { in: accounts }, isActive: true, allowsPosting: true } }), accounts.length, "INVALID_ACCOUNT");
    await expect(tx.costCenter.count({ where: { companyId, id: { in: centers }, isActive: true } }), centers.length, "INVALID_COST_CENTER");
    await expect(tx.taxRate.count({ where: { companyId, id: { in: taxes }, isActive: true } }), taxes.length, "INVALID_TAX_RATE");
    const lines = input.lines.map((line, index) => {
      const quantity = decimal(line.quantity);
      const unitPrice = money(line.unitPrice);
      const discountAmount = money(line.discountAmount);
      if (quantity.lte(0) || unitPrice.lt(0) || !line.description.trim()) throw new PurchaseOrderError("INVALID_LINE");
      const gross = money(quantity.mul(unitPrice));
      if (discountAmount.lt(0) || discountAmount.gt(gross)) throw new PurchaseOrderError("INVALID_DISCOUNT");
      return {
        lineNumber: index + 1,
        inventoryItemId: optionalId(line.inventoryItemId),
        description: line.description.trim(),
        quantity,
        unitPrice,
        discountAmount,
        netAmount: gross.sub(discountAmount),
        debitAccountId: line.debitAccountId,
        costCenterId: optionalId(line.costCenterId),
        taxRateId: optionalId(line.taxRateId),
      };
    });
    return {
      header: {
        supplierId: supplier.id,
        warehouseId,
        currencyId: input.currencyId,
        orderDate: asDate(input.orderDate),
        expectedDate: input.expectedDate ? asDate(input.expectedDate) : null,
        supplierNameSnapshot: supplier.nameAr,
        total: lines.reduce((sum, line) => sum.add(line.netAmount), decimal(0)),
        notes: input.notes?.trim() || null,
      },
      lines,
    };
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details?: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "PURCHASE_ORDER",
        entityId: id.toString(),
        ...(details === undefined ? {} : { details }),
      },
    });
  }

  /** Quantities consumed by invoices that are not cancelled or reversed. */
  static invoicedByLine(order: OrderRecord) {
    const used = new Map<bigint, Prisma.Decimal>();
    for (const invoice of order.invoices) {
      if (live.notIn.includes(invoice.purchaseInvoice.accountingDocument.status as "CANCELLED" | "REVERSED")) continue;
      for (const line of invoice.lines) used.set(line.purchaseOrderLineId, (used.get(line.purchaseOrderLineId) ?? decimal(0)).add(line.quantity));
    }
    return used;
  }

  /** Quantities on receipts that are not cancelled. */
  static receivedByLine(order: OrderRecord) {
    const received = new Map<bigint, Prisma.Decimal>();
    for (const receipt of order.receipts) {
      if (receipt.status !== "RECEIVED") continue;
      for (const line of receipt.lines) received.set(line.purchaseOrderLineId, (received.get(line.purchaseOrderLineId) ?? decimal(0)).add(line.quantity));
    }
    return received;
  }

  static json(order: OrderRecord) {
    const used = PurchaseOrderService.invoicedByLine(order);
    const received = PurchaseOrderService.receivedByLine(order);
    return {
      id: order.id.toString(),
      code: order.code,
      status: order.status,
      supplierId: order.supplierId.toString(),
      supplierName: order.supplierNameSnapshot,
      warehouse: order.warehouse ? { id: order.warehouse.id.toString(), code: order.warehouse.code, nameAr: order.warehouse.nameAr } : null,
      currency: { id: order.currency.id.toString(), code: order.currency.code },
      orderDate: day(order.orderDate)!,
      expectedDate: day(order.expectedDate),
      total: order.total.toFixed(4),
      notes: order.notes,
      approvedAt: order.approvedAt?.toISOString() ?? null,
      closedAt: order.closedAt?.toISOString() ?? null,
      cancelledAt: order.cancelledAt?.toISOString() ?? null,
      cancelReason: order.cancelReason,
      version: order.version,
      lines: order.lines.map((line) => ({
        lineNumber: line.lineNumber,
        inventoryItemId: line.inventoryItemId?.toString() ?? null,
        description: line.description,
        quantity: line.quantity.toFixed(6),
        unitPrice: line.unitPrice.toFixed(4),
        discountAmount: line.discountAmount.toFixed(4),
        netAmount: line.netAmount.toFixed(4),
        debitAccountId: line.debitAccountId.toString(),
        costCenterId: line.costCenterId?.toString() ?? null,
        taxRateId: line.taxRateId?.toString() ?? null,
        invoicedQuantity: (used.get(line.id) ?? decimal(0)).toFixed(6),
        receivedQuantity: (received.get(line.id) ?? decimal(0)).toFixed(6),
      })),
      invoices: order.invoices.map((invoice) => ({
        purchaseInvoiceId: invoice.purchaseInvoice.id.toString(),
        documentNumber: invoice.purchaseInvoice.accountingDocument.documentNumber,
        status: invoice.purchaseInvoice.accountingDocument.status,
        total: invoice.purchaseInvoice.total.toFixed(4),
        createdAt: invoice.createdAt.toISOString(),
      })),
      receipts: order.receipts.map((receipt) => {
        const numbers = new Map(order.lines.map((line) => [line.id, line.lineNumber]));
        return {
          id: receipt.id.toString(),
          code: receipt.code,
          status: receipt.status,
          receiptDate: day(receipt.receiptDate)!,
          supplierDeliveryNote: receipt.supplierDeliveryNote,
          notes: receipt.notes,
          cancelledAt: receipt.cancelledAt?.toISOString() ?? null,
          cancelReason: receipt.cancelReason,
          version: receipt.version,
          createdAt: receipt.createdAt.toISOString(),
          lines: receipt.lines.map((line) => ({ lineNumber: numbers.get(line.purchaseOrderLineId)!, quantity: line.quantity.toFixed(6) })),
        };
      }),
    };
  }
}
