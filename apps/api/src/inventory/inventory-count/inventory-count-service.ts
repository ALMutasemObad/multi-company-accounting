import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { ActorContext } from "../../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../../platform/transaction-executor.js";
import { normalizeBarcodeLookup } from "../barcode-codec.js";
import { appendAudit } from "../../audit/prisma-audit-append-adapter.js";
import { lineAwaitsRecount, lineNeedsRecount, parseRecountThreshold, pendingRecountSql } from "./count-recount.js";
import { resolveCountBinLocation } from "../bin-locations/bin-location-rules.js";
import { itemInCountScope, normalizeCountScope } from "./count-scope.js";

export type InventoryCountErrorReason =
  | "NOT_FOUND"
  | "WAREHOUSE_INACTIVE"
  | "EMPTY_WAREHOUSE"
  | "EMPTY_COUNT_SCOPE"
  | "INVALID_COMMITTEE"
  | "INVALID_COUNT"
  | "INVALID_VARIANCE_REASON"
  | "INVALID_STATE"
  | "INCOMPLETE_COUNT"
  | "VERSION_CONFLICT"
  | "DUPLICATE_LINE"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "ENTRY_ALREADY_REVERSED"
  | "INVALID_THRESHOLD"
  | "INVALID_REOPEN_REASON"
  | "APPROVAL_PENDING"
  | "RECOUNT_REQUIRED"
  | "SAME_COUNTER";

export class InventoryCountError extends Error {
  constructor(public readonly reason: InventoryCountErrorReason) {
    super(reason);
  }
}

export type CommitteeMemberInput = { name: string; role: string };
export type CountLocationInput = {
  inventoryItemId: bigint;
  location?: string | null | undefined;
  shelf?: string | null | undefined;
};
export type CreateInventoryCountInput = {
  warehouseId: bigint;
  countDate: Date;
  committee?: CommitteeMemberInput[] | undefined;
  locations?: CountLocationInput[] | undefined;
  scope?: { location?: string | null | undefined; shelf?: string | null | undefined } | null | undefined;
};
export type BulkCountRow = {
  lineId: bigint;
  expectedVersion: number;
  countedQuantity: string;
  varianceReason?: string | null | undefined;
};
export type BulkCountConflict = {
  lineId: string;
  expectedVersion: number;
  actualVersion: number | null;
};
export type CountEntryInput = {
  inventoryItemId: bigint;
  quantity: string;
  locationReference?: string | null | undefined;
  note?: string | null | undefined;
  entryKey: string;
};
export type InventoryCountSummary = {
  total: number;
  counted: number;
  remaining: number;
  surplus: number;
  shortage: number;
  conflicts: number;
  countedCopies: string;
  /** ADR-044: counted lines above the recount threshold without a matching second count. */
  recountPending: number;
};

const trimmed = (value: string | null | undefined, max: number) => {
  const normalized = value?.trim() ?? "";
  return normalized ? normalized.slice(0, max) : null;
};

const parseQuantity = (value: string) => {
  const normalized = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(normalized)) {
    throw new InventoryCountError("INVALID_COUNT");
  }
  return new Prisma.Decimal(normalized);
};

const parseEntryQuantity = (value: string) => {
  const normalized = value.trim();
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/u.test(normalized)) throw new InventoryCountError("INVALID_COUNT");
  const quantity = new Prisma.Decimal(normalized);
  if (quantity.isZero()) throw new InventoryCountError("INVALID_COUNT");
  return quantity;
};

const normalizeCommittee = (members: CommitteeMemberInput[]) => {
  const normalized = members.map((member) => ({
    name: trimmed(member.name, 160),
    role: trimmed(member.role, 120),
  }));
  if (
    normalized.some((member) => !member.name || !member.role) ||
    new Set(normalized.map((member) => `${member.name}\u0000${member.role}`)).size !== normalized.length
  ) {
    throw new InventoryCountError("INVALID_COMMITTEE");
  }
  return normalized as Array<{ name: string; role: string }>;
};

const assertDistinctRows = (rows: BulkCountRow[]) => {
  if (new Set(rows.map((row) => row.lineId.toString())).size !== rows.length) {
    throw new InventoryCountError("DUPLICATE_LINE");
  }
};

const numericBigIntSort = (left: bigint, right: bigint) => (left < right ? -1 : left > right ? 1 : 0);

const lookupItemSelect = {
  id: true, code: true, nameAr: true, author: true, publisher: true,
  publicationIdentifier: true, issueNumber: true, periodicalYear: true, publicationYear: true,
  unitOfMeasure: { select: { code: true } },
  barcodes: { where: { isPrimary: true, isActive: true }, select: { value: true }, take: 1 },
} satisfies Prisma.InventoryItemSelect;

const sessionSelect = {
  id: true,
  warehouseId: true,
  countDate: true,
  snapshotAt: true,
  scopeLocation: true,
  scopeShelf: true,
  status: true,
  version: true,
  lastReceiptMovementId: true,
  lastReceiptMovementNumber: true,
  lastIssueMovementId: true,
  lastIssueMovementNumber: true,
  submittedAt: true,
  approvedAt: true,
  approvedByName: true,
  settlementDate: true,
  surplusMovementId: true,
  shortageMovementId: true,
  settledAt: true,
  approvalVarianceValueBase: true,
  approvalSnapshotHashSha256: true,
} satisfies Prisma.StockCountSessionSelect;

const toSessionDto = (session: Prisma.StockCountSessionGetPayload<{ select: typeof sessionSelect }>) => ({
  id: session.id.toString(),
  warehouseId: session.warehouseId.toString(),
  countDate: session.countDate.toISOString().slice(0, 10),
  snapshotAt: session.snapshotAt.toISOString(),
  // ADR-160: null for a whole-warehouse count.
  scope: session.scopeLocation === null && session.scopeShelf === null ? null : {
    location: session.scopeLocation,
    shelf: session.scopeShelf,
  },
  status: session.status,
  version: session.version,
  cutoff: {
    receipt: session.lastReceiptMovementId === null ? null : {
      id: session.lastReceiptMovementId.toString(),
      number: session.lastReceiptMovementNumber!,
    },
    issue: session.lastIssueMovementId === null ? null : {
      id: session.lastIssueMovementId.toString(),
      number: session.lastIssueMovementNumber!,
    },
  },
  submittedAt: session.submittedAt?.toISOString() ?? null,
  approvedAt: session.approvedAt?.toISOString() ?? null,
  approvedByName: session.approvedByName,
  settlement: session.settlementDate && session.settledAt ? {
    date: session.settlementDate.toISOString().slice(0, 10),
    settledAt: session.settledAt.toISOString(),
    surplusMovementId: session.surplusMovementId?.toString() ?? null,
    shortageMovementId: session.shortageMovementId?.toString() ?? null,
  } : null,
  // ADR-042: an approval-engine request pins the variances on a submitted session.
  varianceApproval: session.approvalSnapshotHashSha256 ? {
    valueBase: session.approvalVarianceValueBase!.toFixed(4),
    pending: session.status === "SUBMITTED",
  } : null,
});

