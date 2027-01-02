import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-181 through the real UI with a mocked API: a confirmation refused for a
 * shortage offers the override only to a holder of its own right, and the
 * override sends the same version with a reason.
 */
const base = ["sales_invoices.view", "sales_orders.view", "sales_orders.manage", "customers.view", "fiscal_periods.view", "currencies.view"];

async function open(page: Page, permissions: string[], reason = "STOCK_SHORTAGE") {
  const confirms: Array<Record<string, unknown>> = [];
  let confirmed = false;
  const order = () => ({
    id: "71", quotationCode: "QT-000071", orderCode: confirmed ? "SO-000071" : null, status: confirmed ? "CONFIRMED" : "SENT",
    customerId: "9", customerName: "E2E Shortage Customer", warehouse: { id: "42", code: "WH-1", nameAr: "مستودع" }, currency: { id: "1", code: "SAR" },
    quotationDate: "2026-12-01", validUntil: null, total: "1200.0000", notes: null, sentAt: null, confirmedAt: null, closedAt: null, cancelledAt: null, cancelReason: null,
    version: confirmed ? 4 : 3,
    lines: [{ lineNumber: 1, inventoryItemId: "43", description: "E2E Widget", quantity: "12.000000", unitPrice: "100.0000", discountAmount: "0.0000", netAmount: "1200.0000", revenueAccountId: "31", costCenterId: null, taxRateId: null, invoicedQuantity: "0.000000", deliveredQuantity: "0.000000" }],
    invoices: [], deliveries: [],
  });
  await mockWave4Api(page, {
    permissions, modules: ["CORE_ACCOUNTING", "SALES", "INVENTORY"],
    handler: async ({ path, method, body }, respond) => {
      if (path === "/sales-orders" && method === "GET") { await respond.json({ data: [order()], meta: listMeta(1) }); return true; }
      if (path === "/sales-orders/71/confirm" && method === "POST") {
        confirms.push(body);
        if (!body.shortageOverrideReason) { await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason }, 422); return true; }
        confirmed = true;
        await respond.json(order());
        return true;
      }
      if (["/sales-invoices", "/fiscal-periods", "/customers"].includes(path)) { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/currencies") { await respond.json({ data: [] }); return true; }
      return false;
    },
  });
  await page.goto("/#sales");
  await page.getByRole("tab", { name: "Quotations and sales orders", exact: true }).click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("button", { name: "Confirm as order", exact: true }).click();
  return confirms;
}

test("a holder of the override right confirms a short order with a reason", async ({ page }) => {
  const confirms = await open(page, [...base, "sales_orders.override_shortage"]);
  const dialog = page.getByRole("dialog", { name: /despite the shortage/u });
  await expect(dialog).toContainText("The warehouse does not have enough for this order");
  await dialog.getByLabel("Reason").fill("too short");
  await dialog.getByRole("button", { name: "Confirm despite shortage" }).click();
  expect(confirms).toEqual([{ version: 3 }]);
  await dialog.getByLabel("Reason").fill("Supplier delivers tomorrow");
  await dialog.getByRole("button", { name: "Confirm despite shortage" }).click();
  await expect(page.getByRole("heading", { name: /SO-000071/u })).toBeVisible();
  expect(confirms).toEqual([{ version: 3 }, { version: 3, shortageOverrideReason: "Supplier delivers tomorrow" }]);
});

test("anyone else only reads why the order was refused", async ({ page }) => {
  const confirms = await open(page, base);
  await expect(page.getByRole("alert").filter({ hasText: "The warehouse does not have enough for this order" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm despite shortage" })).toHaveCount(0);
  expect(confirms).toEqual([{ version: 3 }]);
});

test("the company settings switch the block on and off", async ({ page }) => {
  let settings = { blockConfirmOnShortage: false, version: 0, updatedAt: null as string | null, updatedBy: null as { id: string; displayName: string } | null };
  const saves: Array<Record<string, unknown>> = [];
  await mockWave4Api(page, {
    permissions: ["companies.view", "currencies.view", "settings.manage", "sales_orders.view"], modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async ({ path, method, body }, respond) => {
      if (path === "/companies/current") { await respond.json({ id: "1", name: "E2E Company", baseCurrencyId: "1", baseCurrency: { code: "SAR", nameAr: "ريال سعودي" }, timezone: "Asia/Riyadh", isActive: true, manualJournalMakerCheckerEnabled: true, updatedAt: "2026-12-01T08:00:00.000Z" }); return true; }
      if (path === "/settings" || path === "/company-currencies") { await respond.json({ data: [] }); return true; }
      if (path === "/exchange-rates") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/bank-reconciliation/settings") { await respond.json({ stage: "OFF", environmentStage: "OFF", effectiveStage: "OFF", version: 0 }); return true; }
      if (path !== "/sales-order-settings") return false;
      if (method === "PUT") {
        saves.push(body);
        settings = { blockConfirmOnShortage: body.blockConfirmOnShortage as boolean, version: settings.version + 1, updatedAt: "2026-12-20T08:00:00.000Z", updatedBy: { id: "7", displayName: "E2E Manager" } };
      }
      await respond.json(settings);
      return true;
    },
  });
  await page.goto("/#settings");
  const panel = page.getByRole("region", { name: "Confirming sales orders short of stock" });
  await expect(panel.getByText("Block is off", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Turn on the block" }).click();
  await expect(panel.getByText("Block is on", { exact: true })).toBeVisible();
  await expect(panel).toContainText("E2E Manager");
  await panel.getByRole("button", { name: "Turn off the block" }).click();
  await expect(panel.getByText("Block is off", { exact: true })).toBeVisible();
  expect(saves).toEqual([{ blockConfirmOnShortage: true, version: 0 }, { blockConfirmOnShortage: false, version: 1 }]);
});
