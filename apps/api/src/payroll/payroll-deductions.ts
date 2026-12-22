import { z } from "zod";
import type { PayrollCalculation, PayrollComponentDefinition, PayrollInputLine } from "./payroll-calculation.js";

/**
 * ADR-090: payroll deductions and one-off adjustments.
 *
 * Deductions have two accounting natures:
 * - expense reductions (absence, penalty): the employee did not earn the amount,
 *   so the posted salary expense is gross earnings minus these deductions;
 * - withholdings (the agreement's fixed deduction, other withholdings): the
 *   company owes the amount to a third party, credited to PAYROLL_DEDUCTIONS_PAYABLE.
 * - advance recovery (ADR-108): withheld like the others, and settled against the
 *   employee's advance when the run is posted.
 */
export const payrollEarningCategories = ["BONUS", "OVERTIME", "OTHER_EARNING"] as const;
export const payrollExpenseReductionCategories = ["ABSENCE", "PENALTY"] as const;
export const payrollWithholdingCategories = ["WITHHOLDING", "ADVANCE_RECOVERY"] as const;
export const payrollAdjustmentCategories = [
  ...payrollEarningCategories, ...payrollExpenseReductionCategories, ...payrollWithholdingCategories,
] as const;
export type PayrollAdjustmentCategory = typeof payrollAdjustmentCategories[number];
export const MAX_PAYROLL_ADJUSTMENTS = 400;

const amount = z.string().regex(/^(?:0|[1-9]\d{0,18})(?:\.\d{1,8})?$/);
export const payrollAdjustmentSchema = z.object({
  id: z.string().uuid(),
  employeeId: z.string().uuid(),
  category: z.enum(payrollAdjustmentCategories),
  amount,
  note: z.string().max(200).nullable(),
  /** ADR-108: the advance an ADVANCE_RECOVERY settles; absent for every other category. */
  advanceId: z.string().uuid().optional(),
}).strict();
export const payrollAdjustmentsSchema = z.array(payrollAdjustmentSchema).max(MAX_PAYROLL_ADJUSTMENTS);
export type PayrollAdjustment = z.infer<typeof payrollAdjustmentSchema>;

export const payrollAdjustmentKind = (category: PayrollAdjustmentCategory) =>
  (payrollEarningCategories as readonly string[]).includes(category) ? "EARNING" as const : "DEDUCTION" as const;

/** Fixed component catalogue: recurring agreement terms plus one component per adjustment category. */
export const payrollComponents: readonly PayrollComponentDefinition[] = Object.freeze([
  { code: "BASIC", version: 1, kind: "EARNING", active: true },
  { code: "ALLOWANCE", version: 1, kind: "EARNING", active: true },
  { code: "FIXED_DEDUCTION", version: 1, kind: "DEDUCTION", active: true },
  ...payrollAdjustmentCategories.map(code => ({ code, version: 1, kind: payrollAdjustmentKind(code), active: true })),
]);

export type PayrollTerms = { basicSalary: string; fixedAllowance: string | null; fixedDeduction: string | null };

export function payrollLines(terms: PayrollTerms, adjustments: readonly PayrollAdjustment[]): PayrollInputLine[] {
  return [
    { id: "basic", componentCode: "BASIC", source: "RECURRING", amount: terms.basicSalary },
    ...(terms.fixedAllowance ? [{ id: "allowance", componentCode: "ALLOWANCE", source: "RECURRING" as const, amount: terms.fixedAllowance }] : []),
    ...(terms.fixedDeduction ? [{ id: "deduction", componentCode: "FIXED_DEDUCTION", source: "RECURRING" as const, amount: terms.fixedDeduction }] : []),
    ...adjustments.map(adjustment => ({ id: `adjustment:${adjustment.id}`, componentCode: adjustment.category,
      source: "ONE_OFF" as const, amount: adjustment.amount })),
  ];
}

const minor = (value: string, decimals: number) => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
};
const format = (value: bigint, decimals: number) => {
  const scale = 10n ** BigInt(decimals);
  return decimals === 0 ? value.toString() : `${value / scale}.${(value % scale).toString().padStart(decimals, "0")}`;
};

const reductionCodes = new Set<string>(payrollExpenseReductionCategories);
const withholdingCodes = new Set<string>(["FIXED_DEDUCTION", ...payrollWithholdingCategories]);

/** Splits the calculated deductions by accounting nature, exactly, in currency minor units. */
export function payrollPostingTotals(calculation: PayrollCalculation) {
  const decimals = calculation.currencyDecimals;
  let reductions = 0n, withholdings = 0n;
  for (const employee of calculation.employees) {
    for (const line of employee.deductions) {
      if (reductionCodes.has(line.componentCode)) reductions += minor(line.amount, decimals);
      else if (withholdingCodes.has(line.componentCode)) withholdings += minor(line.amount, decimals);
      else throw new Error("UNCLASSIFIED_PAYROLL_DEDUCTION");
    }
  }
  return { expenseReductions: format(reductions, decimals), withholdings: format(withholdings, decimals) };
}

