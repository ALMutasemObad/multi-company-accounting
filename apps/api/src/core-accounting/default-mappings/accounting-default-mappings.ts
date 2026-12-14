import { Prisma, type AccountingDefaultMappingKey, type AccountingDefaultMappingSource } from "@prisma/client";
import { accountingDefaultMappingRule, activeAccountingDefaultMappingKeys } from "./accounting-default-mapping-registry.js";

/** The bounded reference a consumer may keep: never a Prisma Account record. */
export type AccountingDefaultMappingRef = {
  key: AccountingDefaultMappingKey;
  accountId: bigint;
  mappingVersion: number;
};

export type AccountingDefaultMappingState =
  | { status: "CONFIGURED"; ref: AccountingDefaultMappingRef }
  | { status: "UNMAPPED"; key: AccountingDefaultMappingKey }
  | { status: "INVALID"; key: AccountingDefaultMappingKey; accountId: bigint; mappingVersion: number };

export type AccountingDefaultMappingFailure =
  | "ACCOUNTING_DEFAULT_MAPPING_REQUIRED"
  | "ACCOUNTING_DEFAULT_MAPPING_INVALID"
  | "ACCOUNTING_DEFAULT_MAPPING_CHANGED";

export class AccountingDefaultMappingError extends Error {
  constructor(
    public readonly reason: AccountingDefaultMappingFailure,
    public readonly key: AccountingDefaultMappingKey,
  ) {
    super(`${reason}:${key}`);
  }
}

type MappingRow = { accountId: bigint; version: number };

async function readMapping(tx: Prisma.TransactionClient, companyId: bigint, key: AccountingDefaultMappingKey) {
  return tx.companyAccountingDefaultMapping.findUnique({
    where: { companyId_key: { companyId, key } },
    select: { accountId: true, version: true },
  });
}

async function isEligible(tx: Prisma.TransactionClient, companyId: bigint, key: AccountingDefaultMappingKey, accountId: bigint) {
  const rule = accountingDefaultMappingRule(key);
  const account = await tx.account.findFirst({
    where: { id: accountId, companyId },
    select: {
      isActive: true,
      allowsPosting: true,
      isControlAccount: true,
      accountType: { select: { class: true } },
      _count: { select: { children: true } },
    },
  });
  return Boolean(
    account
    && account.isActive
    && account.allowsPosting
    && account._count.children === 0
    && account.accountType.class === rule.accountClass
    && (!rule.requiresControlAccount || account.isControlAccount),
  );
}

function stateFor(key: AccountingDefaultMappingKey, row: MappingRow | null, eligible: boolean): AccountingDefaultMappingState {
  if (!row) return { status: "UNMAPPED", key };
  if (!eligible) return { status: "INVALID", key, accountId: row.accountId, mappingVersion: row.version };
  return { status: "CONFIGURED", ref: { key, accountId: row.accountId, mappingVersion: row.version } };
}

/**
 * Read port: inspects the stored row without locks. Use for readiness and
 * snapshots; a command that writes a ledger fact must use resolveForCommand.
 */
export async function inspectAccountingDefaultMapping(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  key: AccountingDefaultMappingKey,
): Promise<AccountingDefaultMappingState> {
  const row = await readMapping(tx, companyId, key);
  return stateFor(key, row, row ? await isEligible(tx, companyId, key, row.accountId) : false);
}

/**
 * Command port: proves the account, mapping version and eligibility under
 * locks (Account row first, then the mapping row) before a command relies on
 * them. There is no template, code or name fallback.
 */
export async function resolveAccountingDefaultForCommand(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  key: AccountingDefaultMappingKey,
): Promise<AccountingDefaultMappingRef> {
  const observed = await readMapping(tx, companyId, key);
  if (!observed) throw new AccountingDefaultMappingError("ACCOUNTING_DEFAULT_MAPPING_REQUIRED", key);
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM accounts WHERE company_id = ${companyId} AND id = ${observed.accountId} FOR UPDATE
  `);
  const locked = await tx.$queryRaw<Array<{ account_id: bigint; version: number }>>(Prisma.sql`
    SELECT account_id, version
    FROM company_accounting_default_mappings
    WHERE company_id = ${companyId} AND \`key\` = ${key}
    FOR UPDATE
  `);
  const current = locked[0];
  if (!current) throw new AccountingDefaultMappingError("ACCOUNTING_DEFAULT_MAPPING_REQUIRED", key);
  if (BigInt(current.account_id) !== observed.accountId || Number(current.version) !== observed.version) {
    throw new AccountingDefaultMappingError("ACCOUNTING_DEFAULT_MAPPING_CHANGED", key);
  }
  if (!(await isEligible(tx, companyId, key, observed.accountId))) {
    throw new AccountingDefaultMappingError("ACCOUNTING_DEFAULT_MAPPING_INVALID", key);
  }
  return { key, accountId: observed.accountId, mappingVersion: observed.version };
}

/**
 * Setup port: creates rows that are still missing from the company's seeded
 * chart. Existing rows, and in particular MANUAL ones, are never changed.
 */
export async function seedMissingAccountingDefaultMappings(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  baseTemplateCode: string,
  source: AccountingDefaultMappingSource = "TEMPLATE_SEED",
) {
  const existing = new Set((await tx.companyAccountingDefaultMapping.findMany({
    where: { companyId },
    select: { key: true },
  })).map((row) => row.key));
  let created = 0;
  for (const key of activeAccountingDefaultMappingKeys) {
    if (existing.has(key)) continue;
    const rule = accountingDefaultMappingRule(key);
    const candidate = await tx.account.findFirst({
      where: { companyId, sourceTemplateCode: baseTemplateCode, sourceTemplateKey: rule.templateKey },
      select: { id: true },
    });
    if (!candidate || !(await isEligible(tx, companyId, rule.key, candidate.id))) continue;
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM accounts WHERE company_id = ${companyId} AND id = ${candidate.id} FOR UPDATE
    `);
    const inserted = await tx.companyAccountingDefaultMapping.createMany({
      data: [{ companyId, key: rule.key, accountId: candidate.id, source }],
      skipDuplicates: true,
    });
    created += inserted.count;
  }
  return { created };
}
