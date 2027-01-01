import { Prisma } from "@prisma/client";

/**
 * ADR-054 slice 1: dated Saudi policy pack for the end-of-service award
 * (مكافأة نهاية الخدمة) ESTIMATE, plus its pure calculation.
 *
 * Display only: this module creates no journal entry, accrual, payroll run,
 * payment, or stored record, and it performs no I/O. Later slices own the
 * owner-only server-side gating and the "as of a chosen date" assumption
 * label for employees still in service.
 *
 * Owner decisions, recorded in docs/architecture/ADR-054-end-of-service-estimate.md:
 *
 * 1. Reference wage = basic salary + fixed allowances (housing/transport)
 *    from the pay agreement in force; commissions, overtime, and variable
 *    bonuses are excluded. Which components count is marked in the policy
 *    pack below, never as a country condition in the calculation. The wage
 *    definition must be confirmed by legal counsel before launch.
 * 2. Resignation (Article 85): nothing before 2 years, one third at 2-5
 *    years, two thirds at 5 to under 10 years, the full award at 10+.
 *    Full award for Article 87 cases, contract expiry, employer
 *    termination, retirement, death, and disability. Dismissal for a
 *    legitimate cause earns no award. This dated Saudi pack, with a test
 *    for every Article 85 boundary, must be confirmed by legal counsel.
 * 3. Service is counted in calendar days from joining to leaving,
 *    inclusive of both ends; a fraction of a year is days/365.
 * 4. Rounding to the halala is ROUND_HALF_UP on the final total only;
 *    intermediate values are never rounded.
 * 5. Only the owner sees the estimate, enforced server-side (later slice).
 * 6. An employee still in service gets an estimate as of a date the owner
 *    chooses, labelled as an assumption (later slice).
 *
 * Accrual itself follows Article 84: half a month's wage per year for the
 * first five years, one month's wage per year after that, pro-rata for a
 * fraction of a year.
 */

export type EndOfServiceReason =
  | "RESIGNATION"
  | "ARTICLE_87"
  | "CONTRACT_EXPIRY"
  | "EMPLOYER_TERMINATION"
  | "RETIREMENT"
  | "DEATH"
  | "DISABILITY"
  | "DISMISSAL_FOR_CAUSE";

export type EndOfServiceEntitlementKind = "RESIGNATION_TIERS" | "FULL" | "NONE";

export type EndOfServiceWageComponent = Readonly<{
  /** Component code as classified by the pack, e.g. "BASIC". */
  code: string;
  /** Monthly amount as a decimal string; never a Float/Number. */
  amount: string;
}>;

export type EndOfServicePolicyPack = Readonly<{
  id: string;
  country: "SA";
  version: number;
  /** First estimate date this pack may be selected for (YYYY-MM-DD). */
  effectiveFrom: string;
  /** Wage components that count toward the reference wage, by code. */
  includedComponentCodes: readonly string[];
  /** Known wage components that never count toward the reference wage. */
  excludedComponentCodes: readonly string[];
  /** Article 84 accrual: months of wage per service year, by band. */
  accrualBands: readonly Readonly<{
    /** Band applies to service years up to this cap; null = unbounded. */
    upToYears: string | null;
    monthsPerYear: string;
  }>[];
  /** Article 85 resignation tiers, ascending by minimum service years. */
  resignationTiers: readonly Readonly<{
    minServiceYears: string;
    /** Fraction of the accrued award, as numerator/denominator. */
    numerator: number;
    denominator: number;
  }>[];
  entitlementByReason: Readonly<Record<EndOfServiceReason, EndOfServiceEntitlementKind>>;
  /** Decision 1/2: counsel must confirm the pack before launch. */
  legalCounselConfirmationRequired: true;
}>;

export const SAUDI_END_OF_SERVICE_POLICY_PACK: EndOfServicePolicyPack = Object.freeze({
  id: "SA-END-OF-SERVICE-2026-12-27",
  country: "SA",
  version: 1,
  // The pack id carries the adoption date (2026-12-27). effectiveFrom is the
  // first service END date it covers: employees who left before adoption
  // still need an estimate, and Articles 84-85 did not change for the dates
  // this system holds. Counsel confirms the pack together with decisions 1-2.
  effectiveFrom: "2000-01-01",
  includedComponentCodes: Object.freeze([
    "BASIC",
    "HOUSING_ALLOWANCE",
    "TRANSPORT_ALLOWANCE",
    // The current pay agreement carries one combined fixed allowance; it is
    // the housing/transport class of decision 1 until agreements split it.
    "FIXED_ALLOWANCE",
    // Code used by the payroll wage query port (task 181) for the same
    // single fixed allowance.
    "ALLOWANCE",
  ]),
  excludedComponentCodes: Object.freeze([
    "COMMISSION",
    "OVERTIME",
    "VARIABLE_BONUS",
    // The agreement's fixed deduction is not wage (task 181 port marks it so).
    "FIXED_DEDUCTION",
  ]),
  accrualBands: Object.freeze([
    Object.freeze({ upToYears: "5", monthsPerYear: "0.5" }),
    Object.freeze({ upToYears: null, monthsPerYear: "1" }),
  ]),
  resignationTiers: Object.freeze([
    Object.freeze({ minServiceYears: "0", numerator: 0, denominator: 1 }),
    Object.freeze({ minServiceYears: "2", numerator: 1, denominator: 3 }),
    Object.freeze({ minServiceYears: "5", numerator: 2, denominator: 3 }),
    Object.freeze({ minServiceYears: "10", numerator: 1, denominator: 1 }),
  ]),
  entitlementByReason: Object.freeze({
    RESIGNATION: "RESIGNATION_TIERS",
    ARTICLE_87: "FULL",
    CONTRACT_EXPIRY: "FULL",
    EMPLOYER_TERMINATION: "FULL",
    RETIREMENT: "FULL",
    DEATH: "FULL",
    DISABILITY: "FULL",
    DISMISSAL_FOR_CAUSE: "NONE",
  }),
  legalCounselConfirmationRequired: true,
});

