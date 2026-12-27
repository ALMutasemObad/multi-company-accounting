import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PayrollVault } from "../src/payroll/payroll-vault.js";
import { PayrollWageQueryAdapter, payrollWageComponents } from "../src/payroll/payroll-wage-query-port.js";
import type { PayrollTerms } from "../src/payroll/payroll-deductions.js";

// ADR-054 slice 2 (task 181): latest approved wage at a date, decision 1.
const vault = new PayrollVault("test", { test: Buffer.alloc(32, 5).toString("base64") }, "test");
const adapter = new PayrollWageQueryAdapter(vault);
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

type Row = {
  id: bigint; publicId: string; companyId: bigint; employeeId: bigint; currencyId: bigint;
  startsOn: Date; endsBefore: Date | null; version: number; encryptedTerms: unknown;
};
const row = (input: Partial<Row> & { terms: PayrollTerms }): Row => {
  const publicId = input.publicId ?? randomUUID();
  const companyId = input.companyId ?? 1n;
  return {
    id: input.id ?? 1n, publicId, companyId,
    employeeId: input.employeeId ?? 10n, currencyId: input.currencyId ?? 100n,
    startsOn: input.startsOn ?? date("2026-01-01"), endsBefore: input.endsBefore ?? null,
    version: input.version ?? 0,
    encryptedTerms: vault.seal({ companyId, kind: "AGREEMENT", publicId }, input.terms),
  };
};

/** In-memory stand-in honouring the exact where/orderBy the adapter sends. */
const txWith = (rows: Row[]) => {
  const findFirst = vi.fn(async (args: {
    where: { companyId: bigint; employeeId: bigint; startsOn: { lte: Date };
      OR: [{ endsBefore: null }, { endsBefore: { gt: Date } }] };
  }) => {
    const { where } = args;
    const asOf = where.startsOn.lte;
    return rows
      .filter(candidate => candidate.companyId === where.companyId
        && candidate.employeeId === where.employeeId
        && candidate.startsOn <= asOf
        && (candidate.endsBefore === null || candidate.endsBefore > where.OR[1].endsBefore.gt))
      .sort((left, right) => right.startsOn.getTime() - left.startsOn.getTime()
        || (right.id > left.id ? 1 : right.id < left.id ? -1 : 0))[0] ?? null;
  });
  return { tx: { payrollPayAgreement: { findFirst } } as never, findFirst };
};

