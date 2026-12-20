import { describe, expect, it } from "vitest";
import { costingCopy } from "../i18n/locales/costing";
import { emptyForm, formToRequest, newLine, percentToRate, pricingBasisExcludesHigherLayer, rateToPercent, requestToForm } from "./costing-form";

const label = (kind: string) => kind;

describe("costing calculator form (ADR-061)", () => {
  it("converts percentages to rates and back without floating point", () => {
    expect(["20", "5.5", "150", "100", "0", "0.5"].map(percentToRate)).toEqual(["0.2", "0.055", "1.5", "1", "0", "0.005"]);
    expect(percentToRate("-3")).toBeNull();
    expect(percentToRate("abc")).toBeNull();
    expect(["0.2", "0.055", "1", "0.21894737"].map(rateToPercent)).toEqual(["20", "5.5", "100", "21.894737"]);
  });

  it("builds a request with behavior, layer and percent rates set for each kind", () => {
    const form = emptyForm("وحدة");
    form.outputQuantity = "100";
    form.lines = [
      { ...newLine("COMPONENT"), label: "مادة", unitCost: "10", scrapPercent: "5" },
      { ...newLine("BATCH_FIXED"), amount: "1000" },
      { ...newLine("PERCENT_OF_DIRECT"), percent: "20" },
      { ...newLine("PERCENT_OF_LAYER"), layer: "COMMERCIAL", baseLayer: "FULL", percent: "10" },
    ];
    const request = formToRequest(form, label)!;
    expect(request.lines).toEqual([
      expect.objectContaining({ clientLineId: "L1", kind: "COMPONENT", behavior: "VARIABLE", layer: "DIRECT", traceability: "DIRECT", quantityPerOutput: "1", unitCost: "10", scrapRate: "0.05" }),
      expect.objectContaining({ kind: "BATCH_FIXED", behavior: "FIXED", batchAmount: "1000", label: "BATCH_FIXED" }),
      expect.objectContaining({ kind: "PERCENT_OF_DIRECT", behavior: "VARIABLE", layer: "FULL", traceability: "INDIRECT", percentageOfDirectRate: "0.2" }),
      expect.objectContaining({ kind: "PERCENT_OF_LAYER", layer: "COMMERCIAL", baseLayer: "FULL", percentageOfLayerRate: "0.1" }),
    ]);
    expect(request.pricing).toEqual({ method: "GROSS_MARGIN_ON_PRICE", rate: "0.25", taxRate: "0.15" });
    expect(request.breakEven).toEqual({});
  });

  it("omits the pricing basis when automatic and sends an explicit one", () => {
    const form = emptyForm("unit");
    form.lines = [
      { ...newLine("COMPONENT"), unitCost: "10" },
      { ...newLine("PERCENT_OF_LAYER"), layer: "COMMERCIAL", baseLayer: "FULL", percent: "4" },
    ];
    expect(formToRequest(form, label)!.pricing).not.toHaveProperty("basisLayer");
    expect(pricingBasisExcludesHigherLayer(form)).toBe(false);

    form.pricingBasis = "COMMERCIAL";
    expect(formToRequest(form, label)!.pricing).toMatchObject({ basisLayer: "COMMERCIAL" });
    expect(pricingBasisExcludesHigherLayer(form)).toBe(false);
    expect(requestToForm(formToRequest(form, label)!).pricingBasis).toBe("COMMERCIAL");

    form.pricingBasis = "FULL";
    expect(formToRequest(form, label)!.pricing).toMatchObject({ basisLayer: "FULL" });
    expect(pricingBasisExcludesHigherLayer(form)).toBe(true);
    expect(requestToForm(formToRequest(form, label)!).pricingBasis).toBe("FULL");
  });

  it("refuses a request with a missing or malformed number", () => {
    const form = emptyForm("وحدة");
    expect(formToRequest(form, label)).toBeNull();
    form.lines = [{ ...newLine("COMPONENT"), unitCost: "1,5" }];
    expect(formToRequest(form, label)).toBeNull();
    form.lines = [];
    expect(formToRequest(form, label)).toBeNull();
  });

  it("reopens a saved request as the same form", () => {
    const form = emptyForm("unit");
    form.lines = [{ ...newLine("COMPONENT"), unitCost: "12.5", scrapPercent: "2.5" }, { ...newLine("PERCENT_OF_DIRECT"), percent: "20" }];
    form.userPrice = "40";
    const back = requestToForm(formToRequest(form, label)!);
    expect(back.lines.map((line) => [line.kind, line.unitCost, line.scrapPercent, line.percent])).toEqual([["COMPONENT", "12.5", "2.5", ""], ["PERCENT_OF_DIRECT", "", "", "20"]]);
    expect([back.pricingMethod, back.pricingPercent, back.taxPercent, back.userPrice]).toEqual(["GROSS_MARGIN_ON_PRICE", "25", "15", "40"]);
  });

  it("has the same copy keys in every language", () => {
    const keys = Object.keys(costingCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) expect(Object.keys(costingCopy[locale]).sort()).toEqual(keys);
  });
});
