import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api, type MockHandler } from "./wave4-api-mock.js";

/**
 * ADR-092 purchase requests through the real UI with a mocked API whose
 * state lives only in this test. The maker creates a two-line request and
 * sends it for approval; approving their own request is refused with the
 * translated MAKER_CHECKER_VIOLATION message, an independent checker in a
 * separate session approves it, and the approved request converts to one
 * draft purchase order carrying the request's lines. Unknown GETs fall
 * through to the wave-4 shell, which answers { data: [] }.
 */
const maker = { id: "11", displayName: "E2E-PRQ Maker" };
const checker = { id: "12", displayName: "E2E-PRQ Checker" };
const supplier = { id: "41", payableAccountId: "61", code: "E2E-PRQ-SUP", nameAr: "مورد طلب الشراء", nameEn: "E2E-PRQ Supplier", phone: null, email: null, taxNumberMasked: null, isActive: true, addresses: [] };
const account = { id: "44", code: "E2E-PRQ-ACC", nameAr: "حساب طلب الشراء", nameEn: "E2E-PRQ Expense account", allowsPosting: true, isActive: true };
const currency = { id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true };
const publicId = "e2e-prq-public-1";

// Every reference pick happens inside a dialog; scope the combobox there so
// same-named filters behind the dialog never match.
async function pickReference(page: Page, label: string, optionName: string) {
  await page.getByRole("dialog").getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
}

