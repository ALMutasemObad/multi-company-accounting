import { describe, expect, it } from "vitest";
import { leaveActions } from "./LeaveRequestsPage";

const all = { request: true, manage: true };
const row = (status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "CANCELLED", changes: { ownedByMe?: boolean; actualEndDate?: string | null } = {}) =>
  ({ status, startDate: "2026-03-10", actualEndDate: null, ownedByMe: true, ...changes });

describe("leave request screen rules (ADR-050)", () => {
  it("lets only the owner change or withdraw a request before the decision", () => {
    expect(leaveActions(row("DRAFT"), all)).toEqual(["submit", "edit", "discard"]);
    expect(leaveActions(row("PENDING_APPROVAL"), all)).toEqual(["withdraw"]);
    expect(leaveActions(row("DRAFT", { ownedByMe: false }), all)).toEqual([]);
    expect(leaveActions(row("PENDING_APPROVAL", { ownedByMe: false }), all)).toEqual([]);
    expect(leaveActions(row("DRAFT"), { request: false, manage: true })).toEqual([]);
  });

  it("offers HR cancellation, and an early return once the leave has started", () => {
    expect(leaveActions(row("APPROVED"), all, "2026-03-09")).toEqual(["cancel"]);
    expect(leaveActions(row("APPROVED"), all, "2026-03-10")).toEqual(["return", "cancel"]);
    expect(leaveActions(row("APPROVED"), { request: true, manage: false }, "2026-03-10")).toEqual([]);
    expect(leaveActions(row("APPROVED", { actualEndDate: "2026-03-11" }), all, "2026-03-12")).toEqual([]);
  });

  it("offers nothing on a finished request", () => {
    expect(leaveActions(row("REJECTED"), all)).toEqual([]);
    expect(leaveActions(row("CANCELLED"), all)).toEqual([]);
  });
});
