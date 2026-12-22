import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { PosError } from "./pos-service.js";
import { posShiftBranchScope } from "./pos-shift-summary-service.js";

/**
 * ADR-032: cashier shifts. A shift belongs to one cash account and one cashier.
 * POS owns the shift; the cash itself stays in Treasury facts (receipts and
 * customer refunds), so the Z report only reads them and never writes cash.
 */
export type PosShiftOpenInput = { cashBankAccountId: bigint; openingFloat: string };
export type PosShiftCloseInput = { countedCash: string; closingNote?: string | null; documentDate?: string | null | undefined };

export type PosShiftTotals = {
  salesCount: number;
  salesTotal: Prisma.Decimal;
  returnsCount: number;
  refundsTotal: Prisma.Decimal;
};

/** Reads Treasury facts for the Z report; it never writes them. */
export interface PosShiftTreasuryReadPort {
  cashAccount(tx: Prisma.TransactionClient, companyId: bigint, cashBankAccountId: bigint): Promise<{ id: bigint; code: string; nameAr: string; nameEn: string | null; isActive: boolean; accountType: string; ledgerAccountId: bigint; branchId: bigint | null } | null>;
  totals(tx: Prisma.TransactionClient, companyId: bigint, shiftId: bigint): Promise<PosShiftTotals>;
}

/**
 * ADR-091: Core Accounting posts the over/short of a closed shift through
 * PostingEngine. A shortage debits the over/short account and credits the cash
 * ledger; an overage does the reverse.
 */
export interface PosShiftVariancePostingPort {
  post(tx: Prisma.TransactionClient, input: { companyId: bigint; actorUserId: bigint; shiftId: bigint; documentDate: Date;
    cashLedgerAccountId: bigint; variance: Prisma.Decimal; description: string;
    /** ADR-035 phase 3b-3: the till's branch; null (a shared cash account) means the head office. */
    branchId: bigint | null }): Promise<{ documentId: bigint }>;
}

const isoDate = (value: string) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new PosError("INVALID_SHIFT_DATE");
  }
  return parsed;
};
function localToday(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const field = (name: string) => parts.find((part) => part.type === name)?.value;
  return `${field("year")}-${field("month")}-${field("day")}`;
}

const money = (value: string) => {
  if (!/^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,4})?$/u.test(value)) throw new PosError("INVALID_SHIFT_AMOUNT");
  return new Prisma.Decimal(value);
};

type ShiftRow = Prisma.PosShiftGetPayload<{
  include: {
    cashBankAccount: { select: { id: true; code: true; nameAr: true; nameEn: true } };
    openedBy: { select: { id: true; displayName: true } };
    closedBy: { select: { id: true; displayName: true } };
    varianceDocument: { select: { id: true; documentNumber: true; documentDate: true; status: true } };
    terminal: { select: { id: true; code: true; nameAr: true; nameEn: true } };
  };
}>;

const include = {
  cashBankAccount: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  openedBy: { select: { id: true, displayName: true } },
  closedBy: { select: { id: true, displayName: true } },
  varianceDocument: { select: { id: true, documentNumber: true, documentDate: true, status: true } },
  terminal: { select: { id: true, code: true, nameAr: true, nameEn: true } },
} as const;

