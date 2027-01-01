import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// ADR-062/ADR-063: setting a reorder level puts the item in the
// below-minimum report, and default bin locations fill a new count
// session's lines ordered by location, then shelf, then item code. The API
// is mocked with the real OpenAPI shapes and derives the report rows and
// the line order from what the UI saved, as the server does; the UI is the
// real one.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = [
  "warehouses.view",
  "warehouses.manage",
  "branches.view",
  "inventory_catalog.view",
  "inventory_catalog.manage",
  "inventory_movements.view",
  "inventory_counts.enter",
  "inventory_counts.manage",
  "purchase_requests.manage",
];

const warehouse = { id: "42", branchId: null, code: "E2E-IP-WH", nameAr: "مستودع التخطيط", nameEn: "E2E-IP Warehouse", address: null, isActive: true, version: 0 };
const unit = { id: "9", code: "PCS", nameAr: "قطعة", nameEn: "Piece", decimalPlaces: 0, isActive: true, version: 0 };
const item = (id: string, code: string, nameEn: string) => ({
  id, code, nameAr: nameEn, nameEn, description: null, author: null, publisher: null,
  publicationYear: null, edition: null, publicationIdentifier: null, issueNumber: null,
  periodicalYear: null, primaryBarcode: null, isActive: true, version: 0,
  unitOfMeasure: unit, image: null,
});
const items = [
  item("43", "E2E-IP-ITEM-A", "E2E-IP Alpha title"),
  item("44", "E2E-IP-ITEM-B", "E2E-IP Beta title"),
  item("45", "E2E-IP-ITEM-C", "E2E-IP Gamma title"),
];
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });

/** Name or code search with pages, as the server answers. */
function searched<T extends { code: string; nameEn: string | null }>(values: T[], url: URL) {
  const term = (url.searchParams.get("search") ?? "").toLowerCase();
  const pageNumber = Number(url.searchParams.get("page"));
  const pageSize = Number(url.searchParams.get("pageSize"));
  const found = values.filter((value) => `${value.code} ${value.nameEn ?? ""}`.toLowerCase().includes(term));
  return {
    data: found.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
    meta: { page: pageNumber, pageSize, total: found.length, totalPages: Math.ceil(found.length / pageSize) },
  };
}

/** Types in a search picker and takes the one option that matches. */
async function pick(page: Page, label: string, text: string) {
  await page.getByRole("combobox", { name: label, exact: true }).fill(text);
  await page.getByRole("option", { name: text }).click();
}

type Bin = { location: string | null; shelf: string | null };

