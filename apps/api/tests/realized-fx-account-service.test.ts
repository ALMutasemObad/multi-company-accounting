import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { RealizedFxAccountService } from "../src/core-accounting/realized-fx-account-service.js";

type Row = { accountId: bigint; version: number; accountClass: "REVENUE" | "EXPENSE" };

/** A transaction double that answers only the reads the ADR-023 ports make. */
function transaction(rows: Partial<Record<"REALIZED_FX_GAIN" | "REALIZED_FX_LOSS", Row>>, locked = rows) {
  const byAccount = new Map(Object.values(rows).map((row) => [row!.accountId, row!]));
  return {
    company: { findUnique: async () => ({ baseCurrencyId: 1n }) },
    companyAccountingDefaultMapping: {
      findUnique: async ({ where }: { where: { companyId_key: { key: keyof typeof rows } } }) => {
        const row = rows[where.companyId_key.key];
        return row ? { accountId: row.accountId, version: row.version } : null;
      },
    },
    account: {
      findFirst: async ({ where }: { where: { id: bigint } }) => {
        const row = byAccount.get(where.id);
        return row ? {
          isActive: true,
          allowsPosting: true,
          isControlAccount: false,
          accountType: { class: row.accountClass },
          _count: { children: 0 },
        } : null;
      },
    },
    $queryRaw: async (query: Prisma.Sql) => {
      if (!query.sql.includes("company_accounting_default_mappings")) return [];
      const key = query.values.find((value) => value === "REALIZED_FX_GAIN" || value === "REALIZED_FX_LOSS") as keyof typeof rows;
      const row = locked[key];
      return row ? [{ account_id: row.accountId, version: row.version }] : [];
    },
  } as unknown as Prisma.TransactionClient;
}

const gain: Row = { accountId: 90n, version: 0, accountClass: "REVENUE" };
const loss: Row = { accountId: 91n, version: 2, accountClass: "EXPENSE" };
const failure = () => new Error("REALIZED_FX_ACCOUNT_NOT_CONFIGURED");

describe("RealizedFxAccountService (ADR-023 ADM-5B)", () => {
  const service = new RealizedFxAccountService();

  it("posts to the accounts in the company's mapping rows", async () => {
    const accounts = await service.resolve(transaction({ REALIZED_FX_GAIN: gain, REALIZED_FX_LOSS: loss }), 7n, failure);
    expect(accounts).toMatchObject({ baseCurrencyId: 1n, gainAccountId: 90n, lossAccountId: 91n });
    expect(accounts.mappings.map((mapping) => mapping.key)).toEqual(["REALIZED_FX_GAIN", "REALIZED_FX_LOSS"]);
  });

  it("fails closed when either mapping is missing, with no template fallback", async () => {
    await expect(service.resolve(transaction({ REALIZED_FX_GAIN: gain }), 7n, failure)).rejects.toThrow("REALIZED_FX_ACCOUNT_NOT_CONFIGURED");
  });

  it("fails closed when a mapping points to an account of the wrong class", async () => {
    const wrong = transaction({ REALIZED_FX_GAIN: { ...gain, accountClass: "EXPENSE" }, REALIZED_FX_LOSS: loss });
    await expect(service.resolve(wrong, 7n, failure)).rejects.toThrow("REALIZED_FX_ACCOUNT_NOT_CONFIGURED");
  });

  it("proves only the mapping of the account the entry posts to", async () => {
    const rows = { REALIZED_FX_GAIN: gain, REALIZED_FX_LOSS: loss };
    const accounts = await service.resolve(transaction(rows), 7n, failure);
    const gainChanged = transaction(rows, { REALIZED_FX_GAIN: { ...gain, version: 1 }, REALIZED_FX_LOSS: loss });
    await expect(service.assertStillCurrent(gainChanged, 7n, accounts, 91n, failure)).resolves.toBeUndefined();
    await expect(service.assertStillCurrent(gainChanged, 7n, accounts, 90n, failure)).rejects.toThrow("REALIZED_FX_ACCOUNT_NOT_CONFIGURED");
  });

  it("rejects an account that is not one of the resolved mappings", async () => {
    const rows = { REALIZED_FX_GAIN: gain, REALIZED_FX_LOSS: loss };
    const accounts = await service.resolve(transaction(rows), 7n, failure);
    await expect(service.assertStillCurrent(transaction(rows), 7n, accounts, 55n, failure)).rejects.toThrow("REALIZED_FX_ACCOUNT_NOT_CONFIGURED");
  });
});
