import type { AttendanceStatus } from "@prisma/client";
import type { AttendanceCalendar } from "./attendance-reference-ports.js";

// Pure day classification and month totals for ADR-051. Dates are date-only
// values held at UTC midnight.

const DAY_MS = 86_400_000;
export const dateValue = (value: string) => new Date(`${value}T00:00:00.000Z`);
export const dateString = (value: Date) => value.toISOString().slice(0, 10);
export const isEmployedOn = (employee: { hireDate: Date; terminationDate: Date | null }, day: Date) =>
  employee.hireDate <= day && (!employee.terminationDate || employee.terminationDate >= day);

export type DayType = "WORKDAY" | "WEEKEND" | "HOLIDAY";
export function dayType(day: Date, calendar: Pick<AttendanceCalendar, "weekendDays" | "holidays">): DayType {
  if (calendar.holidays.has(dateString(day))) return "HOLIDAY";
  return calendar.weekendDays.includes(day.getUTCDay()) ? "WEEKEND" : "WORKDAY";
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Minutes between the two times; a check-out earlier in the day than the check-in belongs to the next day. */
export function workedMinutes(checkIn: string | null, checkOut: string | null): number | null {
  if (checkIn === null || checkOut === null) return null;
  return (minutesOf(checkOut) - minutesOf(checkIn) + 1440) % 1440;
}

export type AttendanceDay = { status: AttendanceStatus; checkIn: string | null; checkOut: string | null };

/**
 * One employee's totals from `from` to `through`. Someone who came in counts as
 * present on any day. Absence, leave and missing records count on workdays only,
 * and approved leave takes its share of the day before absence does.
 */
export function monthTotals(input: {
  employee: { hireDate: Date; terminationDate: Date | null };
  from: Date;
  through: Date;
  calendar: Pick<AttendanceCalendar, "weekendDays" | "holidays">;
  records: ReadonlyMap<string, AttendanceDay>;
  leave: ReadonlyMap<string, number>;
}) {
  const totals = { workdays: 0, presentDays: 0, lateDays: 0, absentDays: 0, leaveDays: 0, unrecordedDays: 0, workedMinutes: 0 };
  for (let day = input.from; day <= input.through; day = new Date(day.getTime() + DAY_MS)) {
    if (!isEmployedOn(input.employee, day)) continue;
    const date = dateString(day);
    const record = input.records.get(date);
    const isWorkday = dayType(day, input.calendar) === "WORKDAY";
    if (isWorkday) totals.workdays += 1;
    if (record && record.status !== "ABSENT") {
      totals.presentDays += 1;
      if (record.status === "LATE") totals.lateDays += 1;
      totals.workedMinutes += workedMinutes(record.checkIn, record.checkOut) ?? 0;
    }
    if (!isWorkday) continue;
    const leave = input.leave.get(date) ?? 0;
    // A full leave day the employee worked anyway is a day of presence, not of leave.
    if (leave < 1 || !record || record.status === "ABSENT") totals.leaveDays += leave;
    if (record?.status === "ABSENT") totals.absentDays += 1 - leave;
    if (!record && leave < 1) totals.unrecordedDays += 1;
  }
  return totals;
}
