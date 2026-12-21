import type { AccountingDefaultMappingKey, Prisma, PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  InventoryMovementError,
  InventoryMovementService,
  type InventoryMovementInput,
} from "../src/inventory/inventory-movement-service.js";

const input: InventoryMovementInput = {
  movementType: "ADJUSTMENT_IN",
  movementDate: "2050-01-01",
  description: "inventory adjustment",
  lines: [{ inventoryItemId: 4n, toWarehouseId: 3n, quantity: "1", unitCostBase: "10" }],
};

type ManualPolicy = {
  baseCurrencyId: bigint;
  inventoryAccountId: bigint;
  offsetAccountId: bigint;
  mappings: Array<{ key: AccountingDefaultMappingKey; accountId: bigint; mappingVersion: number }>;
};

type MappingRow = { accountId: bigint; version: number; accountClass: string };

/** A transaction double for the ADR-023 inspect and command ports. */
function mappingCommandTx(rows: Partial<Record<AccountingDefaultMappingKey, MappingRow>>) {
  let lastKey: AccountingDefaultMappingKey | null = null;
  const byAccount = new Map(Object.values(rows).map((row) => [row!.accountId, row!]));
  return {
    company: { findFirst: vi.fn().mockResolvedValue({ baseCurrencyId: 1n }) },
    companyAccountingDefaultMapping: {
      findUnique: vi.fn(async ({ where }: { where: { companyId_key: { key: AccountingDefaultMappingKey } } }) => {
        lastKey = where.companyId_key.key;
        const row = rows[lastKey];
        return row ? { accountId: row.accountId, version: row.version } : null;
      }),
    },
    account: {
      findFirst: vi.fn(async ({ where }: { where: { id: bigint } }) => {
        const row = byAccount.get(where.id);
        return row ? {
          isActive: true, allowsPosting: true, isControlAccount: false,
          accountType: { class: row.accountClass }, _count: { children: 0 },
        } : null;
      }),
    },
    // Account lock, then the mapping row lock, for the key read just before.
    $queryRaw: vi.fn(async (query: { sql: string }) => {
      if (!query.sql.includes("company_accounting_default_mappings")) return [];
      const row = lastKey ? rows[lastKey] : undefined;
      return row ? [{ account_id: row.accountId, version: row.version }] : [];
    }),
  } as unknown as Prisma.TransactionClient & {
    companyAccountingDefaultMapping: { findUnique: ReturnType<typeof vi.fn> };
  };
}

function policy(): ManualPolicy {
  return {
    baseCurrencyId: 1n,
    inventoryAccountId: 11n,
    offsetAccountId: 12n,
    mappings: [
      { key: "INVENTORY_ASSET", accountId: 11n, mappingVersion: 0 },
      { key: "INVENTORY_GAIN", accountId: 12n, mappingVersion: 0 },
    ],
  };
}

async function assertStillCurrent(tx: Prisma.TransactionClient, expected: ManualPolicy) {
  const service = new InventoryMovementService({} as PrismaClient);
  const writer = service as unknown as {
    assertManualAccountingPolicyStillCurrent(
      client: Prisma.TransactionClient,
      companyId: bigint,
      expected: ManualPolicy,
    ): Promise<void>;
  };
  return writer.assertManualAccountingPolicyStillCurrent(tx, 7n, expected);
}

