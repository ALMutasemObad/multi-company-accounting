import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import {
  InventoryMovementError,
  InventoryMovementService,
  type InventoryMovementInput,
} from "../src/inventory/inventory-movement-service.js";

const context = { companyId: 7n, userId: 11n };

type SessionFixture = {
  id: bigint;
  companyId: bigint;
  warehouseId: bigint;
  status: "APPROVED" | "DRAFT";
  version: number;
  snapshotAt: Date;
  lines: Array<{
    id: bigint;
    inventoryItemId: bigint;
    bookQuantity: Prisma.Decimal;
    countedAt: Date | null;
    createdAt: Date;
    countedQuantity: Prisma.Decimal | null;
    varianceQuantity: Prisma.Decimal;
    varianceReason: string | null;
    bookUnitCostBase: Prisma.Decimal;
  }>;
};

const snapshotAt = new Date("2026-09-22T08:00:00.000Z");
// 12:00 in Riyadh, business date 2026-09-22.
const countedAt = new Date("2026-09-22T09:00:00.000Z");

const unvaluedSurplusLine = () => ({
  id: 1003n,
  inventoryItemId: 103n,
  bookQuantity: new Prisma.Decimal(0),
  countedAt: countedAt,
  createdAt: snapshotAt,
  countedQuantity: new Prisma.Decimal(2),
  varianceQuantity: new Prisma.Decimal(2),
  varianceReason: "BOOK_ERROR",
  bookUnitCostBase: new Prisma.Decimal(0),
});

type MovedLine = {
  inventoryItemId: bigint;
  fromWarehouseId: bigint | null;
  toWarehouseId: bigint | null;
  quantity: Prisma.Decimal;
  movement: { id: bigint; movementNumber: string; createdAt: Date; movementDate: Date };
};

const sale = (id: bigint, itemId: bigint, quantity: number, recordedAt: string, movementDate: string): MovedLine => ({
  inventoryItemId: itemId,
  fromWarehouseId: 3n,
  toWarehouseId: null,
  quantity: new Prisma.Decimal(quantity),
  movement: { id, movementNumber: `IMV-${id.toString()}`, createdAt: new Date(recordedAt), movementDate: new Date(`${movementDate}T00:00:00.000Z`) },
});

const receipt = (id: bigint, itemId: bigint, quantity: number, recordedAt: string, movementDate: string): MovedLine => ({
  ...sale(id, itemId, quantity, recordedAt, movementDate),
  fromWarehouseId: null,
  toWarehouseId: 3n,
});

const approvedSession = (overrides: Partial<SessionFixture> = {}): SessionFixture => ({
  id: 90n,
  companyId: context.companyId,
  warehouseId: 3n,
  status: "APPROVED",
  version: 2,
  snapshotAt,
  lines: [
    {
      id: 1001n,
      inventoryItemId: 101n,
      bookQuantity: new Prisma.Decimal(10),
      countedAt: countedAt,
      createdAt: snapshotAt,
      countedQuantity: new Prisma.Decimal(15),
      varianceQuantity: new Prisma.Decimal(5),
      varianceReason: "UNRECORDED_RECEIPT",
      bookUnitCostBase: new Prisma.Decimal(2.5),
    },
    {
      id: 1002n,
      inventoryItemId: 102n,
      bookQuantity: new Prisma.Decimal(10),
      countedAt: countedAt,
      createdAt: snapshotAt,
      countedQuantity: new Prisma.Decimal(7),
      varianceQuantity: new Prisma.Decimal(-3),
      varianceReason: "DAMAGED",
      bookUnitCostBase: new Prisma.Decimal(4),
    },
  ],
  ...overrides,
});

const movementRecord = (id: bigint, input: InventoryMovementInput) => ({
  id,
  movementNumber: `IMV-${id.toString()}`,
  movementType: input.movementType,
  movementDate: new Date(`${input.movementDate}T00:00:00.000Z`),
  description: input.description,
  externalReference: input.externalReference ?? null,
  sourceType: null,
  sourceId: null,
  sourceEvent: null,
  sourceDocumentNumberSnapshot: null,
  status: "POSTED" as const,
  version: 0,
  createdAt: new Date("2026-09-22T09:00:00.000Z"),
  createdBy: { displayName: "مختص المخزون" },
  accountingDocument: null,
  offsetAccount: null,
  reversalOfMovement: null,
  reversedByMovement: null,
  lines: [],
});

