import { describe, expect, it } from "vitest";
import { advanceActions, advanceDisplayStatus, employeeAdvancesExportPath, isOverdue } from "./EmployeeAdvancesPage";

const paid = (settledAmount: string, outstandingAmount: string) => ({ status: "PAID" as const, settledAmount, outstandingAmount });
const all = { manage: true, post: true };

describe("employee advance screen rules (ADR-093)", () => {
  it("shows a fully settled advance as settled", () => {
    expect(advanceDisplayStatus(paid("100.0000", "0.0000"))).toBe("SETTLED");
    expect(advanceDisplayStatus(paid("0.0000", "100.0000"))).toBe("PAID");
    expect(advanceDisplayStatus({ status: "CANCELLED", outstandingAmount: "0.0000" })).toBe("CANCELLED");
  });

  it("offers only the commands the state and the permissions allow", () => {
    const draft = { status: "DRAFT" as const, settledAmount: "0.0000", outstandingAmount: "0.0000" };
    expect(advanceActions(draft, all)).toEqual(["pay", "cancel"]);
    expect(advanceActions(draft, { manage: true, post: false })).toEqual(["cancel"]);
    expect(advanceActions(paid("0.0000", "100.0000"), all)).toEqual(["settle", "reverse"]);
    expect(advanceActions(paid("40.0000", "60.0000"), all)).toEqual(["settle"]);
    expect(advanceActions(paid("100.0000", "0.0000"), all)).toEqual([]);
    expect(advanceActions(paid("0.0000", "100.0000"), { manage: true, post: false })).toEqual([]);
    expect(advanceActions({ ...draft, status: "CANCELLED" }, all)).toEqual([]);
  });

  it("exports with the screen status filter", () => {
    expect(employeeAdvancesExportPath("PAID", "csv")).toBe("/employee-advances/export/csv?status=PAID");
    expect(employeeAdvancesExportPath("", "pdf")).toBe("/employee-advances/export/pdf");
  });

  it("marks an advance late only while money is owed", () => {
    expect(isOverdue("2026-12-01", "5.0000", "2026-12-02")).toBe(true);
    expect(isOverdue("2026-12-02", "5.0000", "2026-12-02")).toBe(false);
    expect(isOverdue("2026-12-01", "0.0000", "2026-12-02")).toBe(false);
    expect(isOverdue(null, "5.0000", "2026-12-02")).toBe(false);
  });
});
