import { describe, expect, it } from "vitest";
import {
  daysRemaining,
  expiryRowsFor,
  expiryWindow,
  fixedAssetExpiriesXlsx,
  type FixedAssetExpiriesReport,
} from "../src/fixed-assets/fixed-asset-expiries-service.js";
import { coverData } from "../src/fixed-assets/fixed-asset-service.js";

// ADR-103: warranty and insurance cover on the card, and the expiries window.
describe("fixed-asset warranty and insurance expiries", () => {
  it("runs the window from today to today plus withinDays, inclusive", () => {
    expect(expiryWindow("2026-12-21", 60, false)).toEqual({ from: "2026-12-21", to: "2027-02-19" });
    expect(expiryWindow("2026-12-21", 0, false)).toEqual({ from: "2026-12-21", to: "2026-12-21" });
    expect(expiryWindow("2026-12-21", 365, false)).toEqual({ from: "2026-12-21", to: "2027-12-21" });
    expect(expiryWindow("2028-02-28", 1, false)).toEqual({ from: "2028-02-28", to: "2028-02-29" });
  });

  it("opens the window's start when expired cover is included", () => {
    expect(expiryWindow("2026-12-21", 60, true)).toEqual({ from: null, to: "2027-02-19" });
  });

  it("counts whole days remaining, negative once ended", () => {
    expect(daysRemaining("2026-12-21", "2026-12-21")).toBe(0);
    expect(daysRemaining("2026-12-21", "2027-01-20")).toBe(30);
    expect(daysRemaining("2026-12-21", "2026-12-01")).toBe(-20);
    expect(daysRemaining("2028-02-28", "2028-03-01")).toBe(2);
  });

  const card = {
    warrantyEndDate: new Date("2027-01-10T00:00:00.000Z"),
    insurerName: "شركة التأمين",
    insurancePolicyNumber: "POL-1",
    insuranceEndDate: new Date("2026-12-31T00:00:00.000Z"),
  };

  it("gives one row per ending cover, soonest first, policy fields on insurance only", () => {
    const rows = expiryRowsFor(card, "2026-12-21", expiryWindow("2026-12-21", 60, false));
    expect(rows).toEqual([
      {
        kind: "INSURANCE",
        endDate: "2026-12-31",
        daysRemaining: 10,
        insurerName: "شركة التأمين",
        insurancePolicyNumber: "POL-1",
      },
      {
        kind: "WARRANTY",
        endDate: "2027-01-10",
        daysRemaining: 20,
        insurerName: null,
        insurancePolicyNumber: null,
      },
    ]);
  });

  it("keeps cover ending today and on the last window day, drops the day after", () => {
    const window = expiryWindow("2026-12-21", 10, false);
    const on = (date: string) => expiryRowsFor(
      { warrantyEndDate: new Date(`${date}T00:00:00.000Z`), insurerName: null, insurancePolicyNumber: null, insuranceEndDate: null },
      "2026-12-21",
      window,
    );
    expect(on("2026-12-21")).toHaveLength(1);
    expect(on("2026-12-31")).toHaveLength(1);
    expect(on("2027-01-01")).toHaveLength(0);
    expect(on("2026-12-20")).toHaveLength(0);
  });

  it("shows already-ended cover only when expired rows are included", () => {
    const ended = { ...card, warrantyEndDate: new Date("2026-01-01T00:00:00.000Z"), insuranceEndDate: null };
    expect(expiryRowsFor(ended, "2026-12-21", expiryWindow("2026-12-21", 60, false))).toEqual([]);
    expect(expiryRowsFor(ended, "2026-12-21", expiryWindow("2026-12-21", 60, true)))
      .toMatchObject([{ kind: "WARRANTY", endDate: "2026-01-01", daysRemaining: -354 }]);
  });

  it("gives no rows for a card without cover dates, even with an insurer typed", () => {
    const bare = { warrantyEndDate: null, insurerName: "شركة التأمين", insurancePolicyNumber: "POL-1", insuranceEndDate: null };
    expect(expiryRowsFor(bare, "2026-12-21", expiryWindow("2026-12-21", 365, true))).toEqual([]);
  });

  it("writes cover fields on create and update, undefined keeping the stored value", () => {
    expect(coverData({})).toEqual({});
    expect(coverData({
      warrantyEndDate: "2027-01-10",
      insurerName: "  شركة التأمين ",
      insurancePolicyNumber: " POL-1 ",
      insuranceEndDate: "2026-12-31",
    })).toEqual({
      warrantyEndDate: new Date("2027-01-10T00:00:00.000Z"),
      insurerName: "شركة التأمين",
      insurancePolicyNumber: "POL-1",
      insuranceEndDate: new Date("2026-12-31T00:00:00.000Z"),
    });
    expect(coverData({ warrantyEndDate: null, insurerName: " ", insurancePolicyNumber: null, insuranceEndDate: null }))
      .toEqual({ warrantyEndDate: null, insurerName: null, insurancePolicyNumber: null, insuranceEndDate: null });
  });

  it("exports an xlsx workbook", () => {
    const report: FixedAssetExpiriesReport = {
      asOf: "2026-12-21",
      withinDays: 60,
      includeExpired: false,
      generatedAt: "2026-12-21T00:00:00.000Z",
      rows: [{
        id: "1",
        code: "FA-000001",
        nameAr: "خادم",
        nameEn: null,
        branch: { id: "1", code: "HQ", nameAr: "الرئيسي", nameEn: null },
        category: { id: "2", code: "FAC-000001", nameAr: "أجهزة", nameEn: null },
        status: "IN_USE",
        kind: "INSURANCE",
        endDate: "2026-12-31",
        daysRemaining: 10,
        insurerName: "شركة التأمين",
        insurancePolicyNumber: "POL-1",
      }],
      totals: { rowCount: 1, warrantyCount: 0, insuranceCount: 1, expiredCount: 0 },
    };
    const workbook = fixedAssetExpiriesXlsx(report);
    expect(workbook.subarray(0, 2).toString()).toBe("PK");
    expect(workbook.length).toBeGreaterThan(1_000);
  });
});
