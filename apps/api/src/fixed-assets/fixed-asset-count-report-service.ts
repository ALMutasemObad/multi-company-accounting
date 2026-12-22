import { Prisma, type FixedAssetCountResult, type PrismaClient } from "@prisma/client";
import { renderTabularReportPdf } from "../document-output-kernel/pdf-profile.js";
import { tableToXlsx } from "../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../document-output-kernel/model.js";
import type { ActorContext } from "../platform/actor-context.js";
import { countSummary } from "./fixed-asset-count-service.js";
import { branchAccess, FixedAssetError } from "./fixed-asset-service.js";
import {
  depreciationCutoffMonth,
  registerRowFigures,
} from "./fixed-asset-register-report-service.js";

// ADR-101: a read-only report for one fixed-asset count, open, completed or
// cancelled. Lines are grouped by expected location; each card carries its
// net book value as of the count's opening date, computed with the register
// report's logic (ADR-049) rather than a second formula. Unregistered finds
// list what the counter typed and carry no value.

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const refJson = (value: { id: bigint; code: string; nameAr: string; nameEn: string | null }) => ({
  id: value.id.toString(),
  code: value.code,
  nameAr: value.nameAr,
  nameEn: value.nameEn,
});
const isoDate = (value: Date) => value.toISOString().slice(0, 10);
const money = (value: Prisma.Decimal) =>
  value.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4);

export type FixedAssetCountReportLine = {
  id: string;
  result: FixedAssetCountResult;
  inScope: boolean;
  asset: {
    id: string;
    code: string;
    nameAr: string;
    nameEn: string | null;
    serialNumber: string | null;
  } | null;
  expectedLocation: string | null;
  expectedCustodian: string | null;
  observedLocation: string | null;
  observedCustodian: string | null;
  netBookValue: string | null;
  unregistered: { description: string | null; serialNumber: string | null } | null;
  note: string | null;
};

/** Groups report lines by expected location; the no-location group is last. */
export function groupCountReportLines(lines: ReadonlyArray<FixedAssetCountReportLine>) {
  const groups = new Map<string | null, FixedAssetCountReportLine[]>();
  for (const line of lines) {
    const group = groups.get(line.expectedLocation) ?? [];
    group.push(line);
    groups.set(line.expectedLocation, group);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => {
      if (left === null) return 1;
      if (right === null) return -1;
      return left.localeCompare(right, "ar");
    })
    .map(([expectedLocation, groupLines]) => ({
      expectedLocation,
      lines: [...groupLines].sort((a, b) =>
        (a.asset?.code ?? "").localeCompare(b.asset?.code ?? "")),
    }));
}

/** Net-book-value totals for the two results management acts on. */
export function countReportTotals(lines: ReadonlyArray<FixedAssetCountReportLine>) {
  const total = (result: FixedAssetCountResult) => money(lines
    .filter((line) => line.result === result && line.netBookValue !== null)
    .reduce((sum, line) => sum.plus(line.netBookValue!), new Prisma.Decimal(0)));
  return {
    missingNetBookValue: total("MISSING"),
    foundElsewhereNetBookValue: total("FOUND_ELSEWHERE"),
  };
}

export class FixedAssetCountReportService {
  constructor(private readonly prisma: PrismaClient) {}

  async report(context: ActorContext, countId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.fixedAssetCount.findFirst({
        where: { id: countId, companyId: context.companyId },
        include: { branch: reference, category: reference },
      });
      if (!count) throw new FixedAssetError("NOT_FOUND");
      // ADR-035: branch scope comes from the count's branch, as in the count view.
      await branchAccess(tx, context, count.branchId);

      const lines = await tx.fixedAssetCountLine.findMany({
        where: { companyId: context.companyId, countId },
        include: {
          asset: {
            select: {
              id: true,
              code: true,
              nameAr: true,
              nameEn: true,
              serialNumber: true,
              acquisitionCost: true,
              openingAccumulatedDepreciation: true,
            },
          },
        },
        orderBy: { id: "asc" },
      });

      const asOf = isoDate(count.createdAt);
      const assetIds = [...new Set(lines.flatMap((line) => line.assetId ? [line.assetId] : []))];
      const postedByAsset = new Map<bigint, Prisma.Decimal>();
      if (assetIds.length > 0) {
        const sums = await tx.fixedAssetDepreciationLine.groupBy({
          by: ["fixedAssetId"],
          where: {
            companyId: context.companyId,
            fixedAssetId: { in: assetIds },
            run: {
              companyId: context.companyId,
              depreciationMonth: { lte: depreciationCutoffMonth(asOf) },
              accountingDocument: { status: "POSTED" },
            },
          },
          _sum: { amount: true },
        });
        for (const sum of sums) postedByAsset.set(sum.fixedAssetId, sum._sum.amount ?? new Prisma.Decimal(0));
      }

      const reportLines: FixedAssetCountReportLine[] = lines.map((line) => ({
        id: line.id.toString(),
        result: line.result,
        inScope: line.inScope,
        asset: line.asset
          ? {
              id: line.asset.id.toString(),
              code: line.asset.code,
              nameAr: line.asset.nameAr,
              nameEn: line.asset.nameEn,
              serialNumber: line.asset.serialNumber,
            }
          : null,
        expectedLocation: line.expectedLocation,
        expectedCustodian: line.expectedCustodian,
        observedLocation: line.observedLocation,
        observedCustodian: line.observedCustodian,
        netBookValue: line.asset
          ? registerRowFigures({
              acquisitionCost: line.asset.acquisitionCost,
              openingAccumulatedDepreciation: line.asset.openingAccumulatedDepreciation,
              postedDepreciation: postedByAsset.get(line.asset.id) ?? new Prisma.Decimal(0),
            }).netBookValue
          : null,
        unregistered: line.result === "UNREGISTERED"
          ? { description: line.unregisteredDescription, serialNumber: line.unregisteredSerial }
          : null,
        note: line.note,
      }));

      const summary = countSummary(lines);
      return {
        count: {
          id: count.id.toString(),
          code: count.code,
          branch: refJson(count.branch),
          category: count.category ? refJson(count.category) : null,
          locationFilter: count.locationFilter,
          status: count.status,
          openedAt: count.createdAt.toISOString(),
          completedAt: count.completedAt?.toISOString() ?? null,
          cancelReason: count.cancelReason,
        },
        asOf,
        summary: {
          found: summary.found,
          foundElsewhere: summary.foundElsewhere,
          missing: summary.missing,
          unregistered: summary.unregistered,
          pending: summary.pending,
        },
        groups: groupCountReportLines(reportLines),
        totals: countReportTotals(reportLines),
      };
    });
  }

  async companyName(context: ActorContext) {
    const company = await this.prisma.company.findUnique({
      where: { id: context.companyId },
      select: { name: true },
    });
    if (!company) throw new FixedAssetError("NOT_FOUND");
    return company.name;
  }
}

