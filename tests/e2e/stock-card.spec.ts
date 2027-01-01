import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 93 (ADR-100): the item stock card from the balances row, through the
 * real UI with a mocked API whose state lives only in this test. Mock bodies
 * carry all required fields of InventoryBalance, InventoryStockCard,
 * InventoryStockCardRow, InventoryStockCardBalance and the item/warehouse
 * references in packages/contracts/openapi.yaml, with no invented fields.
 * The card mock answers per warehouseId/from/to, so a filter the UI forgets
 * to send fails here. Running quantities are computed by the mock the way
 * the server derives them: opening plus each row's in minus out.
 */
const permissions = ["warehouses.view", "inventory_catalog.view", "inventory_movements.view"];

const warehouseA = { id: "21", code: "WH-A", nameAr: "المستودع أ", nameEn: "E2E-SC Warehouse A" };
const warehouseB = { id: "22", code: "WH-B", nameAr: "المستودع ب", nameEn: "E2E-SC Warehouse B" };
const item = {
  id: "31",
  code: "ITM-31",
  primaryBarcode: null,
  nameAr: "صنف تجريبي",
  nameEn: "E2E-SC Item",
  unitOfMeasure: { id: "41", code: "PCS", nameAr: "قطعة", nameEn: "Piece", decimalPlaces: 0 },
};

const balance = {
  id: "51",
  warehouse: warehouseA,
  inventoryItem: item,
  onHand: "70.000000",
  inventoryValueBase: "700.0000",
  averageUnitCostBase: "10.00000000",
  isValuationInitialized: true,
  version: 1,
  movementCount: 3,
  updatedAt: "2026-12-20T09:00:00.000Z",
};

type Row = {
  date: string;
  movementId: string;
  movementNumber: string;
  movementType: string;
  status: "POSTED" | "REVERSED";
  sourceType: string | null;
  sourceDocumentNumber: string | null;
  warehouse: typeof warehouseA;
  direction: "IN" | "OUT";
  quantityIn: string;
  quantityOut: string;
  unitCostBase: string;
  valueBase: string;
  isCostInitialized: boolean;
  runningQuantity: string;
  runningValueBase: string;
};

const row = (partial: Partial<Row> & Pick<Row, "movementId" | "movementNumber">): Row => ({
  date: "2026-12-05",
  movementType: "RECEIPT",
  status: "POSTED",
  sourceType: "PURCHASE_INVOICE",
  sourceDocumentNumber: "PIN-E2E-1",
  warehouse: warehouseA,
  direction: "IN",
  quantityIn: "0.000000",
  quantityOut: "0.000000",
  unitCostBase: "10.00000000",
  valueBase: "0.0000",
  isCostInitialized: true,
  runningQuantity: "0.000000",
  runningValueBase: "0.0000",
  ...partial,
});

function cardFor(warehouseId: string | null, from: string, to: string) {
  const allRows: Row[] = [
    row({
      movementId: "61", movementNumber: "MOV-E2E-61", date: "2026-12-05",
      quantityIn: "100.000000", valueBase: "1000.0000",
      runningQuantity: "100.000000", runningValueBase: "1000.0000",
    }),
    row({
      movementId: "62", movementNumber: "MOV-E2E-62", date: "2026-12-10",
      movementType: "ISSUE", sourceType: "SALES_INVOICE", sourceDocumentNumber: "INV-E2E-9",
      direction: "OUT", quantityOut: "30.000000", valueBase: "-300.0000",
      runningQuantity: "70.000000", runningValueBase: "700.0000",
    }),
    row({
      movementId: "63", movementNumber: "MOV-E2E-63", date: "2026-12-12",
      movementType: "RECEIPT", status: "REVERSED", warehouse: warehouseB,
      quantityIn: "5.000000", valueBase: "50.0000",
      runningQuantity: "75.000000", runningValueBase: "750.0000",
    }),
  ];
  const rows = allRows.filter(
    (candidate) =>
      (!warehouseId || candidate.warehouse.id === warehouseId) &&
      candidate.date >= from &&
      candidate.date <= to,
  );
  const last = rows[rows.length - 1];
  return {
    inventoryItem: item,
    warehouse: warehouseId === warehouseA.id ? warehouseA : warehouseId === warehouseB.id ? warehouseB : null,
    from,
    to,
    opening: { quantity: "0.000000", valueBase: "0.0000" },
    rows,
    closing: last
      ? { quantity: last.runningQuantity, valueBase: last.runningValueBase }
      : { quantity: "0.000000", valueBase: "0.0000" },
    totals: {
      rowCount: rows.length,
      quantityIn: "100.000000",
      quantityOut: "30.000000",
      valueInBase: "1000.0000",
      valueOutBase: "300.0000",
    },
  };
}