const countEntryInclude = {
  line: { select: { itemCodeSnapshot: true, itemTitleSnapshot: true, inventoryItem: { select: {
    publicationIdentifier: true,
    barcodes: { where: { isPrimary: true, isActive: true }, take: 1, select: { value: true } },
  } } } },
} as const satisfies Prisma.StockCountEntryInclude;

function countEntryWhere(context: ActorContext, sessionId: bigint, input: { lineId?: bigint | undefined; search?: string | undefined }): Prisma.StockCountEntryWhereInput {
  const search = input.search?.trim();
  return {
    companyId: context.companyId, sessionId, ...(input.lineId ? { lineId: input.lineId } : {}),
    ...(search ? { OR: [
      { line: { itemTitleSnapshot: { contains: search } } },
      { line: { inventoryItem: { publicationIdentifier: { contains: search } } } },
      { line: { inventoryItem: { barcodes: { some: { isActive: true, value: { contains: search } } } } } },
      { note: { contains: search } },
    ] } : {}),
  };
}

export type CommitteeApprovalGate = (
  tx: Prisma.TransactionClient,
  companyId: bigint,
  sessionId: bigint,
) => Promise<void>;

export class InventoryCountService {
  private readonly transactions: TransactionExecutor;
  private readonly idempotency: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    /** ADR-042: refuses the committee approval when the variances need the approval engine. */
    private readonly committeeApprovalGate: CommitteeApprovalGate = async () => undefined,
  ) {
    this.transactions = new TransactionExecutor(prisma);
    this.idempotency = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  // ADR-045: tell whoever records a movement that an item is inside an open
  // (unsettled) count in that warehouse, and whether this movement would be
  // a late movement there: dated before the count day while the line is
  // already counted (ADR-036), which can show up as a false variance.
  async openCountLines(context: ActorContext, input: { itemIds: bigint[]; warehouseIds: bigint[]; movementDate: string | null }) {
    if (input.itemIds.length === 0 || input.warehouseIds.length === 0) return { data: [] };
    const sessions = await this.prisma.stockCountSession.findMany({
      where: { companyId: context.companyId, warehouseId: { in: input.warehouseIds }, status: { in: ["DRAFT", "SUBMITTED", "APPROVED"] } },
      select: { id: true, warehouseId: true, status: true, countDate: true },
      orderBy: [{ countDate: "asc" }, { id: "asc" }],
      take: 50,
    });
    if (sessions.length === 0) return { data: [] };
    const byId = new Map(sessions.map((session) => [session.id.toString(), session]));
    const lines = await this.prisma.stockCountLine.findMany({
      where: { companyId: context.companyId, sessionId: { in: sessions.map((session) => session.id) }, inventoryItemId: { in: input.itemIds } },
      select: { sessionId: true, inventoryItemId: true, countedQuantity: true },
      orderBy: [{ sessionId: "asc" }, { inventoryItemId: "asc" }],
    });
    return {
      data: lines.map((line) => {
        const session = byId.get(line.sessionId.toString())!;
        const countDate = session.countDate.toISOString().slice(0, 10);
        const counted = line.countedQuantity !== null;
        return {
          inventoryItemId: line.inventoryItemId.toString(),
          warehouseId: session.warehouseId.toString(),
          sessionId: session.id.toString(),
          sessionStatus: session.status,
          countDate,
          counted,
          late: counted && input.movementDate !== null && input.movementDate < countDate,
        };
      }),
    };
  }

  async listSessions(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      warehouseId?: bigint | undefined;
      status?: "DRAFT" | "SUBMITTED" | "APPROVED" | "SETTLED" | undefined;
    },
  ) {
    const where: Prisma.StockCountSessionWhereInput = {
      companyId: context.companyId,
      ...(input.warehouseId === undefined ? {} : { warehouseId: input.warehouseId }),
      ...(input.status === undefined ? {} : { status: input.status }),
    };
    const [sessions, total] = await this.prisma.$transaction([
      this.prisma.stockCountSession.findMany({
        where,
        select: sessionSelect,
        orderBy: [{ countDate: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.stockCountSession.count({ where }),
    ]);
    return { data: sessions.map(toSessionDto), total };
  }

  async getSession(context: ActorContext, sessionId: bigint) {
    const session = await this.prisma.stockCountSession.findFirst({
      where: { id: sessionId, companyId: context.companyId },
      select: {
        ...sessionSelect,
        committeeMembers: {
          select: { id: true, memberName: true, memberRole: true },
          orderBy: { id: "asc" },
        },
      },
    });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    return {
      ...toSessionDto(session),
      committee: session.committeeMembers.map((member) => ({
        id: member.id.toString(),
        name: member.memberName,
        role: member.memberRole,
      })),
      summary: await this.summary(context, sessionId, 0),
    };
  }

  async lookupItems(context: ActorContext, sessionId: bigint, query: string, page: number) {
    const session = await this.prisma.stockCountSession.findFirst({
      where: { id: sessionId, companyId: context.companyId }, select: { status: true },
    });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    if (session.status !== "DRAFT") throw new InventoryCountError("INVALID_STATE");

    const value = query.trim().normalize("NFC")
      .replace(/[\u0660-\u0669]/gu, (digit) => String("\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669".indexOf(digit)))
      .replace(/[\u06f0-\u06f9]/gu, (digit) => String("\u06f0\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7\u06f8\u06f9".indexOf(digit)));
    const compactIdentifier = /^[-\s\d]+$/u.test(value) ? value.replace(/[-\s]/gu, "") : value;
    let normalizedBarcode: string | null = null;
    try { normalizedBarcode = normalizeBarcodeLookup(value); } catch { /* Text searches need no barcode normalization. */ }
    const exactWhere: Prisma.InventoryItemWhereInput = {
      companyId: context.companyId, isActive: true,
      OR: [
        { code: value },
        { publicationIdentifier: { in: [...new Set([value, compactIdentifier])] } },
        ...(normalizedBarcode ? [{ barcodes: { some: { normalizedValue: normalizedBarcode, isActive: true } } }] : []),
      ],
    };
    const exactTotal = await this.prisma.inventoryItem.count({ where: exactWhere });
    const where: Prisma.InventoryItemWhereInput = exactTotal ? exactWhere : {
      companyId: context.companyId, isActive: true,
      OR: [{ nameAr: { contains: value } }, { nameEn: { contains: value } }, { author: { contains: value } }],
    };
    const total = exactTotal || await this.prisma.inventoryItem.count({ where });
    const items = total ? await this.prisma.inventoryItem.findMany({
      where, select: lookupItemSelect, orderBy: [{ nameAr: "asc" }, { issueNumber: "asc" }, { id: "asc" }],
      skip: (page - 1) * 50, take: 50,
    }) : [];
    const lines = items.length ? await this.prisma.stockCountLine.findMany({
      where: { companyId: context.companyId, sessionId, inventoryItemId: { in: items.map((item) => item.id) } },
      select: { inventoryItemId: true, countedQuantity: true },
    }) : [];
    const counted = new Map(lines.map((line) => [line.inventoryItemId.toString(), line.countedQuantity?.toString() ?? null]));
    return { total, page, data: items.map((item) => ({
      id: item.id.toString(), nameAr: item.nameAr, code: item.code,
      author: item.author, publisher: item.publisher, publicationIdentifier: item.publicationIdentifier,
      issueNumber: item.issueNumber, periodicalYear: item.periodicalYear, publicationYear: item.publicationYear,
      barcode: item.barcodes[0]?.value ?? null, unitCode: item.unitOfMeasure.code,
      countedQuantity: counted.get(item.id.toString()) ?? null,
    })) };
  }

  async createSession(
    context: ActorContext,
    input: CreateInventoryCountInput,
    idempotencyKey: string,
  ) {
    const committee = normalizeCommittee(input.committee ?? []);
    const locations = new Map<string, { location: string | null; shelf: string | null }>();
    for (const value of input.locations ?? []) {
      const key = value.inventoryItemId.toString();
      if (locations.has(key)) throw new InventoryCountError("DUPLICATE_LINE");
      locations.set(key, {
        location: trimmed(value.location, 300),
        shelf: trimmed(value.shelf, 120),
      });
    }
    const scope = normalizeCountScope(input.scope);
    const fingerprint = JSON.stringify({
      warehouseId: input.warehouseId.toString(),
      countDate: input.countDate.toISOString().slice(0, 10),
      committee: [...committee].sort((a, b) => `${a.name}\u0000${a.role}`.localeCompare(`${b.name}\u0000${b.role}`)),
      locations: [...locations.entries()].sort(([a], [b]) => numericBigIntSort(BigInt(a), BigInt(b))),
      ...(scope ? { scope } : {}),
    });
    return this.idempotency.execute(
      {
        context,
        operation: "CREATE_STOCK_COUNT_SESSION",
        key: idempotencyKey,
        fingerprint,
        responseStatus: 201,
        errors: {
          mismatch: () => new InventoryCountError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new InventoryCountError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM warehouses WHERE id = ${input.warehouseId} AND company_id = ${context.companyId} FOR UPDATE`);
        const warehouse = await tx.warehouse.findFirst({
          where: { id: input.warehouseId, companyId: context.companyId },
          select: { id: true, isActive: true, address: true },
        });
        if (!warehouse) throw new InventoryCountError("NOT_FOUND");
        if (!warehouse.isActive) throw new InventoryCountError("WAREHOUSE_INACTIVE");
        const items = await tx.inventoryItem.findMany({
          where: { companyId: context.companyId, isActive: true },
          include: { unitOfMeasure: true },
          orderBy: { id: "asc" },
        });
        if (items.length === 0) throw new InventoryCountError("EMPTY_WAREHOUSE");
        const balances = await tx.inventoryBalance.findMany({
          where: { companyId: context.companyId, warehouseId: input.warehouseId },
          orderBy: { inventoryItemId: "asc" },
        });
        const balancesByItemId = new Map(balances.map((balance) => [balance.inventoryItemId.toString(), balance]));
        // ADR-063: default bin locations fill lines the request left blank.
        const binLocations = await tx.inventoryBinLocation.findMany({
          where: { companyId: context.companyId, warehouseId: input.warehouseId },
          select: { inventoryItemId: true, location: true, shelf: true },
        });
        const binLocationByItemId = new Map(binLocations.map((row) => [row.inventoryItemId.toString(), row]));
        const unknownLocation = [...locations.keys()].some(
          (itemId) => !items.some((item) => item.id.toString() === itemId),
        );
        if (unknownLocation) throw new InventoryCountError("NOT_FOUND");
        // ADR-160: a partial count keeps only the items whose own location
        // and shelf (request first, then bin location) match the scope.
        const countedItems = scope
          ? items.filter((item) => itemInCountScope(scope, locations.get(item.id.toString()), binLocationByItemId.get(item.id.toString())))
          : items;
        if (countedItems.length === 0) throw new InventoryCountError("EMPTY_COUNT_SCOPE");
        const movementBase = {
          companyId: context.companyId,
          movementDate: { lte: input.countDate },
        } as const;
        const [receipt, issue] = await Promise.all([
          tx.inventoryMovement.findFirst({
            where: { ...movementBase, movementType: "RECEIPT", lines: { some: { toWarehouseId: input.warehouseId } } },
            select: { id: true, movementNumber: true },
            orderBy: [{ movementDate: "desc" }, { id: "desc" }],
          }),
          tx.inventoryMovement.findFirst({
            where: { ...movementBase, movementType: "ISSUE", lines: { some: { fromWarehouseId: input.warehouseId } } },
            select: { id: true, movementNumber: true },
            orderBy: [{ movementDate: "desc" }, { id: "desc" }],
          }),
        ]);
        const session = await tx.stockCountSession.create({
          data: {
            companyId: context.companyId,
            warehouseId: input.warehouseId,
            countDate: input.countDate,
            snapshotAt: new Date(),
            scopeLocation: scope?.location ?? null,
            scopeShelf: scope?.shelf ?? null,
            createdById: context.userId,
            lastReceiptMovementId: receipt?.id ?? null,
            lastReceiptMovementNumber: receipt?.movementNumber ?? null,
            lastIssueMovementId: issue?.id ?? null,
            lastIssueMovementNumber: issue?.movementNumber ?? null,
            committeeMembers: {
              create: committee.map((member) => ({ memberName: member.name, memberRole: member.role })),
            },
            lines: {
              create: countedItems.map((item) => {
                const balance = balancesByItemId.get(item.id.toString());
                const location = locations.get(item.id.toString());
                const resolved = resolveCountBinLocation(location, binLocationByItemId.get(item.id.toString()), warehouse.address);
                return {
                  inventoryItemId: item.id,
                  itemCodeSnapshot: item.code,
                  itemTitleSnapshot: item.nameAr,
                  unitCodeSnapshot: item.unitOfMeasure.code,
                  locationSnapshot: resolved.location,
                  shelfSnapshot: resolved.shelf,
                  bookQuantity: balance?.onHand ?? new Prisma.Decimal(0),
                  bookUnitCostBase: balance?.averageUnitCostBase ?? new Prisma.Decimal(0),
                  bookValueBase: balance?.inventoryValueBase ?? new Prisma.Decimal(0),
                  isValuationInitialized: balance?.isValuationInitialized ?? false,
                };
              }),
            },
          },
          select: sessionSelect,
        });
        return toSessionDto(session);
      },
    );
  }

  async listLines(
    context: ActorContext,
    sessionId: bigint,
    input: { page: number; pageSize: number; search?: string | undefined },
  ) {
    const session = await this.prisma.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { id: true } });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    const recountThreshold = await this.recountThreshold(this.prisma, context.companyId);
    const where: Prisma.StockCountLineWhereInput = {
      companyId: context.companyId,
      sessionId,
      ...(input.search?.trim() ? { OR: [
        { itemCodeSnapshot: { contains: input.search.trim() } },
        { itemTitleSnapshot: { contains: input.search.trim() } },
        { inventoryItem: { barcodes: { some: { value: { contains: input.search.trim() }, isActive: true } } } },
        { locationSnapshot: { contains: input.search.trim() } },
        { shelfSnapshot: { contains: input.search.trim() } },
      ] } : {}),
    };
    const [lines, total, counted, surplus, shortage, copies] = await this.prisma.$transaction([
      this.prisma.stockCountLine.findMany({
        where,
        include: { inventoryItem: { select: { barcodes: { where: { isActive: true }, orderBy: [{ isPrimary: "desc" }, { id: "asc" }], take: 1, select: { value: true } } } } },
        // ADR-063: walk the warehouse by location, then shelf, then item code.
        orderBy: [{ locationSnapshot: { sort: "asc", nulls: "last" } }, { shelfSnapshot: { sort: "asc", nulls: "last" } }, { itemCodeSnapshot: "asc" }, { id: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.stockCountLine.count({ where: { companyId: context.companyId, sessionId } }),
      this.prisma.stockCountLine.count({ where: { companyId: context.companyId, sessionId, countedQuantity: { not: null } } }),
      this.prisma.stockCountLine.count({ where: { companyId: context.companyId, sessionId, varianceQuantity: { gt: 0 } } }),
      this.prisma.stockCountLine.count({ where: { companyId: context.companyId, sessionId, varianceQuantity: { lt: 0 } } }),
      this.prisma.stockCountLine.aggregate({ where: { companyId: context.companyId, sessionId, countedQuantity: { not: null } }, _sum: { countedQuantity: true } }),
    ]);
    return {
      data: lines.map((line) => ({
        id: line.id.toString(), inventoryItemId: line.inventoryItemId.toString(), code: line.itemCodeSnapshot,
        barcode: line.inventoryItem.barcodes[0]?.value ?? null,
        title: line.itemTitleSnapshot, unitCode: line.unitCodeSnapshot, location: line.locationSnapshot, shelf: line.shelfSnapshot,
        bookQuantity: line.bookQuantity.toString(), bookUnitCostBase: line.bookUnitCostBase.toString(), bookValueBase: line.bookValueBase.toString(),
        countedQuantity: line.countedQuantity?.toString() ?? null, varianceQuantity: line.varianceQuantity?.toString() ?? null,
        varianceReason: line.varianceReason, countedByName: line.countedByNameSnapshot, countedAt: line.countedAt?.toISOString() ?? null, version: line.version,
        recountRequired: lineNeedsRecount(recountThreshold, line),
        recountPending: lineAwaitsRecount(recountThreshold, line),
        recountQuantity: line.recountQuantity?.toString() ?? null,
        recountByName: line.recountByNameSnapshot,
        recountAt: line.recountAt?.toISOString() ?? null,
      })),
      summary: {
        total, counted, remaining: total - counted, surplus, shortage, conflicts: 0,
        countedCopies: copies._sum.countedQuantity?.toString() ?? "0",
        recountPending: await this.pendingRecounts(this.prisma, context.companyId, sessionId, recountThreshold),
      } satisfies InventoryCountSummary,
    };
  }

  async bulkEnterCounts(context: ActorContext, sessionId: bigint, rows: BulkCountRow[]) {
    assertDistinctRows(rows);
    if (rows.length === 0) return { conflicts: [], summary: await this.summary(context, sessionId, 0) };
    return this.transactions.execute(
      { operation: "BULK_ENTER_STOCK_COUNTS", companyId: context.companyId },
      async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_sessions WHERE id = ${sessionId} AND company_id = ${context.companyId} FOR UPDATE`);
        const session = await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { id: true, status: true } });
        if (!session) throw new InventoryCountError("NOT_FOUND");
        if (session.status !== "DRAFT") throw new InventoryCountError("INVALID_STATE");
        const ids = rows.map((row) => row.lineId).sort(numericBigIntSort);
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_lines WHERE company_id = ${context.companyId} AND session_id = ${sessionId} AND id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
        const current = await tx.stockCountLine.findMany({
          where: { companyId: context.companyId, sessionId, id: { in: ids } },
          include: { _count: { select: { entries: { where: { reversedAt: null } } } } },
          orderBy: { id: "asc" },
        });
        const byId = new Map(current.map((line) => [line.id.toString(), line]));
        const conflicts: BulkCountConflict[] = [];
        const counterName = await this.resolveCounterName(tx, context.userId);
        for (const row of rows) {
          const line = byId.get(row.lineId.toString());
          if (!line || line.version !== row.expectedVersion) {
            conflicts.push({ lineId: row.lineId.toString(), expectedVersion: row.expectedVersion, actualVersion: line?.version ?? null });
            continue;
          }
          const counted = parseQuantity(row.countedQuantity);
          const variance = counted.minus(line.bookQuantity);
          const reason = trimmed(row.varianceReason, 500);
          if ((line._count?.entries ?? 0) > 0 && line.countedQuantity && !counted.equals(line.countedQuantity)) {
            if (!reason) throw new InventoryCountError("INVALID_VARIANCE_REASON");
          }
          if (!line.countedQuantity || !counted.equals(line.countedQuantity)) await tx.stockCountEntry.create({
            data: {
              companyId: context.companyId, sessionId, lineId: line.id,
              entryKey: `MANUAL-${randomUUID()}`,
              quantity: counted.minus(line.countedQuantity ?? new Prisma.Decimal(0)),
              entryKind: line.countedQuantity === null ? "MANUAL" : "CORRECTION",
              locationReference: line.countedQuantity === null ? null : "تعديل مشرف",
              note: reason,
              counterNameSnapshot: counterName, createdById: context.userId,
            },
          });
          const updated = await tx.stockCountLine.updateMany({
            where: { id: row.lineId, companyId: context.companyId, sessionId, version: row.expectedVersion },
            data: {
              countedQuantity: counted,
              varianceQuantity: variance,
              varianceReason: variance.isZero() ? null : reason,
              countedById: context.userId,
              countedByNameSnapshot: counterName,
              countedAt: new Date(),
              version: { increment: 1 },
            },
          });
          if (updated.count !== 1) conflicts.push({ lineId: row.lineId.toString(), expectedVersion: row.expectedVersion, actualVersion: line.version });
        }
        return { conflicts, summary: await this.summaryInTransaction(tx, context, sessionId, conflicts.length) };
      },
    );
  }

  // ADR-161: revealVariance is false for a counter without
  // inventory_counts.manage, so the entry result hides the variance and the
  // counter cannot work the book quantity back from their own total.
  async addEntry(context: ActorContext, sessionId: bigint, input: CountEntryInput, options: { revealVariance?: boolean } = {}) {
    const revealVariance = options.revealVariance ?? true;
    const quantity = parseEntryQuantity(input.quantity);
    const locationReference = trimmed(input.locationReference, 200);
    const note = trimmed(input.note, 500);
    const entryKey = input.entryKey.trim().slice(0, 100);
    if (entryKey.length < 8) throw new InventoryCountError("INVALID_COUNT");
    return this.transactions.execute(
      { operation: "ADD_STOCK_COUNT_ENTRY", companyId: context.companyId },
      async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_sessions WHERE id = ${sessionId} AND company_id = ${context.companyId} FOR UPDATE`);
        const session = await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { status: true } });
        if (!session) throw new InventoryCountError("NOT_FOUND");
        if (session.status !== "DRAFT") throw new InventoryCountError("INVALID_STATE");
        const existing = await tx.stockCountEntry.findFirst({ where: { companyId: context.companyId, entryKey }, select: {
          lineId: true, sessionId: true, quantity: true, locationReference: true, note: true,
          line: { select: { inventoryItemId: true } },
        } });
        if (existing) {
          if (existing.sessionId !== sessionId || existing.line.inventoryItemId !== input.inventoryItemId || !existing.quantity.equals(quantity) || existing.locationReference !== locationReference || existing.note !== note) {
            throw new InventoryCountError("IDEMPOTENCY_MISMATCH");
          }
          return this.entryResult(tx, context, sessionId, existing.lineId, true, revealVariance);
        }
        let line = await tx.stockCountLine.findFirst({
          where: { companyId: context.companyId, sessionId, inventoryItemId: input.inventoryItemId },
        });
        if (!line) {
          const [item, sessionRecord] = await Promise.all([
            tx.inventoryItem.findFirst({ where: { id: input.inventoryItemId, companyId: context.companyId, isActive: true }, include: { unitOfMeasure: true } }),
            tx.stockCountSession.findFirstOrThrow({ where: { id: sessionId, companyId: context.companyId }, select: { warehouseId: true } }),
          ]);
          if (!item) throw new InventoryCountError("NOT_FOUND");
          const balance = await tx.inventoryBalance.findFirst({ where: { companyId: context.companyId, warehouseId: sessionRecord.warehouseId, inventoryItemId: item.id } });
          line = await tx.stockCountLine.create({
            data: {
              companyId: context.companyId, sessionId, inventoryItemId: item.id,
              itemCodeSnapshot: item.code, itemTitleSnapshot: item.nameAr, unitCodeSnapshot: item.unitOfMeasure.code,
              bookQuantity: balance?.onHand ?? new Prisma.Decimal(0), bookUnitCostBase: balance?.averageUnitCostBase ?? new Prisma.Decimal(0),
              bookValueBase: balance?.inventoryValueBase ?? new Prisma.Decimal(0), isValuationInitialized: balance?.isValuationInitialized ?? false,
            },
          });
        }
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_lines WHERE id = ${line.id} AND company_id = ${context.companyId} FOR UPDATE`);
        const locked = await tx.stockCountLine.findFirstOrThrow({ where: { id: line.id, companyId: context.companyId } });
        const counterName = await this.resolveCounterName(tx, context.userId);
        const total = (locked.countedQuantity ?? new Prisma.Decimal(0)).plus(quantity);
        if (total.isNegative()) throw new InventoryCountError("INVALID_COUNT");
        const variance = total.minus(locked.bookQuantity);
        await tx.stockCountEntry.create({
          data: {
            companyId: context.companyId,
            sessionId,
            lineId: locked.id,
            entryKey,
            quantity,
            locationReference,
            note,
            counterNameSnapshot: counterName,
            createdById: context.userId,
          },
        });
        await tx.stockCountLine.update({
          where: { id: locked.id },
          data: {
            countedQuantity: total,
            varianceQuantity: variance,
            ...(variance.isZero() ? { varianceReason: null } : {}),
            countedById: context.userId,
            countedByNameSnapshot: counterName,
            countedAt: new Date(),
            version: { increment: 1 },
          },
        });
        return this.entryResult(tx, context, sessionId, locked.id, false, revealVariance);
      },
    );
  }

  async listEntries(context: ActorContext, sessionId: bigint, input: { lineId?: bigint | undefined; search?: string | undefined; page: number; pageSize: number }) {
    const session = await this.prisma.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { id: true } });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    const where = countEntryWhere(context, sessionId, input);
    const [entries, total] = await this.prisma.$transaction([
      this.prisma.stockCountEntry.findMany({
      where,
      include: countEntryInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (input.page - 1) * input.pageSize, take: input.pageSize,
    }), this.prisma.stockCountEntry.count({ where }),
    ]);
    const latest = entries.length ? await this.prisma.stockCountEntry.groupBy({
      by: ["lineId"], where: { companyId: context.companyId, sessionId, reversedAt: null, lineId: { in: entries.map((entry) => entry.lineId) } },
      _max: { id: true },
    }) : [];
    const latestByLine = new Map(latest.map((value) => [value.lineId.toString(), value._max.id?.toString()]));
    return { total, page: input.page, data: entries.map((entry) => ({
      id: entry.id.toString(),
      lineId: entry.lineId.toString(),
      code: entry.line.itemCodeSnapshot,
      title: entry.line.itemTitleSnapshot,
      publicationIdentifier: entry.line.inventoryItem.publicationIdentifier,
      barcode: entry.line.inventoryItem.barcodes[0]?.value ?? null,
      quantity: entry.quantity.toString(),
      locationReference: entry.locationReference,
      note: entry.note,
      entryKind: entry.entryKind,
      counterName: entry.counterNameSnapshot,
      createdAt: entry.createdAt.toISOString(),
      reversedAt: entry.reversedAt?.toISOString() ?? null,
      reversalReason: entry.reversalReason,
      canReverse: entry.reversedAt === null && latestByLine.get(entry.lineId.toString()) === entry.id.toString(),
    })) };
  }

  async exportEntries(context: ActorContext, sessionId: bigint, input: { lineId?: bigint | undefined; search?: string | undefined }) {
    const session = await this.prisma.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { id: true } });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    const entries = await this.prisma.stockCountEntry.findMany({
      where: countEntryWhere(context, sessionId, input), include: countEntryInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const data = entries.map((entry) => ({
      code: entry.line.itemCodeSnapshot, title: entry.line.itemTitleSnapshot,
      publicationIdentifier: entry.line.inventoryItem.publicationIdentifier,
      barcode: entry.line.inventoryItem.barcodes[0]?.value ?? null,
      quantity: entry.quantity.toString(), locationReference: entry.locationReference,
      note: entry.note, counterName: entry.counterNameSnapshot,
      createdAt: entry.createdAt.toISOString(), reversedAt: entry.reversedAt?.toISOString() ?? null,
      reversalReason: entry.reversalReason,
    }));
    return { data, total: data.length };
  }

  async reverseEntry(context: ActorContext, sessionId: bigint, entryId: bigint, reason: string) {
    const reversalReason = trimmed(reason, 500);
    if (!reversalReason) throw new InventoryCountError("INVALID_COUNT");
    return this.transactions.execute({ operation: "REVERSE_STOCK_COUNT_ENTRY", companyId: context.companyId }, async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_sessions WHERE id = ${sessionId} AND company_id = ${context.companyId} FOR UPDATE`);
      const session = await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { status: true } });
      if (!session) throw new InventoryCountError("NOT_FOUND");
      if (session.status !== "DRAFT") throw new InventoryCountError("INVALID_STATE");
      const entry = await tx.stockCountEntry.findFirst({ where: { id: entryId, sessionId, companyId: context.companyId } });
      if (!entry) throw new InventoryCountError("NOT_FOUND");
      if (entry.reversedAt) throw new InventoryCountError("ENTRY_ALREADY_REVERSED");
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_lines WHERE id = ${entry.lineId} AND company_id = ${context.companyId} FOR UPDATE`);
      const line = await tx.stockCountLine.findFirstOrThrow({ where: { id: entry.lineId, sessionId, companyId: context.companyId } });
      const latest = await tx.stockCountEntry.findFirst({ where: { lineId: line.id, companyId: context.companyId, reversedAt: null }, orderBy: { id: "desc" }, select: { id: true } });
      if (latest?.id !== entry.id) throw new InventoryCountError("VERSION_CONFLICT");
      const total = (line.countedQuantity ?? new Prisma.Decimal(0)).minus(entry.quantity);
      if (total.isNegative()) throw new InventoryCountError("INVALID_COUNT");
      const prior = await tx.stockCountEntry.count({ where: { lineId: line.id, companyId: context.companyId, reversedAt: null, id: { not: entry.id } } });
      const counted = prior === 0 && total.isZero() ? null : total;
      await tx.stockCountEntry.update({ where: { id: entry.id }, data: { reversedAt: new Date(), reversedById: context.userId, reversalReason } });
      const counterName = await this.resolveCounterName(tx, context.userId);
      await tx.stockCountLine.update({ where: { id: line.id }, data: {
        countedQuantity: counted, varianceQuantity: counted?.minus(line.bookQuantity) ?? null,
        varianceReason: null, countedById: context.userId, countedByNameSnapshot: counterName,
        countedAt: new Date(), version: { increment: 1 },
      } });
      return this.entryResult(tx, context, sessionId, line.id, false);
    });
  }

  async dailyActivity(context: ActorContext, sessionId: bigint, day: string, utcOffsetMinutes: number) {
    const session = await this.prisma.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { id: true } });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    const start = new Date(Date.parse(`${day}T00:00:00.000Z`) - utcOffsetMinutes * 60_000);
    const end = new Date(start.getTime() + 86_400_000);
    const entries = await this.prisma.stockCountEntry.findMany({ where: {
      companyId: context.companyId, sessionId, reversedAt: null,
      entryKind: { in: ["BATCH", "MANUAL"] },
      createdAt: { gte: start, lt: end },
    }, select: { lineId: true, quantity: true } });
    return { day, countedCopies: entries.reduce((sum, entry) => sum.plus(entry.quantity), new Prisma.Decimal(0)).toString(), countedTitles: new Set(entries.map((entry) => entry.lineId.toString())).size };
  }

  async report(context: ActorContext, sessionId: bigint, selection: "counted" | "uncounted" = "counted") {
    const session = await this.prisma.stockCountSession.findFirst({
      where: { id: sessionId, companyId: context.companyId },
      include: {
        warehouse: { select: { code: true, nameAr: true } },
        committeeMembers: { select: { memberName: true, memberRole: true }, orderBy: { id: "asc" } },
      },
    });
    if (!session) throw new InventoryCountError("NOT_FOUND");
    const [lines, summary] = await Promise.all([this.prisma.stockCountLine.findMany({
      where: { companyId: context.companyId, sessionId, countedQuantity: selection === "counted" ? { not: null } : null },
      include: { inventoryItem: { select: { publicationIdentifier: true, barcodes: { where: { isActive: true }, orderBy: [{ isPrimary: "desc" }, { id: "asc" }], take: 1, select: { value: true } } } } },
      // ADR-063: count sheets follow the same location/shelf/code order as the lines list.
      orderBy: [{ locationSnapshot: { sort: "asc", nulls: "last" } }, { shelfSnapshot: { sort: "asc", nulls: "last" } }, { itemCodeSnapshot: "asc" }, { id: "asc" }],
    }), this.summary(context, sessionId, 0)]);
    const notes = selection === "counted" && lines.length ? await this.prisma.stockCountEntry.findMany({
      where: { companyId: context.companyId, sessionId, reversedAt: null, note: { not: null }, lineId: { in: lines.map((line) => line.id) } },
      select: { lineId: true, note: true, quantity: true, counterNameSnapshot: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }) : [];
    const notesByLine = new Map<string, string[]>();
    for (const entry of notes) {
      const text = entry.note?.trim();
      if (!text) continue;
      const key = entry.lineId.toString();
      const values = notesByLine.get(key) ?? [];
      values.push(`${entry.quantity.toString()} · ${entry.counterNameSnapshot} · ${entry.createdAt.toISOString()}: ${text}`);
      notesByLine.set(key, values);
    }
    return {
      session: {
        id: session.id.toString(), countDate: session.countDate.toISOString().slice(0, 10), status: session.status, warehouse: session.warehouse,
        scope: session.scopeLocation === null && session.scopeShelf === null ? null : { location: session.scopeLocation, shelf: session.scopeShelf },
        cutoff: { receiptNumber: session.lastReceiptMovementNumber, issueNumber: session.lastIssueMovementNumber },
        committee: session.committeeMembers.map((member) => ({ name: member.memberName, role: member.memberRole })),
        approvedByName: session.approvedByName,
        summary,
        approvedAt: session.approvedAt?.toISOString() ?? null,
        settlement: session.settlementDate && session.settledAt ? {
          date: session.settlementDate.toISOString().slice(0, 10),
          surplusMovementId: session.surplusMovementId?.toString() ?? null,
          shortageMovementId: session.shortageMovementId?.toString() ?? null,
        } : null,
      },
      rows: lines.map((line) => ({
        code: line.itemCodeSnapshot, barcode: line.inventoryItem.barcodes[0]?.value ?? null, publicationIdentifier: line.inventoryItem.publicationIdentifier, title: line.itemTitleSnapshot, unitCode: line.unitCodeSnapshot,
        locationReference: line.locationSnapshot ?? line.shelfSnapshot,
        bookQuantity: line.bookQuantity.toString(), countedQuantity: line.countedQuantity?.toString() ?? "",
        varianceQuantity: line.varianceQuantity?.toString() ?? "", unitCostBase: line.bookUnitCostBase.toString(),
        varianceValueBase: line.varianceQuantity?.times(line.bookUnitCostBase).toFixed(4) ?? "",
        varianceReason: line.varianceReason ?? "", countedBy: line.countedByNameSnapshot ?? "", notes: notesByLine.get(line.id.toString()) ?? [],
      })),
    };
  }

  /** ADR-042: the company's variance approval threshold; null means the control is off. */
  async getSettings(context: ActorContext) {
    const settings = await this.prisma.inventoryCountSettings.findFirst({
      where: { companyId: context.companyId },
      select: { varianceApprovalThresholdBase: true, recountVarianceQuantity: true, version: true, updatedAt: true },
    });
    return {
      varianceApprovalThresholdBase: settings?.varianceApprovalThresholdBase?.toFixed(4) ?? null,
      recountVarianceQuantity: settings?.recountVarianceQuantity?.toFixed(6) ?? null,
      version: settings?.version ?? 0,
      updatedAt: settings?.updatedAt.toISOString() ?? null,
    };
  }

  async updateSettings(
    context: ActorContext,
    input: { expectedVersion: number; varianceApprovalThresholdBase: string | null; recountVarianceQuantity?: string | null | undefined },
  ) {
    let threshold: Prisma.Decimal | null = null;
    if (input.varianceApprovalThresholdBase !== null) {
      if (!/^\d{1,15}(\.\d{1,4})?$/.test(input.varianceApprovalThresholdBase)) throw new InventoryCountError("INVALID_THRESHOLD");
      threshold = new Prisma.Decimal(input.varianceApprovalThresholdBase);
      if (threshold.lte(0)) throw new InventoryCountError("INVALID_THRESHOLD");
    }
    // ADR-044: absent keeps the current recount threshold, null turns it off.
    const recount = input.recountVarianceQuantity === undefined ? undefined : parseRecountThreshold(input.recountVarianceQuantity);
    if (recount === "INVALID") throw new InventoryCountError("INVALID_THRESHOLD");
    return this.transactions.execute({ operation: "UPDATE_INVENTORY_COUNT_SETTINGS", companyId: context.companyId }, async (tx) => {
      const current = await tx.inventoryCountSettings.findFirst({
        where: { companyId: context.companyId },
        select: { version: true, varianceApprovalThresholdBase: true, recountVarianceQuantity: true },
      });
      if ((current?.version ?? 0) !== input.expectedVersion) throw new InventoryCountError("VERSION_CONFLICT");
      if (current) {
        const changed = await tx.inventoryCountSettings.updateMany({
          where: { companyId: context.companyId, version: input.expectedVersion },
          data: {
            varianceApprovalThresholdBase: threshold,
            ...(recount === undefined ? {} : { recountVarianceQuantity: recount }),
            updatedById: context.userId,
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new InventoryCountError("VERSION_CONFLICT");
      } else {
        await tx.inventoryCountSettings.create({
          data: { companyId: context.companyId, varianceApprovalThresholdBase: threshold, recountVarianceQuantity: recount ?? null, updatedById: context.userId, version: 1 },
        }).catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new InventoryCountError("VERSION_CONFLICT");
          }
          throw error;
        });
      }
      await appendAudit(tx, { data: {
        companyId: context.companyId, actorUserId: context.userId, action: "INVENTORY_COUNT_SETTINGS_UPDATED",
        entityType: "INVENTORY_COUNT_SETTINGS", entityId: context.companyId.toString(),
        details: {
          previousThresholdBase: current?.varianceApprovalThresholdBase?.toFixed(4) ?? null,
          thresholdBase: threshold?.toFixed(4) ?? null,
          previousRecountVarianceQuantity: current?.recountVarianceQuantity?.toFixed(6) ?? null,
          recountVarianceQuantity: recount === undefined
            ? current?.recountVarianceQuantity?.toFixed(6) ?? null
            : recount?.toFixed(6) ?? null,
        },
      } });
      const saved = await tx.inventoryCountSettings.findFirst({
        where: { companyId: context.companyId },
        select: { varianceApprovalThresholdBase: true, recountVarianceQuantity: true, version: true, updatedAt: true },
      });
      return {
        varianceApprovalThresholdBase: saved!.varianceApprovalThresholdBase?.toFixed(4) ?? null,
        recountVarianceQuantity: saved!.recountVarianceQuantity?.toFixed(6) ?? null,
        version: saved!.version,
        updatedAt: saved!.updatedAt.toISOString(),
      };
    });
  }

  async submit(context: ActorContext, sessionId: bigint, expectedVersion: number) {
    return this.transition(context, sessionId, expectedVersion, "DRAFT", async (tx, now) => {
      const remaining = await tx.stockCountLine.count({ where: { companyId: context.companyId, sessionId, countedQuantity: null } });
      if (remaining !== 0) throw new InventoryCountError("INCOMPLETE_COUNT");
      const threshold = await this.recountThreshold(tx, context.companyId);
      if (await this.pendingRecounts(tx, context.companyId, sessionId, threshold) !== 0) throw new InventoryCountError("RECOUNT_REQUIRED");
      return { status: "SUBMITTED" as const, submittedById: context.userId, submittedAt: now };
    });
  }

  async approve(context: ActorContext, sessionId: bigint, expectedVersion: number, approverName: string) {
    const name = trimmed(approverName, 160);
    if (!name) throw new InventoryCountError("INVALID_COMMITTEE");
    return this.transition(context, sessionId, expectedVersion, "SUBMITTED", async (tx, now) => {
      await this.committeeApprovalGate(tx, context.companyId, sessionId);
      return { status: "APPROVED" as const, approvedById: context.userId, approvedByName: name, approvedAt: now };
    });
  }

  // ADR-044: a second person counts a line again. The recount is kept even
  // when it differs, so the committee sees both figures; it confirms the line
  // only while it equals the counted quantity and comes from someone else.
  async recountLine(context: ActorContext, sessionId: bigint, lineId: bigint, quantityInput: string) {
    const quantity = parseQuantity(quantityInput);
    return this.transactions.execute({ operation: "RECOUNT_STOCK_COUNT_LINE", companyId: context.companyId }, async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_sessions WHERE id = ${sessionId} AND company_id = ${context.companyId} FOR UPDATE`);
      const session = await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { status: true } });
      if (!session) throw new InventoryCountError("NOT_FOUND");
      if (session.status !== "DRAFT") throw new InventoryCountError("INVALID_STATE");
      const line = await tx.stockCountLine.findFirst({
        where: { id: lineId, companyId: context.companyId, sessionId },
        select: { countedQuantity: true, countedById: true, recountQuantity: true },
      });
      if (!line) throw new InventoryCountError("NOT_FOUND");
      if (line.countedQuantity === null) throw new InventoryCountError("INVALID_STATE");
      if (line.countedById === context.userId) throw new InventoryCountError("SAME_COUNTER");
      const recounterName = await this.resolveCounterName(tx, context.userId);
      await tx.stockCountLine.update({
        where: { id: lineId },
        data: { recountQuantity: quantity, recountById: context.userId, recountByNameSnapshot: recounterName, recountAt: new Date() },
      });
      await appendAudit(tx, { data: {
        companyId: context.companyId, actorUserId: context.userId, action: "STOCK_COUNT_LINE_RECOUNTED",
        entityType: "STOCK_COUNT_LINE", entityId: lineId.toString(),
        details: {
          sessionId: sessionId.toString(),
          countedQuantity: line.countedQuantity.toString(),
          recountQuantity: quantity.toString(),
          previousRecountQuantity: line.recountQuantity?.toString() ?? null,
          matches: quantity.eq(line.countedQuantity),
        },
      } });
      const threshold = await this.recountThreshold(tx, context.companyId);
      const saved = await tx.stockCountLine.findFirstOrThrow({ where: { id: lineId, companyId: context.companyId } });
      return {
        lineId: lineId.toString(),
        countedQuantity: saved.countedQuantity?.toString() ?? null,
        recountQuantity: saved.recountQuantity?.toString() ?? null,
        recountByName: saved.recountByNameSnapshot,
        recountAt: saved.recountAt?.toISOString() ?? null,
        matches: quantity.eq(line.countedQuantity),
        recountRequired: lineNeedsRecount(threshold, saved),
        recountPending: lineAwaitsRecount(threshold, saved),
        summary: await this.summaryInTransaction(tx, context, sessionId, 0),
      };
    });
  }

  // ADR-043: a submitted or approved count goes back to DRAFT so the
  // committee can correct it. Settled counts are posted and stay closed; a
  // submitted count waiting on the approval engine must be decided there first.
  async reopen(context: ActorContext, sessionId: bigint, expectedVersion: number, reason: string) {
    const why = trimmed(reason, 500);
    if (!why) throw new InventoryCountError("INVALID_REOPEN_REASON");
    return this.transactions.execute({ operation: "STOCK_COUNT_REOPEN", companyId: context.companyId }, async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_sessions WHERE id = ${sessionId} AND company_id = ${context.companyId} FOR UPDATE`);
      const session = await tx.stockCountSession.findFirst({
        where: { id: sessionId, companyId: context.companyId },
        select: {
          status: true, version: true, approvedByName: true, approvedAt: true,
          approvalSnapshotHashSha256: true, approvalVarianceValueBase: true,
        },
      });
      if (!session) throw new InventoryCountError("NOT_FOUND");
      if (session.status !== "SUBMITTED" && session.status !== "APPROVED") throw new InventoryCountError("INVALID_STATE");
      if (session.version !== expectedVersion) throw new InventoryCountError("VERSION_CONFLICT");
      if (session.status === "SUBMITTED" && session.approvalSnapshotHashSha256) throw new InventoryCountError("APPROVAL_PENDING");
      const updated = await tx.stockCountSession.updateMany({
        where: { id: sessionId, companyId: context.companyId, version: expectedVersion, status: session.status },
        data: {
          status: "DRAFT",
          submittedById: null,
          submittedAt: null,
          approvedById: null,
          approvedByName: null,
          approvedAt: null,
          approvalSnapshotHashSha256: null,
          approvalVarianceValueBase: null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new InventoryCountError("VERSION_CONFLICT");
      await appendAudit(tx, { data: {
        companyId: context.companyId, actorUserId: context.userId, action: "STOCK_COUNT_REOPENED",
        entityType: "STOCK_COUNT_SESSION", entityId: sessionId.toString(),
        details: {
          previousStatus: session.status,
          previousVersion: session.version,
          reason: why,
          previousApproverName: session.approvedByName,
          previousApprovedAt: session.approvedAt?.toISOString() ?? null,
          approvedThroughEngine: session.status === "APPROVED" && session.approvalSnapshotHashSha256 !== null,
          approvedVarianceValueBase: session.approvalVarianceValueBase?.toFixed(4) ?? null,
        },
      } });
      return toSessionDto((await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: sessionSelect }))!);
    });
  }

  private async transition(
    context: ActorContext,
    sessionId: bigint,
    expectedVersion: number,
    expectedStatus: "DRAFT" | "SUBMITTED",
    data: (tx: Prisma.TransactionClient, now: Date) => Promise<Prisma.StockCountSessionUpdateManyMutationInput>,
  ) {
    return this.transactions.execute({ operation: `STOCK_COUNT_${expectedStatus}`, companyId: context.companyId }, async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_count_sessions WHERE id = ${sessionId} AND company_id = ${context.companyId} FOR UPDATE`);
      const session = await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: { status: true, version: true } });
      if (!session) throw new InventoryCountError("NOT_FOUND");
      if (session.status !== expectedStatus) throw new InventoryCountError("INVALID_STATE");
      if (session.version !== expectedVersion) throw new InventoryCountError("VERSION_CONFLICT");
      const updated = await tx.stockCountSession.updateMany({
        where: { id: sessionId, companyId: context.companyId, version: expectedVersion, status: expectedStatus },
        data: { ...(await data(tx, new Date())), version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new InventoryCountError("VERSION_CONFLICT");
      return toSessionDto((await tx.stockCountSession.findFirst({ where: { id: sessionId, companyId: context.companyId }, select: sessionSelect }))!);
    });
  }

  private async resolveCounterName(tx: Prisma.TransactionClient, userId: bigint) {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { displayName: true } });
    if (!user) throw new InventoryCountError("NOT_FOUND");
    return user.displayName;
  }

  private async entryResult(tx: Prisma.TransactionClient, context: ActorContext, sessionId: bigint, lineId: bigint, duplicate: boolean, revealVariance = true) {
    const line = await tx.stockCountLine.findFirstOrThrow({ where: { id: lineId, companyId: context.companyId, sessionId } });
    return {
      duplicate,
      line: {
        id: line.id.toString(), inventoryItemId: line.inventoryItemId.toString(), code: line.itemCodeSnapshot,
        title: line.itemTitleSnapshot, countedQuantity: line.countedQuantity?.toString() ?? null,
        varianceQuantity: revealVariance ? line.varianceQuantity?.toString() ?? null : null, version: line.version,
      },
    };
  }

  private summary(context: ActorContext, sessionId: bigint, conflicts: number) {
    return this.prisma.$transaction((tx) => this.summaryInTransaction(tx, context, sessionId, conflicts));
  }

  private async summaryInTransaction(tx: Prisma.TransactionClient, context: ActorContext, sessionId: bigint, conflicts: number): Promise<InventoryCountSummary> {
    const where = { companyId: context.companyId, sessionId };
    const [total, counted, surplus, shortage, copies] = await Promise.all([
      tx.stockCountLine.count({ where }),
      tx.stockCountLine.count({ where: { ...where, countedQuantity: { not: null } } }),
      tx.stockCountLine.count({ where: { ...where, varianceQuantity: { gt: 0 } } }),
      tx.stockCountLine.count({ where: { ...where, varianceQuantity: { lt: 0 } } }),
      tx.stockCountLine.aggregate({ where: { ...where, countedQuantity: { not: null } }, _sum: { countedQuantity: true } }),
    ]);
    const recountPending = await this.pendingRecounts(tx, context.companyId, sessionId, await this.recountThreshold(tx, context.companyId));
    return { total, counted, remaining: total - counted, surplus, shortage, conflicts, countedCopies: copies._sum.countedQuantity?.toString() ?? "0", recountPending };
  }

  private async recountThreshold(client: Prisma.TransactionClient | PrismaClient, companyId: bigint) {
    const settings = await client.inventoryCountSettings.findFirst({ where: { companyId }, select: { recountVarianceQuantity: true } });
    return settings?.recountVarianceQuantity ?? null;
  }

  private async pendingRecounts(client: Prisma.TransactionClient | PrismaClient, companyId: bigint, sessionId: bigint, threshold: Prisma.Decimal | null) {
    if (threshold === null) return 0;
    const [row] = await client.$queryRaw<Array<{ pending: bigint | number }>>(pendingRecountSql(companyId, sessionId, threshold));
    return Number(row?.pending ?? 0);
  }
}
