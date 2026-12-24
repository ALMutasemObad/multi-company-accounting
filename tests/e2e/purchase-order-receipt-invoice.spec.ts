import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// ADR-033/ADR-034: an approved purchase order receives goods partially, a
// stocked line cannot be invoiced beyond what was received
// (INVOICE_EXCEEDS_RECEIPT), and invoicing up to the received quantity drafts
// the purchase invoice. The API is mocked with the real error shape; the UI
// is the real one.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = [
  "purchase_invoices.view",
  "purchase_invoices.create",
  "purchase_orders.view",
  "purchase_orders.manage",
  "purchase_orders.receive",
  "suppliers.view",
  "warehouses.view",
  "inventory_catalog.view",
  "accounts.view",
  "fiscal_periods.view",
  "currencies.view",
];

const supplier = { id: "41", payableAccountId: "61", code: "E2E-PC-SUP", nameAr: "مورد الاختبار", nameEn: "E2E-PC Supplier", phone: null, email: null, taxNumberMasked: null, isActive: true, addresses: [] };
const warehouse = { id: "42", code: "E2E-PC-WH", nameAr: "مستودع الاختبار", nameEn: "E2E-PC Warehouse", address: null, isActive: true, version: 0 };
const item = { id: "43", code: "E2E-PC-ITEM", nameAr: "صنف الاختبار", nameEn: "E2E-PC Widget", unitOfMeasure: { id: "1", code: "PCS" }, isActive: true };
const account = { id: "44", code: "E2E-PC-ACC", nameAr: "حساب الاختبار", nameEn: "E2E-PC Inventory account", allowsPosting: true, isActive: true };
const currency = { id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true };
const period = { id: "45", fiscalYearId: "1", periodNumber: 1, name: "E2E-PC Period", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 };

// Every pick here is in the purchase order dialog; the open purchase-order
// backlog (ADR-084) below the list has its own Supplier filter.
async function pickReference(page: Page, label: string, optionName: string) {
  await page.getByRole("dialog").getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}

