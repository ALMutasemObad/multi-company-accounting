import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 128 (#309): a direct purchase invoice draft, edited, posted, and
 * printed, through the real UI with a mocked API whose state lives only in
 * this test. The mock invoice carries the PurchaseInvoice contract fields
 * (openapi.yaml); the PDF route answers real PDF bytes with a filename.
 * Existing coverage: purchase-order-receipt-invoice drafts an invoice from a
 * purchase order; no spec created a direct invoice, posted, or printed one.
 */
const permissions = [
  "purchase_invoices.view",
  "purchase_invoices.create",
  "purchase_invoices.update",
  "purchase_invoices.post",
  "purchase_invoices.print",
  "suppliers.view",
  "warehouses.view",
  "accounts.view",
  "fiscal_periods.view",
  "currencies.view",
];

const supplier = { id: "41", payableAccountId: "61", code: "E2E-PI-SUP", nameAr: "مورد الاختبار", nameEn: "E2E-PI Supplier", phone: null, email: null, taxNumberMasked: null, isActive: true, addresses: [] };
const account = { id: "44", code: "E2E-PI-EXP", nameAr: "مصروف الاختبار", nameEn: "E2E-PI Expense account", allowsPosting: true, isActive: true };
const currency = { id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true };
const period = { id: "45", fiscalYearId: "1", periodNumber: 1, name: "E2E-PI Period", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 };

async function pickReference(page: Page, label: string, optionName: string) {
  await page.getByRole("dialog").getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}

test("drafts a purchase invoice, edits the draft, posts it, and prints its PDF", async ({ page }) => {
  let status: "DRAFT" | "POSTED" | null = null;
  let version = 0;
  let quantity = 2;
  let unitPrice = 250;
  let createBody: Record<string, unknown> | null = null;
  let updateBody: Record<string, unknown> | null = null;
  let postBody: Record<string, unknown> | null = null;
  let postKey: string | undefined;
  const mutations: string[] = [];
  const pdfRequests: string[] = [];

  const total = () => (quantity * unitPrice).toFixed(4);
  const invoice = () => ({
    id: "501",
    document: {
      id: "501",
      documentType: "PURCHASE_INVOICE",
      documentNumber: "PINV-E2E-0001",
      documentDate: "2026-12-05",
      description: "E2E-PI office supplies",
      status: status ?? "DRAFT",
      fiscalPeriodId: period.id,
      version,
      createdAt: "2026-12-05T08:00:00.000Z",
      postedAt: status === "POSTED" ? "2026-12-05T09:00:00.000Z" : null,
      branchId: null,
    },
    supplierId: supplier.id,
    supplier: { id: supplier.id, code: supplier.code, nameAr: supplier.nameAr },
    warehouseId: null,
    warehouseCodeSnapshot: null,
    warehouseNameSnapshot: null,
    supplierInvoiceNumber: "SUP-INV-9001",
    sourceInvoiceId: null,
    sourceInvoiceNumber: null,
    payableItemId: status === "POSTED" ? "601" : null,
    settlementVersion: status === "POSTED" ? 0 : null,
    currencyId: currency.id,
    currency: { id: currency.id, code: currency.code, nameAr: currency.nameAr },
    exchangeRate: "1.00000000",
    dueDate: "2026-12-20",
    subtotal: total(),
    discountTotal: "0.0000",
    taxableTotal: total(),
    taxTotal: "0.0000",
    total: total(),
    baseTotal: total(),
    paidAmount: "0.0000",
    debitedAmount: "0.0000",
    outstandingAmount: total(),
    outstandingBaseAmount: total(),
    settlementStatus: "OPEN",
    supplierNameSnapshot: supplier.nameEn,
    supplierTaxMasked: null,
    supplierAddressSnapshot: null,
    notes: null,
    lines: [{
      id: "901",
      lineNumber: 1,
      description: "E2E-PI paper",
      inventoryItemId: null,
      inventoryItemCodeSnapshot: null,
      inventoryItemNameSnapshot: null,
      unitOfMeasureCodeSnapshot: null,
      debitAccountId: account.id,
      debitAccount: { id: account.id, code: account.code, nameAr: account.nameAr },
      costCenterId: null,
      costCenter: null,
      taxRateId: null,
      taxRate: null,
      quantity: quantity.toFixed(6),
      unitPrice: unitPrice.toFixed(4),
      discountAmount: "0.0000",
      netAmount: total(),
      taxRateSnapshot: "0.0000",
      taxAmount: "0.0000",
      totalAmount: total(),
    }],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "PURCHASES"],
    handler: async (request, respond) => {
      const { path, method, body, headers } = request;
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/purchase-invoices" && method === "GET") {
        const data = status ? [invoice()] : [];
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/purchase-invoices" && method === "POST") {
        createBody = body;
        status = "DRAFT";
        version = 0;
        await respond.json(invoice(), 201);
        return true;
      }
      if (path === "/purchase-invoices/501" && method === "GET") {
        await respond.json(invoice());
        return true;
      }
      if (path === "/purchase-invoices/501" && method === "PATCH") {
        updateBody = body;
        const lines = body.lines as Array<{ quantity: string; unitPrice: string }>;
        quantity = Number(lines[0]?.quantity ?? quantity);
        unitPrice = Number(lines[0]?.unitPrice ?? unitPrice);
        version = 1;
        await respond.json(invoice());
        return true;
      }
      if (path === "/purchase-invoices/501/post" && method === "POST") {
        postBody = body;
        postKey = headers["idempotency-key"];
        status = "POSTED";
        version = 2;
        await respond.json({
          document: invoice().document,
          generatedJournalEntryIds: ["801"],
          requestId: "e2e-pi-post",
          idempotentReplay: false,
        });
        return true;
      }
      if (path === "/suppliers") { await respond.json({ data: [supplier], meta: listMeta(1) }); return true; }
      if (path === "/accounts") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
      if (path === "/fiscal-periods") { await respond.json({ data: [period], meta: listMeta(1) }); return true; }
      if (path === "/currencies") { await respond.json({ data: [currency] }); return true; }
      return false;
    },
  });
  // Registered after the shared mock, so it wins for the PDF route and can
  // answer PDF bytes instead of JSON.
  await page.route("**/api/v1/purchase-invoices/501/pdf", async (route) => {
    pdfRequests.push(route.request().method());
    await route.fulfill({
      status: 200,
      contentType: "application/pdf",
      headers: { "Content-Disposition": 'attachment; filename="PINV-E2E-0001.pdf"' },
      body: "%PDF-1.4\n% E2E-PI purchase invoice\n%%EOF\n",
    });
  });

  await page.goto("/#purchases");
  await expect(page.getByRole("heading", { name: "Purchase invoices" })).toBeVisible();
  await page.getByRole("button", { name: "New invoice", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "New purchase invoice" })).toBeVisible();
  await pickReference(page, "Find a supplier", "E2E-PI-SUP — E2E-PI Supplier");
  await dialog.getByLabel("Supplier invoice number").fill("SUP-INV-9001");
  await dialog.getByLabel("Description *", { exact: true }).fill("E2E-PI office supplies");
  await dialog.getByLabel("Description", { exact: true }).fill("E2E-PI paper");
  await dialog.getByLabel("Quantity", { exact: true }).fill("2");
  await dialog.getByLabel("Unit price", { exact: true }).fill("250");
  await pickReference(page, "Expense or asset account", "E2E-PI-EXP — E2E-PI Expense account");
  await dialog.getByRole("button", { name: "Save the draft" }).click();

  await expect(page.getByRole("status").filter({ hasText: "The draft invoice has been created." })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Invoice PINV-E2E-0001" })).toBeVisible();
  await expect(dialog).toContainText("500.00");
  // A draft cannot be printed yet.
  await expect(dialog.getByRole("button", { name: "Print PDF", exact: true })).toHaveCount(0);
  expect(createBody).toMatchObject({
    documentType: "PURCHASE_INVOICE",
    supplierId: supplier.id,
    supplierInvoiceNumber: "SUP-INV-9001",
    sourceInvoiceId: null,
    fiscalPeriodId: period.id,
    currencyId: currency.id,
    lines: [{
      inventoryItemId: null,
      description: "E2E-PI paper",
      quantity: "2.000000",
      unitPrice: "250.0000",
      debitAccountId: account.id,
    }],
  });

  // Editing the draft sends its version and the new line amounts.
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Edit PINV-E2E-0001" })).toBeVisible();
  await dialog.getByLabel("Quantity", { exact: true }).fill("3");
  await dialog.getByRole("button", { name: "Save the draft" }).click();
  await expect(dialog.getByRole("heading", { name: "Invoice PINV-E2E-0001" })).toBeVisible();
  await expect(dialog).toContainText("750.00");
  expect(updateBody).toMatchObject({
    documentType: "PURCHASE_INVOICE",
    supplierId: supplier.id,
    version: 0,
    lines: [{ quantity: "3.000000", unitPrice: "250.0000", debitAccountId: account.id }],
  });

  // Posting asks first, then sends the edited version with an idempotency key.
  await dialog.getByRole("button", { name: "Post", exact: true }).click();
  const postQuestion = page.getByRole("dialog", { name: "Post document PINV-E2E-0001" });
  await expect(postQuestion).toBeVisible();
  await postQuestion.getByRole("button", { name: "Post", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(postBody).toEqual({ version: 1 });
  expect(postKey).toBeTruthy();

  const row = page.locator("tbody tr").filter({ hasText: "PINV-E2E-0001" });
  await expect(row).toContainText("Posted");
  await expect(row).toContainText("750.00");
  await row.getByRole("button", { name: "View", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Invoice PINV-E2E-0001" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);

  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Print PDF", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("PINV-E2E-0001.pdf");
  expect(pdfRequests).toEqual(["GET"]);

  expect(mutations).toEqual([
    "POST /purchase-invoices",
    "PATCH /purchase-invoices/501",
    "POST /purchase-invoices/501/post",
  ]);
});
