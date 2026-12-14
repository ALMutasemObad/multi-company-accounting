import { describe, expect, it, vi } from "vitest";
import {
  companyScopeGuardMode,
  companyScopeViolation,
  companyScopedModels,
  whereNamesCompany,
  withCompanyScopeGuard,
} from "../src/company-scope-guard.js";

describe("company scope guard", () => {
  it("derives the company-scoped models from the Prisma schema", () => {
    expect(companyScopedModels.has("SalesInvoice")).toBe(true);
    expect(companyScopedModels.has("Account")).toBe(true);
    expect(companyScopedModels.has("Company")).toBe(false);
  });

  it("accepts companyId directly, inside AND, or inside a compound unique key", () => {
    expect(whereNamesCompany({ companyId: 1n, id: 2n })).toBe(true);
    expect(whereNamesCompany({ AND: [{ status: "OPEN" }, { companyId: 1n }] })).toBe(true);
    expect(whereNamesCompany({ companyId_code: { companyId: 1n, code: "1000" } })).toBe(true);
    expect(whereNamesCompany({ id: 2n })).toBe(false);
    expect(whereNamesCompany({ companyId: undefined, id: 2n })).toBe(false);
    expect(whereNamesCompany({ OR: [{ companyId: 1n }, { id: 2n }] })).toBe(false);
  });

  it("checks where clauses for reads and writes and data for creates", () => {
    expect(companyScopeViolation("SalesInvoice", "findMany", { where: { status: "POSTED" } })).toBe("where");
    expect(companyScopeViolation("SalesInvoice", "findMany", {})).toBe("where");
    expect(companyScopeViolation("SalesInvoice", "updateMany", { where: { companyId: 1n }, data: {} })).toBeNull();
    expect(companyScopeViolation("SalesInvoice", "create", { data: { number: "1" } })).toBe("data");
    expect(companyScopeViolation("SalesInvoice", "create", { data: { companyId: 1n } })).toBeNull();
    expect(companyScopeViolation("SalesInvoice", "create", { data: { company: { connect: { id: 1n } } } })).toBeNull();
    expect(companyScopeViolation("Account", "createMany", { data: [{ companyId: 1n }, { code: "x" }] })).toBe("data");
    expect(companyScopeViolation("Company", "findMany", {})).toBeNull();
  });

  it("is off unless report or enforce is configured", () => {
    expect(companyScopeGuardMode(undefined)).toBe("off");
    expect(companyScopeGuardMode("yes")).toBe("off");
    expect(companyScopeGuardMode("enforce")).toBe("enforce");
  });

  it("checks delegate calls, including those inside interactive transactions", async () => {
    const findMany = vi.fn(async (_args: unknown) => [] as unknown[]);
    const client = {
      salesInvoice: { findMany },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ salesInvoice: { findMany } }),
    };
    const guarded = withCompanyScopeGuard(client, "enforce");
    await expect(guarded.salesInvoice.findMany({ where: { companyId: 1n } })).resolves.toEqual([]);
    expect(() => guarded.salesInvoice.findMany({ where: {} })).toThrow(/SalesInvoice\.findMany without companyId/u);
    await expect(guarded.$transaction(async (tx) =>
      (tx as typeof client).salesInvoice.findMany({ where: {} }))).rejects.toThrow(/Company scope guard/u);
    expect(withCompanyScopeGuard(client, "off")).toBe(client);
  });
});
