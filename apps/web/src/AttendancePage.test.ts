import { describe, expect, it } from "vitest";
import { canMarkPresent, draftOf, editDraft, hours, isChanged, type AttendanceRow } from "./AttendancePage";

const employee = { id: "e1", employeeNumber: "EMP-1", nameAr: "سارة", nameEn: null };
const empty: AttendanceRow = { employee, own: false, leaveShare: 0, record: null };
const recorded: AttendanceRow = { ...empty, record: { status: "PRESENT", checkIn: "08:00", checkOut: null, note: null, workedMinutes: null, version: 2 } };

describe("attendance sheet rules (ADR-051)", () => {
  it("drops the times of an absent employee and everything of a cleared row", () => {
    const draft = { ...draftOf(recorded), note: "called" };
    expect(editDraft(draft, { status: "ABSENT" })).toEqual({ status: "ABSENT", checkIn: "", checkOut: "", note: "called" });
    expect(editDraft(draft, { status: "" })).toEqual({ status: "", checkIn: "", checkOut: "", note: "" });
  });

  it("knows when a row went back to what is saved", () => {
    expect(isChanged(recorded, draftOf(recorded))).toBe(false);
    expect(isChanged(recorded, { ...draftOf(recorded), checkOut: "16:00" })).toBe(true);
    expect(isChanged(empty, draftOf(empty))).toBe(false);
  });

  it("marks present only rows nobody decided yet", () => {
    expect(canMarkPresent(empty, draftOf(empty))).toBe(true);
    expect(canMarkPresent({ ...empty, leaveShare: 0.5 }, draftOf(empty))).toBe(true);
    expect(canMarkPresent({ ...empty, leaveShare: 1 }, draftOf(empty))).toBe(false);
    expect(canMarkPresent({ ...empty, own: true }, draftOf(empty))).toBe(false);
    expect(canMarkPresent(empty, { ...draftOf(empty), status: "ABSENT" })).toBe(false);
    // A cleared record stays cleared.
    expect(canMarkPresent(recorded, draftOf(empty))).toBe(false);
  });

  it("shows worked time as hours and minutes", () => {
    expect([hours(0), hours(65), hours(9_600)]).toEqual(["0:00", "1:05", "160:00"]);
  });
});
