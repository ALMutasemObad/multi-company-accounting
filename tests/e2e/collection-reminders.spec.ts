import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-140 automatic collection reminders, through the real UI with a mocked
 * API whose state lives only in this test. Every mock body carries all the
 * required fields of its contract schema in packages/contracts/openapi.yaml
 * (CollectionReminderPolicy, CollectionReminder, CollectionReminderOptOut,
 * CollectionReminderPreview, and the overview row's lastReminder,
 * reminderOptedOut and hasEmail) with no invented fields. Delivery stays in
 * LOG (test) mode, so nothing here sends mail or enables reminders for a
 * real company; the only writes are the reminder commands themselves.
 */
const managePermissions = ["sales_invoices.view", "collections.view", "collections.manage", "collections.reminders.manage"];
const viewPermissions = ["sales_invoices.view", "collections.view"];

const isoDay = (offsetDays: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

type Policy = {
  enabled: boolean;
  firstReminderDays: number;
  repeatEveryDays: number;
  minPastDueAmount: string | null;
  pauseWhilePromised: boolean;
  sendHour: number;
  subjectTemplate: string;
  bodyTemplate: string;
  replyToEmail: string | null;
  lastRunOn: string | null;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; displayName: string } | null;
  timezone: string;
  deliveryMode: "EMAIL" | "LOG";
  placeholders: string[];
};

type OptOut = {
  customerId: string;
  customerCode: string;
  customerName: string;
  reason: string;
  createdAt: string;
  createdBy: { id: string; displayName: string };
};

type Reminder = {
  id: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  runDate: string;
  trigger: "SCHEDULED" | "MANUAL";
  requestedBy: { id: string; displayName: string } | null;
  recipientEmail: string;
  pastDue: string;
  totalOutstanding: string;
  overdueInvoices: number;
  oldestDaysOverdue: number;
  currencyCode: string;
  status: "QUEUED" | "SENT" | "SIMULATED" | "SKIPPED" | "FAILED";
  failureCode: string | null;
  processedAt: string | null;
  createdAt: string;
};

const customers = [
  { id: "9", code: "CUS-000009", name: "E2E-REM Customer", email: "customer@e2e-rem.example", pastDue: "2500.0000", totalOutstanding: "3200.0000", overdueInvoices: 2, oldestDaysOverdue: 45 },
  { id: "10", code: "CUS-000010", name: "E2E-REM No Email", email: null, pastDue: "900.0000", totalOutstanding: "900.0000", overdueInvoices: 1, oldestDaysOverdue: 60 },
  { id: "11", code: "CUS-000011", name: "E2E-REM Excluded", email: "excluded@e2e-rem.example", pastDue: "700.0000", totalOutstanding: "700.0000", overdueInvoices: 1, oldestDaysOverdue: 30 },
] as const;