async function mockApi(page: Page) {
  const state = {
    level: null as { minimumQuantity: string; reorderQuantity: string | null } | null,
    bins: new Map<string, Bin>(),
    sessionCreated: false,
    countDate: "",
    mutations: [] as string[],
    bodies: {} as Record<string, unknown>,
    binBodies: [] as unknown[],
    /** Item ids the server refuses, and a wait before it answers. */
    binRefused: [] as string[],
    binAnswer: Promise.resolve(),
    requestKeys: [] as string[],
    levels: [] as Array<Record<string, unknown> & { id: string }>,
    levelQueries: [] as string[],
    items,
    warehouses: [warehouse],
  };
  const onHand = "3.000000";
  const report = () => {
    const rows = state.level && Number(onHand) <= Number(state.level.minimumQuantity)
      ? [{
          warehouse: reference(warehouse),
          inventoryItem: { ...reference(items[0]!), primaryBarcode: null, unitOfMeasure: unit },
          onHand,
          minimumQuantity: state.level.minimumQuantity,
          reorderQuantity: state.level.reorderQuantity,
          shortageQuantity: (Number(state.level.minimumQuantity) - Number(onHand)).toFixed(6),
          suggestedQuantity: (Number(state.level.minimumQuantity) - Number(onHand)
            + Number(state.level.reorderQuantity ?? 0)).toFixed(6),
        }]
      : [];
    return {
      generatedAt: "2026-02-10T08:00:00.000Z",
      basis: "CURRENT_BALANCE",
      rows,
      totals: { rowCount: rows.length, warehouseCount: rows.length ? 1 : 0 },
    };
  };
  const binRows = () => [...state.bins.entries()]
    .map(([inventoryItemId, bin], index) => ({
      id: String(60 + index),
      warehouse: reference(warehouse),
      inventoryItem: { ...reference(state.items.find((value) => value.id === inventoryItemId)!), primaryBarcode: null },
      location: bin.location,
      shelf: bin.shelf,
      version: 0,
    }))
    .sort((left, right) =>
      (left.location ?? "").localeCompare(right.location ?? "")
      || (left.shelf ?? "").localeCompare(right.shelf ?? "")
      || left.inventoryItem.code.localeCompare(right.inventoryItem.code));
  // ADR-063: a new session's lines carry the default location and shelf and
  // are ordered by location, then shelf, then item code.
  const countLines = () => items
    .map((value, index) => ({
      id: String(81 + index),
      inventoryItemId: value.id,
      code: value.code,
      barcode: null,
      title: value.nameEn,
      unitCode: "PCS",
      location: state.bins.get(value.id)?.location ?? null,
      shelf: state.bins.get(value.id)?.shelf ?? null,
      bookQuantity: "10.000000", bookUnitCostBase: "5.00000000", bookValueBase: "50.0000",
      countedQuantity: null, varianceQuantity: null, varianceReason: null,
      countedByName: null, countedAt: null, version: 0,
      recountRequired: false, recountPending: false,
      recountQuantity: null, recountByName: null, recountAt: null,
    }))
    .sort((left, right) =>
      (left.location ?? "￿").localeCompare(right.location ?? "￿")
      || (left.shelf ?? "￿").localeCompare(right.shelf ?? "￿")
      || left.code.localeCompare(right.code));
  const summary = () => ({
    total: items.length, counted: 0, remaining: items.length,
    surplus: 0, shortage: 0, conflicts: 0, countedCopies: "0.000000", recountPending: 0,
  });
  const session = () => ({
    id: "71",
    warehouseId: warehouse.id,
    countDate: state.countDate,
    snapshotAt: `${state.countDate}T08:00:00.000Z`,
    status: "DRAFT",
    version: 0,
    cutoff: { receipt: null, issue: null },
    submittedAt: null,
    approvedAt: null,
    approvedByName: null,
    settlement: null,
    committee: [],
    summary: summary(),
    varianceApproval: { valueBase: "0.0000", pending: false },
  });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) => route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) state.mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY", "PURCHASES"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/warehouses") return json(searched(state.warehouses, url));
    if (path === "/branches") return json({ data: [], meta: meta(0) });
    if (path === "/inventory-items") return json(searched(state.items, url));

    if (path === "/inventory-reorder-report") return json(report());
    if (path === "/inventory-reorder-levels" && method === "GET") {
      state.levelQueries.push(url.search);
      const pageNumber = Number(url.searchParams.get("page"));
      const pageSize = Number(url.searchParams.get("pageSize"));
      const term = url.searchParams.get("search") ?? "";
      const found = state.levels.filter((value) => JSON.stringify(value).includes(term));
      return json({
        data: found.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
        meta: { page: pageNumber, pageSize, total: found.length, totalPages: Math.ceil(found.length / pageSize) },
      });
    }
    if (path.startsWith("/inventory-reorder-levels/42/") && method === "DELETE") {
      state.levels = state.levels.filter((value) => value.id !== path.split("/").at(-1));
      return route.fulfill({ status: 204, body: "" });
    }
    if (path === "/inventory-reorder-levels/42/43" && method === "PUT") {
      state.bodies.level = request.postDataJSON();
      state.level = state.bodies.level as typeof state.level;
      return json({
        warehouse: reference(warehouse),
        inventoryItem: { ...reference(items[0]!), primaryBarcode: null },
        ...state.level,
        version: 0,
      });
    }

    if (path === "/purchase-requests/from-reorder-report" && method === "POST") {
      state.bodies.request = request.postDataJSON();
      state.requestKeys.push(request.headers()["idempotency-key"] ?? "");
      if (state.requestKeys.length === 1) return json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "NOTHING_TO_REORDER" }, 422);
      return json({ request: { code: "PRQ-000007", lines: [{}] }, coveredItemCount: 2, remainingItemCount: 0 }, 201);
    }

    if (path === "/inventory-bin-locations" && method === "POST") {
      const body = request.postDataJSON() as { rows: Array<{ warehouseId: string; inventoryItemId: string; location: string | null; shelf: string | null }> };
      state.binBodies.push(body);
      await state.binAnswer;
      const refused = body.rows.filter((row) => state.binRefused.includes(row.inventoryItemId));
      for (const row of body.rows) if (!refused.includes(row)) state.bins.set(row.inventoryItemId, { location: row.location, shelf: row.shelf });
      return json({
        results: body.rows.map((row) => refused.includes(row) ? { status: "ERROR", reason: "INVENTORY_ITEM_INACTIVE" } : { status: "SET", reason: null }),
        totals: { total: body.rows.length, succeeded: body.rows.length - refused.length, failed: refused.length },
      });
    }
    if (path === "/inventory-bin-locations") {
      const rows = binRows();
      return json({ data: rows, meta: meta(rows.length) });
    }

    if (path === "/inventory-count-sessions" && method === "POST") {
      const body = request.postDataJSON() as { warehouseId: string; countDate: string };
      state.bodies.session = body;
      state.countDate = body.countDate;
      state.sessionCreated = true;
      return json(session(), 201);
    }
    if (path === "/inventory-count-sessions") {
      return json({ data: state.sessionCreated ? [session()] : [], meta: meta(state.sessionCreated ? 1 : 0) });
    }
    if (path === "/inventory-count-sessions/71") return json(session());
    if (path === "/inventory-count-sessions/71/lines") {
      const lines = countLines();
      return json({ data: lines, meta: meta(lines.length), summary: summary() });
    }
    if (path === "/inventory-count-sessions/71/daily-activity") {
      return json({ day: url.searchParams.get("day"), countedCopies: "0.000000", countedTitles: 0 });
    }
    if (path === "/inventory-count-sessions/71/variance-approval") {
      return json({
        sessionId: "71", thresholdBase: null, varianceValueBase: "0.0000",
        approvalRequired: false, pending: false, approvedThroughEngine: false, approvedVarianceValueBase: null,
      });
    }

    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });
  return state;
}

