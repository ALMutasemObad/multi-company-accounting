import type { AccountClass, AccountingDefaultMappingKey } from "@prisma/client";

/**
 * ADR-023 key dictionary. `templateKey` is used only when seeding a company's
 * chart or backfilling legacy companies; runtime consumers resolve the stored
 * mapping row and never look up a template key or an account code.
 */
export type AccountingDefaultMappingRule = {
  key: AccountingDefaultMappingKey;
  accountClass: AccountClass;
  requiresControlAccount: boolean;
  templateKey: string;
};

export const accountingDefaultMappingRules: readonly AccountingDefaultMappingRule[] = [
  { key: "CUSTOMER_RECEIVABLE_DEFAULT", accountClass: "ASSET", requiresControlAccount: true, templateKey: "receivables" },
  { key: "SUPPLIER_PAYABLE_DEFAULT", accountClass: "LIABILITY", requiresControlAccount: true, templateKey: "payables" },
  { key: "SALES_REVENUE_DEFAULT", accountClass: "REVENUE", requiresControlAccount: false, templateKey: "sales-revenue" },
  { key: "SERVICE_REVENUE_DEFAULT", accountClass: "REVENUE", requiresControlAccount: false, templateKey: "service-revenue" },
  { key: "PURCHASE_EXPENSE_DEFAULT", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "purchases" },
  { key: "INVENTORY_ASSET", accountClass: "ASSET", requiresControlAccount: false, templateKey: "inventory" },
  { key: "INVENTORY_COGS", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "purchases" },
  { key: "INVENTORY_GAIN", accountClass: "REVENUE", requiresControlAccount: false, templateKey: "misc-income" },
  { key: "INVENTORY_LOSS", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "misc-expense" },
  { key: "INVENTORY_OPENING_EQUITY", accountClass: "EQUITY", requiresControlAccount: false, templateKey: "retained-earnings" },
  { key: "REALIZED_FX_GAIN", accountClass: "REVENUE", requiresControlAccount: false, templateKey: "realized-fx-gain" },
  { key: "REALIZED_FX_LOSS", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "realized-fx-loss" },
  { key: "RETAINED_EARNINGS", accountClass: "EQUITY", requiresControlAccount: false, templateKey: "retained-earnings" },
  { key: "PAYROLL_EXPENSE", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "salary-expense" },
  { key: "PAYROLL_PAYABLE", accountClass: "LIABILITY", requiresControlAccount: false, templateKey: "salaries-payable" },
  { key: "EMPLOYEE_EXPENSE_DEFAULT", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "misc-expense" },
  { key: "EMPLOYEE_REIMBURSEMENT_PAYABLE", accountClass: "LIABILITY", requiresControlAccount: false, templateKey: "accrued-expenses" },
  // ADR-091: one account for both shortages (debit) and overages (credit).
  { key: "POS_CASH_OVER_SHORT", accountClass: "EXPENSE", requiresControlAccount: false, templateKey: "misc-expense" },
  // ADR-090: amounts withheld from salaries and owed to third parties (social insurance and similar).
  { key: "PAYROLL_DEDUCTIONS_PAYABLE", accountClass: "LIABILITY", requiresControlAccount: false, templateKey: "other-payables" },
  // ADR-093: money employees still owe from advances and custody.
  { key: "EMPLOYEE_ADVANCES", accountClass: "ASSET", requiresControlAccount: false, templateKey: "employee-advances" },
];

/**
 * Keys that already have a consumer on materialized rows. Only these are seeded
 * and backfilled; a key joins this list in the same change that moves its
 * consumer (ADM-5A inventory, ADM-5B FX, ADM-4 parties) together with the
 * settings endpoint that lets an administrator replace it. Seeding a key with no
 * consumer would only block account deletion without any benefit.
 */
export const activeAccountingDefaultMappingKeys: readonly AccountingDefaultMappingKey[] = [
  // ADR-023 ADM-4: the account a new customer or supplier gets when none is chosen.
  "CUSTOMER_RECEIVABLE_DEFAULT",
  "SUPPLIER_PAYABLE_DEFAULT",
  "RETAINED_EARNINGS",
  // ADR-030: payroll accrual and employee expense claim accrual.
  "PAYROLL_EXPENSE",
  "PAYROLL_PAYABLE",
  "EMPLOYEE_EXPENSE_DEFAULT",
  "EMPLOYEE_REIMBURSEMENT_PAYABLE",
  // ADR-091: POS shift cash over/short.
  "POS_CASH_OVER_SHORT",
  // ADR-090: payroll withholdings.
  "PAYROLL_DEDUCTIONS_PAYABLE",
  // ADR-093: employee advances and custody.
  "EMPLOYEE_ADVANCES",
  // ADR-041 (ADM-5A): manual inventory movements, stock count settlement and
  // invoice stock valuation.
  "INVENTORY_ASSET",
  "INVENTORY_COGS",
  "INVENTORY_GAIN",
  "INVENTORY_LOSS",
  "INVENTORY_OPENING_EQUITY",
  // ADR-023 ADM-5B: realized FX gain and loss on settled receipts and payments.
  "REALIZED_FX_GAIN",
  "REALIZED_FX_LOSS",
];

const rulesByKey = new Map(accountingDefaultMappingRules.map((rule) => [rule.key, rule]));

export function accountingDefaultMappingRule(key: AccountingDefaultMappingKey): AccountingDefaultMappingRule {
  const rule = rulesByKey.get(key);
  if (!rule) throw new Error(`Unknown accounting default mapping key: ${key}`);
  return rule;
}