export type FixedAssetCountReport = Awaited<ReturnType<FixedAssetCountReportService["report"]>>;

const RESULT_LABELS: Record<FixedAssetCountResult, string> = {
  PENDING: "لم يُمسح بعد",
  FOUND: "موجود",
  FOUND_ELSEWHERE: "في غير مكانه",
  MISSING: "مفقود",
  UNREGISTERED: "بلا بطاقة",
};
const STATUS_LABELS: Record<string, string> = {
  OPEN: "مفتوح",
  COMPLETED: "مقفل",
  CANCELLED: "ملغى",
};

function reportHeaderRows(report: FixedAssetCountReport): TabularRows {
  return [
    [{ value: "تقرير جرد الأصول الثابتة", style: 1 }],
    [
      { value: "رقم الجرد", style: 3 }, { value: report.count.code },
      { value: "الفرع", style: 3 }, { value: report.count.branch.nameAr },
      { value: "الحالة", style: 3 }, { value: STATUS_LABELS[report.count.status] ?? report.count.status },
    ],
    [
      { value: "تاريخ الفتح", style: 3 }, { value: report.asOf },
      { value: "الفئة", style: 3 }, { value: report.count.category?.nameAr ?? "كل الفئات" },
      { value: "مرشح الموقع", style: 3 }, { value: report.count.locationFilter ?? "كل المواقع" },
    ],
    [
      { value: "موجود", style: 3 }, { value: String(report.summary.found), numeric: true },
      { value: "في غير مكانه", style: 3 }, { value: String(report.summary.foundElsewhere), numeric: true },
      { value: "مفقود", style: 3 }, { value: String(report.summary.missing), numeric: true },
      { value: "بلا بطاقة", style: 3 }, { value: String(report.summary.unregistered), numeric: true },
      { value: "لم يُمسح بعد", style: 3 }, { value: String(report.summary.pending), numeric: true },
    ],
    [
      { value: "صافي قيمة المفقود", style: 3 },
      { value: report.totals.missingNetBookValue, numeric: true, style: 5 },
      { value: "صافي قيمة ما في غير مكانه", style: 3 },
      { value: report.totals.foundElsewhereNetBookValue, numeric: true, style: 5 },
    ],
    ...(report.count.cancelReason
      ? [[{ value: "سبب الإلغاء", style: 3 }, { value: report.count.cancelReason }]]
      : []),
  ];
}

const COLUMNS = [
  "الموقع المتوقع", "رمز الأصل", "الأصل", "الرقم التسلسلي", "النتيجة",
  "العهدة المتوقعة", "الموقع المشاهد", "العهدة المشاهدة", "صافي القيمة الدفترية", "ملاحظة",
];

function reportBodyRows(report: FixedAssetCountReport): TabularRows {
  return report.groups.flatMap((group) => group.lines.map((line) => [
    { value: group.expectedLocation ?? "بلا موقع متوقع" },
    { value: line.asset?.code ?? "" },
    { value: line.asset?.nameAr ?? line.unregistered?.description ?? "" },
    { value: line.asset?.serialNumber ?? line.unregistered?.serialNumber ?? "" },
    { value: RESULT_LABELS[line.result] },
    { value: line.expectedCustodian ?? "" },
    { value: line.observedLocation ?? "" },
    { value: line.observedCustodian ?? "" },
    { value: line.netBookValue ?? "", numeric: line.netBookValue !== null },
    { value: line.note ?? "" },
  ]));
}

export function fixedAssetCountReportXlsx(report: FixedAssetCountReport) {
  const rows: TabularRows = [
    ...reportHeaderRows(report),
    COLUMNS.map((value) => ({ value, style: 2 })),
    ...reportBodyRows(report),
  ];
  return tableToXlsx(rows, "تقرير جرد الأصول");
}

export function fixedAssetCountReportPdf(report: FixedAssetCountReport, companyName: string) {
  return renderTabularReportPdf({
    companyName,
    title: "تقرير جرد الأصول الثابتة",
    direction: "RTL",
    columnWidths: [80, 65, 110, 75, 70, 75, 80, 75, 85, 55],
    metadataRows: reportHeaderRows(report).slice(1),
    headerRows: [COLUMNS.map((value) => ({ value, style: 2 }))],
    bodyRows: reportBodyRows(report),
    closingLines: [
      "صافي القيمة الدفترية كما في تاريخ فتح الجرد بمنطق تقرير السجل. الأصل المفقود يبقى في السجل إلى أن يُتخذ قرار بشأنه.",
    ],
    signatureLabels: ["توقيع الجارد", "توقيع المعتمد"],
  });
}
