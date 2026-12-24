import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-076 recurring journals and ADR-079 recurring sales invoices, through
 * the real UI with a mocked API whose state lives only in each test. The
 * mock templates carry every field of their contracts. A template writes
 * nothing to the books; generating drafts one document per due date, and
 * the draft is then posted as usual from its own list.
 */
const rent = { id: "41", code: "E2E-RD-RENT", nameAr: "إيجار الاختبار", nameEn: "E2E-RD Rent", allowsPosting: true, isActive: true };
const cash = { id: "42", code: "E2E-RD-CASH", nameAr: "نقد الاختبار", nameEn: "E2E-RD Cash", allowsPosting: true, isActive: true };
const revenue = { id: "31", code: "E2E-RD-REV", nameAr: "إيراد الاختبار", nameEn: "E2E-RD Revenue", allowsPosting: true, isActive: true };
const customer = { id: "9", code: "E2E-RD-CUS", nameAr: "عميل الاختبار", nameEn: "E2E-RD Customer", isActive: true };
const currency = { id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true };
const period = { id: "45", fiscalYearId: "1", periodNumber: 1, name: "E2E-RD Period", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 };

async function pickReference(page: Page, label: string, optionName: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}

test("drafts a due recurring journal idempotently, pauses, resumes, and ends the template (ADR-076)", async ({ page }) => {
  let created = false;
  let status: "ACTIVE" | "PAUSED" | "ENDED" = "ACTIVE";
  let version = 1;
  let nextRunDate: string | null = "2026-01-31";
  const runs: Array<{ runDate: string; manualJournalId: string; documentNumber: string; status: string }> = [];
  const commands: Array<{ action: string; body: Record<string, unknown> }> = [];
  const generateKeys: Array<string | undefined> = [];
  let createBody: Record<string, unknown> | null = null;

  const template = () => ({
    id: "81",
    name: "E2E-RD Monthly rent",
    description: "E2E-RD rent journal",
    frequency: "MONTHLY",
    startDate: "2026-01-31",
    endDate: null,
    nextRunDate,
    due: status === "ACTIVE" && nextRunDate !== null,
    runCount: runs.length,
    status,
    version,
    total: "1000.0000",
    lines: [
      { lineNumber: 1, accountId: rent.id, costCenterId: null, description: "E2E-RD rent", debitAmount: "1000.0000", creditAmount: "0.0000" },
      { lineNumber: 2, accountId: cash.id, costCenterId: null, description: null, debitAmount: "0.0000", creditAmount: "1000.0000" },
    ],
    runs,
  });

  await mockWave4Api(page, {
    permissions: [
      "manual_journals.view",
      "manual_journals.create",
      "recurring_journals.view",
      "recurring_journals.manage",
      "accounts.view",
      "fiscal_periods.view",
      "currencies.view",
      "customers.view",
      "suppliers.view",
    ],
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body, headers } = request;
      if (path === "/manual-journals" && method === "GET") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/accounts") { await respond.json({ data: [rent, cash], meta: listMeta(2) }); return true; }
      if (path === "/fiscal-periods") { await respond.json({ data: [period], meta: listMeta(1) }); return true; }
      if (path === "/currencies") { await respond.json({ data: [currency] }); return true; }
      if (path === "/cost-centers") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/customers") { await respond.json({ data: [customer], meta: listMeta(1) }); return true; }
      if (path === "/suppliers") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/recurring-journals" && method === "GET") {
        await respond.json({ data: created ? [template()] : [], meta: listMeta(created ? 1 : 0) });
        return true;
      }
      if (path === "/recurring-journals" && method === "POST") {
        createBody = body;
        created = true;
        await respond.json(template(), 201);
        return true;
      }
      if (path === "/recurring-journals/81/generate" && method === "POST") {
        generateKeys.push(headers["idempotency-key"]);
        const run = {
          runDate: nextRunDate!,
          manualJournalId: String(91 + runs.length),
          documentNumber: `MJ-2026-${String(runs.length + 1).padStart(4, "0")}`,
          status: "DRAFT",
        };
        runs.push(run);
        // The next monthly date is also already due, so generation stays
        // available until the template is paused or ended.
        nextRunDate = "2026-02-28";
        version += 1;
        await respond.json({ manualJournalId: run.manualJournalId, documentNumber: run.documentNumber, template: template() }, 201);
        return true;
      }
      const commandMatch = /^\/recurring-journals\/81\/(pause|resume|end)$/u.exec(path);
      if (commandMatch && method === "POST") {
        commands.push({ action: commandMatch[1]!, body });
        status = commandMatch[1] === "pause" ? "PAUSED" : commandMatch[1] === "resume" ? "ACTIVE" : "ENDED";
        if (status === "ENDED") nextRunDate = null;
        version += 1;
        await respond.json(template());
        return true;
      }
      return false;
    },
  });

  await page.goto("/#journals");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByText("Recurring journals", { exact: true }).click();
  await expect(page.getByText("No templates yet.")).toBeVisible();
  await page.getByRole("button", { name: "New template", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Template name").fill("E2E-RD Monthly rent");
  await dialog.getByLabel("Journal description").fill("E2E-RD rent journal");
  await dialog.getByLabel("Start date").fill("2026-01-31");
  await expect(dialog.getByRole("combobox", { name: "Account", exact: true }).nth(0).locator("option")).toHaveCount(3);
  await dialog.getByRole("combobox", { name: "Account", exact: true }).nth(0).selectOption(rent.id);
  await dialog.getByLabel("Line description").nth(0).fill("E2E-RD rent");
  await dialog.getByLabel("Debit", { exact: true }).nth(0).fill("1000");
  await dialog.getByRole("combobox", { name: "Account", exact: true }).nth(1).selectOption(cash.id);
  await dialog.getByLabel("Credit", { exact: true }).nth(1).fill("1000");
  await dialog.getByRole("button", { name: "Save template" }).click();

  await expect(dialog.getByRole("heading", { name: "E2E-RD Monthly rent" })).toBeVisible();
  expect(createBody).toEqual({
    name: "E2E-RD Monthly rent",
    description: "E2E-RD rent journal",
    frequency: "MONTHLY",
    startDate: "2026-01-31",
    endDate: null,
    lines: [
      { accountId: rent.id, description: "E2E-RD rent", debitAmount: "1000.0000", creditAmount: "0.0000" },
      { accountId: cash.id, description: null, debitAmount: "0.0000", creditAmount: "1000.0000" },
    ],
  });
  await expect(dialog.getByText("The next draft is dated 2026-01-31.")).toBeVisible();

  // Generating the due date sends an Idempotency-Key, drafts the journal,
  // and the following date becomes the next one.
  const draftButton = dialog.getByRole("button", { name: "Draft the due journal", exact: true });
  await draftButton.click();
  await expect(dialog.getByText(/2026-01-31 · MJ-2026-0001 · Draft/u)).toBeVisible();
  await expect(dialog.getByText("The next draft is dated 2026-02-28.")).toBeVisible();
  expect(generateKeys).toHaveLength(1);
  expect(generateKeys[0]).toBeTruthy();

  // Pausing hides generation, resuming brings it back, and ending is final:
  // no generation, pause, resume, or end action remains.
  await dialog.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(dialog.getByText(/Monthly · Paused ·/u)).toBeVisible();
  await expect(draftButton).toHaveCount(0);
  await dialog.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(dialog.getByText(/Monthly · Active ·/u)).toBeVisible();
  await expect(draftButton).toBeVisible();
  await dialog.getByRole("button", { name: "End template", exact: true }).click();
  // Ending is final, so the app asks first in its own dialog (ADR-131).
  const endQuestion = page.getByRole("dialog", { name: "End recurring template" });
  await expect(endQuestion.getByText("Ending the template is final and it cannot be resumed. Continue?")).toBeVisible();
  await endQuestion.getByRole("button", { name: "End template", exact: true }).click();
  await expect(endQuestion).toHaveCount(0);
  await expect(dialog.getByText(/Monthly · Ended ·/u)).toBeVisible();
  await expect(dialog.getByText("This template has no more dates.")).toBeVisible();
  await expect(draftButton).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "End template", exact: true })).toHaveCount(0);
  expect(commands).toEqual([
    { action: "pause", body: { version: 2 } },
    { action: "resume", body: { version: 3 } },
    { action: "end", body: { version: 4 } },
  ]);
});

