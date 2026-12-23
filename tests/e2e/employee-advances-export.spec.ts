import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 43 (Issue #114): exporting the employee-advances register (#202)
 * through the real UI against a mocked API, wave4 shell style. The CSV,
 * Excel and PDF buttons in the "Export the advances register" group must
 * request /employee-advances/export/{format} carrying the status filter
 * selected on screen (and follow it when it changes), and the screen must
 * not appear at all without employee_advances.view — manage/post alone do
 * not open it. No dialog is involved, so elements are scoped to the export
 * group instead.
 */

const advance = {
  id: "22222222-2222-4222-8222-222222222222",
  employee: { employeeNumber: "EMP-7", nameAr: "سارة" },
  kind: "ADVANCE",
  status: "PAID",
  currency: { code: "SAR", decimals: 2 },
  amount: "1000.0000",
  installmentAmount: null,
  settledAmount: "0.0000",
  outstandingAmount: "1000.0000",
  purpose: "Rent support",
  dueOn: "2020-01-31",
  paidOn: "2020-01-01",
  documentNumber: "20200101-20201231-000001",
  cancelReason: null,
  version: 1,
  settlements: [],
};

async function mockAdvances(page: Page, permissions: readonly string[]) {
  const listRequests: string[] = [];
  const advanceRequests: string[] = [];
  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method, url }, respond) => {
      if (!path.startsWith("/employee-advances")) return false;
      advanceRequests.push(`${method} ${path}${url.search}`);
      if (path === "/employee-advances/balances") {
        await respond.json({ data: [] });
        return true;
      }
      if (path === "/employee-advances" && method === "GET") {
        listRequests.push(`${path}${url.search}`);
        const rows = url.searchParams.get("status") === "SETTLED" ? [] : [advance];
        await respond.json({ data: rows, meta: listMeta(rows.length) });
        return true;
      }
      return false;
    },
  });
  return { listRequests, advanceRequests };
}

test("export buttons request each format with the selected status filter", async ({ page }) => {
  const { listRequests } = await mockAdvances(page, ["employee_advances.view"]);
  const exportRequests: string[] = [];

  // The wave-4 shell answers JSON only, so the file download is served in
  // front of it: the request is captured exactly as the browser sent it and
  // answered like the real export, with its disposition filename and a body.
  await page.route("**/api/v1/employee-advances/export/*", async (route) => {
    const url = new URL(route.request().url());
    exportRequests.push(`${url.pathname.replace(/^\/api\/v1/u, "")}${url.search}`);
    const format = url.pathname.split("/").at(-1);
    await route.fulfill({
      status: 200,
      contentType: format === "csv" ? "text/csv; charset=utf-8"
        : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "application/pdf",
      headers: { "Content-Disposition": `attachment; filename="employee-advances.${format}"` },
      body: `employee,purpose\nEMP-7,Rent support\n`,
    });
  });

  await page.goto("/#employeeAdvances");
  await expect(page.getByRole("heading", { name: "Employee advances and custody" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Employee advances and custody" })).toContainText("Rent support");

  // Pick a status first: the list refetches with it, and every export must
  // carry that same filter rather than the unfiltered default.
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("PAID");
  await expect.poll(() => listRequests.at(-1)).toContain("status=PAID");

  const exportGroup = page.getByRole("group", { name: "Export the advances register" });
  for (const [label, format] of [["CSV", "csv"], ["Excel", "xlsx"], ["PDF", "pdf"]] as const) {
    const downloadPromise = page.waitForEvent("download");
    await exportGroup.getByRole("button", { name: label, exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`employee-advances.${format}`);
    const savedPath = await download.path();
    expect(savedPath).toBeTruthy();
    expect(await readFile(savedPath!, "utf8")).toContain("Rent support");
  }
  expect(exportRequests).toEqual([
    "/employee-advances/export/csv?status=PAID",
    "/employee-advances/export/xlsx?status=PAID",
    "/employee-advances/export/pdf?status=PAID",
  ]);

  // Changing the filter changes the next export: it follows the screen,
  // it is not pinned to the first selection.
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("SETTLED");
  await expect.poll(() => listRequests.at(-1)).toContain("status=SETTLED");
  const downloadPromise = page.waitForEvent("download");
  await exportGroup.getByRole("button", { name: "CSV", exact: true }).click();
  expect((await downloadPromise).suggestedFilename()).toBe("employee-advances.csv");
  expect(exportRequests.at(-1)).toBe("/employee-advances/export/csv?status=SETTLED");
});

test("without employee_advances.view the advances screen does not appear", async ({ page }) => {
  // Manage/post without view: the view permission alone gates the screen.
  const { advanceRequests } = await mockAdvances(page, ["employee_advances.manage", "employee_advances.post"]);

  await page.goto("/#employeeAdvances");
  // The shell loads and falls back home; the advances screen never mounts.
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Home", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Employee advances and custody" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Export the advances register" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Employee advances", exact: true })).toHaveCount(0);
  expect(advanceRequests).toEqual([]);
});
