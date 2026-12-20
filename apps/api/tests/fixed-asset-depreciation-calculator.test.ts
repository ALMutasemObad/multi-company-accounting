import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  calculateMonthlyDepreciation,
  monthEnd,
  type DepreciationInput,
} from "../src/fixed-assets/fixed-asset-depreciation-calculator.js";

const base: DepreciationInput = {
  acquisitionCost: "1200",
  residualValue: "0",
  openingAccumulatedDepreciation: "0",
  postedDepreciation: "0",
  usefulLifeMonths: 12,
  depreciationStartDate: new Date("2026-01-20T00:00:00.000Z"),
  hasDepreciationAccounts: true,
  month: "2026-01",
};

/** Runs every month from `from` for `months` months and returns the charges. */
function schedule(input: DepreciationInput, from: string, months: number, change?: (month: string) => Partial<DepreciationInput>) {
  let posted = new Prisma.Decimal(input.postedDepreciation);
  const charges: string[] = [];
  let [year, month] = from.split("-").map(Number) as [number, number];
  for (let i = 0; i < months; i += 1) {
    const label = `${year}-${String(month).padStart(2, "0")}`;
    const result = calculateMonthlyDepreciation({ ...input, ...change?.(label), month: label, postedDepreciation: posted });
    charges.push(result.eligible ? result.amount.toFixed(4) : result.reason);
    if (result.eligible) posted = posted.plus(result.amount);
    month += 1;
    if (month === 13) { month = 1; year += 1; }
  }
  return { charges, posted: posted.toFixed(4) };
}

describe("ADR-046 monthly straight-line depreciation", () => {
  it("charges a full month from the start month and stops at the depreciable amount", () => {
    const { charges, posted } = schedule(base, "2025-12", 14);
    expect(charges[0]).toBe("NOT_STARTED");
    expect(charges.slice(1, 13)).toEqual(Array(12).fill("100.0000"));
    expect(charges[13]).toBe("FULLY_DEPRECIATED");
    expect(posted).toBe("1200.0000");
  });

  it("spreads rounding so the total reaches the depreciable amount", () => {
    const { charges, posted } = schedule({ ...base, acquisitionCost: "1000" }, "2026-01", 3);
    expect(charges).toEqual(["83.3333", "83.3333", "83.3333"]);
    const all = schedule({ ...base, acquisitionCost: "1000" }, "2026-01", 12);
    // The remainder is spread over the months that are left, so no month
    // differs from 1000/12 by more than a few ten-thousandths.
    for (const charge of all.charges) expect(Math.abs(Number(charge) - 1000 / 12)).toBeLessThan(0.001);
    expect(all.posted).toBe("1000.0000");
    expect(posted).toBe("249.9999");
  });

  it("leaves the residual value undepreciated", () => {
    const { charges, posted } = schedule({ ...base, residualValue: "120" }, "2026-01", 13);
    expect(charges[0]).toBe("90.0000");
    expect(charges[12]).toBe("FULLY_DEPRECIATED");
    expect(posted).toBe("1080.0000");
  });

  it("continues an imported asset from its opening accumulated depreciation", () => {
    // Started January 2026 on a 12-month life; 600 was depreciated before the
    // system. July is the seventh month, so six months remain for the other 600.
    const result = calculateMonthlyDepreciation({ ...base, openingAccumulatedDepreciation: "600", month: "2026-07" });
    expect(result).toMatchObject({ eligible: true, remainingMonthsBefore: 6 });
    if (result.eligible) {
      expect(result.amount.toFixed(4)).toBe("100.0000");
      expect(result.accumulatedBefore.toFixed(4)).toBe("600.0000");
    }
  });

  it("spreads a changed useful life over the months that remain", () => {
    // After three months at 100, the life grows from 12 to 24 months: the other
    // 900 is spread over the 21 months left.
    const { charges, posted } = schedule(base, "2026-01", 24, (month) => (month >= "2026-04" ? { usefulLifeMonths: 24 } : {}));
    expect(charges.slice(0, 3)).toEqual(["100.0000", "100.0000", "100.0000"]);
    expect(charges[3]).toBe("42.8571");
    expect(posted).toBe("1200.0000");
  });

  it("charges the whole remainder once the life is over", () => {
    const result = calculateMonthlyDepreciation({ ...base, postedDepreciation: "1000", month: "2027-03" });
    expect(result).toMatchObject({ eligible: true, remainingMonthsBefore: 1 });
    if (result.eligible) expect(result.amount.toFixed(4)).toBe("200.0000");
  });

  it("names why an asset is not depreciated", () => {
    expect(calculateMonthlyDepreciation({ ...base, usefulLifeMonths: null })).toMatchObject({ eligible: false, reason: "NO_USEFUL_LIFE" });
    expect(calculateMonthlyDepreciation({ ...base, hasDepreciationAccounts: false })).toMatchObject({ eligible: false, reason: "NO_DEPRECIATION_ACCOUNTS" });
    expect(calculateMonthlyDepreciation({ ...base, acquisitionCost: "0" })).toMatchObject({ eligible: false, reason: "FULLY_DEPRECIATED" });
  });

  it("dates a month at its last day", () => {
    expect(monthEnd("2026-02").toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(monthEnd("2028-02").toISOString().slice(0, 10)).toBe("2028-02-29");
    expect(monthEnd("2026-12").toISOString().slice(0, 10)).toBe("2026-12-31");
  });
});