test("drafts a recurring sales invoice for a customer and surfaces the translated invoice-check refusal (ADR-079)", async ({ page }) => {
  let created = false;
  let version = 1;
  let nextRunDate = "2026-01-15";
  const runs: Array<{ runDate: string; salesInvoiceId: string; documentNumber: string; status: string; total: string }> = [];
  const generateKeys: Array<string | undefined> = [];
  let createBody: Record<string, unknown> | null = null;
  let refuseNextGenerate = true;

  const template = () => ({
    id: "82",
    name: "E2E-RD Maintenance contract",
    customer: { id: customer.id, code: customer.code, nameAr: customer.nameAr },
    description: "E2E-RD monthly maintenance",
    notes: null,
    dueDays: 30,
    frequency: "MONTHLY",
    startDate: "2026-01-15",
    endDate: null,
    nextRunDate,
    due: true,
    runCount: runs.length,
    status: "ACTIVE",
    version,
    subtotal: "500.0000",
    lines: [
      { lineNumber: 1, description: "E2E-RD Maintenance", quantity: "1.0000", unitPrice: "500.0000", discountAmount: "0.0000", revenueAccountId: revenue.id, costCenterId: null, taxRateId: null },
    ],
    runs,
  });

  await mockWave4Api(page, {
    permissions: [
      "sales_invoices.view",
      "sales_invoices.create",
      "recurring_sales_invoices.view",
      "recurring_sales_invoices.manage",
      "customers.view",
      "accounts.view",
      "fiscal_periods.view",
      "currencies.view",
    ],
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body, headers } = request;
      if (path === "/sales-invoices" && method === "GET") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/fiscal-periods") { await respond.json({ data: [period], meta: listMeta(1) }); return true; }
      if (path === "/currencies") { await respond.json({ data: [currency] }); return true; }
      if (path === "/customers") { await respond.json({ data: [customer], meta: listMeta(1) }); return true; }
      if (path === "/accounts") { await respond.json({ data: [revenue], meta: listMeta(1) }); return true; }
      if (path === "/tax-rates") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/recurring-sales-invoices" && method === "GET") {
        await respond.json({ data: created ? [template()] : [], meta: listMeta(created ? 1 : 0) });
        return true;
      }
      if (path === "/recurring-sales-invoices" && method === "POST") {
        createBody = body;
        created = true;
        await respond.json(template(), 201);
        return true;
      }
      if (path === "/recurring-sales-invoices/82/generate" && method === "POST") {
        generateKeys.push(headers["idempotency-key"]);
        // The drafted invoice goes through the ordinary invoice check; a
        // closed period refuses it with the API's real rejection shape.
        if (refuseNextGenerate) {
          refuseNextGenerate = false;
          await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "PERIOD_CLOSED" }, 422);
          return true;
        }
        const run = {
          runDate: nextRunDate,
          salesInvoiceId: String(601 + runs.length),
          documentNumber: `SINV-2026-${String(runs.length + 1).padStart(4, "0")}`,
          status: "DRAFT",
          total: "500.0000",
        };
        runs.push(run);
        nextRunDate = "2026-02-15";
        version += 1;
        await respond.json({ salesInvoiceId: run.salesInvoiceId, documentNumber: run.documentNumber, template: template() }, 201);
        return true;
      }
      return false;
    },
  });

  await page.goto("/#sales");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Recurring sales invoices", exact: true }).click();
  await expect(page.getByText("No invoice templates yet.")).toBeVisible();
  await page.getByRole("button", { name: "New invoice template" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Template name").fill("E2E-RD Maintenance contract");
  await pickReference(page, "Customer", "E2E-RD-CUS — E2E-RD Customer");
  await dialog.getByLabel("Invoice description").fill("E2E-RD monthly maintenance");
  await dialog.getByLabel("Start date").fill("2026-01-15");
  await dialog.getByLabel("Item description").fill("E2E-RD Maintenance");
  await dialog.getByLabel("Unit price", { exact: true }).fill("500");
  await pickReference(page, "Revenue account", "E2E-RD-REV — E2E-RD Revenue");
  await dialog.getByRole("button", { name: "Save template" }).click();

  await expect(dialog.getByRole("heading", { name: "E2E-RD Maintenance contract" })).toBeVisible();
  expect(createBody).toEqual({
    name: "E2E-RD Maintenance contract",
    customerId: customer.id,
    description: "E2E-RD monthly maintenance",
    notes: null,
    dueDays: 30,
    frequency: "MONTHLY",
    startDate: "2026-01-15",
    endDate: null,
    lines: [
      { description: "E2E-RD Maintenance", quantity: "1.0000", unitPrice: "500.0000", discountAmount: "0.0000", revenueAccountId: revenue.id, taxRateId: null },
    ],
  });
  await expect(dialog.getByText("The next invoice is dated 2026-01-15.")).toBeVisible();

  // The first generation is refused by the invoice check and shows the
  // translated PERIOD_CLOSED message; nothing is drafted.
  const draftButton = dialog.getByRole("button", { name: "Draft the invoice that is due", exact: true });
  await draftButton.click();
  await expect(page.getByRole("alert").filter({ hasText: "The fiscal period is closed." })).toBeVisible();
  await expect(page.getByText("Couldn't complete the action on the invoice template.")).toHaveCount(0);
  await expect(dialog.getByText(/SINV-2026/u)).toHaveCount(0);
  expect(generateKeys).toHaveLength(1);
  expect(generateKeys[0]).toBeTruthy();

  // Retrying the same due date reuses the Idempotency-Key and drafts the
  // invoice; the following date becomes the next one.
  await draftButton.click();
  await expect(dialog.getByText(/2026-01-15 · SINV-2026-0001/u)).toBeVisible();
  await expect(dialog.getByText("The next invoice is dated 2026-02-15.")).toBeVisible();
  expect(generateKeys).toHaveLength(2);
  expect(generateKeys[1]).toBe(generateKeys[0]);
});
