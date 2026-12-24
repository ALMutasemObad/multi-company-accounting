import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import { ActionDialog, documentCommandDialog, validateActionDialog } from "./ActionDialog";

const state = vi.hoisted(() => ({ locale: "ar" as Locale }));
vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({ locale: state.locale, dir: localeDetails[state.locale].dir, intlLocale: localeDetails[state.locale].intl, t: createTranslator(state.locale) }),
}));
beforeAll(async () => { for (const locale of ["ar", "en", "hi", "ur"] as const) await loadLocale(locale); });

describe("action dialog (ADR-131)", () => {
  it("asks no reason or date before posting", () => {
    const options = documentCommandDialog(createTranslator("en"), "post", "SI-7", "2026-12-23");
    expect(options).toMatchObject({ title: "Post document SI-7", confirmLabel: "Post", danger: false });
    expect(options.reason).toBeUndefined();
    expect(options.date).toBeUndefined();
    expect(validateActionDialog(options, { reason: "", date: "" })).toBeNull();
  });

  it("asks a reason before cancelling and refuses a short one with a message", () => {
    const options = documentCommandDialog(createTranslator("en"), "cancel", "SI-7", "2026-12-23");
    expect(options.danger).toBe(true);
    expect(options.date).toBeUndefined();
    expect(validateActionDialog(options, { reason: "  ab ", date: "" })).toEqual({ field: "reason", minLength: 3 });
    expect(validateActionDialog(options, { reason: "typo", date: "" })).toBeNull();
  });

  it("asks a reason and a reversal date that starts on the company's today", () => {
    const options = documentCommandDialog(createTranslator("en"), "reverse", "PV-3", "2026-12-23");
    expect(options.date).toEqual({ label: "Reversal date", initial: "2026-12-23" });
    expect(validateActionDialog(options, { reason: "wrong supplier", date: "" })).toEqual({ field: "date" });
    expect(validateActionDialog(options, { reason: "wrong supplier", date: "2026-12-23" })).toBeNull();
  });

  it.each(["ar", "en", "hi", "ur"] as const)("has every question translated in %s", (locale) => {
    const t = createTranslator(locale);
    for (const operation of ["post", "cancel", "reverse"] as const) {
      const options = documentCommandDialog(t, operation, "X-1", "2026-12-23");
      for (const text of [options.title, options.message, options.confirmLabel]) expect(text).not.toMatch(/actionDialog\./u);
      expect(options.title).toContain("X-1");
    }
    for (const key of ["actionDialog.back", "actionDialog.reason", "actionDialog.dateRequired"] as const) expect(t(key)).not.toBe(key);
  });

  it("renders the form in the interface language with distinct back and confirm buttons", () => {
    state.locale = "ar";
    const t = createTranslator("ar");
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("document", { activeElement: null });
    const html = renderToStaticMarkup(<ActionDialog options={documentCommandDialog(t, "cancel", "SI-7", "2026-12-23")} onDone={() => undefined} />);
    expect(html).toContain("إلغاء المستند SI-7");
    expect(html).toContain("رجوع");
    expect(html).toContain("<textarea");
    expect(html).not.toContain('type="date"');
    vi.unstubAllGlobals();
  });

  it("starts the reason field from the initial value when one is given", () => {
    state.locale = "en";
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("document", { activeElement: null });
    const html = renderToStaticMarkup(<ActionDialog options={{ title: "Duplicate card", message: "A new card is created.", confirmLabel: "Duplicate", reason: { label: "Card name", minLength: 1, initial: "Card — copy" } }} onDone={() => undefined} />);
    expect(html).toContain("Card — copy");
    vi.unstubAllGlobals();
  });
});
