import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 157 (#387): external stock positions (consignment, stock held by
 * others, goods in transit) through the real UI with a mocked API whose
 * state lives only in this test. Mock bodies carry all required fields of
 * ExternalStockPosition / ExternalInventoryParty / Warehouse /
 * InventoryItem in packages/contracts/openapi.yaml, with no invented
 * fields. No existing spec covered /external-stock-positions (searched
 * tests/e2e before writing).
 */
const permissions = [
  "warehouses.view",
  "inventory_movements.view",
  "inventory_movements.create",
  "inventory_movements.reverse",
];

const party = { id: "71", code: "EXT-71", nameAr: "E2E-EXT Custody party", nameEn: "E2E-EXT Custody party", isActive: true };
const warehouse = {
  id: "21", branchId: null, code: "WH-21", nameAr: "E2E-EXT Warehouse",
  nameEn: "E2E-EXT Warehouse", address: null, isActive: true, version: 0,
};
const unit = { id: "41", code: "PCS", nameAr: "قطعة", nameEn: "Piece", decimalPlaces: 0, isActive: true, version: 0 };
const listItem = {
  id: "31", code: "ITM-31", nameAr: "E2E-EXT Item", nameEn: "E2E-EXT Item", description: null,
  author: null, publisher: null, publicationYear: null, edition: null,
  publicationIdentifier: null, issueNumber: null,
  primaryBarcode: { value: "E2E-EXT-BC-31", symbology: "CODE_128" },
  isActive: true, version: 0, image: null, unitOfMeasure: unit,
};
const itemRef = { id: "31", code: "ITM-31", nameAr: "E2E-EXT Item", nameEn: "E2E-EXT Item", unitCode: "PCS" };

type Position = {
  id: string;
  positionType: "THIRD_PARTY_HELD_BY_US" | "OWNED_HELD_BY_THIRD_PARTY" | "OWNED_IN_TRANSIT";
  quantity: string;
  inventoryValueBase: string | null;
  version: number;
  externalLocation: string | null;
  transitOrigin: string | null;
  transitDestination: string | null;
  item: typeof itemRef;
  party: typeof party;
  warehouse: { id: string; code: string; nameAr: string } | null;
  lastEvent: { id: string; eventType: string; effectiveDate: string; sourceReference: string; reversed: boolean } | null;
};

