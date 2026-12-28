import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";

// Task 71: IntercompanyPanel (ADR-120) and ConsolidatedStatementsPanel (ADR-121)
// on the organization-owner workspace, against the visual-QA mock server's
// group 501 (مجموعة أفق) fixture: أفق الرياض (1, SAR), أفق جدة (502, SAR),
// Afaq Dubai (503, AED). Evidence is maintained at 390 and 1440 only.
const supportedProjects = new Set(["mobile-390", "desktop-1440"]);
const capture = process.env.UPDATE_INTERCOMPANY_SCREENSHOTS === "1";
const screenshotDirectory = resolve("test-results/visual-qa");

test.beforeEach(async ({}, testInfo) => {
  test.skip(!supportedProjects.has(testInfo.project.name), "Intercompany/consolidated evidence is maintained at 390 and 1440.");
});

async function openWorkspace(page: Page) {
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "ar"));
  await page.goto("/?qa=organization-owner#organizationOwner");
  const intercompany = page.locator(".organization-intercompany");
  const consolidation = page.locator(".organization-consolidation");
  await expect(intercompany.getByRole("heading", { name: "التعاملات بين شركات المجموعة" })).toBeVisible();
  await expect(consolidation.getByRole("heading", { name: "القوائم الموحدة للمجموعة" })).toBeVisible();
  return { intercompany, consolidation };
}

async function expectContained(page: Page) {
  const contained = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    body: document.body.scrollWidth <= document.body.clientWidth + 1,
    content: document.querySelector<HTMLElement>(".content")!.scrollWidth
      <= document.querySelector<HTMLElement>(".content")!.clientWidth + 1,
  }));
  expect(contained).toEqual({ document: true, body: true, content: true });
}

test("intercompany balances show both sides, the difference, and each link's net", async ({ page }, testInfo) => {
  const { intercompany } = await openWorkspace(page);

  // Changing the as-of date re-reads group 501's overview for that date.
  const overviewRequest = page.waitForRequest((request) =>
    request.url().includes("/api/v1/organizations/501/intercompany?asOf=2026-09-04"));
  await intercompany.getByLabel("حتى تاريخ").fill("2026-09-04");
  await overviewRequest;

  const pairs = intercompany.getByRole("region", { name: "مطابقة الرصيد بين كل شركتين" });
  const pairRows = pairs.locator("tbody tr");
  await expect(pairRows).toHaveCount(2);

  // الرياض ⇄ جدة: opposite nets, zero difference, matched.
  const matched = pairRows.nth(0);
  await expect(matched).toContainText("أفق الرياض ⇄ أفق جدة");
  await expect(matched.locator("td").nth(1)).toContainText("36,500.00 SAR");
  await expect(matched.locator("td").nth(2)).toContainText("-36,500.00 SAR");
  await expect(matched.locator("td").nth(3)).toContainText("0.00 SAR");
  await expect(matched).toContainText("متطابق");

  // الرياض ⇄ دبي: only Dubai linked Riyadh, so no first net and no difference.
  const oneSided = pairRows.nth(1);
  await expect(oneSided).toContainText("أفق الرياض ⇄ Afaq Dubai");
  await expect(oneSided.locator("td").nth(1)).toHaveText("—");
  await expect(oneSided.locator("td").nth(2)).toContainText("-9,800.00 AED");
  await expect(oneSided.locator("td").nth(3)).toHaveText("—");
  await expect(oneSided).toContainText("مربوط من جهة واحدة");

  // Per-company links: receivable, payable, and net in each company's own books.
  const links = intercompany.getByRole("region", { name: "الروابط في دفتر كل شركة" });
  const linkRows = links.locator("tbody tr");
  await expect(linkRows).toHaveCount(3);
  await expect(linkRows.nth(0)).toContainText("CUS-0012 · أفق جدة");
  await expect(linkRows.nth(0)).toContainText("SUP-0007 · أفق جدة");
  await expect(linkRows.nth(0).locator("td").nth(4)).toContainText("48,500.00 SAR");
  await expect(linkRows.nth(0).locator("td").nth(5)).toContainText("12,000.00 SAR");
  await expect(linkRows.nth(0).locator("td").nth(6)).toContainText("36,500.00 SAR");
  await expect(linkRows.nth(2)).toContainText("SUP-0001 · Afaq Riyadh");
  await expect(linkRows.nth(2).locator("td").nth(6)).toContainText("-9,800.00 AED");

  await expectContained(page);
  if (capture) {
    const width = testInfo.project.name === "mobile-390" ? 390 : 1440;
    await page.screenshot({
      path: resolve(screenshotDirectory, `intercompany-consolidated-ar-${width}.png`),
      fullPage: true,
      animations: "disabled",
    });
  }
});

