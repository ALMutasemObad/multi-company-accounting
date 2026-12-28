import type { PrismaClient } from "@prisma/client";
import type { ConsolidationRateQueryPort } from "../organizations/consolidation-ports.js";

/**
 * ADR-124: reads the dated rates one company keeps for a foreign currency (units of its base
 * currency per one unit), the same table its own documents take rates from.
 */
export class OrganizationConsolidationRateAdapter implements ConsolidationRateQueryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async closingRate(companyId: bigint, currencyCode: string, on: Date) {
    const row = await this.prisma.companyExchangeRate.findFirst({
      where: { companyId, companyCurrency: { currency: { code: currencyCode } }, rateDate: { lte: on } },
      orderBy: [{ rateDate: "desc" }, { id: "desc" }],
      select: { rate: true, rateDate: true },
    });
    return row ? { rate: row.rate.toFixed(8), rateDate: row.rateDate } : null;
  }

  async averageRate(companyId: bigint, currencyCode: string, from: Date, to: Date) {
    const result = await this.prisma.companyExchangeRate.aggregate({
      where: { companyId, companyCurrency: { currency: { code: currencyCode } }, rateDate: { gte: from, lte: to } },
      _avg: { rate: true },
      _count: { _all: true },
    });
    const count = result._count._all;
    return count > 0 && result._avg.rate != null ? { rate: result._avg.rate.toDecimalPlaces(8).toFixed(8), count } : null;
  }
}
