import { describe, expect, it } from "vitest";
import { costingCopy } from "../i18n/locales/costing";
import { emptyForm, formToRequest, newLine } from "./costing-form";
import { costingCsv, costingTemplate, layerSubtotals, round2, validateForm } from "./costing-ux";

describe("costing calculator UX helpers", () => {
  it("rounds headline display to two places, half up, keeping detail exact", () => {
    expect(["74.8917", "1.005", "1.004", "10", "-2.345", "0.001"].map(round2))
      .toEqual(["74.89", "1.01", "1.00", "10.00", "-2.35", "0.00"]);
  });

  it("estimates live layer subtotals while typing, incomplete rows as zero", () => {
    const form = emptyForm("unit");
    form.outputQuantity = "100";
    form.lines = [
      { ...newLine("COMPONENT"), quantity: "2", unitCost: "10", scrapPercent: "20" },
      { ...newLine("LABOR"), quantity: "0.5", unitCost: "20" },
      { ...newLine("BATCH_FIXED"), layer: "PRODUCTION", amount: "1000" },
      { ...newLine("PERCENT_OF_DIRECT"), percent: "10" },
      { ...newLine("COMPONENT"), unitCost: "" },
    ];
    const subtotals = layerSubtotals(form);
    // material 2/(1-0.2)*10 = 25, labor 10 => direct 35; batch 10; percent 3.5.
    expect(subtotals.DIRECT).toBe("35");
    expect(subtotals.PRODUCTION).toBe("10");
    expect(subtotals.FULL).toBe("3.5");
    expect(subtotals.cumulative.FULL).toBe("48.5");
  });

  it("validates scrap, margin, negatives and batch quantity at the field", () => {
    const form = emptyForm("unit");
    form.outputQuantity = "0";
    form.pricingPercent = "100";
    const scrap = { ...newLine("COMPONENT"), unitCost: "10", scrapPercent: "100" };
    const negative = { ...newLine("LABOR"), quantity: "-1", unitCost: "10" };
    form.lines = [scrap, negative];
    const errors = validateForm(form);
    expect(errors.outputQuantity).toBe("OUTPUT_POSITIVE");
    expect(errors.pricingPercent).toBe("MARGIN_100");
    expect(errors[scrap.key]).toBe("SCRAP_100");
    expect(errors[negative.key]).toBe("NEGATIVE");
    form.pricingMethod = "MARKUP_ON_COST";
    expect(validateForm(form).pricingPercent).toBeUndefined();
  });

  it("templates build a valid request the user can edit", () => {
    const labels = { material: "م", labor: "ع", setup: "ت", overhead: "غ", tools: "أ", admin: "إ", marketing: "تس" };
    for (const kind of ["PRODUCT", "SERVICE"] as const) {
      const form = costingTemplate(kind, "وحدة", labels);
      expect(form.objectKind).toBe(kind);
      expect(formToRequest(form, (k) => k)).not.toBeNull();
      expect(validateForm(form)).toEqual({});
    }
  });

  it("exports an Excel-ready CSV with detail and layer totals", () => {
    const csv = costingCsv(costingCopy.ar as unknown as Record<string, string>, {
      lines: [{ label: "مادة, خام", kind: "COMPONENT", layer: "DIRECT", amountPerOutput: "25.0000", totalAmount: "2500.0000" }],
      layers: { directPerOutput: "35.0000", productionOrDeliveryPerOutput: "45.0000", fullPerOutput: "48.5000", commercialPerOutput: null },
      pricing: { priceExTaxPerOutput: "64.6667", priceIncTaxPerOutput: "74.3667" },
    }, "SAR");
    expect(csv).toContain('"مادة, خام","مواد","مباشرة","25.0000","2500.0000"');
    expect(csv).toContain('"التكلفة الكاملة","","","48.5000",""');
    expect(csv).toContain('"64.6667"');
  });

  it("estimates a cost pool line from its driver rate", () => {
    const form = emptyForm("unit");
    form.outputQuantity = "100";
    form.lines = [
      { ...newLine("COMPONENT"), quantity: "1", unitCost: "10" },
      { ...newLine("POOL_ALLOCATION"), poolAmount: "6000", totalDriverQuantity: "1000", driverQuantityPerOutput: "2" },
    ];
    const subtotals = layerSubtotals(form);
    expect(subtotals.PRODUCTION).toBe("12");
    expect(subtotals.cumulative.PRODUCTION).toBe("22");
  });
});
