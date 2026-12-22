import type { SourceAccrualFailure } from "../core-accounting/source-accruals/source-accrual-port.js";

export type PosErrorReason =
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "NOT_FOUND"
  | "RETURNS_UNAVAILABLE"
  | "SALE_NOT_RETURNABLE"
  | "INVALID_RETURN_LINE"
  | "RETURN_EXCEEDS_SALE"
  | "INVALID_SHIFT_AMOUNT"
  | "INVALID_SHIFT_CASH_ACCOUNT"
  | "SHIFT_ALREADY_OPEN"
  | "SHIFT_NOT_OPEN"
  | "SHIFT_HELD_BY_OTHER_CASHIER"
  | "SHIFT_VARIANCE_NOTE_REQUIRED"
  // ADR-105: the company sells and refunds cash only inside an open shift.
  | "SHIFT_REQUIRED"
  | "VERSION_CONFLICT"
  // ADR-107: terminals.
  | "INVALID_TERMINAL_WAREHOUSE"
  | "INVALID_TERMINAL_CASH_ACCOUNT"
  | "TERMINAL_BRANCH_MISMATCH"
  | "TERMINAL_DRAWER_TAKEN"
  | "TERMINAL_SHIFT_OPEN"
  | "BRANCH_ACCESS_DENIED"
  // ADR-091: the over/short journal could not be posted, so the shift stays open.
  | "INVALID_SHIFT_DATE"
  | `SHIFT_VARIANCE_${SourceAccrualFailure}`;

export class PosError extends Error {
  constructor(public readonly reason: PosErrorReason) {
    super(reason);
  }
}
