import { expect, test } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// ADR-043/ADR-044: a count session captures book balances, a line whose
// variance is over the recount threshold needs a matching second count before
// submission, and a submitted/approved session can be reopened with a reason
// (a settled one cannot, so reopening happens before settlement here). The
// API is mocked with the real OpenAPI shapes; the UI is the real one.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = [
  "warehouses.view",
  "inventory_movements.view",
  "inventory_counts.enter",
  "inventory_counts.manage",
];

const warehouse = { id: "42", branchId: null, code: "E2E-IC-WH", nameAr: "مستودع الجرد", nameEn: "E2E-IC Warehouse", address: null, isActive: true, version: 0 };

test("creates a count session, counts quantities, confirms an over-threshold line with a matching second count, submits, approves, reopens with a reason, then resubmits, approves and settles", async ({ page }) => {
  let status: "DRAFT" | "SUBMITTED" | "APPROVED" | "SETTLED" = "DRAFT";
  let version = 0;
  let countDate = "";
  let created = false;
  let approvedByName: string | null = null;
  let settlement: { date: string; settledAt: string; surplusMovementId: string | null; shortageMovementId: string | null } | null = null;
  const mutations: string[] = [];
  const bodies: Record<string, unknown> = {};
  const idempotencyKeys: Record<string, string | null> = {};

  // Book 10 counted 4: variance -6, over the recount threshold, so the line
  // needs a second count. Book 20 counted 20: no variance.
  const lines = [
    {
      id: "81", inventoryItemId: "43", code: "E2E-IC-ITEM-A", barcode: "E2E-IC-BC-A", title: "E2E-IC Shortage title",
      unitCode: "PCS", location: "E2E-IC-Aisle 1", shelf: "S1",
      bookQuantity: "10.000000", bookUnitCostBase: "5.00000000", bookValueBase: "50.0000",
      countedQuantity: null as string | null, varianceQuantity: null as string | null, varianceReason: null as string | null,
      countedByName: null as string | null, countedAt: null as string | null, version: 0,
      recountRequired: false, recountPending: false,
      recountQuantity: null as string | null, recountByName: null as string | null, recountAt: null as string | null,
    },
    {
      id: "82", inventoryItemId: "44", code: "E2E-IC-ITEM-B", barcode: "E2E-IC-BC-B", title: "E2E-IC Exact title",
      unitCode: "PCS", location: "E2E-IC-Aisle 2", shelf: "S2",
      bookQuantity: "20.000000", bookUnitCostBase: "2.00000000", bookValueBase: "40.0000",
      countedQuantity: null as string | null, varianceQuantity: null as string | null, varianceReason: null as string | null,
      countedByName: null as string | null, countedAt: null as string | null, version: 0,
      recountRequired: false, recountPending: false,
      recountQuantity: null as string | null, recountByName: null as string | null, recountAt: null as string | null,
    },
  ];
  const summary = () => ({
    total: lines.length,
    counted: lines.filter((line) => line.countedQuantity !== null).length,
    remaining: lines.filter((line) => line.countedQuantity === null).length,
    surplus: lines.filter((line) => Number(line.varianceQuantity) > 0).length,
    shortage: lines.filter((line) => Number(line.varianceQuantity) < 0).length,
    conflicts: 0,
    countedCopies: lines.reduce((sum, line) => sum + Number(line.countedQuantity ?? 0), 0).toFixed(6),
    recountPending: lines.filter((line) => line.recountPending).length,
  });
  const session = () => ({
    id: "71",
    warehouseId: warehouse.id,
    countDate,
    snapshotAt: `${countDate}T08:00:00.000Z`,
    status,
    version,
    cutoff: { receipt: { id: "91", number: "GRN-E2E-IC-1" }, issue: null },
    submittedAt: status === "DRAFT" ? null : `${countDate}T10:00:00.000Z`,
    approvedAt: status === "APPROVED" || status === "SETTLED" ? `${countDate}T11:00:00.000Z` : null,
    approvedByName,
    settlement,
    committee: [],
    summary: summary(),
    varianceApproval: { valueBase: "30.0000", pending: false },
  });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) => route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/warehouses") return json({ data: [warehouse], meta: meta(1) });

    if (path === "/inventory-count-sessions" && method === "POST") {
      const body = request.postDataJSON() as { warehouseId: string; countDate: string };
      bodies.create = body;
      idempotencyKeys.create = request.headers()["idempotency-key"] ?? null;
      countDate = body.countDate;
      created = true;
      return json(session(), 201);
    }
    if (path === "/inventory-count-sessions") return json({ data: created ? [session()] : [], meta: meta(created ? 1 : 0) });
    if (path === "/inventory-count-sessions/71") return json(session());
    if (path === "/inventory-count-sessions/71/lines") return json({ data: lines, meta: meta(lines.length), summary: summary() });
    if (path === "/inventory-count-sessions/71/daily-activity") {
      return json({ day: url.searchParams.get("day"), countedCopies: summary().countedCopies, countedTitles: summary().counted });
    }
    if (path === "/inventory-count-sessions/71/variance-approval") {
      return json({
        sessionId: "71", thresholdBase: null, varianceValueBase: "30.0000",
        approvalRequired: false, pending: false, approvedThroughEngine: false, approvedVarianceValueBase: null,
      });
    }
    if (path === "/inventory-count-sessions/71/counts" && method === "POST") {
      const body = request.postDataJSON() as { rows: Array<{ lineId: string; expectedVersion: number; countedQuantity: string; varianceReason: string | null }> };
      bodies.counts = body;
      for (const row of body.rows) {
        const line = lines.find((value) => value.id === row.lineId)!;
        line.countedQuantity = Number(row.countedQuantity).toFixed(6);
        line.varianceQuantity = (Number(row.countedQuantity) - Number(line.bookQuantity)).toFixed(6);
        line.varianceReason = row.varianceReason;
        line.countedByName = "E2E First Counter";
        line.countedAt = `${countDate}T09:00:00.000Z`;
        line.version += 1;
        // ADR-044: |variance| 6 is over the recount threshold for line 81.
        line.recountRequired = Math.abs(Number(line.varianceQuantity)) > 5;
        line.recountPending = line.recountRequired;
      }
      return json({ conflicts: [], summary: summary() });
    }
    if (path === "/inventory-count-sessions/71/lines/81/recount" && method === "POST") {
      const body = request.postDataJSON() as { quantity: string };
      bodies.recount = body;
      const line = lines[0]!;
      const matches = Number(body.quantity) === Number(line.countedQuantity);
      line.recountQuantity = Number(body.quantity).toFixed(6);
      line.recountByName = "E2E Second Counter";
      line.recountAt = `${countDate}T09:30:00.000Z`;
      line.recountPending = !matches;
      return json({
        lineId: line.id, countedQuantity: line.countedQuantity, recountQuantity: line.recountQuantity,
        recountByName: line.recountByName, recountAt: line.recountAt, matches,
        recountRequired: line.recountRequired, recountPending: line.recountPending, summary: summary(),
      });
    }
    if (path === "/inventory-count-sessions/71/submit" && method === "POST") {
      bodies.submit = request.postDataJSON();
      status = "SUBMITTED";
      version += 1;
      return json(session());
    }
    if (path === "/inventory-count-sessions/71/approve" && method === "POST") {
      const body = request.postDataJSON() as { expectedVersion: number; approverName: string };
      bodies.approve = body;
      approvedByName = body.approverName;
      status = "APPROVED";
      version += 1;
      return json(session());
    }
    if (path === "/inventory-count-sessions/71/reopen" && method === "POST") {
      bodies.reopen = request.postDataJSON();
      status = "DRAFT";
      approvedByName = null;
      version += 1;
      return json(session());
    }
    if (path === "/inventory-count-sessions/71/settle" && method === "POST") {
      const body = request.postDataJSON() as { expectedVersion: number; settlementDate: string; surplusUnitCosts: Record<string, string> };
      bodies.settle = body;
      idempotencyKeys.settle = request.headers()["idempotency-key"] ?? null;
      status = "SETTLED";
      version += 1;
      settlement = { date: body.settlementDate, settledAt: `${body.settlementDate}T12:00:00.000Z`, surplusMovementId: null, shortageMovementId: "95" };
      return json({
        sessionId: "71", status: "SETTLED", version, settlementDate: body.settlementDate,
        settledAt: settlement.settledAt, surplusMovement: null, shortageMovement: null,
      });
    }
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });

  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Library count" }).click();
  await expect(page.getByText("No session selected")).toBeVisible();
  await page.getByRole("button", { name: "New count session" }).click();

  const createDialog = page.getByRole("dialog");
  await expect(createDialog.getByRole("heading", { name: "New library count session" })).toBeVisible();
  await expect(createDialog.getByLabel("Warehouse")).toHaveValue(warehouse.id);
  await createDialog.getByRole("button", { name: "Create session" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count session created and book balances captured." })).toBeVisible();
  expect(bodies.create).toMatchObject({ warehouseId: warehouse.id });
  expect(idempotencyKeys.create).toBeTruthy();

  // Enter both quantities; the shortage line needs a variance reason.
  const shortageQuantity = page.getByLabel("Counted quantity for E2E-IC Shortage title");
  await expect(shortageQuantity).toBeVisible();
  await shortageQuantity.fill("4");
  await page.getByLabel("Variance reason for E2E-IC Shortage title").selectOption("MISSING");
  await page.getByLabel("Counted quantity for E2E-IC Exact title").fill("20");
  await page.getByRole("button", { name: "Save (2)" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved 2 lines." })).toBeVisible();
  expect(bodies.counts).toEqual({
    rows: [
      { lineId: "81", expectedVersion: 0, countedQuantity: "4", varianceReason: "MISSING" },
      { lineId: "82", expectedVersion: 0, countedQuantity: "20", varianceReason: null },
    ],
  });

  // The -6 variance is over the recount threshold: submission stays blocked
  // until a matching second count confirms the line.
  await expect(page.getByText("Second count needed")).toBeVisible();
  await expect(page.getByText(/lines with a large variance need a matching second count/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit for approval" })).toBeDisabled();
  await page.getByRole("button", { name: "Recount", exact: true }).click();
  const recountDialog = page.getByRole("dialog");
  await expect(recountDialog.getByRole("heading", { name: "Second count for a line" })).toBeVisible();
  await recountDialog.getByLabel("Second count quantity").fill("4");
  await recountDialog.getByRole("button", { name: "Recount", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The second count matches the counted quantity." })).toBeVisible();
  await expect(page.getByText("Confirmed by E2E Second Counter")).toBeVisible();
  expect(bodies.recount).toEqual({ quantity: "4" });

  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count submitted for approval." })).toBeVisible();
  await expect(page.locator(".detail-grid strong").first()).toHaveText("Awaiting approval");
  expect(bodies.submit).toEqual({ expectedVersion: 0 });

  await page.getByRole("button", { name: "Approve count" }).click();
  const approveDialog = page.getByRole("dialog");
  await approveDialog.getByLabel("Approver name").fill("E2E Committee Chair");
  await approveDialog.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count approved." })).toBeVisible();
  expect(bodies.approve).toEqual({ expectedVersion: 1, approverName: "E2E Committee Chair" });

  // ADR-043: reopening an approved (not yet settled) session needs a reason
  // and clears the submission and approval.
  await page.getByRole("button", { name: "Reopen count" }).click();
  const reopenDialog = page.getByRole("dialog");
  await expect(reopenDialog.getByRole("heading", { name: "Reopen count session" })).toBeVisible();
  await reopenDialog.getByLabel("Reason for reopening").fill("E2E-IC shelf recount requested");
  await reopenDialog.getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The session was reopened for correction." })).toBeVisible();
  await expect(page.locator(".detail-grid strong").first()).toHaveText("Counting");
  expect(bodies.reopen).toEqual({ expectedVersion: 2, reason: "E2E-IC shelf recount requested" });

  // Resubmit, approve again, then settle the shortage.
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count submitted for approval." })).toBeVisible();
  await page.getByRole("button", { name: "Approve count" }).click();
  await page.getByRole("dialog").getByLabel("Approver name").fill("E2E Committee Chair");
  await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count approved." })).toBeVisible();

  await page.getByRole("button", { name: "Post settlement" }).click();
  const settleDialog = page.getByRole("dialog");
  await expect(settleDialog.getByRole("heading", { name: "Settle count variances" })).toBeVisible();
  await settleDialog.getByRole("button", { name: "Confirm and post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Variances were settled and posted." })).toBeVisible();
  await expect(page.locator(".detail-grid strong").first()).toHaveText("Settled");
  await expect(page.getByRole("button", { name: "Reopen count" })).toHaveCount(0);
  expect(bodies.settle).toMatchObject({ expectedVersion: 5, surplusUnitCosts: {} });
  expect(idempotencyKeys.settle).toBeTruthy();

  expect(mutations).toEqual([
    "POST /inventory-count-sessions",
    "POST /inventory-count-sessions/71/counts",
    "POST /inventory-count-sessions/71/lines/81/recount",
    "POST /inventory-count-sessions/71/submit",
    "POST /inventory-count-sessions/71/approve",
    "POST /inventory-count-sessions/71/reopen",
    "POST /inventory-count-sessions/71/submit",
    "POST /inventory-count-sessions/71/approve",
    "POST /inventory-count-sessions/71/settle",
  ]);
});