const POLICY_PACKS: readonly EndOfServicePolicyPack[] = Object.freeze([
  SAUDI_END_OF_SERVICE_POLICY_PACK,
]);

export class EndOfServicePolicyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "EndOfServicePolicyError";
  }
}

function assert(condition: unknown, code: string): asserts condition {
  if (!condition) throw new EndOfServicePolicyError(code);
}

const DAY_MS = 86_400_000;

/** Strict YYYY-MM-DD calendar date at UTC midnight. */
function parseDate(value: string, code: string): Date {
  assert(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value), code);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  assert(!Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value, code);
  return parsed;
}

/** Anniversary of `date` after `years`, clamping 29 Feb to 28 Feb. */
function addYearsClamped(date: Date, years: number): Date {
  const result = new Date(Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), date.getUTCDate()));
  if (result.getUTCMonth() !== date.getUTCMonth()) result.setUTCDate(0);
  return result;
}

/**
 * The pack in force for an estimate date. Fails closed when no dated pack
 * covers the date, so a future legal change adds a pack instead of editing
 * history.
 */
export function endOfServicePolicyPackFor(asOfDate: string): EndOfServicePolicyPack {
  parseDate(asOfDate, "INVALID_AS_OF_DATE");
  const pack = [...POLICY_PACKS]
    .filter((candidate) => candidate.effectiveFrom <= asOfDate)
    .sort((left, right) => (left.effectiveFrom < right.effectiveFrom ? 1 : -1))[0];
  assert(pack, "NO_POLICY_PACK_FOR_DATE");
  return pack;
}

export type EndOfServiceEstimateInput = Readonly<{
  /** First day of service (YYYY-MM-DD), counted in the duration. */
  hireDate: string;
  /** Last day of service (YYYY-MM-DD), counted in the duration. */
  endDate: string;
  reason: EndOfServiceReason;
  /** Monthly wage components from the pay agreement in force at endDate. */
  wageComponents: readonly EndOfServiceWageComponent[];
  /** Defaults to the pack in force at endDate. */
  policyPack?: EndOfServicePolicyPack;
}>;

export type EndOfServiceEstimate = Readonly<{
  policyPackId: string;
  policyPackVersion: number;
  policyPackEffectiveFrom: string;
  legalCounselConfirmationRequired: true;
  /** Always true: display-only estimate, never a payable amount. */
  isEstimate: true;
  reason: EndOfServiceReason;
  entitlementKind: EndOfServiceEntitlementKind;
  /** Calendar days from hireDate to endDate, inclusive of both ends. */
  serviceDaysInclusive: number;
  wholeServiceYears: number;
  /** Days past the last anniversary, counted inclusively (decision 3). */
  remainderDays: number;
  /** wholeServiceYears + remainderDays/365, unrounded. */
  serviceYears: string;
  /** Basic + fixed allowances per the pack, as a 2dp decimal string. */
  referenceWage: string;
  includedComponentCodes: readonly string[];
  excludedComponentCodes: readonly string[];
  /** Article 84 accrued months of wage before the Article 85 fraction. */
  accruedMonths: string;
  /** Per-band Article 84 breakdown, unrounded, in pack order. */
  bands: readonly Readonly<{
    upToYears: string | null;
    yearsInBand: string;
    monthsPerYear: string;
    accruedMonths: string;
  }>[];
  /** Fraction of the accrued award actually estimated, unrounded. */
  entitlementFraction: string;
  /** Final estimate, ROUND_HALF_UP to the halala (decision 4). */
  amount: string;
}>;

