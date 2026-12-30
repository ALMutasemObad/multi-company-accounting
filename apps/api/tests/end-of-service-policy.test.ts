import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { payrollWageComponents } from "../src/payroll/payroll-wage-query-port.js";
import {
  SAUDI_END_OF_SERVICE_POLICY_PACK,
  EndOfServicePolicyError,
  endOfServicePolicyPackFor,
  estimateEndOfServiceAward,
  type EndOfServiceEstimateInput,
  type EndOfServiceReason,
} from "../src/payroll/end-of-service-policy.js";

// Reference wage 12,000 = basic 9,000 + housing 2,000 + transport 1,000.
// The excluded components must never move any expected amount below.
const wage = [
  { code: "BASIC", amount: "9000" },
  { code: "HOUSING_ALLOWANCE", amount: "2000" },
  { code: "TRANSPORT_ALLOWANCE", amount: "1000" },
  { code: "COMMISSION", amount: "5000" },
  { code: "OVERTIME", amount: "1500" },
  { code: "VARIABLE_BONUS", amount: "3000" },
];

const estimate = (input: Partial<EndOfServiceEstimateInput> & Pick<EndOfServiceEstimateInput, "hireDate" | "endDate">) =>
  estimateEndOfServiceAward({ reason: "RESIGNATION", wageComponents: wage, ...input });