async function setup(
  page: Page,
  options: { permissions?: readonly string[]; policyConflictOnce?: boolean } = {},
) {
  const today = isoDay(0);
  const policy: Policy = {
    enabled: false,
    firstReminderDays: 7,
    repeatEveryDays: 7,
    minPastDueAmount: null,
    pauseWhilePromised: true,
    sendHour: 9,
    subjectTemplate: "Reminder from {{companyName}}",
    bodyTemplate: "Dear {{customerName}}, {{pastDue}} {{currency}} is overdue as of {{asOf}}.",
    replyToEmail: null,
    lastRunOn: isoDay(-1),
    version: 3,
    updatedAt: `${isoDay(-1)}T06:00:00.000Z`,
    updatedBy: { id: "1", displayName: "E2E User" },
    timezone: "Asia/Riyadh",
    deliveryMode: "LOG",
    placeholders: ["customerName", "companyName", "pastDue", "totalOutstanding", "currency", "asOf", "oldestDaysOverdue"],
  };
  const optOuts: OptOut[] = [
    {
      customerId: "11",
      customerCode: "CUS-000011",
      customerName: "E2E-REM Excluded",
      reason: "E2E-REM asked to stop",
      createdAt: `${isoDay(-5)}T08:00:00.000Z`,
      createdBy: { id: "1", displayName: "E2E User" },
    },
  ];
  const reminder = (index: number, status: Reminder["status"], extra: Partial<Reminder> = {}): Reminder => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    customerId: "9",
    customerCode: "CUS-000009",
    customerName: "E2E-REM Customer",
    runDate: isoDay(-index),
    trigger: "SCHEDULED",
    requestedBy: null,
    recipientEmail: `${status.toLowerCase()}@e2e-rem.example`,
    pastDue: "2500.0000",
    totalOutstanding: "3200.0000",
    overdueInvoices: 2,
    oldestDaysOverdue: 45,
    currencyCode: "SAR",
    status,
    failureCode: null,
    processedAt: status === "QUEUED" ? null : `${isoDay(-index)}T09:05:00.000Z`,
    createdAt: `${isoDay(-index)}T09:00:00.000Z`,
    ...extra,
  });
  const log: Reminder[] = [
    reminder(1, "QUEUED", { trigger: "MANUAL", requestedBy: { id: "1", displayName: "E2E User" } }),
    reminder(2, "SENT"),
    reminder(3, "SIMULATED"),
    reminder(4, "SKIPPED"),
    reminder(5, "FAILED", { failureCode: "SMTP_REJECTED" }),
  ];
  const writes: Array<{ path: string; method: string; body: Record<string, unknown>; key: string | undefined }> = [];
  let conflictPending = options.policyConflictOnce ?? false;

  const overview = (asOf: string) => ({
    asOf,
    currency: "SAR",
    totals: { customers: 3, pastDue: "4100.0000", followUpsDue: 0, missedPromises: 0 },
    data: customers.map((customer) => ({
      customerId: customer.id,
      customerCode: customer.code,
      customerName: customer.name,
      totalOutstanding: customer.totalOutstanding,
      pastDue: customer.pastDue,
      overdueInvoices: customer.overdueInvoices,
      oldestDaysOverdue: customer.oldestDaysOverdue,
      lastFollowUp: null,
      nextFollowUpOn: null,
      followUpDue: false,
      promise: null,
      lastReminder:
        customer.id === "9" ? { runDate: isoDay(-2), status: "SENT", trigger: "SCHEDULED" } : null,
      reminderOptedOut: optOuts.some((row) => row.customerId === customer.id),
      hasEmail: customer.email !== null,
    })),
  });

  const preview = (customerId: string) => {
    const customer = customers.find((candidate) => candidate.id === customerId)!;
    const optedOut = optOuts.some((row) => row.customerId === customerId);
    const lines = [
      { documentNumber: "INV-000101", documentDate: isoDay(-75), dueDate: isoDay(-45), daysOverdue: 45, total: "1800.0000", outstanding: "1800.0000" },
      { documentNumber: "INV-000102", documentDate: isoDay(-40), dueDate: isoDay(-10), daysOverdue: 10, total: "1400.0000", outstanding: "700.0000" },
    ];
    return {
      asOf: today,
      recipientEmail: customer.email,
      replyToEmail: policy.replyToEmail,
      subject: `Reminder from ${e2eCompany.name}`,
      text: [
        `Dear ${customer.name}, 2,500.00 SAR is overdue as of ${today}.`,
        "",
        "INV-000101 | " + `${isoDay(-45)} | 45 | 1,800.00`,
        "INV-000102 | " + `${isoDay(-10)} | 10 | 700.00`,
        "",
        "Past due: 2,500.00 SAR",
      ].join("\n"),
      lines,
      pastDue: customer.pastDue,
      totalOutstanding: customer.totalOutstanding,
      currency: "SAR",
      optedOut,
      deliveryMode: policy.deliveryMode,
      problem: optedOut ? "CUSTOMER_OPTED_OUT" : customer.email === null ? "CUSTOMER_HAS_NO_EMAIL" : null,
    };
  };

  await mockWave4Api(page, {
    permissions: options.permissions ?? managePermissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body, url, headers } = request;
      if (method !== "GET") writes.push({ path, method, body, key: headers["idempotency-key"] });
      if (path === "/collections/overview" && method === "GET") {
        await respond.json(overview(url.searchParams.get("asOf") ?? today));
        return true;
      }
      if (path === "/collections/reminder-policy" && method === "GET") {
        await respond.json(policy);
        return true;
      }
      if (path === "/collections/reminder-policy" && method === "PUT") {
        if (conflictPending || body.version !== policy.version) {
          conflictPending = false;
          await respond.json({ status: 409, code: "VERSION_CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        Object.assign(policy, {
          enabled: body.enabled,
          firstReminderDays: body.firstReminderDays,
          repeatEveryDays: body.repeatEveryDays,
          minPastDueAmount: body.minPastDueAmount ?? null,
          pauseWhilePromised: body.pauseWhilePromised,
          sendHour: body.sendHour,
          subjectTemplate: body.subjectTemplate,
          bodyTemplate: body.bodyTemplate,
          replyToEmail: body.replyToEmail ?? null,
          version: policy.version + 1,
          updatedAt: `${today}T10:00:00.000Z`,
          updatedBy: { id: "1", displayName: "E2E User" },
        });
        await respond.json(policy);
        return true;
      }
      if (path === "/collections/reminder-opt-outs" && method === "GET") {
        await respond.json({ data: optOuts });
        return true;
      }
      if (path === "/collections/reminders" && method === "GET") {
        await respond.json({ data: log, meta: listMeta(log.length) });
        return true;
      }
      const previewMatch = /^\/customers\/(\d+)\/collection-reminders\/preview$/u.exec(path);
      if (previewMatch && method === "GET") {
        await respond.json(preview(previewMatch[1]!));
        return true;
      }
      const sendMatch = /^\/customers\/(\d+)\/collection-reminders$/u.exec(path);
      if (sendMatch && method === "POST") {
        const customer = customers.find((candidate) => candidate.id === sendMatch[1])!;
        const queued = reminder(9, "QUEUED", {
          customerId: customer.id,
          customerCode: customer.code,
          customerName: customer.name,
          runDate: today,
          trigger: "MANUAL",
          requestedBy: { id: "1", displayName: "E2E User" },
          recipientEmail: customer.email ?? "",
          createdAt: `${today}T10:00:00.000Z`,
        });
        log.unshift(queued);
        await respond.json(queued, 201);
        return true;
      }
      const optOutMatch = /^\/customers\/(\d+)\/collection-reminder-opt-out$/u.exec(path);
      if (optOutMatch && method === "POST") {
        const customer = customers.find((candidate) => candidate.id === optOutMatch[1])!;
        const row: OptOut = {
          customerId: customer.id,
          customerCode: customer.code,
          customerName: customer.name,
          reason: String(body.reason),
          createdAt: `${today}T10:00:00.000Z`,
          createdBy: { id: "1", displayName: "E2E User" },
        };
        optOuts.push(row);
        await respond.json(row, 201);
        return true;
      }
      if (optOutMatch && method === "DELETE") {
        const index = optOuts.findIndex((row) => row.customerId === optOutMatch[1]);
        if (index >= 0) optOuts.splice(index, 1);
        await respond.empty();
        return true;
      }
      return false;
    },
  });

  await page.goto("/#sales");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Collection follow-ups" })).toBeVisible();
  const panel = page.locator("section.collection-reminders");
  await expect(panel.getByRole("heading", { name: "Automatic collection reminders" })).toBeVisible();
  return { writes, panel, today };
}

