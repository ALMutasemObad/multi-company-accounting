import { describe, expect, it } from "vitest";
import {
  allocatePoolByDrivers,
  calculateCapacityUtilization,
  calculateCosting,
} from "../src/costing/calculation-engine.js";
import { CostingCalculationError } from "../src/costing/calculation-errors.js";
import type {
  CostingCalculationInput,
  CostingLineInput,
} from "../src/costing/calculation-types.js";

const line = (
  partial: Partial<CostingLineInput> &
    Pick<CostingLineInput, "id" | "kind">,
): CostingLineInput => ({
  label: partial.id,
  traceability: "DIRECT",
  behavior: "VARIABLE",
  layer: "DIRECT",
  function: "OTHER",
  ...partial,
});

const productInput = (): CostingCalculationInput => ({
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "1",
  outputUnitLabel: "وحدة",
  lines: [
    line({
      id: "material-a",
      kind: "COMPONENT",
      function: "MATERIAL",
      quantityPerOutput: "2",
      scrapRate: "0.10",
      unitCost: "9",
    }),
    line({
      id: "material-b",
      kind: "COMPONENT",
      function: "MATERIAL",
      quantityPerOutput: "0.5",
      unitCost: "12",
    }),
    line({
      id: "labor",
      kind: "LABOR",
      function: "LABOR",
      quantityPerOutput: "0.25",
      unitCost: "40",
    }),
    line({
      id: "machine",
      kind: "MACHINE",
      function: "MACHINE",
      quantityPerOutput: "0.1",
      unitCost: "30",
    }),
    line({
      id: "direct-expense",
      kind: "DIRECT_EXPENSE",
      quantityPerOutput: "1",
      unitCost: "1",
    }),
    line({
      id: "variable-production-pool",
      kind: "POOL_ALLOCATION",
      traceability: "INDIRECT",
      layer: "PRODUCTION",
      function: "OPERATIONS",
      pool: {
        poolAmount: "8",
        totalDriverQuantity: "1",
        driverQuantityPerOutput: "0.25",
        denominatorKind: "NORMAL",
      },
    }),
    line({
      id: "fixed-production-pool",
      kind: "POOL_ALLOCATION",
      traceability: "INDIRECT",
      behavior: "FIXED",
      layer: "PRODUCTION",
      function: "OPERATIONS",
      pool: {
        poolAmount: "6000",
        totalDriverQuantity: "1000",
        driverQuantityPerOutput: "1",
        denominatorKind: "NORMAL",
      },
    }),
    line({
      id: "admin-pool",
      kind: "POOL_ALLOCATION",
      traceability: "INDIRECT",
      behavior: "FIXED",
      layer: "FULL",
      function: "ADMINISTRATION",
      pool: {
        poolAmount: "3000",
        totalDriverQuantity: "1000",
        driverQuantityPerOutput: "1",
        denominatorKind: "NORMAL",
      },
    }),
  ],
  pricing: { method: "MARKUP_ON_COST", rate: "0.20" },
  breakEven: { targetProfit: "1920" },
});

const serviceInput = (): CostingCalculationInput => ({
  calculationVersion: "costing-v1",
  objectKind: "SERVICE",
  currencyCode: "SAR",
  outputQuantity: "1",
  outputUnitLabel: "خدمة",
  lines: [
    line({ id: "consultant", kind: "LABOR", function: "LABOR", quantityPerOutput: "6", unitCost: "80" }),
    line({ id: "assistant", kind: "LABOR", function: "LABOR", quantityPerOutput: "4", unitCost: "35" }),
    line({ id: "contractor", kind: "DIRECT_EXPENSE", quantityPerOutput: "1", unitCost: "100" }),
    line({ id: "licenses", kind: "DIRECT_EXPENSE", quantityPerOutput: "1", unitCost: "30" }),
    line({ id: "travel", kind: "DIRECT_EXPENSE", quantityPerOutput: "1", unitCost: "50" }),
    line({
      id: "indirect",
      kind: "POOL_ALLOCATION",
      traceability: "INDIRECT",
      layer: "FULL",
      function: "ADMINISTRATION",
      pool: {
        poolAmount: "24000",
        totalDriverQuantity: "1200",
        driverQuantityPerOutput: "10",
        denominatorKind: "NORMAL",
      },
    }),
  ],
  pricing: {
    method: "GROSS_MARGIN_ON_PRICE",
    rate: "0.25",
    taxRate: "0.15",
  },
  breakEven: {
    variableCostPerUnit: "880",
    fixedCostsForPeriod: "6800",
  },
});