describe("Saudi end-of-service policy pack (ADR-054 slice 1)", () => {
  it("is a dated pack that fails closed before its effective date", () => {
    expect(SAUDI_END_OF_SERVICE_POLICY_PACK).toMatchObject({
      country: "SA",
      effectiveFrom: "2000-01-01",
      legalCounselConfirmationRequired: true,
    });
    // Employees who left before the pack was adopted still get an estimate.
    expect(endOfServicePolicyPackFor("2026-12-26")).toBe(SAUDI_END_OF_SERVICE_POLICY_PACK);
    expect(endOfServicePolicyPackFor("2000-01-01")).toBe(SAUDI_END_OF_SERVICE_POLICY_PACK);
    expect(() => endOfServicePolicyPackFor("1999-12-31")).toThrowError(
      expect.objectContaining({ code: "NO_POLICY_PACK_FOR_DATE" }),
    );
  });

  it("counts only basic + fixed allowances in the reference wage", () => {
    const result = estimate({ hireDate: "2026-01-01", endDate: "2026-12-31", reason: "CONTRACT_EXPIRY" });
    expect(result.referenceWage).toBe("12000.00");
    expect(result.includedComponentCodes).toEqual(["BASIC", "HOUSING_ALLOWANCE", "TRANSPORT_ALLOWANCE"]);
    expect(result.excludedComponentCodes).toEqual(["COMMISSION", "OVERTIME", "VARIABLE_BONUS"]);
    expect(result.isEstimate).toBe(true);
    // One year at half a month, full entitlement.
    expect(result.amount).toBe("6000.00");
  });

  it("accepts the combined fixed allowance of the current pay agreement", () => {
    const result = estimateEndOfServiceAward({
      hireDate: "2026-01-01",
      endDate: "2026-12-31",
      reason: "EMPLOYER_TERMINATION",
      wageComponents: [
        { code: "BASIC", amount: "9000" },
        { code: "FIXED_ALLOWANCE", amount: "3000" },
      ],
    });
    expect(result.referenceWage).toBe("12000.00");
    expect(result.amount).toBe("6000.00");
  });

  // Article 85 boundaries: one day short of each tier, then exactly on it.
  // Service is inclusive of both ends, so hire 1 Jan / leave 31 Dec of the
  // final year completes the whole years exactly.
  it.each([
    // [hireDate, endDate, wholeYears, expected amount at wage 12,000]
    ["2025-01-01", "2026-12-30", 1, "0.00"], // just under 2 years: nothing
    ["2025-01-01", "2026-12-31", 2, "4000.00"], // exactly 2: 1 month accrued x 1/3
    ["2022-01-01", "2026-12-30", 4, "9994.52"], // just under 5: still 1/3
    ["2022-01-01", "2026-12-31", 5, "20000.00"], // exactly 5: 2.5 months x 2/3
    ["2017-01-01", "2026-12-30", 9, "59978.08"], // just under 10: still 2/3
    ["2017-01-01", "2026-12-31", 10, "90000.00"], // exactly 10: 7.5 months in full
  ])("resignation boundary hire %s leave %s (%i whole years) estimates %s", (hireDate, endDate, wholeYears, amount) => {
    const result = estimate({ hireDate, endDate });
    expect(result.wholeServiceYears).toBe(wholeYears);
    expect(result.amount).toBe(amount);
  });

  it("pays one third inside the 2-5 year resignation band", () => {
    // 3 years accrue 1.5 months; a third of that is half a month's wage.
    expect(estimate({ hireDate: "2024-01-01", endDate: "2026-12-31" }).amount).toBe("6000.00");
  });

  it.each([
    "ARTICLE_87",
    "CONTRACT_EXPIRY",
    "EMPLOYER_TERMINATION",
    "RETIREMENT",
    "DEATH",
    "DISABILITY",
  ] as EndOfServiceReason[])("estimates the full award for %s even before two years", (reason) => {
    const result = estimate({ hireDate: "2026-01-01", endDate: "2026-12-31", reason });
    expect(result.entitlementKind).toBe("FULL");
    expect(result.entitlementFraction).toBe("1");
    expect(result.amount).toBe("6000.00");
  });

  it("estimates nothing for dismissal for a legitimate cause, however long the service", () => {
    const result = estimate({ hireDate: "2017-01-01", endDate: "2026-12-31", reason: "DISMISSAL_FOR_CAUSE" });
    expect(result.entitlementKind).toBe("NONE");
    expect(result.amount).toBe("0.00");
  });

  it("accrues half a month per year up to five years and a full month after", () => {
    // Six years crossing the five-year line: 5 x 0.5 + 1 x 1 = 3.5 months.
    const result = estimate({ hireDate: "2021-01-01", endDate: "2026-12-31", reason: "EMPLOYER_TERMINATION" });
    expect(result.accruedMonths).toBe("3.5");
    expect(result.amount).toBe("42000.00");
  });

  it("pro-rates a fraction of a year by inclusive days/365", () => {
    // 1 Jan to 30 Jun inclusive is 181 days: 12,000 x 0.5 x 181/365.
    const result = estimate({ hireDate: "2026-01-01", endDate: "2026-06-30", reason: "CONTRACT_EXPIRY", policyPack: SAUDI_END_OF_SERVICE_POLICY_PACK });
    expect(result.serviceDaysInclusive).toBe(181);
    expect(result.wholeServiceYears).toBe(0);
    expect(result.remainderDays).toBe(181);
    expect(result.amount).toBe("2975.34");
  });

  it("counts a single day of service (both ends are the same day)", () => {
    const result = estimate({ hireDate: "2026-12-31", endDate: "2026-12-31", reason: "DEATH" });
    expect(result.serviceDaysInclusive).toBe(1);
    expect(result.amount).toBe("16.44");
  });

  it("clamps a 29 February anniversary to 28 February", () => {
    const result = estimate({
      hireDate: "2024-02-29",
      endDate: "2027-02-27",
      reason: "CONTRACT_EXPIRY",
    });
    expect(result.wholeServiceYears).toBe(3);
    expect(result.remainderDays).toBe(0);
    expect(result.amount).toBe("18000.00");
  });

  it("rounds HALF_UP to the halala on the final total only", () => {
    // Half of 100.01 is exactly 50.005: HALF_UP gives 50.01, not 50.00.
    const halfUp = estimateEndOfServiceAward({
      hireDate: "2026-01-01",
      endDate: "2026-12-31",
      reason: "RETIREMENT",
      wageComponents: [{ code: "BASIC", amount: "100.01" }],
    });
    expect(halfUp.amount).toBe("50.01");

    // Intermediates stay unrounded: 100.01 x 1 accrued month x 1/3.
    const third = estimateEndOfServiceAward({
      hireDate: "2025-01-01",
      endDate: "2026-12-31",
      reason: "RESIGNATION",
      wageComponents: [{ code: "BASIC", amount: "100.01" }],
    });
    expect(third.accruedMonths).toBe("1");
    expect(third.entitlementFraction.startsWith("0.333333333333333333")).toBe(true);
    expect(third.amount).toBe("33.34");
  });

  it("fails closed on unclassified, duplicated, or invalid inputs", () => {
    const base = { hireDate: "2026-01-01", endDate: "2026-12-31", reason: "RESIGNATION" as const };
    const code = (input: EndOfServiceEstimateInput) => {
      try {
        estimateEndOfServiceAward(input);
      } catch (error) {
        expect(error).toBeInstanceOf(EndOfServicePolicyError);
        return (error as EndOfServicePolicyError).code;
      }
      throw new Error("expected a policy error");
    };
    expect(code({ ...base, wageComponents: [{ code: "MEAL_ALLOWANCE", amount: "500" }] })).toBe("UNCLASSIFIED_COMPONENT");
    expect(code({
      ...base,
      wageComponents: [
        { code: "BASIC", amount: "9000" },
        { code: "BASIC", amount: "9000" },
      ],
    })).toBe("DUPLICATE_COMPONENT");
    expect(code({ ...base, wageComponents: [{ code: "BASIC", amount: "-1" }] })).toBe("INVALID_COMPONENT_AMOUNT");
    expect(code({ ...base, wageComponents: [{ code: "COMMISSION", amount: "5000" }] })).toBe("REFERENCE_WAGE_REQUIRED");
    expect(code({ ...base, hireDate: "2027-01-01", wageComponents: wage })).toBe("END_BEFORE_HIRE");
    expect(code({ ...base, endDate: "2026-02-30", wageComponents: wage })).toBe("INVALID_END_DATE");
  });

  it("classifies every component the payroll wage port returns (task 181)", () => {
    const fromPort = payrollWageComponents({ basicSalary: "8000", fixedAllowance: "2000", fixedDeduction: "300" });
    const result = estimateEndOfServiceAward({
      hireDate: "2020-01-01",
      endDate: "2024-12-31",
      reason: "CONTRACT_EXPIRY",
      wageComponents: fromPort.components.map(({ code, amount }) => ({ code, amount })),
    });
    expect(result.referenceWage).toBe("10000.00");
    expect(result.referenceWage).toBe(new Prisma.Decimal(fromPort.approvedWage).toFixed(2));
    expect(result.excludedComponentCodes).toEqual(["FIXED_DEDUCTION"]);
    expect(result.amount).toBe("25000.00");
  });

  it("does not move a resignation up a tier the day before a leap-year anniversary", () => {
    const beforeTwo = estimate({ hireDate: "2023-01-01", endDate: "2024-12-30" });
    expect(beforeTwo.wholeServiceYears).toBe(1);
    expect(beforeTwo.entitlementFraction).toBe("0");
    expect(beforeTwo.amount).toBe("0.00");
    expect(estimate({ hireDate: "2023-01-01", endDate: "2024-12-31" }).entitlementFraction).toBe(new Prisma.Decimal(1).dividedBy(3).toString());
    const beforeFive = estimate({ hireDate: "2019-03-01", endDate: "2024-02-28" });
    expect(beforeFive.wholeServiceYears).toBe(4);
    expect(beforeFive.entitlementFraction).toBe(new Prisma.Decimal(1).dividedBy(3).toString());
  });
});
