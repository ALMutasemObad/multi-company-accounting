import { Prisma, type AccountingDefaultMappingKey, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../../platform/actor-context.js";
import { accountingDefaultMappingRule, activeAccountingDefaultMappingKeys } from "./accounting-default-mapping-registry.js";
import { inspectAccountingDefaultMapping } from "./accounting-default-mappings.js";

export type AccountingDefaultMappingCommandFailure =
  | "UNKNOWN_KEY"
  | "ACCOUNT_NOT_ELIGIBLE"
  | "VERSION_CONFLICT";

export class AccountingDefaultMappingCommandError extends Error {
  constructor(public readonly reason: AccountingDefaultMappingCommandFailure) {
    super(reason);
    this.name = "AccountingDefaultMappingCommandError";
  }
}

/**
 * ADR-023 settings port: lists the active keys and lets an administrator
 * replace a key's account. Every change bumps the mapping version so commands
 * and checklists that captured the previous version see it changed.
 */
export class AccountingDefaultMappingService {
  constructor(private readonly prisma: PrismaClient) {}

  list(context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const data = [];
      for (const key of activeAccountingDefaultMappingKeys) {
        const rule = accountingDefaultMappingRule(key);
        const state = await inspectAccountingDefaultMapping(tx, context.companyId, key);
        const accountId = state.status === "CONFIGURED" ? state.ref.accountId : state.status === "INVALID" ? state.accountId : null;
        const account = accountId
          ? await tx.account.findFirst({ where: { id: accountId, companyId: context.companyId }, select: { id: true, code: true, nameAr: true, nameEn: true } })
          : null;
        data.push({
          key,
          accountClass: rule.accountClass,
          requiresControlAccount: rule.requiresControlAccount,
          status: state.status,
          version: state.status === "CONFIGURED" ? state.ref.mappingVersion : state.status === "INVALID" ? state.mappingVersion : null,
          account: account ? { id: account.id.toString(), code: account.code, nameAr: account.nameAr, nameEn: account.nameEn } : null,
        });
      }
      return { data };
    });
  }

  replace(context: ActorContext, key: string, input: { accountId: bigint; expectedVersion: number | null }) {
    if (!activeAccountingDefaultMappingKeys.includes(key as AccountingDefaultMappingKey)) {
      throw new AccountingDefaultMappingCommandError("UNKNOWN_KEY");
    }
    const mappingKey = key as AccountingDefaultMappingKey;
    const rule = accountingDefaultMappingRule(mappingKey);
    return this.prisma.$transaction(async (tx) => {
      // Lock order matches resolveAccountingDefaultForCommand: Account, then mapping row.
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM accounts WHERE company_id = ${context.companyId} AND id = ${input.accountId} FOR UPDATE
      `);
      const account = await tx.account.findFirst({
        where: { id: input.accountId, companyId: context.companyId },
        select: {
          isActive: true, allowsPosting: true, isControlAccount: true,
          accountType: { select: { class: true } }, _count: { select: { children: true } },
        },
      });
      if (!account || !account.isActive || !account.allowsPosting || account._count.children > 0
        || account.accountType.class !== rule.accountClass || (rule.requiresControlAccount && !account.isControlAccount)) {
        throw new AccountingDefaultMappingCommandError("ACCOUNT_NOT_ELIGIBLE");
      }
      const rows = await tx.$queryRaw<Array<{ version: number }>>(Prisma.sql`
        SELECT version FROM company_accounting_default_mappings
        WHERE company_id = ${context.companyId} AND \`key\` = ${mappingKey}
        FOR UPDATE
      `);
      const current = rows[0];
      let version: number;
      if (!current) {
        if (input.expectedVersion !== null) throw new AccountingDefaultMappingCommandError("VERSION_CONFLICT");
        await tx.companyAccountingDefaultMapping.create({
          data: { companyId: context.companyId, key: mappingKey, accountId: input.accountId, source: "MANUAL",
            createdById: context.userId, updatedById: context.userId },
        });
        version = 0;
      } else {
        if (input.expectedVersion === null || Number(current.version) !== input.expectedVersion) {
          throw new AccountingDefaultMappingCommandError("VERSION_CONFLICT");
        }
        const changed = await tx.companyAccountingDefaultMapping.updateMany({
          where: { companyId: context.companyId, key: mappingKey, version: input.expectedVersion },
          data: { accountId: input.accountId, source: "MANUAL", updatedById: context.userId, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new AccountingDefaultMappingCommandError("VERSION_CONFLICT");
        version = input.expectedVersion + 1;
      }
      await appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId,
        action: "ACCOUNTING_DEFAULT_MAPPING_SET", entityType: "ACCOUNTING_DEFAULT_MAPPING", entityId: mappingKey,
        details: { accountId: input.accountId.toString(), version } } });
      return { key: mappingKey, accountId: input.accountId.toString(), version };
    });
  }
}
