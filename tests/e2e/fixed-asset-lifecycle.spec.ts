import { expect, test } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// ADR-064/ADR-065: an asset is moved to another location and custodian and
// the movement shows in its history; then it is sent for maintenance, the
// card's status changes to Under maintenance, and returning it restores the
// status it had before (In storage here, so the restore is visible). The
// API is mocked with the real OpenAPI shapes and keeps the card, movement
// and maintenance state the UI writes; the UI is the real one.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = [
  "warehouses.view",
  "branches.view",
  "fixed_assets.view",
  "fixed_assets.manage",
];

const branch = { id: "7", code: "E2E-LC-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-LC Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });
const category = {
  id: "51", code: "FAC-E2E-LC-0001", nameAr: "معدات دورة الحياة", nameEn: "E2E-LC Equipment",
  assetAccount: { id: "61", code: "E2E-LC-ACC", nameAr: "حساب المعدات", nameEn: "E2E-LC Equipment account" },
  accumulatedDepreciationAccount: null, depreciationExpenseAccount: null,
  usefulLifeMonths: 60, isActive: true, version: 0,
};

test("moves an asset to another location and custodian, sees the movement in its history, sends it for maintenance and returns it to its previous status", async ({ page }) => {
  const card = {
    location: "E2E-LC Office 1",
    custodianName: "E2E-LC Custodian A",
    status: "IN_STORAGE" as "IN_STORAGE" | "UNDER_MAINTENANCE",
    version: 0,
  };
  const movements: Array<Record<string, unknown>> = [];
  let record: Record<string, unknown> | null = null;
  const mutations: string[] = [];
  const bodies: Record<string, unknown> = {};

  const asset = () => ({
    id: "71", code: "FA-E2E-LC-0001",
    branch: reference(branch),
    category: { id: category.id, code: category.code, nameAr: category.nameAr, nameEn: category.nameEn },
    nameAr: "حاسوب دورة الحياة", nameEn: "E2E-LC Laptop", description: null, serialNumber: "E2E-LC-SN-1",
    acquisitionDate: "2026-01-15", acquisitionCost: "12000.0000",
    depreciationStartDate: null, usefulLifeMonths: null, residualValue: "0.0000", openingAccumulatedDepreciation: "0.0000",
    location: card.location, custodianName: card.custodianName,
    status: card.status, voidReason: null, version: card.version,
  });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) => route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/branches") return json({ data: [branch], meta: meta(1) });
    if (path === "/warehouses") return json({ data: [], meta: meta(0) });
    if (path === "/fixed-asset-categories") return json({ data: [category], meta: meta(1) });
    if (path === "/fixed-assets") return json({ data: [asset()], meta: meta(1) });

    if (path === "/fixed-assets/71/movements" && method === "POST") {
      const body = request.postDataJSON() as {
        version: number; effectiveDate: string;
        toLocation?: string | null; toCustodianName?: string | null; reason: string;
      };
      bodies.move = body;
      const movement = {
        id: "81",
        fixedAssetId: "71",
        effectiveDate: body.effectiveDate,
        fromBranch: reference(branch),
        toBranch: reference(branch),
        fromLocation: card.location,
        toLocation: body.toLocation ?? card.location,
        fromCustodianName: card.custodianName,
        toCustodianName: body.toCustodianName ?? card.custodianName,
        reason: body.reason,
        actor: { id: "1", name: "E2E User" },
        assetVersion: card.version + 1,
        createdAt: "2026-02-10T09:00:00.000Z",
      };
      card.location = movement.toLocation;
      card.custodianName = movement.toCustodianName;
      card.version += 1;
      movements.unshift(movement);
      return json(movement, 201);
    }
    if (path === "/fixed-assets/71/movements") {
      return json({ data: movements, meta: meta(movements.length) });
    }

    if (path === "/fixed-assets/71/maintenance" && method === "POST") {
      const body = request.postDataJSON() as {
        version: number; sentDate: string; expectedReturnDate: string | null;
        vendorName: string; description: string; cost: string | null;
      };
      bodies.maintenanceOpen = body;
      record = {
        id: "91",
        fixedAssetId: "71",
        sentDate: body.sentDate,
        expectedReturnDate: body.expectedReturnDate,
        returnedDate: null,
        vendorName: body.vendorName,
        description: body.description,
        cost: body.cost,
        status: "OPEN",
        previousStatus: card.status,
        cancelReason: null,
        openedBy: { id: "1", name: "E2E User" },
        closedBy: null,
        assetVersion: card.version + 1,
        version: 0,
        createdAt: "2026-02-10T09:00:00.000Z",
      };
      card.status = "UNDER_MAINTENANCE";
      card.version += 1;
      return json(record, 201);
    }
    if (path === "/fixed-assets/71/maintenance/91/return" && method === "POST") {
      const body = request.postDataJSON() as { version: number; returnedDate: string; cost: string | null };
      bodies.maintenanceReturn = body;
      record = {
        ...record,
        status: "RETURNED",
        returnedDate: body.returnedDate,
        cost: body.cost,
        closedBy: { id: "1", name: "E2E User" },
        assetVersion: card.version + 1,
        version: 1,
      };
      card.status = record.previousStatus as typeof card.status;
      card.version += 1;
      return json(record);
    }
    if (path === "/fixed-assets/71/maintenance") {
      const rows = record ? [record] : [];
      return json({ data: rows, meta: meta(rows.length) });
    }

    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });

  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();

  const assetRow = () => page.locator("table.data-table").first()
    .getByRole("row").filter({ hasText: "FA-E2E-LC-0001" });
  await expect(assetRow()).toContainText("E2E-LC Office 1");
  await expect(assetRow()).toContainText("E2E-LC Custodian A");
  await expect(assetRow().locator(".status-chip")).toHaveText("In storage");

  // Move to another location and custodian; the history opens on the move.
  await page.getByRole("button", { name: "Move", exact: true }).click();
  const moveDialog = page.getByRole("dialog");
  await expect(moveDialog.getByRole("heading", { name: "Move asset: FA-E2E-LC-0001" })).toBeVisible();
  await moveDialog.getByLabel("Effective date").fill("2026-02-10");
  await moveDialog.getByLabel("Location").fill("E2E-LC Office 2");
  await moveDialog.getByLabel("Custodian").fill("E2E-LC Custodian B");
  await moveDialog.getByLabel("Reason").fill("E2E-LC team moved to the second office");
  await moveDialog.getByRole("button", { name: "Record move" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Asset moved and the movement recorded." })).toBeVisible();
  expect(bodies.move).toEqual({
    version: 0,
    effectiveDate: "2026-02-10",
    toLocation: "E2E-LC Office 2",
    toCustodianName: "E2E-LC Custodian B",
    reason: "E2E-LC team moved to the second office",
  });

  await expect(page.getByRole("heading", { name: /Asset movements: FA-E2E-LC-0001/u })).toBeVisible();
  const movementRow = page.getByRole("row").filter({ hasText: "E2E-LC team moved to the second office" });
  await expect(movementRow).toBeVisible();
  await expect(movementRow.locator("td").nth(0)).toHaveText("2026-02-10");
  await expect(movementRow.locator("td").nth(1)).toContainText("E2E-LC Office 1");
  await expect(movementRow.locator("td").nth(1)).toContainText("E2E-LC Custodian A");
  await expect(movementRow.locator("td").nth(2)).toContainText("E2E-LC Office 2");
  await expect(movementRow.locator("td").nth(2)).toContainText("E2E-LC Custodian B");
  await expect(assetRow()).toContainText("E2E-LC Office 2");
  await expect(assetRow()).toContainText("E2E-LC Custodian B");

  // Send for maintenance: the card's status changes, keeping In storage as
  // the status to come back to.
  await page.getByRole("button", { name: "Maintenance", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Asset maintenance log: FA-E2E-LC-0001/u })).toBeVisible();
  await expect(page.getByText("No maintenance records for this asset yet.")).toBeVisible();
  await page.getByRole("button", { name: "Send for maintenance" }).click();
  const sendDialog = page.getByRole("dialog");
  await expect(sendDialog.getByRole("heading", { name: "Send asset for maintenance: FA-E2E-LC-0001" })).toBeVisible();
  await sendDialog.getByLabel("Sent date").fill("2026-02-11");
  await sendDialog.getByLabel("Expected return").fill("2026-02-20");
  await sendDialog.getByLabel("Vendor").fill("E2E-LC Repair Shop");
  await sendDialog.getByLabel("Description").fill("E2E-LC screen replacement");
  await sendDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Asset sent for maintenance." })).toBeVisible();
  expect(bodies.maintenanceOpen).toEqual({
    version: 1,
    sentDate: "2026-02-11",
    expectedReturnDate: "2026-02-20",
    vendorName: "E2E-LC Repair Shop",
    description: "E2E-LC screen replacement",
    cost: null,
  });
  await expect(assetRow().locator(".status-chip")).toHaveText("Under maintenance");
  const openRow = page.getByRole("row").filter({ hasText: "E2E-LC Repair Shop" }).first();
  await expect(openRow).toContainText("Open — under maintenance");
  await expect(openRow).toContainText("Status before maintenance: In storage");

  // Known defect, documented in the PR and out of this task's new-files-only
  // scope: saving the send form leaves its dialog open (stuck on "Saving",
  // and neither Escape nor its Close button dismisses it) and duplicates
  // the maintenance section, because the section is keyed by the register's
  // reload counter. Reloading the page remounts a single section, as a user
  // would have to do today.
  await page.reload();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(assetRow().locator(".status-chip")).toHaveText("Under maintenance");
  await page.getByRole("button", { name: "Maintenance", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Asset maintenance log: FA-E2E-LC-0001/u })).toHaveCount(1);

  // Return it: the previous status comes back on the card.
  await page.getByRole("button", { name: "Return from maintenance" }).click();
  const returnDialog = page.getByRole("dialog");
  await expect(returnDialog.getByRole("heading", { name: "Return asset from maintenance: FA-E2E-LC-0001" })).toBeVisible();
  await returnDialog.getByLabel("Returned date").fill("2026-02-15");
  await returnDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Asset returned from maintenance." })).toBeVisible();
  expect(bodies.maintenanceReturn).toEqual({ version: 2, returnedDate: "2026-02-15", cost: null });
  await expect(assetRow().locator(".status-chip")).toHaveText("In storage");
  await expect(page.getByRole("row").filter({ hasText: "E2E-LC Repair Shop" })).toContainText("Returned");
  await expect(page.getByRole("button", { name: "Return from maintenance" })).toHaveCount(0);

  expect(mutations).toEqual([
    "POST /fixed-assets/71/movements",
    "POST /fixed-assets/71/maintenance",
    "POST /fixed-assets/71/maintenance/91/return",
  ]);
});
