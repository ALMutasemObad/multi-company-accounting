import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { FixedAssetCountReportService } from "../src/fixed-assets/fixed-asset-count-report-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

// ADR-101, fiscal year IT-FCR-2070: the count opens 2070-02-15, so posted
// depreciation through 2070-01 counts and the 2070-02 run does not. The
// missing asset costs 3,000 with 1,000 opening depreciation and a posted
// 250 January line: net book value 1,750. The found-elsewhere asset costs
// 2,000 with 500 opening: 1,500.
describe.runIf(enabled)("fixed-asset count report (ADR-101) with MariaDB", () => {
  let companyId: bigint, userId: bigint, branchId: bigint, otherBranchId: bigint;
  let countId: bigint, cancelledCountId: bigint;
  let service: FixedAssetCountReportService;
  const context = () => ({ companyId, userId });

  async function clean() {
    const counts = await prisma!.fixedAssetCount.findMany({
      where: { companyId, code: { startsWith: "IT-FCR-" } },
      select: { id: true },
    });
    const countIds = counts.map((count) => count.id);
    await prisma!.fixedAssetCountLine.deleteMany({ where: { companyId, countId: { in: countIds } } });
    await prisma!.fixedAssetCount.deleteMany({ where: { companyId, id: { in: countIds } } });
    const assets = await prisma!.fixedAsset.findMany({
      where: { companyId, code: { startsWith: "IT-FCR-" } },
      select: { id: true },
    });
    const assetIds = assets.map((asset) => asset.id);
    await prisma!.fixedAssetDepreciationLine.deleteMany({
      where: { companyId, fixedAssetId: { in: assetIds } },
    });
    const year = await prisma!.fiscalYear.findFirst({
      where: { companyId, name: "IT-FCR-2070" },
      select: { id: true },
    });
    if (year) {
      const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
      await prisma!.fixedAssetDepreciationRun.deleteMany({ where: inYear });
      await prisma!.accountingDocument.deleteMany({
        where: { companyId, fiscalPeriod: { fiscalYearId: year.id } },
      });
      await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: year.id } });
      await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: year.id } });
      await prisma!.fiscalYear.delete({ where: { id: year.id } });
    }
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    await prisma!.fixedAsset.deleteMany({ where: { companyId, id: { in: assetIds } } });
    await prisma!.fixedAssetCategory.deleteMany({
      where: { companyId, code: { startsWith: "IT-FCR-" } },
    });
    await prisma!.branch.deleteMany({ where: { companyId, code: { startsWith: "IT-FCR-" } } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({
      where: { emailNormalized: "admin@mcap.local" },
    })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({
      where: { userId, isActive: true },
    })).companyId;
    await clean();
    const account = async (code: string) =>
      (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id;
    branchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FCR-B1", nameAr: "فرع تقرير الجرد" },
    })).id;
    otherBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-FCR-B2", nameAr: "فرع آخر لتقرير الجرد" },
    })).id;
    const categoryId = (await prisma!.fixedAssetCategory.create({
      data: {
        companyId,
        code: "IT-FCR-CAT",
        nameAr: "فئة تقرير الجرد",
        assetAccountId: await account("1210"),
      },
    })).id;
    const asset = async (input: {
      code: string;
      nameAr: string;
      cost: string;
      opening: string;
      location: string;
      custodian?: string;
    }) => (await prisma!.fixedAsset.create({
      data: {
        companyId,
        branchId,
        categoryId,
        code: input.code,
        nameAr: input.nameAr,
        acquisitionDate: new Date("2070-01-05T00:00:00.000Z"),
        acquisitionCost: input.cost,
        openingAccumulatedDepreciation: input.opening,
        location: input.location,
        custodianName: input.custodian ?? null,
      },
    })).id;
    const foundId = await asset({
      code: "IT-FCR-FOUND", nameAr: "حاسب موجود", cost: "1000", opening: "100",
      location: "مكتب 1", custodian: "سعد",
    });
    const elsewhereId = await asset({
      code: "IT-FCR-ELSE", nameAr: "طابعة في غير مكانها", cost: "2000", opening: "500",
      location: "مكتب 1", custodian: "سعد",
    });
    const missingId = await asset({
      code: "IT-FCR-MISS", nameAr: "شاشة مفقودة", cost: "3000", opening: "1000",
      location: "مكتب 2",
    });
    const pendingId = await asset({
      code: "IT-FCR-PEND", nameAr: "مكيف لم يُمسح", cost: "500", opening: "0",
      location: "مكتب 2",
    });

    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: "IT-FCR-2070",
        startDate: new Date("2070-01-01T00:00:00.000Z"),
        endDate: new Date("2070-12-31T00:00:00.000Z"),
        periods: {
          create: [{
            periodNumber: 1,
            name: "2070",
            startDate: new Date("2070-01-01T00:00:00.000Z"),
            endDate: new Date("2070-12-31T00:00:00.000Z"),
          }],
        },
      },
      include: { periods: true },
    });
    const depreciation = async (month: string, amount: string) => {
      const document = await prisma!.accountingDocument.create({
        data: {
          companyId,
          fiscalPeriodId: year.periods[0]!.id,
          branchId,
          documentType: "FIXED_ASSET_DEPRECIATION",
          documentNumber: `IT-FCR-DEP-${month}`,
          documentDate: new Date(`${month}-28T00:00:00.000Z`),
          description: "إهلاك تقرير الجرد للاختبار",
          status: "POSTED",
          createdBy: userId,
          postedBy: userId,
          postedAt: new Date(),
        },
      });
      const run = await prisma!.fixedAssetDepreciationRun.create({
        data: {
          companyId,
          accountingDocumentId: document.id,
          depreciationMonth: month,
          assetCount: 1,
          totalAmount: amount,
        },
      });
      await prisma!.fixedAssetDepreciationLine.create({
        data: {
          companyId,
          runId: run.id,
          fixedAssetId: missingId,
          branchId,
          expenseAccountId: await account("5410"),
          accumulatedAccountId: await account("1291"),
          amount,
          accumulatedBefore: "1000",
          remainingMonthsBefore: 11,
        },
      });
    };
    await depreciation("2070-01", "250");
    await depreciation("2070-02", "999");

    const count = await prisma!.fixedAssetCount.create({
      data: {
        companyId,
        branchId,
        code: "IT-FCR-COUNT",
        status: "COMPLETED",
        openedById: userId,
        completedById: userId,
        completedAt: new Date("2070-02-16T00:00:00.000Z"),
        createdAt: new Date("2070-02-15T00:00:00.000Z"),
      },
    });
    countId = count.id;
    await prisma!.fixedAssetCountLine.createMany({
      data: [
        {
          companyId, countId, assetId: foundId, result: "FOUND",
          expectedBranchId: branchId, expectedLocation: "مكتب 1", expectedCustodian: "سعد",
        },
        {
          companyId, countId, assetId: elsewhereId, result: "FOUND_ELSEWHERE",
          expectedBranchId: branchId, expectedLocation: "مكتب 1", expectedCustodian: "سعد",
          observedLocation: "مخزن", observedCustodian: "خالد",
        },
        {
          companyId, countId, assetId: missingId, result: "MISSING",
          expectedBranchId: branchId, expectedLocation: "مكتب 2",
        },
        {
          companyId, countId, assetId: pendingId, result: "PENDING",
          expectedBranchId: branchId, expectedLocation: "مكتب 2",
        },
        {
          companyId, countId, result: "UNREGISTERED",
          unregisteredDescription: "كرسي بلا بطاقة", unregisteredSerial: "IT-FCR-SN",
          observedLocation: "مخزن", note: "وجد قرب الباب",
        },
      ],
    });
    const cancelled = await prisma!.fixedAssetCount.create({
      data: {
        companyId,
        branchId,
        code: "IT-FCR-CXL",
        status: "CANCELLED",
        cancelReason: "أُلغي للاختبار",
        openedById: userId,
        completedById: userId,
        completedAt: new Date("2070-02-17T00:00:00.000Z"),
        createdAt: new Date("2070-02-17T00:00:00.000Z"),
      },
    });
    cancelledCountId = cancelled.id;
    await prisma!.fixedAssetCountLine.create({
      data: {
        companyId, countId: cancelledCountId, assetId: foundId, result: "PENDING",
        expectedBranchId: branchId, expectedLocation: "مكتب 1",
      },
    });
    service = new FixedAssetCountReportService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("reports summary, groups by expected location and net book values as of opening", async () => {
    const report = await service.report(context(), countId);
    expect(report.count).toMatchObject({ code: "IT-FCR-COUNT", status: "COMPLETED" });
    expect(report.asOf).toBe("2070-02-15");
    expect(report.summary).toEqual({
      found: 1, foundElsewhere: 1, missing: 1, unregistered: 1, pending: 1,
    });
    expect(report.groups.map((group) => group.expectedLocation))
      .toEqual(["مكتب 1", "مكتب 2", null]);
    const lines = report.groups.flatMap((group) => group.lines);
    const byCode = new Map(lines.map((line) => [line.asset?.code, line]));
    expect(byCode.get("IT-FCR-MISS")).toMatchObject({
      result: "MISSING",
      netBookValue: "1750.0000",
    });
    expect(byCode.get("IT-FCR-ELSE")).toMatchObject({
      result: "FOUND_ELSEWHERE",
      observedLocation: "مخزن",
      observedCustodian: "خالد",
      netBookValue: "1500.0000",
    });
    expect(byCode.get("IT-FCR-FOUND")).toMatchObject({ netBookValue: "900.0000" });
    const unregistered = lines.find((line) => line.result === "UNREGISTERED")!;
    expect(unregistered).toMatchObject({
      asset: null,
      netBookValue: null,
      observedLocation: "مخزن",
      unregistered: { description: "كرسي بلا بطاقة", serialNumber: "IT-FCR-SN" },
      note: "وجد قرب الباب",
    });
    expect(report.totals).toEqual({
      missingNetBookValue: "1750.0000",
      foundElsewhereNetBookValue: "1500.0000",
    });
  });

  it("reports a cancelled count with its reason", async () => {
    const report = await service.report(context(), cancelledCountId);
    expect(report.count).toMatchObject({ status: "CANCELLED", cancelReason: "أُلغي للاختبار" });
    expect(report.summary.pending).toBe(1);
  });

  it("applies branch scope from the count's branch and refuses a foreign count", async () => {
    await prisma!.userBranchAccess.create({
      data: { companyId, userId, branchId: otherBranchId },
    });
    try {
      await expect(service.report(context(), countId))
        .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    }
    await expect(service.report(context(), 999_999_999n))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
  });
});