test("creates a two-line purchase request, refuses the maker's own approval, approves as a checker, and converts to a draft purchase order (ADR-092)", async ({ page, browser, baseURL }) => {
  type RequestStatus = "DRAFT" | "AWAITING_APPROVAL" | "APPROVED" | "ORDERED";
  let created = false;
  let status: RequestStatus = "DRAFT";
  let version = 1;
  let approvalStatus: "PENDING" | "APPROVED" | null = null;
  let orderCreated = false;
  let createBody: Record<string, unknown> | null = null;
  let submitBody: Record<string, unknown> | null = null;
  let submitKey: string | null = null;
  let orderBody: Record<string, unknown> | null = null;
  let orderKey: string | null = null;
  const approveAttempts: Array<{ actorId: string; body: Record<string, unknown>; key: string | null }> = [];

  const lines = [
    { lineNumber: 1, inventoryItemId: null, description: "E2E-PRQ Paper", quantity: "10.000000", estimatedUnitPrice: "50.0000", estimatedAmount: "500.0000", costCenterId: null },
    { lineNumber: 2, inventoryItemId: null, description: "E2E-PRQ Ink", quantity: "4.000000", estimatedUnitPrice: "25.0000", estimatedAmount: "100.0000", costCenterId: null },
  ];

  const request = () => ({
    id: "71",
    publicId,
    code: "PRQ-000001",
    status,
    requestDate: "2026-12-22",
    neededBy: "2026-12-29",
    warehouse: null,
    suggestedSupplier: { id: supplier.id, code: supplier.code, nameAr: supplier.nameAr },
    purpose: "E2E-PRQ office supplies",
    estimatedTotal: "600.0000",
    requestedBy: maker,
    approvedBy: status === "APPROVED" || status === "ORDERED" ? checker : null,
    lastRejectionReason: null,
    purchaseOrder: orderCreated ? { id: "72", code: "PO-000001", status: "DRAFT" } : null,
    cancelReason: null,
    version,
    lines,
  });

  const approval = () => ({
    id: "81",
    subjectType: "PURCHASE_REQUEST",
    subjectId: publicId,
    subjectVersion: 2,
    subjectSnapshotHashSha256: "b".repeat(64),
    status: approvalStatus,
    makerCheckerRequired: true,
    requestedBy: maker,
    decision: approvalStatus === "APPROVED"
      ? { type: "APPROVE", actor: checker, reason: null, decidedAt: "2026-12-22T09:10:00.000Z" }
      : null,
    version: approvalStatus === "APPROVED" ? 1 : 0,
    createdAt: "2026-12-22T09:00:00.000Z",
    updatedAt: "2026-12-22T09:00:00.000Z",
  });

  const order = () => ({
    id: "72",
    code: "PO-000001",
    status: "DRAFT",
    supplierName: supplier.nameEn,
    currency: { id: currency.id, code: currency.code },
    orderDate: "2026-12-23",
    expectedDate: null,
    total: "600.0000",
    notes: null,
    cancelReason: null,
    version: 0,
    lines: lines.map((line) => ({
      lineNumber: line.lineNumber,
      inventoryItemId: null,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.estimatedUnitPrice,
      discountAmount: "0.0000",
      netAmount: line.estimatedAmount,
      invoicedQuantity: "0.000000",
      receivedQuantity: "0.000000",
    })),
    invoices: [],
    receipts: [],
  });

  const handlerFor = (actor: { id: string; displayName: string }): MockHandler => async (mockRequest, respond) => {
    const { path, method, url, body, headers } = mockRequest;
    if (path === "/currencies" && method === "GET") { await respond.json({ data: [currency] }); return true; }
    if (path === "/suppliers" && method === "GET") { await respond.json({ data: [supplier], meta: listMeta(1) }); return true; }
    if (path === "/accounts" && method === "GET") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
    if (path === "/purchase-requests" && method === "GET") {
      const data = created ? [request()] : [];
      await respond.json({ data, meta: listMeta(data.length) });
      return true;
    }
    if (path === "/purchase-requests" && method === "POST") {
      createBody = body;
      created = true;
      await respond.json(request(), 201);
      return true;
    }
    if (path === "/purchase-requests/71" && method === "GET") { await respond.json(request()); return true; }
    if (path === "/approval-requests" && method === "POST") {
      submitBody = body;
      submitKey = headers["idempotency-key"] ?? null;
      status = "AWAITING_APPROVAL";
      version = 2;
      approvalStatus = "PENDING";
      await respond.json(approval(), 201);
      return true;
    }
    if (path === "/approval-requests/counts" && method === "GET") {
      await respond.json({
        counts: {
          PENDING: approvalStatus === "PENDING" ? 1 : 0,
          APPROVED: approvalStatus === "APPROVED" ? 1 : 0,
          REJECTED: 0,
          CANCELLED: 0,
        },
        total: approvalStatus ? 1 : 0,
      });
      return true;
    }
    if (path === "/approval-requests" && method === "GET") {
      const wanted = url.searchParams.get("status");
      const rows = approvalStatus && (!wanted || wanted === approvalStatus) ? [approval()] : [];
      await respond.json({ data: rows, meta: listMeta(rows.length) });
      return true;
    }
    if (path === "/approval-requests/81/approve" && method === "POST") {
      approveAttempts.push({ actorId: actor.id, body, key: headers["idempotency-key"] ?? null });
      // ADR-092 maker-checker: the requester can never approve their own
      // request, with the API's real rejection shape.
      if (actor.id === maker.id) {
        await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "MAKER_CHECKER_VIOLATION" }, 422);
        return true;
      }
      approvalStatus = "APPROVED";
      status = "APPROVED";
      version = 3;
      await respond.json(approval());
      return true;
    }
    if (path === "/purchase-requests/71/purchase-order" && method === "POST") {
      orderBody = body;
      orderKey = headers["idempotency-key"] ?? null;
      orderCreated = true;
      status = "ORDERED";
      version = 4;
      await respond.json({ purchaseOrderId: "72", request: request() }, 201);
      return true;
    }
    if (path === "/purchase-orders" && method === "GET") {
      const data = orderCreated ? [order()] : [];
      await respond.json({ data, meta: listMeta(data.length) });
      return true;
    }
    if (path === "/purchase-orders/72" && method === "GET") { await respond.json(order()); return true; }
    return false;
  };

  await mockWave4Api(page, {
    permissions: [
      "purchase_invoices.view",
      "purchase_requests.view",
      "purchase_requests.manage",
      "purchase_orders.view",
      "purchase_orders.manage",
      "approvals.view",
      "approvals.decide",
      "suppliers.view",
      "accounts.view",
      "currencies.view",
      "fiscal_periods.view",
      "warehouses.view",
      "inventory_catalog.view",
    ],
    modules: ["CORE_ACCOUNTING", "PURCHASES", "APPROVALS"],
    user: maker,
    handler: handlerFor(maker),
  });
  page.on("dialog", (dialog) => void dialog.accept());

  // The maker creates a two-line request with a suggested supplier.
  await page.goto("/#purchases");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Purchase invoices" })).toBeVisible();
  await page.getByRole("tab", { name: "Purchase requests", exact: true }).click();
  await expect(page.getByText("No purchase requests yet.")).toBeVisible();
  await page.getByRole("button", { name: "New purchase request" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Request date", { exact: true }).fill("2026-12-22");
  await dialog.getByLabel("Needed by", { exact: true }).fill("2026-12-29");
  await pickReference(page, "Suggested supplier", "E2E-PRQ-SUP — E2E-PRQ Supplier");
  await dialog.getByLabel("Purpose", { exact: true }).fill("E2E-PRQ office supplies");
  const firstLine = dialog.locator(".invoice-line-editor").nth(0);
  await firstLine.getByLabel("Description", { exact: true }).fill("E2E-PRQ Paper");
  await firstLine.getByLabel("Quantity", { exact: true }).fill("10");
  await firstLine.getByLabel("Estimated unit price", { exact: true }).fill("50");
  await dialog.getByRole("button", { name: "Add line" }).click();
  const secondLine = dialog.locator(".invoice-line-editor").nth(1);
  await secondLine.getByLabel("Description", { exact: true }).fill("E2E-PRQ Ink");
  await secondLine.getByLabel("Quantity", { exact: true }).fill("4");
  await secondLine.getByLabel("Estimated unit price", { exact: true }).fill("25");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  // Saving opens the draft's details with both lines and the estimate.
  await expect(dialog.getByRole("heading", { name: "PRQ-000001 — Draft" })).toBeVisible();
  await expect(dialog.locator("tbody tr").filter({ hasText: "E2E-PRQ Paper" })).toContainText("500.00");
  await expect(dialog.locator("tbody tr").filter({ hasText: "E2E-PRQ Ink" })).toContainText("100.00");
  await expect(dialog).toContainText("600.00");
  expect(createBody).toEqual({
    requestDate: "2026-12-22",
    neededBy: "2026-12-29",
    warehouseId: null,
    suggestedSupplierId: supplier.id,
    purpose: "E2E-PRQ office supplies",
    lines: [
      { inventoryItemId: null, description: "E2E-PRQ Paper", quantity: "10", estimatedUnitPrice: "50" },
      { inventoryItemId: null, description: "E2E-PRQ Ink", quantity: "4", estimatedUnitPrice: "25" },
    ],
  });

  // Sending for approval moves it to the approvals inbox.
  await dialog.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The request was sent to the approvals inbox." })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "PRQ-000001 — Awaiting approval" })).toBeVisible();
  await expect(dialog.getByText("The request is waiting for someone else's decision in the approvals inbox.")).toBeVisible();
  expect(submitBody).toEqual({ subjectType: "PURCHASE_REQUEST", subjectId: publicId, subjectVersion: 1 });
  expect(submitKey).toBeTruthy();

  // The maker cannot approve their own request: the translated
  // MAKER_CHECKER_VIOLATION message shows and the request stays pending.
  await page.goto("/#approvals");
  await expect(page.getByRole("heading", { name: "Approval inbox" })).toBeVisible();
  // ADR-134: the status tabs carry the counts the mock reports.
  await expect(page.getByRole("tab", { name: "Pending decision: 1 requests" })).toBeVisible();
  const makerRow = page.getByRole("row").filter({ hasText: publicId });
  await expect(makerRow).toContainText("Purchase request");
  await expect(makerRow).toContainText(maker.displayName);
  await expect(makerRow).toContainText("Independent checker required");
  await makerRow.getByRole("button", { name: "Approve", exact: true }).click();
  // ADR-131: approving is asked in the app's own dialog.
  await page.getByRole("dialog", { name: "Approve this request" }).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("alert").filter({
    hasText: "Requesters cannot approve their own work; use an independent checker.",
  })).toBeVisible();
  await expect(makerRow).toContainText("Pending");
  expect(approveAttempts).toHaveLength(1);
  expect(approveAttempts[0]).toMatchObject({ actorId: maker.id, body: { version: 0 } });
  expect(approveAttempts[0]?.key).toBeTruthy();

  // A different user, in a separate session, approves it.
  const checkerContext = await browser.newContext({ baseURL });
  try {
    const checkerPage = await checkerContext.newPage();
    await mockWave4Api(checkerPage, {
      permissions: ["approvals.view", "approvals.decide"],
      modules: ["APPROVALS"],
      user: checker,
      handler: handlerFor(checker),
    });
    await checkerPage.goto("/#approvals");
    await expect(checkerPage.getByRole("heading", { name: "Approval inbox" })).toBeVisible();
    const checkerRow = checkerPage.getByRole("row").filter({ hasText: publicId });
    await expect(checkerRow).toContainText(maker.displayName);
    await checkerRow.getByRole("button", { name: "Approve", exact: true }).click();
    await checkerPage.getByRole("dialog", { name: "Approve this request" }).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(checkerPage.getByRole("status").filter({
      hasText: "The request was approved and the checker decision was recorded.",
    })).toBeVisible();
    await expect(checkerPage.getByText("No requests in this status")).toBeVisible();
    await expect(checkerPage.getByRole("tab", { name: "Pending decision: 0 requests" })).toBeVisible();
    await expect(checkerPage.getByRole("tab", { name: "Approved: 1 requests" })).toBeVisible();
  } finally {
    await checkerContext.close();
  }
  expect(approveAttempts).toHaveLength(2);
  expect(approveAttempts[1]).toMatchObject({ actorId: checker.id, body: { version: 0 } });
  expect(approveAttempts[1]?.key).toBeTruthy();

  // Back with the maker, the approved request converts to a draft order:
  // the suggested supplier and estimated prices are prefilled, each line
  // still needs its debit account.
  await page.goto("/#purchases");
  await expect(page.getByRole("heading", { name: "Purchase invoices" })).toBeVisible();
  await page.getByRole("tab", { name: "Purchase requests", exact: true }).click();
  const requestRow = page.locator(".purchase-requests-panel tbody tr").filter({ hasText: "PRQ-000001" });
  await expect(requestRow).toContainText("Approved");
  await requestRow.getByRole("button", { name: "Open", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "PRQ-000001 — Approved" })).toBeVisible();
  await expect(dialog).toContainText(`Approved by: ${checker.displayName}`);
  await expect(dialog.getByRole("combobox", { name: "Supplier", exact: true })).toHaveValue(/E2E-PRQ-SUP/u);
  await dialog.getByLabel("Order date", { exact: true }).fill("2026-12-23");
  for (const [index, price] of ["50.0000", "25.0000"].entries()) {
    const lineFieldset = dialog.locator("fieldset").nth(index);
    await expect(lineFieldset.getByLabel("Unit price", { exact: true })).toHaveValue(price);
    await lineFieldset.getByRole("combobox", { name: "Debit account", exact: true }).click();
    await page.getByRole("option", { name: "E2E-PRQ-ACC — E2E-PRQ Expense account", exact: true }).click();
  }
  await dialog.getByRole("button", { name: "Convert to purchase order", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: "A draft purchase order was created from the request." })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "PRQ-000001 — Ordered" })).toBeVisible();
  await expect(dialog).toContainText("Purchase order: PO-000001");
  expect(orderBody).toEqual({
    version: 3,
    supplierId: supplier.id,
    currencyId: currency.id,
    orderDate: "2026-12-23",
    lines: [
      { lineNumber: 1, unitPrice: "50.0000", discountAmount: "0", debitAccountId: account.id },
      { lineNumber: 2, unitPrice: "25.0000", discountAmount: "0", debitAccountId: account.id },
    ],
  });
  expect(orderKey).toBeTruthy();

  // The draft order itself carries both request lines at their quantities
  // and prices.
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
  await page.getByRole("tab", { name: "Purchase orders", exact: true }).click();
  const orderRow = page.locator(".purchase-orders-panel tbody tr").filter({ hasText: "PO-000001" });
  await expect(orderRow).toContainText("Draft");
  await expect(orderRow).toContainText("600.00");
  await orderRow.getByRole("button", { name: "Open", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "PO-000001 — E2E-PRQ Supplier" })).toBeVisible();
  await expect(dialog.getByText(/Draft ·/u)).toBeVisible();
  const paperRow = dialog.locator("tbody tr").filter({ hasText: "E2E-PRQ Paper" });
  await expect(paperRow).toContainText("10.000000");
  await expect(paperRow).toContainText("50.00");
  await expect(paperRow).toContainText("500.00");
  const inkRow = dialog.locator("tbody tr").filter({ hasText: "E2E-PRQ Ink" });
  await expect(inkRow).toContainText("4.000000");
  await expect(inkRow).toContainText("25.00");
  await expect(inkRow).toContainText("100.00");
});
