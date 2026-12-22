// Pure day counting for leave requests (ADR-050). Dates are date-only values
// held at UTC midnight; day amounts are multiples of 0.5.

const DAY_MS = 86_400_000;

export type LeaveSpan = { start: Date; end: Date; startHalf: boolean; endHalf: boolean };
export type LeaveCounting = { countMode: "WORKING_DAYS" | "CALENDAR_DAYS"; weekendDays: readonly number[]; holidays: ReadonlySet<string> };

export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

const isCounted = (day: Date, counting: LeaveCounting) =>
  counting.countMode === "CALENDAR_DAYS"
  || (!counting.weekendDays.includes(day.getUTCDay()) && !counting.holidays.has(day.toISOString().slice(0, 10)));

/** Morning and afternoon taken on one day. A single day with both flags is half a day whose side is unknown. */
function halvesTaken(day: Date, span: LeaveSpan) {
  const morning = !(span.startHalf && day.getTime() === span.start.getTime());
  const afternoon = !(span.endHalf && day.getTime() === span.end.getTime());
  return !morning && !afternoon
    ? { morning: true, afternoon: true, amount: 0.5 }
    : { morning, afternoon, amount: morning && afternoon ? 1 : 0.5 };
}

/** Share of a day inside the span that is on leave: 0.5 or 1. */
export const leaveShareOn = (day: Date, span: LeaveSpan) => halvesTaken(day, span).amount;

export function leaveYearOf(date: Date, startMonth: number) {
  return date.getUTCMonth() + 1 >= startMonth ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
}

/** Counted days split at the leave-year boundary, in ascending year order; years with no counted day are left out. */
export function leaveDaysByYear(span: LeaveSpan, counting: LeaveCounting, startMonth: number): Map<number, number> {
  const result = new Map<number, number>();
  for (let day = span.start; day <= span.end; day = addDays(day, 1)) {
    if (!isCounted(day, counting)) continue;
    const year = leaveYearOf(day, startMonth);
    result.set(year, (result.get(year) ?? 0) + halvesTaken(day, span).amount);
  }
  return result;
}

export const leaveDays = (span: LeaveSpan, counting: LeaveCounting) =>
  [...leaveDaysByYear(span, counting, 1).values()].reduce((sum, value) => sum + value, 0);

/** Two leaves collide when they share a half of a day that both of them count. */
export function leavesOverlap(left: LeaveSpan, leftCounting: LeaveCounting, right: LeaveSpan, rightCounting: LeaveCounting) {
  const start = left.start > right.start ? left.start : right.start;
  const end = left.end < right.end ? left.end : right.end;
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (!isCounted(day, leftCounting) || !isCounted(day, rightCounting)) continue;
    const a = halvesTaken(day, left);
    const b = halvesTaken(day, right);
    if ((a.morning && b.morning) || (a.afternoon && b.afternoon)) return true;
  }
  return false;
}
