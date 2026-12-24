import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-080 delivery notes on a confirmed sales order, through the real UI
 * with a mocked API whose state lives only in this test. The mock order
 * carries every field of the SalesOrder contract (deliveries and each
 * line's deliveredQuantity included), and the mock derives the delivered
 * quantities from the non-cancelled notes, like the server does. A note
 * records what was handed to the customer; it moves no stock and posts
 * nothing, so the only writes are the delivery commands themselves.
 */
const permissions = ["sales_invoices.view", "sales_orders.view", "sales_orders.deliver"];

type DeliveryLine = { lineNumber: number; quantity: string };
type Delivery = {
  id: string;
  code: string;
  status: "DELIVERED" | "CANCELLED";
  deliveryDate: string;
  receivedBy: string | null;
  notes: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  version: number;
  createdAt: string;
  lines: DeliveryLine[];
};

const orderLines = [
  { lineNumber: 1, description: "E2E-DN-Widget", quantity: 10, unitPrice: "100.0000" },
  { lineNumber: 2, description: "E2E-DN-Service", quantity: 4, unitPrice: "50.0000" },
];

test("records partial delivery notes idempotently, surfaces the translated excess error, and cancels back to zero (ADR-080)", async ({ page }) => {
  const deliveries: Delivery[] = [];
  const attempts: Array<{ key: string | undefined; body: Record<string, unknown> }> = [];
  const cancels: Array<{ deliveryId: string; body: Record<string, unknown> }> = [];
  let failNextDelivery = true;

  const deliveredFor = (lineNumber: number) =>
    deliveries
      .filter((delivery) => delivery.status === "DELIVERED")
      .flatMap((delivery) => delivery.lines)
      .filter((line) => line.lineNumber === lineNumber)
      .reduce((sum, line) => sum + Number(line.quantity), 0);

  const order = () => ({
    id: "61",
    quotationCode: "QT-000061",
    orderCode: "SO-000061",
    status: "CONFIRMED",
    customerId: "9",
    customerName: "E2E-DN Customer",
    warehouse: null,
    currency: { id: "1", code: "SAR" },
    quotationDate: "2026-12-01",
    validUntil: null,
    total: "1200.0000",
    notes: null,
    sentAt: "2026-12-01T08:00:00.000Z",
    confirmedAt: "2026-12-02T08:00:00.000Z",
    closedAt: null,
    cancelledAt: null,
    cancelReason: null,
    version: 2,
    lines: orderLines.map((line) => ({
      lineNumber: line.lineNumber,
      inventoryItemId: null,
      description: line.description,
      quantity: line.quantity.toFixed(6),
      unitPrice: line.unitPrice,
      discountAmount: "0.0000",
      netAmount: (line.quantity * Number(line.unitPrice)).toFixed(4),
      revenueAccountId: "31",
      costCenterId: null,
      taxRateId: null,
      invoicedQuantity: "0.000000",
      deliveredQuantity: deliveredFor(line.lineNumber).toFixed(6),
    })),
    invoices: [],
    deliveries,
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/sales-orders" && method === "GET") {
        await respond.json({ data: [order()], meta: listMeta(1) });
        return true;
      }
      if (path === "/sales-orders/61/deliveries" && method === "POST") {
        const lines = (body.lines as DeliveryLine[] | undefined) ?? [];
        const exceeds = lines.some((line) => {
          const ordered = orderLines.find((candidate) => candidate.lineNumber === line.lineNumber);
          return !ordered || deliveredFor(line.lineNumber) + Number(line.quantity) > ordered.quantity;
        });
        if (exceeds) {
          await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "DELIVERY_EXCEEDS_ORDER" }, 422);
          return true;
        }
        const delivery: Delivery = {
          id: String(71 + deliveries.length),
          code: `DN-${String(deliveries.length + 1).padStart(6, "0")}`,
          status: "DELIVERED",
          deliveryDate: String(body.deliveryDate),
          receivedBy: (body.receivedBy as string | null) ?? null,
          notes: (body.notes as string | null) ?? null,
          cancelledAt: null,
          cancelReason: null,
          version: 1,
          createdAt: "2026-12-20T08:00:00.000Z",
          lines: lines.map((line) => ({ lineNumber: line.lineNumber, quantity: Number(line.quantity).toFixed(6) })),
        };
        deliveries.push(delivery);
        await respond.json({ salesDeliveryId: delivery.id, order: order() }, 201);
        return true;
      }
      const cancelMatch = /^\/sales-orders\/61\/deliveries\/(\d+)\/cancel$/u.exec(path);
      if (cancelMatch && method === "POST") {
        cancels.push({ deliveryId: cancelMatch[1]!, body });
        const delivery = deliveries.find((candidate) => candidate.id === cancelMatch[1]);
        if (delivery) {
          delivery.status = "CANCELLED";
          delivery.cancelledAt = "2026-12-20T09:00:00.000Z";
          delivery.cancelReason = String(body.reason);
          delivery.version += 1;
        }
        await respond.json(order());
        return true;
      }
      return false;
    },
  });

  // The wave-4 shell cannot drop a request, so the network failure is
  // injected in front of it: the first delivery attempt is aborted after
  // its Idempotency-Key is captured, later attempts fall through to the mock.
  await page.route("**/api/v1/sales-orders/61/deliveries", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    attempts.push({
      key: request.headers()["idempotency-key"],
      body: (request.postDataJSON() as Record<string, unknown> | null) ?? {},
    });
    if (failNextDelivery) {
      failNextDelivery = false;
      return route.abort("failed");
    }
    return route.fallback();
  });

  // ADR-131: cancelling a note is asked in the in-app dialog; a native browser dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/#sales");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Quotations and sales orders", exact: true }).click();
  const orderRow = page.locator("tbody tr").filter({ hasText: "SO-000061" });
  await expect(orderRow).toContainText("Confirmed order");
  await orderRow.getByRole("button", { name: "Open", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Delivery notes" })).toBeVisible();
  const widgetRow = dialog.locator("tbody tr").filter({ hasText: "E2E-DN-Widget" });
  const serviceRow = dialog.locator("tbody tr").filter({ hasText: "E2E-DN-Service" });
  await expect(widgetRow.locator("td").nth(4)).toHaveText("0.000000");
  const widgetQuantity = dialog.getByLabel("Quantity delivered — E2E-DN-Widget");
  const serviceQuantity = dialog.getByLabel("Quantity delivered — E2E-DN-Service");
  const recordButton = dialog.getByRole("button", { name: "Record a delivery note", exact: true });

  // Partial delivery of the first line only; the first send dies on the
  // network, so nothing is recorded yet.
  await widgetQuantity.fill("3");
  await serviceQuantity.fill("");
  await dialog.getByLabel("Received by").fill("E2E-DN Receiver");
  await recordButton.click();
  await expect.poll(() => attempts.length).toBe(1);
  await expect(recordButton).toBeEnabled();
  expect(attempts[0]!.key).toBeTruthy();
  expect(attempts[0]!.body).toMatchObject({
    receivedBy: "E2E-DN Receiver",
    lines: [{ lineNumber: 1, quantity: "3" }],
  });
  await expect(dialog.getByText(/DN-\d/u)).toHaveCount(0);

  // Resending the unchanged form reuses the same Idempotency-Key and the
  // note lands: the delivered column moves and the DN- code is listed.
  await recordButton.click();
  await expect(dialog.getByText("DN-000001")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "The delivery note was recorded." })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]!.key).toBe(attempts[0]!.key);
  expect(attempts[1]!.body).toEqual(attempts[0]!.body);
  await expect(widgetRow.locator("td").nth(4)).toHaveText("3.000000");
  await expect(serviceRow.locator("td").nth(4)).toHaveText("0.000000");

  // Changing the data is a new attempt with a fresh key.
  await widgetQuantity.fill("2");
  await serviceQuantity.fill("");
  await recordButton.click();
  await expect(dialog.getByText("DN-000002")).toBeVisible();
  expect(attempts).toHaveLength(3);
  expect(attempts[2]!.key).toBeTruthy();
  expect(attempts[2]!.key).not.toBe(attempts[0]!.key);
  await expect(widgetRow.locator("td").nth(4)).toHaveText("5.000000");

  // Five widgets remain open; asking for six is refused with the translated
  // DELIVERY_EXCEEDS_ORDER message, not the generic sales-order error.
  await widgetQuantity.fill("6");
  await serviceQuantity.fill("");
  await recordButton.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "The delivered quantity exceeds what is left on the sales order." }),
  ).toBeVisible();
  await expect(page.getByText("Could not complete the action on the quotation or sales order.")).toHaveCount(0);
  await expect(widgetRow.locator("td").nth(4)).toHaveText("5.000000");

  // Cancelling both notes sends each note's version with the reason and
  // returns the delivered quantity to zero.
  await dialog.getByRole("button", { name: "Cancel note", exact: true }).first().click();
  const firstCancelQuestion = page.getByRole("dialog", { name: "Cancel document DN-000001" });
  await expect(firstCancelQuestion).toBeVisible();
  await firstCancelQuestion.getByLabel("Reason").fill("E2E-DN recorded by mistake");
  await firstCancelQuestion.getByRole("button", { name: "Cancel document", exact: true }).click();
  await expect(dialog.getByText("DN-000001")).toBeVisible();
  await expect.poll(() => cancels.length).toBe(1);
  await dialog.getByRole("button", { name: "Cancel note", exact: true }).first().click();
  const secondCancelQuestion = page.getByRole("dialog", { name: "Cancel document DN-000002" });
  await expect(secondCancelQuestion).toBeVisible();
  await secondCancelQuestion.getByLabel("Reason").fill("E2E-DN recorded by mistake");
  await secondCancelQuestion.getByRole("button", { name: "Cancel document", exact: true }).click();
  await expect.poll(() => cancels.length).toBe(2);
  expect(nativeDialogs).toEqual([]);
  expect(cancels).toEqual([
    { deliveryId: "71", body: { version: 1, reason: "E2E-DN recorded by mistake" } },
    { deliveryId: "72", body: { version: 1, reason: "E2E-DN recorded by mistake" } },
  ]);
  await expect(widgetRow.locator("td").nth(4)).toHaveText("0.000000");
  await expect(dialog.locator("li").filter({ hasText: "· Cancelled" })).toHaveCount(2);
});
