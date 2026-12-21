import { Prisma, type FixedAssetStatus, type PrismaClient } from "@prisma/client";
import { tableToXlsx } from "../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../document-output-kernel/model.js";
import type { ActorContext } from "../platform/actor-context.js";
import { assetListWhere } from "./fixed-asset-service.js";

/**
 * ADR-049: the fixed-asset register as of a date. Read-only: each card that
 * was owned on that date, with its cost, the accumulated depreciation up to
 * that date and the net book value. Accumulated depreciation is the card's
 * opening figure plus the lines of POSTED depreciation runs whose month ends
 * on or before the date, so a reversed run counts zero and the figure equals
 * the asset's depreciation summary once every posted month has ended.
 */

export type FixedAssetRegisterReportStatus = "IN_USE" | "IN_STORAGE" | "UNDER_MAINTENANCE";

export type FixedAssetRegisterReportFilters = {
  asOf: string;
  branchId?: bigint | undefined;
  categoryId?: bigint | undefined;
  status?: FixedAssetRegisterReportStatus | undefined;
};

export class FixedAssetRegisterReportTooLargeError extends Error {
  constructor() {
    super("FIXED_ASSET_REGISTER_REPORT_TOO_LARGE");
  }
}

const MAX_REPORT_ROWS = 5_000;
const zero = () => new Prisma.Decimal(0);
const isoDate = (value: Date) => value.toISOString().slice(0, 10);

/** A real calendar date in `YYYY-MM-DD` form; `2026-02-30` is not one. */
export function isRegisterReportDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && isoDate(date) === value;
}

/**
 * The last depreciation month that has ended on or before `asOf`, as
 * `YYYY-MM`. A run for the month holding `asOf` counts only when `asOf` is
 * that month's last day.
 */
export function depreciationCutoffMonth(asOf: string) {
  const [year, month, day] = asOf.split("-").map(Number) as [number, number, number];
  const monthEndDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const index = year * 12 + (month - 1) - (day === monthEndDay ? 0 : 1);
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Cost, accumulated depreciation and net book value, money as 4-decimal strings. */
export function registerRowFigures(input: {
  acquisitionCost: Prisma.Decimal.Value;
  openingAccumulatedDepreciation: Prisma.Decimal.Value;
  postedDepreciation: Prisma.Decimal.Value;
}) {
  const cost = new Prisma.Decimal(input.acquisitionCost);
  const opening = new Prisma.Decimal(input.openingAccumulatedDepreciation);
  const posted = new Prisma.Decimal(input.postedDepreciation);
  const accumulated = opening.plus(posted);
  return {
    acquisitionCost: cost.toFixed(4),
    openingAccumulatedDepreciation: opening.toFixed(4),
    postedDepreciation: posted.toFixed(4),
    accumulatedDepreciation: accumulated.toFixed(4),
    netBookValue: cost.minus(accumulated).toFixed(4),
  };
}

/**
 * Whether a card belongs in the register on `asOf`, and the status it held
 * then. Voided cards never belong. A card whose disposal was posted on or
 * before `asOf` has left the register; before that date it is still there,
 * under the status it held before the disposal.
 */
export function registerMembership(input: {
  status: FixedAssetStatus;
  asOf: string;
  postedDisposal: { disposalDate: string; previousStatus: FixedAssetRegisterReportStatus } | null;
}): { included: boolean; status: FixedAssetRegisterReportStatus | null } {
  if (input.status === "VOIDED") return { included: false, status: null };
  if (input.postedDisposal) {
    if (input.postedDisposal.disposalDate <= input.asOf) return { included: false, status: null };
    return { included: true, status: input.postedDisposal.previousStatus };
  }
  if (input.status === "DISPOSED") return { included: false, status: null };
  return { included: true, status: input.status };
}

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const refJson = (value: { id: bigint; code: string; nameAr: string; nameEn: string | null }) => ({
  id: value.id.toString(),
  code: value.code,
  nameAr: value.nameAr,
  nameEn: value.nameEn,
});

export type FixedAssetRegisterReportRow = ReturnType<typeof rowJson>;

function rowJson(
  asset: {
    id: bigint;
    code: string;
    nameAr: string;
    nameEn: string | null;
    acquisitionDate: Date;
    branch: { id: bigint; code: string; nameAr: string; nameEn: string | null };
    category: { id: bigint; code: string; nameAr: string; nameEn: string | null };
  },
  status: FixedAssetRegisterReportStatus,
  figures: ReturnType<typeof registerRowFigures>,
) {
  return {
    id: asset.id.toString(),
    code: asset.code,
    nameAr: asset.nameAr,
    nameEn: asset.nameEn,
    branch: refJson(asset.branch),
    category: refJson(asset.category),
    status,
    acquisitionDate: isoDate(asset.acquisitionDate),
    ...figures,
  };
}

export type FixedAssetRegisterReport = {
  asOf: string;
  generatedAt: string;
  rows: FixedAssetRegisterReportRow[];
  totals: {
    rowCount: number;
    acquisitionCost: string;
    accumulatedDepreciation: string;
    netBookValue: string;
  };
};

/** The user's branch scope (null = every branch), wired in the composition root. */
export type UserBranchScope = (
  tx: Prisma.TransactionClient,
  companyId: bigint,
  userId: bigint,
) => Promise<bigint[] | null>;

export class FixedAssetRegisterReportService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userBranchScope: UserBranchScope,
  ) {}

  /** Every matching row, ordered by asset code; the router pages the JSON form. */
  async report(context: ActorContext, filters: FixedAssetRegisterReportFilters): Promise<FixedAssetRegisterReport> {
    return this.prisma.$transaction(async (tx) => {
      const scope = await this.userBranchScope(tx, context.companyId, context.userId);
      const assets = await tx.fixedAsset.findMany({
        where: {
          ...assetListWhere(context.companyId, scope, {
            branchId: filters.branchId,
            categoryId: filters.categoryId,
          }),
          status: { not: "VOIDED" },
          acquisitionDate: { lte: new Date(`${filters.asOf}T00:00:00.000Z`) },
        },
        include: { branch: reference, category: reference },
        orderBy: { code: "asc" },
        take: MAX_REPORT_ROWS + 1,
      });
      if (assets.length > MAX_REPORT_ROWS) throw new FixedAssetRegisterReportTooLargeError();
      const assetIds = assets.map((asset) => asset.id);

      const disposals = assetIds.length === 0 ? [] : await tx.fixedAssetDisposal.findMany({
        where: {
          companyId: context.companyId,
          fixedAssetId: { in: assetIds },
          accountingDocument: { status: "POSTED" },
        },
        select: {
          fixedAssetId: true,
          previousStatus: true,
          accountingDocument: { select: { documentDate: true } },
        },
        orderBy: { id: "asc" },
      });
      const disposalByAsset = new Map<bigint, { disposalDate: string; previousStatus: FixedAssetRegisterReportStatus }>();
      for (const disposal of disposals) {
        if (!disposalByAsset.has(disposal.fixedAssetId)) {
          disposalByAsset.set(disposal.fixedAssetId, {
            disposalDate: isoDate(disposal.accountingDocument.documentDate),
            previousStatus: disposal.previousStatus,
          });
        }
      }

      const members = assets.flatMap((asset) => {
        const membership = registerMembership({
          status: asset.status,
          asOf: filters.asOf,
          postedDisposal: disposalByAsset.get(asset.id) ?? null,
        });
        return membership.included && membership.status
          && (filters.status === undefined || membership.status === filters.status)
          ? [{ asset, status: membership.status }]
          : [];
      });

      const postedByAsset = new Map<bigint, Prisma.Decimal>();
      if (members.length > 0) {
        const sums = await tx.fixedAssetDepreciationLine.groupBy({
          by: ["fixedAssetId"],
          where: {
            companyId: context.companyId,
            fixedAssetId: { in: members.map(({ asset }) => asset.id) },
            run: {
              companyId: context.companyId,
              depreciationMonth: { lte: depreciationCutoffMonth(filters.asOf) },
              accountingDocument: { status: "POSTED" },
            },
          },
          _sum: { amount: true },
        });
        for (const sum of sums) postedByAsset.set(sum.fixedAssetId, sum._sum.amount ?? zero());
      }

      const rows = members.map(({ asset, status }) => rowJson(asset, status, registerRowFigures({
        acquisitionCost: asset.acquisitionCost,
        openingAccumulatedDepreciation: asset.openingAccumulatedDepreciation,
        postedDepreciation: postedByAsset.get(asset.id) ?? zero(),
      })));
      const total = (pick: (row: FixedAssetRegisterReportRow) => string) =>
        rows.reduce((sum, row) => sum.plus(pick(row)), zero()).toFixed(4);
      return {
        asOf: filters.asOf,
        generatedAt: new Date().toISOString(),
        rows,
        totals: {
          rowCount: rows.length,
          acquisitionCost: total((row) => row.acquisitionCost),
          accumulatedDepreciation: total((row) => row.accumulatedDepreciation),
          netBookValue: total((row) => row.netBookValue),
        },
      };
    });
  }
}

