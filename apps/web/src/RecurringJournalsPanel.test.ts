import { describe, expect, it } from "vitest";
import { recurringLinesProblem } from "./RecurringJournalsPanel";

const line = (accountId: string, debitAmount: string, creditAmount: string) => ({ accountId, description: "", debitAmount, creditAmount });

describe("recurringLinesProblem", () => {
  it("accepts balanced lines with one positive side each", () => {
    expect(recurringLinesProblem([line("1", "1000", ""), line("2", "", "600.5"), line("3", "0", "399.5000")])).toBeNull();
  });

  it("names what the server would refuse", () => {
    expect(recurringLinesProblem([line("1", "10", "")])).toBe("incomplete");
    expect(recurringLinesProblem([line("1", "10", ""), line("", "", "10")])).toBe("incomplete");
    expect(recurringLinesProblem([line("1", "10", "10"), line("2", "", "0")])).toBe("oneSide");
    expect(recurringLinesProblem([line("1", "10.12345", ""), line("2", "", "10.12345")])).toBe("oneSide");
    expect(recurringLinesProblem([line("1", "10", ""), line("2", "", "9.9999")])).toBe("unbalanced");
  });
});
