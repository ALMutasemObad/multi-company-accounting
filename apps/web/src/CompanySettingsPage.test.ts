import { describe, expect, it } from "vitest";
import { formatExchangeRateForDisplay, keepCurrencyDraft } from "./CompanySettingsPage";

describe("formatExchangeRateForDisplay", () => {
  it("trims stored trailing zeros to a readable rate", () => {
    expect(formatExchangeRateForDisplay("3.75000000")).toBe("3.75");
    expect(formatExchangeRateForDisplay("1.25000000")).toBe("1.25");
    expect(formatExchangeRateForDisplay("1.00000000")).toBe("1.00");
  });

  it("keeps every significant digit", () => {
    expect(formatExchangeRateForDisplay("0.26660000")).toBe("0.2666");
    expect(formatExchangeRateForDisplay("3.12345678")).toBe("3.12345678");
    expect(formatExchangeRateForDisplay("0.00000001")).toBe("0.00000001");
  });

  it("leaves non-decimal values untouched", () => {
    expect(formatExchangeRateForDisplay("—")).toBe("—");
    expect(formatExchangeRateForDisplay("3")).toBe("3");
  });
});

// #572: creating a currency or saving a rate reloads the list; unsaved ticks survive.
describe("keepCurrencyDraft", () => {
  it("keeps unsaved ticks and adds a currency the server just enabled", () => {
    const known = new Set(["SAR", "USD", "EUR", "XYE"]);
    expect(keepCurrencyDraft(["SAR", "USD"], ["SAR", "XYE"], ["SAR"], known).sort()).toEqual(["SAR", "USD", "XYE"]);
  });
  it("keeps an unsaved untick and drops ids the server no longer lists", () => {
    expect(keepCurrencyDraft(["SAR", "GONE"], ["SAR", "EUR"], ["SAR", "EUR"], new Set(["SAR", "EUR"]))).toEqual(["SAR"]);
  });
  it("does not turn back on a currency another admin disabled meanwhile", () => {
    // Saved SAR, USD, EUR; someone else disables EUR; this user only ticked GBP.
    expect(keepCurrencyDraft(["SAR", "USD", "EUR", "GBP"], ["SAR", "USD"], ["SAR", "USD", "EUR"], new Set(["SAR", "USD", "EUR", "GBP"]))).toEqual(["SAR", "USD", "GBP"]);
  });
});
