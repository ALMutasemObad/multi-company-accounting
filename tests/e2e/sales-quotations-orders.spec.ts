import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-075 quotations and sales orders, through the real UI with a mocked API
 * whose state lives only in this test. The mock orders carry every field of
 * the SalesOrder contract, and the mock derives each line's invoiced
 * quantity from the drafted invoices, like the server does. A quotation and
 * its order post nothing; the only writes are the quotation commands and the
 * invoice draft itself.
 */
const permissions = [
  "sales_invoices.view",
  "sales_invoices.create",
  "sales_orders.view",
  "sales_orders.manage",
  "customers.view",
  "warehouses.view",
  "inventory_catalog.view",
  "accounts.view",
  "fiscal_periods.view",
  "currencies.view",
];

const customer = { id: "9", code: "E2E-QO-CUS", nameAr: "عميل الاختبار", nameEn: "E2E-QO Customer", isActive: true };
const warehouse = { id: "42", code: "E2E-QO-WH", nameAr: "مستودع الاختبار", nameEn: "E2E-QO Warehouse", address: null, isActive: true, version: 0 };
const item = { id: "43", code: "E2E-QO-ITEM", nameAr: "صنف الاختبار", nameEn: "E2E-QO Widget", unitOfMeasure: { id: "1", code: "PCS" }, isActive: true };
const account = { id: "31", code: "E2E-QO-REV", nameAr: "إيراد الاختبار", nameEn: "E2E-QO Revenue", allowsPosting: true, isActive: true };
const currency = { id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true };
const period = { id: "45", fiscalYearId: "1", periodNumber: 1, name: "E2E-QO Period", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 };

// Every pick here is in the quotation dialog; the open sales-order backlog
// (ADR-083) below the list has its own Customer filter.
async function pickReference(page: Page, label: string, optionName: string, nth = 0) {
  await page.getByRole("dialog").getByRole("combobox", { name: label, exact: true }).nth(nth).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}

type OrderLine = { lineNumber: number; inventoryItemId: string | null; description: string; quantity: number; unitPrice: string };
type InvoiceDraft = { salesInvoiceId: string; documentNumber: string; status: string; total: string; createdAt: string; lines: Array<{ lineNumber: number; quantity: number }> };

