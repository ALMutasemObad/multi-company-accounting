import type { Prisma } from "@prisma/client";
import { z } from "zod";
import type { PayrollTerms } from "./payroll-deductions.js";
import type { PayrollVault } from "./payroll-vault.js";

/**
 * ADR-054 slice 1, wage port (task 181): read-only port for the latest pay agreement in
 * effect at a date, for end-of-service wage determination.
 *
 * Decision 1: the approved wage is the basic salary plus the fixed allowance
 * (housing/transport as stored in the agreement) from the agreement in effect
 * at the date. Variable pay (commissions, overtime, bonuses) never enters:
 * those are one-off run adjustments (BONUS/OVERTIME/OTHER_EARNING), not
 * agreement terms, so this port cannot return them. The fixed deduction is
 * returned classified but excluded from the approved wage.
 *
 * Every component is returned classified (code, kind, source and whether
 * decision 1 includes it) so the EOS policy pack (task 151) can mark the
 * included components itself instead of depending on this slice's total.
 *
 * Display only: this port reads and classifies. It posts nothing, creates no
 * payroll run and pays nothing. Payroll amounts are private (ADR-029): the
 * caller must authorize the reader before calling; the port performs no RBAC.
 */
export type PayrollWageComponentCode = "BASIC" | "ALLOWANCE" | "FIXED_DEDUCTION";

export type PayrollWageComponent = Readonly<{
  code: PayrollWageComponentCode;
  kind: "EARNING" | "DEDUCTION";
  source: "RECURRING";
  /** Decision 1 marking: basic + fixed allowance in, fixed deduction out. */
  includedInApprovedWage: boolean;
  amount: string;
}>;

export type PayrollApprovedWage = Readonly<{
  companyId: string;
  employeeId: string;
  agreementId: string;
  agreementVersion: number;
  currencyId: string;
  /** The date the wage was read at, ISO yyyy-mm-dd. */
  asOf: string;
  startsOn: string;
  endsBefore: string | null;
  components: readonly PayrollWageComponent[];
  /** Exact sum of the components decision 1 includes, as a decimal string. */
  approvedWage: string;
}>;

export class PayrollWageQueryError extends Error {
  constructor(readonly reason: string) { super(reason); this.name = "PayrollWageQueryError"; }
}

export interface PayrollWageQueryPort {
  /**
   * The agreement in effect at `asOf` (startsOn inclusive, endsBefore
   * exclusive; latest startsOn wins), or null when no agreement covers the
   * date in this company. Every query names `companyId`.
   */
  latestApprovedWage(tx: Prisma.TransactionClient, input: {
    companyId: bigint;
    employeeId: bigint;
    /**
     * The calendar day to read at. Pass the company-local day as YYYY-MM-DD
     * (decision 6: "today" is today in the company's time zone). A Date is
     * read as its UTC calendar day.
     */
    asOf: Date | string;
  }): Promise<PayrollApprovedWage | null>;
}

// ADR-090: fixedDeduction is optional so agreements sealed before deductions still open.
// Mirrors the terms schema PayrollService seals; kept local so this port stays independent.
const termsSchema = z.object({ basicSalary: z.string(), fixedAllowance: z.string().nullable(), fixedDeduction: z.string().nullable().optional() })
  .strict().transform((terms): PayrollTerms => ({ ...terms, fixedDeduction: terms.fixedDeduction ?? null }));

const amountPattern = /^(?:0|[1-9]\d{0,18})(?:\.\d{1,8})?$/;
const assertAmount = (value: string) => {
  if (!amountPattern.test(value) || !/[1-9]/.test(value)) throw new PayrollWageQueryError("INVALID_AGREEMENT_TERMS");
};

const minor = (value: string, decimals: number) => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
};
const format = (value: bigint, decimals: number) => {
  const scale = 10n ** BigInt(decimals);
  return decimals === 0 ? value.toString() : `${value / scale}.${(value % scale).toString().padStart(decimals, "0")}`;
};

/** Classifies agreement terms for decision 1 and totals the included components exactly. */
export function payrollWageComponents(terms: PayrollTerms): { components: readonly PayrollWageComponent[]; approvedWage: string } {
  assertAmount(terms.basicSalary);
  if (terms.fixedAllowance !== null) assertAmount(terms.fixedAllowance);
  if (terms.fixedDeduction !== null) assertAmount(terms.fixedDeduction);
  const components: PayrollWageComponent[] = [
    Object.freeze({ code: "BASIC", kind: "EARNING", source: "RECURRING", includedInApprovedWage: true, amount: terms.basicSalary }),
    ...(terms.fixedAllowance !== null
      ? [Object.freeze({ code: "ALLOWANCE" as const, kind: "EARNING" as const, source: "RECURRING" as const, includedInApprovedWage: true, amount: terms.fixedAllowance })]
      : []),
    ...(terms.fixedDeduction !== null
      ? [Object.freeze({ code: "FIXED_DEDUCTION" as const, kind: "DEDUCTION" as const, source: "RECURRING" as const, includedInApprovedWage: false, amount: terms.fixedDeduction })]
      : []),
  ];
  const included = components.filter(component => component.includedInApprovedWage);
  const decimals = Math.max(0, ...included.map(component => component.amount.split(".")[1]?.length ?? 0));
  const total = included.reduce((sum, component) => sum + minor(component.amount, decimals), 0n);
  return { components: Object.freeze(components), approvedWage: format(total, decimals) };
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Payroll owns PayrollPayAgreement; this adapter is its only wage read for other contexts. */
export class PayrollWageQueryAdapter implements PayrollWageQueryPort {
  constructor(private readonly vault: PayrollVault) {}

  async latestApprovedWage(tx: Prisma.TransactionClient, input: { companyId: bigint; employeeId: bigint; asOf: Date | string }) {
    const day = typeof input.asOf === "string" ? input.asOf : Number.isNaN(input.asOf.getTime()) ? "" : iso(input.asOf);
    const asOf = new Date(`${day}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(asOf.getTime()) || iso(asOf) !== day) {
      throw new PayrollWageQueryError("INVALID_AS_OF");
    }
    const agreement = await tx.payrollPayAgreement.findFirst({
      where: { companyId: input.companyId, employeeId: input.employeeId,
        startsOn: { lte: asOf }, OR: [{ endsBefore: null }, { endsBefore: { gt: asOf } }] },
      orderBy: [{ startsOn: "desc" }, { id: "desc" }],
      select: { publicId: true, companyId: true, employeeId: true, currencyId: true,
        startsOn: true, endsBefore: true, version: true, encryptedTerms: true },
    });
    if (!agreement) return null;
    const terms = this.vault.open(
      { companyId: input.companyId, kind: "AGREEMENT", publicId: agreement.publicId },
      agreement.encryptedTerms, termsSchema);
    const { components, approvedWage } = payrollWageComponents(terms);
    return Object.freeze({
      companyId: String(agreement.companyId),
      employeeId: String(agreement.employeeId),
      agreementId: agreement.publicId,
      agreementVersion: agreement.version,
      currencyId: String(agreement.currencyId),
      asOf: iso(asOf),
      startsOn: iso(agreement.startsOn),
      endsBefore: agreement.endsBefore ? iso(agreement.endsBefore) : null,
      components,
      approvedWage,
    });
  }
}
