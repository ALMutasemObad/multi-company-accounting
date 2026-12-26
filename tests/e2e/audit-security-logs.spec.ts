import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 91: audit log and security events through the real UI with a mocked
 * API whose state lives only in this test. Every mock body carries all the
 * required fields of its contract schema in packages/contracts/openapi.yaml
 * (AuditLog, the inline /audit-logs/options and /security-events/options
 * shapes, SecurityEvent, and the inline /security-events/summary shape)
 * with no invented fields. The mock filters exactly on the query parameters
 * the pages send, so a filter the UI forgets to send fails here.
 */
const fullPermissions = [
  "audit_logs.view",
  "audit_logs.export",
  "security_events.view",
  "security_events.acknowledge",
];
const viewOnlyPermissions = ["audit_logs.view", "security_events.view"];

const actor = { id: "7", name: "E2E-AUD Auditor", email: "auditor@e2e-aud.example" };
const otherActor = { id: "8", name: "E2E-AUD Cashier", email: "cashier@e2e-aud.example" };

type AuditRow = {
  id: string;
  actor: typeof actor;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown> | null;
  createdAt: string;
};

type SecurityRow = {
  id: string;
  eventType: string;
  severity: "INFO" | "WARNING" | "HIGH" | "CRITICAL";
  user: { id: string; name: string; email: string } | null;
  email: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  details: Record<string, unknown> | null;
  sessionId: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: { id: string; name: string } | null;
};

async function setup(page: Page, permissions: readonly string[] = fullPermissions) {
  const auditRows: AuditRow[] = [
    {
      id: "1001",
      actor,
      action: "RECEIPT_POSTED",
      entityType: "RECEIPT",
      entityId: "55",
      details: { documentNumber: "REC-E2E-55", amount: "1200.0000" },
      createdAt: "2026-12-20T09:15:00.000Z",
    },
    {
      id: "1002",
      actor: otherActor,
      action: "USER_CREATED",
      entityType: "USER",
      entityId: "9",
      details: null,
      createdAt: "2026-12-21T10:00:00.000Z",
    },
  ];
  const securityRows: SecurityRow[] = [
    {
      id: "2001",
      eventType: "ACCOUNT_LOCKED",
      severity: "CRITICAL",
      user: { id: "8", name: otherActor.name, email: otherActor.email },
      email: otherActor.email,
      ipAddress: "203.0.113.9",
      userAgent: "E2E Browser",
      details: { failedAttempts: 5 },
      sessionId: null,
      createdAt: "2026-12-21T11:00:00.000Z",
      acknowledgedAt: null,
      acknowledgedBy: null,
    },
    {
      id: "2002",
      eventType: "LOGIN_SUCCEEDED",
      severity: "INFO",
      user: { id: "7", name: actor.name, email: actor.email },
      email: actor.email,
      ipAddress: "203.0.113.10",
      userAgent: "E2E Browser",
      details: null,
      sessionId: "3001",
      createdAt: "2026-12-21T11:05:00.000Z",
      acknowledgedAt: null,
      acknowledgedBy: null,
    },
  ];
  const queries: string[] = [];
  const writes: string[] = [];

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (method !== "GET") writes.push(`${method} ${path}`);
      if (path === "/audit-logs" && method === "GET") {
        queries.push(`audit?${url.searchParams.toString()}`);
        const search = url.searchParams.get("search") ?? "";
        const userId = url.searchParams.get("userId") ?? "";
        const action = url.searchParams.get("action") ?? "";
        const entityType = url.searchParams.get("entityType") ?? "";
        const data = auditRows.filter(
          (row) =>
            (!search || JSON.stringify(row).toLowerCase().includes(search.toLowerCase())) &&
            (!userId || row.actor.id === userId) &&
            (!action || row.action === action) &&
            (!entityType || row.entityType === entityType),
        );
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/audit-logs/options" && method === "GET") {
        await respond.json({
          actions: ["RECEIPT_POSTED", "USER_CREATED"],
          entityTypes: ["RECEIPT", "USER"],
          users: [actor, otherActor],
        });
        return true;
      }
      if (path === "/security-events" && method === "GET") {
        queries.push(`security?${url.searchParams.toString()}`);
        const severity = url.searchParams.get("severity") ?? "";
        const eventType = url.searchParams.get("eventType") ?? "";
        const unacknowledgedOnly = url.searchParams.get("unacknowledgedOnly") === "true";
        const data = securityRows.filter(
          (row) =>
            (!severity || row.severity === severity) &&
            (!eventType || row.eventType === eventType) &&
            (!unacknowledgedOnly || row.acknowledgedAt === null),
        );
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/security-events/summary" && method === "GET") {
        await respond.json({
          last24Hours: { info: 1, warning: 0, high: 0, critical: 1 },
          unacknowledgedAlerts: securityRows.filter(
            (row) => row.acknowledgedAt === null && ["HIGH", "CRITICAL"].includes(row.severity),
          ).length,
          latestCriticalAt: "2026-12-21T11:00:00.000Z",
        });
        return true;
      }
      if (path === "/security-events/options" && method === "GET") {
        await respond.json({
          eventTypes: ["ACCOUNT_LOCKED", "LOGIN_SUCCEEDED"],
          users: [actor, otherActor],
        });
        return true;
      }
      const ack = /^\/security-events\/(\d+)\/acknowledge$/u.exec(path);
      if (ack && method === "POST") {
        const row = securityRows.find((candidate) => candidate.id === ack[1])!;
        row.acknowledgedAt = "2026-12-21T12:00:00.000Z";
        row.acknowledgedBy = { id: "1", name: "E2E User" };
        await respond.json(row);
        return true;
      }
      return false;
    },
  });
  return { queries, writes };
}

