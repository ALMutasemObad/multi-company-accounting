import { activeIntlLocale } from "../i18n";
import { type PosSaleContext } from "../PosOperatingContext";
import { applyPosSellingProfile, type PosDraftLine } from "../pos-experience-cart";
import { type PosCatalogItem } from "../pos-experience-catalog";
import { posDecimal } from "../pos-experience-money";

export type Notice = (message: string, tone?: "success" | "error") => void;
export const normalizePosRate = (value: string) => posDecimal(value, 8, 11) ?? value.trim();
export const hasPosContext = (value: PosSaleContext) => Boolean(value.periodId && value.currencyId && value.customerId && value.warehouseId
  && value.cashAccountId && value.paymentMethod && value.description.trim() && value.documentDate && value.exchangeRate);

export function today(timezone: string) {
  const parts = new Intl.DateTimeFormat(activeIntlLocale(), { timeZone: timezone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return ["year", "month", "day"].map((key) => parts.find((part) => part.type === key)?.value).join("-");
}

export function reapplyPosProfilesForCurrency(lines: readonly PosDraftLine[], profiles: ReadonlyMap<string, PosCatalogItem>, currencyId: string) {
  return lines.map((line) => {
    const cleared = { ...line, unitPrice: "", revenueAccountId: "", revenueAccountLabel: "", taxRateId: "", taxRateLabel: "",
      profileVersion: null, profileCurrencyId: null };
    const profile = profiles.get(line.key);
    return profile ? applyPosSellingProfile(cleared, profile, currencyId) : { ...cleared, priceSource: "currency-mismatch" as const };
  });
}
