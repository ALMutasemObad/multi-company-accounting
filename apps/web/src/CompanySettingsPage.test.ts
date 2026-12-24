import { describe, expect, it } from "vitest";
import { formatExchangeRateForDisplay } from "./CompanySettingsPage";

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
