import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Retail receipt preview (issue #389): after a confirmed POS checkout, the
 * cashier opens the archived sales-receipt preview, survives an
 * archive-unavailable answer by retrying, reads the historical projection
 * at both paper widths, and closes it. A second sale without
 * sales_invoices.print never offers the preview. The API is mocked with
 * state only inside this test; bodies follow PosCheckoutHttpResult and
 * RetailReceiptPreviewResponse in packages/contracts/openapi.yaml with no
 * invented fields, every POS response carrying posContext. No tests/e2e
 * spec covered /sales-invoices/{id}/receipt-preview before this file.
 */
const posContext = { userId: "1", companyId: "1" };
const basePermissions = [
  "pos.view", "pos.checkout",
  "warehouses.view", "cash_bank_accounts.view", "currencies.view", "customers.view", "sales_catalog.view",
];

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

// The cashier screen dates documents in the company's local day, not UTC, so
// derive "today" and its month in the mocked company's timezone; a UTC date
// disagrees for the hours after company-local midnight.
const companyDay = (instant = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
    timeZone: e2eCompany.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const value = (type: "year" | "month" | "day") => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
};

async function chooseContextValue(page: Page, label: string) {
  const dialog = page.getByRole("dialog", { name: "Prepare sale session" });
  await dialog.getByRole("button", { name: `Change ${label}` }).click();
  const picker = dialog.getByRole("combobox", { name: label });
  await picker.click();
  await expect(picker).toHaveAttribute("aria-expanded", "true");
  await dialog.getByRole("listbox", { name: label }).getByRole("option").first().click();
}

type Sale = {
  writes: Array<{ path: string; method: string; body: Record<string, unknown>; key: string | undefined }>;
  previewRequests: Array<Record<string, string>>;
};

/**
 * Mocks the POS shell, completes one cash sale of a single catalog item,
 * and leaves the page on the confirmed result. `previewAttempts` answers
 * successive receipt-preview reads: "unavailable" is the documented 422
 * archive answer, "ready" the archived projection.
 */
async function completeSale(
  page: Page,
  permissions: readonly string[],
  previewAttempts: Array<"unavailable" | "ready">,
): Promise<Sale> {
  const today = companyDay();
  const [year, month] = today.split("-").map(Number) as [number, number];
  const periodStart = isoDay(new Date(Date.UTC(year, month - 1, 1)));
  const periodEnd = isoDay(new Date(Date.UTC(year, month, 0)));

  const references: Record<string, Record<string, unknown>> = {
    warehouseId: { id: "101", code: "WH-000001", nameAr: "المستودع الرئيسي", nameEn: "Main warehouse" },
    cashBankAccountId: { id: "102", code: "CB-000001", nameAr: "صندوق المبيعات", nameEn: "E2E-POS Sales cash" },
    paymentMethodId: { id: "103", code: "CASH", nameAr: "نقدي", nameEn: "Cash", requiresReference: false },
    currencyId: { id: "104", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", isBase: true },
  };
  const reference = (field: string): Record<string, unknown> & { id: string } => {
    const value = references[field]!;
    return { ...value, id: String(value.id), label: `${value.code} — ${value.nameEn}`, revision: "1" };
  };

  const writes: Sale["writes"] = [];
  const previewRequests: Sale["previewRequests"] = [];

  await mockWave4Api(page, {
    permissions,
    modules: ["POS", "INVENTORY", "TREASURY", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body, url, headers } = request;
      if (method !== "GET") writes.push({ path, method, body, key: headers["idempotency-key"] });
      const pos = async (payload: Record<string, unknown>, status = 200) => {
        await respond.json({ ...payload, posContext }, status);
        return true;
      };

      if (path === "/pos/context/identity") return pos({});
      if (path === "/pos/context/period") {
        return pos({
          documentDate: url.searchParams.get("documentDate"),
          status: "RESOLVED",
          period: { id: "1001", name: "E2E-POS period", startDate: periodStart, endDate: periodEnd, status: "OPEN", version: 0 },
        });
      }
      const optionsMatch = /^\/pos\/context\/options\/(\w+)$/u.exec(path);
      if (optionsMatch) {
        const data = [{ ...reference(optionsMatch[1]!), isAvailable: true }];
        return pos({ data, meta: { page: 1, pageSize: Number(url.searchParams.get("pageSize") ?? 20), total: 1, totalPages: 1 } });
      }
      const referenceMatch = /^\/pos\/context\/references\/(\w+)\/(\d+)$/u.exec(path);
      if (referenceMatch) {
        const value = reference(referenceMatch[1]!);
        return pos(value.id === referenceMatch[2] ? { status: "available", reference: value } : { status: "unavailable" });
      }
      if (path === "/pos/terminals" && method === "GET") {
        return pos({
          data: [{
            id: "105", code: "POS-000001", nameAr: "كاشير المدخل", nameEn: "Front till",
            branch: { id: "106", code: "BR-000001", nameAr: "الفرع الرئيسي", nameEn: "Head office" },
            warehouse: references.warehouseId, cashBankAccount: references.cashBankAccountId,
            isActive: true, version: 1,
          }],
        });
      }
      if (path === "/sales/catalog" && method === "GET") {
        const data = [{
          inventoryItemId: "201", code: "ITM-000001", nameAr: "مياه معدنية", nameEn: "E2E-POS Mineral water",
          description: null, isActive: true, image: null,
          unitOfMeasure: { id: "1", code: "EA", nameAr: "حبة", nameEn: "Each", decimalPlaces: 0, isActive: true },
          sellingProfile: { id: "301", unitPrice: "50.0000", currencyId: "104", currencyCode: "SAR", revenueAccountId: "401", taxRateId: null, isActive: true, version: 0 },
          isReady: true, readinessReason: null,
        }];
        return pos({ data, meta: { page: 1, pageSize: Number(url.searchParams.get("pageSize") ?? 24), total: 1, totalPages: 1 } });
      }
      if (path === "/customers" && method === "GET") {
        const data = [{
          id: "201", receivableAccountId: "301", code: "CUS-000001", nameAr: "عميل نقدي",
          nameEn: "E2E-POS Walk-in", phone: null, email: null, taxNumberMasked: null,
          isActive: true, addresses: [],
        }];
        return pos({ data, meta: listMeta(1) });
      }
      if ((path === "/warehouses" || path === "/cash-bank-accounts") && method === "GET") {
        await respond.json({ data: [{ id: "101" }], meta: listMeta(1) });
        return true;
      }
      if (path === "/pos/sales" && method === "GET") return pos({ data: [], meta: listMeta(0) });
      if (path === "/pos/checkouts" && method === "POST") {
        return pos({
          id: "700",
          completedAt: `${today}T10:00:00.000Z`,
          invoice: {
            id: "701", documentNumber: "SI-E2E-159", status: "POSTED",
            generatedJournalEntryIds: ["721"], customerName: "E2E-POS Walk-in",
            total: "50.0000", baseTotal: "50.0000",
          },
          receipt: {
            id: "702", documentNumber: "RC-E2E-159", status: "POSTED",
            generatedJournalEntryIds: ["722"],
          },
        }, 201);
      }
      if (path === "/sales-invoices/701/receipt-preview" && method === "GET") {
        previewRequests.push(headers);
        const attempt = previewAttempts[previewRequests.length - 1] ?? "ready";
        if (attempt === "unavailable") {
          await respond.json(
            { status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "ARCHIVE_NOT_AVAILABLE" },
            422,
          );
          return true;
        }
        await respond.json({
          source: {
            salesInvoiceId: "701", archiveId: "901",
            archiveHash: "a".repeat(64), archivedAt: `${today}T10:00:01.000Z`,
          },
          company: { id: "1", name: e2eCompany.name },
          document: {
            id: "801", type: "SALES_INVOICE", number: "SI-E2E-159",
            date: today, statusAtArchive: "POSTED",
          },
          invoice: {
            currencyCode: "SAR", subtotal: "50.0000", discountTotal: "0.0000",
            taxTotal: "0.0000", total: "50.0000",
            lines: [{
              number: 1, itemCode: "ITM-000001", itemName: "E2E-POS Mineral water",
              unitOfMeasureCode: "EA", description: "E2E-POS Mineral water",
              quantity: "1.000000", unitPrice: "50.0000", discount: "0.0000",
              taxRate: "0.0000", tax: "0.0000", total: "50.0000",
            }],
          },
          barcodeStatus: "NOT_CAPTURED_IN_V1",
          pdfFormat: "A4",
          posContext,
        });
        return true;
      }
      return false;
    },
  });

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  // Prepare and review the cashier session, as in pos-shift/pos-return.
  const wizard = page.getByRole("dialog", { name: "Prepare sale session" });
  await expect(wizard).toBeVisible();
  await chooseContextValue(page, "Warehouse");
  await chooseContextValue(page, "Cash account");
  await chooseContextValue(page, "Payment method");
  await chooseContextValue(page, "Currency");
  await wizard.getByRole("button", { name: /^2 Sale & payment details$/u }).click();
  await wizard.getByLabel("Description").fill("Walk-in sale");
  const customer = wizard.getByRole("combobox", { name: "Customer" });
  await customer.click();
  await wizard.getByRole("listbox", { name: "Customer" }).getByRole("option").first().click();
  await wizard.getByLabel("Exchange rate").fill("1");
  await wizard.getByRole("button", { name: /^3 Readiness review$/u }).click();
  await wizard.getByRole("button", { name: "Enable selling session" }).click();
  await expect(wizard).toBeHidden();

  // Add the catalog item and complete the sale exactly once.
  await page.locator(".pos-experience-product").filter({ hasText: "E2E-POS Mineral water" }).click();
  const checkout = page.getByRole("button", { name: "Complete sale and receipt", exact: true });
  await expect(checkout).toBeEnabled();
  await checkout.click();
  await expect(page.getByText("SI-E2E-159").first()).toBeVisible();
  expect(writes.map((write) => `${write.method} ${write.path}`)).toEqual(["POST /pos/checkouts"]);
  expect(writes[0]!.key).toBeTruthy();
  expect(writes[0]!.body).toMatchObject({
    fiscalPeriodId: "1001", documentDate: today, customerId: "201",
    warehouseId: "101", currencyId: "104", cashBankAccountId: "102", paymentMethodId: "103",
    lines: [{
      inventoryItemId: "201", quantity: "1.000000", unitPrice: "50.0000",
      discountAmount: "0.0000", revenueAccountId: "401",
    }],
  });

  return { writes, previewRequests };
}

test("previews the archived receipt after checkout, retrying an unavailable archive", async ({ page }) => {
  const sale = await completeSale(
    page,
    [...basePermissions, "sales_invoices.print"],
    ["unavailable", "ready", "ready"],
  );

  // The preview is offered only from the confirmed result and reads
  // nothing until the cashier asks for it.
  const output = page.locator(".retail-receipt-output");
  await expect(output).toBeVisible();
  await expect(output.getByRole("button", { name: "Print", exact: true })).toBeVisible();
  await expect(output.locator(".retail-receipt-paper")).toHaveCount(0);
  expect(sale.previewRequests).toHaveLength(0);

  // First read: the archive is unavailable, so the documented error and
  // its retry appear instead of a receipt.
  await output.getByRole("button", { name: "Full details", exact: true }).click();
  await expect(output.getByRole("alert")).toContainText("The archive preview is unavailable");
  await expect(output.locator(".retail-receipt-paper")).toHaveCount(0);
  expect(sale.previewRequests).toHaveLength(1);
  expect(sale.previewRequests[0]).toMatchObject({
    "x-pos-expected-user-id": "1",
    "x-pos-expected-company-id": "1",
  });

  // Retry: the historical projection renders exactly as archived.
  await output.getByRole("button", { name: "Read archive again", exact: true }).click();
  const paper = output.locator(".retail-receipt-paper");
  await expect(paper).toBeVisible();
  await expect(paper).toHaveAttribute("data-paper-width", "80");
  await expect(paper).toContainText(e2eCompany.name);
  await expect(paper).toContainText("Sales receipt · Preview only");
  await expect(paper).toContainText("SI-E2E-159");
  await expect(paper).toContainText("E2E-POS Mineral water");
  await expect(paper).toContainText("ITM-000001");
  await expect(paper).toContainText("50.0000 SAR");
  await expect(paper).toContainText("Historical invoice view at archive time");
  await expect(paper).toContainText("No barcode was captured in this historical snapshot");
  await expect(output).toContainText("58/80 mm are preview sizes only");
  expect(sale.previewRequests).toHaveLength(2);

  // The 58 mm width is a preview size only; the same projection reflows.
  await output.getByRole("combobox", { name: /Preview width/u }).selectOption("58");
  await expect(paper).toHaveAttribute("data-paper-width", "58");
  await expect(paper).toHaveAttribute("aria-label", "Sales receipt - Preview width: 58 mm");
  expect(sale.previewRequests).toHaveLength(2);

  // Closing hides the projection; reopening reads the archive afresh.
  await output.getByRole("button", { name: "Hide details", exact: true }).click();
  await expect(output.locator(".retail-receipt-paper")).toHaveCount(0);
  await output.getByRole("button", { name: "Full details", exact: true }).click();
  await expect(output.locator(".retail-receipt-paper")).toBeVisible();
  expect(sale.previewRequests).toHaveLength(3);

  // Previewing wrote nothing: the checkout remains the only write.
  expect(sale.writes.map((write) => `${write.method} ${write.path}`)).toEqual(["POST /pos/checkouts"]);
});

test("does not offer the receipt preview without sales_invoices.print", async ({ page }) => {
  const sale = await completeSale(page, basePermissions, ["ready"]);

  await expect(page.locator(".retail-receipt-output")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Full details", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Print", exact: true })).toHaveCount(0);
  expect(sale.previewRequests).toHaveLength(0);
});
