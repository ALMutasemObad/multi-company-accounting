import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 127 (#308): a sales credit note against a posted sales invoice,
 * through the real UI with a mocked API whose state lives only in this test.
 * The mock invoices carry the SalesInvoice contract fields (openapi.yaml);
 * posting the note credits the source invoice, like the server does.
 * E-invoicing/ZATCA is out of scope: no e-invoice endpoint may be called.
 * Existing coverage: sales-quotations-orders drafts a sales invoice from an
 * order; no spec created or posted a credit note before this one.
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

test("refuses a credit note without its original invoice, drafts a partial one, posts it, and credits the source", async ({ page }) => {
  let credited = 0;
  let noteStatus: "DRAFT" | "POSTED" | null = null;
  let noteVersion = 0;
  let createBody: Record<string, unknown> | null = null;
  let postBody: Record<string, unknown> | null = null;
  let postKey: string | undefined;
  const mutations: string[] = [];
  const eInvoiceCalls: string[] = [];

  const line = (description: string, quantity: string, unitPrice: string) => ({
    id: "901",
    lineNumber: 1,
    inventoryItemId: null,
    inventoryItemCodeSnapshot: null,
    inventoryItemNameSnapshot: null,
    unitOfMeasureCodeSnapshot: null,
    description,
    revenueAccountId: account.id,
    revenueAccount: { id: account.id, code: account.code, nameAr: account.nameAr },
    costCenterId: null,
    costCenter: null,
    taxRateId: null,
    taxRate: null,
    quantity,
    unitPrice,
    discountAmount: "0.0000",
    netAmount: (Number(quantity) * Number(unitPrice)).toFixed(4),
    taxRateSnapshot: "0.0000",
    taxAmount: "0.0000",
    totalAmount: (Number(quantity) * Number(unitPrice)).toFixed(4),
  });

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
    creditedAmount: credited.toFixed(4),
    outstandingAmount: (1000 - credited).toFixed(4),
    outstandingBaseAmount: (1000 - credited).toFixed(4),
    settlementStatus: credited > 0 ? "PARTIAL" : "OPEN",
    customerNameSnapshot: customer.nameEn,
    customerTaxMasked: null,
    customerAddressSnapshot: null,
    notes: null,
    lines: [line("E2E-CN Widget", "10.000000", "100.0000")],
    ...overrides,
  });

  const source = () => invoice({});
  const fullyCredited = () => invoice({
    id: "63",
    document: { ...invoice({}).document, id: "63", documentNumber: "SINV-E2E-0002" },
    subtotal: "200.0000",
    taxableTotal: "200.0000",
    total: "200.0000",
    baseTotal: "200.0000",
    creditedAmount: "200.0000",
    outstandingAmount: "0.0000",
    outstandingBaseAmount: "0.0000",
    settlementStatus: "PAID",
    lines: [line("E2E-CN Widget", "2.000000", "100.0000")],
  });
  const creditNote = () => invoice({
    id: "62",
    document: {
      ...invoice({}).document,
      id: "62",
      documentType: "SALES_CREDIT_NOTE",
      documentNumber: "SCN-E2E-0001",
      documentDate: "2026-12-10",
      description: "E2E-CN partial return",
      status: noteStatus ?? "DRAFT",
      version: noteVersion,
      postedAt: noteStatus === "POSTED" ? "2026-12-10T09:00:00.000Z" : null,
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
    creditedAmount: "0.0000",
    outstandingAmount: "0.0000",
    outstandingBaseAmount: "0.0000",
    settlementStatus: "OPEN",
    lines: [line("E2E-CN returned widget", "4.000000", "100.0000")],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, url, body, headers } = request;
      if (path.includes("e-invoice")) eInvoiceCalls.push(`${method} ${path}`);
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/sales-invoices" && method === "GET") {
        const type = url.searchParams.get("documentType");
        const status = url.searchParams.get("status");
        let data = [source(), fullyCredited(), ...(noteStatus ? [creditNote()] : [])];
        if (type) data = data.filter((item) => item.document.documentType === type);
        if (status) data = data.filter((item) => item.document.status === status);
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/sales-invoices" && method === "POST") {
        createBody = body;
        noteStatus = "DRAFT";
        noteVersion = 0;
        await respond.json(creditNote(), 201);
        return true;
      }
      if (path === "/sales-invoices/62" && method === "GET") {
        await respond.json(creditNote());
        return true;
      }
      if (path === "/sales-invoices/61" && method === "GET") {
        await respond.json(source());
        return true;
      }
      if (path === "/sales-invoices/62/post" && method === "POST") {
        postBody = body;
        postKey = headers["idempotency-key"];
        noteStatus = "POSTED";
        noteVersion = 1;
        credited = 400;
        await respond.json({
          document: creditNote().document,
          generatedJournalEntryIds: ["801"],
          requestId: "e2e-cn-post",
          idempotentReplay: false,
        });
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
  await expect(page.getByRole("button", { name: "SINV-E2E-0001", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Credit note", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "New credit note" })).toBeVisible();
  await pickReference(page, "Search by code, name or email", "E2E-CN-CUS — E2E-CN Customer");
  await dialog.getByLabel("Description *", { exact: true }).fill("E2E-CN partial return");
  await dialog.getByLabel("Description", { exact: true }).fill("E2E-CN returned widget");
  await dialog.getByLabel("Quantity", { exact: true }).fill("4");
  await dialog.getByLabel("Unit price", { exact: true }).fill("100");
  await pickReference(page, "Revenue account", "E2E-CN-REV — E2E-CN Revenue");

  // Without the original invoice the form refuses locally with its own
  // translated message (task 150, #378) and sends nothing.
  await dialog.getByRole("button", { name: "Save the draft" }).click();
  await expect(dialog.getByRole("heading", { name: "New credit note" })).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("Choose the original invoice.");
  expect(createBody).toBeNull();
  expect(mutations).toEqual([]);

  // The fully credited invoice is listed but cannot be picked again.
  await dialog.getByRole("combobox", { name: "Original invoice *", exact: true }).click();
  await expect(page.getByRole("option", { name: /SINV-E2E-0001/u })).toBeVisible();
  await expect(page.getByRole("option", { name: /SINV-E2E-0002/u })).toBeDisabled();
  await page.getByRole("option", { name: /SINV-E2E-0001/u }).click();
  await dialog.getByRole("button", { name: "Save the draft" }).click();

  await expect(page.getByRole("status").filter({ hasText: "A draft credit note has been created." })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Credit note SCN-E2E-0001" })).toBeVisible();
  await expect(dialog.getByText("Original invoice reference:")).toBeVisible();
  await expect(dialog.getByText("SINV-E2E-0001", { exact: true })).toBeVisible();
  expect(createBody).toMatchObject({
    documentType: "SALES_CREDIT_NOTE",
    customerId: customer.id,
    sourceInvoiceId: "61",
    fiscalPeriodId: period.id,
    currencyId: currency.id,
    lines: [{
      inventoryItemId: null,
      description: "E2E-CN returned widget",
      quantity: "4.000000",
      unitPrice: "100.0000",
      revenueAccountId: account.id,
    }],
  });

  // Posting asks first, then sends the draft version with an idempotency key.
  await dialog.getByRole("button", { name: "Post", exact: true }).click();
  const postQuestion = page.getByRole("dialog", { name: "Post document SCN-E2E-0001" });
  await expect(postQuestion).toBeVisible();
  await postQuestion.getByRole("button", { name: "Post", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(postBody).toEqual({ version: 0 });
  expect(postKey).toBeTruthy();

  // The type filter isolates the posted note; the source now shows the credit.
  await page.getByLabel("Document type", { exact: true }).selectOption("SALES_CREDIT_NOTE");
  const noteRow = page.locator("tbody tr").filter({ hasText: "SCN-E2E-0001" });
  await expect(noteRow).toContainText("Credit note");
  await expect(noteRow).toContainText("Posted");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByLabel("Document type", { exact: true }).selectOption("SALES_INVOICE");
  await page.getByRole("button", { name: "SINV-E2E-0001", exact: true }).click();
  const sourceDialog = page.getByRole("dialog");
  await expect(sourceDialog.getByRole("heading", { name: "Invoice SINV-E2E-0001" })).toBeVisible();
  await expect(sourceDialog).toContainText("400.00");
  await expect(sourceDialog).toContainText("600.00");

  expect(mutations).toEqual(["POST /sales-invoices", "POST /sales-invoices/62/post"]);
  expect(eInvoiceCalls).toEqual([]);
});
