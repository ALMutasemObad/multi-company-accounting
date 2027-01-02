import { Prisma, type PrismaClient } from "@prisma/client";
import { computeOrderAvailability, loadOrderForAvailability, salesOrderAvailability, type SalesOrderStockPort } from "./sales-order-availability.js";
import { blocksConfirmOnShortage, getSalesOrderSettings, updateSalesOrderSettings } from "./sales-order-settings.js";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { lockMasterDataCodeSequence, reserveMasterDataCode } from "../platform/master-data-code-service.js";
import type { SalesInvoiceImportPort } from "./sales-invoice-ports.js";
import { exportSalesOrderBacklog, salesOrderBacklog, type SalesOrderBacklogQuery } from "./sales-order-backlog.js";

/**
 * ADR-075: a quotation is a customer offer; confirming it turns the same record
 * into a sales order with its own code. Neither writes a journal, a receivable
 * or a stock movement. Sales invoices are drafted from a confirmed order through
 * the Sales invoice port, and the order remembers which quantities each draft
 * consumed. Posting, tax, receivable and stock issue stay on the invoice path.
 *
 * ADR-080: delivery notes record what was handed to the customer against a
 * confirmed order. They write nothing to the ledger or to stock, and they do
 * not limit invoicing: a company may bill before or after it delivers.
 */
export type SalesOrderErrorReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "INVALID_CUSTOMER"
  | "INVALID_CURRENCY"
  | "INVALID_WAREHOUSE"
  | "INVALID_INVENTORY_ITEM"
  | "INVALID_ACCOUNT"
  | "INVALID_COST_CENTER"
  | "INVALID_TAX_RATE"
  | "INVALID_LINE"
  | "INVALID_DISCOUNT"
  | "INVALID_DATE"
  | "QUOTATION_EXPIRED"
  | "STOCK_SHORTAGE"
  | "WAREHOUSE_REQUIRED"
  | "INVOICE_EXCEEDS_ORDER"
  | "DELIVERY_EXCEEDS_ORDER"
  | "DELIVERY_NOT_FOUND"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class SalesOrderError extends Error {
  constructor(public readonly reason: SalesOrderErrorReason) {
    super(reason);
  }
}

export type SalesOrderLineInput = {
  inventoryItemId?: bigint | null | undefined;
  description: string;
  quantity: string;
  unitPrice: string;
  discountAmount: string;
  revenueAccountId: bigint;
  costCenterId?: bigint | null | undefined;
  taxRateId?: bigint | null | undefined;
};

export type SalesOrderInput = {
  customerId: bigint;
  warehouseId?: bigint | null | undefined;
  currencyId: bigint;
  quotationDate: string;
  validUntil?: string | null | undefined;
  notes?: string | null | undefined;
  lines: SalesOrderLineInput[];
};

export type SalesOrderInvoiceInput = {
  fiscalPeriodId: bigint;
  documentDate: string;
  dueDate: string;
  exchangeRate: string;
  lines: Array<{ lineNumber: number; quantity: string }>;
};

export type SalesDeliveryInput = {
  deliveryDate: string;
  receivedBy?: string | null | undefined;
  notes?: string | null | undefined;
  lines: Array<{ lineNumber: number; quantity: string }>;
};

