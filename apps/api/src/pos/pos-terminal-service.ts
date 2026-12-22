import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { assertBranchAccess, BranchReferenceError, resolveActiveBranch, userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { PosError } from "./pos-error.js";

export type PosTerminalInput = { nameAr: string; nameEn: string | null; warehouseId: bigint; cashBankAccountId: bigint };
export type PosTerminalUpdateInput = PosTerminalInput & { isActive: boolean; version: number };

export interface PosTerminalReferencePort {
  warehouse(tx: Prisma.TransactionClient, companyId: bigint, warehouseId: bigint): Promise<{ id: bigint; isActive: boolean; branchId: bigint | null } | null>;
  cashAccount(tx: Prisma.TransactionClient, companyId: bigint, cashBankAccountId: bigint): Promise<{ id: bigint; isActive: boolean; accountType: string; branchId: bigint | null } | null>;
}

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const include = { branch: reference, warehouse: reference, cashBankAccount: reference } as const;
type TerminalRow = Prisma.PosTerminalGetPayload<{ include: typeof include }>;

/** ADR-107: the tills of a company. A terminal only names where a sale starts; every sale still checks its own references. */
export class PosTerminalService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly references: PosTerminalReferencePort) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, activeOnly: boolean) {
    const scope = await userBranchScope(this.prisma, context.companyId, context.userId);
    const rows = await this.prisma.posTerminal.findMany({
      where: { companyId: context.companyId, ...(scope === null ? {} : { branchId: { in: scope } }), ...(activeOnly ? { isActive: true } : {}) },
      include,
      orderBy: { id: "asc" },
    });
    return rows.map((row) => PosTerminalService.json(row));
  }

  create(context: ActorContext, input: PosTerminalInput, idempotencyKey: string) {
    return this.execute(context, "CREATE_POS_TERMINAL", fingerprint(input), idempotencyKey, 201, async (tx) => {
      const branchId = await this.resolveBranch(tx, context, input);
      const code = await reserveMasterDataCode(tx, context.companyId, "POS_TERMINAL");
      const created = await tx.posTerminal.create({
        data: { companyId: context.companyId, branchId, code, nameAr: input.nameAr, nameEn: input.nameEn || null, warehouseId: input.warehouseId,
          cashBankAccountId: input.cashBankAccountId, createdById: context.userId, updatedById: context.userId },
        include,
      });
      await this.audit(tx, context, "POS_TERMINAL_CREATED", created);
      return PosTerminalService.json(created);
    });
  }

  update(context: ActorContext, terminalId: bigint, input: PosTerminalUpdateInput, idempotencyKey: string) {
    const print = JSON.stringify([terminalId.toString(), fingerprint(input), input.isActive, input.version]);
    return this.execute(context, "UPDATE_POS_TERMINAL", print, idempotencyKey, 200, async (tx) => {
      const current = await tx.posTerminal.findFirst({ where: { id: terminalId, companyId: context.companyId } });
      if (!current) throw new PosError("NOT_FOUND");
      await assertBranchAccess(tx, context.companyId, context.userId, current.branchId);
      if (current.cashBankAccountId !== input.cashBankAccountId || !input.isActive) {
        // The same slot row a shift opens on, so a drawer never moves away from a running shift.
        const open = await tx.$queryRaw<Array<{ shift_id: bigint }>>(
          Prisma.sql`SELECT shift_id FROM pos_open_shifts WHERE cash_bank_account_id IN (${current.cashBankAccountId}, ${input.cashBankAccountId}) AND company_id=${context.companyId} FOR UPDATE`,
        );
        if (open.length > 0) throw new PosError("TERMINAL_SHIFT_OPEN");
      }
      // A stopped terminal may keep a warehouse or drawer that was stopped too.
      const branchId = input.isActive || current.warehouseId !== input.warehouseId || current.cashBankAccountId !== input.cashBankAccountId
        ? await this.resolveBranch(tx, context, input) : current.branchId;
      const updated = await tx.posTerminal.updateMany({
        where: { id: terminalId, companyId: context.companyId, version: input.version },
        data: { branchId, nameAr: input.nameAr, nameEn: input.nameEn || null, warehouseId: input.warehouseId, cashBankAccountId: input.cashBankAccountId,
          isActive: input.isActive, updatedById: context.userId, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new PosError("VERSION_CONFLICT");
      const row = await tx.posTerminal.findUniqueOrThrow({ where: { id_companyId: { id: terminalId, companyId: context.companyId } }, include });
      await this.audit(tx, context, "POS_TERMINAL_UPDATED", row);
      return PosTerminalService.json(row);
    });
  }

  /** The terminal's branch is its warehouse's branch; the drawer must be shared or belong to the same branch. */
  private async resolveBranch(tx: Prisma.TransactionClient, context: ActorContext, input: PosTerminalInput) {
    const warehouse = await this.references.warehouse(tx, context.companyId, input.warehouseId);
    if (!warehouse?.isActive) throw new PosError("INVALID_TERMINAL_WAREHOUSE");
    const drawer = await this.references.cashAccount(tx, context.companyId, input.cashBankAccountId);
    if (!drawer?.isActive || drawer.accountType !== "CASH") throw new PosError("INVALID_TERMINAL_CASH_ACCOUNT");
    const branchId = await resolveActiveBranch(tx, context.companyId, warehouse.branchId);
    if (drawer.branchId !== null && drawer.branchId !== branchId) throw new PosError("TERMINAL_BRANCH_MISMATCH");
    await assertBranchAccess(tx, context.companyId, context.userId, branchId);
    return branchId;
  }

  private async execute<T>(context: ActorContext, operation: string, print: string, key: string, responseStatus: number,
    work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.commands.execute(
      {
        context,
        operation,
        key,
        fingerprint: print,
        errors: {
          mismatch: () => new PosError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PosError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus,
      },
      async (tx) => {
        try {
          return await work(tx);
        } catch (error) {
          if (error instanceof BranchReferenceError) {
            throw new PosError(error.reason === "BRANCH_ACCESS_DENIED" ? "BRANCH_ACCESS_DENIED" : "INVALID_TERMINAL_WAREHOUSE");
          }
          throw error;
        }
      },
    );
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, row: TerminalRow) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "POS_TERMINAL",
        entityId: row.id.toString(),
        details: { code: row.code, branchId: row.branchId.toString(), warehouseId: row.warehouseId.toString(),
          cashBankAccountId: row.cashBankAccountId.toString(), isActive: row.isActive },
      },
    });
  }

  static json(row: TerminalRow) {
    const link = (value: TerminalRow["branch"]) => ({ id: value.id.toString(), code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });
    return { id: row.id.toString(), code: row.code, nameAr: row.nameAr, nameEn: row.nameEn, branch: link(row.branch), warehouse: link(row.warehouse),
      cashBankAccount: link(row.cashBankAccount), isActive: row.isActive, version: row.version };
  }
}

const fingerprint = (input: PosTerminalInput) =>
  JSON.stringify([input.nameAr, input.nameEn, input.warehouseId.toString(), input.cashBankAccountId.toString()]);
