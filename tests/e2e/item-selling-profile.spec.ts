import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 158 (#388): the item selling-profile workspace from the inventory
 * items list, through the real UI with a mocked API whose state lives
 * only in this test. Mock bodies carry all required fields of
 * SellingCatalogItemResponse / SellingCatalogItem / ItemSellingProfile /
 * InventoryItem / UnitOfMeasure / EnabledCurrencyOption / Account /
 * TaxRate in packages/contracts/openapi.yaml, with no invented fields.
 * pos-shift.spec.ts only embeds a sellingProfile inside a POS catalog
 * mock; no existing spec opened this workspace (searched tests/e2e).
 */
const permissions = [
  "warehouses.view",
  "inventory_catalog.view",
  "sales_catalog.view",
  "sales_catalog.manage",
  "currencies.view",
  "accounts.view",
  "sales_invoices.view",
];

const unit = { id: "41", code: "PCS", nameAr: "قطعة", nameEn: "Piece", decimalPlaces: 0, isActive: true, version: 0 };
const listItem = {
  id: "31", code: "ITM-31", nameAr: "E2E-SP Item", nameEn: "E2E-SP Item", description: null,
  author: null, publisher: null, publicationYear: null, edition: null,
  publicationIdentifier: null, issueNumber: null,
  primaryBarcode: { value: "E2E-SP-BC-31", symbology: "CODE_128" },
  isActive: true, version: 0, image: null, unitOfMeasure: unit,
};
const referenceMeta = { page: 1, pageSize: 20, total: 1, totalPages: 1 };

type Profile = {
  id: string; unitPrice: string; currencyId: string; currencyCode: string | null;
  revenueAccountId: string; taxRateId: string | null; isActive: boolean; version: number;
};

async function setup(
  page: Page,
  options: { profile?: Profile | null; conflict?: boolean; perms?: readonly string[] } = {},
) {
  const bodies: Record<string, unknown> = {};
  const idempotencyKeys: Record<string, string | undefined> = {};
  let profile: Profile | null = options.profile ?? null;
  const catalogItem = () => ({
    data: {
      inventoryItemId: "31",
      code: "ITM-31",
      nameAr: "E2E-SP Item",
      nameEn: "E2E-SP Item",
      description: null,
      isActive: true,
      image: null,
      unitOfMeasure: { id: unit.id, code: unit.code, nameAr: unit.nameAr, nameEn: unit.nameEn, decimalPlaces: 0, isActive: true },
      sellingProfile: profile,
      isReady: profile !== null && profile.isActive,
      readinessReason: profile === null ? "PROFILE_MISSING" : profile.isActive ? null : "PROFILE_INACTIVE",
    },
  });
  await mockWave4Api(page, {
    permissions: options.perms ?? permissions,
    modules: ["INVENTORY", "SALES", "CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body, headers } = request;
      if (path === "/inventory-items" && method === "GET") {
        await respond.json({ data: [listItem], meta: listMeta(1) });
        return true;
      }
      if (path === "/units-of-measure" && method === "GET") {
        await respond.json({ data: [unit], meta: listMeta(1) });
        return true;
      }
      if (path === "/sales/catalog/items/31" && method === "GET") {
        await respond.json(catalogItem());
        return true;
      }
      if (path === "/currencies/options" && method === "GET") {
        await respond.json({ data: [{ id: "104", code: "SAR", nameAr: "ريال", decimals: 2 }], meta: referenceMeta });
        return true;
      }
      if (path === "/accounts" && method === "GET") {
        await respond.json({
          data: [{
            id: "401", accountTypeId: "4", parentAccountId: null, code: "4110",
            nameAr: "E2E-SP Revenue", nameEn: "E2E-SP Revenue", level: 3,
            allowsPosting: true, isControlAccount: false, isActive: true, version: 0,
            sourceTemplateCode: null, sourceTemplateKey: null,
          }],
          meta: referenceMeta,
        });
        return true;
      }
      if (path === "/tax-rates" && method === "GET") {
        await respond.json({
          data: [{
            id: "71", code: "VAT15", nameAr: "ضريبة القيمة المضافة", rate: "15.0000",
            outputTaxAccountId: "402", isActive: true, isReady: true, readinessReason: null, version: 0,
          }],
          meta: referenceMeta,
        });
        return true;
      }
      if (path === "/sales/catalog/items/31/selling-profile" && (method === "POST" || method === "PATCH")) {
        bodies[method] = body;
        idempotencyKeys[method] = headers["idempotency-key"];
        if (options.conflict) {
          await respond.json({ status: 409, code: "CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        profile = {
          id: profile?.id ?? "301",
          unitPrice: String(body.unitPrice),
          currencyId: String(body.currencyId),
          currencyCode: "SAR",
          revenueAccountId: String(body.revenueAccountId),
          taxRateId: (body.taxRateId as string | null) ?? null,
          isActive: method === "POST" ? true : Boolean(body.isActive),
          version: method === "POST" ? 1 : Number(body.version) + 1,
        };
        await respond.json(catalogItem(), method === "POST" ? 201 : 200);
        return true;
      }
      return false;
    },
  });
  return { bodies, idempotencyKeys };
}

async function openWorkspace(page: Page) {
  await page.goto("/#inventory?section=items");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  const row = page.locator("tbody tr").filter({ hasText: "E2E-SP Item" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Selling setup", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Item selling setup" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Unit price", { exact: true })).toBeVisible();
  return dialog;
}

test("creates a selling profile with price, currency, revenue account and tax (task 158)", async ({ page }) => {
  const { bodies, idempotencyKeys } = await setup(page);
  const dialog = await openWorkspace(page);

  const save = dialog.getByRole("button", { name: "Save selling setup", exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Unit price", { exact: true }).fill("75.5");
  await dialog.getByLabel(/^Price currency/).selectOption("104");
  await dialog.getByLabel(/^Revenue account/).selectOption("401");
  await dialog.getByLabel(/^Sales tax/).selectOption("71");
  await expect(save).toBeEnabled();
  await save.click();

  await expect(dialog.getByText("Selling setup saved.")).toBeVisible();
  expect(bodies.POST).toEqual({
    unitPrice: "75.5000", currencyId: "104", revenueAccountId: "401", taxRateId: "71",
  });
  expect(idempotencyKeys.POST).toBeTruthy();
});

test("updates an existing profile and deactivates it with the optimistic version (task 158)", async ({ page }) => {
  const { bodies, idempotencyKeys } = await setup(page, {
    profile: {
      id: "301", unitPrice: "50.0000", currencyId: "104", currencyCode: "SAR",
      revenueAccountId: "401", taxRateId: "71", isActive: true, version: 2,
    },
  });
  const dialog = await openWorkspace(page);

  await expect(dialog.getByLabel("Unit price", { exact: true })).toHaveValue("50.0000");
  await expect(dialog.getByLabel(/^Price currency/)).toHaveValue("104");
  await dialog.getByLabel("Unit price", { exact: true }).fill("55");
  await dialog.getByLabel(/Selling profile active/).uncheck();
  await dialog.getByRole("button", { name: "Save selling setup", exact: true }).click();

  await expect(dialog.getByText("Selling setup saved.")).toBeVisible();
  expect(bodies.PATCH).toEqual({
    unitPrice: "55.0000", currencyId: "104", revenueAccountId: "401",
    taxRateId: "71", version: 2, isActive: false,
  });
  expect(idempotencyKeys.PATCH).toBeTruthy();
});

test("a version conflict is reported with a reload path and nothing is saved (task 158)", async ({ page }) => {
  const { bodies } = await setup(page, {
    conflict: true,
    profile: {
      id: "301", unitPrice: "50.0000", currencyId: "104", currencyCode: "SAR",
      revenueAccountId: "401", taxRateId: null, isActive: true, version: 2,
    },
  });
  const dialog = await openWorkspace(page);

  await dialog.getByLabel("Unit price", { exact: true }).fill("60");
  await dialog.getByRole("button", { name: "Save selling setup", exact: true }).click();

  await expect(dialog.getByText("The profile changed after you opened it. Reload and review your changes.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Reload to verify", exact: true })).toBeVisible();
  await expect(dialog.getByText("Selling setup saved.")).toHaveCount(0);
  expect(bodies.PATCH).toMatchObject({ version: 2, unitPrice: "60.0000" });
});

test("without sales_catalog.manage the workspace is read-only (task 158)", async ({ page }) => {
  await setup(page, {
    perms: permissions.filter((permission) => permission !== "sales_catalog.manage"),
    profile: {
      id: "301", unitPrice: "50.0000", currencyId: "104", currencyCode: "SAR",
      revenueAccountId: "401", taxRateId: "71", isActive: true, version: 2,
    },
  });
  const dialog = await openWorkspace(page);

  await expect(dialog.getByText("Read only; managing the selling catalog requires permission.")).toBeVisible();
  await expect(dialog.getByLabel("Unit price", { exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Save selling setup", exact: true })).toBeDisabled();
  await expect(dialog.getByText("Reference options", { exact: true })).toHaveCount(0);
});