describe("PayrollWageQueryAdapter.latestApprovedWage", () => {
  it("returns basic plus fixed allowance classified, fixed deduction excluded from the total", async () => {
    const { tx, findFirst } = txWith([row({ terms: { basicSalary: "7000.10", fixedAllowance: "1500.20", fixedDeduction: "100" } })]);
    const result = await adapter.latestApprovedWage(tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-06-15") });
    expect(result).toMatchObject({ companyId: "1", employeeId: "10", currencyId: "100",
      asOf: "2026-06-15", startsOn: "2026-01-01", endsBefore: null, approvedWage: "8500.30" });
    expect(result?.components).toEqual([
      { code: "BASIC", kind: "EARNING", source: "RECURRING", includedInApprovedWage: true, amount: "7000.10" },
      { code: "ALLOWANCE", kind: "EARNING", source: "RECURRING", includedInApprovedWage: true, amount: "1500.20" },
      { code: "FIXED_DEDUCTION", kind: "DEDUCTION", source: "RECURRING", includedInApprovedWage: false, amount: "100" },
    ]);
    // The single query names companyId and the covering window.
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 1n, employeeId: 10n, startsOn: { lte: date("2026-06-15") },
        OR: [{ endsBefore: null }, { endsBefore: { gt: date("2026-06-15") } }] },
    }));
  });

  it("returns only the basic component when the agreement has no allowance or deduction", async () => {
    const { tx } = txWith([row({ terms: { basicSalary: "5000", fixedAllowance: null, fixedDeduction: null } })]);
    const result = await adapter.latestApprovedWage(tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-06-15") });
    expect(result?.approvedWage).toBe("5000");
    expect(result?.components.map(component => component.code)).toEqual(["BASIC"]);
  });

  it("returns null when no agreement exists, and when none covers the date", async () => {
    const empty = txWith([]);
    await expect(adapter.latestApprovedWage(empty.tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-06-15") }))
      .resolves.toBeNull();
    const future = txWith([row({ startsOn: date("2026-07-01"),
      terms: { basicSalary: "5000", fixedAllowance: null, fixedDeduction: null } })]);
    await expect(adapter.latestApprovedWage(future.tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-06-15") }))
      .resolves.toBeNull();
    // endsBefore is exclusive: an agreement ending on the date no longer covers it.
    const ended = txWith([row({ endsBefore: date("2026-06-15"),
      terms: { basicSalary: "5000", fixedAllowance: null, fixedDeduction: null } })]);
    await expect(adapter.latestApprovedWage(ended.tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-06-15") }))
      .resolves.toBeNull();
  });

  it("covers the start date and picks the latest agreement in effect at the date", async () => {
    const { tx } = txWith([
      row({ id: 1n, startsOn: date("2025-01-01"), endsBefore: date("2026-01-01"),
        terms: { basicSalary: "4000", fixedAllowance: "500", fixedDeduction: null } }),
      row({ id: 2n, startsOn: date("2026-01-01"),
        terms: { basicSalary: "6000", fixedAllowance: "750.50", fixedDeduction: null } }),
    ]);
    const before = await adapter.latestApprovedWage(tx, { companyId: 1n, employeeId: 10n, asOf: date("2025-12-31") });
    expect(before?.approvedWage).toBe("4500");
    const onStart = await adapter.latestApprovedWage(tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-01-01") });
    expect(onStart?.approvedWage).toBe("6750.50");
    expect(onStart?.startsOn).toBe("2026-01-01");
  });

  it("isolates companies: each company reads only its own agreement for the employee", async () => {
    const { tx } = txWith([
      row({ id: 1n, companyId: 1n, terms: { basicSalary: "7000", fixedAllowance: "1000", fixedDeduction: null } }),
      row({ id: 2n, companyId: 2n, terms: { basicSalary: "9000", fixedAllowance: "2000", fixedDeduction: null } }),
    ]);
    const first = await adapter.latestApprovedWage(tx, { companyId: 1n, employeeId: 10n, asOf: date("2026-06-15") });
    const second = await adapter.latestApprovedWage(tx, { companyId: 2n, employeeId: 10n, asOf: date("2026-06-15") });
    expect(first?.approvedWage).toBe("8000");
    expect(second?.approvedWage).toBe("11000");
    expect(first?.agreementId).not.toBe(second?.agreementId);
    // An employee with an agreement only in the other company reads as absent here.
    const onlySecond = txWith([
      row({ id: 2n, companyId: 2n, employeeId: 20n, terms: { basicSalary: "9000", fixedAllowance: null, fixedDeduction: null } }),
    ]);
    await expect(adapter.latestApprovedWage(onlySecond.tx, { companyId: 1n, employeeId: 20n, asOf: date("2026-06-15") }))
      .resolves.toBeNull();
  });

  it("rejects an invalid as-of date", async () => {
    const { tx } = txWith([]);
    await expect(adapter.latestApprovedWage(tx, { companyId: 1n, employeeId: 10n, asOf: new Date("invalid") }))
      .rejects.toThrowError("INVALID_AS_OF");
  });
});

describe("payrollWageComponents", () => {
  it("totals included components exactly at their widest scale", () => {
    expect(payrollWageComponents({ basicSalary: "7000", fixedAllowance: "0.005", fixedDeduction: "10" }).approvedWage)
      .toBe("7000.005");
  });

  it("rejects non-positive or malformed agreement amounts", () => {
    expect(() => payrollWageComponents({ basicSalary: "0", fixedAllowance: null, fixedDeduction: null }))
      .toThrowError("INVALID_AGREEMENT_TERMS");
    expect(() => payrollWageComponents({ basicSalary: "7000", fixedAllowance: "-5", fixedDeduction: null }))
      .toThrowError("INVALID_AGREEMENT_TERMS");
  });
});
