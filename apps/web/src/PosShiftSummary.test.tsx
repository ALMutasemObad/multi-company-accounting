import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import { PosShiftSummaryTable, type PosShiftSummaryResult } from "./PosShiftSummary";

const state = vi.hoisted(() => ({ locale: "ar" as Locale }));
vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({ locale: state.locale, dir: localeDetails[state.locale].dir, intlLocale: localeDetails[state.locale].intl, t: createTranslator(state.locale) }),
}));
beforeAll(async () => { for (const locale of ["ar", "en", "hi", "ur"] as const) await loadLocale(locale); });

const reference = (id: string, name: string) => ({ id, code: `C-${id}`, nameAr: name, nameEn: name });
const figures = { shiftsCount: 2, salesCount: 5, salesTotal: "150.0000", returnsCount: 1, refundsTotal: "20.0000", netTotal: "130.0000", variance: "-3.0000" };
const result: PosShiftSummaryResult = { from: "2026-12-01", to: "2026-12-22", total: { ...figures, netTotal: "131.5000" }, data: [
  { ...figures, branch: reference("1", "Riyadh"), terminal: reference("2", "Front till"), cashBankAccount: reference("3", "Drawer one") },
  { ...figures, branch: null, terminal: null, cashBankAccount: reference("4", "Shared drawer") },
] };

describe("POS shift summary (ADR-108)", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("shows server figures and names in %s", (locale) => {
    state.locale = locale;
    const html = renderToStaticMarkup(<PosShiftSummaryTable result={result} />);
    for (const value of ["Riyadh", "Front till", "Drawer one", "Shared drawer", "150.0000", "131.5000", "-3.0000"]) expect(html).toContain(value);
    expect(html).not.toMatch(/posS(?:ummary|hift)\.|posTerminal\./u);
  });
});
