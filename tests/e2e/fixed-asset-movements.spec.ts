import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// Task 166 (#396): fixed-asset movements. fixed-asset-lifecycle.spec.ts
// already covers moving to another location and custodian in the same
// branch; this file covers only what it does not: a branch transfer that
// also clears location and custodian, the empty history, and the
// translated refusal of a no-change move. Shapes follow
// FixedAssetMovement in packages/contracts/openapi.yaml.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = ["warehouses.view", "branches.view", "fixed_assets.view", "fixed_assets.manage"];
const headOffice = { id: "7", code: "E2E-MV-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-MV Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const secondBranch = { id: "8", code: "E2E-MV-BR2", nameAr: "الفرع الثاني", nameEn: "E2E-MV Second branch", address: null, isHeadOffice: false, isActive: true, version: 0 };
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });
const category = {
  id: "51", code: "FAC-E2E-MV-0001", nameAr: "معدات الحركات", nameEn: "E2E-MV Equipment",
  assetAccount: { id: "61", code: "E2E-MV-ACC", nameAr: "حساب المعدات", nameEn: "E2E-MV Equipment account" },
  accumulatedDepreciationAccount: null, depreciationExpenseAccount: null,
  usefulLifeMonths: 60, isActive: true, version: 0,
};

async function mockMovements(page: Page) {
  const card = {
    branch: headOffice,
    location: "E2E-MV Office 1" as string | null,
    custodianName: "E2E-MV Custodian A" as string | null,
    version: 2,
  };
  const movements: Array<Record<string, unknown>> = [];
  const mutations: string[] = [];
  const bodies: Record<string, unknown> = {};
  const asset = () => ({
    id: "71", code: "FA-E2E-MV-0001",
    branch: reference(card.branch),
    category: { id: category.id, code: category.code, nameAr: category.nameAr, nameEn: category.nameEn },
    nameAr: "حاسوب الحركات", nameEn: "E2E-MV Laptop", description: null, serialNumber: "E2E-MV-SN-1",
    acquisitionDate: "2026-01-15", acquisitionCost: "12000.0000",
    depreciationStartDate: null, usefulLifeMonths: null, residualValue: "0.0000", openingAccumulatedDepreciation: "0.0000",
    location: card.location, custodianName: card.custodianName,
    status: "IN_USE", voidReason: null, version: card.version,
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
    if (path === "/branches") return json({ data: [headOffice, secondBranch], meta: meta(2) });
    if (path === "/warehouses") return json({ data: [], meta: meta(0) });
    if (path === "/fixed-asset-categories") return json({ data: [category], meta: meta(1) });
    if (path === "/fixed-assets") return json({ data: [asset()], meta: meta(1) });
    if (path === "/fixed-assets/71/movements" && method === "POST") {
      const body = request.postDataJSON() as {
        version: number; effectiveDate: string; toBranchId?: string;
        toLocation?: string | null; toCustodianName?: string | null; reason: string;
      };
      bodies.move = body;
      if (!body.toBranchId && body.toLocation === undefined && body.toCustodianName === undefined) {
        return json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "INVALID_MOVEMENT" }, 422);
      }
      const toBranch = body.toBranchId === secondBranch.id ? secondBranch : card.branch;
      const movement = {
        id: "81", fixedAssetId: "71", effectiveDate: body.effectiveDate,
        fromBranch: reference(card.branch), toBranch: reference(toBranch),
        fromLocation: card.location,
        toLocation: body.toLocation === undefined ? card.location : body.toLocation,
        fromCustodianName: card.custodianName,
        toCustodianName: body.toCustodianName === undefined ? card.custodianName : body.toCustodianName,
        reason: body.reason, actor: { id: "1", name: "E2E User" },
        assetVersion: card.version + 1, createdAt: "2026-02-10T09:00:00.000Z",
      };
      card.branch = toBranch;
      card.location = movement.toLocation;
      card.custodianName = movement.toCustodianName;
      card.version += 1;
      movements.unshift(movement);
      return json(movement, 201);
    }
    if (path === "/fixed-assets/71/movements") return json({ data: movements, meta: meta(movements.length) });
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });
  return { mutations, bodies };
}

async function openRegister(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();
}

test("transfers an asset to another branch while clearing its location and custodian (task 166)", async ({ page }) => {
  const mocked = await mockMovements(page);
  await openRegister(page);

  await page.getByRole("button", { name: "Move", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Move asset: FA-E2E-MV-0001" })).toBeVisible();
  await dialog.getByLabel("Effective date").fill("2026-02-10");
  await dialog.getByRole("combobox", { name: "Branch", exact: true }).selectOption(secondBranch.id);
  await dialog.getByLabel("Location").fill("");
  await dialog.getByLabel("Custodian").fill("");
  await dialog.getByLabel("Reason").fill("E2E-MV transferred to the second branch store");
  await dialog.getByRole("button", { name: "Record move", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: "Asset moved and the movement recorded." })).toBeVisible();
  expect(mocked.bodies.move).toEqual({
    version: 2,
    effectiveDate: "2026-02-10",
    toBranchId: "8",
    toLocation: null,
    toCustodianName: null,
    reason: "E2E-MV transferred to the second branch store",
  });

  await expect(page.getByRole("heading", { name: /Asset movements: FA-E2E-MV-0001/u })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "E2E-MV transferred to the second branch store" });
  await expect(row.locator("td").nth(1)).toContainText("E2E-MV Head office");
  await expect(row.locator("td").nth(1)).toContainText("E2E-MV Office 1");
  await expect(row.locator("td").nth(1)).toContainText("E2E-MV Custodian A");
  await expect(row.locator("td").nth(2)).toHaveText("E2E-MV Second branch");
  const assetRow = page.locator("table.data-table").first().getByRole("row").filter({ hasText: "FA-E2E-MV-0001" });
  await expect(assetRow).toContainText("E2E-MV Second branch");
  await expect(assetRow).not.toContainText("E2E-MV Office 1");
  await expect(assetRow).not.toContainText("E2E-MV Custodian A");
  expect(mocked.mutations).toEqual(["POST /fixed-assets/71/movements"]);
});

test("shows the empty movement history and the translated refusal of a no-change move (task 166)", async ({ page }) => {
  const mocked = await mockMovements(page);
  await openRegister(page);

  await page.getByRole("button", { name: "Movements", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Asset movements: FA-E2E-MV-0001/u })).toBeVisible();
  await expect(page.getByText("No movements recorded for this asset yet.")).toBeVisible();

  await page.getByRole("button", { name: "Move", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Reason").fill("E2E-MV nothing actually changes");
  await dialog.getByRole("button", { name: "Record move", exact: true }).click();

  await expect(dialog.getByRole("alert"))
    .toContainText("This move changes nothing; change the branch, location or custodian first.");
  await expect(dialog).toBeVisible();
  expect(mocked.bodies.move).toEqual({
    version: 2,
    effectiveDate: expect.any(String),
    reason: "E2E-MV nothing actually changes",
  });
});
