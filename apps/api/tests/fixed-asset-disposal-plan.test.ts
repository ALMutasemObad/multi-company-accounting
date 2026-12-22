import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { disposalEntry, disposalFigures, type DisposalAccounts } from "../src/fixed-assets/fixed-asset-disposal-plan.js";

const accounts: DisposalAccounts = { assetAccountId: 1210n, accumulatedAccountId: 1291n, proceedsAccountId: 1110n, gainLossAccountId: 4900n };
const entry = (cost: string, accumulated: string, proceeds: string, overrides: Partial<DisposalAccounts> = {}) => disposalEntry({
  figures: disposalFigures({ cost, accumulatedDepreciation: accumulated, proceeds }),
  accounts: { ...accounts, ...overrides },
  branchId: 3n,
  currencyId: 1n,
  entryDate: new Date("2027-03-15T00:00:00.000Z"),
  description: "استبعاد",
});
const rows = (plan: ReturnType<typeof entry>) => plan.lines.map((line) => [
  line.accountId, new Prisma.Decimal(line.debitAmount).toFixed(4), new Prisma.Decimal(line.creditAmount).toFixed(4),
]);

describe("ADR-047 disposal entry", () => {
  it("books a sale above net book value as a gain", () => {
    const figures = disposalFigures({ cost: "1200", accumulatedDepreciation: "900", proceeds: "500" });
    expect(figures.netBookValue.toFixed(4)).toBe("300.0000");
    expect(figures.gainLoss.toFixed(4)).toBe("200.0000");
    expect(rows(entry("1200", "900", "500"))).toEqual([
      [1291n, "900.0000", "0.0000"],
      [1110n, "500.0000", "0.0000"],
      [1210n, "0.0000", "1200.0000"],
      [4900n, "0.0000", "200.0000"],
    ]);
  });

  it("books a sale below net book value as a loss", () => {
    expect(rows(entry("1200", "600", "400"))).toEqual([
      [1291n, "600.0000", "0.0000"],
      [1110n, "400.0000", "0.0000"],
      [1210n, "0.0000", "1200.0000"],
      [4900n, "200.0000", "0.0000"],
    ]);
  });

  it("writes off the net book value as a loss", () => {
    expect(rows(entry("1200", "1000", "0", { proceedsAccountId: null }))).toEqual([
      [1291n, "1000.0000", "0.0000"],
      [1210n, "0.0000", "1200.0000"],
      [4900n, "200.0000", "0.0000"],
    ]);
  });

  it("balances every plan and keeps lines on the asset's branch", () => {
    for (const plan of [entry("1200", "900", "500"), entry("800", "0", "800"), entry("1200", "1200", "0", { proceedsAccountId: null })]) {
      const debit = plan.lines.reduce((sum, line) => sum.plus(line.debitAmount), new Prisma.Decimal(0));
      const credit = plan.lines.reduce((sum, line) => sum.plus(line.creditAmount), new Prisma.Decimal(0));
      expect(debit.equals(credit)).toBe(true);
      expect(plan.lines.every((line) => line.branchId === 3n)).toBe(true);
    }
  });

  it("refuses accumulated depreciation without an account to clear it from", () => {
    expect(() => entry("1200", "100", "0", { accumulatedAccountId: null, proceedsAccountId: null })).toThrow("NO_ACCUMULATED_ACCOUNT");
    expect(() => entry("0", "0", "0", { proceedsAccountId: null })).toThrow("NOTHING_TO_POST");
  });
});