async function setup(page: Page, perms: readonly string[] = permissions) {
  // The mocked figures are dated 2026, and the reports open on the current year.
  await page.clock.setFixedTime("2026-12-30T09:00:00Z");
  const queries: string[] = [];
  await mockWave4Api(page, {
    permissions: perms,
    modules: ["INVENTORY"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (path === "/inventory-balances" && method === "GET") {
        await respond.json({ data: [balance], meta: listMeta(1) });
        return true;
      }
      if (path === "/warehouses" && method === "GET") {
        await respond.json({ data: [warehouseA, warehouseB], meta: listMeta(2) });
        return true;
      }
      if (path === "/inventory-items" && method === "GET") {
        await respond.json({ data: [item], meta: listMeta(1) });
        return true;
      }
      if (path === "/reports/inventory-stock-card" && method === "GET") {
        queries.push(url.searchParams.toString());
        await respond.json(
          cardFor(
            url.searchParams.get("warehouseId"),
            url.searchParams.get("from") ?? "",
            url.searchParams.get("to") ?? "",
          ),
        );
        return true;
      }
      return false;
    },
  });
  return { queries };
}

async function openCard(page: Page) {
  await page.goto("/#inventory?section=balances");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  const balanceRow = page.locator("tbody tr").filter({ hasText: "E2E-SC Item" });
  await expect(balanceRow).toBeVisible();
  await balanceRow.getByRole("button", { name: "Stock card", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Item stock card" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("shows movements with the running quantity and value after each row (ADR-100)", async ({ page }) => {
  const { queries } = await setup(page);
  const dialog = await openCard(page);

  // The card opens scoped to the balance row's warehouse.
  const receipt = dialog.locator("tbody tr").filter({ hasText: "MOV-E2E-61" });
  await expect(receipt).toContainText("PIN-E2E-1");
  await expect(receipt).toContainText("100");
  const issue = dialog.locator("tbody tr").filter({ hasText: "MOV-E2E-62" });
  await expect(issue).toContainText("INV-E2E-9");
  await expect(issue).toContainText("70");
  await expect(issue).toContainText("700");
  await expect(dialog.locator("tbody tr")).toHaveCount(2);
  expect(queries.some((query) => query.includes(`inventoryItemId=${item.id}`) && query.includes(`warehouseId=${warehouseA.id}`))).toBe(true);
});

test("switching to all warehouses drops warehouseId and shows the other warehouse row (ADR-100)", async ({ page }) => {
  const { queries } = await setup(page);
  const dialog = await openCard(page);
  await expect(dialog.locator("tbody tr")).toHaveCount(2);

  await dialog.getByLabel("Warehouse", { exact: true }).selectOption("");
  await expect(dialog.locator("tbody tr")).toHaveCount(3);
  const other = dialog.locator("tbody tr").filter({ hasText: "MOV-E2E-63" });
  await expect(other).toContainText("E2E-SC Warehouse B");
  await expect(other).toContainText("75");
  expect(queries.some((query) => !query.includes("warehouseId"))).toBe(true);

  await dialog.getByLabel("Warehouse", { exact: true }).selectOption(warehouseA.id);
  await expect(dialog.locator("tbody tr")).toHaveCount(2);
});

test("narrowing the date range re-requests and can empty the card (ADR-100)", async ({ page }) => {
  const { queries } = await setup(page);
  const dialog = await openCard(page);
  await expect(dialog.locator("tbody tr")).toHaveCount(2);

  await dialog.getByLabel("From date", { exact: true }).fill("2026-12-06");
  await dialog.getByLabel("To date", { exact: true }).fill("2026-12-31");
  await expect(dialog.locator("tbody tr")).toHaveCount(1);
  await expect(dialog.locator("tbody tr").first()).toContainText("MOV-E2E-62");
  expect(queries.some((query) => query.includes("from=2026-12-06") && query.includes("to=2026-12-31"))).toBe(true);

  await dialog.getByLabel("From date", { exact: true }).fill("2026-01-01");
  await dialog.getByLabel("To date", { exact: true }).fill("2026-01-31");
  await expect(dialog.getByText("No movements in this range.")).toBeVisible();
});

test("hides the balances section and stock card without inventory_movements.view (ADR-100)", async ({ page }) => {
  await setup(page, ["warehouses.view", "inventory_catalog.view"]);
  await page.goto("/#inventory?section=balances");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Current balances", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stock card", exact: true })).toHaveCount(0);
});
