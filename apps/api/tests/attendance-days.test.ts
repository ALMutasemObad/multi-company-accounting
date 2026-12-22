import { describe, expect, it } from "vitest";
import { dateValue, monthTotals, workedMinutes, type AttendanceDay } from "../src/attendance/attendance-days.js";

const came = (status: "PRESENT" | "LATE" = "PRESENT", checkIn: string | null = null, checkOut: string | null = null): AttendanceDay => ({ status, checkIn, checkOut });
const absent: AttendanceDay = { status: "ABSENT", checkIn: null, checkOut: null };
// 2026-11-01 is a Sunday. The first week has five workdays, a Friday and a Saturday.
const totals = (records: Record<string, AttendanceDay>, leave: Record<string, number> = {}, overrides: { hireDate?: Date; terminationDate?: Date; holidays?: Map<string, string> } = {}) => monthTotals({
  employee: { hireDate: overrides.hireDate ?? dateValue("2020-01-01"), terminationDate: overrides.terminationDate ?? null },
  from: dateValue("2026-11-01"), through: dateValue("2026-11-07"),
  calendar: { weekendDays: [5, 6], holidays: overrides.holidays ?? new Map() },
  records: new Map(Object.entries(records)), leave: new Map(Object.entries(leave)),
});

describe("attendance day arithmetic (ADR-051)", () => {
  it("counts worked minutes, also past midnight", () => {
    expect(workedMinutes("08:00", "16:30")).toBe(510);
    expect(workedMinutes("22:00", "06:00")).toBe(480);
    expect(workedMinutes("08:00", null)).toBeNull();
  });

  it("separates presence, absence and missing records on workdays", () => {
    expect(totals({ "2026-11-01": came("PRESENT", "08:00", "16:00"), "2026-11-02": came("LATE"), "2026-11-03": absent }))
      .toEqual({ workdays: 5, presentDays: 2, lateDays: 1, absentDays: 1, leaveDays: 0, unrecordedDays: 2, workedMinutes: 480 });
  });

  it("counts work on a day off as presence without asking for records there", () => {
    expect(totals({ "2026-11-06": came() })).toMatchObject({ workdays: 5, presentDays: 1, unrecordedDays: 5 });
  });

  it("gives approved leave its share before absence", () => {
    // Leave approved after the absence was recorded replaces it; half a day leaves half an absence.
    expect(totals({ "2026-11-01": absent, "2026-11-02": absent, "2026-11-04": came() }, { "2026-11-01": 1, "2026-11-02": 0.5, "2026-11-03": 1, "2026-11-04": 1 }))
      .toMatchObject({ absentDays: 0.5, leaveDays: 2.5, presentDays: 1, unrecordedDays: 1 });
  });

  it("ignores days off inside a leave, and an absence on a day that became a holiday", () => {
    expect(totals({ "2026-11-05": absent }, { "2026-11-06": 1 }, { holidays: new Map([["2026-11-05", "عطلة"]]) }))
      .toMatchObject({ workdays: 4, absentDays: 0, leaveDays: 0, unrecordedDays: 4 });
  });

  it("counts only days in service", () => {
    expect(totals({}, {}, { hireDate: dateValue("2026-11-03"), terminationDate: dateValue("2026-11-04") })).toMatchObject({ workdays: 2, unrecordedDays: 2 });
  });
});
