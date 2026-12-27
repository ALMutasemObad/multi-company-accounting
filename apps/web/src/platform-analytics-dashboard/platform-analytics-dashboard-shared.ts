import { activeIntlLocale, type TranslationKey } from "../i18n";
import type { PlatformAnalyticsComparison, PlatformAnalyticsDashboard } from "../types";
import { formatCurrencyDecimal } from "../decimal-format";

export type CompanyTarget = { id: string; name: string };
export type RangePreset = "7D" | "30D" | "90D" | "YTD" | "CUSTOM";
export type AppliedFilters = { from: string; to: string; comparison: PlatformAnalyticsComparison; companyId: string };

export const dayMilliseconds = 86_400_000;
export const isoDate = (value = new Date()) => value.toISOString().slice(0, 10);
export const todayUtc = () => new Date(`${isoDate()}T00:00:00.000Z`);
export const addDays = (value: Date, days: number) => new Date(value.getTime() + days * dayMilliseconds);

export function presetRange(preset: Exclude<RangePreset, "CUSTOM">) {
  const today = todayUtc();
  if (preset === "YTD") return { from: `${today.getUTCFullYear()}-01-01`, to: isoDate(today) };
  const days = preset === "7D" ? 7 : preset === "30D" ? 30 : 90;
  return { from: isoDate(addDays(today, -(days - 1))), to: isoDate(today) };
}

export const moduleLabels: Record<PlatformAnalyticsDashboard["modules"][number]["code"], TranslationKey> = {
  SALES: "nav.sales", PURCHASES: "nav.purchases", TREASURY: "nav.treasury", POS: "nav.pos",
  INVENTORY: "nav.inventory", PROJECTS: "nav.professionalProjects", HR: "nav.humanResources",
  APPROVALS: "nav.approvals", IMPORTS: "nav.imports",
};

export function formatMoney(value: string, currency: string) {
  return formatCurrencyDecimal(value, currency, activeIntlLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    currencyDisplay: "symbol",
  });
}

export function formatDateRange(from: string, to: string) {
  const formatter = new Intl.DateTimeFormat(activeIntlLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const start = formatter.format(new Date(`${from}T00:00:00.000Z`));
  const end = formatter.format(new Date(`${to}T00:00:00.000Z`));
  return from === to ? start : `${start} – ${end}`;
}

export function shortDate(value: string) {
  return new Intl.DateTimeFormat(activeIntlLocale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${value}T00:00:00.000Z`));
}
