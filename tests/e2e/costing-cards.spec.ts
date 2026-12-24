import { expect, test } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// ADR-061: the costing calculator is a management estimate. Previewing saves
// nothing, saving keeps a cost card that reopens with its values, and neither
// creates a journal entry nor moves stock. The API is mocked; the UI is real.
const meta = (total: number) => ({ page: 1, pageSize: 20, total, totalPages: total ? 1 : 0 });
const permissions = ["costing.calculate", "costing.view", "costing.manage"];

type CalculationLine = { clientLineId: string; label: string; kind: string; layer: string; quantityPerOutput?: string; unitCost?: string };
type Calculation = {
  calculationVersion: string;
  objectKind: string;
  currencyCode: string;
  outputQuantity: string;
  outputUnitLabel: string;
  lines: CalculationLine[];
  pricing?: { method: string; rate: string; taxRate?: string };
};

// The mock derives its result from the submitted lines, like the engine does:
// direct cost is quantity x unit cost, and the suggested price applies the
// gross margin on the selling price.
function resultFor(calculation: Calculation) {
  const lines = calculation.lines.map((line) => {
    const amount = Number(line.quantityPerOutput ?? 0) * Number(line.unitCost ?? 0);
    return {
      clientLineId: line.clientLineId,
      label: line.label,
      kind: line.kind,
      layer: line.layer,
      amountPerOutput: amount.toFixed(4),
      totalAmount: (amount * Number(calculation.outputQuantity)).toFixed(4),
    };
  });
  const direct = lines.reduce((sum, line) => sum + Number(line.amountPerOutput), 0);
  const rate = Number(calculation.pricing?.rate ?? 0);
  const taxRate = Number(calculation.pricing?.taxRate ?? 0);
  const price = rate > 0 && rate < 1 ? direct / (1 - rate) : direct;
  return {
    lines,
    layers: {
      directPerOutput: direct.toFixed(4),
      variablePerOutput: direct.toFixed(4),
      productionOrDeliveryPerOutput: direct.toFixed(4),
      fullPerOutput: direct.toFixed(4),
      commercialPerOutput: null,
    },
    pricing: {
      priceExTaxPerOutput: price.toFixed(4),
      priceIncTaxPerOutput: (price * (1 + taxRate)).toFixed(4),
      actualGrossMarginRate: rate.toFixed(4),
      userPriceExTaxPerOutput: null,
      userPriceActualGrossMarginRate: null,
    },
    breakEven: null,
    warnings: [],
  };
}

