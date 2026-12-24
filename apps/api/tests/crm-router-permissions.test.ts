import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createCrmRouter } from "../src/crm/crm-router.js";

const leadId = "5aa8b232-356c-4d55-8b89-f27d44d1678d";
const opportunityId = "74d5c65e-3381-4aba-a3ae-0b61409375f6";
const activityId = "1178507b-fddf-40d7-8e66-7e08a8c00e65";
const employeeId = "813503e9-6353-4b7c-83ef-d1a2f7d15275";

describe("CRM route permissions and generated guards", () => {
  it("uses the narrow CRM permissions and passes idempotency keys to commands", async () => {
    const context = { companyId: 1n, userId: 2n };
    const authorize = vi.fn().mockResolvedValue(context);
    const crm = {
      listOptions: vi.fn().mockResolvedValue({ owners: [], currencies: [], customers: [] }),
      listLeads: vi.fn().mockResolvedValue({ data: [], meta: {} }),
      createLead: vi.fn().mockResolvedValue({ lead: {} }),
      markLeadContacted: vi.fn().mockResolvedValue({ lead: {} }),
      qualifyLead: vi.fn().mockResolvedValue({ opportunity: {} }),
      listOpportunities: vi.fn().mockResolvedValue({ data: [], meta: {} }),
      moveOpportunityStage: vi.fn().mockResolvedValue({ opportunity: {} }),
      pipeline: vi.fn().mockResolvedValue({ data: [] }),
      listActivities: vi.fn().mockResolvedValue({ data: [], meta: {} }),
      createActivity: vi.fn().mockResolvedValue({ activity: {} }),
      completeActivity: vi.fn().mockResolvedValue({ activity: {} }),
      convertLead: vi.fn().mockResolvedValue({ leadId, customerId: "9" }),
      winOpportunity: vi.fn().mockResolvedValue({ opportunity: {} }),
      loseOpportunity: vi.fn().mockResolvedValue({ opportunity: {} }),
      reopenOpportunity: vi.fn().mockResolvedValue({ opportunity: {} }),
      createOpportunity: vi.fn().mockResolvedValue({ opportunity: {} }),
      updateOpportunity: vi.fn().mockResolvedValue({ opportunity: {} }),
      disqualifyLead: vi.fn().mockResolvedValue({ lead: {} }),
      cancelActivity: vi.fn().mockResolvedValue({ activity: {} }),
      updateLead: vi.fn().mockResolvedValue({ lead: {} }),
      updateActivity: vi.fn().mockResolvedValue({ activity: {} }),
    };
    const app = express();
    app.use(express.json());
    app.use(createCrmRouter({ authorize } as never, crm as never));
    const headers = (call: request.Test) => call
      .set("Cookie", "sid=test-session")
      .set("X-CSRF-Token", "csrf")
      .set("Idempotency-Key", "crm-command-test-key-1234");

    await request(app).get("/crm/options").set("Cookie", "sid=test-session").expect(200);
    await request(app).get("/crm/leads").set("Cookie", "sid=test-session").expect(200);
    await request(app).get("/crm/opportunities").set("Cookie", "sid=test-session").expect(200);
    await request(app).get("/crm/pipeline").set("Cookie", "sid=test-session").expect(200);
    await request(app).get("/crm/activities").set("Cookie", "sid=test-session").expect(200);
    await headers(request(app).post("/crm/leads")).send({
      kind: "ORGANIZATION", displayName: "مؤسسة اختبار", source: "REFERRAL", ownerEmployeeId: employeeId,
    }).expect(201);
    await headers(request(app).post(`/crm/leads/${leadId}/mark-contacted`)).send({ version: 0 }).expect(200);
    await headers(request(app).post(`/crm/leads/${leadId}/qualify`)).send({
      version: 0, title: "فرصة اختبار", estimatedAmount: "1250.0000", currencyId: "1", probabilityBps: 3500,
    }).expect(201);
    await headers(request(app).post(`/crm/opportunities/${opportunityId}/stage`)).send({
      version: 0, stage: "PROPOSAL", probabilityBps: 5000,
    }).expect(200);
    await headers(request(app).post("/crm/activities")).send({
      parentType: "OPPORTUNITY", parentId: opportunityId, type: "CALL", subject: "متابعة العرض", assignedEmployeeId: employeeId,
    }).expect(201);
    await headers(request(app).post(`/crm/activities/${activityId}/complete`)).send({ version: 0 }).expect(200);
    await headers(request(app).post(`/crm/leads/${leadId}/convert`)).send({
      version: 1, mode: "EXISTING", customerId: "9",
    }).expect(200);
    await headers(request(app).post(`/crm/opportunities/${opportunityId}/win`)).send({ version: 1 }).expect(200);
    await headers(request(app).post(`/crm/opportunities/${opportunityId}/lose`)).send({ version: 1, reason: "اختار مكتبًا آخر" }).expect(200);
    await headers(request(app).post(`/crm/opportunities/${opportunityId}/reopen`)).send({ version: 2, reason: "عاد العميل", probabilityBps: 4000 }).expect(200);
    await headers(request(app).post(`/crm/opportunities/${opportunityId}/lose`)).send({ version: 1, reason: "   " }).expect(400);
    await headers(request(app).post("/crm/opportunities")).send({ customerId: "9", title: "تجديد العقد", ownerEmployeeId: employeeId, probabilityBps: 5000 }).expect(201);
    await headers(request(app).patch(`/crm/opportunities/${opportunityId}`)).send({ version: 0, title: "عنوان جديد" }).expect(200);
    await headers(request(app).patch(`/crm/opportunities/${opportunityId}`)).send({ version: 0 }).expect(400);
    await headers(request(app).post(`/crm/leads/${leadId}/disqualify`)).send({ version: 0, reason: "خارج نطاق الخدمة" }).expect(200);
    await headers(request(app).post(`/crm/activities/${activityId}/cancel`)).send({ version: 0, reason: "سُجّل بالخطأ" }).expect(200);
    await headers(request(app).patch(`/crm/leads/${leadId}`)).send({ version: 0, phone: null }).expect(200);
    await headers(request(app).patch(`/crm/leads/${leadId}`)).send({ version: 0 }).expect(400);
    await headers(request(app).patch(`/crm/activities/${activityId}`)).send({ version: 0, subject: "موضوع مصحح" }).expect(200);

    expect(authorize.mock.calls.map(([input]) => input.permission)).toEqual([
      "crm.view", "crm.view", "crm.view", "crm.view", "crm.view",
      "crm.manage", "crm.manage", "crm.manage", "crm.manage",
      "crm.activities.manage", "crm.activities.manage", "crm.convert",
      "crm.manage", "crm.manage", "crm.reopen", "crm.manage",
      "crm.manage", "crm.manage", "crm.manage", "crm.manage", "crm.activities.manage",
      "crm.manage", "crm.manage", "crm.activities.manage",
    ]);
    expect(authorize.mock.calls.map(([input]) => input.requireCsrf)).toEqual([
      false, false, false, false, false,
      true, true, true, true, true, true, true,
      true, true, true, true,
      true, true, true, true, true,
      true, true, true,
    ]);
    expect(crm.createLead).toHaveBeenCalledWith(context, expect.objectContaining({ idempotencyKey: "crm-command-test-key-1234" }));
    expect(crm.qualifyLead).toHaveBeenCalledWith(context, leadId, expect.objectContaining({ currencyId: 1n }));
    expect(crm.createActivity).toHaveBeenCalledWith(context, expect.objectContaining({ parentId: opportunityId }));
    expect(crm.convertLead).toHaveBeenCalledWith(context, leadId, expect.objectContaining({ customerId: 9n }));
    expect(crm.loseOpportunity).toHaveBeenCalledTimes(1);
    expect(crm.createOpportunity).toHaveBeenCalledWith(context, expect.objectContaining({ customerId: 9n, title: "تجديد العقد" }));
    expect(crm.updateOpportunity).toHaveBeenCalledTimes(1);
    expect(crm.reopenOpportunity).toHaveBeenCalledWith(context, opportunityId, expect.objectContaining({ probabilityBps: 4000, idempotencyKey: "crm-command-test-key-1234" }));
  });

  it("exports opportunities with the view permission and the list filters", async () => {
    const context = { companyId: 1n, userId: 2n };
    const authorize = vi.fn().mockResolvedValue(context);
    const crm = {
      exportOpportunities: vi.fn().mockResolvedValue({ content: Buffer.from("csv"), filename: "crm-opportunities.csv", rowCount: 1 }),
    };
    const app = express();
    app.use(express.json());
    app.use(createCrmRouter({ authorize } as never, crm as never));

    const response = await request(app).get("/crm/opportunities/export/csv?stage=PROPOSAL&search=%20تجديد%20").set("Cookie", "sid=test-session").expect(200);
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="crm-opportunities.csv"');
    expect(crm.exportOpportunities).toHaveBeenCalledExactlyOnceWith(context, { stage: "PROPOSAL", search: "تجديد" }, "csv");
    await request(app).get("/crm/opportunities/export/docx").set("Cookie", "sid=test-session").expect(400);
    await request(app).get("/crm/opportunities/export/pdf?stage=OPEN").set("Cookie", "sid=test-session").expect(400);
    expect(new Set(authorize.mock.calls.map(([input]) => input.permission))).toEqual(new Set(["crm.view"]));
    expect(authorize.mock.calls.every(([input]) => input.requireCsrf === false)).toBe(true);
  });
});
