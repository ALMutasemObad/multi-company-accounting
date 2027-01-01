import { POS_RECOVERY_REJECTION_REASONS } from "./pos-recovery-model";

/**
 * Task 271: every POS refusal the user can meet — checkout-rejection reasons
 * (apps/api/src/pos/checkout-rejection.ts, mirrored in pos-recovery-model)
 * and PosError reasons (apps/api/src/pos/pos-error.ts, including the
 * SHIFT_VARIANCE_<SourceAccrualFailure> expansions) — shows the translated
 * `errors.<CODE>` text, never the raw code. Codes caused by missing setup
 * also name the place that fixes them, so the UI can offer a button that
 * opens it instead of leaving the cashier with a dead-end message.
 *
 * The map is exhaustive over both code sets; pos-error-guidance.test.ts
 * re-reads the API sources and fails if a code is added without guidance
 * or without a message in all four locales.
 */
export type PosFixKind =
  | "warehouse" | "paymentMethod" | "cashAccount" | "period" | "currency"
  | "terminal" | "shift" | "defaultAccounts";

export type PosErrorCode =
  | typeof POS_RECOVERY_REJECTION_REASONS[number]
  // PosErrorReason literals from apps/api/src/pos/pos-error.ts.
  | "IDEMPOTENCY_MISMATCH" | "IDEMPOTENCY_IN_PROGRESS" | "NOT_FOUND"
  | "RETURNS_UNAVAILABLE" | "SALE_NOT_RETURNABLE" | "INVALID_RETURN_LINE"
  | "RETURN_EXCEEDS_SALE" | "INVALID_SHIFT_AMOUNT" | "INVALID_SHIFT_CASH_ACCOUNT"
  | "SHIFT_ALREADY_OPEN" | "SHIFT_NOT_OPEN" | "SHIFT_VARIANCE_NOTE_REQUIRED"
  | "VERSION_CONFLICT" | "INVALID_TERMINAL_WAREHOUSE" | "INVALID_TERMINAL_CASH_ACCOUNT"
  | "TERMINAL_BRANCH_MISMATCH" | "TERMINAL_DRAWER_TAKEN" | "TERMINAL_SHIFT_OPEN"
  | "BRANCH_ACCESS_DENIED" | "INVALID_SHIFT_DATE"
  // SHIFT_VARIANCE_<SourceAccrualFailure> expansions.
  | "SHIFT_VARIANCE_PERIOD_CLOSED"
  | "SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_REQUIRED"
  | "SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_INVALID"
  | "SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_CHANGED"
  | "SHIFT_VARIANCE_INVALID_COST_CENTER" | "SHIFT_VARIANCE_INVALID_BRANCH"
  | "SHIFT_VARIANCE_UNBALANCED" | "SHIFT_VARIANCE_INVALID_STATE"
  | "SHIFT_VARIANCE_ALREADY_REVERSED" | "SHIFT_VARIANCE_NOT_FOUND";

/** Fix destination per code, or null when the cart/data itself must change. */
export const POS_ERROR_FIX: Readonly<Record<PosErrorCode, PosFixKind | null>> = {
  // Checkout-rejection reasons.
  INVALID_STATE: null,
  PERIOD_CLOSED: "period",
  DATE_OUTSIDE_PERIOD: "period",
  INVALID_CUSTOMER: null,
  INVALID_ACCOUNT: null,
  INVALID_COST_CENTER: null,
  INVALID_TAX_RATE: null,
  INVALID_CURRENCY: "currency",
  WAREHOUSE_REQUIRED: "warehouse",
  INVALID_WAREHOUSE: "warehouse",
  INVALID_INVENTORY_ITEM: null,
  INVALID_QUANTITY_PRECISION: null,
  INSUFFICIENT_STOCK: null,
  INVENTORY_VALUATION_REQUIRED: null,
  INVENTORY_VALUE_MISMATCH: null,
  INVENTORY_ACCOUNTING_NOT_CONFIGURED: "defaultAccounts",
  INVALID_LINE: null,
  INVALID_DISCOUNT: null,
  INVALID_TOTAL: null,
  COUNTERPARTY_REQUIRED: null,
  INVALID_CASH_BANK_ACCOUNT: "cashAccount",
  INVALID_PAYMENT_METHOD: "paymentMethod",
  REFERENCE_REQUIRED: null,
  INVALID_AMOUNT: null,
  ALLOCATION_REQUIRED: null,
  ALLOCATION_MISMATCH: null,
  INVALID_ALLOCATION: null,
  OVER_ALLOCATION: null,
  REALIZED_FX_ACCOUNT_NOT_CONFIGURED: "defaultAccounts",
  SHIFT_HELD_BY_OTHER_CASHIER: "shift",
  SHIFT_REQUIRED: "shift",
  // PosError reasons.
  IDEMPOTENCY_MISMATCH: null,
  IDEMPOTENCY_IN_PROGRESS: null,
  NOT_FOUND: null,
  RETURNS_UNAVAILABLE: null,
  SALE_NOT_RETURNABLE: null,
  INVALID_RETURN_LINE: null,
  RETURN_EXCEEDS_SALE: null,
  INVALID_SHIFT_AMOUNT: "shift",
  INVALID_SHIFT_CASH_ACCOUNT: "cashAccount",
  SHIFT_ALREADY_OPEN: "shift",
  SHIFT_NOT_OPEN: "shift",
  SHIFT_VARIANCE_NOTE_REQUIRED: "shift",
  VERSION_CONFLICT: null,
  INVALID_TERMINAL_WAREHOUSE: "terminal",
  INVALID_TERMINAL_CASH_ACCOUNT: "terminal",
  TERMINAL_BRANCH_MISMATCH: "terminal",
  TERMINAL_DRAWER_TAKEN: "terminal",
  TERMINAL_SHIFT_OPEN: "shift",
  BRANCH_ACCESS_DENIED: null,
  INVALID_SHIFT_DATE: "shift",
  SHIFT_VARIANCE_PERIOD_CLOSED: "period",
  SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_REQUIRED: "defaultAccounts",
  SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_INVALID: "defaultAccounts",
  SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_CHANGED: "defaultAccounts",
  SHIFT_VARIANCE_INVALID_COST_CENTER: null,
  SHIFT_VARIANCE_INVALID_BRANCH: null,
  SHIFT_VARIANCE_UNBALANCED: null,
  SHIFT_VARIANCE_INVALID_STATE: null,
  SHIFT_VARIANCE_ALREADY_REVERSED: null,
  SHIFT_VARIANCE_NOT_FOUND: null,
};

export const POS_ERROR_CODES = Object.keys(POS_ERROR_FIX) as readonly PosErrorCode[];

/** The setup place that fixes this code, or null for non-setup refusals. */
export function posErrorFixKind(code: string | undefined): PosFixKind | null {
  return code && code in POS_ERROR_FIX ? POS_ERROR_FIX[code as PosErrorCode] : null;
}