describe("costing calculation engine", () => {
  it("matches the golden product example exactly", () => {
    const result = calculateCosting(productInput());

    expect(result.persisted).toBe(false);
    expect(result.lines[0]).toMatchObject({
      inputQuantityPerOutput: "2.222222",
      amountPerOutput: "20.0000",
    });
    expect(result.layers).toEqual({
      directPerOutput: "40.0000",
      variablePerOutput: "42.0000",
      productionOrDeliveryPerOutput: "48.0000",
      fullPerOutput: "51.0000",
      commercialPerOutput: null,
    });
    expect(result.pricing?.priceExTaxPerOutput).toBe("61.2000");
    expect(result.breakEven).toMatchObject({
      contributionPerUnit: "19.2000",
      fixedCostsForPeriod: "9000.0000",
      breakEvenUnits: "468.750000",
      breakEvenWholeUnits: "469",
      targetUnits: "568.750000",
      targetWholeUnits: "569",
    });

    const grossMargin = calculateCosting({
      ...productInput(),
      pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.20" },
    });
    expect(grossMargin.pricing?.priceExTaxPerOutput).toBe("63.7500");
  });

  it("matches the golden service example exactly", () => {
    const result = calculateCosting(serviceInput());

    expect(result.layers.directPerOutput).toBe("800.0000");
    expect(result.layers.fullPerOutput).toBe("1000.0000");
    expect(result.lines.at(-1)).toMatchObject({
      poolRate: "20.00000000",
      amountPerOutput: "200.0000",
    });
    expect(result.pricing).toMatchObject({
      priceExTaxPerOutput: "1333.3333",
      priceIncTaxPerOutput: "1533.3333",
    });
    expect(result.breakEven).toMatchObject({
      contributionPerUnit: "453.3333",
      breakEvenUnits: "15.000000",
      breakEvenWholeUnits: "15",
    });

    const markup = calculateCosting({
      ...serviceInput(),
      pricing: { method: "MARKUP_ON_COST", rate: "0.25" },
    });
    expect(markup.pricing?.priceExTaxPerOutput).toBe("1250.0000");
  });

  it("allocates the golden pool with largest-remainder rounding", () => {
    const shares = allocatePoolByDrivers("10000.01", [
      { id: "a", quantity: "3" },
      { id: "b", quantity: "2" },
      { id: "c", quantity: "1" },
    ]);

    expect(shares.map((share) => share.amount)).toEqual([
      "5000.00",
      "3333.34",
      "1666.67",
    ]);
    expect(shares.map((share) => share.unroundedAmount)).toEqual([
      "5000.005000",
      "3333.336667",
      "1666.668333",
    ]);
  });

  it("preserves exact totals for negative pool allocation", () => {
    const shares = allocatePoolByDrivers("-10000.01", [
      { id: "a", quantity: "3" },
      { id: "b", quantity: "2" },
      { id: "c", quantity: "1" },
    ]);
    expect(shares.map((share) => share.amount)).toEqual([
      "-5000.00",
      "-3333.34",
      "-1666.67",
    ]);
  });

  it("supports nested BOM, yield, conversion, batch setup, semi-variable and step costs", () => {
    const result = calculateCosting({
      calculationVersion: "costing-v1",
      objectKind: "PRODUCT",
      currencyCode: "SAR",
      outputQuantity: "10",
      outputUnitLabel: "وحدة",
      lines: [
        line({
          id: "subassembly",
          kind: "COMPONENT",
          referenceId: "subassembly",
          quantityPerOutput: "1",
          yieldRate: "0.5",
          conversionFactor: "2",
          childLines: [
            line({
              id: "child-material",
              kind: "COMPONENT",
              quantityPerOutput: "3",
              unitCost: "2",
            }),
          ],
        }),
        line({
          id: "setup",
          kind: "BATCH_FIXED",
          behavior: "FIXED",
          batchAmount: "100",
        }),
        line({
          id: "semi",
          kind: "SEMI_VARIABLE",
          traceability: "INDIRECT",
          behavior: "SEMI_VARIABLE",
          layer: "PRODUCTION",
          fixedAmountForPeriod: "200",
          variableRatePerOutput: "3",
        }),
        line({
          id: "step",
          kind: "STEP",
          traceability: "INDIRECT",
          behavior: "STEP",
          layer: "FULL",
          stepAmount: "90",
          stepCapacityQuantity: "4",
        }),
      ],
    });

    // Sub-assembly unit cost 6; 1 / 0.5 * 2 = 4 units => 24.
    expect(result.lines[0]).toMatchObject({
      inputQuantityPerOutput: "4.000000",
      amountPerOutput: "24.0000",
    });
    expect(result.layers.directPerOutput).toBe("34.0000");
    expect(result.layers.productionOrDeliveryPerOutput).toBe("57.0000");
    expect(result.layers.fullPerOutput).toBe("84.0000");
    expect(result.layers.variablePerOutput).toBe("27.0000");
    expect(result.batch.fixedAmountForPeriod).toBe("570.0000");
  });

  it("rejects BOM cycles, scrap/yield conflicts and invalid rates", () => {
    const cyclic: CostingCalculationInput = {
      calculationVersion: "costing-v1",
      objectKind: "PRODUCT",
      currencyCode: "SAR",
      outputQuantity: "1",
      outputUnitLabel: "وحدة",
      lines: [
        line({
          id: "a",
          kind: "COMPONENT",
          referenceId: "a",
          quantityPerOutput: "1",
          childLines: [
            line({
              id: "b",
              kind: "COMPONENT",
              referenceId: "a",
              quantityPerOutput: "1",
              unitCost: "1",
            }),
          ],
        }),
      ],
    };
    expect(() => calculateCosting(cyclic)).toThrowError(
      expect.objectContaining({ code: "COSTING_BOM_CYCLE" }),
    );

    const both = productInput();
    both.lines[0] = { ...both.lines[0]!, yieldRate: "0.9" };
    expect(() => calculateCosting(both)).toThrowError(
      expect.objectContaining({ code: "COSTING_SCRAP_AND_YIELD_BOTH_SET" }),
    );

    const scrap = productInput();
    scrap.lines[0] = { ...scrap.lines[0]!, scrapRate: "1" };
    expect(() => calculateCosting(scrap)).toThrowError(
      expect.objectContaining({ code: "COSTING_SCRAP_RATE_OUT_OF_RANGE" }),
    );

    expect(() =>
      calculateCosting({
        ...productInput(),
        pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "1" },
      }),
    ).toThrowError(
      expect.objectContaining({ code: "COSTING_GROSS_MARGIN_OUT_OF_RANGE" }),
    );
  });

  it("rejects zero output and a positive pool with zero driver", () => {
    expect(() =>
      calculateCosting({ ...productInput(), outputQuantity: "0" }),
    ).toThrowError(
      expect.objectContaining({
        code: "COSTING_OUTPUT_QUANTITY_NOT_POSITIVE",
      }),
    );

    const input = productInput();
    input.lines[6] = {
      ...input.lines[6]!,
      pool: {
        poolAmount: "6000",
        totalDriverQuantity: "0",
        driverQuantityPerOutput: "1",
      },
    };
    expect(() => calculateCosting(input)).toThrowError(
      expect.objectContaining({ code: "COSTING_DRIVER_QUANTITY_ZERO" }),
    );
  });

  it("returns no break-even when contribution is not positive", () => {
    const result = calculateCosting({
      ...serviceInput(),
      breakEven: {
        netPricePerUnit: "800",
        variableCostPerUnit: "880",
        fixedCostsForPeriod: "6800",
      },
    });
    expect(result.breakEven).toMatchObject({
      breakEvenUnits: null,
      unavailableReason: "NON_POSITIVE_CONTRIBUTION",
    });
  });

  it("applies fees, commercial rounding and recalculates actual margin", () => {
    const result = calculateCosting({
      ...serviceInput(),
      pricing: {
        method: "MARKUP_ON_COST",
        rate: "0.25",
        feeRate: "0.10",
        roundingIncrement: "1",
      },
    });
    // Target net 1250 / 0.9 = 1388.888... -> 1389; net received 1250.1.
    expect(result.pricing).toMatchObject({
      priceExTaxPerOutput: "1389.0000",
      netReceivedPerOutput: "1250.1000",
      actualMarkupRate: "0.25010000",
    });
  });

  it("recalculates sensitivity from a full snapshot and is deterministic", () => {
    const input: CostingCalculationInput = {
      ...productInput(),
      sensitivity: [
        {
          id: "material-up",
          label: "ارتفاع المادة أ",
          adjustments: [{ lineId: "material-a", unitCostMultiplier: "1.10" }],
        },
      ],
    };
    const first = calculateCosting(input);
    const second = calculateCosting(input);
    expect(second).toEqual(first);
    expect(first.sensitivity[0]).toMatchObject({
      fullPerOutput: "53.0000",
      fullPerOutputDifference: "2.0000",
      priceExTaxPerOutput: "63.6000",
      priceDifference: "2.4000",
    });
  });

  it("uses Decimal arithmetic for tenths and warns on duplicate sources", () => {
    const result = calculateCosting({
      calculationVersion: "costing-v1",
      objectKind: "PRODUCT",
      currencyCode: "SAR",
      outputQuantity: "1",
      outputUnitLabel: "وحدة",
      lines: [
        line({
          id: "a",
          kind: "DIRECT_EXPENSE",
          referenceId: "same-source",
          quantityPerOutput: "1",
          unitCost: "0.1",
        }),
        line({
          id: "b",
          kind: "DIRECT_EXPENSE",
          quantityPerOutput: "1",
          unitCost: "0.2",
        }),
        line({
          id: "pool",
          kind: "POOL_ALLOCATION",
          referenceId: "same-source",
          traceability: "INDIRECT",
          layer: "FULL",
          pool: {
            poolAmount: "1",
            totalDriverQuantity: "1",
            driverQuantityPerOutput: "1",
          },
        }),
      ],
    });
    expect(result.layers.directPerOutput).toBe("0.3000");
    expect(result.warnings).toContainEqual(
      expect.objectContaining({
        code: "COSTING_DUPLICATE_SOURCE_ACROSS_LAYERS",
      }),
    );
  });

  it("calculates productive-hour rate, utilization and idle capacity", () => {
    expect(
      calculateCapacityUtilization({
        capacityCostForPeriod: "12000",
        normalProductiveHours: "1000",
        availableHours: "1200",
        productiveOrBillableHours: "900",
      }),
    ).toEqual({
      productiveHourRate: "12.00000000",
      utilizationRate: "0.75000000",
      idleCapacityCost: "3000.0000",
    });
  });

  it("exposes stable error code and path", () => {
    try {
      calculateCosting({ ...productInput(), outputQuantity: "not-a-number" });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(CostingCalculationError);
      expect(error).toMatchObject({
        code: "COSTING_INVALID_DECIMAL",
        path: "outputQuantity",
      });
    }
  });
});
