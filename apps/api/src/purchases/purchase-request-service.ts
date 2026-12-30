import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { lockMasterDataCodeSequence, reserveMasterDataCode } from "../platform/master-data-code-service.js";
import type { PurchaseOrderService } from "./purchase-order-service.js";
import type { PurchaseReplenishmentPort } from "./purchase-replenishment-port.js";

/**
 * ADR-092: a purchase request is an internal ask to buy. It has no ledger, stock or
 * supplier effect. It is approved through the shared approval engine (ADR-005, maker
 * and checker are different users) and an approved request becomes exactly one draft
 * purchase order, which then follows ADR-033/034 unchanged.
 */
export type PurchaseRequestErrorReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "INVALID_WAREHOUSE"
  | "INVALID_SUPPLIER"
  | "INVALID_INVENTORY_ITEM"
  | "INVALID_COST_CENTER"
  | "INVALID_LINE"
  | "INVALID_DATE"
  | "REQUEST_EMPTY"
  | "REQUEST_CHANGED"
  | "ORDER_LINES_MISMATCH"
  | "NOTHING_TO_REORDER"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class PurchaseRequestError extends Error {
  constructor(public readonly reason: PurchaseRequestErrorReason) {
    super(reason);
  }
}

export type PurchaseRequestInput = {
  requestDate: string;
  neededBy?: string | null | undefined;
  warehouseId?: bigint | null | undefined;
  suggestedSupplierId?: bigint | null | undefined;
  purpose: string;
  lines: Array<{
    inventoryItemId?: bigint | null | undefined;
    description: string;
    quantity: string;
    estimatedUnitPrice: string;
    costCenterId?: bigint | null | undefined;
  }>;
};

export type PurchaseRequestOrderInput = {
  version: number;
  supplierId: bigint;
  currencyId: bigint;
  orderDate: string;
  expectedDate?: string | null | undefined;
  notes?: string | null | undefined;
  lines: Array<{
    lineNumber: number;
    unitPrice: string;
    discountAmount: string;
    debitAccountId: bigint;
    costCenterId?: bigint | null | undefined;
    taxRateId?: bigint | null | undefined;
  }>;
};

export type PurchaseReplenishmentInput = {
  warehouseId: bigint;
  requestDate: string;
  neededBy?: string | null | undefined;
  purpose: string;
};

/** The line limit of one purchase request; a longer replenishment is split over several. */
const MAX_REQUEST_LINES = 200;

/** ADR-123: the purpose written on a draft the system makes. */
export const AUTO_REORDER_PURPOSE = "إعادة طلب تلقائية: أصناف بلغت حدها الأدنى";

export type AutoReorderResult =
  | { outcome: "DISABLED" | "INVALID_WAREHOUSE" | "NOTHING_TO_REORDER" }
  | { outcome: "CREATED" | "UPDATED"; requestId: bigint; addedItemCount: number; remainingItemCount: number };