test("approves a purchase order, receives part of it, refuses invoicing beyond the receipt, then invoices the received quantity", async ({ page }) => {
  let status: "DRAFT" | "APPROVED" = "DRAFT";
  let version = 0;
  let receivedQuantity = "0.000000";
  let invoicedQuantity = "0.000000";
  let orderDate = "";
  const receipts: Array<Record<string, unknown>> = [];
  const invoices: Array<Record<string, unknown>> = [];
  const mutations: string[] = [];
  let createBody: Record<string, unknown> | null = null;
  let approveBody: Record<string, unknown> | null = null;
  let receiptBody: Record<string, unknown> | null = null;
  let receiptIdempotencyKey: string | null = null;
  const invoiceBodies: Array<Record<string, unknown>> = [];
  const invoiceIdempotencyKeys: Array<string | null> = [];

  const order = () => ({
    id: "71",
    code: "PO-000001",
    status,
    supplierName: supplier.nameEn,
    currency: { id: currency.id, code: currency.code },
    orderDate,
    expectedDate: null,
    total: "500.0000",
    notes: null,
    cancelReason: null,
    version,
    lines: [{
      lineNumber: 1,
      inventoryItemId: item.id,
      description: "E2E-PC-Widget",
      quantity: "10.000000",
      unitPrice: "50.0000",
      discountAmount: "0.0000",
      netAmount: "500.0000",
      invoicedQuantity,
      receivedQuantity,
    }],
    invoices,
    receipts,
  });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) => route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "PURCHASES", "INVENTORY"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/purchase-invoices") {
      const data = invoices.length ? [{
        id: "501",
        supplierNameSnapshot: supplier.nameEn,
        dueDate: orderDate,
        total: "200.0000",
        outstandingAmount: "200.0000",
        settlementStatus: "UNPAID",
        document: { documentNumber: "PINV-2026-0001", documentType: "PURCHASE_INVOICE", documentDate: orderDate, status: "DRAFT" },
      }] : [];
      return json({ data, meta: meta(data.length) });
    }
    if (path === "/fiscal-periods") return json({ data: [period], meta: meta(1) });
    if (path === "/currencies") return json({ data: [currency] });
    if (path === "/suppliers") return json({ data: [supplier], meta: meta(1) });
    if (path === "/warehouses") return json({ data: [warehouse], meta: meta(1) });
    if (path === "/inventory-items") return json({ data: [item], meta: meta(1) });
    if (path === "/accounts") return json({ data: [account], meta: meta(1) });
    if (path === "/purchase-orders" && method === "POST") {
      createBody = request.postDataJSON() as Record<string, unknown>;
      orderDate = String(createBody.orderDate);
      return json(order(), 201);
    }
    if (path === "/purchase-orders") return json({ data: createBody ? [order()] : [], meta: meta(createBody ? 1 : 0) });
    if (path === "/purchase-orders/71/approve" && method === "POST") {
      approveBody = request.postDataJSON() as Record<string, unknown>;
      status = "APPROVED";
      version = 1;
      return json(order());
    }
    if (path === "/purchase-orders/71/receipts" && method === "POST") {
      receiptBody = request.postDataJSON() as Record<string, unknown>;
      receiptIdempotencyKey = request.headers()["idempotency-key"] ?? null;
      receivedQuantity = "4.000000";
      version = 2;
      receipts.push({
        id: "72",
        code: "GRN-000001",
        status: "RECEIVED",
        receiptDate: String(receiptBody.receiptDate),
        supplierDeliveryNote: receiptBody.supplierDeliveryNote,
        version: 0,
        lines: [{ lineNumber: 1, quantity: "4.000000" }],
      });
      return json({ purchaseReceiptId: "72", order: order() }, 201);
    }
    if (path === "/purchase-orders/71/invoices" && method === "POST") {
      const body = request.postDataJSON() as { lines: Array<{ lineNumber: number; quantity: string }> };
      invoiceBodies.push(body);
      invoiceIdempotencyKeys.push(request.headers()["idempotency-key"] ?? null);
      // ADR-034 three-way match, with the API's real rejection shape.
      if (Number(body.lines[0]?.quantity ?? 0) > Number(receivedQuantity)) {
        return json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "INVOICE_EXCEEDS_RECEIPT" }, 422);
      }
      invoicedQuantity = "4.000000";
      version = 3;
      invoices.push({ purchaseInvoiceId: "501", documentNumber: "PINV-2026-0001", status: "DRAFT", total: "200.0000" });
      return json({ purchaseInvoiceId: "501", order: order() }, 201);
    }
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });

  await page.goto("/#purchases");
  await expect(page.getByRole("heading", { name: "Purchase invoices" })).toBeVisible();
  await page.getByRole("tab", { name: "Purchase orders", exact: true }).click();
  await expect(page.getByText("No purchase orders yet.")).toBeVisible();
  await page.getByRole("button", { name: "New purchase order" }).click();

  const dialog = page.getByRole("dialog");
  await pickReference(page, "Supplier", "E2E-PC-SUP — E2E-PC Supplier");
  await pickReference(page, "Warehouse (optional)", "E2E-PC-WH — E2E-PC Warehouse");
  await pickReference(page, "Item", "E2E-PC-ITEM — E2E-PC Widget (PCS)");
  await dialog.getByLabel("Description", { exact: true }).fill("E2E-PC-Widget");
  await dialog.getByLabel("Quantity", { exact: true }).fill("10");
  await dialog.getByLabel("Unit price", { exact: true }).fill("50");
  await pickReference(page, "Debit account", "E2E-PC-ACC — E2E-PC Inventory account");
  await dialog.getByRole("button", { name: "Save draft" }).click();

  await expect(dialog.getByRole("heading", { name: "PO-000001 — E2E-PC Supplier" })).toBeVisible();
  await expect(dialog.getByText(/Draft ·/u)).toBeVisible();
  expect(createBody).toMatchObject({
    supplierId: supplier.id,
    warehouseId: warehouse.id,
    currencyId: currency.id,
    lines: [{ inventoryItemId: item.id, description: "E2E-PC-Widget", quantity: "10", unitPrice: "50", discountAmount: "0", debitAccountId: account.id }],
  });

  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(dialog.getByText(/Approved ·/u)).toBeVisible();
  expect(approveBody).toEqual({ version: 0 });

  // Partial receipt: 4 of the 10 ordered units arrive.
  await expect(dialog.getByRole("heading", { name: "Goods receipts" })).toBeVisible();
  const receiveQuantity = dialog.getByLabel("Quantity received — E2E-PC-Widget");
  await expect(receiveQuantity).toHaveAttribute("placeholder", "10.000000");
  await receiveQuantity.fill("4");
  await dialog.getByLabel("Supplier delivery note").fill("E2E-PC-DN-1");
  await dialog.getByRole("button", { name: "Record receipt" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The goods receipt was recorded." })).toBeVisible();
  await expect(dialog.getByText(/GRN-000001/u)).toBeVisible();
  await expect(dialog.getByText(/E2E-PC-DN-1/u)).toBeVisible();
  expect(receiptBody).toMatchObject({ supplierDeliveryNote: "E2E-PC-DN-1", lines: [{ lineNumber: 1, quantity: "4" }] });
  expect(receiptIdempotencyKey).toBeTruthy();

  const lineRow = dialog.locator("tbody tr").first();
  await expect(lineRow).toContainText("10.000000");
  await expect(lineRow).toContainText("4.000000");
  await expect(lineRow).toContainText("0.000000");

  // Invoicing 5 exceeds the 4 received: the request is sent, the API rejects
  // it, and the UI surfaces the rejection while nothing is invoiced.
  const invoiceQuantity = dialog.getByLabel("Quantity to invoice — E2E-PC-Widget");
  await expect(invoiceQuantity).toHaveAttribute("placeholder", "4.000000");
  await invoiceQuantity.fill("5");
  await dialog.getByLabel("Supplier invoice number").fill("E2E-PC-INV-1");
  await dialog.getByRole("button", { name: "Draft an invoice" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The invoiced quantity exceeds the quantity received against the purchase order." })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Invoices drafted from this order" })).toHaveCount(0);
  await expect(lineRow).toContainText("0.000000");
  expect(invoiceBodies[0]).toMatchObject({
    fiscalPeriodId: period.id,
    supplierInvoiceNumber: "E2E-PC-INV-1",
    lines: [{ lineNumber: 1, quantity: "5" }],
  });
  expect(invoiceIdempotencyKeys[0]).toBeTruthy();

  // Invoicing exactly the received quantity drafts the invoice.
  await invoiceQuantity.fill("4");
  await dialog.getByRole("button", { name: "Draft an invoice" }).click();
  await expect(page.getByRole("status").filter({ hasText: "A purchase invoice draft was created from the order" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Invoices drafted from this order" })).toBeVisible();
  await expect(dialog.getByText(/PINV-2026-0001 · Draft/u)).toBeVisible();
  expect(invoiceBodies[1]).toMatchObject({ lines: [{ lineNumber: 1, quantity: "4" }] });
  expect(invoiceIdempotencyKeys[1]).toBeTruthy();
  expect(invoiceIdempotencyKeys[1]).not.toBe(invoiceIdempotencyKeys[0]);

  // The whole cycle only touched the purchase-order endpoints: no journal or
  // stock-movement request was made (ADR-033/ADR-034).
  expect(mutations).toEqual([
    "POST /purchase-orders",
    "POST /purchase-orders/71/approve",
    "POST /purchase-orders/71/receipts",
    "POST /purchase-orders/71/invoices",
    "POST /purchase-orders/71/invoices",
  ]);
});
