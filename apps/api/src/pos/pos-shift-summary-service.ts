import { Prisma, type PrismaClient } from "@prisma/client";
import { userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { PosError } from "./pos-error.js";

const dayMs = 86_400_000;
const maxDays = 92;
const reference = { id: true, code: true, nameAr: true, nameEn: true } as const;

function parseDay(value: string) {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new PosError("INVALID_SHIFT_DATE");
  return parsed;
}

/** The instant a calendar day starts in the company's time zone. */
export function zonedDayStart(day: Date, timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const offset = (instant: number) => {
    const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!) - instant;
  };
  const guess = day.getTime() - offset(day.getTime());
  // The offset at the guess is the right one when a clock change falls between the two.
  return new Date(day.getTime() - offset(guess));
}

/**
 * ADR-108: shifts a branch-limited user may see. A drawer's own branch decides; a shared drawer follows the
 * terminal the shift was opened on, and without a terminal it stays visible to every branch that shares it.
 */
export async function posShiftBranchScope(tx: Prisma.TransactionClient, context: ActorContext): Promise<Prisma.PosShiftWhereInput> {
  const scope = await userBranchScope(tx, context.companyId, context.userId);
  if (scope === null) return {};
  return { OR: [
    { cashBankAccount: { branchId: { in: scope } } },
    { cashBankAccount: { branchId: null }, OR: [{ terminalId: null }, { terminal: { branchId: { in: scope } } }] },
  ] };
}

/** ADR-108: closed shifts of a period, per terminal and drawer, from their frozen Z figures. */
export class PosShiftSummaryService {
  constructor(private readonly prisma: PrismaClient) {}

  async summary(context: ActorContext, input: { from: string; to: string }) {
    const from = parseDay(input.from);
    const to = parseDay(input.to);
    if (to < from || to.getTime() - from.getTime() >= maxDays * dayMs) throw new PosError("INVALID_SHIFT_DATE");
    return this.prisma.$transaction(async (tx) => {
      const company = await tx.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { timezone: true } });
      const groups = await tx.posShift.groupBy({
        by: ["cashBankAccountId", "terminalId"],
        where: {
          companyId: context.companyId, status: "CLOSED",
          closedAt: { gte: zonedDayStart(from, company.timezone), lt: zonedDayStart(new Date(to.getTime() + dayMs), company.timezone) },
          ...await posShiftBranchScope(tx, context),
        },
        orderBy: [{ terminalId: "asc" }, { cashBankAccountId: "asc" }],
        _count: { _all: true },
        _sum: { salesCount: true, salesTotal: true, returnsCount: true, refundsTotal: true, variance: true },
      });
      const drawers = new Map((await tx.cashBankAccount.findMany({
        where: { companyId: context.companyId, id: { in: groups.map((row) => row.cashBankAccountId) } }, select: { ...reference, branch: { select: reference } },
      })).map((row) => [row.id, row]));
      const terminals = new Map((await tx.posTerminal.findMany({
        where: { companyId: context.companyId, id: { in: groups.flatMap((row) => row.terminalId ?? []) } }, select: { ...reference, branch: { select: reference } },
      })).map((row) => [row.id, row]));

      const zero = new Prisma.Decimal(0);
      const total = { shiftsCount: 0, salesCount: 0, salesTotal: zero, returnsCount: 0, refundsTotal: zero, variance: zero };
      const data = groups.map((group) => {
        const drawer = drawers.get(group.cashBankAccountId)!;
        const terminal = group.terminalId === null ? null : terminals.get(group.terminalId)!;
        const branch = drawer.branch ?? terminal?.branch ?? null;
        const figures = {
          shiftsCount: group._count._all, salesCount: group._sum.salesCount ?? 0, salesTotal: group._sum.salesTotal ?? zero,
          returnsCount: group._sum.returnsCount ?? 0, refundsTotal: group._sum.refundsTotal ?? zero, variance: group._sum.variance ?? zero,
        };
        total.shiftsCount += figures.shiftsCount;
        total.salesCount += figures.salesCount;
        total.returnsCount += figures.returnsCount;
        total.salesTotal = total.salesTotal.add(figures.salesTotal);
        total.refundsTotal = total.refundsTotal.add(figures.refundsTotal);
        total.variance = total.variance.add(figures.variance);
        return { branch: branch && link(branch), terminal: terminal && link(terminal), cashBankAccount: link(drawer), ...money(figures) };
      });
      return { from: input.from, to: input.to, data, total: money(total) };
    });
  }
}

type Figures = { shiftsCount: number; salesCount: number; salesTotal: Prisma.Decimal; returnsCount: number; refundsTotal: Prisma.Decimal; variance: Prisma.Decimal };
const money = (row: Figures) => ({ ...row, salesTotal: row.salesTotal.toFixed(4), refundsTotal: row.refundsTotal.toFixed(4),
  netTotal: row.salesTotal.sub(row.refundsTotal).toFixed(4), variance: row.variance.toFixed(4) });
const link = (row: { id: bigint; code: string; nameAr: string; nameEn: string | null }) => ({ id: row.id.toString(), code: row.code, nameAr: row.nameAr, nameEn: row.nameEn });
