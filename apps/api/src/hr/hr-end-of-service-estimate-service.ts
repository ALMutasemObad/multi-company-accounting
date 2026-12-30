import type { PrismaClient } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";
import {
  estimateEndOfServiceAward,
  EndOfServicePolicyError,
  type EndOfServiceReason,
} from "../payroll/end-of-service-policy.js";
import type { PayrollOwnerPort } from "../payroll/payroll-reference-ports.js";
import {
  PayrollWageQueryError,
  type PayrollWageQueryPort,
} from "../payroll/payroll-wage-query-port.js";
import { todayInTimezone } from "./hr-leave-policy.js";

/**
 * ADR-054 slice 3 (task 182): one display-only end-of-service estimate
 * endpoint in HR. It combines the dated policy pack (slice 1) with the
 * payroll wage port (slice 2) and returns every input with its source, the
 * band breakdown and the total. Owner only, gated in the server before any
 * wage is read; no journal, payroll run, payment or stored record.
 */
export type HrEndOfServiceEstimateFailure =
  | "OWNER_REQUIRED"
  | "NOT_FOUND"
  | "END_BEFORE_HIRE"
  | "INVALID_END_DATE"
  | "NO_POLICY_PACK_FOR_DATE"
  | "UNCLASSIFIED_COMPONENT"
  | "REFERENCE_WAGE_REQUIRED"
  | "INVALID_AGREEMENT_TERMS"
  | "INVALID_AS_OF";

export class HrEndOfServiceEstimateError extends Error {
  constructor(public readonly reason: HrEndOfServiceEstimateFailure) {
    super(reason);
    this.name = "HrEndOfServiceEstimateError";
  }
}

const iso = (value: Date) => value.toISOString().slice(0, 10);

export class HrEndOfServiceEstimateService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly owners: PayrollOwnerPort,
    /** Null when payroll encryption is not configured: wage reads as absent. */
    private readonly wages: PayrollWageQueryPort | null,
  ) {}

  async estimate(
    context: ActorContext,
    employeePublicId: string,
    input: { reason: EndOfServiceReason; endDate?: string | undefined },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const company = await tx.company.findFirst({
        where: { id: context.companyId },
        select: { organizationId: true, timezone: true },
      });
      if (!company) throw new HrEndOfServiceEstimateError("NOT_FOUND");
      // Decision 5: owner only, checked before the employee or any wage is
      // read so a non-owner learns neither the amount nor its inputs.
      if (!(await this.owners.isOwner(tx, context, company.organizationId))) {
        throw new HrEndOfServiceEstimateError("OWNER_REQUIRED");
      }
      const employee = await tx.employee.findFirst({
        where: { companyId: context.companyId, publicId: employeePublicId },
        select: {
          id: true, publicId: true, hireDate: true,
          terminationDate: true, terminationReason: true, status: true,
        },
      });
      if (!employee) throw new HrEndOfServiceEstimateError("NOT_FOUND");
      const contract = await tx.employmentContract.findFirst({
        where: { companyId: context.companyId, employeeId: employee.id },
        orderBy: [{ startDate: "desc" }, { id: "desc" }],
        select: { contractType: true, startDate: true, endDate: true, status: true },
      });

      const hireDate = iso(employee.hireDate);
      const terminationDate = employee.terminationDate ? iso(employee.terminationDate) : null;
      // Decision 6: still in service (or a chosen date) is an assumption.
      const endDate = input.endDate ?? terminationDate
        ?? iso(todayInTimezone(company.timezone));
      const endDateIsAssumption = terminationDate === null || endDate !== terminationDate;
      if (endDate < hireDate) throw new HrEndOfServiceEstimateError("END_BEFORE_HIRE");

      const inputs = [
        { key: "hireDate", value: hireDate, source: "Employee.hireDate" },
        {
          key: "endDate", value: endDate,
          source: endDateIsAssumption ? "owner-chosen assumption" : "Employee.terminationDate",
        },
        { key: "reason", value: input.reason, source: "owner-selected at display" },
        {
          key: "terminationReasonText", value: employee.terminationReason,
          source: "Employee.terminationReason",
        },
        {
          key: "contractType", value: contract?.contractType ?? null,
          source: contract ? "EmploymentContract (latest)" : "not recorded",
        },
      ];

      let wage = null;
      if (this.wages) {
        try {
          wage = await this.wages.latestApprovedWage(tx, {
            companyId: context.companyId, employeeId: employee.id, asOf: endDate,
          });
        } catch (error) {
          if (error instanceof PayrollWageQueryError) {
            throw new HrEndOfServiceEstimateError(
              error.reason === "INVALID_AS_OF" ? "INVALID_AS_OF" : "INVALID_AGREEMENT_TERMS",
            );
          }
          throw error;
        }
      }
      if (!wage) {
        // ADR-054: no wage agreement in force means no numeric estimate;
        // service inputs alone are shown.
        return {
          employeeId: employee.publicId, isEstimate: true as const,
          displayOnly: true as const, endDate, endDateIsAssumption,
          inputs, wage: null, estimate: null,
        };
      }
      const currency = await tx.currency.findFirst({
        where: { id: BigInt(wage.currencyId) },
        select: { code: true, decimals: true },
      });
      let estimate;
      try {
        estimate = estimateEndOfServiceAward({
          hireDate, endDate, reason: input.reason,
          wageComponents: wage.components.map(({ code, amount }) => ({ code, amount })),
        });
      } catch (error) {
        if (error instanceof EndOfServicePolicyError) {
          const known: HrEndOfServiceEstimateFailure[] = [
            "END_BEFORE_HIRE", "NO_POLICY_PACK_FOR_DATE",
            "UNCLASSIFIED_COMPONENT", "REFERENCE_WAGE_REQUIRED",
          ];
          throw new HrEndOfServiceEstimateError(
            known.includes(error.code as HrEndOfServiceEstimateFailure)
              ? (error.code as HrEndOfServiceEstimateFailure)
              : "INVALID_END_DATE",
          );
        }
        throw error;
      }
      return {
        employeeId: employee.publicId, isEstimate: true as const,
        displayOnly: true as const, endDate, endDateIsAssumption,
        inputs: [
          ...inputs,
          {
            key: "referenceWage", value: estimate.referenceWage,
            source: `PayrollPayAgreement ${wage.agreementId} v${wage.agreementVersion} in force at ${endDate}`,
          },
        ],
        wage: {
          agreementId: wage.agreementId, agreementVersion: wage.agreementVersion,
          startsOn: wage.startsOn, endsBefore: wage.endsBefore,
          currencyCode: currency?.code ?? null,
          currencyDecimals: currency?.decimals ?? null,
          components: wage.components, approvedWage: wage.approvedWage,
        },
        estimate,
      };
    });
  }
}
