import { expect, test } from "@playwright/test";
import { mockWave4Api } from "./wave4-api-mock.js";

test("company details and the journal control are saved together in one request", async ({ page }) => {
  const company = {
    id: "1", name: "E2E Company", baseCurrencyId: "1", baseCurrency: { code: "SAR", nameAr: "الريال السعودي" },
    timezone: "Asia/Riyadh", isActive: true, manualJournalMakerCheckerEnabled: true, updatedAt: "2026-12-01T08:00:00.000Z",
  };
  const writes: Array<{ request: string; body: unknown }> = [];
  await mockWave4Api(page, {
    modules: ["CORE_ACCOUNTING"],
    permissions: ["companies.view", "companies.update", "settings.manage", "currencies.view"],
    handler: async ({ path, method, body }, { json }) => {
      if (method !== "GET" && !path.startsWith("/auth/")) {
        writes.push({ request: `${method} ${path}`, body });
        if (writes.length === 1) { await json({ status: 500, code: "INTERNAL_ERROR" }, 500); return true; }
        await json({ ...company, ...body });
        return true;
      }
      if (path === "/companies/current") { await json(company); return true; }
      if (path === "/settings") {
        await json({ data: [{ key: "accounting.manual_journal_maker_checker_enabled", value: true, updatedAt: company.updatedAt }] });
        return true;
      }
      // The neighbouring panels have their own data and specs; here they only report that they could not load.
      if (path.startsWith("/e-invoicing/") || path.startsWith("/bank-reconciliation/")) {
        await json({ status: 403, code: "FORBIDDEN" }, 403);
        return true;
      }
      return false;
    },
  });
  await page.goto("/#settings");
  const card = page.locator(".company-basics-card");
  const name = card.locator("input").first();
  const control = card.getByRole("checkbox");
  const unsaved = card.getByText("Unsaved", { exact: true });
  const save = card.getByRole("button", { name: "Save company details and controls" });
  await expect(name).toHaveValue("E2E Company");
  await name.fill("Renamed Company");
  await control.uncheck();

  // A failure keeps what was typed and still marks it as unsaved.
  await save.click();
  await expect.poll(() => writes.length).toBe(1);
  await expect(save).toBeEnabled();
  await expect(name).toHaveValue("Renamed Company");
  await expect(control).not.toBeChecked();
  await expect(unsaved).toBeVisible();

  await save.click();
  await expect(page.getByText("Company settings were saved.")).toBeVisible();
  await expect(unsaved).toHaveCount(0);
  const expected = {
    request: "PATCH /companies/current",
    body: { name: "Renamed Company", timezone: "Asia/Riyadh", manualJournalMakerCheckerEnabled: false },
  };
  expect(writes).toEqual([expected, expected]);
});