type StockState = {
  onHand?: Record<string, number>;
  moved?: MovedLine[];
  entries?: Array<{ lineId: bigint; createdAt: Date }>;
  thresholdBase?: string;
};

function fixture(session: SessionFixture, stock: StockState = {}) {
  const createdInputs: InventoryMovementInput[] = [];
  const update = vi.fn().mockResolvedValue({
    id: session.id,
    status: "SETTLED",
    version: session.version + 1,
    settlementDate: new Date("2026-09-22T00:00:00.000Z"),
  });
  const auditCreate = vi.fn().mockResolvedValue({ id: 1n });
  const onHand = stock.onHand
    ?? Object.fromEntries(session.lines.map((line) => [line.inventoryItemId.toString(), line.bookQuantity.toNumber()]));
  const executeRaw = vi.fn().mockResolvedValue(session.lines.length);
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: session.id }]),
    $executeRaw: executeRaw,
    company: { findFirst: vi.fn().mockResolvedValue({ timezone: "Asia/Riyadh" }) },
    stockCountSession: {
      findFirst: vi.fn().mockResolvedValue(session),
      update,
    },
    stockCountEntry: {
      groupBy: vi.fn().mockResolvedValue((stock.entries ?? []).map((entry) => ({ lineId: entry.lineId, _max: { createdAt: entry.createdAt } }))),
    },
    inventoryBalance: {
      findMany: vi.fn().mockResolvedValue(Object.entries(onHand).map(([itemId, quantity]) => ({
        inventoryItemId: BigInt(itemId),
        onHand: new Prisma.Decimal(quantity),
      }))),
    },
    inventoryMovementLine: { findMany: vi.fn().mockResolvedValue(stock.moved ?? []) },
    inventoryCountSettings: {
      findFirst: vi.fn().mockResolvedValue(stock.thresholdBase
        ? { varianceApprovalThresholdBase: new Prisma.Decimal(stock.thresholdBase) }
        : null),
    },
    auditLog: { create: auditCreate },
    organizationAuditLog: { create: vi.fn() },
  };
  const service = Object.create(InventoryMovementService.prototype) as InventoryMovementService;
  Object.assign(service as unknown as Record<string, unknown>, {
    commands: {
      execute: vi.fn(async (_options: unknown, work: (value: typeof tx) => unknown) => work(tx)),
    },
    createAccountedManualMovement: vi.fn(async (
      _tx: typeof tx,
      _context: typeof context,
      input: InventoryMovementInput,
    ) => {
      createdInputs.push(input);
      return movementRecord(BigInt(700 + createdInputs.length), input);
    }),
  });
  return { service, tx, createdInputs, update, auditCreate, executeRaw };
}

