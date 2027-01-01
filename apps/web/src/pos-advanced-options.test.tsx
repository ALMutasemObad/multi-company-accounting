import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
  localizedReferenceName: (row: { nameAr?: string }) => row.nameAr ?? "",
}));
vi.mock("./domain", () => ({ taxReadinessLabel: () => "not-ready" }));
vi.mock("./ui", () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
}));
vi.mock("./ReferenceCombobox", () => ({
  ReferenceCombobox: ({ value, selectedLabel }: { value: string; selectedLabel: string }) =>
    <span data-value={value}>{selectedLabel}</span>,
}));

import { PosAdvancedOptions } from "./PosAdvancedOptions";
import { PosCart } from "./PosCart";
import type { PosDraftLine } from "./pos-experience-cart";
import { posAdvancedPreferenceKey, readPosAdvancedMode, savePosAdvancedMode } from "./pos-experience-preferences";
import { arPos, enPos, hiPos, urPos } from "./i18n/locales/pos";

const configuredLine: PosDraftLine = {
  key: "line-1", inventoryItemId: "1", inventoryItemLabel: "ITM-1 — Water", description: "Water",
  quantity: "2", unitPrice: "10.0000", discountAmount: "5.0000",
  revenueAccountId: "357", revenueAccountLabel: "4100 — Sales revenue",
  taxRateId: "9", taxRateLabel: "VAT (15%)",
  priceSource: "manual", profileVersion: null, profileCurrencyId: null,
};

function stubStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  });
  return values;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("POS advanced options (task 269)", () => {
  it("is folded by default for a new user and remembers the choice per user and company", () => {
    const values = stubStorage();
    expect(readPosAdvancedMode("user-1", "company-1")).toBe("collapsed");

    savePosAdvancedMode("user-1", "company-1", "expanded");
    expect(values.get(posAdvancedPreferenceKey("user-1", "company-1"))).toBe("expanded");
    expect(readPosAdvancedMode("user-1", "company-1")).toBe("expanded");
    // Another cashier on the same browser, and the same cashier in another company, start folded.
    expect(readPosAdvancedMode("user-2", "company-1")).toBe("collapsed");
    expect(readPosAdvancedMode("user-1", "company-2")).toBe("collapsed");

    savePosAdvancedMode("user-1", "company-1", "collapsed");
    expect(readPosAdvancedMode("user-1", "company-1")).toBe("collapsed");
  });

  it("renders the advanced section folded unless the saved choice opens it", () => {
    const folded = renderToStaticMarkup(<PosAdvancedOptions open={false} onToggle={vi.fn()}><p>settings</p></PosAdvancedOptions>);
    expect(folded).toContain('<details class="panel pos-advanced-options">');
    expect(folded).toContain("pos.advancedOptions");
    const open = renderToStaticMarkup(<PosAdvancedOptions open onToggle={vi.fn()}><p>settings</p></PosAdvancedOptions>);
    expect(open).toContain('<details class="panel pos-advanced-options" open="">');
  });

  it("keeps a configured line's account, tax and discount while its details are folded", () => {
    const folded = renderToStaticMarkup(<PosCart lines={[configuredLine]} blocked={false} currencyCode="SAR"
      advancedOpen={false} onChange={vi.fn()} onRemove={vi.fn()} />);
    expect(folded).toContain('<details class="pos-experience-line-details">');
    // The folded summary still names the configured revenue account and tax, and
    // the underlying values remain in the form, so nothing configured is lost.
    expect(folded).toContain("4100 — Sales revenue");
    expect(folded).toContain("VAT (15%)");
    expect(folded).toContain('value="5.0000"');
    expect(folded).toContain("pos.discount 5.0000");
    expect(folded).toContain('data-value="357"');
    expect(folded).toContain('data-value="9"');

    const open = renderToStaticMarkup(<PosCart lines={[configuredLine]} blocked={false} currencyCode="SAR"
      advancedOpen onChange={vi.fn()} onRemove={vi.fn()} />);
    expect(open).toContain('<details class="pos-experience-line-details" open="">');
  });

  it("never folds away a line that still needs its revenue account", () => {
    const incomplete = { ...configuredLine, revenueAccountId: "", revenueAccountLabel: "", taxRateId: "", taxRateLabel: "" };
    const html = renderToStaticMarkup(<PosCart lines={[incomplete]} blocked={false} currencyCode="SAR"
      advancedOpen={false} onChange={vi.fn()} onRemove={vi.fn()} />);
    expect(html).toContain('<details class="pos-experience-line-details" open="">');
  });

  it("has advanced-options copy in Arabic, English, Hindi and Urdu", () => {
    for (const dictionary of [arPos, enPos, hiPos, urPos]) {
      expect(dictionary["pos.advancedOptions"].trim()).not.toBe("");
      expect(dictionary["pos.advancedOptionsHint"].trim()).not.toBe("");
    }
    expect(arPos["pos.advancedOptions"]).toBe("خيارات متقدمة");
  });
});