export function estimateEndOfServiceAward(input: EndOfServiceEstimateInput): EndOfServiceEstimate {
  const hire = parseDate(input.hireDate, "INVALID_HIRE_DATE");
  const end = parseDate(input.endDate, "INVALID_END_DATE");
  const pack = input.policyPack ?? endOfServicePolicyPackFor(input.endDate);
  assert(end >= hire, "END_BEFORE_HIRE");
  const entitlementKind = pack.entitlementByReason[input.reason];
  assert(entitlementKind, "UNKNOWN_REASON");

  // Decision 3: inclusive of both ends. Work with the exclusive end
  // (endDate + 1 day) so whole years complete on their anniversary and the
  // remainder is the inclusive day count past that anniversary.
  const endExclusive = new Date(end.getTime() + DAY_MS);
  const serviceDaysInclusive = Math.round((endExclusive.getTime() - hire.getTime()) / DAY_MS);
  let wholeServiceYears = endExclusive.getUTCFullYear() - hire.getUTCFullYear();
  if (addYearsClamped(hire, wholeServiceYears) > endExclusive) wholeServiceYears -= 1;
  const remainderDays = Math.round(
    (endExclusive.getTime() - addYearsClamped(hire, wholeServiceYears).getTime()) / DAY_MS,
  );
  // Decision 3 counts a partial year as days/365. A partial year that holds
  // 29 Feb can reach 365 days without completing the anniversary; it is
  // capped just below a whole year so it never counts as one.
  const partialYear = Prisma.Decimal.min(new Prisma.Decimal(remainderDays).dividedBy(365), new Prisma.Decimal(364).dividedBy(365));
  const serviceYears = new Prisma.Decimal(wholeServiceYears).plus(partialYear);

  // Decision 1: only pack-marked components count. An unclassified code
  // fails closed so a new component is classified in the pack, not silently
  // included or dropped.
  assert(Array.isArray(input.wageComponents) && input.wageComponents.length > 0, "WAGE_COMPONENTS_REQUIRED");
  const seen = new Set<string>();
  const included: string[] = [];
  const excluded: string[] = [];
  let referenceWage = new Prisma.Decimal(0);
  for (const component of input.wageComponents) {
    const code = typeof component.code === "string" ? component.code.trim() : "";
    assert(code.length > 0, "COMPONENT_CODE_REQUIRED");
    assert(!seen.has(code), "DUPLICATE_COMPONENT");
    seen.add(code);
    assert(
      typeof component.amount === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(component.amount),
      "INVALID_COMPONENT_AMOUNT",
    );
    if (pack.includedComponentCodes.includes(code)) {
      included.push(code);
      referenceWage = referenceWage.plus(new Prisma.Decimal(component.amount));
    } else if (pack.excludedComponentCodes.includes(code)) {
      excluded.push(code);
    } else {
      throw new EndOfServicePolicyError("UNCLASSIFIED_COMPONENT");
    }
  }
  assert(referenceWage.greaterThan(0), "REFERENCE_WAGE_REQUIRED");

  // Article 84 accrual across the pack's bands, unrounded.
  let accruedMonths = new Prisma.Decimal(0);
  let bandFloor = new Prisma.Decimal(0);
  const bands: { upToYears: string | null; yearsInBand: string; monthsPerYear: string; accruedMonths: string }[] = [];
  for (const band of pack.accrualBands) {
    const bandCap = band.upToYears === null ? serviceYears : Prisma.Decimal.min(serviceYears, band.upToYears);
    const yearsInBand = Prisma.Decimal.max(bandCap.minus(bandFloor), 0);
    const bandMonths = yearsInBand.times(band.monthsPerYear);
    accruedMonths = accruedMonths.plus(bandMonths);
    bands.push(Object.freeze({
      upToYears: band.upToYears, yearsInBand: yearsInBand.toString(),
      monthsPerYear: band.monthsPerYear, accruedMonths: bandMonths.toString(),
    }));
    if (band.upToYears !== null) bandFloor = new Prisma.Decimal(band.upToYears);
  }

  // Article 85 fraction (or full / none) from the pack, unrounded.
  let entitlementFraction: Prisma.Decimal;
  if (entitlementKind === "FULL") {
    entitlementFraction = new Prisma.Decimal(1);
  } else if (entitlementKind === "NONE") {
    entitlementFraction = new Prisma.Decimal(0);
  } else {
    // Tiers are crossed on anniversaries, not by the days/365 fraction: in a
    // span holding 29 Feb the fraction reaches 1 the day before the
    // anniversary, which must not move the employee up a tier early.
    const tier = [...pack.resignationTiers]
      .reverse()
      .find((candidate) => new Prisma.Decimal(wholeServiceYears).greaterThanOrEqualTo(candidate.minServiceYears));
    assert(tier, "NO_RESIGNATION_TIER");
    entitlementFraction = new Prisma.Decimal(tier.numerator).dividedBy(tier.denominator);
  }

  // Decision 4: the one and only rounding, on the final total.
  const amount = referenceWage
    .times(accruedMonths)
    .times(entitlementFraction)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

  return Object.freeze({
    policyPackId: pack.id,
    policyPackVersion: pack.version,
    policyPackEffectiveFrom: pack.effectiveFrom,
    legalCounselConfirmationRequired: true,
    isEstimate: true,
    reason: input.reason,
    entitlementKind,
    serviceDaysInclusive,
    wholeServiceYears,
    remainderDays,
    serviceYears: serviceYears.toString(),
    referenceWage: referenceWage.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2),
    includedComponentCodes: Object.freeze(included),
    excludedComponentCodes: Object.freeze(excluded),
    accruedMonths: accruedMonths.toString(),
    bands: Object.freeze(bands),
    entitlementFraction: entitlementFraction.toString(),
    amount: amount.toFixed(2),
  });
}
