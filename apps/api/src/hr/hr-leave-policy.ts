// Pure leave-policy arithmetic for ADR-050. Dates are date-only values held
// at UTC midnight; day amounts are multiples of 0.5. No I/O lives here so the
// grant rules are unit-testable without a database.

export type LeaveTypePolicy = {
  annualEntitlementDays: number;
  longServiceEntitlementDays: number;
  longServiceYears: number;
};

export type LeaveYearPeriod = {
  start: Date;
  endExclusive: Date;
  totalDays: number;
};

export const STATUTORY_ANNUAL_DAYS = 21;
export const STATUTORY_LONG_SERVICE_DAYS = 30;
export const STATUTORY_LONG_SERVICE_YEARS = 5;

const DAY_MS = 86_400_000;

export const isHalfDayMultiple = (value: number) =>
  Number.isFinite(value) && Math.abs(value * 2 - Math.round(value * 2)) < 1e-9;

/** Rounds up to the nearest half day (ADR-050 pro-rata rule). */
export const ceilToHalfDay = (value: number) => Math.ceil(value * 2 - 1e-9) / 2;

export function leaveYearPeriod(leaveYear: number, startMonth: number): LeaveYearPeriod {
  const start = new Date(Date.UTC(leaveYear, startMonth - 1, 1));
  const endExclusive = new Date(Date.UTC(leaveYear + 1, startMonth - 1, 1));
  return { start, endExclusive, totalDays: Math.round((endExclusive.getTime() - start.getTime()) / DAY_MS) };
}

export function addYearsClamped(date: Date, years: number): Date {
  const result = new Date(Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), date.getUTCDate()));
  // 29 Feb + n years lands on 1 Mar in non-leap years; clamp back to 28 Feb.
  if (result.getUTCMonth() !== date.getUTCMonth()) result.setUTCDate(0);
  return result;
}

/**
 * Date the employee completes the configured continuous service, or null when
 * service ended (terminationDate) before completion. Service is counted from
 * hireDate within this company only (ADR-050).
 */
export function longServiceCompletionDate(
  hireDate: Date,
  terminationDate: Date | null,
  longServiceYears: number,
): Date | null {
  const completion = addYearsClamped(hireDate, longServiceYears);
  if (terminationDate && terminationDate < completion) return null;
  return completion;
}

export type InitialGrant = {
  amountDays: number;
  proRata: boolean;
  entitlementDays: number;
  effectiveDate: Date;
};

/**
 * Initial grant for one leave year: the full entitlement when the employee
 * was already hired at the period start, otherwise pro-rata by remaining
 * days from hireDate, rounded up to the nearest half day. The entitlement
 * applied is the long-service one only when completion already happened by
 * the grant start; a mid-year completion is topped up separately.
 */
export function initialGrant(input: {
  hireDate: Date;
  terminationDate: Date | null;
  policy: LeaveTypePolicy;
  period: LeaveYearPeriod;
}): InitialGrant {
  const { hireDate, terminationDate, policy, period } = input;
  const grantStart = hireDate > period.start ? hireDate : period.start;
  const completion = longServiceCompletionDate(hireDate, terminationDate, policy.longServiceYears);
  const entitlementDays = completion && completion <= grantStart
    ? policy.longServiceEntitlementDays
    : policy.annualEntitlementDays;
  const proRata = grantStart > period.start;
  const remainingDays = Math.round((period.endExclusive.getTime() - grantStart.getTime()) / DAY_MS);
  const amountDays = proRata
    ? ceilToHalfDay((entitlementDays * remainingDays) / period.totalDays)
    : entitlementDays;
  return { amountDays, proRata, entitlementDays, effectiveDate: grantStart };
}

export type LongServiceGrant = {
  amountDays: number;
  completionDate: Date;
};

/**
 * Supplementary GRANT when long service completes inside the leave year:
 * the entitlement difference pro-rata over the rest of the year from the
 * completion date, rounded up to the nearest half day. Returns null when
 * completion falls outside the period, has not happened yet (today), or the
 * long-service entitlement does not exceed the annual one.
 */
export function longServiceGrant(input: {
  hireDate: Date;
  terminationDate: Date | null;
  policy: LeaveTypePolicy;
  period: LeaveYearPeriod;
  today: Date;
}): LongServiceGrant | null {
  const { hireDate, terminationDate, policy, period, today } = input;
  const completion = longServiceCompletionDate(hireDate, terminationDate, policy.longServiceYears);
  if (!completion) return null;
  if (completion <= period.start || completion >= period.endExclusive) return null;
  if (completion > today) return null;
  const difference = policy.longServiceEntitlementDays - policy.annualEntitlementDays;
  if (difference <= 0) return null;
  const remainingDays = Math.round((period.endExclusive.getTime() - completion.getTime()) / DAY_MS);
  return {
    amountDays: ceilToHalfDay((difference * remainingDays) / period.totalDays),
    completionDate: completion,
  };
}

/** Days that may move to the next leave year; half the annual entitlement unless the type sets its own cap. */
export const effectiveCarryOverCap = (carryOverCapDays: number | null, annualEntitlementDays: number) =>
  carryOverCapDays ?? ceilToHalfDay(annualEntitlementDays / 2);

/**
 * Splits what is left when a leave year closes. Days taken in advance (a
 * negative balance) move whole to the next year, where they are owed.
 */
export function splitClosingBalance(remainingDays: number, capDays: number, alreadyCarriedDays: number) {
  if (remainingDays <= 0) return { carryDays: remainingDays, expiryDays: 0 };
  const carryDays = Math.min(remainingDays, Math.max(0, capDays - alreadyCarriedDays));
  return { carryDays, expiryDays: remainingDays - carryDays };
}

/**
 * Article 109 (Saudi Labour Law) floor warnings. Saving below the floor is
 * allowed (the type may not be annual leave) but never silent (ADR-050).
 */
export function statutoryWarnings(policy: LeaveTypePolicy): string[] {
  const warnings: string[] = [];
  if (policy.annualEntitlementDays < STATUTORY_ANNUAL_DAYS) warnings.push("BELOW_ARTICLE_109_ANNUAL");
  if (
    policy.longServiceEntitlementDays < STATUTORY_LONG_SERVICE_DAYS
    || policy.longServiceYears > STATUTORY_LONG_SERVICE_YEARS
  ) warnings.push("BELOW_ARTICLE_109_LONG_SERVICE");
  return warnings;
}

/** Weekend days use JS weekday numbers (0=Sunday … 5=Friday, 6=Saturday). */
export function parseWeekendDays(value: string): number[] {
  const days = value.split(",").map((part) => Number(part.trim())).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return [...new Set(days)].sort((a, b) => a - b);
}

export const formatWeekendDays = (days: readonly number[]) =>
  [...new Set(days)].sort((a, b) => a - b).join(",");

/** Today's date (UTC-midnight Date) in the company's timezone. */
export function todayInTimezone(timezone: string, now: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}