describe("Inventory mapping recheck after centralized posting account locks (ADR-041)", () => {
  it("builds the movement from the preliminary policy without taking a partial local account lock", async () => {
    const tx = { marker: "same-transaction" } as unknown as Prisma.TransactionClient;
    const service = new InventoryMovementService({} as PrismaClient);
    const resolved = policy();
    const resolveManualAccountingPolicy = vi.fn().mockResolvedValue(resolved);
    const createInTransaction = vi.fn().mockResolvedValue({ id: 21n, lines: [] });
    const writer = service as unknown as {
      resolveManualAccountingPolicy: typeof resolveManualAccountingPolicy;
      createInTransaction: typeof createInTransaction;
      createManualMovementWithAccountingPolicy(
        client: Prisma.TransactionClient,
        context: { companyId: bigint; userId: bigint },
        movement: InventoryMovementInput,
      ): Promise<unknown>;
    };
    writer.resolveManualAccountingPolicy = resolveManualAccountingPolicy;
    writer.createInTransaction = createInTransaction;

    await expect(writer.createManualMovementWithAccountingPolicy(
      tx,
      { companyId: 7n, userId: 9n },
      input,
    )).resolves.toEqual({ created: { id: 21n, lines: [] }, policy: resolved });
    expect(resolveManualAccountingPolicy).toHaveBeenCalledTimes(1);
    expect(createInTransaction).toHaveBeenCalledWith(tx, { companyId: 7n, userId: 9n }, input);
  });

  it("fails closed when a mapping row changed after PostingEngine takes the complete lock set", async () => {
    const tx = mappingCommandTx({
      INVENTORY_ASSET: { accountId: 11n, version: 0, accountClass: "ASSET" },
      INVENTORY_GAIN: { accountId: 13n, version: 1, accountClass: "REVENUE" },
    });
    await expect(assertStillCurrent(tx, policy())).rejects.toEqual(
      new InventoryMovementError("INVENTORY_ACCOUNTING_NOT_CONFIGURED"),
    );
  });

  it("fails closed when the mapped offset account is no longer eligible after the locks", async () => {
    const tx = mappingCommandTx({
      INVENTORY_ASSET: { accountId: 11n, version: 0, accountClass: "ASSET" },
      INVENTORY_GAIN: { accountId: 12n, version: 0, accountClass: "LIABILITY" },
    });
    await expect(assertStillCurrent(tx, policy())).rejects.toEqual(
      new InventoryMovementError("INVENTORY_ACCOUNTING_NOT_CONFIGURED"),
    );
  });

  it("locks each mapping row in key order and accepts an unchanged policy", async () => {
    const tx = mappingCommandTx({
      INVENTORY_ASSET: { accountId: 11n, version: 0, accountClass: "ASSET" },
      INVENTORY_GAIN: { accountId: 12n, version: 0, accountClass: "REVENUE" },
    });
    const reversed = { ...policy(), mappings: [...policy().mappings].reverse() };
    await expect(assertStillCurrent(tx, reversed)).resolves.toBeUndefined();
    const keys = (tx.companyAccountingDefaultMapping.findUnique as ReturnType<typeof vi.fn>).mock.calls
      .map(([args]) => (args as { where: { companyId_key: { key: string } } }).where.companyId_key.key);
    expect(keys).toEqual(["INVENTORY_ASSET", "INVENTORY_GAIN"]);
  });

  it("maps each manual movement type to its ADR-041 offset key", async () => {
    const service = new InventoryMovementService({} as PrismaClient);
    const resolver = service as unknown as {
      resolveManualAccountingPolicy(
        client: Prisma.TransactionClient,
        companyId: bigint,
        movementType: InventoryMovementInput["movementType"],
      ): Promise<ManualPolicy>;
    };
    const rows = {
      INVENTORY_ASSET: { accountId: 11n, version: 0, accountClass: "ASSET" },
      INVENTORY_GAIN: { accountId: 21n, version: 0, accountClass: "REVENUE" },
      INVENTORY_LOSS: { accountId: 22n, version: 0, accountClass: "EXPENSE" },
      INVENTORY_OPENING_EQUITY: { accountId: 23n, version: 0, accountClass: "EQUITY" },
    };
    const expected: Array<[InventoryMovementInput["movementType"], bigint]> = [
      ["OPENING_BALANCE", 23n],
      ["RECEIPT", 21n],
      ["ADJUSTMENT_IN", 21n],
      ["ISSUE", 22n],
      ["ADJUSTMENT_OUT", 22n],
    ];
    for (const [movementType, offsetAccountId] of expected) {
      const resolved = await resolver.resolveManualAccountingPolicy(mappingCommandTx(rows), 7n, movementType);
      expect(resolved, movementType).toMatchObject({ baseCurrencyId: 1n, inventoryAccountId: 11n, offsetAccountId });
    }
  });

  it("refuses a manual movement while its offset key is unmapped", async () => {
    const service = new InventoryMovementService({} as PrismaClient);
    const resolver = service as unknown as {
      resolveManualAccountingPolicy(
        client: Prisma.TransactionClient,
        companyId: bigint,
        movementType: InventoryMovementInput["movementType"],
      ): Promise<ManualPolicy>;
    };
    const tx = mappingCommandTx({ INVENTORY_ASSET: { accountId: 11n, version: 0, accountClass: "ASSET" } });
    await expect(resolver.resolveManualAccountingPolicy(tx, 7n, "ADJUSTMENT_OUT")).rejects.toEqual(
      new InventoryMovementError("INVENTORY_ACCOUNTING_NOT_CONFIGURED"),
    );
  });

  it("copies an inactive historical reversal offset without a current-eligibility dependency", async () => {
    const update = vi.fn().mockResolvedValue({ id: 31n });
    const tx = { inventoryMovement: { update } } as unknown as Prisma.TransactionClient;
    const service = new InventoryMovementService({} as PrismaClient);
    const writer = service as unknown as {
      attachReversalAccounting(
        client: Prisma.TransactionClient,
        movementId: bigint,
        documentId: bigint,
        offsetAccountId: bigint | null,
      ): Promise<void>;
    };

    await writer.attachReversalAccounting(tx, 31n, 41n, 12n);
    expect(update).toHaveBeenCalledWith({
      where: { id: 31n },
      data: { accountingDocumentId: 41n, offsetAccountId: 12n },
    });
  });
});
