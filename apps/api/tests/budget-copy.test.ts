import { describe, expect, it } from "vitest";
import { adjustBudgetAmount } from "../src/budgets/budget-service.js";

// ADR-085: the adjustment percent applied to each copied budget line.
describe("budget copy amount adjustment", () => {
  it("scales by the percent and rounds half-up to four decimals", () => {
    expect(adjustBudgetAmount("100.0000", "10")?.toFixed(4)).toBe("110.0000");
    expect(adjustBudgetAmount("33.3333", "10")?.toFixed(4)).toBe("36.6666");
    expect(adjustBudgetAmount("10.0001", "10")?.toFixed(4)).toBe("11.0001");
    // An exact half rounds up, never to even: 0.00015 -> 0.0002.
    expect(adjustBudgetAmount("0.0001", "50")?.toFixed(4)).toBe("0.0002");
    expect(adjustBudgetAmount("200", "-12.5")?.toFixed(4)).toBe("175.0000");
    expect(adjustBudgetAmount("200", "0")?.toFixed(4)).toBe("200.0000");
  });

  it("accepts the -100 and 1000 bounds and refuses outside them", () => {
    expect(adjustBudgetAmount("100", "-100")?.toFixed(4)).toBe("0.0000");
    expect(adjustBudgetAmount("100", "1000")?.toFixed(4)).toBe("1100.0000");
    expect(adjustBudgetAmount("100", "-100.0001")).toBeNull();
    expect(adjustBudgetAmount("100", "1000.0001")).toBeNull();
    expect(adjustBudgetAmount("100", "abc")).toBeNull();
    expect(adjustBudgetAmount("100", "1.00001")).toBeNull();
  });

  it("refuses a result above the amount ceiling", () => {
    expect(adjustBudgetAmount("999999999999999.9999", "0.0001")).toBeNull();
    expect(adjustBudgetAmount("999999999999999.9999", "0")?.toFixed(4)).toBe("999999999999999.9999");
  });
});
