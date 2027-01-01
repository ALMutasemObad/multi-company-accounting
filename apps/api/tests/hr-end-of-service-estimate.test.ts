import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  HrEndOfServiceEstimateError,
  HrEndOfServiceEstimateService,
} from "../src/hr/hr-end-of-service-estimate-service.js";
import { HrEndOfServiceAdapter } from "../src/payroll/hr-end-of-service-adapter.js";

// ADR-054 slice 3 (task 182): display-only estimate endpoint service.
const employeeId = randomUUID();
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

function harness(options: {
  isOwner?: boolean;
  employeeCompanyId?: bigint;
  wage?: unknown;
  terminationDate?: Date | null;
  payrollEntitled?: boolean;
} = {}) {
  const employeeFindFirst = vi.fn(async (args: { where: { companyId: bigint; publicId: string } }) =>
    args.where.companyId === (options.employeeCompanyId ?? 1n)
      && args.where.publicId === employeeId
      ? {
          id: 10n, publicId: employeeId, hireDate: date("2020-01-01"),
          terminationDate: options.terminationDate === undefined
            ? date("2026-01-01") : options.terminationDate,
          terminationReason: "انتهى العقد", status: "TERMINATED",
        }
      : null);
  const tx = {
    company: { findFirst: vi.fn(async () => ({ organizationId: 7n, timezone: "Asia/Riyadh" })) },
    employee: { findFirst: employeeFindFirst },
    employmentContract: {
      findFirst: vi.fn(async () => ({
        contractType: "FIXED_TERM", startDate: date("2020-01-01"),
        endDate: date("2026-01-01"), status: "ENDED",
      })),
    },
    currency: { findFirst: vi.fn(async () => ({ code: "SAR", decimals: 2 })) },
  };
  const prisma = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const owners = { isOwner: vi.fn(async () => options.isOwner ?? true) };
  const wages = {
    latestApprovedWage: vi.fn(async () => options.wage === undefined ? {
      companyId: "1", employeeId: "10", agreementId: randomUUID(),
      agreementVersion: 2, currencyId: "100", asOf: "2026-01-01",
      startsOn: "2025-01-01", endsBefore: null,
      components: [
        { code: "BASIC", kind: "EARNING", source: "RECURRING", includedInApprovedWage: true, amount: "8000" },
        { code: "ALLOWANCE", kind: "EARNING", source: "RECURRING", includedInApprovedWage: true, amount: "2000" },
        { code: "FIXED_DEDUCTION", kind: "DEDUCTION", source: "RECURRING", includedInApprovedWage: false, amount: "100" },
      ],
      approvedWage: "10000",
    } : options.wage),
  };
  const service = new HrEndOfServiceEstimateService(
    prisma as never, new HrEndOfServiceAdapter(owners as never, wages as never, async () => options.payrollEntitled ?? true),
  );
  return { service, owners, wages, employeeFindFirst };
}

const context = { userId: 1n, companyId: 1n };

describe("HrEndOfServiceEstimateService.estimate", () => {
  it("returns inputs with sources, band breakdown and total for the owner", async () => {
    const { service, wages } = harness();
    const result = await service.estimate(context, employeeId, { reason: "CONTRACT_EXPIRY" });
    expect(result.displayOnly).toBe(true);
    expect(result.endDate).toBe("2026-01-01");
    expect(result.endDateIsAssumption).toBe(false);
    expect(result.inputs.map((input) => input.key)).toContain("referenceWage");
    expect(result.wage?.currencyCode).toBe("SAR");
    // 6 years + 1 inclusive day: 5*0.5 + ~1*1 months of 10000, full award.
    expect(result.estimate?.bands).toHaveLength(2);
    expect(result.estimate?.bands[0]).toMatchObject({ yearsInBand: "5", accruedMonths: "2.5" });
    expect(Number(result.estimate?.amount)).toBeGreaterThan(35000);
    expect(wages.latestApprovedWage).toHaveBeenCalledWith(
      expect.anything(),
      { companyId: 1n, employeeId: 10n, asOf: "2026-01-01" },
    );
  });

  it("hides everything from a non-owner before reading employee or wage", async () => {
    const { service, wages, employeeFindFirst } = harness({ isOwner: false });
    await expect(service.estimate(context, employeeId, { reason: "RESIGNATION" }))
      .rejects.toMatchObject({ reason: "OWNER_REQUIRED" });
    expect(employeeFindFirst).not.toHaveBeenCalled();
    expect(wages.latestApprovedWage).not.toHaveBeenCalled();
  });

  it("isolates companies: an employee of another company is not found", async () => {
    const { service, employeeFindFirst } = harness({ employeeCompanyId: 2n });
    await expect(service.estimate(context, employeeId, { reason: "RETIREMENT" }))
      .rejects.toBeInstanceOf(HrEndOfServiceEstimateError);
    expect(employeeFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 1n, publicId: employeeId },
    }));
  });

  it("reads no wage terms for a company without the payroll module", async () => {
    const { service, wages } = harness({ payrollEntitled: false });
    const result = await service.estimate(context, employeeId, { reason: "RESIGNATION" });
    expect(result.wage).toBeNull();
    expect(result.estimate).toBeNull();
    expect(wages.latestApprovedWage).not.toHaveBeenCalled();
  });

  it("shows inputs without a numeric estimate when no wage agreement covers the date", async () => {
    const { service } = harness({ wage: null });
    const result = await service.estimate(context, employeeId, { reason: "DEATH" });
    expect(result.wage).toBeNull();
    expect(result.estimate).toBeNull();
    expect(result.inputs.length).toBeGreaterThan(0);
  });

  it("estimates zero for dismissal for cause and labels a chosen date an assumption", async () => {
    const { service } = harness({ terminationDate: null });
    const result = await service.estimate(context, employeeId, {
      reason: "DISMISSAL_FOR_CAUSE", endDate: "2026-06-01",
    });
    expect(result.endDateIsAssumption).toBe(true);
    expect(result.estimate?.amount).toBe("0.00");
    expect(result.estimate?.entitlementKind).toBe("NONE");
  });
});