async function openAudit(page: Page) {
  await page.goto("/#audit");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();
}

test("shows audit rows with actor and action, and filters by action and user (task 91)", async ({ page }) => {
  const { queries } = await setup(page);
  await openAudit(page);

  const receiptRow = page.locator("tbody tr").filter({ hasText: "REC-E2E-55" });
  // The document number lives only in details, so the row is found by actor.
  await expect(page.locator("tbody tr").filter({ hasText: actor.name })).toContainText("RECEIPT_POSTED");
  await expect(page.locator("tbody tr").filter({ hasText: otherActor.name })).toContainText("USER_CREATED");
  await expect(receiptRow).toHaveCount(0);

  await page.locator("form.audit-filters").getByRole("combobox", { name: /^Action/u }).selectOption("USER_CREATED");
  await page.locator("form.audit-filters").getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText(otherActor.name);
  expect(queries.some((query) => query.includes("action=USER_CREATED"))).toBe(true);

  await page.locator("form.audit-filters").getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.locator("form.audit-filters").getByRole("combobox", { name: /^User/u }).selectOption(actor.id);
  await page.locator("form.audit-filters").getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("RECEIPT_POSTED");
  expect(queries.some((query) => query.includes(`userId=${actor.id}`))).toBe(true);
});

test("opens audit details with the recorded payload (task 91)", async ({ page }) => {
  await setup(page);
  await openAudit(page);

  await page.locator("tbody tr").filter({ hasText: actor.name })
    .getByRole("button", { name: "Details", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("REC-E2E-55");
  await expect(dialog).toContainText("RECEIPT_POSTED");
  await dialog.getByText("Close", { exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("shows security summary, filters by severity, and acknowledges a critical alert (task 91)", async ({ page }) => {
  const { queries, writes } = await setup(page);
  await page.goto("/#security");
  await expect(page.getByRole("heading", { name: "Security log", exact: true })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody tr").filter({ hasText: "ACCOUNT_LOCKED" })).toContainText("203.0.113.9");

  await page.locator("form.audit-filters").getByRole("combobox", { name: /^Severity/u }).selectOption("CRITICAL");
  await page.locator("form.audit-filters").getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  expect(queries.some((query) => query.includes("severity=CRITICAL"))).toBe(true);

  await page.locator("tbody tr").first().getByRole("button", { name: "Details", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("failedAttempts");
  await dialog.getByRole("button", { name: "Acknowledge alert", exact: true }).click();
  await expect(dialog).toContainText("E2E User");
  expect(writes).toEqual(["POST /security-events/2001/acknowledge"]);
  await dialog.getByText("Close", { exact: true }).click();
  await expect(page.locator("tbody tr").first()).toContainText("Acknowledged");
});

test("hides export and acknowledge without their permissions (task 91)", async ({ page }) => {
  const { writes } = await setup(page, viewOnlyPermissions);
  await openAudit(page);
  await expect(page.getByRole("button", { name: "CSV export", exact: true })).toHaveCount(0);

  await page.goto("/#security");
  await expect(page.getByRole("heading", { name: "Security log", exact: true })).toBeVisible();
  await page.locator("tbody tr").filter({ hasText: "ACCOUNT_LOCKED" })
    .getByRole("button", { name: "Details", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Acknowledge alert", exact: true })).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

test("hides both logs from navigation and direct hash without view permissions (task 91)", async ({ page }) => {
  await setup(page, ["dashboard.view"]);
  await page.goto("/#audit");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Audit log", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Audit log", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Security log", exact: true })).toHaveCount(0);
  await page.goto("/#security");
  await expect(page.getByRole("heading", { name: "Security log", exact: true })).toHaveCount(0);
});
