import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/** ADR-051 daily attendance through the real UI with a mocked API whose state lives only in this test. */
const people = [["e1", "EMP-1", "Sara", 0, false], ["e2", "EMP-2", "Omar", 0, false], ["e3", "EMP-3", "Huda", 1, false], ["e4", "EMP-4", "Me", 0, true]] as const;

test("records a day, retries a lost answer with the same key and shows the month (ADR-051)", async ({ page }) => {
  const records: Record<string, Record<string, unknown>> = {};
  const posts: Array<{ body: { date: string; entries: Array<Record<string, unknown>> }; key: string | undefined }> = [];
  let loseNextAnswer = true;
  await mockWave4Api(page, {
    permissions: ["attendance.view", "attendance.manage"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method, url, body, headers }, respond) => {
      const employees = people.map(([id, employeeNumber, nameEn, leaveShare, own]) => ({ employee: { id, employeeNumber, nameAr: nameEn, nameEn }, leaveShare, own }));
      if (path === "/attendance/month") {
        await respond.json({ month: "2020-03", through: "2020-03-10", meta: listMeta(4),
          data: employees.map(({ employee }) => ({ employee, workdays: 8, presentDays: 6, lateDays: 1, absentDays: 0.5, leaveDays: 1.5, unrecordedDays: 0, workedMinutes: 2_910 })) });
        return true;
      }
      if (path !== "/attendance/day") return false;
      if (method === "GET") {
        const date = url.searchParams.get("date") ?? "2020-03-10";
        await respond.json({ date, today: "2020-03-10", dayType: "WORKDAY", holidayName: null, meta: listMeta(4),
          data: employees.map((row) => ({ ...row, record: records[row.employee.id] ?? null })) });
        return true;
      }
      posts.push({ body: body as never, key: headers["idempotency-key"] });
      if (loseNextAnswer) { loseNextAnswer = false; await respond.json({ status: 503, code: "CONCURRENCY_RETRY_EXHAUSTED" }, 503); return true; }
      for (const { employeeId, ...values } of posts.at(-1)!.body.entries) records[String(employeeId)] = { ...values, workedMinutes: null, version: 0 };
      await respond.json({ date: "2020-03-10", saved: 2 });
      return true;
    },
  });

  await page.goto("/#attendance");
  const sheet = page.getByRole("region", { name: "Day sheet" });
  await expect(sheet.getByRole("combobox", { name: "Status: Me" })).toBeDisabled();
  await expect(sheet).toContainText("On leave");
  await expect(sheet.getByRole("combobox", { name: "Status: Huda" }).getByRole("option", { name: "Absent" })).toBeDisabled();

  await sheet.getByRole("combobox", { name: "Status: Sara" }).selectOption("ABSENT");
  await expect(sheet.getByLabel("Check-in: Sara")).toBeDisabled();
  await page.getByRole("button", { name: "Mark the rest present" }).click();
  await sheet.getByLabel("Check-in: Omar").fill("08:05");
  await expect(page.getByRole("status").filter({ hasText: "Unsaved rows: 2" })).toBeVisible();
  await expect(page.getByLabel("Date", { exact: true })).toBeDisabled();

  // Looking at the month keeps the unsaved rows.
  await page.getByRole("tab", { name: "Month summary" }).click();
  await expect(page.getByRole("region", { name: "Month summary" })).toContainText("48:30");
  await page.getByRole("tab", { name: "Day sheet" }).click();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Date", { exact: true })).toBeEnabled();
  expect(posts).toHaveLength(2);
  expect(posts[0]!.key).toBeTruthy();
  expect(posts[1]!.key).toBe(posts[0]!.key);
  expect(posts[1]!.body).toEqual({ date: "2020-03-10", entries: [
    { employeeId: "e1", version: null, status: "ABSENT", checkIn: null, checkOut: null, note: null },
    { employeeId: "e2", version: null, status: "PRESENT", checkIn: "08:05", checkOut: null, note: null },
  ] });
  await expect(sheet.getByRole("combobox", { name: "Status: Omar" })).toHaveValue("PRESENT");
});