const customerRow = (page: Page, name: string) => page.locator("tbody tr").filter({ hasText: name }).first();

test("shows the LOG test-mode notice and saves the policy with its current version (ADR-140)", async ({ page }) => {
  const { writes, panel } = await setup(page);

  // Email is in test mode, and the form starts from the loaded policy.
  await expect(panel.getByText("Email here is in test mode: reminders are built and logged but reach no customer.")).toBeVisible();
  await expect(panel.getByLabel("First reminder after days overdue")).toHaveValue("7");
  await expect(panel.getByLabel("Send scheduled reminders every day")).not.toBeChecked();

  await panel.getByLabel("Send scheduled reminders every day").check();
  await panel.getByLabel("First reminder after days overdue").fill("5");
  await panel.getByLabel("Repeat every (days)").fill("3");
  await panel.getByLabel("Send hour (0 to 23), Asia/Riyadh time").fill("10");
  await panel.getByLabel("Smallest overdue amount to remind (optional)").fill("100.50");
  await panel.getByLabel("Pause while the customer has a promise to pay that is not yet due").uncheck();
  await panel.getByLabel("Reply-to address (optional)").fill("collections@e2e-rem.example");
  await panel.getByLabel("Subject", { exact: true }).fill("Overdue balance at {{companyName}}");
  await panel.locator("textarea").fill("Dear {{customerName}}, please settle {{pastDue}} {{currency}}.");
  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reminder settings saved" })).toBeVisible();

  // The PUT body is exactly reminderPolicyRequest's shape, version included.
  expect(writes).toHaveLength(1);
  expect(writes[0]!.method).toBe("PUT");
  expect(writes[0]!.path).toBe("/collections/reminder-policy");
  expect(writes[0]!.body).toEqual({
    version: 3,
    enabled: true,
    firstReminderDays: 5,
    repeatEveryDays: 3,
    minPastDueAmount: "100.50",
    pauseWhilePromised: false,
    sendHour: 10,
    subjectTemplate: "Overdue balance at {{companyName}}",
    bodyTemplate: "Dear {{customerName}}, please settle {{pastDue}} {{currency}}.",
    replyToEmail: "collections@e2e-rem.example",
  });

  // Saving again sends the version the server returned, not the stale one.
  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]!.body.version).toBe(4);
});

