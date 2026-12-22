import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-093 employee advances through the real UI with a mocked API whose state
 * lives only in this test. The mock derives the outstanding amount from the
 * settlements, like the server does.
 */
const advanceId = "22222222-2222-4222-8222-222222222222";
const settlementId = "33333333-3333-4333-8333-333333333333";
const employee = { employeeNumber: "EMP-7", nameAr: "سارة" };

test("pays an advance, settles part of it from salary and reverses the settlement (ADR-093)", async ({ page }) => {
  let created = false;
  let status = "DRAFT";
  let version = 0;
  let settled = 0;
  let reversedOn: string | null = null;
  let loseNextAnswer = true;
  const posts: Array<{ path: string; body: Record<string, unknown>; key: string | undefined }> = [];
  const advance = () => ({
    id: advanceId, employee, kind: "ADVANCE", status, currency: { code: "SAR", decimals: 2 }, amount: "1000.0000", installmentAmount: "400.0000", settledAmount: settled.toFixed(4),
    outstandingAmount: (status === "PAID" ? 1000 - settled : 0).toFixed(4), purpose: "Rent support", dueOn: "2020-01-31", paidOn: status === "PAID" ? "2020-01-01" : null,
    documentNumber: status === "PAID" ? "20200101-20201231-000001" : null, cancelReason: null, version, createdAt: "2020-01-01T08:00:00.000Z",
    settlements: settled || reversedOn ? [{ id: settlementId, kind: "SALARY_DEDUCTION", amount: "400.0000", settledOn: "2020-01-31", description: "January salary",
      documentNumber: "20200101-20201231-000002", reversedOn, fromPayroll: false }] : [],
  });

  await mockWave4Api(page, {
    permissions: ["employee_advances.view", "employee_advances.manage", "employee_advances.post", "cash_bank_accounts.view"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES", "TREASURY"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/cash-bank-accounts") {
        await respond.json({ data: [{ id: "5", code: "CASH-1", nameAr: "الصندوق", nameEn: "Main cash", isActive: true }], meta: listMeta(1) });
        return true;
      }
      if (!path.startsWith("/employee-advances")) return false;
      if (method === "GET") {
        if (path.endsWith("/options")) {
          await respond.json({ employees: [{ id: "44444444-4444-4444-8444-444444444444", ...employee }], costCenters: [] });
        } else if (path.endsWith("/balances")) {
          await respond.json({ data: status === "PAID" ? [{ employee, currency: { code: "SAR", decimals: 2 }, openCount: 1, outstandingAmount: advance().outstandingAmount, earliestDueOn: "2020-01-31" }] : [] });
        } else {
          await respond.json({ data: created ? [advance()] : [], meta: listMeta(created ? 1 : 0) });
        }
        return true;
      }
      posts.push({ path, body: body as Record<string, unknown>, key: request.headers["idempotency-key"] });
      if (path.endsWith("/pay") && loseNextAnswer) {
        loseNextAnswer = false;
        await respond.json({ status: 503, code: "CONCURRENCY_RETRY_EXHAUSTED" }, 503);
        return true;
      }
      if (path === "/employee-advances") created = true;
      else {
        version += 1;
        if (path.endsWith("/pay")) status = "PAID";
        else if (path.endsWith("/settlements")) settled = 400;
        else { settled = 0; reversedOn = "2020-02-01"; }
      }
      await respond.json({ id: advanceId, version }, path === "/employee-advances" ? 201 : 200);
      return true;
    },
  });

  await page.goto("/#employeeAdvances");
  await page.getByRole("button", { name: "New advance", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Employee", exact: true }).selectOption({ label: "EMP-7 — سارة" });
  await dialog.getByLabel("Amount", { exact: true }).fill("1000.00");
  await dialog.getByLabel("Monthly installment from salary (optional)").fill("400");
  await dialog.getByLabel("Purpose", { exact: true }).fill("Rent support");
  await dialog.getByRole("button", { name: "New advance", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts[0]!.body).toEqual({ employeeId: "44444444-4444-4444-8444-444444444444", kind: "ADVANCE", amount: "1000.00", purpose: "Rent support", dueOn: null, installmentAmount: "400" });

  const list = page.getByRole("region", { name: "Employee advances and custody" });
  await list.getByRole("button", { name: "Pay", exact: true }).click();
  await dialog.getByLabel("Date", { exact: true }).fill("2020-01-01");
  await dialog.getByRole("combobox", { name: "Cash or bank account" }).selectOption("5");
  await dialog.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // A lost answer is retried with the same key, so the server cannot pay twice.
  const payments = posts.filter((post) => post.path.endsWith("/pay"));
  expect(payments).toHaveLength(2);
  expect(payments[0]!.key).toBeTruthy();
  expect(payments[1]!.key).toBe(payments[0]!.key);
  await expect(page.getByRole("region", { name: "Outstanding by employee" })).toContainText("Overdue");

  await list.getByRole("button", { name: "Settle", exact: true }).click();
  await expect(dialog).toContainText("Installments added with “Add advance installments” settle automatically");
  await dialog.getByLabel("Amount", { exact: true }).fill("400.00");
  await dialog.getByLabel("Date", { exact: true }).fill("2020-01-31");
  await dialog.getByLabel("Description", { exact: true }).fill("January salary");
  await dialog.getByRole("button", { name: "Settle", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(list).toContainText("600.00");
  await expect(list.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);

  await list.getByRole("button", { name: "Details", exact: true }).click();
  await dialog.getByLabel("Reversal date", { exact: true }).fill("2020-02-01");
  await dialog.getByRole("button", { name: "Reverse", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts.at(-1)).toMatchObject({ path: `/employee-advances/${advanceId}/settlements/${settlementId}/reverse`, body: { version: 2, reversalDate: "2020-02-01" } });
  await expect(list.getByRole("button", { name: "Reverse payment" })).toBeVisible();
});
