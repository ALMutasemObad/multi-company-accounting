import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// Task 168 (#398): importing the opening fixed-asset register.
// data-imports.spec.ts covers the generic data-import screen, not this
// modal, its preview summary, row errors, or commit. Covers a preview
// with a skipped row and a translated row error blocking the commit,
// and a clean preview committing the same file once with the preview
// hash and an idempotency key. Shapes follow FixedAssetImportPreview
// and FixedAssetImportCommitResult in packages/contracts/openapi.yaml.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = ["warehouses.view", "branches.view", "fixed_assets.view", "fixed_assets.manage"];
const branch = { id: "7", code: "E2E-IM-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-IM Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const category = {
  id: "51", code: "FAC-E2E-IM-0001", nameAr: "معدات الاستيراد", nameEn: "E2E-IM Equipment",
  assetAccount: { id: "61", code: "E2E-IM-ACC", nameAr: "حساب المعدات", nameEn: "E2E-IM Equipment account" },
  accumulatedDepreciationAccount: null, depreciationExpenseAccount: null,
  usefulLifeMonths: 60, isActive: true, version: 0,
};
const previewHash = "a".repeat(64);
const csv = [
  "source_key,name_ar,category_code,acquisition_date,acquisition_cost",
  "PC-001,حاسوب الاستيراد,FAC-E2E-IM-0001,2024-01-15,3500.00",
  "PC-002,خادم الاستيراد,FAC-E2E-IM-0001,2024-02-01,9000.00",
  "PC-003,طابعة الاستيراد,FAC-E2E-IM-0001,2024-03-01,1200.00",
].join("\r\n");

async function mockImport(page: Page, options: { previewHasError?: boolean } = {}) {
  const previews: Array<{ contentBase64: string; sourceFormat: string }> = [];
  const commits: Array<{ body: unknown; key: string }> = [];
  let assetListReads = 0;
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) =>
      route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/branches") return json({ data: [branch], meta: meta(1) });
    if (path === "/warehouses") return json({ data: [], meta: meta(0) });
    if (path === "/fixed-asset-categories") return json({ data: [category], meta: meta(1) });
    if (path === "/fixed-assets") {
      assetListReads += 1;
      return json({ data: [], meta: meta(0) });
    }
    if (path === "/fixed-assets/opening-import/preview" && method === "POST") {
      previews.push(request.postDataJSON() as { contentBase64: string; sourceFormat: string });
      if (options.previewHasError) {
        return json({
          previewHash, rowCount: 3, createCount: 1, skipCount: 1,
          createCost: "3500.0000", createOpeningDepreciation: "0.0000",
          errors: [{ row: 4, column: "category_code", code: "CATEGORY_NOT_FOUND" }],
          rows: [
            { row: 2, sourceKey: "PC-001", nameAr: "حاسوب الاستيراد", status: "CREATE" },
            { row: 3, sourceKey: "PC-002", nameAr: "خادم الاستيراد", status: "SKIP" },
            { row: 4, sourceKey: "PC-003", nameAr: "طابعة الاستيراد", status: "ERROR" },
          ],
        });
      }
      return json({
        previewHash, rowCount: 3, createCount: 2, skipCount: 1,
        createCost: "12500.0000", createOpeningDepreciation: "1500.0000",
        errors: [],
        rows: [
          { row: 2, sourceKey: "PC-001", nameAr: "حاسوب الاستيراد", status: "CREATE" },
          { row: 3, sourceKey: "PC-002", nameAr: "خادم الاستيراد", status: "CREATE" },
          { row: 4, sourceKey: "PC-003", nameAr: "طابعة الاستيراد", status: "SKIP" },
        ],
      });
    }
    if (path === "/fixed-assets/opening-import/commit" && method === "POST") {
      commits.push({ body: request.postDataJSON(), key: request.headers()["idempotency-key"] ?? "" });
      return json({ created: 2, skipped: 1, createCost: "12500.0000" });
    }
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });
  return { previews, commits, assetListReads: () => assetListReads };
}

async function openImportModal(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();
  await page.getByRole("button", { name: "Import from file", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Import the opening asset register" })).toBeVisible();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "opening-assets.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8"),
  });
  return dialog;
}

test("preview shows new, skipped and error rows, and row errors block the commit (task 168)", async ({ page }) => {
  const mocked = await mockImport(page, { previewHasError: true });
  const dialog = await openImportModal(page);

  await expect(dialog.getByRole("button", { name: "Commit import", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();

  await expect(dialog).toContainText("3 rows: 1 new, 1 imported before, 1 errors.");
  await expect(dialog).toContainText("Total cost of the new assets: 3,500.00");
  await expect(dialog.getByRole("alert")).toContainText("Row 4, column category_code: No category with this code");
  await expect(dialog.getByRole("row").filter({ hasText: "حاسوب الاستيراد" })).toContainText("New");
  await expect(dialog.getByRole("row").filter({ hasText: "خادم الاستيراد" })).toContainText("Imported before");
  await expect(dialog.getByRole("row").filter({ hasText: "طابعة الاستيراد" })).toContainText("Error");
  await expect(dialog.getByRole("button", { name: "Commit import", exact: true })).toBeDisabled();

  expect(mocked.previews).toHaveLength(1);
  expect(mocked.previews[0].sourceFormat).toBe("CSV");
  expect(Buffer.from(mocked.previews[0].contentBase64, "base64").toString("utf8")).toBe(csv);
  expect(mocked.commits).toEqual([]);
});

test("a clean preview commits the same file once with the preview hash (task 168)", async ({ page }) => {
  const mocked = await mockImport(page);
  const dialog = await openImportModal(page);
  const readsBeforeImport = mocked.assetListReads();

  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(dialog).toContainText("3 rows: 2 new, 1 imported before, 0 errors.");
  await expect(dialog).toContainText("Total opening accumulated depreciation: 1,500.00");
  const commit = dialog.getByRole("button", { name: "Commit import", exact: true });
  await expect(commit).toBeEnabled();
  await commit.click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Imported 2 assets and skipped 1 imported before." })).toBeVisible();
  expect(mocked.commits).toHaveLength(1);
  expect(mocked.commits[0].body).toEqual({
    contentBase64: mocked.previews[0].contentBase64,
    sourceFormat: "CSV",
    previewHash,
  });
  expect(mocked.commits[0].key).toBeTruthy();
  // The register reloads after a successful import.
  await expect.poll(() => mocked.assetListReads()).toBeGreaterThan(readsBeforeImport);
});
