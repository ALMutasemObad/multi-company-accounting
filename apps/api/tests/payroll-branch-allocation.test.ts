import { describe, expect, it } from "vitest";
import {
  PAYROLL_PAYABLE_LINE_NUMBER,
  payrollAccrualLines,
  payrollBranchAllocations,
  payrollEmployeeExpense,
} from "../src/payroll/payroll-deductions.js";

// ADR-035 phase 3b-3: payroll salary expense by branch.
describe("payroll branch allocation", () => {
  it("keeps a branch with a single employee in the head office", () => {
    expect(payrollBranchAllocations([
      { branchId: 2n, expense: "1000.00" },
      { branchId: null, expense: "500.00" },
    ])).toEqual([]);
  });

  it("allocates each branch with at least two employees, in branch order", () => {
    expect(payrollBranchAllocations([
      { branchId: 3n, expense: "100.5" },
      { branchId: 2n, expense: "1000.00" },
      { branchId: 3n, expense: "200.25" },
      { branchId: 2n, expense: "50" },
      { branchId: 4n, expense: "70" },
      { branchId: null, expense: "500.00" },
    ])).toEqual([
      { branchId: 2n, amount: "1050.00" },
      { branchId: 3n, amount: "300.75" },
    ]);
  });

  it("allocates nothing when the head office would keep a single employee", () => {
    expect(payrollBranchAllocations([
      { branchId: 2n, expense: "1000" },
      { branchId: 2n, expense: "1000" },
      { branchId: null, expense: "700" },
    ])).toEqual([]);
  });

  it("allocates everything when every employee is in an allocated branch", () => {
    expect(payrollBranchAllocations([
      { branchId: 3n, expense: "100.5" },
      { branchId: 2n, expense: "1000.00" },
      { branchId: 3n, expense: "200.25" },
      { branchId: 2n, expense: "50" },
    ])).toEqual([
      { branchId: 2n, amount: "1050.00" },
      { branchId: 3n, amount: "300.75" },
    ]);
  });

  it("subtracts only expense reductions from an employee's earnings", () => {
    expect(payrollEmployeeExpense("1000.00", [
      { category: "ABSENCE", amount: "100" },
      { category: "WITHHOLDING", amount: "50" },
      { category: "PENALTY", amount: "25.50" },
    ])).toBe("874.50");
  });

  it("keeps the payable on line 2 and gives the head office the remainder", () => {
    const lines = payrollAccrualLines(
      { grossEarnings: "3000.00", expenseReductions: "100.00", withholdings: "200.00", netPayable: "2700.00" },
      [{ branchId: 2n, amount: "1500.00" }, { branchId: 3n, amount: "400.00" }],
    );
    expect(lines).toEqual([
      { key: "PAYROLL_EXPENSE", side: "DEBIT", amount: "1000.00" },
      { key: "PAYROLL_PAYABLE", side: "CREDIT", amount: "2700.00" },
      { key: "PAYROLL_DEDUCTIONS_PAYABLE", side: "CREDIT", amount: "200.00" },
      { key: "PAYROLL_EXPENSE", side: "DEBIT", amount: "1500.00", branchId: 2n },
      { key: "PAYROLL_EXPENSE", side: "DEBIT", amount: "400.00", branchId: 3n },
    ]);
    expect(lines[PAYROLL_PAYABLE_LINE_NUMBER - 1]!.key).toBe("PAYROLL_PAYABLE");
  });

  it("starts with a branch line when the head office has no remainder", () => {
    const lines = payrollAccrualLines(
      { grossEarnings: "900", expenseReductions: "0", withholdings: "0", netPayable: "900" },
      [{ branchId: 2n, amount: "900" }],
    );
    expect(lines).toEqual([
      { key: "PAYROLL_EXPENSE", side: "DEBIT", amount: "900", branchId: 2n },
      { key: "PAYROLL_PAYABLE", side: "CREDIT", amount: "900" },
    ]);
  });

  it("posts the same single expense line without allocations", () => {
    expect(payrollAccrualLines({ grossEarnings: "900", expenseReductions: "0", withholdings: "0", netPayable: "900" })).toEqual([
      { key: "PAYROLL_EXPENSE", side: "DEBIT", amount: "900" },
      { key: "PAYROLL_PAYABLE", side: "CREDIT", amount: "900" },
    ]);
  });
});
