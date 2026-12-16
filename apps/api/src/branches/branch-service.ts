import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { ensureHeadOfficeBranch, userBranchScope } from "./branch-reference.js";

// ADR-035: branches are operating locations inside one legal company.

export type BranchErrorReason =
  | "NOT_FOUND"
  | "CODE_EXISTS"
  | "VERSION_CONFLICT"
  | "BRANCH_INACTIVE"
  | "HEAD_OFFICE_REQUIRED"
  | "BRANCH_IN_USE"
  | "BRANCH_ACCESS_DENIED"
  | "BRANCH_REQUIRED";

export class BranchError extends Error {
  constructor(public readonly reason: BranchErrorReason) {
    super(reason);
  }
}

export type BranchInput = {
  nameAr: string;
  nameEn?: string | null | undefined;
  address?: string | null | undefined;
};

export type BranchUpdate = {
  version: number;
  nameAr?: string | undefined;
  nameEn?: string | null | undefined;
  address?: string | null | undefined;
};

type BranchRow = {
  id: bigint;
  code: string;
  nameAr: string;
  nameEn: string | null;
  address: string | null;
  isHeadOffice: boolean;
  isActive: boolean;
  version: number;
};

const nullableTrimmed = (value: string | null | undefined) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return value.trim() || null;
};

const isUniqueConflict = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class BranchService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  list(
    context: ActorContext,
    input: { page: number; pageSize: number; search?: string | undefined; active?: boolean | undefined },
  ) {
    const where: Prisma.BranchWhereInput = {
      companyId: context.companyId,
      ...(input.active === undefined ? {} : { isActive: input.active }),
      ...(input.search
        ? {
            OR: [
              { code: { contains: input.search } },
              { nameAr: { contains: input.search } },
              { nameEn: { contains: input.search } },
            ],
          }
        : {}),
    };
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.branch.findMany({
        where,
        orderBy: [{ isHeadOffice: "desc" }, { code: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.branch.count({ where }),
    }));
  }

  async get(context: ActorContext, id: bigint) {
    const value = await this.prisma.branch.findFirst({ where: { id, companyId: context.companyId } });
    if (!value) throw new BranchError("NOT_FOUND");
    return value;
  }

  async create(context: ActorContext, input: BranchInput) {
    try {
      return await this.transactions.execute(
        { operation: "CREATE_BRANCH", companyId: context.companyId },
        async (tx) => {
          // A company created before ADR-035 gets its head office first, so the
          // first branch an admin adds is never the only one.
          await this.requireScope(tx, context, null);
          await ensureHeadOfficeBranch(tx, context.companyId);
          const code = await reserveMasterDataCode(tx, context.companyId, "BRANCH");
          const value = await tx.branch.create({
            data: {
              companyId: context.companyId,
              code,
              nameAr: input.nameAr.trim(),
              nameEn: nullableTrimmed(input.nameEn) ?? null,
              address: nullableTrimmed(input.address) ?? null,
            },
          });
          await this.audit(tx, context, "BRANCH_CREATED", value.id);
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw new BranchError("CODE_EXISTS");
      throw error;
    }
  }

  update(context: ActorContext, id: bigint, input: BranchUpdate) {
    return this.transactions.execute(
      { operation: "UPDATE_BRANCH", companyId: context.companyId },
      async (tx) => {
        const current = await tx.branch.findFirst({ where: { id, companyId: context.companyId } });
        if (!current) throw new BranchError("NOT_FOUND");
        await this.requireScope(tx, context, id);
        const changed = await tx.branch.updateMany({
          where: { id, companyId: context.companyId, version: input.version },
          data: {
            ...(input.nameAr === undefined ? {} : { nameAr: input.nameAr.trim() }),
            ...(input.nameEn === undefined ? {} : { nameEn: nullableTrimmed(input.nameEn) ?? null }),
            ...(input.address === undefined ? {} : { address: nullableTrimmed(input.address) ?? null }),
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new BranchError("VERSION_CONFLICT");
        const value = await tx.branch.findFirstOrThrow({ where: { id, companyId: context.companyId } });
        await this.audit(tx, context, "BRANCH_UPDATED", id, { fromVersion: input.version, toVersion: value.version });
        return value;
      },
    );
  }

  deactivate(context: ActorContext, id: bigint, input: { version: number; reason: string }) {
    return this.transactions.execute(
      { operation: "DEACTIVATE_BRANCH", companyId: context.companyId },
      async (tx) => {
        await tx.$queryRaw<Array<{ id: bigint }>>`
          SELECT id FROM branches
          WHERE id = ${id} AND company_id = ${context.companyId}
          FOR UPDATE
        `;
        const current = await tx.branch.findFirst({ where: { id, companyId: context.companyId } });
        if (!current) throw new BranchError("NOT_FOUND");
        await this.requireScope(tx, context, null);
        if (!current.isActive) throw new BranchError("BRANCH_INACTIVE");
        if (current.isHeadOffice) throw new BranchError("HEAD_OFFICE_REQUIRED");
        const [warehouse, cashAccount, onlyBranchOfUser] = await Promise.all([
          tx.warehouse.findFirst({ where: { companyId: context.companyId, branchId: id, isActive: true }, select: { id: true } }),
          tx.cashBankAccount.findFirst({ where: { companyId: context.companyId, branchId: id, isActive: true }, select: { id: true } }),
          this.isOnlyActiveBranchOfSomeUser(tx, context.companyId, id),
        ]);
        if (warehouse || cashAccount || onlyBranchOfUser) throw new BranchError("BRANCH_IN_USE");
        const changed = await tx.branch.updateMany({
          where: { id, companyId: context.companyId, version: input.version, isActive: true },
          data: { isActive: false, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new BranchError("VERSION_CONFLICT");
        const value = await tx.branch.findFirstOrThrow({ where: { id, companyId: context.companyId } });
        await this.audit(tx, context, "BRANCH_DEACTIVATED", id, {
          reason: input.reason,
          fromVersion: input.version,
          toVersion: value.version,
        });
        return value;
      },
    );
  }

  static json(value: BranchRow) {
    return {
      id: value.id.toString(),
      code: value.code,
      nameAr: value.nameAr,
      nameEn: value.nameEn,
      address: value.address,
      isHeadOffice: value.isHeadOffice,
      isActive: value.isActive,
      version: value.version,
    };
  }

  /**
   * ADR-035 phase 1b: a user limited to some branches may edit only those
   * branches (branchId) and may not add or deactivate any (null).
   */
  private async requireScope(tx: Prisma.TransactionClient, context: ActorContext, branchId: bigint | null) {
    const scope = await userBranchScope(tx, context.companyId, context.userId);
    if (scope === null) return;
    if (branchId === null || !scope.includes(branchId)) throw new BranchError("BRANCH_ACCESS_DENIED");
  }

  /** True when deactivating the branch would leave a limited user with none. */
  private async isOnlyActiveBranchOfSomeUser(tx: Prisma.TransactionClient, companyId: bigint, branchId: bigint) {
    const users = await tx.userBranchAccess.findMany({
      where: { companyId, branchId },
      select: { userId: true },
    });
    for (const { userId } of users) {
      const others = await tx.userBranchAccess.count({
        where: { companyId, userId, branchId: { not: branchId }, branch: { isActive: true } },
      });
      if (others === 0) return true;
    }
    return false;
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    id: bigint,
    details?: Prisma.InputJsonValue,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "BRANCH",
        entityId: id.toString(),
        ...(details ? { details } : {}),
      },
    });
  }
}