/** The calendar day in the company's own time zone, as YYYY-MM-DD. */
function companyToday(timezone: string, now: Date) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const money = (value: Prisma.Decimal.Value) => decimal(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const isoDate = /^\d{4}-\d{2}-\d{2}$/u;

const include = {
  lines: { orderBy: { lineNumber: "asc" as const } },
  warehouse: { select: { id: true, code: true, nameAr: true } },
  suggestedSupplier: { select: { id: true, code: true, nameAr: true } },
  requestedBy: { select: { id: true, displayName: true } },
  approvedBy: { select: { id: true, displayName: true } },
  purchaseOrder: { select: { id: true, code: true, status: true } },
} satisfies Prisma.PurchaseRequestInclude;

type RequestRecord = Prisma.PurchaseRequestGetPayload<{ include: typeof include }>;
type LockedRequest = { id: bigint; publicId: string; code: string; status: RequestRecord["status"]; version: number };

/** The facts an approver signs off; any change after submission invalidates the approval. */
function snapshot(request: RequestRecord) {
  const facts = {
    code: request.code,
    requestDate: day(request.requestDate),
    neededBy: day(request.neededBy),
    warehouseId: request.warehouseId?.toString() ?? null,
    suggestedSupplierId: request.suggestedSupplierId?.toString() ?? null,
    purpose: request.purpose,
    estimatedTotal: request.estimatedTotal.toFixed(4),
    lines: request.lines.map((line) => ({
      lineNumber: line.lineNumber,
      inventoryItemId: line.inventoryItemId?.toString() ?? null,
      description: line.description,
      quantity: line.quantity.toFixed(6),
      estimatedUnitPrice: line.estimatedUnitPrice.toFixed(4),
      costCenterId: line.costCenterId?.toString() ?? null,
    })),
  };
  return createHash("sha256").update(JSON.stringify(facts), "utf8").digest();
}

export class PurchaseRequestService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly orders: PurchaseOrderService, private readonly replenishment?: PurchaseReplenishmentPort) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: RequestRecord["status"] | undefined; search?: string | undefined }) {
    const where: Prisma.PurchaseRequestWhereInput = {
      companyId: context.companyId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.search ? { OR: [{ code: { contains: input.search } }, { purpose: { contains: input.search } }] } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchaseRequest.findMany({
        where,
        include,
        orderBy: [{ requestDate: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.purchaseRequest.count({ where }),
    ]);
    return { data: rows.map(PurchaseRequestService.json), total };
  }

  async get(context: ActorContext, id: bigint) {
    const row = await this.prisma.purchaseRequest.findFirst({ where: { id, companyId: context.companyId }, include });
    if (!row) throw new PurchaseRequestError("NOT_FOUND");
    return PurchaseRequestService.json(row);
  }

  async create(context: ActorContext, input: PurchaseRequestInput) {
    return this.prisma.$transaction(async (tx) => {
      const prepared = await this.prepare(tx, context.companyId, input);
      const code = await reserveMasterDataCode(tx, context.companyId, "PURCHASE_REQUEST");
      return this.insertDraft(tx, context, code, prepared);
    });
  }

  /**
   * ADR-106: one draft request with everything a warehouse is short of, less what is
   * already requested or ordered. The code sequence row is locked before anything is
   * read, so two people pressing the button together cannot ask for the same items twice.
   */
  createFromReorderReport(context: ActorContext, input: PurchaseReplenishmentInput, idempotencyKey: string) {
    const { replenishment } = this;
    if (!replenishment) throw new Error("PURCHASE_REPLENISHMENT_NOT_CONFIGURED");
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "CREATE_REPLENISHMENT_PURCHASE_REQUEST",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ ...input, warehouseId: input.warehouseId.toString(), neededBy: input.neededBy ?? null }),
        errors: {
          mismatch: () => new PurchaseRequestError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PurchaseRequestError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        const code = await reserveMasterDataCode(tx, context.companyId, "PURCHASE_REQUEST");
        const incoming = await this.incomingQuantities(tx, context.companyId, input.warehouseId);
        const short = await replenishment.shortItems(tx, context, input.warehouseId, incoming);
        if (!short) throw new PurchaseRequestError("INVALID_WAREHOUSE");
        if (short.items.length === 0) throw new PurchaseRequestError("NOTHING_TO_REORDER");
        const prepared = await this.prepare(tx, context.companyId, {
          ...input,
          lines: short.items.slice(0, MAX_REQUEST_LINES).map((item) => ({
            inventoryItemId: item.inventoryItemId,
            description: item.description,
            quantity: item.quantity.toFixed(6),
            estimatedUnitPrice: "0",
          })),
        });
        return {
          request: await this.insertDraft(tx, context, code, prepared, "REORDER_REPORT"),
          coveredItemCount: short.coveredItemCount,
          remainingItemCount: short.items.length - prepared.lines.length,
        };
      },
    );
  }

  /**
   * Quantities on their way to a warehouse: open requests, plus draft and approved
   * orders less what posted invoices already brought into stock (ADR-034: a goods
   * receipt alone does not move stock). An ordered request counts through its order.
   */
  private async incomingQuantities(tx: Prisma.TransactionClient, companyId: bigint, warehouseId: bigint) {
    const requested = await tx.purchaseRequestLine.findMany({
      where: {
        companyId,
        inventoryItemId: { not: null },
        purchaseRequest: { warehouseId, status: { in: ["DRAFT", "AWAITING_APPROVAL", "APPROVED"] } },
      },
      select: { inventoryItemId: true, quantity: true },
    });
    const ordered = await tx.purchaseOrderLine.findMany({
      where: {
        companyId,
        inventoryItemId: { not: null },
        purchaseOrder: { warehouseId, status: { in: ["DRAFT", "APPROVED"] } },
      },
      select: {
        inventoryItemId: true,
        quantity: true,
        invoiceLines: {
          where: { orderInvoice: { purchaseInvoice: { accountingDocument: { status: "POSTED" } } } },
          select: { quantity: true },
        },
      },
    });
    const incoming = new Map<bigint, Prisma.Decimal>();
    const add = (itemId: bigint | null, quantity: Prisma.Decimal) => {
      if (itemId !== null) incoming.set(itemId, (incoming.get(itemId) ?? decimal(0)).add(quantity));
    };
    for (const line of requested) add(line.inventoryItemId, line.quantity);
    for (const line of ordered) {
      const stocked = line.invoiceLines.reduce((sum, invoiced) => sum.add(invoiced.quantity), decimal(0));
      add(line.inventoryItemId, Prisma.Decimal.max(line.quantity.minus(stocked), 0));
    }
    return incoming;
  }

  private async insertDraft(tx: Prisma.TransactionClient, context: ActorContext, code: string, prepared: Awaited<ReturnType<PurchaseRequestService["prepare"]>>, source: RequestRecord["source"] = "MANUAL") {
    const created = await tx.purchaseRequest.create({
      data: { companyId: context.companyId, code, ...prepared.header, source, requestedById: context.userId },
    });
    await tx.purchaseRequestLine.createMany({ data: prepared.lines.map((line) => ({ ...line, companyId: context.companyId, purchaseRequestId: created.id })) });
    await this.audit(tx, context, "PURCHASE_REQUEST_CREATED", created.id, {
      code,
      estimatedTotal: prepared.header.estimatedTotal.toFixed(4),
      ...(source === "MANUAL" ? {} : { source }),
    });
    return PurchaseRequestService.json(await this.load(tx, context.companyId, created.id));
  }

  /**
   * ADR-123: the system's own run for one warehouse of a company that opted in. It
   * keeps one open DRAFT request made by the system per warehouse: it creates it, or
   * appends to it the items that fell short since. An item already on any open request
   * (the system's own draft included) or open order is left alone, so a retry or a
   * second event finds nothing to add. Never an order, never money.
   *
   * Lock order: the PURCHASE_REQUEST code sequence row (the same lock ADR-106 takes
   * before reading, so a person pressing the button and the system never both ask for
   * an item), then the system's open draft.
   */
  runAutoReorder(companyId: bigint, warehouseId: bigint, now = new Date()): Promise<AutoReorderResult> {
    const { replenishment } = this;
    if (!replenishment) throw new Error("PURCHASE_REPLENISHMENT_NOT_CONFIGURED");
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataCodeSequence(tx, companyId, "PURCHASE_REQUEST");
      const requesterId = await replenishment.autoReorderRequester(tx, companyId);
      if (requesterId === null) return { outcome: "DISABLED" } as const;
      const incoming = await this.incomingQuantities(tx, companyId, warehouseId);
      const short = await replenishment.companyShortItems(tx, companyId, warehouseId, incoming);
      if (!short) return { outcome: "INVALID_WAREHOUSE" } as const;
      // Stricter than ADR-106: an item with anything already on its way is a person's call.
      const needed = short.items.filter((item) => !(incoming.get(item.inventoryItemId)?.gt(0) ?? false));
      if (needed.length === 0) return { outcome: "NOTHING_TO_REORDER" } as const;
      const context: ActorContext = { companyId, userId: requesterId };
      const open = await tx.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
        SELECT id FROM purchase_requests
        WHERE company_id=${companyId} AND warehouse_id=${warehouseId} AND source='AUTO_REORDER' AND status='DRAFT'
        ORDER BY id ASC LIMIT 1 FOR UPDATE`);
      const lines = (items: typeof needed) => items.map((item) => ({
        inventoryItemId: item.inventoryItemId,
        description: item.description,
        quantity: item.quantity.toFixed(6),
        estimatedUnitPrice: "0",
      }));
      const draftId = open[0]?.id;
      if (draftId === undefined) {
        const taken = needed.slice(0, MAX_REQUEST_LINES);
        const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
        const prepared = await this.prepare(tx, companyId, {
          requestDate: companyToday(company.timezone, now),
          warehouseId,
          purpose: AUTO_REORDER_PURPOSE,
          lines: lines(taken),
        });
        const code = await reserveMasterDataCode(tx, companyId, "PURCHASE_REQUEST");
        const created = await this.insertDraft(tx, context, code, prepared, "AUTO_REORDER");
        return { outcome: "CREATED", requestId: BigInt(created.id), addedItemCount: taken.length, remainingItemCount: needed.length - taken.length } as const;
      }
      const existing = await this.load(tx, companyId, draftId);
      const room = Math.max(0, MAX_REQUEST_LINES - existing.lines.length);
      const taken = needed.slice(0, room);
      if (taken.length === 0) return { outcome: "NOTHING_TO_REORDER" } as const;
      // Lines a person may have edited stay as they are; only new items are appended.
      const prepared = await this.prepare(tx, companyId, {
        requestDate: day(existing.requestDate)!,
        neededBy: day(existing.neededBy),
        warehouseId,
        purpose: existing.purpose,
        lines: lines(taken),
      });
      const first = existing.lines.reduce((max, line) => Math.max(max, line.lineNumber), 0);
      await tx.purchaseRequestLine.createMany({
        data: prepared.lines.map((line, index) => ({ ...line, lineNumber: first + index + 1, companyId, purchaseRequestId: draftId })),
      });
      const added = prepared.lines.reduce((sum, line) => sum.add(line.estimatedAmount), decimal(0));
      await tx.purchaseRequest.update({
        where: { id_companyId: { id: draftId, companyId } },
        data: { estimatedTotal: existing.estimatedTotal.add(added), version: { increment: 1 } },
      });
      await this.audit(tx, context, "PURCHASE_REQUEST_UPDATED", draftId, {
        source: "AUTO_REORDER",
        addedItemCount: taken.length,
        estimatedTotal: existing.estimatedTotal.add(added).toFixed(4),
      });
      return { outcome: "UPDATED", requestId: draftId, addedItemCount: taken.length, remainingItemCount: needed.length - taken.length } as const;
    }, { maxWait: 5_000, timeout: 20_000 });
  }

  async update(context: ActorContext, id: bigint, version: number, input: PurchaseRequestInput) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, { id });
      if (current.status !== "DRAFT") throw new PurchaseRequestError("INVALID_STATE");
      if (current.version !== version) throw new PurchaseRequestError("VERSION_CONFLICT");
      const prepared = await this.prepare(tx, context.companyId, input);
      await tx.purchaseRequestLine.deleteMany({ where: { purchaseRequestId: id, companyId: context.companyId } });
      await tx.purchaseRequest.update({ where: { id_companyId: { id, companyId: context.companyId } }, data: { ...prepared.header, version: { increment: 1 } } });
      await tx.purchaseRequestLine.createMany({ data: prepared.lines.map((line) => ({ ...line, companyId: context.companyId, purchaseRequestId: id })) });
      await this.audit(tx, context, "PURCHASE_REQUEST_UPDATED", id, { estimatedTotal: prepared.header.estimatedTotal.toFixed(4) });
      return PurchaseRequestService.json(await this.load(tx, context.companyId, id));
    });
  }

  /** A request waiting for a decision is withdrawn by rejecting it in the approval inbox, not cancelled. */
  async cancel(context: ActorContext, id: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, { id });
      if (!["DRAFT", "APPROVED"].includes(current.status)) throw new PurchaseRequestError("INVALID_STATE");
      if (current.version !== version) throw new PurchaseRequestError("VERSION_CONFLICT");
      await tx.purchaseRequest.update({
        where: { id_companyId: { id, companyId: context.companyId } },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason.trim(), activeSnapshotHashSha256: null, version: { increment: 1 } },
      });
      await this.audit(tx, context, "PURCHASE_REQUEST_CANCELLED", id, { reason: reason.trim() });
      return PurchaseRequestService.json(await this.load(tx, context.companyId, id));
    });
  }

  /**
   * Turns an approved request into one draft purchase order in the same transaction.
   * Quantities, items and descriptions come from the request; the buyer adds supplier,
   * currency, prices and accounts. Lock order: idempotency record, request row, then
   * the order's code sequence and rows (ADR-033's own order).
   */
  createOrder(context: ActorContext, id: bigint, input: PurchaseRequestOrderInput, idempotencyKey: string) {
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "CREATE_PURCHASE_REQUEST_ORDER",
        key: idempotencyKey,
        fingerprint: JSON.stringify(input, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value ?? null),
        errors: {
          mismatch: () => new PurchaseRequestError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PurchaseRequestError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        const current = await this.lock(tx, context.companyId, { id });
        if (current.status !== "APPROVED") throw new PurchaseRequestError("INVALID_STATE");
        if (current.version !== input.version) throw new PurchaseRequestError("VERSION_CONFLICT");
        const request = await this.load(tx, context.companyId, id);
        const pricing = new Map(input.lines.map((line) => [line.lineNumber, line]));
        if (pricing.size !== input.lines.length || pricing.size !== request.lines.length) throw new PurchaseRequestError("ORDER_LINES_MISMATCH");
        const lines = request.lines.map((line) => {
          const price = pricing.get(line.lineNumber);
          if (!price) throw new PurchaseRequestError("ORDER_LINES_MISMATCH");
          return {
            inventoryItemId: line.inventoryItemId,
            description: line.description,
            quantity: line.quantity.toFixed(6),
            unitPrice: price.unitPrice,
            discountAmount: price.discountAmount,
            debitAccountId: price.debitAccountId,
            costCenterId: price.costCenterId === undefined ? line.costCenterId : price.costCenterId,
            taxRateId: price.taxRateId ?? null,
          };
        });
        const order = await this.orders.createDraftInTransaction(tx, context, {
          supplierId: input.supplierId,
          warehouseId: request.warehouseId,
          currencyId: input.currencyId,
          orderDate: input.orderDate,
          expectedDate: input.expectedDate ?? day(request.neededBy),
          notes: input.notes?.trim() || `${request.code}: ${request.purpose}`.slice(0, 1000),
          lines,
        }, { purchaseRequestCode: request.code });
        await tx.purchaseRequest.update({
          where: { id_companyId: { id, companyId: context.companyId } },
          data: { status: "ORDERED", purchaseOrderId: BigInt(order.id), orderedAt: new Date(), version: { increment: 1 } },
        });
        await this.audit(tx, context, "PURCHASE_REQUEST_ORDERED", id, { purchaseOrderId: order.id, purchaseOrderCode: order.code });
        return { purchaseOrderId: order.id, request: PurchaseRequestService.json(await this.load(tx, context.companyId, id)) };
      },
    );
  }

  /** Approval engine: DRAFT -> AWAITING_APPROVAL, freezing the facts the approver will see. */
  async requestApprovalInTransaction(tx: Prisma.TransactionClient, context: ActorContext, publicId: string, expectedVersion: number) {
    const current = await this.lock(tx, context.companyId, { publicId });
    if (current.version !== expectedVersion) throw new PurchaseRequestError("VERSION_CONFLICT");
    if (current.status !== "DRAFT") throw new PurchaseRequestError("INVALID_STATE");
    const request = await this.load(tx, context.companyId, current.id);
    if (request.lines.length === 0) throw new PurchaseRequestError("REQUEST_EMPTY");
    const hash = snapshot(request);
    await tx.purchaseRequest.update({
      where: { id_companyId: { id: current.id, companyId: context.companyId } },
      data: { status: "AWAITING_APPROVAL", activeSnapshotHashSha256: hash, submittedAt: new Date(), version: { increment: 1 } },
    });
    await this.audit(tx, context, "PURCHASE_REQUEST_APPROVAL_REQUESTED", current.id, { snapshotHashSha256: hash.toString("hex") });
    return { subjectId: current.publicId, subjectVersion: expectedVersion + 1, subjectSnapshotHashSha256: hash };
  }

  async approveInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: { subjectId: string; subjectVersion: number; subjectSnapshotHashSha256: Uint8Array }) {
    const request = await this.lockForDecision(tx, context.companyId, input);
    await tx.purchaseRequest.update({
      where: { id_companyId: { id: request.id, companyId: context.companyId } },
      data: { status: "APPROVED", approvedById: context.userId, approvedAt: new Date(), activeSnapshotHashSha256: null, lastRejectionReason: null, version: { increment: 1 } },
    });
    await this.audit(tx, context, "PURCHASE_REQUEST_APPROVED", request.id, { estimatedTotal: request.estimatedTotal.toFixed(4) });
  }

  /** A rejected request goes back to draft with the reason, so the requester can fix and resubmit. */
  async rejectInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: { subjectId: string; subjectVersion: number; subjectSnapshotHashSha256: Uint8Array; reason: string }) {
    const request = await this.lockForDecision(tx, context.companyId, input);
    await tx.purchaseRequest.update({
      where: { id_companyId: { id: request.id, companyId: context.companyId } },
      data: { status: "DRAFT", activeSnapshotHashSha256: null, submittedAt: null, lastRejectionReason: input.reason.slice(0, 1000), version: { increment: 1 } },
    });
    await this.audit(tx, context, "PURCHASE_REQUEST_REJECTED", request.id, { reason: input.reason });
  }

  private async lockForDecision(tx: Prisma.TransactionClient, companyId: bigint, input: { subjectId: string; subjectVersion: number; subjectSnapshotHashSha256: Uint8Array }) {
    const current = await this.lock(tx, companyId, { publicId: input.subjectId });
    if (current.status !== "AWAITING_APPROVAL") throw new PurchaseRequestError("INVALID_STATE");
    if (current.version !== input.subjectVersion) throw new PurchaseRequestError("VERSION_CONFLICT");
    const request = await this.load(tx, companyId, current.id);
    const stored = request.activeSnapshotHashSha256;
    const expected = Buffer.from(input.subjectSnapshotHashSha256);
    if (!stored || !Buffer.from(stored).equals(expected) || !snapshot(request).equals(expected)) throw new PurchaseRequestError("REQUEST_CHANGED");
    return request;
  }

  private async lock(tx: Prisma.TransactionClient, companyId: bigint, key: { id: bigint } | { publicId: string }): Promise<LockedRequest> {
    const filter = "id" in key ? Prisma.sql`id=${key.id}` : Prisma.sql`public_id=${key.publicId}`;
    const rows = await tx.$queryRaw<Array<{ id: bigint; publicId: string; code: string; status: RequestRecord["status"]; version: number }>>(
      Prisma.sql`SELECT id, public_id AS publicId, code, status, version FROM purchase_requests WHERE ${filter} AND company_id=${companyId} FOR UPDATE`,
    );
    const row = rows[0];
    if (!row) throw new PurchaseRequestError("NOT_FOUND");
    return { ...row, version: Number(row.version) };
  }

  private load(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    return tx.purchaseRequest.findUniqueOrThrow({ where: { id_companyId: { id, companyId } }, include });
  }

  private async prepare(tx: Prisma.TransactionClient, companyId: bigint, input: PurchaseRequestInput) {
    if (!isoDate.test(input.requestDate) || (input.neededBy && (!isoDate.test(input.neededBy) || input.neededBy < input.requestDate))) {
      throw new PurchaseRequestError("INVALID_DATE");
    }
    if (input.lines.length === 0) throw new PurchaseRequestError("REQUEST_EMPTY");
    if (input.lines.length > MAX_REQUEST_LINES || !input.purpose.trim()) throw new PurchaseRequestError("INVALID_LINE");
    const warehouseId = input.warehouseId ?? null;
    if (warehouseId && !(await tx.warehouse.findFirst({ where: { id: warehouseId, companyId, isActive: true }, select: { id: true } }))) {
      throw new PurchaseRequestError("INVALID_WAREHOUSE");
    }
    const supplierId = input.suggestedSupplierId ?? null;
    if (supplierId && !(await tx.supplier.findFirst({ where: { id: supplierId, companyId, isActive: true }, select: { id: true } }))) {
      throw new PurchaseRequestError("INVALID_SUPPLIER");
    }
    const unique = (values: Array<bigint | null | undefined>) => [...new Set(values.filter((value): value is bigint => value !== null && value !== undefined))];
    const items = unique(input.lines.map((line) => line.inventoryItemId));
    const centers = unique(input.lines.map((line) => line.costCenterId));
    // Stocked lines need a destination; the order inherits it and ADR-034 receives into it.
    if (items.length && !warehouseId) throw new PurchaseRequestError("INVALID_WAREHOUSE");
    if ((await tx.inventoryItem.count({ where: { companyId, id: { in: items }, isActive: true } })) !== items.length) throw new PurchaseRequestError("INVALID_INVENTORY_ITEM");
    if ((await tx.costCenter.count({ where: { companyId, id: { in: centers }, isActive: true } })) !== centers.length) throw new PurchaseRequestError("INVALID_COST_CENTER");
    const lines = input.lines.map((line, index) => {
      const quantity = decimal(line.quantity);
      const estimatedUnitPrice = money(line.estimatedUnitPrice);
      if (quantity.lte(0) || estimatedUnitPrice.lt(0) || !line.description.trim()) throw new PurchaseRequestError("INVALID_LINE");
      return {
        lineNumber: index + 1,
        inventoryItemId: line.inventoryItemId ?? null,
        description: line.description.trim(),
        quantity,
        estimatedUnitPrice,
        estimatedAmount: money(quantity.mul(estimatedUnitPrice)),
        costCenterId: line.costCenterId ?? null,
      };
    });
    return {
      header: {
        requestDate: asDate(input.requestDate),
        neededBy: input.neededBy ? asDate(input.neededBy) : null,
        warehouseId,
        suggestedSupplierId: supplierId,
        purpose: input.purpose.trim(),
        estimatedTotal: lines.reduce((sum, line) => sum.add(line.estimatedAmount), decimal(0)),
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
        entityType: "PURCHASE_REQUEST",
        entityId: id.toString(),
        ...(details === undefined ? {} : { details }),
      },
    });
  }

  static json(request: RequestRecord) {
    return {
      id: request.id.toString(),
      publicId: request.publicId,
      code: request.code,
      status: request.status,
      source: request.source,
      requestDate: day(request.requestDate)!,
      neededBy: day(request.neededBy),
      warehouse: request.warehouse ? { id: request.warehouse.id.toString(), code: request.warehouse.code, nameAr: request.warehouse.nameAr } : null,
      suggestedSupplier: request.suggestedSupplier ? { id: request.suggestedSupplier.id.toString(), code: request.suggestedSupplier.code, nameAr: request.suggestedSupplier.nameAr } : null,
      purpose: request.purpose,
      estimatedTotal: request.estimatedTotal.toFixed(4),
      requestedBy: { id: request.requestedBy.id.toString(), displayName: request.requestedBy.displayName },
      submittedAt: request.submittedAt?.toISOString() ?? null,
      approvedBy: request.approvedBy ? { id: request.approvedBy.id.toString(), displayName: request.approvedBy.displayName } : null,
      approvedAt: request.approvedAt?.toISOString() ?? null,
      lastRejectionReason: request.lastRejectionReason,
      purchaseOrder: request.purchaseOrder ? { id: request.purchaseOrder.id.toString(), code: request.purchaseOrder.code, status: request.purchaseOrder.status } : null,
      orderedAt: request.orderedAt?.toISOString() ?? null,
      cancelledAt: request.cancelledAt?.toISOString() ?? null,
      cancelReason: request.cancelReason,
      version: request.version,
      lines: request.lines.map((line) => ({
        lineNumber: line.lineNumber,
        inventoryItemId: line.inventoryItemId?.toString() ?? null,
        description: line.description,
        quantity: line.quantity.toFixed(6),
        estimatedUnitPrice: line.estimatedUnitPrice.toFixed(4),
        estimatedAmount: line.estimatedAmount.toFixed(4),
        costCenterId: line.costCenterId?.toString() ?? null,
      })),
    };
  }
}

