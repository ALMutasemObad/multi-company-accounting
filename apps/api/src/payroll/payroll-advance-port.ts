import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

/** An advance with a balance that payroll may recover, amounts in the company's base currency. */
export type PayrollOpenAdvance = {
  advanceId: string;
  employeeId: string;
  currencyCode: string;
  purpose: string;
  dueOn: string | null;
  outstandingAmount: string;
  installmentAmount: string | null;
};
export type PayrollAdvanceRecovery = { advanceId: string; employeeId: string; amount: string };

export class PayrollAdvanceError extends Error {
  constructor(readonly reason: string) { super(reason); this.name = "PayrollAdvanceError"; }
}

/**
 * ADR-107: Payroll decides how much to withhold; Employee Advances owns the
 * balances and settles them in the payroll transaction.
 */
export interface PayrollAdvancePort {
  /** Advances already paid out on or before the date that still have a balance. */
  open(tx: Prisma.TransactionClient, companyId: bigint, paidOnOrBefore: Date): Promise<PayrollOpenAdvance[]>;
  recover(tx: Prisma.TransactionClient, context: ActorContext, input: { payrollRunId: string; settledOn: Date;
    description: string; recoveries: readonly PayrollAdvanceRecovery[] }): Promise<void>;
  undo(tx: Prisma.TransactionClient, context: ActorContext, input: { payrollRunId: string; reversalDate: Date }): Promise<void>;
}