async function setup(page: Page) {
  const queries: string[] = [];
  const bodies: Record<string, unknown> = {};
  const idempotencyKeys: Record<string, string | undefined> = {};
  const positions: Position[] = [
    {
      id: "81", positionType: "THIRD_PARTY_HELD_BY_US", quantity: "7.000000", inventoryValueBase: null,
      version: 1, externalLocation: null, transitOrigin: null, transitDestination: null,
      item: itemRef, party, warehouse: { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr },
      lastEvent: { id: "91", eventType: "INCREASE", effectiveDate: "2026-12-20", sourceReference: "E2E-EXT-CONSIGN-1", reversed: false },
    },
    {
      id: "82", positionType: "OWNED_HELD_BY_THIRD_PARTY", quantity: "10.000000", inventoryValueBase: "500.0000",
      version: 1, externalLocation: "E2E-EXT External store", transitOrigin: null, transitDestination: null,
      item: itemRef, party, warehouse: null,
      lastEvent: { id: "92", eventType: "INCREASE", effectiveDate: "2026-12-21", sourceReference: "E2E-EXT-HELD-1", reversed: false },
    },
    {
      id: "83", positionType: "OWNED_IN_TRANSIT", quantity: "3.000000", inventoryValueBase: "150.0000",
      version: 1, externalLocation: null, transitOrigin: "E2E-EXT Origin port", transitDestination: "E2E-EXT Destination depot",
      item: itemRef, party, warehouse: null,
      lastEvent: { id: "93", eventType: "INCREASE", effectiveDate: "2026-12-22", sourceReference: "E2E-EXT-TRANSIT-1", reversed: false },
    },
  ];
  await mockWave4Api(page, {
    permissions,
    modules: ["INVENTORY"],
    handler: async (request, respond) => {
      const { path, method, url, body, headers } = request;
      if (path === "/external-stock-positions" && method === "GET") {
        queries.push(url.searchParams.toString());
        const type = url.searchParams.get("positionType");
        await respond.json({ data: positions.filter((position) => !type || position.positionType === type) });
        return true;
      }
      if (path === "/external-inventory-parties" && method === "GET") {
        await respond.json({ data: [party] });
        return true;
      }
      if (path === "/inventory-items" && method === "GET") {
        await respond.json({ data: [listItem], meta: listMeta(1) });
        return true;
      }
      if (path === "/warehouses" && method === "GET") {
        await respond.json({ data: [warehouse], meta: listMeta(1) });
        return true;
      }
      if (path === "/external-stock-positions/events" && method === "POST") {
        if (body.positionId) {
          bodies.adjust = body;
          idempotencyKeys.adjust = headers["idempotency-key"];
          const position = positions.find((candidate) => candidate.id === body.positionId)!;
          const delta = Number(body.quantity) * (body.eventType === "DECREASE" ? -1 : 1);
          position.quantity = (Number(position.quantity) + delta).toFixed(6);
          if (body.inventoryValueBase !== null) {
            position.inventoryValueBase = (Number(position.inventoryValueBase ?? 0)
              + Number(body.inventoryValueBase) * (body.eventType === "DECREASE" ? -1 : 1)).toFixed(4);
          }
          position.version += 1;
          position.lastEvent = {
            id: "94", eventType: String(body.eventType), effectiveDate: String(body.effectiveDate),
            sourceReference: String(body.sourceReference), reversed: false,
          };
          await respond.json(position, 201);
          return true;
        }
        bodies.create = body;
        idempotencyKeys.create = headers["idempotency-key"];
        const created: Position = {
          id: "84",
          positionType: body.positionType as Position["positionType"],
          quantity: Number(body.quantity).toFixed(6),
          inventoryValueBase: body.inventoryValueBase === null ? null : Number(body.inventoryValueBase).toFixed(4),
          version: 1,
          externalLocation: (body.externalLocation as string | null) ?? null,
          transitOrigin: (body.transitOrigin as string | null) ?? null,
          transitDestination: (body.transitDestination as string | null) ?? null,
          item: itemRef,
          party,
          warehouse: body.warehouseId ? { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr } : null,
          lastEvent: {
            id: "95", eventType: "INCREASE", effectiveDate: String(body.effectiveDate),
            sourceReference: String(body.sourceReference), reversed: false,
          },
        };
        positions.push(created);
        await respond.json(created, 201);
        return true;
      }
      const reverse = path.match(/^\/external-stock-position-events\/(\d+)\/reverse$/u);
      if (reverse && method === "POST") {
        bodies.reverse = body;
        idempotencyKeys.reverse = headers["idempotency-key"];
        const position = positions.find((candidate) => candidate.lastEvent?.id === reverse[1])!;
        position.lastEvent = { ...position.lastEvent!, reversed: true };
        position.version += 1;
        await respond.json(position);
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/external-stock-positions.xlsx*", async (route) => {
    queries.push(`xlsx?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "Content-Disposition": 'attachment; filename="external-stock-positions.xlsx"' },
      body: "E2E-EXT xlsx",
    });
  });
  return { queries, bodies, idempotencyKeys };
}

async function openPanel(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Custody and in-transit stock", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(3);
}

test("shows consignment unvalued, held stock at cost and the transit route (task 157)", async ({ page }) => {
  await setup(page);
  await openPanel(page);

  const consignment = page.locator("tbody tr").filter({ hasText: "E2E-EXT-CONSIGN-1" });
  await expect(consignment).toContainText("Third-party goods in our warehouses");
  await expect(consignment).toContainText("WH-21");
  await expect(consignment).toContainText("Not valued");
  const held = page.locator("tbody tr").filter({ hasText: "E2E-EXT-HELD-1" });
  await expect(held).toContainText("Our stock held by others");
  await expect(held).toContainText("E2E-EXT External store");
  await expect(held).toContainText("500");
  const transit = page.locator("tbody tr").filter({ hasText: "E2E-EXT-TRANSIT-1" });
  await expect(transit).toContainText("Goods in transit");
  await expect(transit).toContainText("E2E-EXT Origin port");
  await expect(transit).toContainText("E2E-EXT Destination depot");
});

test("type filter is sent and the Excel export carries it (task 157)", async ({ page }) => {
  const { queries } = await setup(page);
  await openPanel(page);

  await page.getByLabel("Balance type", { exact: true }).selectOption("OWNED_IN_TRANSIT");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("E2E-EXT-TRANSIT-1");
  expect(queries).toContain("positionType=OWNED_IN_TRANSIT");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Excel", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("external-stock-positions.xlsx");
  expect(queries).toContain("xlsx?positionType=OWNED_IN_TRANSIT");
});

test("records a new held-by-others balance with an idempotency key (task 157)", async ({ page }) => {
  const { bodies, idempotencyKeys } = await setup(page);
  await openPanel(page);

  await page.getByRole("button", { name: "Add balance", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add external balance" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Balance type/).selectOption("OWNED_HELD_BY_THIRD_PARTY");
  await dialog.getByLabel(/Location at external party/).fill("E2E-EXT Second store");
  await dialog.getByLabel(/^Quantity/).fill("6");
  await dialog.getByLabel(/^Total cost/).fill("240");
  await dialog.getByLabel(/Document reference/).fill("E2E-EXT-HELD-2");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.locator("tbody tr").filter({ hasText: "E2E-EXT-HELD-2" })).toContainText("E2E-EXT Second store");
  expect(bodies.create).toMatchObject({
    positionType: "OWNED_HELD_BY_THIRD_PARTY",
    inventoryItemId: "31",
    custodyPartyId: "71",
    warehouseId: null,
    externalLocation: "E2E-EXT Second store",
    eventType: "INCREASE",
    quantity: "6",
    inventoryValueBase: "240",
    sourceReference: "E2E-EXT-HELD-2",
  });
  expect(idempotencyKeys.create).toBeTruthy();
});

test("decreases a held balance, then reverses its latest movement (task 157)", async ({ page }) => {
  const { bodies, idempotencyKeys } = await setup(page);
  await openPanel(page);

  const held = page.locator("tbody tr").filter({ hasText: "E2E-EXT-HELD-1" });
  await held.getByRole("button", { name: "Decrease", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Decrease balance" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Quantity/).fill("4");
  await dialog.getByLabel(/^Total cost/).fill("200");
  await dialog.getByLabel(/Document reference/).fill("E2E-EXT-RETURN-1");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  const updated = page.locator("tbody tr").filter({ hasText: "E2E-EXT-RETURN-1" });
  await expect(updated).toContainText("6");
  await expect(updated).toContainText("300");
  expect(bodies.adjust).toMatchObject({
    positionId: "82", eventType: "DECREASE", quantity: "4",
    inventoryValueBase: "200", sourceReference: "E2E-EXT-RETURN-1",
  });
  expect(idempotencyKeys.adjust).toBeTruthy();

  await updated.getByRole("button", { name: "Reverse latest", exact: true }).click();
  await expect(page.getByText("The latest movement was reversed.")).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-EXT-RETURN-1" })
    .getByRole("button", { name: "Reverse latest", exact: true })).toHaveCount(0);
  expect(idempotencyKeys.reverse).toBeTruthy();
});