test("refuses an unknown template placeholder before sending, then surfaces a 409 version conflict (ADR-140)", async ({ page }) => {
  const { writes, panel } = await setup(page, { policyConflictOnce: true });

  await panel.getByLabel("Subject", { exact: true }).fill("Reminder for {{invoiceNumber}}");
  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(
    "The template has an unknown placeholder. Use only the ones listed under the message.",
  );
  expect(writes).toHaveLength(0);

  // A valid template reaches the server, whose 409 is shown translated and
  // keeps the edited draft for a retry.
  await panel.getByLabel("Subject", { exact: true }).fill("Overdue balance at {{companyName}}");
  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText("Another user changed this record. Refresh and try again.");
  await expect(panel.getByLabel("Subject", { exact: true })).toHaveValue("Overdue balance at {{companyName}}");
  expect(writes).toHaveLength(1);

  await panel.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reminder settings saved" })).toBeVisible();
  expect(writes).toHaveLength(2);
});

test("previews the message and invoice lines, and send-now retries with the same idempotency key after a network failure (ADR-140)", async ({ page }) => {
  const { writes } = await setup(page);

  // The wave-4 shell cannot drop a request, so the network failure is
  // injected in front of it: the first send attempt is aborted after its
  // Idempotency-Key is captured, later attempts fall through to the mock.
  const attempts: Array<string | undefined> = [];
  let failNextSend = true;
  await page.route("**/api/v1/customers/9/collection-reminders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    attempts.push(route.request().headers()["idempotency-key"]);
    if (failNextSend) {
      failNextSend = false;
      return route.abort("failed");
    }
    return route.fallback();
  });

  await customerRow(page, "E2E-REM Customer").getByRole("button", { name: "Reminder", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Reminder for E2E-REM Customer" });
  await expect(preview).toBeVisible();
  await expect(preview.getByText("Email here is in test mode: reminders are built and logged but reach no customer.")).toBeVisible();
  await expect(preview).toContainText("customer@e2e-rem.example");
  await expect(preview).toContainText(`Subject: Reminder from ${e2eCompany.name}`);
  await expect(preview).toContainText("Dear E2E-REM Customer, 2,500.00 SAR is overdue");
  await expect(preview).toContainText("INV-000101");
  await expect(preview).toContainText("INV-000102");
  await expect(preview).toContainText("1,800.00");
  const sendNow = preview.getByRole("button", { name: "Send now", exact: true });
  await expect(sendNow).toBeEnabled();

  // First attempt dies on the network: the preview stays open for a retry
  // and nothing reached the mock.
  await sendNow.click();
  const question = page.getByRole("dialog", { name: "Send the reminder now" });
  await expect(question).toContainText("Email here is in test mode: the reminder for customer@e2e-rem.example is built and logged but not delivered.");
  await question.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => attempts.length).toBe(1);
  await expect(sendNow).toBeEnabled();
  expect(attempts[0]).toBeTruthy();
  expect(writes.filter((write) => write.path === "/customers/9/collection-reminders")).toHaveLength(0);

  // The retry reuses the same key and lands exactly once.
  await sendNow.click();
  await page.getByRole("dialog", { name: "Send the reminder now" }).getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The reminder is queued" })).toBeVisible();
  await expect(preview).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  const sends = writes.filter((write) => write.path === "/customers/9/collection-reminders");
  expect(sends).toHaveLength(1);
  expect(sends[0]!.method).toBe("POST");
  expect(sends[0]!.key).toBe(attempts[0]);
});

