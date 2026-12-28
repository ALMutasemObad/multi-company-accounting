import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// Task 165 (#395): fixed-asset maintenance. fixed-asset-lifecycle
// .spec.ts already covers sending an asset for maintenance and returning
// it (cost null); this file covers only what it does not: the history
// rows (returned with cost, previously cancelled with its reason),
// cancelling the open record so the card returns to its previous
// status, and the view-only log without manage permission. Shapes
// follow FixedAssetMaintenanceRecord in packages/contracts/openapi.yaml.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const branch = { id: "7", code: "E2E-MT-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-MT Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });
const category = {
  id: "51", code: "FAC-E2E-MT-0001", nameAr: "معدات الصيانة", nameEn: "E2E-MT Equipment",
  assetAccount: { id: "61", code: "E2E-MT-ACC", nameAr: "حساب المعدات", nameEn: "E2E-MT Equipment account" },
  accumulatedDepreciationAccount: null, depreciationExpenseAccount: null,
  usefulLifeMonths: 60, isActive: true, version: 0,
};

async function mockMaintenance(page: Page, permissions: string[]) {
  const card = { status: "UNDER_MAINTENANCE" as "IN_USE" | "UNDER_MAINTENANCE", version: 5 };
  const records: Array<Record<string, unknown>> = [
    {
      id: "93", fixedAssetId: "71", sentDate: "2026-02-11", expectedReturnDate: "2026-02-20",
      returnedDate: null, vendorName: "E2E-MT Repair Shop", description: "E2E-MT screen replacement",
      cost: "450.5000", status: "OPEN", previousStatus: "IN_USE", cancelReason: null,
      openedBy: { id: "1", name: "E2E User" }, closedBy: null, assetVersion: 5, version: 0,
      createdAt: "2026-02-11T09:00:00.000Z",
    },
    {
      id: "92", fixedAssetId: "71", sentDate: "2026-01-05", expectedReturnDate: "2026-01-12",
      returnedDate: "2026-01-10", vendorName: "E2E-MT Battery Co", description: "E2E-MT battery swap",
      cost: "120.0000", status: "RETURNED", previousStatus: "IN_USE", cancelReason: null,
      openedBy: { id: "1", name: "E2E User" }, closedBy: { id: "1", name: "E2E User" },
      assetVersion: 4, version: 1, createdAt: "2026-01-05T09:00:00.000Z",
    },
    {
      id: "91", fixedAssetId: "71", sentDate: "2025-12-01", expectedReturnDate: null,
      returnedDate: null, vendorName: "E2E-MT Wrong Vendor", description: "E2E-MT sent by mistake",
      cost: null, status: "CANCELLED", previousStatus: "IN_STORAGE",
      cancelReason: "E2E-MT booked against the wrong asset",
      openedBy: { id: "1", name: "E2E User" }, closedBy: { id: "1", name: "E2E User" },
      assetVersion: 2, version: 1, createdAt: "2025-12-01T09:00:00.000Z",
    },
  ];
  const mutations: string[] = [];
  const bodies: Record<string, unknown> = {};
  const asset = () => ({
    id: "71", code: "FA-E2E-MT-0001",
    branch: reference(branch),
    category: { id: category.id, code: category.code, nameAr: category.nameAr, nameEn: category.nameEn },
    nameAr: "حاسوب الصيانة", nameEn: "E2E-MT Laptop", description: null, serialNumber: "E2E-MT-SN-1",
    acquisitionDate: "2026-01-15", acquisitionCost: "12000.0000",
    depreciationStartDate: null, usefulLifeMonths: null, residualValue: "0.0000", openingAccumulatedDepreciation: "0.0000",
    location: "E2E-MT Office 1", custodianName: "E2E-MT Custodian",
    status: card.status, voidReason: null, version: card.version,
  });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) =>
      route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/branches") return json({ data: [branch], meta: meta(1) });
    if (path === "/warehouses") return json({ data: [], meta: meta(0) });
    if (path === "/fixed-asset-categories") return json({ data: [category], meta: meta(1) });
    if (path === "/fixed-assets") return json({ data: [asset()], meta: meta(1) });
    if (path === "/fixed-assets/71/maintenance/93/cancel" && method === "POST") {
      const body = request.postDataJSON() as { version: number; reason: string };
      bodies.cancel = body;
      records[0] = {
        ...records[0], status: "CANCELLED", cancelReason: body.reason,
        closedBy: { id: "1", name: "E2E User" }, assetVersion: card.version + 1, version: 1,
      };
      card.status = "IN_USE";
      card.version += 1;
      return json(records[0]);
    }
    if (path === "/fixed-assets/71/maintenance") return json({ data: records, meta: meta(records.length) });
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });
  return { mutations, bodies };
}

async function openMaintenanceLog(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();
  await page.getByRole("button", { name: "Maintenance", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Asset maintenance log: FA-E2E-MT-0001/u })).toBeVisible();
}

test("shows the maintenance history and cancelling the open record restores the previous status (task 165)", async ({ page }) => {
  const mocked = await mockMaintenance(page, ["warehouses.view", "branches.view", "fixed_assets.view", "fixed_assets.manage"]);
  await openMaintenanceLog(page);

  const returnedRow = page.getByRole("row").filter({ hasText: "E2E-MT Battery Co" });
  await expect(returnedRow).toContainText("Returned");
  await expect(returnedRow).toContainText("120.00");
  const cancelledRow = page.getByRole("row").filter({ hasText: "E2E-MT Wrong Vendor" });
  await expect(cancelledRow).toContainText("Cancelled");
  await expect(cancelledRow).toContainText("Cancel reason: E2E-MT booked against the wrong asset");
  const openRow = page.getByRole("row").filter({ hasText: "E2E-MT Repair Shop" });
  await expect(openRow).toContainText("Open — under maintenance");
  await expect(openRow).toContainText("450.50");
  // While a record is open the asset cannot be sent again.
  await expect(page.getByRole("button", { name: "Send for maintenance", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Cancel record", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Cancel maintenance record: FA-E2E-MT-0001" })).toBeVisible();
  await dialog.getByLabel("Reason").fill("E2E-MT vendor cannot take the job");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: "Maintenance record cancelled." })).toBeVisible();
  expect(mocked.bodies.cancel).toEqual({ version: 5, reason: "E2E-MT vendor cannot take the job" });
  const assetRow = page.locator("table.data-table").first().getByRole("row").filter({ hasText: "FA-E2E-MT-0001" });
  await expect(assetRow.locator(".status-chip")).toHaveText("In use");
  await expect(page.getByRole("row").filter({ hasText: "E2E-MT Repair Shop" }))
    .toContainText("Cancel reason: E2E-MT vendor cannot take the job");
  await expect(page.getByRole("button", { name: "Send for maintenance", exact: true })).toBeVisible();
  expect(mocked.mutations).toEqual(["POST /fixed-assets/71/maintenance/93/cancel"]);
});

test("view-only users see the maintenance log without any action buttons (task 165)", async ({ page }) => {
  await mockMaintenance(page, ["warehouses.view", "branches.view", "fixed_assets.view"]);
  await openMaintenanceLog(page);

  await expect(page.getByRole("row").filter({ hasText: "E2E-MT Repair Shop" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send for maintenance", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Return from maintenance", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel record", exact: true })).toHaveCount(0);
});
