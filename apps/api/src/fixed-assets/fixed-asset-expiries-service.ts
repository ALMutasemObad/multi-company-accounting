import type { Prisma, PrismaClient } from "@prisma/client";
import { tableToXlsx } from "../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../document-output-kernel/model.js";
import type { ActorContext } from "../platform/actor-context.js";
import { assetListWhere } from "./fixed-asset-service.js";

/**
 * ADR-103: warranties and insurance policies that end soon. Read-only: one
 * row per ending cover, so an asset whose warranty and policy both end in
 * the window appears twice, soonest first. The window runs from today (UTC)
 * to today + withinDays; cover that already ended appears only when
 * includeExpired is set. Voided and disposed cards never appear: their
 * cover no longer protects anything the company still holds.
 */

export type FixedAssetExpiryKind = "WARRANTY" | "INSURANCE";

export type FixedAssetExpiriesFilters = {
  withinDays: number;
  includeExpired: boolean;
  branchId?: bigint | undefined;
  categoryId?: bigint | undefined;
};

export class FixedAssetExpiriesReportTooLargeError extends Error {
  constructor() {
    super("FIXED_ASSET_EXPIRIES_REPORT_TOO_LARGE");
  }
}

const MAX_REPORT_ROWS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const isoDate = (value: Date) => value.toISOString().slice(0, 10);

/** The window's first and last day as `YYYY-MM-DD`; the first is null when expired cover is included. */
export function expiryWindow(asOf: string, withinDays: number, includeExpired: boolean) {
  const start = new Date(`${asOf}T00:00:00.000Z`);
  return {
    from: includeExpired ? null : asOf,
    to: isoDate(new Date(start.getTime() + withinDays * DAY_MS)),
  };
}

/** Whole days from `asOf` to `endDate`; negative when the cover already ended. */
export function daysRemaining(asOf: string, endDate: string) {
  const start = new Date(`${asOf}T00:00:00.000Z`).getTime();
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  return Math.round((end - start) / DAY_MS);
}

type CoverDates = {
  warrantyEndDate: Date | null;
  insurerName: string | null;
  insurancePolicyNumber: string | null;
  insuranceEndDate: Date | null;
};

/** The expiry rows one card contributes inside the window, in date order. */
export function expiryRowsFor(
  asset: CoverDates,
  asOf: string,
  window: { from: string | null; to: string },
): Array<{
  kind: FixedAssetExpiryKind;
  endDate: string;
  daysRemaining: number;
  insurerName: string | null;
  insurancePolicyNumber: string | null;
}> {
  const inside = (endDate: string) =>
    endDate <= window.to && (window.from === null || endDate >= window.from);
  const rows: ReturnType<typeof expiryRowsFor> = [];
  if (asset.warrantyEndDate) {
    const endDate = isoDate(asset.warrantyEndDate);
    if (inside(endDate)) {
      rows.push({
        kind: "WARRANTY",
        endDate,
        daysRemaining: daysRemaining(asOf, endDate),
        insurerName: null,
        insurancePolicyNumber: null,
      });
    }
  }
  if (asset.insuranceEndDate) {
    const endDate = isoDate(asset.insuranceEndDate);
    if (inside(endDate)) {
      rows.push({
        kind: "INSURANCE",
        endDate,
        daysRemaining: daysRemaining(asOf, endDate),
        insurerName: asset.insurerName,
        insurancePolicyNumber: asset.insurancePolicyNumber,
      });
    }
  }
  return rows.sort((left, right) => left.endDate.localeCompare(right.endDate));
}

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const refJson = (value: { id: bigint; code: string; nameAr: string; nameEn: string | null }) => ({
  id: value.id.toString(),
  code: value.code,
  nameAr: value.nameAr,
  nameEn: value.nameEn,
});

export type FixedAssetExpiryRow = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  branch: ReturnType<typeof refJson>;
  category: ReturnType<typeof refJson>;
  status: "IN_USE" | "IN_STORAGE" | "UNDER_MAINTENANCE";
  kind: FixedAssetExpiryKind;
  endDate: string;
  daysRemaining: number;
  insurerName: string | null;
  insurancePolicyNumber: string | null;
};

export type FixedAssetExpiriesReport = {
  asOf: string;
  withinDays: number;
  includeExpired: boolean;
  generatedAt: string;
  rows: FixedAssetExpiryRow[];
  totals: {
    rowCount: number;
    warrantyCount: number;
    insuranceCount: number;
    expiredCount: number;
  };
};

/** The user's branch scope (null = every branch), wired in the composition root. */
export type UserBranchScope = (
  tx: Prisma.TransactionClient,
  companyId: bigint,
  userId: bigint,
) => Promise<bigint[] | null>;

