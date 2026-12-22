import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import type { PosShift } from "./PosShiftPanel";
import { posShiftPrintCss, PosShiftPrintSheet, PosShiftReport } from "./PosShiftReport";

const state = vi.hoisted(() => ({ locale: "ar" as Locale }));
vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({ locale: state.locale, dir: localeDetails[state.locale].dir, intlLocale: localeDetails[state.locale].intl, t: createTranslator(state.locale) }),
}));
beforeAll(async () => { for (const locale of ["ar", "en", "hi", "ur"] as const) await loadLocale(locale); });

const closed: PosShift = {
  id: "7", status: "CLOSED", cashBankAccount: { id: "3", code: "CB-000003", nameAr: "صندوق المحل", nameEn: "Shop drawer" },
  terminal: { id: "4", code: "POS-000004", nameAr: "كاشير ٤", nameEn: "Till 4" },
  openedBy: { id: "2", displayName: "Cashier One" }, openedAt: "2026-12-22T06:00:00.000Z", openingFloat: "100.0000",
  closedBy: { id: "1", displayName: "Supervisor Two" }, closedAt: "2026-12-22T14:00:00.000Z",
  salesCount: 4, salesTotal: "250.0000", returnsCount: 1, refundsTotal: "25.0000", expectedCash: "325.0000",
  countedCash: "320.0000", variance: "-5.0000", closingNote: "Cashier left",
  varianceJournal: { documentId: "9", documentNumber: "JV-9", documentDate: "2026-12-22", status: "POSTED" },
};

describe("POS shift Z report (ADR-105)", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("prints frozen figures and both people in %s", (locale) => {
    state.locale = locale;
    const html = renderToStaticMarkup(<PosShiftPrintSheet shift={closed} companyName="Shop & Co" />);
    for (const value of ["Cashier One", "Supervisor Two", "Shop &amp; Co", "CB-000003", "POS-000004", "325.0000", "320.0000", "-5.0000", "Cashier left", "JV-9"]) expect(html).toContain(value);
    expect(html).toContain(`dir="${localeDetails[locale].dir}"`);
    expect(html).not.toContain("posShift.");
  });

  it("omits closing facts while the shift is open", () => {
    state.locale = "en";
    const html = renderToStaticMarkup(<PosShiftReport shift={{ ...closed, status: "OPEN", closedBy: null, closedAt: null, countedCash: null, variance: null, closingNote: null, varianceJournal: null }} />);
    expect(html).not.toContain("Supervisor Two");
    expect(html).not.toContain("Counted cash");
  });

  it("hides the rest of the page only when printing", () => {
    expect(posShiftPrintCss).toMatch(/^\s*\.pos-shift-print \{ display: none; \}/u);
    expect(posShiftPrintCss).toContain("body > *:not(.pos-shift-print) { display: none !important; }");
  });
});
