import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 34 (Issue #114, ADR-082/ADR-086): opportunity outcomes and the
 * reasoned records around them, through the real CRM UI in Arabic with a
 * mocked API whose state lives only in this file (the crm.spec.ts style on
 * the wave4-api-mock shell). A direct opportunity for an existing customer
 * is created, edited, won and opened into a project; a second one is lost
 * with a reason and reopened under crm.reopen; a lead is disqualified and
 * an open activity cancelled, each with its reason. Every command is
 * checked for path, body and Idempotency-Key, and a refused command shows
 * its translated message and keeps the same key when retried unchanged.
 */

const owner = { id: "813503e9-6353-4b7c-83ef-d1a2f7d15275", employeeNumber: "EMP-000014", nameAr: "نورة القحطاني", nameEn: "Noura Alqahtani" };
const customer = { id: "9", code: "CUS-000009", nameAr: "شركة قائمة", nameEn: "Existing Co" };
const leadId = "19e7e8dc-125a-4d67-84c0-0dbd5ca849f4";
const activityId = "1178507b-fddf-40d7-8e66-7e08a8c00e65";
const firstOpportunityId = "158ce96b-a55d-45f0-9de0-96f817aab615";
const secondOpportunityId = "2b8f4c1d-6e5a-4a3b-9c2d-7f1e0a5b8d34";

type Opportunity = {
  id: string; code: string; title: string; stage: string; owner: typeof owner;
  estimatedAmount: string | null; currencyId: string | null; probabilityBps: number;
  expectedCloseDate: string | null; version: number; customerId: string | null;
  lostReason: string | null; previousOpenStage: string | null;
  project: { id: string; code: string } | null;
};
type Command = { method: string; path: string; body: Record<string, unknown>; key: string };

const permissions = [
  "crm.view", "crm.manage", "crm.activities.manage", "crm.convert", "crm.reopen",
  "professional_projects.manage",
];

async function mockCrm(page: Page, options: { rejectWinOnce?: boolean; rejectDisqualifyOnce?: boolean } = {}) {
  const commands: Command[] = [];
  let leads: Array<Record<string, unknown>> = [{
    id: leadId, code: "LED-000001", kind: "ORGANIZATION", displayName: "شركة مستبعدة",
    status: "NEW", owner, phone: null, email: null, version: 0,
  }];
  let opportunities: Opportunity[] = [];
  let activities: Array<Record<string, unknown>> = [{
    id: activityId, parentType: "LEAD", type: "CALL", subject: "مكالمة لن تتم",
    assignee: owner, scheduledFor: null, status: "OPEN", version: 0,
  }];
  let rejectWin = options.rejectWinOnce ?? false;
  let rejectDisqualify = options.rejectDisqualifyOnce ?? false;

  await mockWave4Api(page, {
    permissions,
    modules: ["CRM", "SALES", "PROFESSIONAL_PROJECTS"],
    handler: async ({ path, method, body, headers }, respond) => {
      if (method !== "GET") {
        commands.push({ method, path, body, key: headers["idempotency-key"] ?? "" });
      }
      if (path === "/crm/options") {
        await respond.json({ owners: [owner], currencies: [{ id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 }], customers: [customer] });
        return true;
      }
      if (path === "/crm/pipeline") { await respond.json({ data: [] }); return true; }
      if (path === "/crm/leads" && method === "GET") {
        await respond.json({ data: leads, meta: { ...listMeta(leads.length), pageSize: 8 } });
        return true;
      }
      if (path === "/crm/opportunities" && method === "GET") {
        await respond.json({ data: opportunities, meta: { ...listMeta(opportunities.length), pageSize: 8 } });
        return true;
      }
      if (path === "/crm/activities" && method === "GET") {
        const open = activities.filter((activity) => activity.status === "OPEN");
        await respond.json({ data: open, meta: { ...listMeta(open.length), pageSize: 8 } });
        return true;
      }
      if (path === "/crm/opportunities" && method === "POST") {
        const first = opportunities.length === 0;
        const opportunity: Opportunity = {
          id: first ? firstOpportunityId : secondOpportunityId,
          code: first ? "OPP-000001" : "OPP-000002",
          title: String(body.title), stage: "DISCOVERY", owner,
          estimatedAmount: (body.estimatedAmount as string | null) ?? null,
          currencyId: (body.currencyId as string | null) ?? null,
          probabilityBps: Number(body.probabilityBps),
          expectedCloseDate: (body.expectedCloseDate as string | null) ?? null,
          version: 0, customerId: String(body.customerId), lostReason: null,
          previousOpenStage: null, project: null,
        };
        opportunities = [...opportunities, opportunity];
        await respond.json({ opportunity }, 201);
        return true;
      }
      const opportunityMatch = /^\/crm\/opportunities\/([^/]+)(?:\/(stage|win|lose|reopen))?$/u.exec(path);
      if (opportunityMatch) {
        const [, id, action] = opportunityMatch;
        const current = opportunities.find((opportunity) => opportunity.id === id)!;
        if (action === "win" && rejectWin) {
          rejectWin = false;
          await respond.json({ status: 409, code: "CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        const next: Opportunity = { ...current, version: current.version + 1 };
        if (!action && method === "PATCH") {
          next.title = String(body.title);
          next.expectedCloseDate = (body.expectedCloseDate as string | null) ?? null;
          next.estimatedAmount = (body.estimatedAmount as string | null) ?? null;
          next.currencyId = (body.currencyId as string | null) ?? null;
        } else if (action === "stage") {
          next.stage = String(body.stage);
          next.probabilityBps = Number(body.probabilityBps);
        } else if (action === "win") {
          next.previousOpenStage = current.stage;
          next.stage = "WON";
          next.probabilityBps = 10000;
        } else if (action === "lose") {
          next.previousOpenStage = current.stage;
          next.stage = "LOST";
          next.probabilityBps = 0;
          next.lostReason = String(body.reason);
        } else if (action === "reopen") {
          next.stage = current.previousOpenStage ?? "NEGOTIATION";
          next.previousOpenStage = null;
          next.probabilityBps = Number(body.probabilityBps);
          next.lostReason = null;
        }
        opportunities = opportunities.map((opportunity) => (opportunity.id === id ? next : opportunity));
        await respond.json({ opportunity: next });
        return true;
      }
      if (path === "/professional-projects" && method === "POST") {
        const project = { id: "41", code: "PRJ-000041" };
        opportunities = opportunities.map((opportunity) =>
          opportunity.id === body.opportunityId ? { ...opportunity, project } : opportunity);
        await respond.json({ project: { ...project, ...body } }, 201);
        return true;
      }
      if (path === `/crm/leads/${leadId}/disqualify` && method === "POST") {
        if (rejectDisqualify) {
          rejectDisqualify = false;
          await respond.json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "INVALID_STATE_TRANSITION" }, 422);
          return true;
        }
        leads = leads.map((lead) => ({ ...lead, status: "DISQUALIFIED", version: 1 }));
        await respond.json({ lead: leads[0] });
        return true;
      }
      if (path === `/crm/activities/${activityId}/cancel` && method === "POST") {
        activities = activities.map((activity) => ({ ...activity, status: "CANCELLED", version: 1 }));
        await respond.json({ activity: activities[0] });
        return true;
      }
      return false;
    },
  });
  // The wave4 shell defaults to English; this spec reads the Arabic UI like
  // crm.spec.ts, and a later init script wins over the earlier one.
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "ar"));
  return commands;
}

