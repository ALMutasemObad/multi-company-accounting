import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import { PosCashTender } from "./PosCashTender";
import { posAmountRemaining, posChangeDue, posQuickCashAmounts } from "./pos-experience-money";

const state = vi.hoisted(() => ({ locale: "ar" as Locale }));
vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({ locale: state.locale, dir: localeDetails[state.locale].dir, intlLocale: localeDetails[state.locale].intl, t: createTranslator(state.locale) }),
}));
beforeAll(async () => { for (const locale of ["ar", "en", "hi", "ur"] as const) await loadLocale(locale); });

describe("POS quick cash suggestions (task 273)", () => {
  it("suggests the exact amount then the nearest covering 10/50/100/500", () => {
    expect(posQuickCashAmounts("47.3500")).toEqual(["47.3500", "50.0000", "100.0000", "500.0000"]);
    expect(posQuickCashAmounts("123.4567")).toEqual(["123.4567", "130.0000", "150.0000", "200.0000", "500.0000"]);
    expect(posQuickCashAmounts("9.9900")).toEqual(["9.9900", "10.0000", "50.0000", "100.0000", "500.0000"]);
    expect(posQuickCashAmounts("501.0000")).toEqual(["501.0000", "510.0000", "550.0000", "600.0000", "1000.0000"]);
  });

  it("collapses duplicates and never rounds the exact amount", () => {
    expect(posQuickCashAmounts("50.0000")).toEqual(["50.0000", "100.0000", "500.0000"]);
    expect(posQuickCashAmounts("500.0000")).toEqual(["500.0000"]);
    expect(posQuickCashAmounts("0.0001")).toEqual(["0.0001", "10.0000", "50.0000", "100.0000", "500.0000"]);
  });

  it("stays exact for very large totals and rejects empty or invalid ones", () => {
    expect(posQuickCashAmounts("900719925474099.1234")).toEqual([
      "900719925474099.1234", "900719925474100.0000", "900719925474500.0000",
    ]);
    expect(posQuickCashAmounts(null)).toEqual([]);
    expect(posQuickCashAmounts("0.0000")).toEqual([]);
    expect(posQuickCashAmounts("")).toEqual([]);
    expect(posQuickCashAmounts("1e2")).toEqual([]);
    expect(posQuickCashAmounts("-5")).toEqual([]);
  });

  it("computes change and the amount still owed exactly", () => {
    expect(posChangeDue("47.3500", "50")).toBe("2.6500");
    expect(posChangeDue("47.3500", "47.35")).toBe("0.0000");
    expect(posChangeDue("47.3500", "40")).toBeNull();
    expect(posChangeDue("47.3500", "")).toBeNull();
    expect(posChangeDue(null, "50")).toBeNull();
    expect(posAmountRemaining("47.3500", "40")).toBe("7.3500");
    expect(posAmountRemaining("47.3500", "50")).toBeNull();
    expect(posAmountRemaining("47.3500", "abc")).toBeNull();
  });
});

describe("POS cash tender panel (task 273)", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("shows quick amounts and large change in %s", (locale) => {
    state.locale = locale;
    const t = createTranslator(locale);
    const html = renderToStaticMarkup(
      <PosCashTender total="47.3500" currencyCode="SAR" blocked={false} tendered="100" onTenderedChange={() => undefined} />,
    );
    expect(html).toContain(t("pos.cashTender"));
    expect(html).toContain(t("pos.exactAmount"));
    expect(html).toContain(t("pos.tenderedAmount"));
    expect(html).toContain(t("pos.changeDue"));
    expect(html).toContain(t("pos.quickCashNote"));
    for (const amount of ["47.35", "50.00", "100.00", "500.00"]) expect(html).toContain(amount);
    expect(html).toContain("52.65");
    expect(html).toContain("pos-cash-tender-change");
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain("pos.cashTender");
    expect(html).not.toContain("pos.changeDue");
  });

  it("shows the amount still owed instead of change when underpaid", () => {
    state.locale = "en";
    const html = renderToStaticMarkup(
      <PosCashTender total="47.3500" currencyCode="SAR" blocked={false} tendered="40" onTenderedChange={() => undefined} />,
    );
    expect(html).toContain("Still owed by customer");
    expect(html).toContain("7.35");
    expect(html).not.toContain("pos-cash-tender-change");
  });

  it("renders nothing without a positive total and disables while blocked", () => {
    state.locale = "en";
    expect(renderToStaticMarkup(
      <PosCashTender total={null} currencyCode="SAR" blocked={false} tendered="" onTenderedChange={() => undefined} />,
    )).toBe("");
    const html = renderToStaticMarkup(
      <PosCashTender total="47.3500" currencyCode="SAR" blocked tendered="" onTenderedChange={() => undefined} />,
    );
    expect(html).toContain("disabled");
    expect(html).toContain("Change for customer");
  });
});
