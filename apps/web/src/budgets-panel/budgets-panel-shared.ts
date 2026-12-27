import { localizedReferenceName, translate as t } from "../i18n";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type BudgetStatus = "DRAFT" | "APPROVED";
export type Budget = {
  id: string;
  fiscalYearId: string;
  fiscalYearName: string;
  branchId: string | null;
  branch: { id: string; code: string; nameAr: string; nameEn: string | null } | null;
  name: string;
  status: BudgetStatus;
  notes: string | null;
  lineCount: number;
  version: number;
  approvedAt: string | null;
};
export type BudgetLine = { accountId: string; accountCode: string; accountNameAr: string; accountNameEn: string | null; fiscalPeriodId: string; periodNumber: number; amount: string };
export type BudgetDetail = Budget & { lines: BudgetLine[] };
export type Figures = { budget: string; actual: string; variance: string; variancePercent: string | null; favourable: boolean | null };
export type BudgetVariance = {
  budget: Budget;
  throughPeriod: number;
  periods: { fiscalPeriodId: string; periodNumber: number; name: string }[];
  accounts: (Figures & { accountId: string; accountCode: string; accountNameAr: string; accountNameEn: string | null; accountClass: "REVENUE" | "EXPENSE" })[];
  totals: { revenue: Figures; expense: Figures; netIncome: Figures };
};
/** One editable row of the grid: an account and its amount for each period id. */
export type BudgetGridRow = { accountId: string; amounts: Record<string, string> };

export const permission = <Code extends string>(code: Code) => ({ permission: code }) as const;
export const budgetPermissionPolicies = {
  view: permission("budgets.view"),
  manage: permission("budgets.manage"),
  approve: permission("budgets.approve"),
} as const;
export const branchesPolicy = permission("branches.view");

export const AMOUNT = /^(0|[1-9]\d{0,14})(\.\d{1,4})?$/;
/** True for an amount the API accepts: blank (zero) or up to four decimals, never negative. */
export function budgetAmountValid(value: string) {
  const trimmed = value.trim();
  return trimmed === "" || AMOUNT.test(trimmed);
}

/** The lines the API stores for a grid: blank and zero cells are left out. */
export function budgetGridLines(rows: BudgetGridRow[]) {
  return rows.flatMap((row) => Object.entries(row.amounts)
    .map(([fiscalPeriodId, amount]) => ({ accountId: row.accountId, fiscalPeriodId, amount: amount.trim() }))
    .filter((line) => line.amount !== "" && !/^0+(\.0+)?$/.test(line.amount)));
}

/** Splits an annual amount evenly over the periods; the last period takes the rounding remainder. */
export function spreadAnnualAmount(total: string, periodIds: string[]) {
  if (!AMOUNT.test(total.trim()) || periodIds.length === 0) return null;
  const [whole = "0", fraction = ""] = total.trim().split(".");
  const scaled = BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4));
  const share = scaled / BigInt(periodIds.length);
  const format = (value: bigint) => `${value / 10_000n}.${(value % 10_000n).toString().padStart(4, "0")}`;
  return Object.fromEntries(periodIds.map((id, index) => [id, format(index === periodIds.length - 1 ? scaled - share * BigInt(periodIds.length - 1) : share)]));
}

/** Sums four-decimal amounts exactly. */
export function sumAmounts(values: string[]) {
  let total = 0n;
  for (const value of values) {
    const trimmed = value.trim();
    if (!AMOUNT.test(trimmed)) continue;
    const [whole = "0", fraction = ""] = trimmed.split(".");
    total += BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4));
  }
  return `${total / 10_000n}.${(total % 10_000n).toString().padStart(4, "0")}`;
}

export type BudgetVarianceExportFormat = "csv" | "xlsx" | "pdf";
/** The download path for the variance report, with the same through-period as the screen. */
export function budgetVarianceExportPath(budgetId: string, format: BudgetVarianceExportFormat, throughPeriod: string) {
  return `/budgets/${budgetId}/variance/export/${format}${throughPeriod ? `?throughPeriod=${throughPeriod}` : ""}`;
}

export const PERCENT = /^-?\d{1,4}(\.\d{1,4})?$/;
/** True for an adjustment percent the API accepts: a decimal string from -100 to 1000. */
export function budgetCopyPercentValid(value: string) {
  const trimmed = value.trim();
  if (!PERCENT.test(trimmed)) return false;
  const scaled = Math.round(Number(trimmed) * 10_000);
  return scaled >= -1_000_000 && scaled <= 10_000_000;
}
/** The copy request body; a blank percent means no adjustment. */
export function budgetCopyBody(targetFiscalYearId: string, name: string, adjustmentPercent: string) {
  return {
    targetFiscalYearId,
    ...(name.trim() ? { name: name.trim() } : {}),
    adjustmentPercent: adjustmentPercent.trim() || "0",
  };
}

export const message = (cause: unknown) => cause instanceof Error ? cause.message : t("budgets.error");
export const statusText = (status: BudgetStatus) => status === "APPROVED" ? t("budgets.approved") : t("budgets.draft");
export const branchText = (budget: Budget) => budget.branch ? `${budget.branch.code} — ${localizedReferenceName(budget.branch)}` : t("budgets.wholeCompany");