export class PosShiftService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly treasury: PosShiftTreasuryReadPort,
    private readonly variancePosting: PosShiftVariancePostingPort) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: "OPEN" | "CLOSED" | undefined; cashBankAccountId?: bigint | undefined }) {
    const where = { companyId: context.companyId, ...(input.status ? { status: input.status } : {}),
      ...(input.cashBankAccountId ? { cashBankAccountId: input.cashBankAccountId } : {}),
      ...await posShiftBranchScope(this.prisma, context) };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.posShift.findMany({
        where,
        include,
        orderBy: [{ openedAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.posShift.count({ where }),
    ]);
    return { data: rows.map((row) => PosShiftService.json(row, null)), total };
  }

  /** The Z report: live totals for an open shift, frozen totals for a closed one. */
  async get(context: ActorContext, shiftId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.posShift.findFirst({ where: { id: shiftId, companyId: context.companyId, ...await posShiftBranchScope(tx, context) }, include });
      if (!row) throw new PosError("NOT_FOUND");
      const live = row.status === "OPEN" ? await this.treasury.totals(tx, context.companyId, row.id) : null;
      return PosShiftService.json(row, live);
    });
  }

  open(context: ActorContext, input: PosShiftOpenInput, idempotencyKey: string) {
    const openingFloat = money(input.openingFloat);
    return this.commands.execute(
      {
        context,
        operation: "OPEN_POS_SHIFT",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ cashBankAccountId: input.cashBankAccountId.toString(), openingFloat: openingFloat.toFixed(4) }),
        errors: {
          mismatch: () => new PosError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PosError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
      },
      async (tx) => {
        const account = await this.treasury.cashAccount(tx, context.companyId, input.cashBankAccountId);
        if (!account || !account.isActive || account.accountType !== "CASH") throw new PosError("INVALID_SHIFT_CASH_ACCOUNT");
        const busy = await tx.$queryRaw<Array<{ shift_id: bigint }>>(
          Prisma.sql`SELECT shift_id FROM pos_open_shifts WHERE cash_bank_account_id=${account.id} AND company_id=${context.companyId} FOR UPDATE`,
        );
        if (busy.length > 0) throw new PosError("SHIFT_ALREADY_OPEN");
        const shift = await tx.posShift.create({
          data: {
            companyId: context.companyId,
            cashBankAccountId: account.id,
            openedById: context.userId,
            openingFloat,
          },
        });
        // The primary key on the cash account makes a racing second open fail with P2002.
        await tx.posOpenShift.create({ data: { cashBankAccountId: account.id, companyId: context.companyId, shiftId: shift.id } });
        // ADR-107: read after taking the slot, which a drawer change also locks, so the link is the current terminal.
        const [terminal] = await tx.$queryRaw<Array<{ id: bigint }>>(
          Prisma.sql`SELECT id FROM pos_terminals WHERE cash_bank_account_id=${account.id} AND company_id=${context.companyId} AND is_active=TRUE LOCK IN SHARE MODE`,
        );
        if (terminal) await tx.posShift.update({ where: { id_companyId: { id: shift.id, companyId: context.companyId } }, data: { terminalId: terminal.id } });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "POS_SHIFT_OPENED",
            entityType: "POS_SHIFT",
            entityId: shift.id.toString(),
            details: { cashBankAccountId: account.id.toString(), openingFloat: openingFloat.toFixed(4) },
          },
        });
        const row = await tx.posShift.findUniqueOrThrow({ where: { id_companyId: { id: shift.id, companyId: context.companyId } }, include });
        return PosShiftService.json(row, { salesCount: 0, salesTotal: new Prisma.Decimal(0), returnsCount: 0, refundsTotal: new Prisma.Decimal(0) });
      },
    );
  }

  /** The cashier closes their own shift. */
  close(context: ActorContext, shiftId: bigint, input: PosShiftCloseInput, idempotencyKey: string) {
    return this.closeShift(context, shiftId, input, idempotencyKey, "CLOSE_POS_SHIFT");
  }

  /** ADR-105: a supervisor closes any cashier's shift, so an absent cashier never blocks a drawer. */
  supervisorClose(context: ActorContext, shiftId: bigint, input: PosShiftCloseInput & { closingNote: string }, idempotencyKey: string) {
    return this.closeShift(context, shiftId, input, idempotencyKey, "SUPERVISOR_CLOSE_POS_SHIFT");
  }

  private closeShift(context: ActorContext, shiftId: bigint, input: PosShiftCloseInput, idempotencyKey: string,
    operation: "CLOSE_POS_SHIFT" | "SUPERVISOR_CLOSE_POS_SHIFT") {
    const supervised = operation === "SUPERVISOR_CLOSE_POS_SHIFT";
    const countedCash = money(input.countedCash);
    const closingNote = input.closingNote?.trim() || null;
    const requestedDate = input.documentDate ? isoDate(input.documentDate) : null;
    return this.commands.execute(
      {
        context,
        operation,
        key: idempotencyKey,
        fingerprint: JSON.stringify({ shiftId: shiftId.toString(), countedCash: countedCash.toFixed(4), closingNote,
          documentDate: requestedDate?.toISOString().slice(0, 10) ?? null }),
        errors: {
          mismatch: () => new PosError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PosError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 200,
      },
      async (tx) => {
        const shift = await tx.posShift.findFirst({ where: { id: shiftId, companyId: context.companyId, ...await posShiftBranchScope(tx, context) } });
        if (!shift) throw new PosError("NOT_FOUND");
        // Waits for checkouts and returns that hold the slot in share mode, so totals are final.
        const slot = await tx.$queryRaw<Array<{ shift_id: bigint }>>(
          Prisma.sql`SELECT shift_id FROM pos_open_shifts WHERE cash_bank_account_id=${shift.cashBankAccountId} AND company_id=${context.companyId} FOR UPDATE`,
        );
        if (slot.length !== 1 || slot[0]!.shift_id !== shift.id || shift.status !== "OPEN") throw new PosError("SHIFT_NOT_OPEN");
        if (!supervised && shift.openedById !== context.userId) throw new PosError("SHIFT_HELD_BY_OTHER_CASHIER");
        const totals = await this.treasury.totals(tx, context.companyId, shift.id);
        const expectedCash = shift.openingFloat.add(totals.salesTotal).sub(totals.refundsTotal);
        const variance = countedCash.sub(expectedCash);
        if (!variance.isZero() && !closingNote) throw new PosError("SHIFT_VARIANCE_NOTE_REQUIRED");
        // ADR-091: lock order stays slot -> period -> sequence -> document -> accounts, the same as checkout.
        let varianceDocumentId: bigint | null = null;
        if (!variance.isZero()) {
          const account = await this.treasury.cashAccount(tx, context.companyId, shift.cashBankAccountId);
          if (!account) throw new PosError("INVALID_SHIFT_CASH_ACCOUNT");
          const company = await tx.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { timezone: true } });
          const documentDate = requestedDate ?? isoDate(localToday(new Date(), company.timezone));
          const posted = await this.variancePosting.post(tx, {
            companyId: context.companyId,
            actorUserId: context.userId,
            shiftId: shift.id,
            documentDate,
            cashLedgerAccountId: account.ledgerAccountId,
            branchId: account.branchId,
            variance,
            description: `${variance.isNegative() ? "عجز" : "زيادة"} نقدية وردية نقاط البيع رقم ${shift.id.toString()}: ${closingNote ?? ""}`.slice(0, 500),
          });
          varianceDocumentId = posted.documentId;
        }
        const updated = await tx.posShift.updateMany({
          where: { id: shift.id, companyId: context.companyId, status: "OPEN", version: shift.version },
          data: {
            status: "CLOSED",
            closedById: context.userId,
            closedAt: new Date(),
            salesCount: totals.salesCount,
            salesTotal: totals.salesTotal,
            returnsCount: totals.returnsCount,
            refundsTotal: totals.refundsTotal,
            expectedCash,
            countedCash,
            variance,
            closingNote,
            varianceDocumentId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw new PosError("SHIFT_NOT_OPEN");
        await tx.posOpenShift.delete({ where: { cashBankAccountId: shift.cashBankAccountId, companyId: context.companyId } });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "POS_SHIFT_CLOSED",
            entityType: "POS_SHIFT",
            entityId: shift.id.toString(),
            details: {
              expectedCash: expectedCash.toFixed(4),
              countedCash: countedCash.toFixed(4),
              variance: variance.toFixed(4),
              varianceDocumentId: varianceDocumentId?.toString() ?? null,
              ...(supervised ? { supervised: true, openedById: shift.openedById.toString() } : {}),
            },
          },
        });
        const row = await tx.posShift.findUniqueOrThrow({ where: { id_companyId: { id: shift.id, companyId: context.companyId } }, include });
        return PosShiftService.json(row, null);
      },
    );
  }

  static json(row: ShiftRow, live: PosShiftTotals | null) {
    const fixed = (value: Prisma.Decimal | null) => value?.toFixed(4) ?? null;
    const salesTotal = live?.salesTotal ?? row.salesTotal;
    const refundsTotal = live?.refundsTotal ?? row.refundsTotal;
    const expectedCash = live
      ? row.openingFloat.add(live.salesTotal).sub(live.refundsTotal)
      : row.expectedCash;
    return {
      id: row.id.toString(),
      status: row.status,
      cashBankAccount: {
        id: row.cashBankAccount.id.toString(),
        code: row.cashBankAccount.code,
        nameAr: row.cashBankAccount.nameAr,
        nameEn: row.cashBankAccount.nameEn,
      },
      terminal: row.terminal ? { id: row.terminal.id.toString(), code: row.terminal.code, nameAr: row.terminal.nameAr, nameEn: row.terminal.nameEn } : null,
      openedBy: { id: row.openedBy.id.toString(), displayName: row.openedBy.displayName },
      openedAt: row.openedAt.toISOString(),
      openingFloat: row.openingFloat.toFixed(4),
      closedBy: row.closedBy ? { id: row.closedBy.id.toString(), displayName: row.closedBy.displayName } : null,
      closedAt: row.closedAt?.toISOString() ?? null,
      salesCount: live?.salesCount ?? row.salesCount ?? 0,
      salesTotal: fixed(salesTotal) ?? "0.0000",
      returnsCount: live?.returnsCount ?? row.returnsCount ?? 0,
      refundsTotal: fixed(refundsTotal) ?? "0.0000",
      expectedCash: fixed(expectedCash) ?? row.openingFloat.toFixed(4),
      countedCash: fixed(row.countedCash),
      variance: fixed(row.variance),
      closingNote: row.closingNote,
      varianceJournal: row.varianceDocument ? {
        documentId: row.varianceDocument.id.toString(),
        documentNumber: row.varianceDocument.documentNumber,
        documentDate: row.varianceDocument.documentDate.toISOString().slice(0, 10),
        status: row.varianceDocument.status,
      } : null,
      version: row.version,
    };
  }
}
