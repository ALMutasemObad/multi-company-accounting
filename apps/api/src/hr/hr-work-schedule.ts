// Pure work-schedule arithmetic for ADR-053 slice 1. Times are HH:MM wall
// times in the company timezone; work days are JS weekday numbers
// (0=Sunday … 6=Saturday), the same numbering hrWeekendDays uses. No I/O
// lives here so the overnight rule is unit-testable without a database.

export const MAX_LATE_GRACE_MINUTES = 720;

const TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/u;

export const isWorkScheduleTime = (value: string) => TIME_PATTERN.test(value);

export const minutesOfTime = (value: string) =>
  Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

/**
 * ADR-053: an end at or before the start means the shift crosses midnight
 * and ends the next day, so equal times are a full 24-hour shift.
 */
export const crossesMidnight = (startTime: string, endTime: string) =>
  minutesOfTime(endTime) <= minutesOfTime(startTime);

export function durationMinutes(startTime: string, endTime: string): number {
  const span = (minutesOfTime(endTime) - minutesOfTime(startTime) + 1440) % 1440;
  return span === 0 ? 1440 : span;
}

/** Sorted unique work days, or null when the set is not a valid week subset. */
export function normalizeWorkDays(days: readonly number[]): number[] | null {
  if (days.length < 1 || days.length > 7) return null;
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return null;
  const unique = [...new Set(days)].sort((a, b) => a - b);
  return unique.length === days.length ? unique : null;
}

export const formatWorkDays = (days: readonly number[]) =>
  [...days].sort((a, b) => a - b).join(",");

/**
 * Reads stored work days. Anything malformed (an empty value or a part that is
 * not a day 0-6) reads as no days, so validation rejects it instead of a
 * guessed day being written back.
 */
export const parseWorkDays = (value: string): number[] => {
  const parts = value.split(",").map((part) => part.trim());
  if (parts.some((part) => !/^[0-6]$/.test(part))) return [];
  return parts.map(Number).sort((a, b) => a - b);
};

export type WorkScheduleValues = {
  nameAr: string;
  startTime: string;
  endTime: string;
  workDays: readonly number[];
  lateGraceMinutes: number;
};

/** True when the values satisfy ADR-053 slice 1, beyond the contract guards. */
export function isValidWorkSchedule(values: WorkScheduleValues): boolean {
  return values.nameAr.trim().length >= 1
    && values.nameAr.trim().length <= 160
    && isWorkScheduleTime(values.startTime)
    && isWorkScheduleTime(values.endTime)
    && normalizeWorkDays(values.workDays) !== null
    && Number.isInteger(values.lateGraceMinutes)
    && values.lateGraceMinutes >= 0
    && values.lateGraceMinutes <= MAX_LATE_GRACE_MINUTES;
}
