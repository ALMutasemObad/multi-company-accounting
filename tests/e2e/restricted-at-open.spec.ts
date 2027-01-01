import { expect, test, type Locator, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 42 (ADR-089): opening a project restricted behind the ethical wall,
 * in both opening forms — the professional-projects "new project" dialog
 * and the CRM "open from a won opportunity" dialog. In each form the
 * restricted option appears only with professional_access.manage, it is
 * ticked by default for a legal matter and unticked for other kinds, and
 * the request body carries accessMode: "RESTRICTED" exactly when the box
 * is ticked (including manual toggles against the kind default), never
 * otherwise. Real UI in English against a mocked API, wave4 shell style;
 * every field is scoped inside getByRole("dialog") before any list/button.
 */

const customer = { id: "41", code: "CUS-000041", nameAr: "شركة العميل التجريبية", nameEn: "Example Client" };
const owner = { id: "813503e9-6353-4b7c-83ef-d1a2f7d15275", employeeNumber: "EMP-000014", nameAr: "نورة القحطاني", nameEn: "Noura Alqahtani" };
const restrictedLabel = "Open it restricted behind the ethical wall";

type Body = Record<string, unknown>;

/** The four submissions that separate the kind default from the tick itself. */
const expectedSequence: Array<[string, string | null]> = [
  ["LEGAL_MATTER", "RESTRICTED"], // legal matter: ticked by default
  ["PROFESSIONAL_PROJECT", null], // other kind: unticked by default
  ["LEGAL_MATTER", null], // legal matter, manually unticked
  ["PROFESSIONAL_PROJECT", "RESTRICTED"], // other kind, manually ticked
];

function sequenceOf(bodies: Body[]) {
  return bodies.map((body) => [body.kind, (body.accessMode as string | undefined) ?? null]);
}

async function expectRestrictedDefault(dialog: Locator) {
  const box = dialog.locator('[name="restricted"]');
  await expect(dialog.getByText(restrictedLabel)).toBeVisible();
  // Default kind is a legal matter: ticked. Another kind: unticked.
  // Returning to a legal matter restores the ticked default.
  await expect(dialog.locator('[name="kind"]')).toHaveValue("LEGAL_MATTER");
  await expect(box).toBeChecked();
  await dialog.locator('[name="kind"]').selectOption("PROFESSIONAL_PROJECT");
  await expect(dialog.locator('[name="restricted"]')).not.toBeChecked();
  await dialog.locator('[name="kind"]').selectOption("LEGAL_MATTER");
  await expect(dialog.locator('[name="restricted"]')).toBeChecked();
}

/** Drive one opening dialog to the wanted kind/tick and submit it. */
async function submitOpening(dialog: Locator, kind: string, tick: "default" | "tick" | "untick", submitName: string) {
  await dialog.locator('[name="kind"]').selectOption(kind);
  const box = dialog.locator('[name="restricted"]');
  if (tick === "tick") await box.check();
  if (tick === "untick") await box.uncheck();
  await dialog.getByRole("button", { name: submitName, exact: true }).click();
  await expect(dialog).toBeHidden();
}

/* ------------------------------------------------------------------ */
/* Professional-projects "new project" form                            */
/* ------------------------------------------------------------------ */

async function mockProfessionalProjects(page: Page, canRestrict: boolean) {
  const bodies: Body[] = [];
  const projects: Array<Record<string, unknown>> = [];
  const projectFor = (body: Body, index: number) => ({
    id: `b1af217e-7c7b-43bb-b15f-61184df1d6${String(index).padStart(2, "0")}`,
    code: `PRJ-0000${41 + index}`,
    customer,
    nameAr: String(body.nameAr),
    nameEn: (body.nameEn as string | null) ?? String(body.nameAr),
    kind: String(body.kind),
    billingModel: String(body.billingModel),
    status: "ACTIVE",
    accessMode: (body.accessMode as string | undefined) ?? "COMPANY",
    accessVersion: 0,
    startDate: String(body.startDate),
    targetEndDate: (body.targetEndDate as string | null) ?? null,
    description: (body.description as string | null) ?? null,
    memberCount: 0,
    trackedMinutes: 0,
    billableMinutes: 0,
    version: 0,
    createdAt: "2026-08-27T12:00:00.000Z",
    updatedAt: "2026-08-27T12:00:00.000Z",
  });

  await mockWave4Api(page, {
    permissions: [
      "professional_projects.view",
      "professional_projects.manage",
      ...(canRestrict ? ["professional_access.manage"] : []),
    ],
    modules: ["CORE_ACCOUNTING", "SALES", "HUMAN_RESOURCES", "PROFESSIONAL_PROJECTS"],
    handler: async ({ path, method, body }, respond) => {
      if (path === "/professional-projects/customer-options") { await respond.json({ data: [customer] }); return true; }
      if (path === "/professional-projects/member-options") { await respond.json({ data: [{ id: owner.id, displayName: owner.nameEn, nameEn: owner.nameEn }] }); return true; }
      if (path === "/professional-billing/currency-options") { await respond.json({ data: [] }); return true; }
      if (path === "/professional-projects" && method === "POST") {
        bodies.push(body);
        const project = projectFor(body, projects.length);
        projects.push(project);
        await respond.json({ project }, 201);
        return true;
      }
      if (path === "/professional-projects") { await respond.json({ data: projects, meta: listMeta(projects.length) }); return true; }
      const detail = /^\/professional-projects\/([^/]+)(\/access|\/plan)?$/u.exec(path);
      if (detail) {
        const project = projects.find((item) => item.id === detail[1]) ?? projects[0];
        if (detail[2] === "/access") {
          await respond.json({ projectId: project?.id, accessMode: project?.accessMode ?? "COMPANY", accessVersion: 0, grants: [] });
        } else if (detail[2] === "/plan") {
          await respond.json({
            projectId: project?.id, planningVersion: 0,
            summary: {
              timeBudgetMinutes: null, estimatedMinutes: 0, actualMinutes: 0, approvedMinutes: 0,
              allocatedActualMinutes: 0, unallocatedActualMinutes: 0, remainingBudgetMinutes: null,
              overBudgetMinutes: 0, taskCounts: { TODO: 0, IN_PROGRESS: 0, COMPLETED: 0, CANCELLED: 0 },
            },
            stages: [], dependencies: [],
          });
        } else {
          await respond.json({ project, members: [] });
        }
        return true;
      }
      if (path === "/professional-time-entries") {
        await respond.json({ data: [], meta: listMeta(0), summary: { trackedMinutes: 0, billableMinutes: 0, nonBillableMinutes: 0 } });
        return true;
      }
      return false;
    },
  });
  return bodies;
}

async function openNewProjectDialog(page: Page, nameAr: string) {
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create client project" });
  await dialog.locator('[name="customerId"]').selectOption(customer.id);
  await dialog.locator('[name="nameAr"]').fill(nameAr);
  return dialog;
}

test("new project form: restricted option needs professional_access.manage, defaults by kind, and drives accessMode", async ({ page }) => {
  const bodies = await mockProfessionalProjects(page, true);
  await page.goto("/#professionalProjects");
  await expect(page.getByRole("heading", { name: "Project management" })).toBeVisible();

  let dialog = await openNewProjectDialog(page, "قضية مقيدة افتراضيًا");
  await expectRestrictedDefault(dialog);
  await submitOpening(dialog, "LEGAL_MATTER", "default", "Create project");

  await page.getByRole("button", { name: "Back to projects" }).click();
  dialog = await openNewProjectDialog(page, "مشروع غير مقيد افتراضيًا");
  await submitOpening(dialog, "PROFESSIONAL_PROJECT", "default", "Create project");

  await page.getByRole("button", { name: "Back to projects" }).click();
  dialog = await openNewProjectDialog(page, "قضية أُلغي تقييدها يدويًا");
  await submitOpening(dialog, "LEGAL_MATTER", "untick", "Create project");

  await page.getByRole("button", { name: "Back to projects" }).click();
  dialog = await openNewProjectDialog(page, "مشروع قُيّد يدويًا");
  await submitOpening(dialog, "PROFESSIONAL_PROJECT", "tick", "Create project");

  expect(sequenceOf(bodies)).toEqual(expectedSequence);
  for (const body of bodies) {
    if (body.accessMode === undefined) expect(body).not.toHaveProperty("accessMode");
  }
});

test("new project form without professional_access.manage: no restricted option and no accessMode", async ({ page }) => {
  const bodies = await mockProfessionalProjects(page, false);
  await page.goto("/#professionalProjects");
  await expect(page.getByRole("heading", { name: "Project management" })).toBeVisible();

  const dialog = await openNewProjectDialog(page, "قضية بلا صلاحية تقييد");
  await expect(dialog.locator('[name="restricted"]')).toHaveCount(0);
  await expect(dialog.getByText(restrictedLabel)).toHaveCount(0);
  // Even for a legal matter (the ticked-by-default kind) nothing is offered.
  await expect(dialog.locator('[name="kind"]')).toHaveValue("LEGAL_MATTER");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(dialog).toBeHidden();

  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ kind: "LEGAL_MATTER", customerId: customer.id });
  expect(bodies[0]).not.toHaveProperty("accessMode");
});

