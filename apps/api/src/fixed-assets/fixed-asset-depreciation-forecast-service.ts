import { Prisma, type PrismaClient } from "@prisma/client";
import { tableToXlsx } from "../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../document-output-kernel/model.js";
import type { ActorContext } from "../platform/actor-context.js";
import {
  calculateMonthlyDepreciation,
  monthIndex,
  type DepreciationInput,
} from "./fixed-asset-depreciation-calculator.js";
import type { UserBranchScope } from "./fixed-asset-register-report-service.js";
import { assetListWhere } from "./fixed-asset-service.js";

/**
 * ADR-102: a read-only depreciation forecast. For each active, depreciable
 * card it projects, month by month, the charge the run engine (ADR-046)
 * would post, reusing its pure calculation and feeding each projected month
 * back as posted depreciation for the next. It writes nothing and never
 * creates a run. The starting accumulated figure is the card's opening
 * figure plus the lines of POSTED runs whose month is before `fromMonth`,
 * so a reversed run counts zero.
 */

export type FixedAssetDepreciationForecastFilters = {
  fromMonth?: string | undefined;
  months: number;
  branchId?: bigint | undefined;
  categoryId?: bigint | undefined;
};

export class FixedAssetDepreciationForecastTooLargeError extends Error {
  constructor() {
    super("FIXED_ASSET_DEPRECIATION_FORECAST_TOO_LARGE");
  }
}

const MAX_REPORT_ROWS = 5_000;
const zero = () => new Prisma.Decimal(0);
const money = (value: Prisma.Decimal) => value.toFixed(4);

/** `YYYY-MM` shifted by whole months. */
export function shiftMonth(month: string, offset: number) {
  const index = monthIndex(month) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function forecastMonthList(fromMonth: string, months: number) {
  return Array.from({ length: months }, (_, index) => shiftMonth(fromMonth, index));
}

/**
 * One card's projected charge for each month in `monthList`, or null when the
 * card is not depreciable in the range at all (no useful life, no
 * depreciation accounts, already at salvage value, or starting after the
 * range). Months before the depreciation start and after salvage value is
 * reached charge zero.
 */
export function forecastAssetMonths(
  input: Omit<DepreciationInput, "month">,
  monthList: string[],
): Prisma.Decimal[] | null {
  const amounts: Prisma.Decimal[] = [];
  let projected = zero();
  let eligibleOnce = false;
  for (const month of monthList) {
    const result = calculateMonthlyDepreciation({
      ...input,
      postedDepreciation: new Prisma.Decimal(input.postedDepreciation).plus(projected),
      month,
    });
    if (result.eligible) {
      eligibleOnce = true;
      amounts.push(result.amount);
      projected = projected.plus(result.amount);
    } else {
      amounts.push(zero());
    }
  }
  return eligibleOnce ? amounts : null;
}

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
type Reference = { id: bigint; code: string; nameAr: string; nameEn: string | null };
const refJson = (value: Reference) => ({
  id: value.id.toString(),
  code: value.code,
  nameAr: value.nameAr,
  nameEn: value.nameEn,
});

export type FixedAssetDepreciationForecast = {
  fromMonth: string;
  months: number;
  monthList: string[];
  generatedAt: string;
  data: Array<{
    id: string;
    code: string;
    nameAr: string;
    nameEn: string | null;
    branch: ReturnType<typeof refJson>;
    category: ReturnType<typeof refJson>;
    status: "IN_USE" | "IN_STORAGE" | "UNDER_MAINTENANCE";
    residualValue: string;
    netBookValueAtStart: string;
    monthlyAmounts: string[];
    totalForecast: string;
    netBookValueAtEnd: string;
  }>;
  totals: {
    rowCount: number;
    totalForecast: string;
    byMonth: Array<{ month: string; amount: string }>;
    byCategory: Array<{ category: ReturnType<typeof refJson>; amount: string }>;
    byBranch: Array<{ branch: ReturnType<typeof refJson>; amount: string }>;
  };
};

export class FixedAssetDepreciationForecastService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userBranchScope: UserBranchScope,
  ) {}

  async forecast(
    context: ActorContext,
    filters: FixedAssetDepreciationForecastFilters,
  ): Promise<FixedAssetDepreciationForecast> {
    return this.prisma.$transaction(async (tx) => {
      const fromMonth = filters.fromMonth ?? (await this.defaultFromMonth(tx, context.companyId));
      const monthList = forecastMonthList(fromMonth, filters.months);
      const scope = await this.userBranchScope(tx, context.companyId, context.userId);
      const assets = await tx.fixedAsset.findMany({
        where: {
          ...assetListWhere(context.companyId, scope, {
            branchId: filters.branchId,
            categoryId: filters.categoryId,
          }),
          status: { notIn: ["VOIDED", "DISPOSED"] },
        },
        include: {
          branch: reference,
          category: {
            select: {
              ...reference.select,
              usefulLifeMonths: true,
              accumulatedDepreciationAccountId: true,
              depreciationExpenseAccountId: true,
            },
          },
        },
        orderBy: { code: "asc" },
        take: MAX_REPORT_ROWS + 1,
      });
      if (assets.length > MAX_REPORT_ROWS) throw new FixedAssetDepreciationForecastTooLargeError();

      const postedByAsset = new Map<bigint, Prisma.Decimal>();
      if (assets.length > 0) {
        const sums = await tx.fixedAssetDepreciationLine.groupBy({
          by: ["fixedAssetId"],
          where: {
            companyId: context.companyId,
            fixedAssetId: { in: assets.map((asset) => asset.id) },
            run: {
              companyId: context.companyId,
              depreciationMonth: { lt: fromMonth },
              accountingDocument: { status: "POSTED" },
            },
          },
          _sum: { amount: true },
        });
        for (const sum of sums) postedByAsset.set(sum.fixedAssetId, sum._sum.amount ?? zero());
      }

      const byMonth = monthList.map(() => zero());
      const byCategory = new Map<string, { ref: Reference; amount: Prisma.Decimal }>();
      const byBranch = new Map<string, { ref: Reference; amount: Prisma.Decimal }>();
      const add = (map: Map<string, { ref: Reference; amount: Prisma.Decimal }>, ref: Reference, amount: Prisma.Decimal) => {
        const entry = map.get(ref.id.toString()) ?? { ref, amount: zero() };
        entry.amount = entry.amount.plus(amount);
        map.set(ref.id.toString(), entry);
      };

      const data: FixedAssetDepreciationForecast["data"] = [];
      for (const asset of assets) {
        const postedDepreciation = postedByAsset.get(asset.id) ?? zero();
        const amounts = forecastAssetMonths({
          acquisitionCost: asset.acquisitionCost,
          residualValue: asset.residualValue,
          openingAccumulatedDepreciation: asset.openingAccumulatedDepreciation,
          postedDepreciation,
          usefulLifeMonths: asset.usefulLifeMonths ?? asset.category.usefulLifeMonths,
          depreciationStartDate: asset.depreciationStartDate ?? asset.acquisitionDate,
          hasDepreciationAccounts:
            asset.category.depreciationExpenseAccountId !== null
            && asset.category.accumulatedDepreciationAccountId !== null,
        }, monthList);
        if (!amounts) continue;
        const total = amounts.reduce((sum, amount) => sum.plus(amount), zero());
        const netBookValueAtStart = new Prisma.Decimal(asset.acquisitionCost)
          .minus(asset.openingAccumulatedDepreciation)
          .minus(postedDepreciation);
        amounts.forEach((amount, index) => { byMonth[index] = byMonth[index]!.plus(amount); });
        add(byCategory, asset.category, total);
        add(byBranch, asset.branch, total);
        data.push({
          id: asset.id.toString(),
          code: asset.code,
          nameAr: asset.nameAr,
          nameEn: asset.nameEn,
          branch: refJson(asset.branch),
          category: refJson(asset.category),
          status: asset.status as FixedAssetDepreciationForecast["data"][number]["status"],
          residualValue: money(new Prisma.Decimal(asset.residualValue)),
          netBookValueAtStart: money(netBookValueAtStart),
          monthlyAmounts: amounts.map(money),
          totalForecast: money(total),
          netBookValueAtEnd: money(netBookValueAtStart.minus(total)),
        });
      }

      const grouped = (map: Map<string, { ref: Reference; amount: Prisma.Decimal }>) =>
        [...map.values()]
          .sort((a, b) => a.ref.code.localeCompare(b.ref.code))
          .map((entry) => ({ ref: refJson(entry.ref), amount: money(entry.amount) }));
      return {
        fromMonth,
        months: filters.months,
        monthList,
        generatedAt: new Date().toISOString(),
        data,
        totals: {
          rowCount: data.length,
          totalForecast: money(byMonth.reduce((sum, amount) => sum.plus(amount), zero())),
          byMonth: monthList.map((month, index) => ({ month, amount: money(byMonth[index]!) })),
          byCategory: grouped(byCategory).map(({ ref, amount }) => ({ category: ref, amount })),
          byBranch: grouped(byBranch).map(({ ref, amount }) => ({ branch: ref, amount })),
        },
      };
    });
  }

  /** The month after the last posted run, or the current month when none posted yet. */
  private async defaultFromMonth(tx: Prisma.TransactionClient, companyId: bigint) {
    const latest = await tx.fixedAssetDepreciationRun.findFirst({
      where: { companyId, accountingDocument: { status: "POSTED" } },
      orderBy: { depreciationMonth: "desc" },
      select: { depreciationMonth: true },
    });
    return latest ? shiftMonth(latest.depreciationMonth, 1) : new Date().toISOString().slice(0, 7);
  }
}

