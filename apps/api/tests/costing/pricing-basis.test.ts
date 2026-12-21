import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import type { CostingLineInput, PricingInput } from "../../src/costing/calculation-types.js";
import { input, line } from "./helpers.js";

// ADR-061 pricing basis: with no explicit basisLayer the price is built on
// the highest layer present, so commercial items are never silently left
// out of the suggested price. An explicit lower basis remains available.
const bookLines = (): CostingLineInput[] => [
  line({
    id: "book",
    kind: "COMPONENT",
    function: "MATERIAL",
    quantityPerOutput: "1",
    unitCost: "50.4079",
  }),
  line({
    id: "marketing",
    kind: "PERCENT_OF_LAYER",
    traceability: "INDIRECT",
    layer: "COMMERCIAL",
    function: "SELLING",
    percentageOfLayerRate: "0.04",
    baseLayer: "FULL",
  }),
];

const margin30 = (extra: Partial<PricingInput> = {}): PricingInput => ({
  method: "GROSS_MARGIN_ON_PRICE",
  rate: "0.30",
  ...extra,
});

describe("costing pricing basis (ADR-061)", () => {
  it("prices on the commercial layer by default when commercial items exist", () => {
    const result = calculateCosting(input(bookLines(), { pricing: margin30() }));
    expect(result.layers.fullPerOutput).toBe("50.4079");
    expect(result.lines.find((entry) => entry.id === "marketing")?.amountPerOutput).toBe("2.0163");
    expect(result.layers.commercialPerOutput).toBe("52.4242");
    expect(result.pricing).toMatchObject({
      basisLayer: "COMMERCIAL",
      basisCostPerOutput: "52.4242",
      priceExTaxPerOutput: "74.8917",
    });
  });

  it("honors an explicit lower basis as a deliberate choice", () => {
    const result = calculateCosting(
      input(bookLines(), { pricing: margin30({ basisLayer: "FULL" }) }),
    );
    expect(result.pricing).toMatchObject({
      basisLayer: "FULL",
      basisCostPerOutput: "50.4079",
      priceExTaxPerOutput: "72.0113",
    });
  });

  it("matches the default when COMMERCIAL is chosen explicitly", () => {
    const result = calculateCosting(
      input(bookLines(), { pricing: margin30({ basisLayer: "COMMERCIAL" }) }),
    );
    expect(result.pricing?.basisCostPerOutput).toBe("52.4242");
    expect(result.pricing?.priceExTaxPerOutput).toBe("74.8917");
  });

  it("still defaults to FULL when no commercial items exist", () => {
    const result = calculateCosting(
      input([bookLines()[0]!], { pricing: margin30() }),
    );
    expect(result.layers.commercialPerOutput).toBeNull();
    expect(result.pricing).toMatchObject({
      basisLayer: "FULL",
      basisCostPerOutput: "50.4079",
      priceExTaxPerOutput: "72.0113",
    });
  });
});
