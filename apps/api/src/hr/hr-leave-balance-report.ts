import type { HrLeaveMovementType, Prisma, PrismaClient } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";
import { tableToXlsx } from "../platform/tabular-file-exporter.js";

const COLUMNS: Array<{ type: HrLeaveMovementType; label: string }> = [
  { type: "CARRY_OVER", label: "ترحيل" },
  { type: "GRANT", label: "منح" },
  { type: "DEDUCT", label: "خصم" },
  { type: "REVERSAL", label: "عكس" },
  { type: "ADJUSTMENT", label: "تسوية" },
  { type: "EXPIRY", label: "انتهاء" },
];

export type HrLeaveBalanceReportRow = {
  employeeNumber: string;
  nameAr: string;
  leaveType: string;
  leaveYear: number;
  entitlementDays: Prisma.Decimal;
  moved: Partial<Record<HrLeaveMovementType, Prisma.Decimal>>;
  balanceDays: Prisma.Decimal;
};

/** ADR-050: every balance of one leave year with its movements summed by kind, which add up to the balance. */
export function leaveBalanceRows(prisma: PrismaClient, context: ActorContext, leaveYear: number): Promise<HrLeaveBalanceReportRow[]> {
  return prisma.$transaction(async (tx) => {
    const where = { companyId: context.companyId, leaveYear };
    const balances = await tx.hrLeaveBalance.findMany({
      where,
      select: {
        id: true, leaveYear: true, entitlementDays: true, currentBalanceDays: true,
        employee: { select: { employeeNumber: true, nameAr: true } }, leaveType: { select: { nameAr: true } },
      },
      orderBy: [{ employee: { employeeNumber: "asc" } }, { leaveTypeId: "asc" }],
    });
    const sums = await tx.hrLeaveBalanceMovement.groupBy({
      by: ["balanceId", "movementType"], where: { companyId: context.companyId, balance: where }, _sum: { amountDays: true },
    });
    const moved = new Map<bigint, HrLeaveBalanceReportRow["moved"]>(balances.map((row) => [row.id, {}]));
    for (const sum of sums) if (sum._sum.amountDays) moved.get(sum.balanceId)![sum.movementType] = sum._sum.amountDays;
    return balances.map((row) => ({
      ...row.employee, leaveType: row.leaveType.nameAr, leaveYear: row.leaveYear,
      entitlementDays: row.entitlementDays, moved: moved.get(row.id)!, balanceDays: row.currentBalanceDays,
    }));
  }, { isolationLevel: "RepeatableRead" });
}

export function leaveBalancesXlsx(rows: HrLeaveBalanceReportRow[], leaveYear: number) {
  const number = (value: Prisma.Decimal | undefined) => ({ value: value?.toFixed(2) ?? "0", numeric: true });
  return tableToXlsx([
    [{ value: "أرصدة الإجازات وحركاتها", style: 1 }],
    [{ value: "سنة الإجازة", style: 3 }, { value: String(leaveYear), numeric: true }],
    ["رقم الموظف", "الموظف", "نوع الإجازة", "الاستحقاق", ...COLUMNS.map((column) => column.label), "الرصيد"].map((value) => ({ value, style: 2 })),
    ...rows.map((row) => [
      { value: row.employeeNumber }, { value: row.nameAr }, { value: row.leaveType }, number(row.entitlementDays),
      ...COLUMNS.map((column) => number(row.moved[column.type])), number(row.balanceDays),
    ]),
  ], "أرصدة الإجازات");
}