export function fixedAssetDepreciationForecastXlsx(report: FixedAssetDepreciationForecast) {
  const rows: TabularRows = [
    [{ value: "توقع إهلاك الأصول الثابتة", style: 1 }],
    [{ value: "من شهر", style: 3 }, { value: report.fromMonth }, { value: "عدد الأشهر", style: 3 }, { value: String(report.months) }],
    [{ value: "وقت التوليد", style: 3 }, { value: report.generatedAt }],
    ["رمز الأصل", "الأصل", "الفئة", "الفرع", "صافي القيمة في البداية", ...report.monthList, "إجمالي التوقع", "صافي القيمة في النهاية", "قيمة الخردة"]
      .map((value) => ({ value, style: 2 })),
    ...report.data.map((row) => [
      { value: row.code },
      { value: row.nameAr },
      { value: row.category.nameAr },
      { value: row.branch.nameAr },
      { value: row.netBookValueAtStart, numeric: true },
      ...row.monthlyAmounts.map((amount) => ({ value: amount, numeric: true })),
      { value: row.totalForecast, numeric: true },
      { value: row.netBookValueAtEnd, numeric: true },
      { value: row.residualValue, numeric: true },
    ]),
    [
      { value: "الإجمالي", style: 3 },
      { value: `${report.totals.rowCount} أصل`, style: 3 },
      { value: "" }, { value: "" }, { value: "" },
      ...report.totals.byMonth.map(({ amount }) => ({ value: amount, numeric: true, style: 5 })),
      { value: report.totals.totalForecast, numeric: true, style: 5 },
      { value: "" }, { value: "" },
    ],
  ];
  return tableToXlsx(rows, "توقع الإهلاك");
}