const STATUS_LABELS: Record<FixedAssetRegisterReportStatus, string> = {
  IN_USE: "قيد الاستخدام",
  IN_STORAGE: "في المخزن",
  UNDER_MAINTENANCE: "تحت الصيانة",
};

export function fixedAssetRegisterReportXlsx(report: FixedAssetRegisterReport) {
  const rows: TabularRows = [
    [{ value: "سجل الأصول الثابتة كما في تاريخ", style: 1 }],
    [{ value: "كما في", style: 3 }, { value: report.asOf }],
    [{ value: "وقت التوليد", style: 3 }, { value: report.generatedAt }],
    ["رمز الأصل", "الأصل", "الفئة", "الفرع", "الحالة", "تاريخ الاقتناء", "التكلفة", "الإهلاك الافتتاحي", "الإهلاك المرحّل", "مجمع الإهلاك", "صافي القيمة الدفترية"]
      .map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: row.code },
      { value: row.nameAr },
      { value: row.category.nameAr },
      { value: row.branch.nameAr },
      { value: STATUS_LABELS[row.status] },
      { value: row.acquisitionDate },
      { value: row.acquisitionCost, numeric: true },
      { value: row.openingAccumulatedDepreciation, numeric: true },
      { value: row.postedDepreciation, numeric: true },
      { value: row.accumulatedDepreciation, numeric: true },
      { value: row.netBookValue, numeric: true },
    ]),
    [
      { value: "الإجمالي", style: 3 },
      { value: `${report.totals.rowCount} أصل`, style: 3 },
      { value: "" }, { value: "" }, { value: "" }, { value: "" },
      { value: report.totals.acquisitionCost, numeric: true, style: 5 },
      { value: "" }, { value: "" },
      { value: report.totals.accumulatedDepreciation, numeric: true, style: 5 },
      { value: report.totals.netBookValue, numeric: true, style: 5 },
    ],
  ];
  return tableToXlsx(rows, "سجل الأصول");
}
