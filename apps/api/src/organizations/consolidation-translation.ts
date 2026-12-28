import { Prisma } from "@prisma/client";
import type {
  ConsolidationAccountBalance,
  ConsolidationRatePoint,
  ConsolidationRateQueryPort,
} from "./consolidation-ports.js";

/**
 * ADR-124 current-rate translation. Assets, liabilities and equity use the closing rate: the
 * latest rate dated on or before the statement date. Revenue and expense use an average rate:
 * the simple average of the rates dated within the period (on the balance sheet, within each
 * calendar year up to the statement date), or the closing rate at the period end when none is
 * dated within it. Rates come from one company's table: units of its base currency (the
 * presentation currency) per one unit of the translated company's base currency.
 */
export type AverageRate = {
  dateFrom: Date;
  dateTo: Date;
  rate: Prisma.Decimal;
  /** Rates dated within the period; zero when the closing rate at dateTo stood in. */
  count: number;
  fallbackRateDate: Date | null;
};

export type TranslationRates = {
  closing: { rate: Prisma.Decimal; rateDate: Date };
  /** Keyed by calendar year on the balance sheet, by 0 for the income statement's one period. */
  averages: Map<number, AverageRate>;
};

export type TranslationPlan = { rates: TranslationRates } | { missingRateDate: Date };

export type TranslationPeriod =
  | { statement: "FINANCIAL_POSITION"; asOf: Date }
  | { statement: "INCOME_STATEMENT"; dateFrom: Date; dateTo: Date };

const PERIOD = 0;
const yearStart = (year: number) => new Date(Date.UTC(year, 0, 1));
const yearEnd = (year: number) => new Date(Date.UTC(year, 11, 31));
const point = (value: ConsolidationRatePoint) => ({ rate: new Prisma.Decimal(value.rate), rateDate: value.rateDate });
const incomeClass = (balance: ConsolidationAccountBalance) => balance.accountClass === "REVENUE" || balance.accountClass === "EXPENSE";

/** Finds every rate a company's balances need, or the first date for which the rate company has none. */
export async function planTranslation(
  port: ConsolidationRateQueryPort,
  rateCompanyId: bigint,
  currencyCode: string,
  period: TranslationPeriod,
  balances: readonly ConsolidationAccountBalance[],
): Promise<TranslationPlan> {
  const statementDate = period.statement === "FINANCIAL_POSITION" ? period.asOf : period.dateTo;
  const closing = await port.closingRate(rateCompanyId, currencyCode, statementDate);
  if (!closing) return { missingRateDate: statementDate };
  const average = async (from: Date, to: Date): Promise<AverageRate | Date> => {
    const recorded = await port.averageRate(rateCompanyId, currencyCode, from, to);
    if (recorded) return { dateFrom: from, dateTo: to, rate: new Prisma.Decimal(recorded.rate), count: recorded.count, fallbackRateDate: null };
    const fallback = to.getTime() === statementDate.getTime() ? closing : await port.closingRate(rateCompanyId, currencyCode, to);
    if (!fallback) return to;
    return { dateFrom: from, dateTo: to, rate: new Prisma.Decimal(fallback.rate), count: 0, fallbackRateDate: fallback.rateDate };
  };
  const averages = new Map<number, AverageRate>();
  if (period.statement === "INCOME_STATEMENT") {
    const value = await average(period.dateFrom, period.dateTo);
    if (value instanceof Date) return { missingRateDate: value };
    averages.set(PERIOD, value);
  } else {
    const years = [...new Set(balances.filter(incomeClass).map(({ year }) => year ?? period.asOf.getUTCFullYear()))].sort((a, b) => a - b);
    for (const year of years) {
      const end = yearEnd(year) < period.asOf ? yearEnd(year) : period.asOf;
      const value = await average(yearStart(year), end);
      if (value instanceof Date) return { missingRateDate: value };
      averages.set(year, value);
    }
  }
  return { rates: { closing: point(closing), averages } };
}

/** The rate one balance row is translated at. */
export function rateFor(rates: TranslationRates, balance: ConsolidationAccountBalance, statement: TranslationPeriod["statement"]) {
  if (!incomeClass(balance)) return rates.closing.rate;
  const key = statement === "INCOME_STATEMENT" ? PERIOD : balance.year;
  const average = key == null ? undefined : rates.averages.get(key);
  if (!average) throw new Error(`ADR-124: no average rate planned for ${balance.code} ${String(balance.year)}`);
  return average.rate;
}
