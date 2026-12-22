import { describe, expect, it } from "vitest";
import { leaveDays, leaveDaysByYear, leavesOverlap, type LeaveCounting, type LeaveSpan } from "../src/hr/hr-leave-days.js";

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const span = (start: string, end: string, startHalf = false, endHalf = false): LeaveSpan => ({ start: date(start), end: date(end), startHalf, endHalf });
const working: LeaveCounting = { countMode: "WORKING_DAYS", weekendDays: [5, 6], holidays: new Set() };
const calendar: LeaveCounting = { countMode: "CALENDAR_DAYS", weekendDays: [5, 6], holidays: new Set() };

describe("ADR-050 leave day counting", () => {
  it("counts working days without the company weekend, or every calendar day", () => {
    // 2027-01-03 is a Sunday; Friday 8 and Saturday 9 are the weekend.
    expect(leaveDays(span("2027-01-03", "2027-01-10"), working)).toBe(6);
    expect(leaveDays(span("2027-01-03", "2027-01-10"), calendar)).toBe(8);
    expect(leaveDays(span("2027-01-08", "2027-01-09"), working)).toBe(0);
  });

  it("leaves public holidays out of working-day leave only", () => {
    const holidays = new Set(["2027-01-04", "2027-01-08"]);
    expect(leaveDays(span("2027-01-03", "2027-01-10"), { ...working, holidays })).toBe(5);
    expect(leaveDays(span("2027-01-03", "2027-01-10"), { ...calendar, holidays })).toBe(8);
  });

  it("takes half a day off either end and never counts a single day as zero", () => {
    expect(leaveDays(span("2027-01-03", "2027-01-05", true, true), working)).toBe(2);
    expect(leaveDays(span("2027-01-03", "2027-01-03", true), working)).toBe(0.5);
    expect(leaveDays(span("2027-01-03", "2027-01-03", true, true), working)).toBe(0.5);
    // A half day that falls on the weekend takes nothing off.
    expect(leaveDays(span("2027-01-08", "2027-01-10", true), working)).toBe(1);
  });

  it("splits a leave at the leave-year boundary", () => {
    expect([...leaveDaysByYear(span("2026-12-30", "2027-01-04", true, true), working, 1)]).toEqual([[2026, 1.5], [2027, 1.5]]);
    expect([...leaveDaysByYear(span("2027-03-30", "2027-04-01"), calendar, 4)]).toEqual([[2026, 2], [2027, 1]]);
  });

  it("lets a morning and an afternoon share a day but no shared half", () => {
    const morning = span("2027-01-03", "2027-01-05", false, true);
    expect(leavesOverlap(morning, working, span("2027-01-05", "2027-01-06", true), working)).toBe(false);
    expect(leavesOverlap(morning, working, span("2027-01-05", "2027-01-06"), working)).toBe(true);
    // A single day flagged at both ends does not say which half, so it blocks both.
    expect(leavesOverlap(morning, working, span("2027-01-05", "2027-01-05", true, true), working)).toBe(true);
    // Sharing only uncounted weekend days is no collision.
    expect(leavesOverlap(span("2027-01-05", "2027-01-08"), working, span("2027-01-08", "2027-01-11"), working)).toBe(false);
  });
});
