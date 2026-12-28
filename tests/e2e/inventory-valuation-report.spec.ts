import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 152 (#382): the current inventory valuation report through the real
 * UI with a mocked API. Mock bodies carry all required fields of
 * InventoryValuationReport / InventoryBalance / Warehouse / InventoryItem
 * in packages/contracts/openapi.yaml, with no invented fields. The report
 * mock answers per valuationStatus/warehouseId/inventoryItemId/search, so
 * a filter the UI forgets to send fails here. No existing spec covered
 * /inventory-valuation-report (searched tests/e2e before writing this).
 */
const permissions = ["warehouses.view", "inventory_movements.view"];

const warehouse = {
  id: "21", branchId: null, code: "WH-21", nameAr: "المستودع الرئيسي",
  nameEn: "E2E-VAL Warehouse", address: null, isActive: true, version: 0,
};
const unit = { id: "41", code: "PCS", nameAr: "قطعة", nameEn: "Piece", decimalPlaces: 0, isActive: true, version: 0 };
const itemRef = (id: string, code: string, nameEn: string, barcode: string) => ({
  id, code, primaryBarcode: barcode, nameAr: nameEn, nameEn,
  unitOfMeasure: { id: unit.id, code: unit.code, nameAr: unit.nameAr, nameEn: unit.nameEn, decimalPlaces: 0 },
});
const listItem = (id: string, code: string, nameEn: string, barcode: string) => ({
  id, code, nameAr: nameEn, nameEn, description: null, author: null, publisher: null,
  publicationYear: null, edition: null, publicationIdentifier: null, issueNumber: null,
  primaryBarcode: { value: barcode, symbology: "CODE_128" },
  isActive: true, version: 0, image: null, unitOfMeasure: unit,
});
const items = [
  listItem("31", "ITM-31", "E2E-VAL Valued item", "E2E-VAL-BC-31"),
  listItem("32", "ITM-32", "E2E-VAL Unvalued item", "E2E-VAL-BC-32"),
];
const rows = [
  {
    id: "51",
    warehouse: { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr, nameEn: warehouse.nameEn },
    inventoryItem: itemRef("31", "ITM-31", "E2E-VAL Valued item", "E2E-VAL-BC-31"),
    onHand: "10.000000", inventoryValueBase: "250.0000", averageUnitCostBase: "25.00000000",
    isValuationInitialized: true, version: 1, movementCount: 2, updatedAt: "2026-12-20T09:00:00.000Z",
  },
  {
    id: "52",
    warehouse: { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr, nameEn: warehouse.nameEn },
    inventoryItem: itemRef("32", "ITM-32", "E2E-VAL Unvalued item", "E2E-VAL-BC-32"),
    onHand: "4.000000", inventoryValueBase: "0.0000", averageUnitCostBase: "0.00000000",
    isValuationInitialized: false, version: 0, movementCount: 1, updatedAt: "2026-12-20T09:00:00.000Z",
  },
];

function reportFor(url: URL) {
  const status = url.searchParams.get("valuationStatus") ?? "ALL";
  const warehouseId = url.searchParams.get("warehouseId");
  const inventoryItemId = url.searchParams.get("inventoryItemId");
  const search = (url.searchParams.get("search") ?? "").toLowerCase();
  const data = rows.filter((row) =>
    (status === "ALL" || (status === "VALUED") === row.isValuationInitialized)
    && (!warehouseId || row.warehouse.id === warehouseId)
    && (!inventoryItemId || row.inventoryItem.id === inventoryItemId)
    && (!search || row.inventoryItem.nameEn.toLowerCase().includes(search) || row.inventoryItem.code.toLowerCase().includes(search)));
  const valued = data.filter((row) => row.isValuationInitialized);
  return {
    generatedAt: "2026-12-27T08:00:00.000Z",
    basis: "CURRENT_BALANCE",
    valuationPolicy: "MOVING_WEIGHTED_AVERAGE",
    rows: data,
    totals: {
      rowCount: data.length,
      valuedRowCount: valued.length,
      unvaluedRowCount: data.length - valued.length,
      valuedInventoryValueBase: valued.reduce((sum, row) => sum + Number(row.inventoryValueBase), 0).toFixed(4),
    },
  };
}

async function setup(page: Page, options: { forbiddenOnce?: boolean } = {}) {
  const queries: string[] = [];
  let forbiddenPending = options.forbiddenOnce ?? false;
  await mockWave4Api(page, {
    permissions,
    modules: ["INVENTORY"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (path === "/inventory-valuation-report" && method === "GET") {
        queries.push(url.searchParams.toString());
        if (forbiddenPending) {
          forbiddenPending = false;
          await respond.json({ status: 403, code: "FORBIDDEN", reason: "FORBIDDEN" }, 403);
          return true;
        }
        await respond.json(reportFor(url));
        return true;
      }
      if (path === "/warehouses" && method === "GET") {
        await respond.json({ data: [warehouse], meta: listMeta(1) });
        return true;
      }
      if (path === "/inventory-items" && method === "GET") {
        await respond.json({ data: items, meta: listMeta(items.length) });
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/inventory-valuation-report.xlsx*", async (route) => {
    queries.push(`xlsx?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "Content-Disposition": 'attachment; filename="inventory-current-valuation.xlsx"' },
      body: "E2E-VAL xlsx",
    });
  });
  return { queries };
}

async function openReport(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Inventory reports", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Current inventory valuation", exact: true })).toBeVisible();
}

test("shows valued and unvalued balances, with the unvalued row excluded from the total (task 152)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);

  const valued = page.locator("tbody tr").filter({ hasText: "E2E-VAL Valued item" });
  await expect(valued).toContainText("E2E-VAL Warehouse");
  await expect(valued).toContainText("25");
  await expect(valued).toContainText("250");
  await expect(valued).toContainText("Valued");
  const unvalued = page.locator("tbody tr").filter({ hasText: "E2E-VAL Unvalued item" });
  await expect(unvalued).toContainText("Unvalued");
  await expect(unvalued).toContainText("—");
  await expect(page.getByText("1 balance(s) are unvalued and excluded from the total.")).toBeVisible();
  await expect(page.locator(".metric-card").first()).toContainText("250");
  expect(queries).toContain("valuationStatus=ALL");
});

test("status, warehouse and search filters are sent and narrow the rows (task 152)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);
  await expect(page.locator("tbody tr")).toHaveCount(2);

  await page.getByLabel("Valuation status", { exact: true }).selectOption("UNVALUED");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("E2E-VAL Unvalued item");
  expect(queries.some((query) => query.includes("valuationStatus=UNVALUED"))).toBe(true);

  await page.getByLabel("Warehouse", { exact: true }).selectOption(warehouse.id);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  expect(queries.some((query) => query.includes(`warehouseId=${warehouse.id}`))).toBe(true);

  await page.getByLabel("Search code or name", { exact: true }).fill("E2E-VAL Valued");
  await expect(page.getByText("No balances match the filters.")).toBeVisible();
  expect(queries.some((query) => query.includes("search=E2E-VAL+Valued"))).toBe(true);
});

test("downloads Excel with the applied status filter (task 152)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);
  await page.getByLabel("Valuation status", { exact: true }).selectOption("VALUED");
  await expect(page.locator("tbody tr")).toHaveCount(1);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("inventory-current-valuation.xlsx");
  expect(queries).toContain("xlsx?valuationStatus=VALUED");
});

test("shows the translated error when forbidden, then recovers on retry (task 152)", async ({ page }) => {
  await setup(page, { forbiddenOnce: true });
  await openReport(page);

  const alert = page.getByRole("alert").filter({ hasText: "permission" });
  await expect(alert).toContainText("You do not have permission to perform this action.");
  await expect(alert).not.toContainText("FORBIDDEN");
  await alert.getByRole("button").click();
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-VAL Valued item" })).toBeVisible();
});
