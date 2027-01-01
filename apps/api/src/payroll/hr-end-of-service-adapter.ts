import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";
import type {
  HrEndOfServicePort,
  HrEndOfServiceReason,
} from "../hr/hr-end-of-service-port.js";
import {
  estimateEndOfServiceAward,
  EndOfServicePolicyError,
} from "./end-of-service-policy.js";
import type { PayrollOwnerPort } from "./payroll-reference-ports.js";
import {
  PayrollWageQueryError,
  type PayrollWageQueryPort,
} from "./payroll-wage-query-port.js";

/** ADR-054 slice 3: Payroll implements HR's estimate port. */
export class HrEndOfServiceAdapter implements HrEndOfServicePort {
  constructor(
    private readonly owners: PayrollOwnerPort,
    /** Null when payroll encryption is not configured. */
    private readonly wages: PayrollWageQueryPort | null,
    /** Wage terms are payroll data: read them only for a company entitled to PAYROLL. */
    private readonly payrollEntitled: (companyId: bigint) => Promise<boolean>,
  ) {}

  isOwner(tx: Prisma.TransactionClient, context: ActorContext, organizationId: bigint) {
    return this.owners.isOwner(tx, context, organizationId);
  }

  async latestWage(tx: Prisma.TransactionClient, input: {
    companyId: bigint; employeeId: bigint; asOf: string;
  }) {
    if (!this.wages) return null;
    if (!(await this.payrollEntitled(input.companyId))) return null;
    try {
      return await this.wages.latestApprovedWage(tx, input);
    } catch (error) {
      if (error instanceof PayrollWageQueryError) {
        throw Object.assign(new Error(error.reason), { code: error.reason });
      }
      throw error;
    }
  }

  calculate(input: {
    hireDate: string; endDate: string; reason: HrEndOfServiceReason;
    wageComponents: readonly { code: string; amount: string }[];
  }) {
    try {
      return estimateEndOfServiceAward(input);
    } catch (error) {
      if (error instanceof EndOfServicePolicyError) {
        throw Object.assign(new Error(error.code), { code: error.code });
      }
      throw error;
    }
  }
}
