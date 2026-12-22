import { expect, test } from "@playwright/test";
import { mockWave4Api } from "./wave4-api-mock.js";

/** ADR-050 holidays and year closing through the real UI with a mocked API whose state lives only in this test. */
test("keeps public holidays, previews a leave year and closes it in batches (ADR-050)", async ({ page }) => {
  let left = 30;
  let failNext = false;
  let holiday: { id: string; date: string; nameAr: string; nameEn: null } | null = null;
  const posts: Array<{ body: Record<string, unknown>; key: string | undefined }> = [];
  await mockWave4Api(page, {
    permissions: ["hr.leave.view", "hr.leave.manage"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method, url, body, headers }, respond) => {
      if (method === "GET" && path === "/hr/leave/types") { await respond.json({ data: [] }); return true; }
      if (method === "GET" && path === "/hr/leave/settings") { await respond.json({ settings: { leaveYearStartMonth: 1, weekendDays: [5, 6], timezone: "Asia/Riyadh" } }); return true; }
      if (method === "GET" && path === "/hr/leave/balances") { await respond.json({ data: [] }); return true; }
      if (path === "/hr/leave/holidays" && method === "GET") { await respond.json({ data: holiday && url.searchParams.get("year") === "2020" ? [holiday] : [] }); return true; }
      if (path === "/hr/leave/holidays") {
        holiday = { id: "44444444-4444-4444-8444-444444444444", date: "2020-09-23", nameAr: String(body.nameAr), nameEn: null };
        await respond.json({ data: [holiday], sentRequests: 2 }, 201);
        return true;
      }
      if (method === "DELETE") { holiday = null; await respond.empty(); return true; }
      if (path !== "/hr/leave/year-closings") return false;
      if (method === "GET") {
        const leaveYear = Number(url.searchParams.get("leaveYear"));
        const ended = leaveYear === 2020;
        await respond.json({
          leaveYear, periodEnd: `${leaveYear}-12-31`, ended, pendingRequests: 0, meta: { page: 1, pageSize: 25, total: left, totalPages: Math.ceil(left / 25) },
          data: left === 0 ? [] : [{
            balanceId: "22222222-2222-4222-8222-222222222222", employee: { id: "7", employeeNumber: "EMP-7", nameAr: "سارة", nameEn: "Sara" },
            leaveType: { id: "3", code: "LVT-1", nameAr: "سنوية", nameEn: "Annual leave" }, remainingDays: 16, carryDays: 10.5, expiryDays: 5.5,
          }],
        });
        return true;
      }
      posts.push({ body, key: headers["idempotency-key"] });
      if (failNext) { failNext = false; await respond.json({ status: 503, code: "CONCURRENCY_RETRY_EXHAUSTED" }, 503); return true; }
      const closed = Math.min(25, left);
      left -= closed;
      failNext = left === 5;
      await respond.json({ leaveYear: 2020, closedBalances: closed, carriedDays: 1, expiredDays: 1, remainingBalances: left });
      return true;
    },
  });

  await page.goto("/#humanResources");
  const year = page.getByRole("spinbutton", { name: "Leave year" });
  const open = page.getByRole("button", { name: "Close leave year", exact: true });
  const dialog = page.getByRole("dialog");
  await year.fill("2099");
  await open.click();
  await expect(dialog).toContainText("This year has not ended yet");
  await expect(dialog.getByRole("button", { name: "Confirm closing" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  await year.fill("2020");
  await page.getByLabel("From", { exact: true }).fill("2020-09-23");
  await page.getByLabel("To", { exact: true }).fill("2020-09-23");
  await page.getByLabel("Holiday name in Arabic").fill("اليوم الوطني");
  await page.getByRole("button", { name: "Add holiday" }).click();
  await expect(page.getByText(/Review the balances behind the sent requests that cover it: 2/u)).toBeVisible();
  await page.getByRole("button", { name: "Remove 2020-09-23" }).click();
  await expect(page.getByText("No public holidays in this year.")).toBeVisible();

  await open.click();
  await expect(dialog.getByRole("row", { name: /EMP-7/u })).toContainText("10.5");
  await dialog.getByRole("button", { name: "Confirm closing" }).click();
  // The second batch fails; what the first one closed stays closed, and confirming again finishes the rest.
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm closing" }).click();
  await expect(dialog).toHaveCount(0);
  expect(left).toBe(0);
  expect(posts.map((post) => post.body)).toEqual([{ leaveYear: 2020 }, { leaveYear: 2020 }, { leaveYear: 2020 }]);
  expect(new Set(posts.map((post) => post.key)).size).toBe(3);
});
