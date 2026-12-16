import type { Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { BranchError } from "./branch-service.js";
import { userBranchScope } from "./branch-reference.js";

// ADR-035 phase 1b: which branches a user may work in, and the branch the
// current session works in. A user with no access rows works in every branch;
// a session with no selection works across all the branches it may access.
// Every query names companyId (company-scope ratchet).

export type SessionActor = ActorContext & { sessionId: bigint };

export type BranchAccessInput = { allBranches: boolean; branchIds?: bigint[] | undefined };

const branchSummary = {
  id: true,
  code: true,
  nameAr: true,
  nameEn: true,
  isHeadOffice: true,
} as const;

type BranchSummary = { id: bigint; code: string; nameAr: string; nameEn: string | null; isHeadOffice: boolean };

const summaryJson = (value: BranchSummary) => ({
  id: value.id.toString(),
  code: value.code,
  nameAr: value.nameAr,
  nameEn: value.nameEn,
  isHeadOffice: value.isHeadOffice,
});

export class BranchAccessService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  /** The branches this session may pick from, and the one it has picked. */
  context(actor: SessionActor) {
    return this.prisma.$transaction(async (tx) => this.readContext(tx, actor));
  }

  /** Picks the session's branch; null returns to "all my branches". */
  select(actor: SessionActor, branchId: bigint | null) {
    return this.transactions.execute(
      { operation: "SELECT_BRANCH_CONTEXT", companyId: actor.companyId },
      async (tx) => {
        await this.requireMembership(tx, actor);
        if (branchId === null) {
          await tx.sessionBranchSelection.deleteMany({
            where: { sessionId: actor.sessionId, companyId: actor.companyId },
          });
          return this.readContext(tx, actor);
        }
        const branch = await tx.branch.findFirst({
          where: { id: branchId, companyId: actor.companyId },
          select: { id: true, isActive: true },
        });
        if (!branch) throw new BranchError("NOT_FOUND");
        if (!branch.isActive) throw new BranchError("BRANCH_INACTIVE");
        const scope = await userBranchScope(tx, actor.companyId, actor.userId);
        if (scope !== null && !scope.includes(branchId)) throw new BranchError("BRANCH_ACCESS_DENIED");
        await tx.sessionBranchSelection.upsert({
          where: { sessionId_companyId: { sessionId: actor.sessionId, companyId: actor.companyId } },
          create: { sessionId: actor.sessionId, companyId: actor.companyId, branchId },
          update: { branchId, selectedAt: new Date() },
        });
        return this.readContext(tx, actor);
      },
    );
  }

  /** Every active member of the company with the branches they may work in. */
  listUserAccess(actor: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const [members, rows] = await Promise.all([
        tx.userCompany.findMany({
          where: { companyId: actor.companyId, isActive: true, user: { isActive: true } },
          select: { userId: true, user: { select: { displayName: true } } },
          orderBy: { userId: "asc" },
        }),
        tx.userBranchAccess.findMany({
          where: { companyId: actor.companyId },
          select: { userId: true, branchId: true },
          orderBy: { branchId: "asc" },
        }),
      ]);
      return members.map((member) => {
        const branchIds = rows.filter((row) => row.userId === member.userId).map((row) => row.branchId.toString());
        return {
          userId: member.userId.toString(),
          displayName: member.user.displayName,
          allBranches: branchIds.length === 0,
          branchIds,
        };
      });
    });
  }

  /**
   * Replaces a user's branch access. Only a user who works in every branch may
   * change access, so a limited manager cannot widen their own reach.
   */
  setUserAccess(actor: ActorContext, userId: bigint, input: BranchAccessInput) {
    return this.transactions.execute(
      { operation: "SET_USER_BRANCH_ACCESS", companyId: actor.companyId },
      async (tx) => {
        if (await userBranchScope(tx, actor.companyId, actor.userId) !== null) {
          throw new BranchError("BRANCH_ACCESS_DENIED");
        }
        const member = await tx.userCompany.findFirst({
          where: { userId, companyId: actor.companyId, isActive: true },
          select: { userId: true },
        });
        if (!member) throw new BranchError("NOT_FOUND");
        const branchIds = input.allBranches ? [] : [...new Set(input.branchIds ?? [])];
        if (!input.allBranches && branchIds.length === 0) throw new BranchError("BRANCH_REQUIRED");
        if (branchIds.length > 0) {
          const found = await tx.branch.count({
            where: { companyId: actor.companyId, isActive: true, id: { in: branchIds } },
          });
          if (found !== branchIds.length) throw new BranchError("BRANCH_INACTIVE");
        }
        const before = await userBranchScope(tx, actor.companyId, userId);
        await tx.userBranchAccess.deleteMany({ where: { companyId: actor.companyId, userId } });
        if (branchIds.length > 0) {
          await tx.userBranchAccess.createMany({
            data: branchIds.map((branchId) => ({ companyId: actor.companyId, userId, branchId })),
          });
        }
        await appendAudit(tx, {
          data: {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            action: "USER_BRANCH_ACCESS_CHANGED",
            entityType: "USER_BRANCH_ACCESS",
            entityId: userId.toString(),
            details: {
              from: before === null ? "ALL" : before.map(String),
              to: branchIds.length === 0 ? "ALL" : branchIds.map(String),
            } satisfies Prisma.InputJsonValue,
          },
        });
        const display = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { displayName: true } });
        return {
          userId: userId.toString(),
          displayName: display.displayName,
          allBranches: branchIds.length === 0,
          branchIds: branchIds.map(String),
        };
      },
    );
  }

  private async requireMembership(tx: Prisma.TransactionClient, actor: ActorContext) {
    const member = await tx.userCompany.findFirst({
      where: { userId: actor.userId, companyId: actor.companyId, isActive: true },
      select: { userId: true },
    });
    if (!member) throw new BranchError("NOT_FOUND");
  }

  private async readContext(tx: Prisma.TransactionClient, actor: SessionActor) {
    await this.requireMembership(tx, actor);
    const scope = await userBranchScope(tx, actor.companyId, actor.userId);
    const branches = await tx.branch.findMany({
      where: {
        companyId: actor.companyId,
        isActive: true,
        ...(scope === null ? {} : { id: { in: scope } }),
      },
      select: branchSummary,
      orderBy: [{ isHeadOffice: "desc" }, { code: "asc" }],
    });
    const selection = await tx.sessionBranchSelection.findFirst({
      where: { sessionId: actor.sessionId, companyId: actor.companyId },
      select: { branchId: true },
    });
    // A branch the user has since lost, or that was deactivated, no longer counts.
    const selected = selection && branches.some((branch) => branch.id === selection.branchId)
      ? selection.branchId
      : null;
    return {
      allBranches: scope === null,
      branches: branches.map(summaryJson),
      selectedBranchId: selected?.toString() ?? null,
    };
  }
}
