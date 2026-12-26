import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { InventoryMovementService } from "../src/inventory/inventory-movement-service.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import { AutoReorderSettingsService } from "../src/inventory/reorder-levels/auto-reorder-settings-service.js";
import { InventoryPurchaseReplenishmentAdapter } from "../src/inventory/reorder-levels/purchase-replenishment-adapter.js";
import { INVENTORY_REORDER_POINT_REACHED, type OutboxEnvelope } from "../src/outbox/outbox.js";
import { AutoReorderHandler } from "../src/purchases/auto-reorder-handler.js";
import type { PurchaseOrderService } from "../src/purchases/purchase-order-service.js";
import { AUTO_REORDER_PURPOSE, PurchaseRequestService } from "../src/purchases/purchase-request-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe.runIf(enabled)("automatic reorder (ADR-123) with MariaDB", () => {
  let companyId: bigint, userId: bigint, currencyId: bigint, accountId: bigint, supplierId: bigint, unitId: bigint;
  let warehouseId: bigint;
  const items: Record<"A" | "B" | "C" | "D" | "E" | "F" | "G", bigint> = { A: 0n, B: 0n, C: 0n, D: 0n, E: 0n, F: 0n, G: 0n };
  let requests: PurchaseRequestService;
  let settings: AutoReorderSettingsService;
  let handler: AutoReorderHandler;
  const movementIds: bigint[] = [];
  const context = () => ({ companyId, userId });
  const movements = () => new InventoryMovementService(prisma!);
  let keyNumber = 0;
  const runId = Date.now().toString(36);

  async function removeFiscalYear(id: bigint) {
    const staleMovementIds = (await prisma!.inventoryMovement.findMany({
      where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } },
      select: { id: true },
    })).map(({ id: movementId }) => movementId);
    if (staleMovementIds.length) {
      await prisma!.inventoryMovementLine.deleteMany({ where: { companyId, movementId: { in: staleMovementIds } } });
      await prisma!.inventoryMovement.updateMany({ where: { companyId, id: { in: staleMovementIds } }, data: { reversalOfMovementId: null } });
      await prisma!.inventoryMovement.deleteMany({ where: { companyId, id: { in: staleMovementIds } } });
    }
    const documentIds = (await prisma!.accountingDocument.findMany({
      where: { companyId, fiscalPeriod: { fiscalYearId: id } },
      select: { id: true },
    })).map(({ id: documentId }) => documentId);
    if (documentIds.length) {
      await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: { accountingDocumentId: { in: documentIds } } } });
      await prisma!.journalEntry.deleteMany({ where: { companyId, accountingDocumentId: { in: documentIds } } });
      await prisma!.accountingDocument.deleteMany({ where: { companyId, id: { in: documentIds } } });
    }
    await prisma!.documentSequence.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId, id } });
  }

  async function cleanRequests() {
    const rows = await prisma!.purchaseRequest.findMany({
      where: { companyId, OR: [{ purpose: { startsWith: "IT-ARO" } }, { warehouse: { nameAr: { startsWith: "IT-ARO" } } }] },
      select: { id: true },
    });
    const ids = rows.map((row) => row.id);
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "PURCHASE_REQUEST", entityId: { in: ids.map(String) } } });
    await prisma!.purchaseRequestLine.deleteMany({ where: { companyId, purchaseRequestId: { in: ids } } });
    await prisma!.purchaseRequest.deleteMany({ where: { companyId, id: { in: ids } } });
  }

  async function clean() {
    await cleanRequests();
    await prisma!.purchaseOrderLine.deleteMany({ where: { companyId, purchaseOrder: { supplier: { code: "IT-ARO-SUP" } } } });
    await prisma!.purchaseOrder.deleteMany({ where: { companyId, supplier: { code: "IT-ARO-SUP" } } });
    const warehouses = await prisma!.warehouse.findMany({ where: { companyId, nameAr: { startsWith: "IT-ARO" } }, select: { id: true } });
    const warehouseIds = warehouses.map((row) => row.id);
    await prisma!.outboxEvent.deleteMany({ where: { companyId, eventType: INVENTORY_REORDER_POINT_REACHED, aggregateId: { in: warehouseIds.map(String) } } });
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-ARO-2093" } });
    if (year) await removeFiscalYear(year.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, userId, operation: "CREATE_INVENTORY_MOVEMENT" } });
    await prisma!.inventoryReorderLevel.deleteMany({ where: { companyId, warehouseId: { in: warehouseIds } } });
    await prisma!.inventoryBalance.deleteMany({ where: { companyId, warehouseId: { in: warehouseIds } } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, code: { startsWith: "IT-ARO-" } } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-ARO-U" } });
    await prisma!.auditLog.deleteMany({
      where: {
        companyId,
        OR: [
          { entityType: "WAREHOUSE", entityId: { in: warehouseIds.map(String) } },
          { entityType: "INVENTORY_AUTO_REORDER_SETTINGS" },
          { entityType: "INVENTORY_MOVEMENT", entityId: { in: movementIds.map(String) } },
        ],
      },
    });
    await prisma!.warehouse.deleteMany({ where: { companyId, id: { in: warehouseIds } } });
    await prisma!.supplier.deleteMany({ where: { companyId, code: "IT-ARO-SUP" } });
    await prisma!.account.deleteMany({ where: { companyId, code: "IT-ARO-AP" } });
    await prisma!.inventoryAutoReorderSettings.deleteMany({ where: { companyId } });
  }

  async function move(type: "RECEIPT" | "ISSUE", item: bigint, quantity: string) {
    keyNumber += 1;
    const line = type === "RECEIPT"
      ? { inventoryItemId: item, toWarehouseId: warehouseId, quantity, unitCostBase: "2.00000000" }
      : { inventoryItemId: item, fromWarehouseId: warehouseId, quantity };
    const result = await movements().createMovement(context(), {
      movementType: type, movementDate: "2093-03-01", description: "IT-ARO حركة", lines: [line],
    }, `it-aro-move-${runId}-${keyNumber}`);
    movementIds.push(BigInt(result.id));
  }

  /** The queued checks for this warehouse, oldest first, as the worker would hand them over. */
  async function queued(): Promise<OutboxEnvelope[]> {
    const rows = await prisma!.outboxEvent.findMany({
      where: { companyId, eventType: INVENTORY_REORDER_POINT_REACHED, aggregateId: warehouseId.toString() },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => ({ ...row, attemptCount: 1 }));
  }

  /** Runs every queued check once, like the worker, and marks them processed. */
  async function drain() {
    const events = (await queued()).filter((event) => event.payload !== null);
    const pending = await prisma!.outboxEvent.findMany({
      where: { companyId, eventType: INVENTORY_REORDER_POINT_REACHED, aggregateId: warehouseId.toString(), status: "PENDING" },
      select: { id: true },
    });
    const ids = new Set(pending.map((row) => row.id));
    for (const event of events.filter((candidate) => ids.has(candidate.id))) {
      await handler.handle(event);
      await prisma!.outboxEvent.updateMany({ where: { id: event.id, companyId }, data: { status: "PROCESSED", processedAt: new Date() } });
    }
    return ids.size;
  }

  const autoRequests = () => prisma!.purchaseRequest.findMany({
    where: { companyId, warehouseId, source: "AUTO_REORDER" },
    include: { lines: { orderBy: { lineNumber: "asc" } } },
    orderBy: { id: "asc" },
  });
  const lineSummary = (lines: Array<{ inventoryItemId: bigint | null; quantity: { toFixed: (places: number) => string } }>) =>
    lines.map((line) => [line.inventoryItemId, line.quantity.toFixed(6)]);

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await clean();
    await prisma!.fiscalYear.create({
      data: {
        companyId, name: "IT-ARO-2093", startDate: new Date("2093-01-01"), endDate: new Date("2093-12-31"),
        periods: { create: { periodNumber: 1, name: "IT-ARO فترة", startDate: new Date("2093-01-01"), endDate: new Date("2093-12-31") } },
      },
    });
    warehouseId = (await new InventoryService(prisma!).createWarehouse(context(), { nameAr: "IT-ARO مستودع" })).id;
    const liability = await prisma!.accountType.findFirstOrThrow({ where: { code: "LIABILITY" } });
    accountId = (await prisma!.account.create({ data: { companyId, accountTypeId: liability.id, code: "IT-ARO-AP", nameAr: "ذمم اختبار", level: 1, allowsPosting: true } })).id;
    supplierId = (await prisma!.supplier.create({ data: { companyId, payableAccountId: accountId, code: "IT-ARO-SUP", nameAr: "مورد إعادة الطلب التلقائية" } })).id;
    unitId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "IT-ARO-U", nameAr: "حبة", decimalPlaces: 0 } })).id;
    for (const key of Object.keys(items) as Array<keyof typeof items>) {
      items[key] = (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId: unitId, code: `IT-ARO-${key}`, nameAr: `صنف ${key}` } })).id;
    }
    await prisma!.inventoryReorderLevel.createMany({
      data: [
        { companyId, warehouseId, inventoryItemId: items.A, minimumQuantity: "10", reorderQuantity: "20" },
        // No reorder quantity: the shortfall up to the minimum.
        { companyId, warehouseId, inventoryItemId: items.B, minimumQuantity: "5" },
        // Already on an open purchase request.
        { companyId, warehouseId, inventoryItemId: items.C, minimumQuantity: "5" },
        // Already on an approved purchase order.
        { companyId, warehouseId, inventoryItemId: items.D, minimumQuantity: "5" },
        { companyId, warehouseId, inventoryItemId: items.E, minimumQuantity: "4", reorderQuantity: "12" },
        // Plenty in stock: never requested.
        { companyId, warehouseId, inventoryItemId: items.G, minimumQuantity: "2" },
      ],
    });
    requests = new PurchaseRequestService(prisma!, {} as PurchaseOrderService, new InventoryPurchaseReplenishmentAdapter());
    settings = new AutoReorderSettingsService(prisma!);
    handler = new AutoReorderHandler(requests);
    await move("RECEIPT", items.A, "30");
    await move("RECEIPT", items.E, "10");
    await move("RECEIPT", items.G, "50");
    await requests.create(context(), {
      requestDate: "2093-03-01", warehouseId, purpose: "IT-ARO طلب يدوي",
      lines: [{ inventoryItemId: items.C, description: "صنف C", quantity: "1", estimatedUnitPrice: "0" }],
    });
    const order = await prisma!.purchaseOrder.create({
      data: {
        companyId, code: "IT-ARO-PO", supplierId, warehouseId, currencyId, orderDate: new Date("2093-03-01"),
        status: "APPROVED", supplierNameSnapshot: "مورد", total: "1", createdById: userId,
      },
    });
    await prisma!.purchaseOrderLine.create({
      data: {
        companyId, purchaseOrderId: order.id, lineNumber: 1, inventoryItemId: items.D, description: "صنف D", quantity: "1",
        unitPrice: "1", discountAmount: "0", netAmount: "1", debitAccountId: accountId,
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("does nothing while the company has it off, which is the default", async () => {
    expect(await settings.get(context())).toEqual({ enabled: false, version: 0, updatedAt: null, updatedBy: null });
    await move("ISSUE", items.A, "22");
    expect(await queued()).toEqual([]);
    // Even a stale event finds the setting off.
    await expect(requests.runAutoReorder(companyId, warehouseId)).resolves.toEqual({ outcome: "DISABLED" });
    expect(await autoRequests()).toEqual([]);
  });

  it("turns on through the API with both permissions and CSRF, refuses a stale version, and audits the change", async () => {
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl }, { auth, inventoryAutoReorderSettings: settings });
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);

    await agent.get("/api/v1/inventory-auto-reorder-settings").expect(200).expect(({ body }) => expect(body).toMatchObject({ enabled: false, version: 0 }));
    await agent.put("/api/v1/inventory-auto-reorder-settings").send({ enabled: true, version: 0 }).expect(403);
    await agent.put("/api/v1/inventory-auto-reorder-settings").set("X-CSRF-Token", login.body.csrfToken).send({ enabled: "yes", version: 0 }).expect(400);
    const saved = await agent.put("/api/v1/inventory-auto-reorder-settings").set("X-CSRF-Token", login.body.csrfToken).send({ enabled: true, version: 0 }).expect(200);
    expect(saved.body).toMatchObject({ enabled: true, version: 1, updatedBy: { id: userId.toString() } });
    await agent.put("/api/v1/inventory-auto-reorder-settings").set("X-CSRF-Token", login.body.csrfToken).send({ enabled: false, version: 0 }).expect(409)
      .expect(({ body }) => expect(body.reason).toBe("VERSION_CONFLICT"));

    const audits = await prisma!.auditLog.findMany({ where: { companyId, entityType: "INVENTORY_AUTO_REORDER_SETTINGS", action: "INVENTORY_AUTO_REORDER_SETTINGS_UPDATED" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: userId, details: { previousEnabled: false, enabled: true } });
    // Turning it on queues one check for the warehouse, so what is already short is picked up.
    expect((await queued()).map((event) => event.payload)).toEqual([{ warehouseId: warehouseId.toString(), reason: "ENABLED" }]);
  });

  it("creates one system draft with the short items and skips items already on an open request or order", async () => {
    expect(await drain()).toBe(1);
    const [draft, ...others] = await autoRequests();
    expect(others).toEqual([]);
    expect(draft).toMatchObject({ status: "DRAFT", source: "AUTO_REORDER", requestedById: userId, purpose: AUTO_REORDER_PURPOSE, version: 1 });
    // A is 8 against a minimum of 10: its reorder quantity. B was never stocked: 5 short of its minimum.
    expect(lineSummary(draft!.lines)).toEqual([[items.A, "20.000000"], [items.B, "5.000000"]]);
    const created = await prisma!.auditLog.findFirstOrThrow({ where: { companyId, entityType: "PURCHASE_REQUEST", entityId: draft!.id.toString(), action: "PURCHASE_REQUEST_CREATED" } });
    expect(created.details).toMatchObject({ source: "AUTO_REORDER" });
    const json = await requests.get(context(), draft!.id);
    expect(json.source).toBe("AUTO_REORDER");
  });

  it("adds nothing when the same event is handled again", async () => {
    const [event] = await queued();
    await handler.handle(event!);
    await expect(requests.runAutoReorder(companyId, warehouseId)).resolves.toEqual({ outcome: "NOTHING_TO_REORDER" });
    const drafts = await autoRequests();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.version).toBe(1);
    expect(drafts[0]!.lines).toHaveLength(2);
  });

  it("queues a check in the movement's own transaction, then appends to the open draft instead of making another", async () => {
    // G stays well above its minimum: no check.
    await move("ISSUE", items.G, "1");
    expect(await drain()).toBe(0);
    await move("ISSUE", items.E, "7");
    expect((await queued()).at(-1)?.payload).toEqual({ warehouseId: warehouseId.toString(), reason: "STOCK_DECREASED" });
    expect(await drain()).toBe(1);
    const drafts = await autoRequests();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.version).toBe(2);
    expect(lineSummary(drafts[0]!.lines)).toEqual([[items.A, "20.000000"], [items.B, "5.000000"], [items.E, "12.000000"]]);
    expect(drafts[0]!.lines.map((line) => line.lineNumber)).toEqual([1, 2, 3]);
  });

  it("adds a newly short item once when two runs race", async () => {
    await prisma!.inventoryReorderLevel.create({ data: { companyId, warehouseId, inventoryItemId: items.F, minimumQuantity: "1" } });
    const results = await Promise.all([requests.runAutoReorder(companyId, warehouseId), requests.runAutoReorder(companyId, warehouseId)]);
    expect(results.map((result) => result.outcome).sort()).toEqual(["NOTHING_TO_REORDER", "UPDATED"]);
    const drafts = await autoRequests();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.lines.filter((line) => line.inventoryItemId === items.F)).toHaveLength(1);
  });

  it("starts a new draft once a person has sent the old one for approval, and never touches C or D", async () => {
    const [draft] = await autoRequests();
    await prisma!.purchaseRequest.update({ where: { id_companyId: { id: draft!.id, companyId } }, data: { status: "AWAITING_APPROVAL" } });
    await prisma!.inventoryReorderLevel.update({
      where: { companyId_warehouseId_inventoryItemId: { companyId, warehouseId, inventoryItemId: items.G } },
      data: { minimumQuantity: "60" },
    });
    await move("ISSUE", items.G, "1");
    expect(await drain()).toBe(1);
    const drafts = await autoRequests();
    expect(drafts.map((row) => row.status)).toEqual(["AWAITING_APPROVAL", "DRAFT"]);
    // G is the only item short and not already on its way.
    expect(lineSummary(drafts[1]!.lines)).toEqual([[items.G, "12.000000"]]);
    const everything = drafts.flatMap((row) => row.lines.map((line) => line.inventoryItemId));
    expect(everything).not.toContain(items.C);
    expect(everything).not.toContain(items.D);
  });

  it("stops queueing checks once turned off", async () => {
    const current = await settings.get(context());
    await settings.update(context(), { enabled: false, version: current.version });
    const before = (await queued()).length;
    await move("ISSUE", items.E, "1");
    expect((await queued()).length).toBe(before);
  });
});
