import type { Prisma } from "@prisma/client";
import {
  AccountingDefaultMappingError,
  inspectAccountingDefaultMapping,
  resolveAccountingDefaultForCommand,
  type AccountingDefaultMappingRef,
} from "./default-mappings/accounting-default-mappings.js";

export type RealizedFxAccounts = {
  baseCurrencyId: bigint;
  gainAccountId: bigint;
  lossAccountId: bigint;
  /** The mapping rows the accounts came from, proved again after account locks. */
  mappings: readonly AccountingDefaultMappingRef[];
};

export interface RealizedFxAccountPort {
  /** Reads REALIZED_FX_GAIN and REALIZED_FX_LOSS without locks. */
  resolve(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    error: () => Error,
  ): Promise<RealizedFxAccounts>;
  /**
   * Runs after PostingEngine has locked the posting accounts: locks the mapping
   * row of the account the entry actually posts to (gain or loss, already
   * locked by the engine) and fails closed when an administrator changed or
   * broke it while the document was being prepared.
   */
  assertStillCurrent(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accounts: RealizedFxAccounts,
    postedAccountId: bigint,
    error: () => Error,
  ): Promise<void>;
}

/**
 * ADR-023 ADM-5B: realized FX gain and loss come from the company's default
 * mapping rows, never from a chart template key or an account code.
 */
export class RealizedFxAccountService implements RealizedFxAccountPort {
  async resolve(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    error: () => Error,
  ): Promise<RealizedFxAccounts> {
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { baseCurrencyId: true } });
    if (!company) throw error();
    const gain = await inspectAccountingDefaultMapping(tx, companyId, "REALIZED_FX_GAIN");
    const loss = await inspectAccountingDefaultMapping(tx, companyId, "REALIZED_FX_LOSS");
    if (gain.status !== "CONFIGURED" || loss.status !== "CONFIGURED") throw error();
    return {
      baseCurrencyId: company.baseCurrencyId,
      gainAccountId: gain.ref.accountId,
      lossAccountId: loss.ref.accountId,
      mappings: [gain.ref, loss.ref],
    };
  }

  async assertStillCurrent(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accounts: RealizedFxAccounts,
    postedAccountId: bigint,
    error: () => Error,
  ): Promise<void> {
    const mappings = accounts.mappings.filter((mapping) => mapping.accountId === postedAccountId);
    if (mappings.length === 0) throw error();
    for (const mapping of mappings) {
      let current: AccountingDefaultMappingRef;
      try {
        current = await resolveAccountingDefaultForCommand(tx, companyId, mapping.key);
      } catch (cause) {
        if (cause instanceof AccountingDefaultMappingError) throw error();
        throw cause;
      }
      if (current.accountId !== mapping.accountId || current.mappingVersion !== mapping.mappingVersion) throw error();
    }
  }
}
