import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 153 (#383): the inventory aging / slow-movement report through the
 * real UI with a mocked API. Mock bodies carry all required fields of
 * InventoryAgingReport / InventoryAgingRow (and the valuation report the
 * panel loads first) in packages/contracts/openapi.yaml, with no invented
 * fields. The mock classifies by the requested slow/stagnant thresholds,
 * so a threshold the UI forgets to send fails here. No existing spec
 * covered /inventory-aging-report (searched tests/e2e before writing).
 */
const permissions = ["warehouses.view", "inventory_movements.view"];

type Classification = "ACTIVE" | "SLOW_MOVING" | "STAGNANT" | "NO_MOVEMENT";
const balances = [
  { balanceId: "51", inventoryItemId: "31", barcode: "E2E-AGE-BC-31", itemName: "E2E-AGE Fresh item", ageDays: 10 as number | null, lastMovementDate: "2026-12-17" as string | null, onHand: "5.000000", averageUnitCostBase: "20.00000000" as string | null, inventoryValueBase: "100.0000" as string | null, isValuationInitialized: true },
  { balanceId: "52", inventoryItemId: "32", barcode: "E2E-AGE-BC-32", itemName: "E2E-AGE Old item", ageDays: 100 as number | null, lastMovementDate: "2026-09-18" as string | null, onHand: "4.000000", averageUnitCostBase: "50.00000000" as string | null, inventoryValueBase: "200.0000" as string | null, isValuationInitialized: true },
  { balanceId: "53", inventoryItemId: "33", barcode: null, itemName: "E2E-AGE Never moved item", ageDays: null, lastMovementDate: null, onHand: "2.000000", averageUnitCostBase: null, inventoryValueBase: null, isValuationInitialized: false },
];

function agingFor(url: URL) {
  const asOf = url.searchParams.get("asOf") ?? "";
  const slowMovingDays = Number(url.searchParams.get("slowMovingDays") ?? "90");
  const stagnantDays = Number(url.searchParams.get("stagnantDays") ?? "180");
  const classify = (ageDays: number | null): Classification =>
    ageDays === null ? "NO_MOVEMENT" : ageDays >= stagnantDays ? "STAGNANT" : ageDays >= slowMovingDays ? "SLOW_MOVING" : "ACTIVE";
  const rows = balances.map((balance) => ({
    balanceId: balance.balanceId,
    inventoryItemId: balance.inventoryItemId,
    barcode: balance.barcode,
    itemName: balance.itemName,
    unitOfMeasureCode: "PCS",
    warehouseId: "21",
    warehouseCode: "WH-21",
    warehouseName: "E2E-AGE Warehouse",
    onHand: balance.onHand,
    lastMovementDate: balance.lastMovementDate,
    ageDays: balance.ageDays,
    classification: classify(balance.ageDays),
    averageUnitCostBase: balance.averageUnitCostBase,
    inventoryValueBase: balance.inventoryValueBase,
    valuationWarning: balance.isValuationInitialized ? null : "UNVALUED_BALANCE_EXCLUDED_FROM_TOTALS",
    isValuationInitialized: balance.isValuationInitialized,
  }));
  const totalFor = (classification: Classification) => {
    const matching = rows.filter((row) => row.classification === classification);
    return {
      balanceCount: matching.length,
      valuedInventoryValueBase: matching.reduce((sum, row) => sum + Number(row.inventoryValueBase ?? 0), 0).toFixed(4),
    };
  };
  return {
    asOf,
    policy: { slowMovingDays, stagnantDays },
    rows,
    summary: {
      balanceCount: rows.length,
      unvaluedBalanceCount: rows.filter((row) => !row.isValuationInitialized).length,
      valuedInventoryTotalBase: rows.reduce((sum, row) => sum + Number(row.inventoryValueBase ?? 0), 0).toFixed(4),
      classificationTotals: {
        ACTIVE: totalFor("ACTIVE"),
        SLOW_MOVING: totalFor("SLOW_MOVING"),
        STAGNANT: totalFor("STAGNANT"),
        NO_MOVEMENT: totalFor("NO_MOVEMENT"),
      },
    },
  };
}

async function setup(page: Page) {
  const queries: string[] = [];
  await mockWave4Api(page, {
    permissions,
    modules: ["INVENTORY"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (path === "/inventory-aging-report" && method === "GET") {
        queries.push(url.searchParams.toString());
        await respond.json(agingFor(url));
        return true;
      }
      if (path === "/inventory-valuation-report" && method === "GET") {
        await respond.json({
          generatedAt: "2026-12-27T08:00:00.000Z", basis: "CURRENT_BALANCE",
          valuationPolicy: "MOVING_WEIGHTED_AVERAGE", rows: [],
          totals: { rowCount: 0, valuedRowCount: 0, unvaluedRowCount: 0, valuedInventoryValueBase: "0.0000" },
        });
        return true;
      }
      if ((path === "/warehouses" || path === "/inventory-items") && method === "GET") {
        await respond.json({ data: [], meta: listMeta(0) });
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/inventory-aging-report.xlsx*", async (route) => {
    queries.push(`xlsx?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "Content-Disposition": 'attachment; filename="inventory-aging-2026-12-27.xlsx"' },
      body: "E2E-AGE xlsx",
    });
  });
  return { queries };
}

async function openReport(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Inventory reports", exact: true }).click();
  await page.getByRole("button", { name: "Inventory aging and slow movement", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inventory aging and slow movement", exact: true })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(3);
}

test("classifies fresh, slow and never-moved balances and warns about the unvalued one (task 153)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);

  await expect(page.locator("tbody tr").filter({ hasText: "E2E-AGE Fresh item" })).toContainText("Active");
  const old = page.locator("tbody tr").filter({ hasText: "E2E-AGE Old item" });
  await expect(old).toContainText("Slow-moving");
  await expect(old).toContainText("100");
  await expect(old).toContainText("200");
  const never = page.locator("tbody tr").filter({ hasText: "E2E-AGE Never moved item" });
  await expect(never).toContainText("No recorded movement");
  await expect(never).toContainText("No barcode");
  await expect(page.getByText("1 balance(s) are unvalued and excluded from the total.")).toBeVisible();
  await expect(page.locator(".metric-card").filter({ hasText: "Total valued inventory" })).toContainText("300");
  expect(queries.some((query) => query.includes("slowMovingDays=90") && query.includes("stagnantDays=180"))).toBe(true);
});

test("classification filter narrows rows locally without a new report request (task 153)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);
  const before = queries.length;

  await page.getByLabel("Classification", { exact: true }).selectOption("SLOW_MOVING");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("E2E-AGE Old item");
  expect(queries.length).toBe(before);

  await page.getByLabel("Classification", { exact: true }).selectOption("STAGNANT");
  await expect(page.getByText("No balances match this classification.")).toBeVisible();
});

test("changing as-of and thresholds re-requests and reclassifies; an invalid policy sends nothing (task 153)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);

  await page.getByLabel("As of", { exact: true }).fill("2026-12-27");
  await page.getByLabel("Slow after (days)", { exact: true }).fill("30");
  await page.getByLabel("Stagnant after (days)", { exact: true }).fill("60");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-AGE Old item" })).toContainText("Stagnant");
  expect(queries).toContain("asOf=2026-12-27&slowMovingDays=30&stagnantDays=60");

  const before = queries.length;
  await page.getByLabel("Stagnant after (days)", { exact: true }).fill("30");
  await expect(page.getByText("The stagnant threshold must be greater than the slow-moving threshold.")).toBeVisible();
  expect(queries.length).toBe(before);
});

test("downloads Excel for the applied as-of date and thresholds (task 153)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);
  await page.getByLabel("As of", { exact: true }).fill("2026-12-27");
  await expect(page.locator("tbody tr")).toHaveCount(3);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("inventory-aging-2026-12-27.xlsx");
  expect(queries).toContain("xlsx?asOf=2026-12-27&slowMovingDays=90&stagnantDays=180");
});
