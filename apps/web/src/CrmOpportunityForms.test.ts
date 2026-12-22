import { describe, expect, it } from "vitest";
import type { ConflictCheck } from "./ConflictChecksPanel";
import { checksForCustomer, estimateFields, openProjectBody, opportunityActions } from "./CrmOpportunityForms";

const all = new Set(["crm.manage", "crm.reopen", "crm.convert", "professional_projects.manage"]);

describe("CRM opportunity outcome actions (ADR-082)", () => {
  it("offers win only with a customer, and lose on any open stage", () => {
    expect(opportunityActions({ stage: "NEGOTIATION", customerId: "9", project: null }, all)).toEqual({
      win: true, needsCustomer: false, lose: true, reopen: false, openProject: false,
    });
    expect(opportunityActions({ stage: "PROPOSAL", customerId: null, project: null }, all)).toEqual({
      win: false, needsCustomer: true, lose: true, reopen: false, openProject: false,
    });
  });

  it("offers a project and a reopen on a win until a project is opened from it", () => {
    expect(opportunityActions({ stage: "WON", customerId: "9", project: null }, all)).toMatchObject({ win: false, lose: false, reopen: true, openProject: true });
    expect(opportunityActions({ stage: "WON", customerId: "9", project: { id: "p", code: "PRJ-000001" } }, all)).toMatchObject({ reopen: false, openProject: false });
    expect(opportunityActions({ stage: "LOST", customerId: null, project: null }, all)).toMatchObject({ reopen: true, openProject: false });
  });

  it("follows each permission on its own", () => {
    const won = { stage: "WON" as const, customerId: "9", project: null };
    expect(opportunityActions(won, new Set(["crm.convert"]))).toMatchObject({ openProject: false, reopen: false });
    expect(opportunityActions(won, new Set(["professional_projects.manage"]))).toMatchObject({ openProject: false });
    expect(opportunityActions({ stage: "DISCOVERY", customerId: "9" }, new Set())).toEqual({
      win: false, needsCustomer: false, lose: false, reopen: false, openProject: false,
    });
    // Without the fields no project is offered; the server still refuses a reopen after a project.
    expect(opportunityActions({ stage: "WON" }, all)).toMatchObject({ openProject: false, reopen: true });
  });

  it("sends the opportunity's customer and a conflict check only for a legal matter", () => {
    const data = new FormData();
    data.set("nameAr", "  قضية توريد  ");
    data.set("kind", "LEGAL_MATTER");
    data.set("billingModel", "FIXED_FEE");
    data.set("startDate", "2047-05-01");
    data.set("conflictCheckId", "12");
    const opportunity = { id: "74d5c65e-3381-4aba-a3ae-0b61409375f6", customerId: "9" };
    expect(openProjectBody(opportunity, data)).toEqual({
      customerId: "9", nameAr: "قضية توريد", kind: "LEGAL_MATTER", billingModel: "FIXED_FEE", startDate: "2047-05-01",
      targetEndDate: null, conflictCheckId: "12", opportunityId: opportunity.id,
    });
    data.set("kind", "CONSULTING_ENGAGEMENT");
    expect(openProjectBody(opportunity, data)).toMatchObject({ kind: "CONSULTING_ENGAGEMENT", conflictCheckId: null });
  });

  it("opens the matter behind the ethical wall only when ticked (ADR-089)", () => {
    const opportunity = { id: "b2f3c3b4-6c43-4f1b-9d43-2a1e1d3c9f10", customerId: "9" };
    const data = new FormData();
    data.set("kind", "LEGAL_MATTER");
    expect(openProjectBody(opportunity, data)).not.toHaveProperty("accessMode");
    data.set("restricted", "on");
    expect(openProjectBody(opportunity, data)).toMatchObject({ accessMode: "RESTRICTED" });
  });

  it("lists only checks cleared for the opportunity's customer", () => {
    const check = (id: string, customerId: string | null) => ({ id, customer: customerId ? { id: customerId, code: "C", nameAr: "ع" } : null }) as ConflictCheck;
    expect(checksForCustomer([check("1", "9"), check("2", "10"), check("3", null)], "9").map((row) => row.id)).toEqual(["1"]);
  });

  it("sends an estimate with its currency, or neither (ADR-086)", () => {
    const data = new FormData();
    data.set("estimatedAmount", " 250.5 ");
    data.set("currencyId", "3");
    expect(estimateFields(data)).toEqual({ estimatedAmount: "250.5", currencyId: "3" });
    data.set("estimatedAmount", "");
    expect(estimateFields(data)).toEqual({ estimatedAmount: null, currencyId: null });
  });
});
