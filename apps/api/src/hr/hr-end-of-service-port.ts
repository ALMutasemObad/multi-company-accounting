import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

/**
 * ADR-054 slice 3: HR-owned port for the end-of-service estimate. Payroll
 * implements it (policy pack, wage query, owner gate) so HR never imports
 * payroll internals or reads encrypted wage terms itself.
 */
export type HrEndOfServiceReason =
  | "RESIGNATION" | "ARTICLE_87" | "CONTRACT_EXPIRY" | "EMPLOYER_TERMINATION"
  | "RETIREMENT" | "DEATH" | "DISABILITY" | "DISMISSAL_FOR_CAUSE";

export type HrEndOfServiceWage = Readonly<{
  agreementId: string;
  agreementVersion: number;
  currencyId: string;
  startsOn: string;
  endsBefore: string | null;
  components: readonly Readonly<{
    code: string; kind: string; source: string;
    includedInApprovedWage: boolean; amount: string;
  }>[];
  approvedWage: string;
}>;

export type HrEndOfServiceCalculation = Readonly<{
  policyPackId: string;
  policyPackVersion: number;
  policyPackEffectiveFrom: string;
  legalCounselConfirmationRequired: true;
  isEstimate: true;
  reason: HrEndOfServiceReason;
  entitlementKind: string;
  serviceDaysInclusive: number;
  wholeServiceYears: number;
  remainderDays: number;
  serviceYears: string;
  referenceWage: string;
  includedComponentCodes: readonly string[];
  excludedComponentCodes: readonly string[];
  accruedMonths: string;
  bands: readonly Readonly<{
    upToYears: string | null; yearsInBand: string;
    monthsPerYear: string; accruedMonths: string;
  }>[];
  entitlementFraction: string;
  amount: string;
}>;

/** Failures carry a stable `code` the HR service maps to its error reasons. */
export interface HrEndOfServicePort {
  isOwner(tx: Prisma.TransactionClient, context: ActorContext, organizationId: bigint): Promise<boolean>;
  /** Null when no agreement covers the date, or payroll is not configured. */
  latestWage(tx: Prisma.TransactionClient, input: {
    companyId: bigint; employeeId: bigint; asOf: string;
  }): Promise<HrEndOfServiceWage | null>;
  calculate(input: {
    hireDate: string; endDate: string; reason: HrEndOfServiceReason;
    wageComponents: readonly { code: string; amount: string }[];
  }): HrEndOfServiceCalculation;
}
