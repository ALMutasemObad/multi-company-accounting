import { describe, expect, it } from "vitest";
import { fixedAssetMaintenancePayload } from "./FixedAssetMaintenanceSection";

describe("fixed-asset maintenance payload (ADR-065)", () => {
  it("trims text and formats the informational cost as money text", () => {
    expect(fixedAssetMaintenancePayload({ version: 3 }, {
      sentDate: "2026-12-21", expectedReturnDate: "2026-12-28",
      vendorName: " ورشة النور ", description: " إصلاح المحرك ", cost: "750.5",
    })).toEqual({
      version: 3, sentDate: "2026-12-21", expectedReturnDate: "2026-12-28",
      vendorName: "ورشة النور", description: "إصلاح المحرك", cost: "750.5000",
    });
  });

  it("sends empty optional fields as null", () => {
    expect(fixedAssetMaintenancePayload({ version: 0 }, {
      sentDate: "2026-12-21", expectedReturnDate: "",
      vendorName: "ورشة", description: "فحص", cost: "",
    })).toMatchObject({ expectedReturnDate: null, cost: null });
  });
});
