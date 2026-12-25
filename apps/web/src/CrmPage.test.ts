import { describe, expect, it } from "vitest";
import { crmOpportunitiesExportPath, localDateTimeInput } from "./CrmPage";

describe("CRM activity edit form (ADR-088)", () => {
  it("shows a stored UTC time in the browser's own zone for the datetime-local input", () => {
    const stored = "2048-02-01T09:30:00.000Z";
    const local = new Date(stored);
    const pad = (part: number) => String(part).padStart(2, "0");
    expect(localDateTimeInput(stored)).toBe(`${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`);
    // Read back the way the form sends it, the time is the same instant.
    expect(new Date(localDateTimeInput(stored)).toISOString()).toBe(stored);
  });

  it("leaves the input empty without a time or with an unreadable one", () => {
    expect(localDateTimeInput(null)).toBe("");
    expect(localDateTimeInput("not a date")).toBe("");
  });
});

describe("CRM opportunities export", () => {
  it("exports with the screen's submitted search", () => {
    expect(crmOpportunitiesExportPath("تجديد", "csv")).toBe(`/crm/opportunities/export/csv?search=${encodeURIComponent("تجديد")}`);
    expect(crmOpportunitiesExportPath("", "pdf")).toBe("/crm/opportunities/export/pdf");
  });
});