test("sets a reorder level and sees the item in the below-minimum report", async ({ page }) => {
  const state = await mockApi(page);

  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Reorder levels" }).click();
  await expect(page.getByRole("heading", { name: "Items at or below their minimum" })).toBeVisible();
  await expect(page.getByText("No items are at or below their minimum.")).toBeVisible();

  await pick(page, "Warehouse", warehouse.code);
  await pick(page, "Item", items[0]!.code);
  await page.getByLabel("Minimum", { exact: true }).fill("10");
  await page.getByLabel("Reorder quantity (optional)").fill("20");
  await page.getByRole("button", { name: "Set level" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Reorder level saved." })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "E2E-IP Alpha title" });
  await expect(row).toBeVisible();
  await expect(row).toContainText("E2E-IP-ITEM-A");
  await expect(row).toContainText("E2E-IP Warehouse");
  // On hand 3 against a minimum of 10: shortage 7, suggested 27.
  await expect(row.locator("td").nth(3)).toHaveText("3");
  await expect(row.locator("td").nth(4)).toHaveText("10");
  await expect(row.locator("td").nth(5)).toHaveText("20");
  await expect(row.locator("td").nth(6)).toHaveText("7");
  await expect(row.locator("td").nth(7)).toHaveText("27");
  await expect(page.getByText("No items are at or below their minimum.")).toHaveCount(0);

  expect(state.bodies.level).toEqual({ minimumQuantity: "10", reorderQuantity: "20" });
  expect(state.mutations).toEqual(["PUT /inventory-reorder-levels/42/43"]);

  // ADR-106: one warehouse has short items, so one click requests them; a retry reuses its key.
  const createRequest = page.getByRole("button", { name: "Create purchase request" });
  await page.getByLabel("Search by item or warehouse").fill("Alpha");
  await expect(page.getByText("Choose one warehouse and clear the search")).toBeVisible();
  await expect(createRequest).toBeDisabled();
  await page.getByLabel("Search by item or warehouse").fill("");
  await createRequest.click();
  await expect(page.getByText("There is nothing to order for this warehouse")).toBeVisible();
  await createRequest.click();
  await expect(page.getByText("Draft purchase request PRQ-000007 created with 1 items.")).toBeVisible();
  await expect(page.getByText("2 items were left out")).toBeVisible();
  expect(state.bodies.request).toMatchObject({ warehouseId: warehouse.id, purpose: "Restock items that reached their minimum" });
  expect(state.requestKeys[0]).toBeTruthy();
  expect(state.requestKeys[1]).toBe(state.requestKeys[0]);
});

test("lists every configured level and clears one whose stock is above it", async ({ page }) => {
  const state = await mockApi(page);
  // 26 levels fill one page of 25 and leave one on the second. The below-minimum report stays empty.
  state.levels = Array.from({ length: 26 }, (_, index) => {
    const value = item(String(200 + index), `LEVEL-${String(index + 1).padStart(2, "0")}`, `Stocked item ${index + 1}`);
    return {
      id: value.id, warehouse: reference(warehouse),
      inventoryItem: { ...reference(value), primaryBarcode: null, unitOfMeasure: unit },
      minimumQuantity: "2.000000", reorderQuantity: index === 25 ? "12.000000" : null,
      version: 0, createdAt: "2026-02-10T08:00:00.000Z", updatedAt: "2026-02-10T08:00:00.000Z",
    };
  });
  await page.goto("/#inventory");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Reorder levels" }).click();
  await expect(page.getByText("No items are at or below their minimum.")).toBeVisible();
  const levels = page.getByRole("region", { name: "Configured levels" });
  await expect(levels.locator("tbody tr")).toHaveCount(25);

  await page.getByRole("button", { name: "Next" }).click();
  const last = levels.getByRole("row").filter({ hasText: "Stocked item 26" });
  await expect(last).toContainText("E2E-IP Warehouse");
  await expect(last.locator("td").nth(3)).toHaveText("2");
  await expect(last.locator("td").nth(4)).toHaveText("12");
  await last.getByRole("button", { name: "Clear level" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Reorder level cleared." })).toBeVisible();
  expect(state.mutations).toEqual(["DELETE /inventory-reorder-levels/42/225"]);
  // The second page is gone, so the list returns to the first one.
  await expect(levels.locator("tbody tr")).toHaveCount(25);
  await expect(levels).not.toContainText("Stocked item 26");

  // Typing asks once, when it pauses.
  const search = page.getByLabel("Search by item or warehouse");
  const asked = state.levelQueries.length;
  await search.pressSequentially("LEVEL", { delay: 20 });
  await expect.poll(() => state.levelQueries.slice(asked)).toEqual(["?page=1&pageSize=25&search=LEVEL"]);
  await expect(search).toHaveAttribute("maxlength", "200");

  // An empty result under a filter does not claim that nothing is configured.
  await search.fill("NOTHING");
  await expect(page.getByText("No levels match the search or warehouse filter.")).toBeVisible();
  await expect(page.getByText("No levels are configured.")).toHaveCount(0);
  state.levels = [];
  await search.fill("");
  await expect(page.getByText("No levels are configured.")).toBeVisible();
});

test("keeps refused items and items chosen while a bin location is being saved", async ({ page }) => {
  const state = await mockApi(page);
  let answer = () => {};
  state.binAnswer = new Promise<void>((resolve) => { answer = resolve; });
  state.binRefused = [items[1]!.id];
  await page.goto("/#inventory");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Bin locations" }).click();
  await pick(page, "Warehouse", warehouse.code);
  await pick(page, "Items (choose one or more)", items[0]!.code);
  await pick(page, "Items (choose one or more)", items[1]!.code);
  await page.getByLabel("Location (optional)").fill("Aisle 3");
  await page.getByRole("button", { name: "Apply to selected items" }).click();
  await expect.poll(() => state.binBodies.length).toBe(1);

  await pick(page, "Items (choose one or more)", items[2]!.code);
  answer();
  await expect(page.getByText("1 succeeded and 1 failed of 2.")).toBeVisible();
  const chosen = page.getByRole("list", { name: "Chosen items" }).getByRole("listitem");
  await expect(chosen).toHaveCount(2);
  await expect(chosen.nth(0)).toContainText(items[1]!.code);
  await expect(chosen.nth(1)).toContainText(items[2]!.code);
});

test("sets bin locations and sees a new count session order its lines by location and shelf", async ({ page }) => {
  const state = await mockApi(page);

  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Bin locations" }).click();
  await expect(page.getByRole("heading", { name: "Default location and shelf per item" })).toBeVisible();
  await expect(page.getByText("No default bin locations are set yet.")).toBeVisible();

  // Assigned out of order on purpose: Beta first, then Alpha, then Gamma.
  // The count lines must still come out Gamma (Aisle 1, S1), Alpha
  // (Aisle 1, S2), Beta (Aisle 2, S1).
  const assignments = [
    { itemId: items[1]!.id, code: items[1]!.code, location: "E2E-IP Aisle 2", shelf: "S1" },
    { itemId: items[0]!.id, code: items[0]!.code, location: "E2E-IP Aisle 1", shelf: "S2" },
    { itemId: items[2]!.id, code: items[2]!.code, location: "E2E-IP Aisle 1", shelf: "S1" },
  ];
  await pick(page, "Warehouse", warehouse.code);
  for (const assignment of assignments) {
    await pick(page, "Items (choose one or more)", assignment.code);
    await page.getByLabel("Location (optional)").fill(assignment.location);
    await page.getByLabel("Shelf (optional)").fill(assignment.shelf);
    await page.getByRole("button", { name: "Apply to selected items" }).click();
    await expect(page.getByRole("status").filter({ hasText: "1 succeeded and 0 failed of 1." })).toBeVisible();
  }
  await expect(page.getByRole("row").filter({ hasText: "E2E-IP Gamma title" })).toContainText("E2E-IP Aisle 1");
  expect(state.binBodies).toEqual(assignments.map((assignment) => ({
    rows: [{ warehouseId: warehouse.id, inventoryItemId: assignment.itemId, location: assignment.location, shelf: assignment.shelf }],
  })));

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Library count" }).click();
  await expect(page.getByText("No session selected")).toBeVisible();
  await page.getByRole("button", { name: "New count session" }).click();
  const createDialog = page.getByRole("dialog");
  await expect(createDialog.getByRole("heading", { name: "New library count session" })).toBeVisible();
  await expect(createDialog.getByLabel("Warehouse")).toHaveValue(warehouse.id);
  await createDialog.getByRole("button", { name: "Create session" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count session created and book balances captured." })).toBeVisible();
  expect(state.bodies.session).toMatchObject({ warehouseId: warehouse.id });

  const rows = page.locator("table.data-table tbody tr");
  await expect(rows).toHaveCount(3);
  const titles = await rows.locator("td:first-child strong").allTextContents();
  expect(titles).toEqual(["E2E-IP Gamma title", "E2E-IP Alpha title", "E2E-IP Beta title"]);
  const places = await rows.evaluateAll((elements) =>
    elements.map((element) => [element.children[1]?.textContent, element.children[2]?.textContent]));
  expect(places).toEqual([
    ["E2E-IP Aisle 1", "S1"],
    ["E2E-IP Aisle 1", "S2"],
    ["E2E-IP Aisle 2", "S1"],
  ]);

  expect(state.mutations).toEqual([
    "POST /inventory-bin-locations",
    "POST /inventory-bin-locations",
    "POST /inventory-bin-locations",
    "POST /inventory-count-sessions",
  ]);
});

test("item and warehouse pickers reach records beyond the first hundred", async ({ page }) => {
  const state = await mockApi(page);
  state.items = Array.from({ length: 300 }, (_, index) =>
    item(String(1001 + index), `BULK-${String(index + 1).padStart(3, "0")}`, `Bulk title ${index + 1}`));
  state.warehouses = Array.from({ length: 120 }, (_, index) =>
    ({ ...warehouse, id: String(501 + index), code: `STORE-${String(index + 1).padStart(3, "0")}`, nameEn: `Store ${index + 1}` }));
  await page.goto("/#inventory");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Reorder levels" }).click();

  // By code, then by name.
  await pick(page, "Warehouse", "STORE-120");
  await pick(page, "Item", "Bulk title 250");
  await page.getByLabel("Minimum", { exact: true }).fill("4");
  await page.getByRole("button", { name: "Set level" }).click();
  await expect.poll(() => state.mutations).toEqual(["PUT /inventory-reorder-levels/620/1250"]);

  // Without a search, the list grows page by page.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("tab", { name: "Bin locations" }).click();
  await pick(page, "Warehouse", "Store 120");
  const itemPicker = page.getByRole("combobox", { name: "Items (choose one or more)" });
  await itemPicker.click();
  const itemOptions = page.getByRole("listbox", { name: "Items (choose one or more)" }).getByRole("option");
  await expect(itemOptions).toHaveCount(20);
  await page.getByRole("button", { name: "Load more results" }).click();
  await expect(itemOptions).toHaveCount(40);
  await itemOptions.filter({ hasText: "BULK-033" }).click();
  await pick(page, "Items (choose one or more)", "BULK-250");
  await pick(page, "Items (choose one or more)", "BULK-299");
  await page.getByRole("button", { name: /^Remove BULK-033/ }).click();
  await page.getByLabel("Location (optional)").fill("Aisle 9");
  await page.getByRole("button", { name: "Apply to selected items" }).click();
  await expect.poll(() => state.binBodies).toEqual([{
    rows: ["1250", "1299"].map((inventoryItemId) => ({ warehouseId: "620", inventoryItemId, location: "Aisle 9", shelf: null })),
  }]);
  await expect(page.getByRole("list", { name: "Chosen items" })).toHaveCount(0);
});
