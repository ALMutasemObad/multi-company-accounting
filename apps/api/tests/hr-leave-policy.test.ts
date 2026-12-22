import { describe, expect, it } from "vitest";
import {
  ceilToHalfDay,
  effectiveCarryOverCap,
  initialGrant,
  leaveYearPeriod,
  longServiceCompletionDate,
  longServiceGrant,
  parseWeekendDays,
  splitClosingBalance,
  statutoryWarnings,
  todayInTimezone,
} from "../src/hr/hr-leave-policy.js";
import { permissionDefinitions } from "../src/platform/reference-data.js";

const policy = { annualEntitlementDays: 21, longServiceEntitlementDays: 30, longServiceYears: 5 };
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe("HR leave policy (ADR-050)", () => {
  it("carries the rest of a year up to the cap and expires what is above it", () => {
    expect(effectiveCarryOverCap(null, 21)).toBe(10.5);
    expect(effectiveCarryOverCap(null, 25.5)).toBe(13);
    expect(effectiveCarryOverCap(0, 21)).toBe(0);
    expect(splitClosingBalance(15, 10.5, 0)).toEqual({ carryDays: 10.5, expiryDays: 4.5 });
    expect(splitClosingBalance(4, 10.5, 0)).toEqual({ carryDays: 4, expiryDays: 0 });
    // Days that came back after the first closing only use what is left of the cap.
    expect(splitClosingBalance(4, 10.5, 9)).toEqual({ carryDays: 1.5, expiryDays: 2.5 });
    expect(splitClosingBalance(4, 10.5, 10.5)).toEqual({ carryDays: 0, expiryDays: 4 });
    // Days taken in advance are owed in the next year, whatever the cap is.
    expect(splitClosingBalance(-3, 0, 0)).toEqual({ carryDays: -3, expiryDays: 0 });
  });

  it("grants the full annual entitlement to an employee hired before the year", () => {
    const grant = initialGrant({
      hireDate: date("2024-03-01"),
      terminationDate: null,
      policy,
      period: leaveYearPeriod(2026, 1),
    });
    expect(grant).toMatchObject({ amountDays: 21, proRata: false, entitlementDays: 21 });
  });

  it("pro-rates a mid-year joiner up to the nearest half day", () => {
    // Hired 2026-07-02: 183 of 365 days remain, 21 * 183/365 = 10.53 -> 11.
    const grant = initialGrant({
      hireDate: date("2026-07-02"),
      terminationDate: null,
      policy,
      period: leaveYearPeriod(2026, 1),
    });
    expect(grant.proRata).toBe(true);
    expect(grant.amountDays).toBe(11);
    expect(grant.effectiveDate).toEqual(date("2026-07-02"));
  });

  it("applies the long-service entitlement from the completion date inside the year", () => {
    const period = leaveYearPeriod(2026, 1);
    const input = { hireDate: date("2021-07-01"), terminationDate: null, policy, period };
    // Initial grant still uses 21 because completion (2026-07-01) is mid-year.
    expect(initialGrant(input).amountDays).toBe(21);
    // Difference 9 over the remaining 184/365 of the year: 4.54 -> 5.
    const supplementary = longServiceGrant({ ...input, today: date("2026-07-01") });
    expect(supplementary).toEqual({ amountDays: 5, completionDate: date("2026-07-01") });
    // Not due before the completion date.
    expect(longServiceGrant({ ...input, today: date("2026-06-30") })).toBeNull();
  });

  it("grants 30 in full when five years completed before the year starts", () => {
    const grant = initialGrant({
      hireDate: date("2020-06-15"),
      terminationDate: null,
      policy,
      period: leaveYearPeriod(2026, 1),
    });
    expect(grant).toMatchObject({ amountDays: 30, entitlementDays: 30 });
    expect(longServiceGrant({
      hireDate: date("2020-06-15"),
      terminationDate: null,
      policy,
      period: leaveYearPeriod(2026, 1),
      today: date("2026-12-31"),
    })).toBeNull();
  });

  it("does not count service that ended before completion", () => {
    expect(longServiceCompletionDate(date("2021-07-01"), date("2025-01-01"), 5)).toBeNull();
    expect(longServiceCompletionDate(date("2020-02-29"), null, 5)).toEqual(date("2025-02-28"));
  });

  it("supports a non-January leave-year start month", () => {
    const period = leaveYearPeriod(2026, 4);
    expect(period.start).toEqual(date("2026-04-01"));
    expect(period.endExclusive).toEqual(date("2027-04-01"));
    expect(period.totalDays).toBe(365);
  });

  it("warns below the Article 109 floor without blocking", () => {
    expect(statutoryWarnings(policy)).toEqual([]);
    expect(statutoryWarnings({ ...policy, annualEntitlementDays: 15 })).toEqual(["BELOW_ARTICLE_109_ANNUAL"]);
    expect(statutoryWarnings({ ...policy, longServiceEntitlementDays: 25 })).toEqual(["BELOW_ARTICLE_109_LONG_SERVICE"]);
    expect(statutoryWarnings({ ...policy, longServiceYears: 7 })).toEqual(["BELOW_ARTICLE_109_LONG_SERVICE"]);
  });

  it("defaults the weekend to Friday and Saturday and reads today in the company timezone", () => {
    expect(parseWeekendDays("5,6")).toEqual([5, 6]);
    // 2026-12-17T22:30Z is already 2026-12-18 in Riyadh (UTC+3).
    expect(todayInTimezone("Asia/Riyadh", new Date("2026-12-17T22:30:00.000Z"))).toEqual(date("2026-12-18"));
    expect(ceilToHalfDay(10.51)).toBe(11);
    expect(ceilToHalfDay(10.5)).toBe(10.5);
  });

  it("registers the leave permissions (no approve permission)", () => {
    const codes = permissionDefinitions.map(([code]) => code);
    expect(codes).toContain("hr.leave.view");
    expect(codes).toContain("hr.leave.manage");
    expect(codes).toContain("hr.leave.request");
    expect(codes).not.toContain("hr.leave.approve");
  });
});