/* ------------------------------------------------------------------ */
/* CRM "open a project from a won opportunity" form                    */
/* ------------------------------------------------------------------ */

const wonTitles = [
  "Won matter restricted by default",
  "Won project unrestricted by default",
  "Won matter manually unrestricted",
  "Won project manually restricted",
];

async function mockCrmWon(page: Page, canRestrict: boolean, count: number) {
  const bodies: Body[] = [];
  const opportunities = wonTitles.slice(0, count).map((title, index) => ({
    id: `158ce96b-a55d-45f0-9de0-96f817aab6${String(index).padStart(2, "0")}`,
    code: `OPP-00000${index + 1}`,
    title,
    stage: "WON",
    owner,
    estimatedAmount: null,
    currencyId: null,
    probabilityBps: 10000,
    expectedCloseDate: null,
    version: 1,
    customerId: customer.id,
    lostReason: null,
    previousOpenStage: "NEGOTIATION",
    project: null as { id: string; code: string } | null,
  }));

  await mockWave4Api(page, {
    permissions: [
      "crm.view", "crm.manage", "crm.convert",
      "professional_projects.manage",
      ...(canRestrict ? ["professional_access.manage"] : []),
    ],
    modules: ["CRM", "SALES", "PROFESSIONAL_PROJECTS"],
    handler: async ({ path, method, body }, respond) => {
      if (path === "/crm/options") {
        await respond.json({ owners: [owner], currencies: [{ id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 }], customers: [customer] });
        return true;
      }
      if (path === "/crm/pipeline") { await respond.json({ data: [] }); return true; }
      if (path === "/crm/leads") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/crm/activities") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/crm/opportunities") { await respond.json({ data: opportunities, meta: listMeta(opportunities.length) }); return true; }
      if (path === "/professional-projects" && method === "POST") {
        bodies.push(body);
        const project = { id: `PRJ-ID-${bodies.length}`, code: `PRJ-0000${50 + bodies.length}` };
        const opportunity = opportunities.find((item) => item.id === body.opportunityId);
        if (opportunity) opportunity.project = project;
        await respond.json({ project: { ...project, ...body } }, 201);
        return true;
      }
      return false;
    },
  });
  return bodies;
}