describe("inventory count settlement", () => {
  it("refuses to settle variances above the company threshold that were approved only by name (ADR-042)", async () => {
    const setup = fixture(approvedSession(), { thresholdBase: "1" });

    await expect(setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-threshold")).rejects.toMatchObject({ reason: "VARIANCE_APPROVAL_REQUIRED" });
    expect(setup.createdInputs).toEqual([]);
    expect(setup.update).not.toHaveBeenCalled();
  });

  it("settles under a threshold the variances stay within (ADR-042)", async () => {
    const setup = fixture(approvedSession(), { thresholdBase: "1000000" });

    await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-under-threshold");
    expect(setup.createdInputs).toHaveLength(2);
  });

  it("posts one inbound and one outbound adjustment, then marks the count settled", async () => {
    const setup = fixture(approvedSession());

    const result = await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90");

    expect(setup.createdInputs).toEqual([
      {
        movementType: "ADJUSTMENT_IN",
        movementDate: "2026-09-22",
        description: "تسوية فروقات جلسة الجرد 90",
        externalReference: "STOCK_COUNT:90:SURPLUS",
        lines: [{
          inventoryItemId: 101n,
          toWarehouseId: 3n,
          quantity: "5.000000",
          unitCostBase: "2.50000000",
        }],
      },
      {
        movementType: "ADJUSTMENT_OUT",
        movementDate: "2026-09-22",
        description: "تسوية فروقات جلسة الجرد 90",
        externalReference: "STOCK_COUNT:90:SHORTAGE",
        lines: [{ inventoryItemId: 102n, fromWarehouseId: 3n, quantity: "3.000000" }],
      },
    ]);
    expect(setup.update).toHaveBeenCalledWith({
      where: { id: 90n },
      data: expect.objectContaining({
        status: "SETTLED",
        surplusMovementId: 701n,
        shortageMovementId: 702n,
        settledById: context.userId,
        version: { increment: 1 },
      }),
    });
    expect(setup.auditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      companyId: context.companyId,
      action: "STOCK_COUNT_SETTLED",
      entityId: "90",
      details: {
        surplusMovementId: "701",
        shortageMovementId: "702",
        cutoffPolicy: "PER_LINE_NO_FREEZE",
        linesMovedAfterCutoff: 0,
        lateMovements: [],
      },
    }) });
    expect(result).toMatchObject({
      sessionId: "90",
      status: "SETTLED",
      version: 3,
      surplusMovement: { id: "701", movementType: "ADJUSTMENT_IN" },
      shortageMovement: { id: "702", movementType: "ADJUSTMENT_OUT" },
    });
  });

  it("uses an explicitly supplied surplus cost when the snapshot has no valued cost", async () => {
    const session = approvedSession({
      lines: [unvaluedSurplusLine()],
    });
    const setup = fixture(session);

    await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
      surplusUnitCosts: { "103": "8.75000000" },
    }, "settle-count-90-cost");

    expect(setup.createdInputs[0]?.lines[0]).toMatchObject({
      inventoryItemId: 103n,
      quantity: "2.000000",
      unitCostBase: "8.75000000",
    });
  });

  it("does not finalize the session when either accounting movement fails", async () => {
    const setup = fixture(approvedSession());
    const failingCreator = vi.fn(async (
      _tx: typeof setup.tx,
      _context: typeof context,
      input: InventoryMovementInput,
    ) => {
      setup.createdInputs.push(input);
      if (input.movementType === "ADJUSTMENT_OUT") throw new Error("posting failed");
      return movementRecord(701n, input);
    });
    Object.assign(setup.service as unknown as Record<string, unknown>, {
      createAccountedManualMovement: failingCreator,
    });

    await expect(setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-failed-posting")).rejects.toThrow("posting failed");

    expect(failingCreator).toHaveBeenCalledTimes(2);
    expect(failingCreator.mock.calls[0]?.[0]).toBe(setup.tx);
    expect(failingCreator.mock.calls[1]?.[0]).toBe(setup.tx);
    expect(setup.update).not.toHaveBeenCalled();
    expect(setup.auditCreate).not.toHaveBeenCalled();
  });

  it("settles against the book at each item's count moment when stock keeps moving", async () => {
    // Item 101 sold 4 and item 102 received 5 after they were counted.
    const setup = fixture(approvedSession(), {
      onHand: { "101": 6, "102": 15 },
      moved: [
        sale(501n, 101n, 4, "2026-09-22T10:00:00.000Z", "2026-09-22"),
        receipt(502n, 102n, 5, "2026-09-22T10:30:00.000Z", "2026-09-22"),
      ],
      entries: [
        { lineId: 1001n, createdAt: countedAt },
        { lineId: 1002n, createdAt: countedAt },
      ],
    });

    await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-moving");

    expect(setup.createdInputs.map((input) => [input.movementType, input.lines[0]?.quantity])).toEqual([
      ["ADJUSTMENT_IN", "5.000000"],
      ["ADJUSTMENT_OUT", "3.000000"],
    ]);
    expect(setup.executeRaw).toHaveBeenCalledTimes(1);
    expect(setup.auditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      details: expect.objectContaining({ linesMovedAfterCutoff: 2, lateMovements: [] }),
    }) });
  });

  it("treats movement recorded after the snapshot but before the count as part of the book", async () => {
    // Item 101 sold 4 at 08:30, before it was counted at 09:00, and 6 were found.
    const setup = fixture(approvedSession(), {
      onHand: { "101": 6, "102": 10 },
      moved: [sale(503n, 101n, 4, "2026-09-22T08:30:00.000Z", "2026-09-22")],
      entries: [
        { lineId: 1001n, createdAt: countedAt },
        { lineId: 1002n, createdAt: countedAt },
      ],
    });
    const session = approvedSession();
    session.lines[0]!.countedQuantity = new Prisma.Decimal(6);
    setup.tx.stockCountSession.findFirst.mockResolvedValue(session);

    await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-before-count");

    expect(setup.createdInputs).toHaveLength(1);
    expect(setup.createdInputs[0]).toMatchObject({
      movementType: "ADJUSTMENT_OUT",
      lines: [{ inventoryItemId: 102n, quantity: "3.000000" }],
    });
    expect(setup.update).toHaveBeenCalledWith({ where: { id: 90n }, data: expect.objectContaining({ surplusMovementId: null }) });
  });

  it("keeps a back-dated movement recorded after the count inside the book and lists it for review", async () => {
    // Recorded at 11:00 UTC on the count day, but dated the day before the count.
    const setup = fixture(approvedSession(), {
      onHand: { "101": 6, "102": 10 },
      moved: [sale(504n, 101n, 4, "2026-09-22T11:00:00.000Z", "2026-09-21")],
      entries: [{ lineId: 1001n, createdAt: countedAt }],
    });
    const session = approvedSession();
    session.lines[0]!.countedQuantity = new Prisma.Decimal(6);
    setup.tx.stockCountSession.findFirst.mockResolvedValue(session);

    await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-late");

    expect(setup.createdInputs.map((input) => input.movementType)).toEqual(["ADJUSTMENT_OUT"]);
    expect(setup.auditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      details: expect.objectContaining({
        linesMovedAfterCutoff: 0,
        lateMovements: [{
          movementId: "504",
          movementNumber: "IMV-504",
          movementDate: "2026-09-21",
          recordedAt: "2026-09-22T11:00:00.000Z",
          inventoryItemId: "101",
          netQuantity: "-4.000000",
        }],
      }),
    }) });
  });

  it("uses the latest kept count entry as the cut-off, not the line's application clock", async () => {
    // The line clock says 12:00, but the last entry was saved at 09:00 and a sale followed at 10:00.
    const session = approvedSession();
    session.lines[0]!.countedAt = new Date("2026-09-22T12:00:00.000Z");
    const setup = fixture(session, {
      onHand: { "101": 6, "102": 10 },
      moved: [sale(505n, 101n, 4, "2026-09-22T10:00:00.000Z", "2026-09-22")],
      entries: [{ lineId: 1001n, createdAt: countedAt }],
    });

    await setup.service.settleApprovedCount(context, 90n, {
      expectedVersion: 2,
      settlementDate: "2026-09-22",
    }, "settle-count-90-entry-cutoff");

    expect(setup.createdInputs[0]).toMatchObject({
      movementType: "ADJUSTMENT_IN",
      lines: [{ inventoryItemId: 101n, quantity: "5.000000" }],
    });
  });

  it.each([
    ["rejects a non-approved session", approvedSession({ status: "DRAFT" }), 2, "INVALID_STATE"],
    ["rejects a stale session version", approvedSession(), 1, "VERSION_CONFLICT"],
    ["requires a cost for an unvalued surplus", approvedSession({
      lines: [unvaluedSurplusLine()],
    }), 2, "MISSING_SURPLUS_COST"],
  ] as const)("%s without partially posting a movement", async (_name, session, expectedVersion, reason) => {
    const setup = fixture(session);

    await expect(setup.service.settleApprovedCount(context, 90n, {
      expectedVersion,
      settlementDate: "2026-09-22",
    }, `rejected-${reason}`)).rejects.toEqual(new InventoryMovementError(reason));

    expect(setup.createdInputs).toEqual([]);
    expect(setup.update).not.toHaveBeenCalled();
    expect(setup.auditCreate).not.toHaveBeenCalled();
  });
});