test("linking a counterparty saves the chosen customer and supplier for that company", async ({ page }) => {
  const { intercompany } = await openWorkspace(page);
  const form = intercompany.locator(".organization-intercompany-form");
  await expect(form).toBeVisible();

  // Form selects in order: company, counterparty, customer, supplier.
  // Default pair is الرياض → جدة with its existing parties pre-selected.
  const selects = form.locator("select");
  await expect(selects).toHaveCount(4);
  await expect(selects.nth(0)).toHaveValue("1");
  await expect(selects.nth(1)).toHaveValue("502");
  await expect(selects.nth(2)).toHaveValue("801");
  await expect(selects.nth(3)).toHaveValue("802");

  // Riyadh has no link to Dubai yet: pick Dubai and the parties representing it.
  await selects.nth(1).selectOption("503");
  await expect(selects.nth(2)).toHaveValue("");
  await selects.nth(2).selectOption("806");
  await selects.nth(3).selectOption("807");

  const saveRequest = page.waitForRequest((request) =>
    request.method() === "PUT"
    && request.url().includes("/api/v1/organizations/501/intercompany/counterparties"));
  const reloadRequest = page.waitForRequest((request) =>
    request.method() === "GET"
    && request.url().includes("/api/v1/organizations/501/intercompany?asOf="));
  await form.getByRole("button", { name: "حفظ الربط" }).click();

  const saved = await saveRequest;
  expect(saved.postDataJSON()).toEqual({
    companyId: "1",
    counterpartyCompanyId: "503",
    customerId: "806",
    supplierId: "807",
  });
  await expect(page.getByText("تم حفظ الربط.")).toBeVisible();
  // Saving re-reads the overview so the tables reflect the new link.
  await reloadRequest;
  await expectContained(page);
});

test("both consolidated statements render for the chosen period with eliminations", async ({ page }) => {
  const { consolidation } = await openWorkspace(page);

  // Financial position as of a chosen date.
  const positionRequest = page.waitForRequest((request) =>
    request.url().includes("/api/v1/organizations/501/consolidated-statements/financial-position?asOf=2026-09-04"));
  await consolidation.getByLabel("حتى تاريخ").fill("2026-09-04");
  await positionRequest;

  // Dubai (AED) has no AED rate in the presentation table (ADR-124), and its one-sided pair is not eliminated.
  await expect(consolidation).toContainText("شركات لم تُضم: Afaq Dubai (لا يوجد سعر صرف لـ AED في 2026-09-04 أو قبله)");
  await expect(consolidation).toContainText("لم يُستبعد ما بين هذه الشركات لأن الربط من جهة واحدة: أفق الرياض ⇄ Afaq Dubai");
  await expect(consolidation.getByLabel("عملة العرض")).toHaveValue("SAR");

  const table = consolidation.locator(".organization-consolidation-table");
  await expect(table.locator("thead th")).toHaveText(["الحساب", "أفق الرياض", "أفق جدة 80%", "الاستبعاد", "الموحد"]);
  const receivables = table.locator("tbody tr", { hasText: "1200 · الذمم المدينة" });
  await expect(receivables.locator("td").nth(1)).toContainText("96,500.00 SAR");
  await expect(receivables.locator("td").nth(2)).toContainText("31,000.00 SAR");
  await expect(receivables.locator("td").nth(3)).toContainText("-48,500.00 SAR");
  await expect(receivables.locator("td").nth(4)).toContainText("79,000.00 SAR");
  const totalAssets = table.locator("tbody tr", { hasText: "إجمالي الأصول" });
  await expect(totalAssets.locator("td").nth(3)).toContainText("325,000.00 SAR");
  await expect(consolidation.locator(".organization-consolidation-net"))
    .toContainText("الأرباح المتراكمة غير المقفلة (موحدة)");
  await expect(consolidation.locator(".organization-consolidation-net")).toContainText("70,000.00 SAR");

  // Income statement over an explicit from/to period.
  await consolidation.getByLabel("القائمة").selectOption("INCOME_STATEMENT");
  const incomeRequest = page.waitForRequest((request) =>
    request.url().includes("/api/v1/organizations/501/consolidated-statements/income-statement?dateFrom=2026-01-01&dateTo=2026-09-04"));
  await consolidation.getByLabel("من", { exact: true }).fill("2026-01-01");
  await consolidation.getByLabel("إلى", { exact: true }).fill("2026-09-04");
  await incomeRequest;

  const revenue = table.locator("tbody tr", { hasText: "4100 · إيرادات الخدمات" });
  await expect(revenue.locator("td").nth(3)).toContainText("-36,500.00 SAR");
  await expect(revenue.locator("td").nth(4)).toContainText("126,000.00 SAR");
  const totalExpenses = table.locator("tbody tr", { hasText: "إجمالي المصروفات" });
  await expect(totalExpenses.locator("td").nth(3)).toContainText("56,000.00 SAR");
  // Position-only rows are gone and the net line switches to net income.
  await expect(table.locator("tbody tr", { hasText: "إجمالي الأصول" })).toHaveCount(0);
  await expect(consolidation.locator(".organization-consolidation-net")).toContainText("صافي الربح الموحد");
  await expect(consolidation.locator(".organization-consolidation-net")).toContainText("70,000.00 SAR");

  await expectContained(page);
});