type Status = "DRAFT" | "SENT" | "CONFIRMED" | "CLOSED" | "CANCELLED";

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const money = (value: Prisma.Decimal.Value) => decimal(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const optionalId = (value: bigint | null | undefined) => value ?? null;
const isoDay = /^\d{4}-\d{2}-\d{2}$/u;
const dead = ["CANCELLED", "REVERSED"];

/** The calendar day in the company's own time zone, as YYYY-MM-DD. */
export function companyLocalDate(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const field = (name: string) => parts.find((part) => part.type === name)?.value;
  return `${field("year")}-${field("month")}-${field("day")}`;
}

const include = {
  lines: { orderBy: { lineNumber: "asc" as const } },
  currency: { select: { id: true, code: true } },
  warehouse: { select: { id: true, code: true, nameAr: true } },
  invoices: {
    orderBy: { id: "asc" as const },
    include: {
      lines: true,
      salesInvoice: { select: { id: true, total: true, accountingDocument: { select: { documentNumber: true, status: true } } } },
    },
  },
  deliveries: { orderBy: { id: "asc" as const }, include: { lines: true } },
} satisfies Prisma.SalesOrderInclude;

type OrderRecord = Prisma.SalesOrderGetPayload<{ include: typeof include }>;

export class SalesOrderService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly invoices: SalesInvoiceImportPort,
    private readonly clock: () => Date = () => new Date(),
    private readonly stock: SalesOrderStockPort | null = null,
  ) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: Status | undefined; customerId?: bigint | undefined; search?: string | undefined }) {
    const where: Prisma.SalesOrderWhereInput = {
      companyId: context.companyId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.search
        ? { OR: [{ quotationCode: { contains: input.search } }, { orderCode: { contains: input.search } }, { customerNameSnapshot: { contains: input.search } }] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.salesOrder.findMany({
        where,
        include,
        orderBy: [{ quotationDate: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.salesOrder.count({ where }),
    ]);
    return { data: rows.map(SalesOrderService.json), total };
  }

  /** ADR-083: the open sales-order backlog report and its export. */
  backlog(context: ActorContext, query: SalesOrderBacklogQuery) {
    return salesOrderBacklog(this.prisma, context, query);
  }

  exportBacklog(context: ActorContext, query: SalesOrderBacklogQuery, format: "csv" | "xlsx" | "pdf") {
    return exportSalesOrderBacklog(this.prisma, context, query, format);
  }

  /** ADR-180: stock availability for the order's stocked lines, computed on read. */
  availability(context: ActorContext, id: bigint) {
    if (!this.stock) throw new Error("SalesOrderService was built without a stock port (ADR-180)");
    return salesOrderAvailability(this.prisma, this.stock, context, id);
  }

  /** ADR-181: the company's opt-in to refusing a confirmation that is short of stock. */
  settings(context: ActorContext) {
    return getSalesOrderSettings(this.prisma, context);
  }

  updateSettings(context: ActorContext, input: { blockConfirmOnShortage: boolean; version: number }) {
    return updateSalesOrderSettings(this.prisma, context, input);
  }

  async get(context: ActorContext, id: bigint) {
    const row = await this.prisma.salesOrder.findFirst({ where: { id, companyId: context.companyId }, include });
    if (!row) throw new SalesOrderError("NOT_FOUND");
    return SalesOrderService.json(row);
  }

  async create(context: ActorContext, input: SalesOrderInput) {
    return this.prisma.$transaction(async (tx) => {
      const prepared = await this.prepare(tx, context.companyId, input);
      const quotationCode = await reserveMasterDataCode(tx, context.companyId, "SALES_QUOTATION");
      const created = await tx.salesOrder.create({
        data: { companyId: context.companyId, quotationCode, ...prepared.header, createdById: context.userId },
      });
      await tx.salesOrderLine.createMany({ data: prepared.lines.map((line) => ({ ...line, companyId: context.companyId, salesOrderId: created.id })) });
      const order = await this.load(tx, context.companyId, created.id);
      await this.audit(tx, context, "SALES_QUOTATION_CREATED", order.id, { quotationCode });
      return SalesOrderService.json(order);
    });
  }

  /** A quotation can be revised until it is confirmed; a sent one stays sent. */
  async update(context: ActorContext, id: bigint, version: number, input: SalesOrderInput) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "DRAFT" && current.status !== "SENT") throw new SalesOrderError("INVALID_STATE");
      if (current.version !== version) throw new SalesOrderError("VERSION_CONFLICT");
      const prepared = await this.prepare(tx, context.companyId, input);
      await tx.salesOrderLine.deleteMany({ where: { salesOrderId: id, companyId: context.companyId } });
      await tx.salesOrder.update({ where: { id_companyId: { id, companyId: context.companyId } }, data: { ...prepared.header, version: { increment: 1 } } });
      await tx.salesOrderLine.createMany({ data: prepared.lines.map((line) => ({ ...line, companyId: context.companyId, salesOrderId: id })) });
      const order = await this.load(tx, context.companyId, id);
      await this.audit(tx, context, "SALES_QUOTATION_UPDATED", order.id);
      return SalesOrderService.json(order);
    });
  }

  /** Records that the quotation went to the customer. Nothing is sent from here. */
  markSent(context: ActorContext, id: bigint, version: number) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      return this.applyTransition(tx, context, current, version, ["DRAFT"], "SENT", "SALES_QUOTATION_SENT", { sentAt: this.clock() });
    });
  }

  /**
   * The customer accepted: the quotation becomes a sales order with its own code.
   * ADR-181: when the company blocks shortages, a short order is refused unless the
   * caller, whose right to override is checked by the route, gives a reason.
   */
  confirm(context: ActorContext, id: bigint, version: number, shortageOverrideReason?: string) {
    return this.prisma.$transaction(async (tx) => {
      // Lock order: this order, then the order code sequence.
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "DRAFT" && current.status !== "SENT") throw new SalesOrderError("INVALID_STATE");
      if (current.version !== version) throw new SalesOrderError("VERSION_CONFLICT");
      const row = await tx.salesOrder.findUniqueOrThrow({
        where: { id_companyId: { id, companyId: context.companyId } },
        select: { validUntil: true, company: { select: { timezone: true } } },
      });
      if (row.validUntil && day(row.validUntil)! < companyLocalDate(this.clock(), row.company.timezone)) throw new SalesOrderError("QUOTATION_EXPIRED");
      // Held before the check, so two confirmations cannot both count the same stock;
      // a refused one uses no number.
      await lockMasterDataCodeSequence(tx, context.companyId, "SALES_ORDER");
      const overridden = await this.shortageAtConfirm(tx, context.companyId, id);
      if (overridden) {
        if (!shortageOverrideReason) throw new SalesOrderError(overridden.reason);
        await this.audit(tx, context, "SALES_ORDER_SHORTAGE_OVERRIDDEN", id, {
          reason: shortageOverrideReason, warehouseId: overridden.warehouseId, lines: overridden.lines,
        });
      }
      const orderCode = await reserveMasterDataCode(tx, context.companyId, "SALES_ORDER");
      return this.applyTransition(tx, context, current, version, ["DRAFT", "SENT"], "CONFIRMED", "SALES_ORDER_CONFIRMED", {
        orderCode,
        confirmedById: context.userId,
        confirmedAt: this.clock(),
      });
      // Each statement must see what a confirmation that just released the lock reserved;
      // a REPEATABLE READ snapshot could predate the wait.
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  /** Null when the company does not block shortages or the order has none. */
  private async shortageAtConfirm(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    if (!(await blocksConfirmOnShortage(tx, companyId))) return null;
    if (!this.stock) throw new Error("SalesOrderService was built without a stock port (ADR-180)");
    const order = await loadOrderForAvailability(tx, companyId, id);
    if (!order) throw new SalesOrderError("NOT_FOUND");
    const availability = await computeOrderAvailability(tx, this.stock, companyId, order);
    const lines = availability.lines
      .filter((line) => line.status === "SHORT" || line.status === "NO_WAREHOUSE")
      .map((line) => ({
        lineNumber: line.lineNumber,
        inventoryItemId: line.inventoryItemId,
        requiredQuantity: line.requiredQuantity,
        availableQuantity: line.availableQuantity,
        // Without a warehouse there is no measured shortage to record.
        shortageQuantity: line.status === "SHORT" ? line.shortageQuantity : null,
      }));
    if (lines.length === 0) return null;
    return {
      reason: availability.warehouseId === null ? "WAREHOUSE_REQUIRED" as const : "STOCK_SHORTAGE" as const,
      warehouseId: availability.warehouseId,
      lines,
    };
  }

  close(context: ActorContext, id: bigint, version: number) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      return this.applyTransition(tx, context, current, version, ["CONFIRMED"], "CLOSED", "SALES_ORDER_CLOSED", { closedAt: this.clock() });
    });
  }

  cancel(context: ActorContext, id: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      // An order that already fed a live invoice is closed, not cancelled, so its history stays true.
      if (current.status === "CONFIRMED" && await this.hasLiveInvoices(tx, context.companyId, id)) throw new SalesOrderError("INVALID_STATE");
      return this.applyTransition(tx, context, current, version, ["DRAFT", "SENT", "CONFIRMED"], "CANCELLED", "SALES_ORDER_CANCELLED", {
        cancelledAt: this.clock(),
        cancelReason: reason.trim(),
      });
    });
  }

  /** Drafts one sales invoice from the chosen open quantities of a confirmed order. */
  createInvoice(context: ActorContext, id: bigint, input: SalesOrderInvoiceInput, idempotencyKey: string) {
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "CREATE_SALES_ORDER_INVOICE",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ id: id.toString(), ...input, fiscalPeriodId: input.fiscalPeriodId.toString() }),
        errors: {
          mismatch: () => new SalesOrderError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new SalesOrderError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        // Lock order: idempotency record, then this order, then the invoice's period and sequence.
        const current = await this.lock(tx, context.companyId, id);
        if (current.status !== "CONFIRMED") throw new SalesOrderError("INVALID_STATE");
        const order = await this.load(tx, context.companyId, id);
        if (input.lines.length === 0 || new Set(input.lines.map((line) => line.lineNumber)).size !== input.lines.length) {
          throw new SalesOrderError("INVALID_LINE");
        }
        const used = SalesOrderService.invoicedByLine(order);
        const chosen = input.lines.map((requested) => {
          const line = order.lines.find((candidate) => candidate.lineNumber === requested.lineNumber);
          const quantity = decimal(requested.quantity);
          if (!line || quantity.lte(0)) throw new SalesOrderError("INVALID_LINE");
          if ((used.get(line.id) ?? decimal(0)).add(quantity).gt(line.quantity)) throw new SalesOrderError("INVOICE_EXCEEDS_ORDER");
          return {
            line,
            quantity,
            // A partial quantity takes a proportional share of the line discount.
            discount: quantity.eq(line.quantity) ? line.discountAmount : money(line.discountAmount.mul(quantity).div(line.quantity)),
          };
        });
        const draft = await this.invoices.createImportedDraft(tx, context, {
          documentType: "SALES_INVOICE",
          fiscalPeriodId: input.fiscalPeriodId,
          documentDate: input.documentDate,
          dueDate: input.dueDate,
          description: `${order.orderCode} — ${order.customerNameSnapshot}`,
          customerId: order.customerId,
          warehouseId: order.warehouseId,
          sourceInvoiceId: null,
          currencyId: order.currencyId,
          exchangeRate: input.exchangeRate,
          customerAddress: null,
          notes: `SO ${order.orderCode}`,
          lines: chosen.map(({ line, quantity, discount }) => ({
            inventoryItemId: line.inventoryItemId,
            description: line.description,
            quantity: quantity.toFixed(6),
            unitPrice: line.unitPrice.toFixed(4),
            discountAmount: discount.toFixed(4),
            revenueAccountId: line.revenueAccountId,
            costCenterId: line.costCenterId,
            taxRateId: line.taxRateId,
          })),
        }, "SALES_ORDER");
        const link = await tx.salesOrderInvoice.create({
          data: { companyId: context.companyId, salesOrderId: id, salesInvoiceId: draft.id, createdById: context.userId },
        });
        await tx.salesOrderInvoiceLine.createMany({
          data: chosen.map(({ line, quantity }) => ({ companyId: context.companyId, salesOrderInvoiceId: link.id, salesOrderLineId: line.id, quantity })),
        });
        await this.audit(tx, context, "SALES_ORDER_INVOICED", id, { salesInvoiceId: draft.id.toString() });
        return { salesInvoiceId: draft.id.toString(), order: SalesOrderService.json(await this.load(tx, context.companyId, id)) };
      },
    );
  }

  /** Records goods handed to the customer against a confirmed order (ADR-080). No stock or ledger effect. */
  createDelivery(context: ActorContext, id: bigint, input: SalesDeliveryInput, idempotencyKey: string) {
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "CREATE_SALES_DELIVERY",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ id: id.toString(), ...input, receivedBy: input.receivedBy ?? null, notes: input.notes ?? null }),
        errors: {
          mismatch: () => new SalesOrderError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new SalesOrderError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        // Lock order: idempotency record, then this order, then the code sequence.
        const current = await this.lock(tx, context.companyId, id);
        if (current.status !== "CONFIRMED") throw new SalesOrderError("INVALID_STATE");
        const order = await this.load(tx, context.companyId, id);
        if (!isoDay.test(input.deliveryDate) || asDate(input.deliveryDate) < order.quotationDate) throw new SalesOrderError("INVALID_DATE");
        if (input.lines.length === 0 || new Set(input.lines.map((line) => line.lineNumber)).size !== input.lines.length) {
          throw new SalesOrderError("INVALID_LINE");
        }
        const delivered = SalesOrderService.deliveredByLine(order);
        const chosen = input.lines.map((requested) => {
          const line = order.lines.find((candidate) => candidate.lineNumber === requested.lineNumber);
          const quantity = decimal(requested.quantity);
          if (!line || quantity.lte(0)) throw new SalesOrderError("INVALID_LINE");
          if ((delivered.get(line.id) ?? decimal(0)).add(quantity).gt(line.quantity)) throw new SalesOrderError("DELIVERY_EXCEEDS_ORDER");
          return { line, quantity };
        });
        const code = await reserveMasterDataCode(tx, context.companyId, "SALES_DELIVERY");
        const delivery = await tx.salesDelivery.create({
          data: {
            companyId: context.companyId,
            salesOrderId: id,
            code,
            deliveryDate: asDate(input.deliveryDate),
            receivedBy: input.receivedBy?.trim() || null,
            notes: input.notes?.trim() || null,
            createdById: context.userId,
          },
        });
        await tx.salesDeliveryLine.createMany({
          data: chosen.map(({ line, quantity }) => ({ companyId: context.companyId, salesDeliveryId: delivery.id, salesOrderLineId: line.id, quantity })),
        });
        await this.audit(tx, context, "SALES_ORDER_DELIVERED", id, { salesDeliveryId: delivery.id.toString(), code });
        return { salesDeliveryId: delivery.id.toString(), order: SalesOrderService.json(await this.load(tx, context.companyId, id)) };
      },
    );
  }

  /** Cancels a delivery note recorded by mistake. The order must still be open. */
  cancelDelivery(context: ActorContext, id: bigint, deliveryId: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "CONFIRMED") throw new SalesOrderError("INVALID_STATE");
      const order = await this.load(tx, context.companyId, id);
      const delivery = order.deliveries.find((candidate) => candidate.id === deliveryId);
      if (!delivery) throw new SalesOrderError("DELIVERY_NOT_FOUND");
      if (delivery.status !== "DELIVERED") throw new SalesOrderError("INVALID_STATE");
      if (delivery.version !== version) throw new SalesOrderError("VERSION_CONFLICT");
      await tx.salesDelivery.update({
        where: { id_companyId: { id: deliveryId, companyId: context.companyId } },
        data: { status: "CANCELLED", cancelledAt: this.clock(), cancelledById: context.userId, cancelReason: reason.trim(), version: { increment: 1 } },
      });
      await this.audit(tx, context, "SALES_DELIVERY_CANCELLED", id, { salesDeliveryId: deliveryId.toString() });
      return SalesOrderService.json(await this.load(tx, context.companyId, id));
    });
  }

  private load(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    return tx.salesOrder.findUniqueOrThrow({ where: { id_companyId: { id, companyId } }, include });
  }

  private async applyTransition(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    current: { id: bigint; status: Status; version: number },
    version: number,
    from: Status[],
    to: Status,
    action: string,
    data: Prisma.SalesOrderUncheckedUpdateInput,
  ) {
    if (!from.includes(current.status)) throw new SalesOrderError("INVALID_STATE");
    if (current.version !== version) throw new SalesOrderError("VERSION_CONFLICT");
    const order = await tx.salesOrder.update({
      where: { id_companyId: { id: current.id, companyId: context.companyId } },
      data: { ...data, status: to, version: { increment: 1 } },
      include,
    });
    await this.audit(tx, context, action, order.id);
    return SalesOrderService.json(order);
  }

  private async lock(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const rows = await tx.$queryRaw<Array<{ id: bigint; status: Status; version: number }>>(
      Prisma.sql`SELECT id, status, version FROM sales_orders WHERE id=${id} AND company_id=${companyId} FOR UPDATE`,
    );
    const row = rows[0];
    if (!row) throw new SalesOrderError("NOT_FOUND");
    return { ...row, version: Number(row.version) };
  }

  private async hasLiveInvoices(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    return (await tx.salesOrderInvoice.count({
      where: { companyId, salesOrderId: id, salesInvoice: { accountingDocument: { status: { notIn: ["CANCELLED", "REVERSED"] } } } },
    })) > 0;
  }

  private async prepare(tx: Prisma.TransactionClient, companyId: bigint, input: SalesOrderInput) {
    if (!isoDay.test(input.quotationDate) || (input.validUntil && (!isoDay.test(input.validUntil) || input.validUntil < input.quotationDate))) {
      throw new SalesOrderError("INVALID_DATE");
    }
    if (input.lines.length === 0 || input.lines.length > 200) throw new SalesOrderError("INVALID_LINE");
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, companyId, isActive: true }, select: { id: true, nameAr: true } });
    if (!customer) throw new SalesOrderError("INVALID_CUSTOMER");
    if (!(await tx.currency.findUnique({ where: { id: input.currencyId }, select: { id: true } }))) throw new SalesOrderError("INVALID_CURRENCY");
    const warehouseId = optionalId(input.warehouseId);
    if (warehouseId && !(await tx.warehouse.findFirst({ where: { id: warehouseId, companyId, isActive: true }, select: { id: true } }))) {
      throw new SalesOrderError("INVALID_WAREHOUSE");
    }
    const ids = (pick: (line: SalesOrderLineInput) => bigint | null | undefined) =>
      [...new Set(input.lines.map(pick).filter((value): value is bigint => value !== null && value !== undefined))];
    const expect = async (count: Promise<number>, wanted: number, reason: SalesOrderErrorReason) => {
      if ((await count) !== wanted) throw new SalesOrderError(reason);
    };
    const items = ids((line) => line.inventoryItemId);
    const accounts = ids((line) => line.revenueAccountId);
    const centers = ids((line) => line.costCenterId);
    const taxes = ids((line) => line.taxRateId);
    // Stocked lines leave a warehouse when the invoice posts, so the order names it up front.
    if (items.length && !warehouseId) throw new SalesOrderError("INVALID_WAREHOUSE");
    await expect(tx.inventoryItem.count({ where: { companyId, id: { in: items }, isActive: true } }), items.length, "INVALID_INVENTORY_ITEM");
    await expect(tx.account.count({ where: { companyId, id: { in: accounts }, isActive: true, allowsPosting: true } }), accounts.length, "INVALID_ACCOUNT");
    await expect(tx.costCenter.count({ where: { companyId, id: { in: centers }, isActive: true } }), centers.length, "INVALID_COST_CENTER");
    await expect(tx.taxRate.count({ where: { companyId, id: { in: taxes }, isActive: true } }), taxes.length, "INVALID_TAX_RATE");
    const lines = input.lines.map((line, index) => {
      const quantity = decimal(line.quantity);
      const unitPrice = money(line.unitPrice);
      const discountAmount = money(line.discountAmount);
      if (quantity.lte(0) || unitPrice.lt(0) || !line.description.trim()) throw new SalesOrderError("INVALID_LINE");
      const gross = money(quantity.mul(unitPrice));
      if (discountAmount.lt(0) || discountAmount.gt(gross)) throw new SalesOrderError("INVALID_DISCOUNT");
      return {
        lineNumber: index + 1,
        inventoryItemId: optionalId(line.inventoryItemId),
        description: line.description.trim(),
        quantity,
        unitPrice,
        discountAmount,
        netAmount: gross.sub(discountAmount),
        revenueAccountId: line.revenueAccountId,
        costCenterId: optionalId(line.costCenterId),
        taxRateId: optionalId(line.taxRateId),
      };
    });
    return {
      header: {
        customerId: customer.id,
        warehouseId,
        currencyId: input.currencyId,
        quotationDate: asDate(input.quotationDate),
        validUntil: input.validUntil ? asDate(input.validUntil) : null,
        customerNameSnapshot: customer.nameAr,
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
        entityType: "SALES_ORDER",
        entityId: id.toString(),
        ...(details === undefined ? {} : { details }),
      },
    });
  }

  /** Quantities consumed by invoices that are not cancelled or reversed. */
  static invoicedByLine(order: OrderRecord) {
    const used = new Map<bigint, Prisma.Decimal>();
    for (const invoice of order.invoices) {
      if (dead.includes(invoice.salesInvoice.accountingDocument.status)) continue;
      for (const line of invoice.lines) used.set(line.salesOrderLineId, (used.get(line.salesOrderLineId) ?? decimal(0)).add(line.quantity));
    }
    return used;
  }

  /** Quantities on delivery notes that are not cancelled. */
  static deliveredByLine(order: OrderRecord) {
    const delivered = new Map<bigint, Prisma.Decimal>();
    for (const delivery of order.deliveries) {
      if (delivery.status !== "DELIVERED") continue;
      for (const line of delivery.lines) delivered.set(line.salesOrderLineId, (delivered.get(line.salesOrderLineId) ?? decimal(0)).add(line.quantity));
    }
    return delivered;
  }

  static json(order: OrderRecord) {
    const used = SalesOrderService.invoicedByLine(order);
    const delivered = SalesOrderService.deliveredByLine(order);
    const numbers = new Map(order.lines.map((line) => [line.id, line.lineNumber]));
    return {
      id: order.id.toString(),
      quotationCode: order.quotationCode,
      orderCode: order.orderCode,
      status: order.status,
      customerId: order.customerId.toString(),
      customerName: order.customerNameSnapshot,
      warehouse: order.warehouse ? { id: order.warehouse.id.toString(), code: order.warehouse.code, nameAr: order.warehouse.nameAr } : null,
      currency: { id: order.currency.id.toString(), code: order.currency.code },
      quotationDate: day(order.quotationDate)!,
      validUntil: day(order.validUntil),
      total: order.total.toFixed(4),
      notes: order.notes,
      sentAt: order.sentAt?.toISOString() ?? null,
      confirmedAt: order.confirmedAt?.toISOString() ?? null,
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
        revenueAccountId: line.revenueAccountId.toString(),
        costCenterId: line.costCenterId?.toString() ?? null,
        taxRateId: line.taxRateId?.toString() ?? null,
        invoicedQuantity: (used.get(line.id) ?? decimal(0)).toFixed(6),
        deliveredQuantity: (delivered.get(line.id) ?? decimal(0)).toFixed(6),
      })),
      invoices: order.invoices.map((invoice) => ({
        salesInvoiceId: invoice.salesInvoice.id.toString(),
        documentNumber: invoice.salesInvoice.accountingDocument.documentNumber,
        status: invoice.salesInvoice.accountingDocument.status,
        total: invoice.salesInvoice.total.toFixed(4),
        createdAt: invoice.createdAt.toISOString(),
      })),
      deliveries: order.deliveries.map((delivery) => ({
        id: delivery.id.toString(),
        code: delivery.code,
        status: delivery.status,
        deliveryDate: day(delivery.deliveryDate)!,
        receivedBy: delivery.receivedBy,
        notes: delivery.notes,
        cancelledAt: delivery.cancelledAt?.toISOString() ?? null,
        cancelReason: delivery.cancelReason,
        version: delivery.version,
        createdAt: delivery.createdAt.toISOString(),
        lines: delivery.lines.map((line) => ({ lineNumber: numbers.get(line.salesOrderLineId)!, quantity: line.quantity.toFixed(6) })),
      })),
    };
  }
}