async function openFromWonDialog(page: Page, title: string) {
  const card = page.locator(".crm-record.opportunity").filter({ hasText: title });
  await card.getByRole("button", { name: "Open a project or matter", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Open a project or matter from the opportunity" });
  await expect(dialog.locator('[name="nameAr"]')).toHaveValue(title);
  return dialog;
}

test("won-opportunity form: restricted option needs professional_access.manage, defaults by kind, and drives accessMode", async ({ page }) => {
  const bodies = await mockCrmWon(page, true, 4);
  await page.goto("/#crm");
  await expect(page.locator(".crm-page")).toBeVisible();

  let dialog = await openFromWonDialog(page, wonTitles[0]!);
  await expectRestrictedDefault(dialog);
  await submitOpening(dialog, "LEGAL_MATTER", "default", "Open a project or matter");

  dialog = await openFromWonDialog(page, wonTitles[1]!);
  await submitOpening(dialog, "PROFESSIONAL_PROJECT", "default", "Open a project or matter");

  dialog = await openFromWonDialog(page, wonTitles[2]!);
  await submitOpening(dialog, "LEGAL_MATTER", "untick", "Open a project or matter");

  dialog = await openFromWonDialog(page, wonTitles[3]!);
  await submitOpening(dialog, "PROFESSIONAL_PROJECT", "tick", "Open a project or matter");

  expect(sequenceOf(bodies)).toEqual(expectedSequence);
  for (const body of bodies) {
    expect(body).toMatchObject({ customerId: customer.id });
    expect(body.opportunityId).toBeTruthy();
    if (body.accessMode === undefined) expect(body).not.toHaveProperty("accessMode");
  }
});

test("won-opportunity form without professional_access.manage: no restricted option and no accessMode", async ({ page }) => {
  const bodies = await mockCrmWon(page, false, 1);
  await page.goto("/#crm");
  await expect(page.locator(".crm-page")).toBeVisible();

  const dialog = await openFromWonDialog(page, wonTitles[0]!);
  await expect(dialog.locator('[name="restricted"]')).toHaveCount(0);
  await expect(dialog.getByText(restrictedLabel)).toHaveCount(0);
  await expect(dialog.locator('[name="kind"]')).toHaveValue("LEGAL_MATTER");
  await dialog.getByRole("button", { name: "Open a project or matter", exact: true }).click();
  await expect(dialog).toBeHidden();

  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ kind: "LEGAL_MATTER", customerId: customer.id });
  expect(bodies[0]).not.toHaveProperty("accessMode");
});