export type PayrollAccrualTotals = { grossEarnings: string; expenseReductions: string; withholdings: string; netPayable: string };
export type PayrollAccrualLine = { key: "PAYROLL_EXPENSE" | "PAYROLL_PAYABLE" | "PAYROLL_DEDUCTIONS_PAYABLE"; side: "DEBIT" | "CREDIT"; amount: string;
  /** ADR-035 phase 3b-3: the branch an expense line is charged to; absent means the document's branch (head office). */
  branchId?: bigint };

/** Settlement line of the accrual: payments settle PAYROLL_PAYABLE, always line 2 when net payable is positive. */
export const PAYROLL_PAYABLE_LINE_NUMBER = 2;

const positive = (value: string) => /[1-9]/.test(value);
const subtract = (left: string, right: string) => {
  const decimals = Math.max(left.split(".")[1]?.length ?? 0, right.split(".")[1]?.length ?? 0);
  const result = minor(left, decimals) - minor(right, decimals);
  if (result < 0n) throw new Error("NEGATIVE_PAYROLL_EXPENSE");
  return format(result, decimals);
};

/** Fewest employees a branch needs in a run before its salary cost is shown apart (ADR-035 phase 3b-3). */
export const PAYROLL_BRANCH_MINIMUM_EMPLOYEES = 2;

export type PayrollBranchEmployee = { branchId: bigint | null; expense: string };

/** One employee's salary expense: gross earnings less the expense-reduction adjustments (ADR-090). */
export function payrollEmployeeExpense(grossEarnings: string, adjustments: readonly { category: string; amount: string }[]) {
  let expense = grossEarnings;
  for (const adjustment of adjustments) {
    if (reductionCodes.has(adjustment.category)) expense = subtract(expense, adjustment.amount);
  }
  return expense;
}

/**
 * ADR-035 phase 3b-3: the salary expense of each branch other than the head
 * office. A branch with fewer than PAYROLL_BRANCH_MINIMUM_EMPLOYEES employees
 * in the run stays in the head office, so no posted line shows one person's pay.
 * For the same reason, when that would leave exactly one employee in the head
 * office, nothing is allocated and the whole expense stays in the head office.
 */
export function payrollBranchAllocations(employees: readonly PayrollBranchEmployee[]) {
  const decimals = Math.max(0, ...employees.map(row => row.expense.split(".")[1]?.length ?? 0));
  const groups = new Map<bigint, { count: number; amount: bigint }>();
  for (const row of employees) {
    if (row.branchId === null) continue;
    const group = groups.get(row.branchId) ?? { count: 0, amount: 0n };
    group.count += 1;
    group.amount += minor(row.expense, decimals);
    groups.set(row.branchId, group);
  }
  const allocated = [...groups.entries()]
    .filter(([, group]) => group.count >= PAYROLL_BRANCH_MINIMUM_EMPLOYEES && group.amount > 0n)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const headOfficeCount = employees.length - allocated.reduce((sum, [, group]) => sum + group.count, 0);
  if (headOfficeCount > 0 && headOfficeCount < PAYROLL_BRANCH_MINIMUM_EMPLOYEES) return [];
  return allocated.map(([branchId, group]) => ({ branchId, amount: format(group.amount, decimals) }));
}

/**
 * ADR-090 accrual plan. Debit equals credit because gross - reductions = net + withholdings.
 * ADR-035 phase 3b-3: the expense is split by branch allocation; the head office
 * keeps the remainder. The payable stays line 2 (PAYROLL_PAYABLE_LINE_NUMBER), so
 * expense lines after the first follow the credit lines.
 */
export function payrollAccrualLines(totals: PayrollAccrualTotals,
  allocations: readonly { branchId: bigint; amount: string }[] = []): PayrollAccrualLine[] {
  const expense = subtract(totals.grossEarnings, totals.expenseReductions);
  if (!positive(expense)) return [];
  let remainder = expense;
  const branchLines: PayrollAccrualLine[] = [];
  for (const allocation of allocations) {
    remainder = subtract(remainder, allocation.amount);
    branchLines.push({ key: "PAYROLL_EXPENSE", side: "DEBIT", amount: allocation.amount, branchId: allocation.branchId });
  }
  const expenseLines: PayrollAccrualLine[] = [
    ...(positive(remainder) ? [{ key: "PAYROLL_EXPENSE" as const, side: "DEBIT" as const, amount: remainder }] : []),
    ...branchLines,
  ];
  const [first, ...rest] = expenseLines;
  return [
    first!,
    ...(positive(totals.netPayable) ? [{ key: "PAYROLL_PAYABLE" as const, side: "CREDIT" as const, amount: totals.netPayable }] : []),
    ...(positive(totals.withholdings) ? [{ key: "PAYROLL_DEDUCTIONS_PAYABLE" as const, side: "CREDIT" as const, amount: totals.withholdings }] : []),
    ...rest,
  ];
}
