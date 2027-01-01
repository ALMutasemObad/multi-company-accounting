import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * POS cash return (issues #303 and #377). The API is mocked with state
 * only inside this test; bodies follow PosSale / PosSaleDetail /
 * PosReturnRequest / PosReturnResult and the POS context schemas, every
 * POS response carrying posContext, and the mock implements the full
 * return contract. This spec originally characterised the nested-form
 * defect (the return panel's <form> inside the checkout <form> made
 * submitting reload the page and send nothing); #377 moved the panel
 * out of the checkout form, so step 3 now proves the success flow:
 * exactly one POST /pos/sales/{id}/returns and the reviewed cashier
 * session surviving it.
 */
const permissions = [
  "pos.view", "pos.checkout", "pos.returns",
  "warehouses.view", "cash_bank_accounts.view", "currencies.view", "customers.view", "sales_catalog.view",
];
const posContext = { userId: "1", companyId: "1" };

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

test("POS return submits once and keeps the reviewed cashier session", async ({ page }) => {
  const now = new Date();
  const today = companyDay(now);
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

  const sale = {
    id: "700",
    completedAt: `${today}T10:00:00.000Z`,
    completedBy: { id: "1", displayName: "E2E User" },
    invoice: {
      id: "701", documentNumber: "SI-E2E-122", status: "POSTED",
      documentDate: today, customerName: "E2E-POS Walk-in",
      total: "150.0000", baseTotal: "150.0000",
    },
    receipt: { id: "702", documentNumber: "RC-E2E-122", status: "POSTED" },
  };
  const lines = [
    {
      lineNumber: 1, description: "E2E-POS Mineral water", quantity: "2.000000",
      unitPrice: "50.0000", discountAmount: "0.0000", taxAmount: "0.0000",
      totalAmount: "100.0000", returnedQuantity: "0.000000",
    },
    {
      lineNumber: 2, description: "E2E-POS Dates box", quantity: "1.000000",
      unitPrice: "50.0000", discountAmount: "0.0000", taxAmount: "0.0000",
      totalAmount: "50.0000", returnedQuantity: "0.000000",
    },
  ];
  const returns: Array<Record<string, unknown>> = [];
  const writes: Array<{ path: string; method: string; body: Record<string, unknown>; key: string | undefined }> = [];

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
      if (optionsMatch) return pos({ data: [{ ...reference(optionsMatch[1]!), isAvailable: true }], meta: { page: 1, pageSize: Number(url.searchParams.get("pageSize") ?? 20), total: 1, totalPages: 1 } });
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
      if (path === "/pos/sales" && method === "GET") return pos({ data: [sale], meta: listMeta(1) });
      if (path === "/pos/sales/700" && method === "GET") return pos({ ...sale, lines, returns });
      if (path === "/pos/sales/700/returns" && method === "POST") {
        const returned = (body.lines as Array<{ sourceLineNumber: number; quantity: string }>)[0]!;
        lines[0]!.returnedQuantity = returned.quantity;
        returns.push({
          id: "710", completedAt: `${today}T11:00:00.000Z`, reason: body.reason,
          creditNote: { id: "711", documentNumber: "CN-E2E-122", status: "POSTED", total: "50.0000" },
          refund: { id: "712", documentNumber: "RF-E2E-122", status: "POSTED", amount: "50.0000" },
        });
        return pos({
          id: "710", posSaleId: "700", completedAt: `${today}T11:00:00.000Z`,
          creditNote: {
            id: "711", documentNumber: "CN-E2E-122", status: "POSTED",
            total: "50.0000", generatedJournalEntryIds: ["721"],
          },
          refund: {
            id: "712", documentNumber: "RF-E2E-122", status: "POSTED",
            amount: "50.0000", generatedJournalEntryIds: ["722"],
          },
        }, 201);
      }
      return false;
    },
  });

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  // 1. Prepare and review the cashier session: the return pays out of its
  //    drawer, on its date, in its fiscal period.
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

  // 2. Open the sale from recent history (in the secondary drawer) and fill a valid partial return.
  await page.getByRole("button", { name: "History, shift and returns", exact: true }).click();
  const history = page.locator(".pos-experience-history");
  await history.locator("summary").click();
  const saleRow = history.locator("tbody tr").filter({ hasText: "SI-E2E-122" });
  await expect(saleRow).toContainText("RC-E2E-122");
  await saleRow.getByRole("button", { name: "Return", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Cash return" });
  await expect(dialog).toContainText("SI-E2E-122");
  await expect(dialog).toContainText("E2E-POS Mineral water");
  await dialog.getByLabel("Return quantity — E2E-POS Mineral water").fill("1");
  await dialog.getByLabel("Return reason").fill("E2E-POS customer changed mind");

  // 3. Submit: exactly one return POST with the reviewed session context,
  //    no page reload, and the session stays reviewed afterwards.
  await dialog.getByRole("button", { name: "Complete return", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Return completed: credit note CN-E2E-122 and refund RF-E2E-122.")).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    path: "/pos/sales/700/returns",
    method: "POST",
    body: {
      fiscalPeriodId: "1001", documentDate: today,
      cashBankAccountId: "102", paymentMethodId: "103",
      referenceNumber: null, reason: "E2E-POS customer changed mind",
      lines: [{ sourceLineNumber: 1, quantity: "1.000000" }],
    },
  });
  expect(writes[0]!.key).toBeTruthy();
  await expect(page.getByRole("dialog", { name: "Prepare sale session" })).toBeHidden();
  await expect(page.getByLabel("Sale session summary")).toContainText("Session is ready to sell");

  // 4. Reopening the sale shows the posted return in its history.
  await saleRow.getByRole("button", { name: "Return", exact: true }).click();
  await expect(dialog).toContainText("CN-E2E-122");
  await expect(dialog).toContainText("RF-E2E-122");
  await expect(dialog.locator("tbody tr").first()).toContainText("1.000000");

});