export class FixedAssetExpiriesService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userBranchScope: UserBranchScope,
  ) {}

  /** Every matching row, soonest first; the router pages the JSON form. */
  async report(
    context: ActorContext,
    filters: FixedAssetExpiriesFilters,
    now = new Date(),
  ): Promise<FixedAssetExpiriesReport> {
    const asOf = isoDate(now);
    const window = expiryWindow(asOf, filters.withinDays, filters.includeExpired);
    const endDateFilter = {
      lte: new Date(`${window.to}T00:00:00.000Z`),
      ...(window.from === null ? {} : { gte: new Date(`${window.from}T00:00:00.000Z`) }),
    };
    return this.prisma.$transaction(async (tx) => {
      const scope = await this.userBranchScope(tx, context.companyId, context.userId);
      const assets = await tx.fixedAsset.findMany({
        where: {
          ...assetListWhere(context.companyId, scope, {
            branchId: filters.branchId,
            categoryId: filters.categoryId,
          }),
          status: { in: ["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"] },
          OR: [{ warrantyEndDate: endDateFilter }, { insuranceEndDate: endDateFilter }],
        },
        include: { branch: reference, category: reference },
        orderBy: { code: "asc" },
        take: MAX_REPORT_ROWS + 1,
      });
      const rows: FixedAssetExpiryRow[] = assets.flatMap((asset) =>
        expiryRowsFor(asset, asOf, window).map((row) => ({
          id: asset.id.toString(),
          code: asset.code,
          nameAr: asset.nameAr,
          nameEn: asset.nameEn,
          branch: refJson(asset.branch),
          category: refJson(asset.category),
          status: asset.status as FixedAssetExpiryRow["status"],
          ...row,
        })),
      );
      if (rows.length > MAX_REPORT_ROWS) throw new FixedAssetExpiriesReportTooLargeError();
      rows.sort(
        (left, right) =>
          left.endDate.localeCompare(right.endDate)
          || left.code.localeCompare(right.code)
          || left.kind.localeCompare(right.kind),
      );
      return {
        asOf,
        withinDays: filters.withinDays,
        includeExpired: filters.includeExpired,
        generatedAt: now.toISOString(),
        rows,
        totals: {
          rowCount: rows.length,
          warrantyCount: rows.filter((row) => row.kind === "WARRANTY").length,
          insuranceCount: rows.filter((row) => row.kind === "INSURANCE").length,
          expiredCount: rows.filter((row) => row.daysRemaining < 0).length,
        },
      };
    });
  }
}

const KIND_LABELS: Record<FixedAssetExpiryKind, string> = {
  WARRANTY: "ضمان",
  INSURANCE: "تأمين",
};

const STATUS_LABELS: Record<FixedAssetExpiryRow["status"], string> = {
  IN_USE: "قيد الاستخدام",
  IN_STORAGE: "في المخزن",
  UNDER_MAINTENANCE: "تحت الصيانة",
};

export function fixedAssetExpiriesXlsx(report: FixedAssetExpiriesReport) {
  const rows: TabularRows = [
    [{ value: "انتهاءات ضمان وتأمين الأصول الثابتة", style: 1 }],
    [{ value: "كما في", style: 3 }, { value: report.asOf }],
    [{ value: "خلال (يوم)", style: 3 }, { value: String(report.withinDays), numeric: true }],
    [{ value: "يشمل المنتهي", style: 3 }, { value: report.includeExpired ? "نعم" : "لا" }],
    [{ value: "وقت التوليد", style: 3 }, { value: report.generatedAt }],
    ["رمز الأصل", "الأصل", "الفئة", "الفرع", "الحالة", "النوع", "تاريخ الانتهاء", "الأيام المتبقية", "شركة التأمين", "رقم الوثيقة"]
      .map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: row.code },
      { value: row.nameAr },
      { value: row.category.nameAr },
      { value: row.branch.nameAr },
      { value: STATUS_LABELS[row.status] },
      { value: KIND_LABELS[row.kind] },
      { value: row.endDate },
      { value: String(row.daysRemaining), numeric: true },
      { value: row.insurerName ?? "" },
      { value: row.insurancePolicyNumber ?? "" },
    ]),
    [
      { value: "الإجمالي", style: 3 },
      { value: `${report.totals.rowCount} انتهاء`, style: 3 },
      { value: "" }, { value: "" }, { value: "" },
      { value: `ضمان ${report.totals.warrantyCount} · تأمين ${report.totals.insuranceCount} · منتهٍ ${report.totals.expiredCount}`, style: 3 },
      { value: "" }, { value: "" }, { value: "" }, { value: "" },
    ],
  ];
  return tableToXlsx(rows, "انتهاءات الضمان والتأمين");
}
