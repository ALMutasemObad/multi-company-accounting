import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 150 (#378): saving a sales credit note without its original invoice
 * must show the application's translated message ("Choose the original
 * invoice."). The combobox used to be `required`, so native browser
 * validation blocked the submit before the form's own validation could
 * render that message (documented in task 127 / PR #347). E-invoicing/ZATCA
 * is out of scope: no e-invoice endpoint may be called.
 */
const permissions = [
  "sales_invoices.view",
  "sales_invoices.create",
  "sales_invoices.update",
  "sales_invoices.post",
  "sales_invoices.print",
  "customers.view",
  "warehouses.view",
  "accounts.view",
  "fiscal_periods.view",
  "currencies.view",
];

const customer = { id: "9", receivableAccountId: "21", code: "E2E-CN-CUS", nameAr: "عميل الاختبار", nameEn: "E2E-CN Customer", phone: null, email: null, taxNumberMasked: null, isActive: true, addresses: [] };
const account = { id: "31", code: "E2E-CN-REV", nameAr: "إيراد الاختبار", nameEn: "E2E-CN Revenue", allowsPosting: true, isActive: true };
const currency = { id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true };
const period = { id: "45", fiscalYearId: "1", periodNumber: 1, name: "E2E-CN Period", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 };

async function pickReference(page: Page, label: string, optionName: string) {
  await page.getByRole("dialog").getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}

test("shows the translated original-invoice message instead of native blocking", async ({ page }) => {
  let noteCreated = false;
  const mutations: string[] = [];
  const eInvoiceCalls: string[] = [];

  const line = {
    id: "901",
    lineNumber: 1,
    inventoryItemId: null,
    inventoryItemCodeSnapshot: null,
    inventoryItemNameSnapshot: null,
    unitOfMeasureCodeSnapshot: null,
    description: "E2E-CN Widget",
    revenueAccountId: account.id,
    revenueAccount: { id: account.id, code: account.code, nameAr: account.nameAr },
    costCenterId: null,
    costCenter: null,
    taxRateId: null,
    taxRate: null,
    quantity: "10.000000",
    unitPrice: "100.0000",
    discountAmount: "0.0000",
    netAmount: "1000.0000",
    taxRateSnapshot: "0.0000",
    taxAmount: "0.0000",
    totalAmount: "1000.0000",
  };

  const invoice = (overrides: Record<string, unknown>) => ({
    id: "61",
    document: {
      id: "61",
      documentType: "SALES_INVOICE",
      documentNumber: "SINV-E2E-0001",
      documentDate: "2026-12-01",
      description: "E2E-CN original sale",
      status: "POSTED",
      fiscalPeriodId: period.id,
      version: 1,
      createdAt: "2026-12-01T08:00:00.000Z",
      postedAt: "2026-12-01T09:00:00.000Z",
      branchId: null,
    },
    customerId: customer.id,
    customer: { id: customer.id, code: customer.code, nameAr: customer.nameAr },
    warehouseId: null,
    warehouseCodeSnapshot: null,
    warehouseNameSnapshot: null,
    sourceInvoiceId: null,
    sourceInvoiceNumber: null,
    receivableItemId: "71",
    settlementVersion: 0,
    currencyId: currency.id,
    currency: { id: currency.id, code: currency.code, nameAr: currency.nameAr },
    exchangeRate: "1.00000000",
    dueDate: "2026-12-31",
    subtotal: "1000.0000",
    discountTotal: "0.0000",
    taxableTotal: "1000.0000",
    taxTotal: "0.0000",
    total: "1000.0000",
    baseTotal: "1000.0000",
    paidAmount: "0.0000",
    creditedAmount: "0.0000",
    outstandingAmount: "1000.0000",
    outstandingBaseAmount: "1000.0000",
    settlementStatus: "OPEN",
    customerNameSnapshot: customer.nameEn,
    customerTaxMasked: null,
    customerAddressSnapshot: null,
    notes: null,
    lines: [line],
    ...overrides,
  });

  const source = () => invoice({});
  const creditNote = () => invoice({
    id: "62",
    document: {
      ...invoice({}).document,
      id: "62",
      documentType: "SALES_CREDIT_NOTE",
      documentNumber: "SCN-E2E-0001",
      documentDate: "2026-12-10",
      description: "E2E-CN partial return",
      status: "DRAFT",
      version: 0,
      postedAt: null,
    },
    sourceInvoiceId: "61",
    sourceInvoiceNumber: "SINV-E2E-0001",
    receivableItemId: null,
    settlementVersion: null,
    dueDate: "2026-12-10",
    subtotal: "400.0000",
    taxableTotal: "400.0000",
    total: "400.0000",
    baseTotal: "400.0000",
    outstandingAmount: "0.0000",
    outstandingBaseAmount: "0.0000",
    lines: [{ ...line, description: "E2E-CN returned widget", quantity: "4.000000", netAmount: "400.0000", totalAmount: "400.0000" }],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (path.includes("e-invoice")) eInvoiceCalls.push(`${method} ${path}`);
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/sales-invoices" && method === "GET") {
        const type = url.searchParams.get("documentType");
        const status = url.searchParams.get("status");
        let data = [source(), ...(noteCreated ? [creditNote()] : [])];
        if (type) data = data.filter((item) => item.document.documentType === type);
        if (status) data = data.filter((item) => item.document.status === status);
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/sales-invoices" && method === "POST") {
        noteCreated = true;
        await respond.json(creditNote(), 201);
        return true;
      }
      if (path === "/customers") { await respond.json({ data: [customer], meta: listMeta(1) }); return true; }
      if (path === "/accounts") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
      if (path === "/fiscal-periods") { await respond.json({ data: [period], meta: listMeta(1) }); return true; }
      if (path === "/currencies") { await respond.json({ data: [currency] }); return true; }
      return false;
    },
  });

  await page.goto("/#sales");
  await expect(page.getByRole("heading", { name: "Sales invoices" })).toBeVisible();

  await page.getByRole("button", { name: "Credit note", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "New credit note" })).toBeVisible();
  await pickReference(page, "Search by code, name or email", "E2E-CN-CUS — E2E-CN Customer");
  await dialog.getByLabel("Description *", { exact: true }).fill("E2E-CN partial return");
  await dialog.getByLabel("Description", { exact: true }).fill("E2E-CN returned widget");
  await dialog.getByLabel("Quantity", { exact: true }).fill("4");
  await dialog.getByLabel("Unit price", { exact: true }).fill("100");
  await pickReference(page, "Revenue account", "E2E-CN-REV — E2E-CN Revenue");

  // Without the original invoice the application's own translated message
  // renders and nothing is sent.
  await dialog.getByRole("button", { name: "Save the draft" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Choose the original invoice.");
  await expect(dialog.getByRole("heading", { name: "New credit note" })).toBeVisible();
  expect(mutations).toEqual([]);

  // Choosing the original invoice clears the way: the draft is created.
  await dialog.getByRole("combobox", { name: "Original invoice *", exact: true }).click();
  await page.getByRole("option", { name: /SINV-E2E-0001/u }).click();
  await dialog.getByRole("button", { name: "Save the draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: "A draft credit note has been created." })).toBeVisible();
  expect(mutations).toEqual(["POST /sales-invoices"]);
  expect(eInvoiceCalls).toEqual([]);
});
