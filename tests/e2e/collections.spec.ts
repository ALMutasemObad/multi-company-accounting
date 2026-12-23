import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-078 collection follow-ups, through the real UI with a mocked API
 * whose state lives only in this test. Every mock body carries all the
 * required fields of its contract schema (CollectionsOverview and
 * CollectionFollowUp, voidedBy/voidedAt/salesInvoiceId included), and the
 * overview is derived from the recorded follow-ups the way the server
 * derives it. Logging or voiding a follow-up posts nothing and contacts
 * nobody, so the only writes are the two collection commands themselves.
 */
const permissions = ["sales_invoices.view", "collections.view", "collections.manage"];

type FollowUp = {
  id: string;
  customerId: string;
  salesInvoiceId: string | null;
  salesInvoiceNumber: string | null;
  contactedOn: string;
  channel: string;
  outcome: string;
  note: string;
  promisedPaymentDate: string | null;
  promisedAmount: string | null;
  nextFollowUpOn: string | null;
  status: "ACTIVE" | "VOIDED";
  version: number;
  createdBy: { id: string; displayName: string };
  createdAt: string;
  voidedBy: { id: string; displayName: string } | null;
  voidedAt: string | null;
  voidReason: string | null;
};

const isoDay = (offsetDays: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

test("shows overdue aging, logs a promised-to-pay call, voids it with a reason, and sends nothing (ADR-078)", async ({ page }) => {
  const today = isoDay(0);
  const promisedDate = isoDay(7);
  const nextFollowUpOn = isoDay(3);
  const followUps: FollowUp[] = [
    {
      id: "81",
      customerId: "10",
      salesInvoiceId: null,
      salesInvoiceNumber: null,
      contactedOn: isoDay(-10),
      channel: "EMAIL",
      outcome: "PROMISED_TO_PAY",
      note: "E2E-COL earlier promise",
      promisedPaymentDate: isoDay(-2),
      promisedAmount: "900.0000",
      nextFollowUpOn: isoDay(-1),
      status: "ACTIVE",
      version: 1,
      createdBy: { id: "1", displayName: "E2E User" },
      createdAt: `${isoDay(-10)}T08:00:00.000Z`,
      voidedBy: null,
      voidedAt: null,
      voidReason: null,
    },
  ];
  const writes: Array<{ path: string; method: string; body: Record<string, unknown>; key: string | undefined }> = [];
  const seenPaths: string[] = [];

  const latestActive = (customerId: string) =>
    followUps.filter((item) => item.customerId === customerId && item.status === "ACTIVE").at(-1);

  const overviewRow = (customerId: string, base: Record<string, unknown>) => {
    const latest = latestActive(customerId);
    return {
      ...base,
      customerId,
      lastFollowUp: latest
        ? { contactedOn: latest.contactedOn, channel: latest.channel, outcome: latest.outcome }
        : null,
      nextFollowUpOn: latest?.nextFollowUpOn ?? null,
      followUpDue: Boolean(latest?.nextFollowUpOn && latest.nextFollowUpOn <= today),
      promise:
        latest?.outcome === "PROMISED_TO_PAY" && latest.promisedPaymentDate && latest.promisedAmount
          ? {
              date: latest.promisedPaymentDate,
              amount: latest.promisedAmount,
              status: latest.promisedPaymentDate < today ? "MISSED" : "PENDING",
            }
          : null,
    };
  };

  const overview = (asOf: string) => ({
    asOf,
    currency: "SAR",
    totals: { customers: 2, pastDue: "3400.0000", followUpsDue: 1, missedPromises: 1 },
    data: [
      overviewRow("9", {
        customerCode: "CUS-000009",
        customerName: "E2E-COL Customer",
        totalOutstanding: "2500.0000",
        pastDue: "2500.0000",
        overdueInvoices: 2,
        oldestDaysOverdue: 45,
      }),
      overviewRow("10", {
        customerCode: "CUS-000010",
        customerName: "E2E-COL Missed Promise",
        totalOutstanding: "900.0000",
        pastDue: "900.0000",
        overdueInvoices: 1,
        oldestDaysOverdue: 60,
      }),
    ],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body, url, headers } = request;
      seenPaths.push(`${method} ${path}`);
      if (method !== "GET") writes.push({ path, method, body, key: headers["idempotency-key"] });
      if (path === "/collections/overview" && method === "GET") {
        await respond.json(overview(url.searchParams.get("asOf") ?? today));
        return true;
      }
      if (path === "/customers/9/collection-follow-ups" && method === "POST") {
        const followUp: FollowUp = {
          id: "82",
          customerId: "9",
          salesInvoiceId: null,
          salesInvoiceNumber: null,
          contactedOn: String(body.contactedOn),
          channel: String(body.channel),
          outcome: String(body.outcome),
          note: String(body.note),
          promisedPaymentDate: (body.promisedPaymentDate as string | undefined) ?? null,
          promisedAmount: body.promisedAmount ? Number(body.promisedAmount).toFixed(4) : null,
          nextFollowUpOn: (body.nextFollowUpOn as string | undefined) ?? null,
          status: "ACTIVE",
          version: 1,
          createdBy: { id: "1", displayName: "E2E User" },
          createdAt: `${today}T08:00:00.000Z`,
          voidedBy: null,
          voidedAt: null,
          voidReason: null,
        };
        followUps.push(followUp);
        await respond.json(followUp, 201);
        return true;
      }
      if (path === "/customers/9/collection-follow-ups" && method === "GET") {
        const data = followUps.filter((item) => item.customerId === "9");
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      const voidMatch = /^\/collection-follow-ups\/(\d+)\/void$/u.exec(path);
      if (voidMatch && method === "POST") {
        const followUp = followUps.find((candidate) => candidate.id === voidMatch[1]);
        if (!followUp || body.version !== followUp.version) {
          await respond.json({ status: 409, code: "CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        followUp.status = "VOIDED";
        followUp.version += 1;
        followUp.voidedBy = { id: "1", displayName: "E2E User" };
        followUp.voidedAt = `${today}T09:00:00.000Z`;
        followUp.voidReason = String(body.reason);
        await respond.json(followUp);
        return true;
      }
      return false;
    },
  });

  // ADR-131: the question is asked in the in-app dialog; a native browser dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/#sales");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Collection follow-ups" })).toBeVisible();

  // 1. The overview shows the overdue customers and their aging as mocked:
  //    past-due amounts, oldest overdue days, a missed promise, and a
  //    customer nobody has contacted yet.
  const customerRow = page.locator("tbody tr").filter({ hasText: "E2E-COL Customer" });
  const missedRow = page.locator("tbody tr").filter({ hasText: "E2E-COL Missed Promise" });
  await expect(customerRow).toContainText("2,500");
  await expect(customerRow).toContainText("2 overdue invoices");
  await expect(customerRow).toContainText("45 days");
  await expect(customerRow).toContainText("No contact yet");
  await expect(missedRow).toContainText("60 days");
  await expect(missedRow).toContainText("Email · Promised to pay");
  await expect(missedRow).toContainText("Missed");
  await expect(missedRow).toContainText("Follow up now");

  // 2. Log a phone call where the customer promises to pay: the request
  //    carries exactly the contract fields, and the follow-up then shows
  //    in the customer's history and on the overview row.
  await customerRow.getByRole("button", { name: "Log follow-up", exact: true }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByRole("heading", { name: "Log a follow-up with E2E-COL Customer" })).toBeVisible();
  await form.getByLabel("Contact date").fill(today);
  await form.getByLabel("Channel").selectOption("CALL");
  await form.getByLabel("Outcome").selectOption("PROMISED_TO_PAY");
  await form.getByLabel("Promised payment date").fill(promisedDate);
  await form.getByLabel("Promised amount (base currency)").fill("1500.50");
  await form.getByLabel("Next follow-up").fill(nextFollowUpOn);
  await form.getByLabel("Note").fill("E2E-COL promised to pay next week");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Follow-up saved" })).toBeVisible();

  expect(writes).toHaveLength(1);
  expect(writes[0]!.path).toBe("/customers/9/collection-follow-ups");
  expect(writes[0]!.key).toBeTruthy();
  expect(writes[0]!.body).toEqual({
    contactedOn: today,
    channel: "CALL",
    outcome: "PROMISED_TO_PAY",
    note: "E2E-COL promised to pay next week",
    promisedPaymentDate: promisedDate,
    promisedAmount: "1500.50",
    nextFollowUpOn,
  });
  await expect(customerRow).toContainText("Phone call · Promised to pay");
  await expect(customerRow).toContainText("Pending");

  await customerRow.getByRole("button", { name: "History", exact: true }).click();
  const history = page.getByRole("dialog");
  await expect(history.getByRole("heading", { name: "Follow-ups with E2E-COL Customer" })).toBeVisible();
  const entry = history.locator("li").filter({ hasText: "E2E-COL promised to pay next week" });
  await expect(entry).toContainText("Phone call · Promised to pay");
  await expect(entry).toContainText(promisedDate);

  // 3. Voiding sends the follow-up's version with the reason, and the
  //    entry stays in the history marked voided with that reason.
  await entry.getByRole("button", { name: "Void", exact: true }).click();
  const voidQuestion = page.getByRole("dialog", { name: "Void this follow-up" });
  await expect(voidQuestion).toBeVisible();
  await voidQuestion.getByLabel("Reason").fill("E2E-COL logged by mistake");
  await voidQuestion.getByRole("button", { name: "Void follow-up", exact: true }).click();
  await expect(entry).toContainText("Voided: E2E-COL logged by mistake");
  expect(nativeDialogs).toEqual([]);
  await expect(entry.getByRole("button", { name: "Void", exact: true })).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]!.path).toBe("/collection-follow-ups/82/void");
  expect(writes[1]!.key).toBeTruthy();
  expect(writes[1]!.body).toEqual({ version: 1, reason: "E2E-COL logged by mistake" });

  // 4. The panel contacted nobody and posted nothing: the only writes in
  //    the whole session are the two collection commands, and no request
  //    went to a journal, mail, or messaging path.
  expect(writes.map((write) => `${write.method} ${write.path}`)).toEqual([
    "POST /customers/9/collection-follow-ups",
    "POST /collection-follow-ups/82/void",
  ]);
  expect(seenPaths.filter((seen) => /journal|mail|email|message|send/iu.test(seen))).toEqual([]);
});