test("previews a costing, saves it as a card, and reopens it without posting an entry or moving stock", async ({ page }) => {
  const mutations: string[] = [];
  const previewBodies: Calculation[] = [];
  const saved: { card: { name: string; calculation: Calculation } | null } = { card: null };

  const cardSummary = () => ({
    id: "71",
    name: saved.card?.name ?? "",
    objectKind: "PRODUCT",
    currencyCode: "SAR",
    fullCostPerOutput: resultFor(saved.card!.calculation).layers.fullPerOutput,
    priceExTaxPerOutput: resultFor(saved.card!.calculation).pricing.priceExTaxPerOutput,
    status: "ACTIVE",
    version: 0,
    updatedAt: "2026-12-19T00:00:00.000Z",
  });
  const cardDetail = () => ({ ...cardSummary(), calculation: saved.card!.calculation, result: resultFor(saved.card!.calculation) });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  // ADR-131: the card name is asked in the in-app dialog; a native browser dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "REPORTING"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/costing/preview" && method === "POST") {
      const calculation = request.postDataJSON() as Calculation;
      previewBodies.push(calculation);
      return json(resultFor(calculation));
    }
    if (path === "/costing/cards" && method === "POST") {
      saved.card = request.postDataJSON() as { name: string; calculation: Calculation };
      return json(cardDetail(), 201);
    }
    if (path === "/costing/cards") {
      const data = saved.card ? [cardSummary()] : [];
      return json({ data, meta: meta(data.length) });
    }
    if (path === "/costing/cards/71") return json(cardDetail());
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });

  await page.goto("/#costing");
  await expect(page.getByRole("heading", { name: "Costing calculator" })).toBeVisible();
  await expect(page.getByText(/no effect on journal entries, stock, cost of sales/u)).toBeVisible();

  // Materials 2 x 30 plus labor 1 x 40: direct (and full) cost 100 per unit,
  // suggested price at the default 25% margin is 133.3333 before tax,
  // shown rounded to two decimals (133.33) in the result cards.
  await page.getByLabel("Description", { exact: true }).fill("E2E-PC-Materials");
  await page.getByLabel("Quantity per unit", { exact: true }).fill("2");
  await page.getByLabel("Unit cost", { exact: true }).fill("30");
  await page.getByRole("button", { name: "Add item" }).click();
  await page.getByLabel("Description", { exact: true }).nth(1).fill("E2E-PC-Labor");
  await page.getByLabel("Item type", { exact: true }).nth(1).selectOption("LABOR");
  await page.getByLabel("Quantity per unit", { exact: true }).nth(1).fill("1");
  await page.getByLabel("Unit cost", { exact: true }).nth(1).fill("40");

  await page.getByRole("button", { name: "Calculate", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Result per unit" })).toBeVisible();
  const result = page.locator(".costing-result");
  await expect(result).toContainText("100.00 SAR");
  await expect(result).toContainText("133.33 SAR");
  await expect(result).toContainText("E2E-PC-Materials");
  await expect(result).toContainText("E2E-PC-Labor");
  expect(previewBodies).toHaveLength(1);
  expect(previewBodies[0]).toMatchObject({
    calculationVersion: "costing-v1",
    objectKind: "PRODUCT",
    currencyCode: "SAR",
    outputQuantity: "1",
    lines: [
      { label: "E2E-PC-Materials", kind: "COMPONENT", layer: "DIRECT", quantityPerOutput: "2", unitCost: "30" },
      { label: "E2E-PC-Labor", kind: "LABOR", layer: "DIRECT", quantityPerOutput: "1", unitCost: "40" },
    ],
    pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.25", taxRate: "0.15" },
  });
  // Previewing saved nothing.
  expect(mutations).toEqual(["POST /costing/preview"]);

  await page.getByRole("button", { name: "Save as card" }).click();
  const saveQuestion = page.getByRole("dialog", { name: "Save cost card" });
  await expect(saveQuestion).toBeVisible();
  await saveQuestion.getByLabel("Card name").fill("E2E-PC-Card");
  await saveQuestion.getByRole("button", { name: "Save card", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Cost card saved." })).toBeVisible();
  expect(nativeDialogs).toEqual([]);
  await expect(page.getByText("Editing: E2E-PC-Card")).toBeVisible();
  expect(saved.card?.name).toBe("E2E-PC-Card");
  expect(saved.card?.calculation).toEqual(previewBodies[0]);

  // Start over, then reopen the saved card from the cards list.
  await page.getByRole("button", { name: "New calculation" }).click();
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue("");
  await page.getByRole("tab", { name: "Cost cards" }).click();
  const cardRow = page.locator("tbody tr").filter({ hasText: "E2E-PC-Card" });
  await expect(cardRow).toContainText("Product");
  await expect(cardRow).toContainText("100.00 SAR");
  await expect(cardRow).toContainText("133.3333 SAR");
  await cardRow.getByRole("button", { name: "Open", exact: true }).click();

  await expect(page.getByText("Editing: E2E-PC-Card")).toBeVisible();
  await expect(page.getByLabel("Description", { exact: true }).first()).toHaveValue("E2E-PC-Materials");
  await expect(page.getByLabel("Quantity per unit", { exact: true }).first()).toHaveValue("2");
  await expect(page.getByLabel("Unit cost", { exact: true }).first()).toHaveValue("30");
  await expect(page.getByLabel("Description", { exact: true }).nth(1)).toHaveValue("E2E-PC-Labor");
  await expect(page.getByLabel("Item type", { exact: true }).nth(1)).toHaveValue("LABOR");
  await expect(page.getByLabel("Quantity per unit", { exact: true }).nth(1)).toHaveValue("1");
  await expect(page.getByLabel("Unit cost", { exact: true }).nth(1)).toHaveValue("40");

  await page.getByRole("button", { name: "Calculate", exact: true }).click();
  await expect(page.locator(".costing-result")).toContainText("100.00 SAR");
  await expect(page.locator(".costing-result")).toContainText("133.33 SAR");
  expect(previewBodies[1]).toEqual(previewBodies[0]);

  // ADR-061: the only writes were previews and the card save. No journal
  // entry, stock movement, or any other module was touched.
  expect(mutations).toEqual([
    "POST /costing/preview",
    "POST /costing/cards",
    "POST /costing/preview",
  ]);
  expect(mutations.some((entry) => /journal|stock|inventory|posting|purchase|sales/u.test(entry))).toBe(false);
});