test("without permission the link editor and the hidden side's balances stay hidden", async ({ page }) => {
  // Same group 501 payload, narrowed: no manage right, Dubai's ledger hidden.
  await page.route(/\/api\/v1\/organizations\/501\/intercompany\?/, async (route) => {
    const response = await route.fetch();
    const overview = await response.json();
    overview.canManage = false;
    overview.companies = overview.companies.map((company: { id: string }) =>
      company.id === "503" ? { ...company, canViewLedger: false } : company);
    overview.links = overview.links.filter((link: { companyId: string }) => link.companyId !== "503");
    overview.pairs = overview.pairs.map((pair: { counterpartyCompanyId: string }) =>
      pair.counterpartyCompanyId === "503"
        ? { ...pair, companyNet: null, counterpartyNet: null, difference: null, status: "HIDDEN" }
        : pair);
    await route.fulfill({ response, json: overview });
  });
  await page.route(/\/api\/v1\/organizations\/501\/consolidated-statements\//, async (route) => {
    const response = await route.fetch();
    const statement = await response.json();
    statement.companies = statement.companies.map((company: { id: string }) =>
      company.id === "503" ? { ...company, included: false, exclusionReason: "PERMISSION" } : company);
    await route.fulfill({ response, json: statement });
  });

  const { intercompany, consolidation } = await openWorkspace(page);

  // No editor without the manage right, and the hidden pair leaks no amounts.
  await expect(intercompany.locator(".organization-intercompany-form")).toHaveCount(0);
  const pairRows = intercompany
    .getByRole("region", { name: "مطابقة الرصيد بين كل شركتين" })
    .locator("tbody tr");
  await expect(pairRows).toHaveCount(2);
  await expect(pairRows.nth(1)).toContainText("جانب غير متاح لك");
  await expect(pairRows.nth(1).locator("td").nth(1)).toHaveText("—");
  await expect(pairRows.nth(1).locator("td").nth(2)).toHaveText("—");
  await expect(pairRows.nth(1).locator("td").nth(3)).toHaveText("—");
  await expect(intercompany).not.toContainText("9,800.00");

  // The permitted pair still shows normally.
  await expect(pairRows.nth(0)).toContainText("متطابق");
  await expect(pairRows.nth(0).locator("td").nth(3)).toContainText("0.00 SAR");

  // Dubai is named as excluded for permission and gets no statement column.
  await expect(consolidation).toContainText("شركات لم تُضم: Afaq Dubai (لا تملك صلاحية قائمتها)");
  const headers = consolidation.locator(".organization-consolidation-table thead th");
  await expect(headers).toHaveText(["الحساب", "أفق الرياض", "أفق جدة 80%", "الاستبعاد", "الموحد"]);

  await expectContained(page);
});
