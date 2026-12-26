import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 95: a valid upload previewed and committed against the real backend
 * is already covered by tests/e2e/onboarding-and-first-document.spec.ts
 * (template download, CSV preview, commit, customer appears). The uncovered
 * paths are row errors blocking the commit and cancelling a chosen file;
 * this file covers those plus the ready state, through the real UI with a
 * mocked API whose state lives only in this test. Mock bodies carry all
 * required fields of DataImportBatch, DataImportPreview and
 * DataImportRowError in packages/contracts/openapi.yaml, with no invented
 * fields. The mock decodes the uploaded contentBase64 and derives row
 * errors from the file itself, so a body the UI mangles fails here.
 */
const permissions = ["data_imports.view", "data_imports.execute", "customers.manage"];

const batchId = "00000000-0000-4000-8000-000000000095";

function batch(rowCount: number, errorRowCount: number, status: string) {
  return {
    id: batchId,
    importType: "CUSTOMERS",
    sourceFormat: "CSV",
    rowCount,
    validRowCount: rowCount - errorRowCount,
    errorRowCount,
    status,
    expiresAt: "2026-12-27T09:00:00.000Z",
    committedAt: status === "COMMITTED" ? "2026-12-26T09:05:00.000Z" : null,
    createdAt: "2026-12-26T09:00:00.000Z",
  };
}

async function setup(page: Page, perms: readonly string[] = permissions) {
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  let history: ReturnType<typeof batch>[] = [];
  await mockWave4Api(page, {
    permissions: perms,
    modules: ["DATA_IMPORT", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (method !== "GET") writes.push({ path, body });
      if (path === "/data-imports" && method === "GET") {
        await respond.json({ data: history, meta: listMeta(history.length) });
        return true;
      }
      if (path === "/data-imports/preview" && method === "POST") {
        const csv = Buffer.from(String(body.contentBase64 ?? ""), "base64").toString("utf8");
        const lines = csv.trim().split(/\r?\n/u).slice(1).filter(Boolean);
        const errors: Array<{ row: number; column: string; code: string }> = [];
        lines.forEach((line, index) => {
          const [name, email] = line.split(",");
          if (!name) errors.push({ row: index + 2, column: "name_ar", code: "REQUIRED" });
          if (email && !email.includes("@")) errors.push({ row: index + 2, column: "email", code: "INVALID_EMAIL" });
        });
        const errorRows = new Set(errors.map((error) => error.row)).size;
        const previewBatch = batch(lines.length, errorRows, "PREVIEWED");
        history = [previewBatch];
        await respond.json({ batch: previewBatch, errors });
        return true;
      }
      if (path === `/data-imports/${batchId}/commit` && method === "POST") {
        history = [batch(1, 0, "COMMITTED")];
        await respond.json({ createdCount: 1 });
        return true;
      }
      return false;
    },
  });
  return { writes };
}

async function openImports(page: Page) {
  await page.goto("/#imports");
  await expect(page.getByRole("heading", { name: "Bulk import center", exact: true })).toBeVisible();
  await page.getByLabel("File format").selectOption("CSV");
}

async function chooseCsv(page: Page, name: string, content: string) {
  await page.locator('.import-dropzone input[type="file"]').setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(content, "utf8"),
  });
  await expect(page.getByText(name)).toBeVisible();
}

test("previews a valid file as ready and commits it once (task 95)", async ({ page }) => {
  const { writes } = await setup(page);
  await openImports(page);
  await chooseCsv(page, "e2e-customers.csv", "name_ar,email\nE2E-IMP Customer,customer@e2e-imp.example\n");

  await page.getByRole("button", { name: "Validate and preview", exact: true }).click();
  await expect(page.getByText("This batch is ready")).toBeVisible();
  const commit = page.getByRole("button", { name: "Commit batch", exact: true });
  await expect(commit).toBeEnabled();
  await commit.click();
  await expect(page.getByRole("status").filter({ hasText: "Successfully created 1" })).toBeVisible();

  expect(writes.map((write) => write.path)).toEqual([
    "/data-imports/preview",
    `/data-imports/${batchId}/commit`,
  ]);
  expect(writes[0]!.body.importType).toBe("CUSTOMERS");
  expect(writes[0]!.body.sourceFormat).toBe("CSV");
  expect(Buffer.from(String(writes[0]!.body.contentBase64), "base64").toString("utf8"))
    .toContain("E2E-IMP Customer");
});

test("shows translated row errors and blocks the commit (task 95)", async ({ page }) => {
  const { writes } = await setup(page);
  await openImports(page);
  await chooseCsv(
    page,
    "e2e-bad-customers.csv",
    "name_ar,email\nE2E-IMP Ok,ok@e2e-imp.example\n,missing-name@e2e-imp.example\nE2E-IMP Bad Email,not-an-email\n",
  );

  await page.getByRole("button", { name: "Validate and preview", exact: true }).click();
  const errorTable = page.locator(".import-preview tbody");
  await expect(errorTable.locator("tr")).toHaveCount(2);
  await expect(errorTable).toContainText("name_ar");
  await expect(errorTable).toContainText("email");
  // Row/column/code are shown translated, never as raw codes. The specific
  // per-code texts are currently unreachable (see the PR body defect note),
  // so this asserts the absence of raw codes rather than codifying the
  // generic message.
  await expect(errorTable).not.toContainText("REQUIRED");
  await expect(errorTable).not.toContainText("INVALID_EMAIL");
  await expect(page.getByRole("button", { name: "Commit batch", exact: true })).toBeDisabled();
  expect(writes.map((write) => write.path)).toEqual(["/data-imports/preview"]);
});

test("cancelling clears the chosen file and its preview without any write (task 95)", async ({ page }) => {
  const { writes } = await setup(page);
  await openImports(page);
  await chooseCsv(page, "e2e-cancel.csv", "name_ar,email\nE2E-IMP Cancel,cancel@e2e-imp.example\n");
  await page.getByRole("button", { name: "Validate and preview", exact: true }).click();
  await expect(page.getByText("This batch is ready")).toBeVisible();

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("e2e-cancel.csv")).toHaveCount(0);
  await expect(page.getByText("This batch is ready")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Validate and preview", exact: true })).toBeDisabled();
  expect(writes.map((write) => write.path)).toEqual(["/data-imports/preview"]);
});

test("rejects a file whose extension does not match the chosen format (task 95)", async ({ page }) => {
  const { writes } = await setup(page);
  await openImports(page);
  await page.locator('.import-dropzone input[type="file"]').setInputFiles({
    name: "e2e-customers.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("not a spreadsheet", "utf8"),
  });
  await expect(page.getByRole("alert")).toContainText("The file extension does not match the selected format.");
  await expect(page.getByRole("button", { name: "Validate and preview", exact: true })).toBeDisabled();
  expect(writes).toHaveLength(0);
});