test("direct opportunity for an existing customer: create, edit, win, open a project; a second is lost and reopened", async ({ page }) => {
  const commands = await mockCrm(page, { rejectWinOnce: true });

  await page.goto("/#crm");
  await expect(page.locator(".crm-page")).toBeVisible();

  // Create straight for the existing customer, fields scoped to the dialog.
  await page.getByRole("button", { name: "فرصة لعميل حالي", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.locator('[name="customerId"]').selectOption(customer.id);
  await dialog.locator('[name="title"]').fill("فرصة مباشرة");
  await dialog.locator('[name="ownerEmployeeId"]').selectOption(owner.id);
  await dialog.locator('[name="expectedCloseDate"]').fill("2027-01-15");
  await dialog.locator('[name="probability"]').fill("40");
  await dialog.locator('[name="estimatedAmount"]').fill("7500.5000");
  await dialog.locator('[name="currencyId"]').selectOption("1");
  await dialog.getByRole("button", { name: "إنشاء", exact: true }).click();
  const opportunity = page.locator(".crm-record.opportunity").filter({ hasText: "فرصة مباشرة" });
  await expect(opportunity).toContainText("استكشاف");

  // Edit it while open: new title, amount and expected close, same owner.
  await opportunity.getByRole("button", { name: "تعديل", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.locator('[name="title"]')).toHaveValue("فرصة مباشرة");
  await dialog.locator('[name="title"]').fill("فرصة مباشرة معدّلة");
  await dialog.locator('[name="expectedCloseDate"]').fill("2027-02-01");
  await dialog.locator('[name="estimatedAmount"]').fill("9000");
  await dialog.getByRole("button", { name: "حفظ التعديلات", exact: true }).click();
  const edited = page.locator(".crm-record.opportunity").filter({ hasText: "فرصة مباشرة معدّلة" });
  await expect(edited).toBeVisible();

  // The first win is refused with a version conflict: the translated
  // message shows, the card stays open, and the unchanged retry wins.
  await edited.getByRole("button", { name: "تسجيل الفوز", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("عُدل السجل من مستخدم آخر. حدّث الصفحة وحاول مجددًا.");
  await expect(edited).toContainText("استكشاف");
  await edited.getByRole("button", { name: "تسجيل الفوز", exact: true }).click();
  await expect(edited).toContainText("فوز");

  // Open a project from the won opportunity (not a legal matter, so no
  // conflict check is attached); the card then names the project.
  await edited.getByRole("button", { name: "فتح مشروع أو قضية", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.locator('[name="nameAr"]')).toHaveValue("فرصة مباشرة معدّلة");
  await dialog.locator('[name="kind"]').selectOption("PROFESSIONAL_PROJECT");
  await dialog.locator('[name="billingModel"]').selectOption("FIXED_FEE");
  await dialog.locator('[name="startDate"]').fill("2027-02-02");
  await dialog.locator('[name="targetEndDate"]').fill("2027-05-31");
  await dialog.getByRole("button", { name: "فتح مشروع أو قضية", exact: true }).click();
  await expect(edited).toContainText("فُتح منها المشروع PRJ-000041.");
  await expect(edited.getByRole("button", { name: "إعادة فتح", exact: true })).toHaveCount(0);

  // A second direct opportunity, without an estimate, moved to proposal,
  // lost with a reason, then reopened under crm.reopen back to proposal.
  await page.getByRole("button", { name: "فرصة لعميل حالي", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.locator('[name="customerId"]').selectOption(customer.id);
  await dialog.locator('[name="title"]').fill("فرصة ثانية");
  await dialog.locator('[name="ownerEmployeeId"]').selectOption(owner.id);
  await dialog.locator('[name="probability"]').fill("25");
  await dialog.getByRole("button", { name: "إنشاء", exact: true }).click();
  const second = page.locator(".crm-record.opportunity").filter({ hasText: "فرصة ثانية" });
  await expect(second).toContainText("استكشاف");
  await second.locator("select").selectOption("PROPOSAL");
  await expect(second).toContainText("عرض");

  await second.getByRole("button", { name: "تسجيل الخسارة", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.locator('[name="reason"]').fill("اختار العميل منافسًا أرخص");
  await dialog.getByRole("button", { name: "تسجيل الخسارة", exact: true }).click();
  await expect(second).toContainText("خسارة");
  await expect(second).toContainText("سبب الخسارة: اختار العميل منافسًا أرخص");

  await second.getByRole("button", { name: "إعادة فتح", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.locator('[name="reason"]').fill("عاد العميل بعد تعثر المنافس");
  await dialog.locator('[name="probability"]').fill("60");
  await dialog.getByRole("button", { name: "إعادة فتح", exact: true }).click();
  await expect(second).toContainText("عرض");
  await expect(second).not.toContainText("سبب الخسارة");

  // Every command, in order, with its exact body.
  expect(commands.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
    {
      method: "POST", path: "/crm/opportunities",
      body: {
        title: "فرصة مباشرة", ownerEmployeeId: owner.id, expectedCloseDate: "2027-01-15",
        estimatedAmount: "7500.5000", currencyId: "1", customerId: customer.id, probabilityBps: 4000,
      },
    },
    {
      method: "PATCH", path: `/crm/opportunities/${firstOpportunityId}`,
      body: {
        title: "فرصة مباشرة معدّلة", ownerEmployeeId: owner.id, expectedCloseDate: "2027-02-01",
        estimatedAmount: "9000", currencyId: "1", version: 0,
      },
    },
    { method: "POST", path: `/crm/opportunities/${firstOpportunityId}/win`, body: { version: 1 } },
    { method: "POST", path: `/crm/opportunities/${firstOpportunityId}/win`, body: { version: 1 } },
    {
      method: "POST", path: "/professional-projects",
      body: {
        customerId: customer.id, nameAr: "فرصة مباشرة معدّلة", kind: "PROFESSIONAL_PROJECT",
        billingModel: "FIXED_FEE", startDate: "2027-02-02", targetEndDate: "2027-05-31",
        conflictCheckId: null, opportunityId: firstOpportunityId,
      },
    },
    {
      method: "POST", path: "/crm/opportunities",
      body: {
        title: "فرصة ثانية", ownerEmployeeId: owner.id, expectedCloseDate: null,
        estimatedAmount: null, currencyId: null, customerId: customer.id, probabilityBps: 2500,
      },
    },
    {
      method: "POST", path: `/crm/opportunities/${secondOpportunityId}/stage`,
      body: { version: 0, stage: "PROPOSAL", probabilityBps: 2500 },
    },
    {
      method: "POST", path: `/crm/opportunities/${secondOpportunityId}/lose`,
      body: { version: 1, reason: "اختار العميل منافسًا أرخص" },
    },
    {
      method: "POST", path: `/crm/opportunities/${secondOpportunityId}/reopen`,
      body: { version: 2, reason: "عاد العميل بعد تعثر المنافس", probabilityBps: 6000 },
    },
  ]);
  // Idempotency: every command carries a key, and the refused win retried
  // unchanged reuses its key instead of minting a second command identity.
  expect(commands.every(({ key }) => key.length >= 16)).toBe(true);
  expect(commands[3]!.key).toBe(commands[2]!.key);
  expect(new Set(commands.map(({ key }) => key)).size).toBe(commands.length - 1);
});

test("disqualifying a lead and cancelling an activity each send their reason", async ({ page }) => {
  const commands = await mockCrm(page, { rejectDisqualifyOnce: true });

  await page.goto("/#crm");
  await expect(page.locator(".crm-page")).toBeVisible();
  const lead = page.locator(".crm-record").filter({ hasText: "شركة مستبعدة" });
  await expect(lead).toContainText("جديد");
  const activity = page.locator(".crm-activity").filter({ hasText: "مكالمة لن تتم" });
  await expect(activity).toBeVisible();

  // The first disqualification is refused: the translated message shows and
  // the dialog stays open with the reason, so resubmitting it succeeds.
  await lead.getByRole("button", { name: "استبعاد", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.locator('[name="reason"]').fill("لا يوجد احتياج فعلي");
  await dialog.getByRole("button", { name: "استبعاد", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("الانتقال من الحالة الحالية غير مسموح.");
  await expect(dialog.locator('[name="reason"]')).toHaveValue("لا يوجد احتياج فعلي");
  await dialog.getByRole("button", { name: "استبعاد", exact: true }).click();
  await expect(lead).toContainText("غير مؤهل");
  await expect(lead.getByRole("button", { name: "استبعاد", exact: true })).toHaveCount(0);

  // Cancelling the open activity with a reason removes it from the open list.
  await activity.getByRole("button", { name: "إلغاء", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.locator('[name="reason"]').fill("أُلغي الاجتماع من العميل");
  // The submit action and the dialog's own cancel button share the Arabic
  // label "إلغاء", so the submit button is picked by type inside the dialog.
  await dialog.locator('button[type="submit"]').click();
  await expect(page.locator(".crm-activity").filter({ hasText: "مكالمة لن تتم" })).toHaveCount(0);

  expect(commands.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
    { method: "POST", path: `/crm/leads/${leadId}/disqualify`, body: { version: 0, reason: "لا يوجد احتياج فعلي" } },
    { method: "POST", path: `/crm/leads/${leadId}/disqualify`, body: { version: 0, reason: "لا يوجد احتياج فعلي" } },
    { method: "POST", path: `/crm/activities/${activityId}/cancel`, body: { version: 0, reason: "أُلغي الاجتماع من العميل" } },
  ]);
  expect(commands.every(({ key }) => key.length >= 16)).toBe(true);
  expect(commands[1]!.key).toBe(commands[0]!.key);
  expect(commands[2]!.key).not.toBe(commands[0]!.key);
});
