import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * POS cash drawer shift (issue #302): prepare the cashier session, open a
 * shift with a starting float, watch its live Z figures, close it with a
 * counted amount short of expected, and read the frozen Z report in the
 * history. The API is mocked with state only inside this test; bodies
 * follow PosShift / PosShiftOpenRequest / PosShiftCloseRequest and the
 * POS context schemas, every POS response carrying posContext. No sale is
 * checked out. tests/visual/pos-session-wizard.spec.ts covers the wizard
 * itself; no tests/e2e spec covered /pos/shifts before this file.
 */
const permissions = [
  "pos.view", "pos.checkout", "pos.shifts",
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

test("opens a POS shift, closes it short with a note, and shows the frozen Z report", async ({ page }) => {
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

  type Shift = Record<string, unknown> & { status: string };
  let shift: Shift | null = null;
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
      if (path === "/pos/sales" && method === "GET") return pos({ data: [], meta: listMeta(0) });
      if (path === "/pos/shift-summary" && method === "GET") {
        const figures = { shiftsCount: 0, salesCount: 0, salesTotal: "0.0000", returnsCount: 0, refundsTotal: "0.0000", netTotal: "0.0000", variance: "0.0000" };
        return pos({ from: url.searchParams.get("from"), to: url.searchParams.get("to"), data: [], total: figures });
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
      if (path === "/pos/shifts" && method === "GET") {
        const wanted = url.searchParams.get("status");
        const data = shift && shift.status === wanted ? [shift] : [];
        return pos({ data, meta: listMeta(data.length) });
      }
      if (path === "/pos/shifts" && method === "POST") {
        shift = {
          id: "900", status: "OPEN",
          cashBankAccount: references.cashBankAccountId, terminal: null,
          openedBy: { id: "1", displayName: "E2E User" }, openedAt: `${today}T08:00:00.000Z`,
          openingFloat: body.openingFloat, closedBy: null, closedAt: null,
          salesCount: 2, salesTotal: "350.0000", returnsCount: 1, refundsTotal: "50.0000",
          expectedCash: "500.0000", countedCash: null, variance: null, closingNote: null,
          varianceJournal: null, version: 1,
        };
        return pos(shift, 201);
      }
      if (path === "/pos/shifts/900/close" && method === "POST" && shift) {
        shift = {
          ...shift, status: "CLOSED",
          closedBy: { id: "1", displayName: "E2E User" }, closedAt: `${today}T20:00:00.000Z`,
          countedCash: body.countedCash, variance: "-5.0000", closingNote: body.closingNote,
          varianceJournal: { documentId: "901", documentNumber: "MJ-E2E-121", documentDate: today, status: "POSTED" },
          version: 2,
        };
        return pos(shift);
      }
      return false;
    },
  });

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  // 1. Prepare and review the cashier session (the drawer comes from it).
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

  // 2. Open the shift with a 200 float; the live Z figures appear. The shift
  // panel lives in the secondary drawer, closed by default.
  await page.getByRole("button", { name: "History, shift and returns", exact: true }).click();
  const panel = page.locator(".pos-shift-panel");
  await panel.locator("summary").first().click();
  await expect(panel.getByText("No shift is open on this drawer.")).toBeVisible();
  await panel.getByLabel("Starting float").fill("200");
  await panel.getByRole("button", { name: "Open shift", exact: true }).click();

  await expect(panel).toContainText("Cash sales");
  await expect(panel).toContainText("350.0000");
  await expect(panel).toContainText("Refunds paid");
  await expect(panel).toContainText("50.0000");
  await expect(panel).toContainText("Expected cash");
  await expect(panel).toContainText("500.0000");
  expect(writes).toHaveLength(1);
  expect(writes[0]!.path).toBe("/pos/shifts");
  expect(writes[0]!.key).toBeTruthy();
  expect(writes[0]!.body).toEqual({ cashBankAccountId: "102", openingFloat: "200.0000" });

  // 3. Close counted 5 short, with the reason the variance requires.
  await panel.getByLabel("Counted cash").fill("495");
  await panel.getByLabel("Closing note").fill("E2E-POS five short at count");
  await panel.getByRole("button", { name: "Close shift", exact: true }).click();

  const zReport = panel.locator("section[aria-labelledby='pos-shift-z']");
  await expect(zReport.getByRole("heading", { name: "Z report of the closed shift" })).toBeVisible();
  await expect(zReport).toContainText("495.0000");
  await expect(zReport).toContainText("-5.0000");
  await expect(zReport).toContainText("E2E-POS five short at count");
  await expect(zReport).toContainText("MJ-E2E-121");
  await expect(panel.getByText("No shift is open on this drawer.")).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]!.path).toBe("/pos/shifts/900/close");
  expect(writes[1]!.key).toBeTruthy();
  expect(writes[1]!.body).toEqual({ countedCash: "495.0000", closingNote: "E2E-POS five short at count" });

  // 4. The frozen Z report is also in the drawer's shift history, and no
  //    checkout was ever sent.
  const history = panel.locator(".pos-shift-history");
  await history.locator("summary").click();
  const historyRow = history.locator("tbody tr").first();
  await expect(historyRow).toContainText("500.0000");
  await expect(historyRow).toContainText("495.0000");
  await expect(historyRow).toContainText("-5.0000");
  await historyRow.getByRole("button", { name: "View", exact: true }).click();
  await expect(history.locator("section[aria-label='Z report of the closed shift']")).toContainText("MJ-E2E-121");
  expect(writes.map((write) => `${write.method} ${write.path}`)).toEqual([
    "POST /pos/shifts",
    "POST /pos/shifts/900/close",
  ]);
});