test("disables send-now with the reason for a customer without email and for an excluded customer (ADR-140)", async ({ page }) => {
  const { writes } = await setup(page);

  await customerRow(page, "E2E-REM No Email").getByRole("button", { name: "Reminder", exact: true }).click();
  const noEmail = page.getByRole("dialog", { name: "Reminder for E2E-REM No Email" });
  await expect(noEmail.getByRole("alert")).toHaveText("The customer has no email. Add one on the customers page.");
  await expect(noEmail.getByRole("button", { name: "Send now", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(noEmail).toHaveCount(0);

  await customerRow(page, "E2E-REM Excluded").getByRole("button", { name: "Reminder", exact: true }).click();
  const excluded = page.getByRole("dialog", { name: "Reminder for E2E-REM Excluded" });
  await expect(excluded.getByRole("alert")).toHaveText("This customer is excluded from reminders.");
  await expect(excluded.getByRole("button", { name: "Send now", exact: true })).toBeDisabled();
  await expect(excluded.getByRole("button", { name: "Exclude from reminders", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(excluded).toHaveCount(0);

  expect(writes).toHaveLength(0);
});

test("excludes a customer with a reason, then includes them again (ADR-140)", async ({ page }) => {
  const { writes, panel } = await setup(page);

  await customerRow(page, "E2E-REM Customer").getByRole("button", { name: "Reminder", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Reminder for E2E-REM Customer" });
  await preview.getByRole("button", { name: "Exclude from reminders", exact: true }).click();
  const question = page.getByRole("dialog", { name: "Exclude the customer from reminders" });
  await expect(question).toContainText("E2E-REM Customer will get no scheduled or manual reminder until you include them again.");
  await question.getByLabel("Reason").fill("E2E-REM paying by cheque");
  await question.getByRole("button", { name: "Exclude", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The customer is excluded from reminders" })).toBeVisible();
  await expect(preview).toHaveCount(0);

  // The exclusion shows in the panel list and on the overview row.
  const excludedItem = panel.locator("li").filter({ hasText: "E2E-REM Customer" });
  await expect(excludedItem).toContainText("E2E-REM paying by cheque");
  await expect(customerRow(page, "E2E-REM Customer")).toContainText("Excluded");

  await excludedItem.getByRole("button", { name: "Include again", exact: true }).click();
  const includeQuestion = page.getByRole("dialog", { name: "Include the customer again" });
  await expect(includeQuestion).toContainText("E2E-REM Customer will get scheduled reminders again while overdue.");
  await includeQuestion.getByRole("button", { name: "Include again", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The customer is included again" })).toBeVisible();
  await expect(panel.locator("li").filter({ hasText: "E2E-REM Customer" })).toHaveCount(0);
  await expect(customerRow(page, "E2E-REM Customer")).not.toContainText("Excluded");

  expect(writes.map((write) => `${write.method} ${write.path}`)).toEqual([
    "POST /customers/9/collection-reminder-opt-out",
    "DELETE /customers/9/collection-reminder-opt-out",
  ]);
  expect(writes[0]!.body).toEqual({ reason: "E2E-REM paying by cheque" });
});

test("shows the last reminder, exclusion and no-email labels, and the log in all five statuses (ADR-140)", async ({ page }) => {
  const { panel } = await setup(page);

  await expect(customerRow(page, "E2E-REM Customer")).toContainText(isoDay(-2));
  await expect(customerRow(page, "E2E-REM Customer")).toContainText("Sent");
  await expect(customerRow(page, "E2E-REM No Email")).toContainText("No email on file");
  await expect(customerRow(page, "E2E-REM Excluded")).toContainText("Excluded");
  await expect(panel.locator("li").filter({ hasText: "E2E-REM Excluded" })).toContainText("E2E-REM asked to stop");

  const log = panel.getByRole("region", { name: "Reminder log" });
  const statusOf = async (recipient: string) =>
    log.locator("tbody tr").filter({ hasText: recipient });
  await expect(await statusOf("queued@e2e-rem.example")).toContainText("Sending");
  await expect(await statusOf("queued@e2e-rem.example")).toContainText("Manual: E2E User");
  await expect(await statusOf("sent@e2e-rem.example")).toContainText("Sent");
  await expect(await statusOf("sent@e2e-rem.example")).toContainText("Scheduled");
  await expect(await statusOf("simulated@e2e-rem.example")).toContainText("Test only (not sent)");
  await expect(await statusOf("skipped@e2e-rem.example")).toContainText("Skipped");
  await expect(await statusOf("failed@e2e-rem.example")).toContainText("Failed");
  await expect(await statusOf("failed@e2e-rem.example")).toContainText("SMTP_REJECTED");
});

test("hides save, send and exclude actions without collections.reminders.manage (ADR-140)", async ({ page }) => {
  const { writes, panel } = await setup(page, { permissions: viewPermissions });

  // The setup and log are readable, but nothing can be changed.
  await expect(panel.getByText("Email here is in test mode: reminders are built and logged but reach no customer.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Save settings", exact: true })).toHaveCount(0);
  await expect(panel.getByLabel("First reminder after days overdue")).toBeDisabled();
  await expect(panel.getByRole("button", { name: "Include again", exact: true })).toHaveCount(0);
  await expect(customerRow(page, "E2E-REM Customer").getByRole("button", { name: "Log follow-up", exact: true })).toHaveCount(0);

  await customerRow(page, "E2E-REM Customer").getByRole("button", { name: "Reminder", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Reminder for E2E-REM Customer" });
  await expect(preview).toContainText("INV-000101");
  await expect(preview.getByRole("button", { name: "Send now", exact: true })).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "Exclude from reminders", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  expect(writes).toHaveLength(0);
});