test("creates a two-line quotation, sends and confirms it, drafts a partial invoice idempotently, and refuses an expired quotation (ADR-075)", async ({ page }) => {
  let status: "DRAFT" | "SENT" | "CONFIRMED" = "DRAFT";
  let version = 1;
  let created = false;
  const invoices: InvoiceDraft[] = [];
  const commands: Array<{ action: string; body: Record<string, unknown> }> = [];
  const invoiceAttempts: Array<{ key: string | undefined; body: Record<string, unknown> }> = [];
  let createBody: Record<string, unknown> | null = null;
  let failNextInvoice = true;

  const orderLines: OrderLine[] = [
    { lineNumber: 1, inventoryItemId: item.id, description: "E2E-QO Widget", quantity: 10, unitPrice: "100.0000" },
    { lineNumber: 2, inventoryItemId: null, description: "E2E-QO Service", quantity: 4, unitPrice: "50.0000" },
  ];
  const invoicedFor = (lineNumber: number) =>
    invoices.flatMap((invoice) => invoice.lines).filter((line) => line.lineNumber === lineNumber)
      .reduce((sum, line) => sum + line.quantity, 0);

  const order = () => ({
    id: "61",
    quotationCode: "QT-000061",
    orderCode: status === "CONFIRMED" ? "SO-000061" : null,
    status,
    customerId: customer.id,
    customerName: customer.nameEn,
    warehouse: { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr },
    currency: { id: currency.id, code: currency.code },
    quotationDate: "2026-12-01",
    validUntil: null,
    total: "1200.0000",
    notes: null,
    sentAt: status === "DRAFT" ? null : "2026-12-01T08:00:00.000Z",
    confirmedAt: status === "CONFIRMED" ? "2026-12-02T08:00:00.000Z" : null,
    closedAt: null,
    cancelledAt: null,
    cancelReason: null,
    version,
    lines: orderLines.map((line) => ({
      lineNumber: line.lineNumber,
      inventoryItemId: line.inventoryItemId,
      description: line.description,
      quantity: line.quantity.toFixed(6),
      unitPrice: line.unitPrice,
      discountAmount: "0.0000",
      netAmount: (line.quantity * Number(line.unitPrice)).toFixed(4),
      revenueAccountId: account.id,
      costCenterId: null,
      taxRateId: null,
      invoicedQuantity: invoicedFor(line.lineNumber).toFixed(6),
      deliveredQuantity: "0.000000",
    })),
    invoices: invoices.map(({ lines: _lines, ...invoice }) => invoice),
    deliveries: [],
  });

  const expiredQuotation = () => ({
    ...order(),
    id: "62",
    quotationCode: "QT-000062",
    orderCode: null,
    status: "SENT",
    warehouse: null,
    quotationDate: "2019-12-01",
    validUntil: "2020-01-01",
    sentAt: "2019-12-01T08:00:00.000Z",
    confirmedAt: null,
    version: 1,
    lines: order().lines.map((line) => ({ ...line, invoicedQuantity: "0.000000" })),
    invoices: [],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES", "INVENTORY"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/sales-invoices" && method === "GET") {
        await respond.json({ data: [], meta: listMeta(0) });
        return true;
      }
      if (path === "/fiscal-periods") { await respond.json({ data: [period], meta: listMeta(1) }); return true; }
      if (path === "/currencies") { await respond.json({ data: [currency] }); return true; }
      if (path === "/customers") { await respond.json({ data: [customer], meta: listMeta(1) }); return true; }
      if (path === "/warehouses") { await respond.json({ data: [warehouse], meta: listMeta(1) }); return true; }
      if (path === "/inventory-items") { await respond.json({ data: [item], meta: listMeta(1) }); return true; }
      if (path === "/accounts") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
      if (path === "/sales-orders" && method === "GET") {
        const data = created ? [order(), expiredQuotation()] : [expiredQuotation()];
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/sales-orders" && method === "POST") {
        createBody = body;
        created = true;
        await respond.json(order(), 201);
        return true;
      }
      const commandMatch = /^\/sales-orders\/61\/(send|confirm)$/u.exec(path);
      if (commandMatch && method === "POST") {
        commands.push({ action: commandMatch[1]!, body });
        status = commandMatch[1] === "send" ? "SENT" : "CONFIRMED";
        version += 1;
        await respond.json(order());
        return true;
      }
      if (path === "/sales-orders/61/invoices" && method === "POST") {
        const lines = (body.lines as Array<{ lineNumber: number; quantity: string }> | undefined) ?? [];
        const exceeds = lines.some((line) => {
          const ordered = orderLines.find((candidate) => candidate.lineNumber === line.lineNumber);
          return !ordered || invoicedFor(line.lineNumber) + Number(line.quantity) > ordered.quantity;
        });
        if (exceeds) {
          await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "INVOICE_EXCEEDS_ORDER" }, 422);
          return true;
        }
        const invoice: InvoiceDraft = {
          salesInvoiceId: String(501 + invoices.length),
          documentNumber: `SINV-2026-${String(invoices.length + 1).padStart(4, "0")}`,
          status: "DRAFT",
          total: lines.reduce((sum, line) => {
            const ordered = orderLines.find((candidate) => candidate.lineNumber === line.lineNumber)!;
            return sum + Number(line.quantity) * Number(ordered.unitPrice);
          }, 0).toFixed(4),
          createdAt: "2026-12-20T08:00:00.000Z",
          lines: lines.map((line) => ({ lineNumber: line.lineNumber, quantity: Number(line.quantity) })),
        };
        invoices.push(invoice);
        version += 1;
        await respond.json({ salesInvoiceId: invoice.salesInvoiceId, order: order() }, 201);
        return true;
      }
      return false;
    },
  });

  // The wave-4 shell cannot drop a request, so the network failure is
  // injected in front of it: the first invoice attempt is aborted after its
  // Idempotency-Key is captured, later attempts fall through to the mock.
  await page.route("**/api/v1/sales-orders/61/invoices", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    invoiceAttempts.push({
      key: request.headers()["idempotency-key"],
      body: (request.postDataJSON() as Record<string, unknown> | null) ?? {},
    });
    if (failNextInvoice) {
      failNextInvoice = false;
      return route.abort("failed");
    }
    return route.fallback();
  });

  await page.goto("/#sales");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Quotations and sales orders", exact: true }).click();
  await expect(page.getByText("QT-000062")).toBeVisible();
  await page.getByRole("button", { name: "New quotation" }).click();

  const dialog = page.getByRole("dialog");
  await pickReference(page, "Customer", "E2E-QO-CUS — E2E-QO Customer");
  await pickReference(page, "Item", "E2E-QO-ITEM — E2E-QO Widget (PCS)");
  await dialog.getByLabel("Quantity", { exact: true }).first().fill("10");
  await dialog.getByLabel("Unit price", { exact: true }).first().fill("100");
  await pickReference(page, "Revenue account", "E2E-QO-REV — E2E-QO Revenue");
  await dialog.getByRole("button", { name: "Add line" }).click();
  await dialog.getByLabel("Description", { exact: true }).nth(1).fill("E2E-QO Service");
  await dialog.getByLabel("Quantity", { exact: true }).nth(1).fill("4");
  await dialog.getByLabel("Unit price", { exact: true }).nth(1).fill("50");
  await pickReference(page, "Revenue account", "E2E-QO-REV — E2E-QO Revenue", 1);

  // A stocked line without a warehouse is refused before anything is sent.
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Choose a warehouse when the quotation has stocked items.");
  expect(createBody).toBeNull();

  await pickReference(page, "Warehouse (optional)", "E2E-QO-WH — E2E-QO Warehouse");
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await expect(dialog.getByRole("heading", { name: /QT-000061/u })).toBeVisible();
  expect(createBody).toMatchObject({
    customerId: customer.id,
    warehouseId: warehouse.id,
    currencyId: currency.id,
    lines: [
      { inventoryItemId: item.id, description: "E2E-QO Widget", quantity: "10", unitPrice: "100", revenueAccountId: account.id },
      { inventoryItemId: null, description: "E2E-QO Service", quantity: "4", unitPrice: "50", revenueAccountId: account.id },
    ],
  });

  // Sending then confirming sends the current version each time, and the
  // SO- code appears beside the QT- code.
  await dialog.getByRole("button", { name: "Mark as sent", exact: true }).click();
  await expect(dialog.getByText(/Sent to customer ·/u)).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm as order", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: /SO-000061 \(QT-000061\)/u })).toBeVisible();
  await expect(dialog.getByText(/Confirmed order ·/u)).toBeVisible();
  expect(commands).toEqual([
    { action: "send", body: { version: 1 } },
    { action: "confirm", body: { version: 2 } },
  ]);

  // A partial invoice draft: 3 of the 10 widgets. The first send dies on
  // the network, so nothing is drafted yet.
  const widgetRow = dialog.locator("tbody tr").filter({ hasText: "E2E-QO Widget" });
  const widgetQuantity = dialog.getByLabel("Invoice quantity — E2E-QO Widget");
  const serviceQuantity = dialog.getByLabel("Invoice quantity — E2E-QO Service");
  const draftButton = dialog.getByRole("button", { name: "Draft invoice", exact: true });
  await widgetQuantity.fill("3");
  await serviceQuantity.fill("");
  await draftButton.click();
  await expect.poll(() => invoiceAttempts.length).toBe(1);
  await expect(draftButton).toBeEnabled();
  expect(invoiceAttempts[0]!.key).toBeTruthy();
  expect(invoiceAttempts[0]!.body).toMatchObject({
    fiscalPeriodId: period.id,
    lines: [{ lineNumber: 1, quantity: "3" }],
  });
  await expect(widgetRow.locator("td").nth(3)).toHaveText("0.000000");

  // Resending the unchanged form reuses the same Idempotency-Key and the
  // draft lands: the invoiced column moves and the invoice is listed.
  await draftButton.click();
  await expect(page.getByRole("status").filter({ hasText: "A sales invoice draft was created from the order" })).toBeVisible();
  await expect(dialog.getByText(/SINV-2026-0001 · Draft/u)).toBeVisible();
  expect(invoiceAttempts).toHaveLength(2);
  expect(invoiceAttempts[1]!.key).toBe(invoiceAttempts[0]!.key);
  expect(invoiceAttempts[1]!.body).toEqual(invoiceAttempts[0]!.body);
  await expect(widgetRow.locator("td").nth(3)).toHaveText("3.000000");

  // Seven widgets remain open; asking for eight is refused with the
  // translated INVOICE_EXCEEDS_ORDER message.
  await widgetQuantity.fill("8");
  await serviceQuantity.fill("");
  await draftButton.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "The invoiced quantity exceeds the order quantity." }),
  ).toBeVisible();
  await expect(page.getByText("Could not complete the action on the quotation or sales order.")).toHaveCount(0);
  await expect(widgetRow.locator("td").nth(3)).toHaveText("3.000000");

  // The expired quotation shows the expiry notice and no confirm button.
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
  const expiredRow = page.locator("tbody tr").filter({ hasText: "QT-000062" });
  await expect(expiredRow).toContainText("Expired");
  await expiredRow.getByRole("button", { name: "Open", exact: true }).click();
  await expect(dialog.getByText("This quotation has expired and cannot be confirmed.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Confirm as order", exact: true })).toHaveCount(0);
});
