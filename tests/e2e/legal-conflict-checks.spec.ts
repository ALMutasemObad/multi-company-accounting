import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api, type MockRequest } from "./wave4-api-mock.js";

/**
 * ADR-081 (F2) conflict-of-interest checks through the real UI with a mocked
 * API. Every record exists only in this test's in-memory state, and the mock
 * conflict-check responses carry every required ProfessionalConflictCheck
 * field from packages/contracts/openapi.yaml.
 */
const customer = { id: "41", code: "CUS-000041", nameAr: "شركة العميل التجريبية", nameEn: "Example Client" };
const projectId = "b1af217e-7c7b-43bb-b15f-61184df1d6b9";
const consultingProjectId = "c2b0328f-8d8c-44cc-a26c-72295e2e7caa";

type Party = { partyNumber: number; role: string; name: string; isAlias: boolean };
type Match = {
  partyNumber: number;
  source: "PARTY" | "CUSTOMER";
  kind: "EXACT" | "CONTAINS";
  matchedName: string;
  sourceRole: string | null;
  sourceConflictCheck: { id: string; code: string; subject: string; status: string } | null;
  sourceCustomer: { id: string; code: string } | null;
};

test("creates a conflict check, reviews candidate matches, clears it, and links it only to a legal matter (ADR-081)", async ({ page }) => {
  const permissions = [
    "professional_projects.view",
    "professional_projects.manage",
    "professional_conflict_checks.view",
    "professional_conflict_checks.manage",
    "professional_conflict_checks.decide",
  ];

  // A check cleared long ago: still listed when the matter form loads, but the
  // server rejects it as expired on submit (the 90-day race).
  const expiredCheck = {
    id: "9",
    code: "CC-000009",
    subject: "Expired earlier matter",
    status: "CLEARED",
    customer: { id: customer.id, code: customer.code, nameAr: customer.nameAr },
    searchedAt: "2026-08-01T09:00:00.000Z",
    matchesCapped: false,
    decisionReason: "Cleared after reviewing the candidates",
    decidedById: "1",
    decidedAt: "2026-08-01T10:00:00.000Z",
    validUntil: "2026-10-30T10:00:00.000Z",
    project: null,
    createdById: "1",
    createdAt: "2026-08-01T09:00:00.000Z",
    version: 2,
    parties: [{ partyNumber: 1, role: "CLIENT", name: customer.nameAr, isAlias: false }],
    matches: [] as Match[],
  };

  let createdParties: Party[] = [];
  let status: "PENDING" | "CLEARED" = "PENDING";
  let version = 1;
  let decisionReason: string | null = null;
  const createRequests: MockRequest[] = [];
  const decideRequests: MockRequest[] = [];
  const projectRequests: MockRequest[] = [];
  const projects: Array<Record<string, unknown>> = [];

  const check = () => ({
    id: "11",
    code: "CC-000011",
    subject: "Prospective dispute with the adverse party",
    status,
    customer: { id: customer.id, code: customer.code, nameAr: customer.nameAr },
    searchedAt: "2026-12-20T09:00:00.000Z",
    matchesCapped: false,
    decisionReason,
    decidedById: status === "CLEARED" ? "1" : null,
    decidedAt: status === "CLEARED" ? "2026-12-20T10:00:00.000Z" : null,
    validUntil: status === "CLEARED" ? "2027-03-20T10:00:00.000Z" : null,
    project: null,
    createdById: "1",
    createdAt: "2026-12-20T09:00:00.000Z",
    version,
    parties: createdParties,
    matches: [
      {
        partyNumber: 2,
        source: "PARTY",
        kind: "EXACT",
        matchedName: "الخصم التجريبي",
        sourceRole: "ADVERSE",
        sourceConflictCheck: { id: "7", code: "CC-000007", subject: "Earlier related matter", status: "CLEARED" },
        sourceCustomer: null,
      },
      {
        partyNumber: 1,
        source: "CUSTOMER",
        kind: "CONTAINS",
        matchedName: customer.nameAr,
        sourceRole: null,
        sourceConflictCheck: null,
        sourceCustomer: { id: customer.id, code: customer.code },
      },
    ] as Match[],
  });

  const project = (id: string, body: Record<string, unknown>) => ({
    id,
    code: id === projectId ? "PRJ-000011" : "PRJ-000012",
    customer,
    nameAr: String(body.nameAr),
    nameEn: (body.nameEn as string | null) ?? null,
    kind: String(body.kind),
    billingModel: String(body.billingModel),
    status: "ACTIVE",
    startDate: String(body.startDate),
    targetEndDate: (body.targetEndDate as string | null) ?? null,
    description: (body.description as string | null) ?? null,
    memberCount: 1,
    trackedMinutes: 0,
    billableMinutes: 0,
    accessMode: "COMPANY",
    accessVersion: 0,
    version: 0,
    createdAt: "2026-12-20T11:00:00.000Z",
    updatedAt: "2026-12-20T11:00:00.000Z",
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["PROFESSIONAL_PROJECTS"],
    handler: async (request, respond) => {
      const { path, method, body, url } = request;

      if (path === "/professional-projects/customer-options") {
        await respond.json({ data: [customer] });
        return true;
      }
      if (path === "/professional-projects/member-options") {
        await respond.json({ data: [] });
        return true;
      }
      if (path === "/professional-conflict-checks" && method === "POST") {
        createRequests.push(request);
        const parties = body.parties as Array<{ role: string; name: string; aliases: string[] }>;
        createdParties = parties.flatMap((party, index) => [
          { partyNumber: index + 1, role: party.role, name: party.name, isAlias: false },
          ...party.aliases.map((alias) => ({ partyNumber: index + 1, role: party.role, name: alias, isAlias: true })),
        ]);
        await respond.json(check(), 201);
        return true;
      }
      if (path === "/professional-conflict-checks" && method === "GET") {
        if (url.searchParams.get("available") === "true") {
          const available = status === "CLEARED" ? [check(), expiredCheck] : [expiredCheck];
          await respond.json({ data: available, meta: listMeta(available.length) });
        } else {
          const rows = createdParties.length ? [check(), expiredCheck] : [expiredCheck];
          await respond.json({ data: rows, meta: listMeta(rows.length) });
        }
        return true;
      }
      if (path === "/professional-conflict-checks/11/decide" && method === "POST") {
        decideRequests.push(request);
        status = "CLEARED";
        version += 1;
        decisionReason = String(body.reason);
        await respond.json(check());
        return true;
      }
      if (path === "/professional-projects" && method === "POST") {
        projectRequests.push(request);
        if (body.conflictCheckId === expiredCheck.id) {
          await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "CONFLICT_CHECK_EXPIRED" }, 422);
          return true;
        }
        const created = project(body.kind === "LEGAL_MATTER" ? projectId : consultingProjectId, body);
        projects.unshift(created);
        await respond.json({ project: created }, 201);
        return true;
      }
      if (path === "/professional-projects" && method === "GET") {
        await respond.json({ data: projects, meta: listMeta(projects.length) });
        return true;
      }
      const detail = path.match(/^\/professional-projects\/([0-9a-f-]+)$/u);
      if (detail && method === "GET") {
        await respond.json({ project: projects.find((row) => row.id === detail[1]) ?? projects[0], members: [] });
        return true;
      }
      if (/^\/professional-projects\/[0-9a-f-]+\/plan$/u.test(path)) {
        await respond.json({
          projectId: projects[0]?.id ?? projectId,
          planningVersion: 0,
          summary: {
            timeBudgetMinutes: null,
            estimatedMinutes: 0,
            actualMinutes: 0,
            approvedMinutes: 0,
            allocatedActualMinutes: 0,
            unallocatedActualMinutes: 0,
            remainingBudgetMinutes: null,
            overBudgetMinutes: 0,
            taskCounts: { TODO: 0, IN_PROGRESS: 0, COMPLETED: 0, CANCELLED: 0 },
          },
          stages: [],
          dependencies: [],
        });
        return true;
      }
      if (/^\/professional-projects\/[0-9a-f-]+\/access$/u.test(path)) {
        await respond.json({ projectId: projects[0]?.id ?? projectId, accessMode: "COMPANY", accessVersion: 0, grants: [] });
        return true;
      }
      if (path === "/professional-time-entries") {
        await respond.json({ data: [], meta: listMeta(0), summary: { trackedMinutes: 0, billableMinutes: 0, nonBillableMinutes: 0 } });
        return true;
      }
      if (path === "/professional-timesheets") {
        await respond.json({ data: [], meta: listMeta(0) });
        return true;
      }
      return false;
    },
  });

  await page.goto("/#professionalProjects");
  await expect(page.getByRole("heading", { name: "Project management" })).toBeVisible();
  await page.getByRole("button", { name: "Conflict-of-interest checks" }).click();
  await expect(page.getByRole("heading", { name: "Client projects and matters" })).toBeVisible();
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  // 1. Open the conflict-check panel and create a check: client, adverse
  // party, and a related party whose other names mix an Arabic comma, a
  // newline, blanks and a repeat.
  const panel = page.locator(".conflict-checks-panel");
  await panel.locator("summary").click();
  await panel.getByRole("button", { name: "New conflict check" }).click();

  const createDialog = page.getByRole("dialog", { name: "New conflict check" });
  await createDialog.getByLabel("Matter subject").fill("Prospective dispute with the adverse party");
  await createDialog.getByLabel("Customer").selectOption(customer.id);
  const partyForms = createDialog.locator("fieldset .form-grid");
  await partyForms.nth(0).getByLabel("Name", { exact: true }).fill(customer.nameAr);
  await partyForms.nth(1).getByLabel("Name", { exact: true }).fill("الخصم التجريبي");
  await createDialog.getByRole("button", { name: "Add party" }).click();
  await partyForms.nth(2).getByLabel("Name", { exact: true }).fill("طرف ذو صلة");
  await partyForms.nth(2).getByLabel("Other names (one per line or comma)")
    .fill("  الاسم البديل الأول ، الاسم البديل الأول \n\n الاسم البديل الثاني ، ");
  await createDialog.getByRole("button", { name: "Save and search" }).click();

  expect(createRequests).toHaveLength(1);
  expect(createRequests[0]?.headers["idempotency-key"]).toBeTruthy();
  expect(createRequests[0]?.body).toEqual({
    subject: "Prospective dispute with the adverse party",
    customerId: customer.id,
    parties: [
      { role: "CLIENT", name: customer.nameAr, aliases: [] },
      { role: "ADVERSE", name: "الخصم التجريبي", aliases: [] },
      { role: "RELATED", name: "طرف ذو صلة", aliases: ["الاسم البديل الأول", "الاسم البديل الثاني"] },
    ],
  });

  // 2. The candidate-match table lists a party from an earlier check and a
  // customer, without deciding anything by itself.
  const details = page.getByRole("dialog", { name: /CC-000011/u });
  await expect(details.getByRole("heading", { name: "Candidate matches" })).toBeVisible();
  const matchRows = details.locator("table tbody tr");
  await expect(matchRows).toHaveCount(2);
  await expect(matchRows.nth(0)).toContainText("الخصم التجريبي");
  await expect(matchRows.nth(0)).toContainText("CC-000007");
  await expect(matchRows.nth(0)).toContainText("Earlier related matter");
  await expect(matchRows.nth(0)).toContainText("Exact");
  await expect(matchRows.nth(1)).toContainText(customer.nameAr);
  await expect(matchRows.nth(1)).toContainText(`Customer ${customer.code}`);
  await expect(matchRows.nth(1)).toContainText("Part of the name");

  // 3. A decision reason shorter than 10 characters is not sent; a proper
  // reason sends the version and CLEARED.
  await details.getByLabel("Reason for the decision").fill("too short");
  await details.getByRole("button", { name: "Clear the matter" }).click();
  await expect(page.getByRole("alert")).toContainText("Write a reason of at least 10 characters.");
  expect(decideRequests).toHaveLength(0);

  await details.getByLabel("Reason for the decision").fill("Candidates reviewed; no real conflict with earlier matters");
  await details.getByRole("button", { name: "Clear the matter" }).click();
  await expect(details).toContainText("Candidates reviewed; no real conflict with earlier matters");
  expect(decideRequests).toHaveLength(1);
  expect(decideRequests[0]?.body).toEqual({
    version: 1,
    decision: "CLEARED",
    reason: "Candidates reviewed; no real conflict with earlier matters",
  });
  await details.getByRole("button", { name: "Close" }).click();

  // 5. A cleared check the server now reports as expired shows the
  // translated CONFLICT_CHECK_EXPIRED message, not a generic error.
  await page.getByRole("button", { name: "New project or matter" }).first().click();
  const matterDialog = page.getByRole("dialog", { name: "Create client project" });
  await matterDialog.getByLabel("Customer").selectOption(customer.id);
  await matterDialog.getByLabel("Arabic name").fill("قضية قانونية تجريبية");
  await matterDialog.getByLabel("English name").fill("Example legal matter");
  const checkSelect = matterDialog.getByLabel("Cleared conflict check (legal matters)");
  await expect(checkSelect.locator("option", { hasText: "CC-000011" })).toHaveCount(1);
  await checkSelect.selectOption(expiredCheck.id);
  await matterDialog.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "More than 90 days have passed since the check was cleared. Run a new check.",
  );
  expect(projectRequests.at(-1)?.body).toMatchObject({ kind: "LEGAL_MATTER", conflictCheckId: expiredCheck.id });

  // 4a. The same form with a non-legal kind sends conflictCheckId as null
  // even when a cleared check is selected.
  await matterDialog.getByLabel("Work type").selectOption("CONSULTING_ENGAGEMENT");
  await checkSelect.selectOption("11");
  await matterDialog.getByRole("button", { name: "Create project" }).click();
  await expect(matterDialog).toBeHidden();
  expect(projectRequests.at(-1)?.body).toMatchObject({ kind: "CONSULTING_ENGAGEMENT", conflictCheckId: null });

  // 4b. A legal matter sends the cleared check id. The created project is open now,
  // and another one starts from the list, not from inside it.
  await expect(page.getByRole("button", { name: "New project or matter" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to projects" }).click();
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const legalDialog = page.getByRole("dialog", { name: "Create client project" });
  await legalDialog.getByLabel("Customer").selectOption(customer.id);
  await legalDialog.getByLabel("Arabic name").fill("قضية قانونية تجريبية");
  await legalDialog.getByLabel("English name").fill("Example legal matter");
  await legalDialog.getByLabel("Work type").selectOption("LEGAL_MATTER");
  const legalCheckSelect = legalDialog.getByLabel("Cleared conflict check (legal matters)");
  await expect(legalCheckSelect.locator("option", { hasText: "CC-000011" })).toHaveCount(1);
  await legalCheckSelect.selectOption("11");
  await legalDialog.getByRole("button", { name: "Create project" }).click();
  await expect(legalDialog).toBeHidden();
  expect(projectRequests.at(-1)?.body).toMatchObject({ kind: "LEGAL_MATTER", conflictCheckId: "11" });
});
