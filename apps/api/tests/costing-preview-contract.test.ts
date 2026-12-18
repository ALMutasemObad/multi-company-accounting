import { describe, expect, it } from "vitest";
import { calculateCosting } from "../src/costing/calculation-engine.js";
import { CostingCalculationError } from "../src/costing/calculation-errors.js";
import {
  costingPreviewRequestToEngine,
  flattenCalculatedLines,
} from "../src/costing/costing-router.js";
import { openApiRequestBodySchemas as bodies } from "../src/generated/openapi-request-guards.js";

const request = {
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "1",
  outputUnitLabel: "حبة",
  lines: [
    {
      clientLineId: "assembly",
      parentClientLineId: null,
      label: "تجميع",
      kind: "COMPONENT",
      traceability: "DIRECT",
      behavior: "VARIABLE",
      layer: "DIRECT",
      function: "MATERIAL",
      quantityPerOutput: "1",
    },
    {
      clientLineId: "material",
      parentClientLineId: "assembly",
      label: "مادة",
      kind: "COMPONENT",
      traceability: "DIRECT",
      behavior: "VARIABLE",
      layer: "DIRECT",
      function: "MATERIAL",
      quantityPerOutput: "2",
      unitCost: "10",
    },
  ],
  sensitivity: [
    {
      id: "material-up",
      label: "ارتفاع المادة",
      adjustments: [{ clientLineId: "material", unitCostMultiplier: "1.10" }],
    },
  ],
} as const;

describe("costing preview contract", () => {
  it("accepts Decimal strings and maps flat BOM lines into the engine tree", () => {
    const parsed = bodies.previewCosting.parse(request);
    const engineInput = costingPreviewRequestToEngine(parsed);
    expect(engineInput.lines[0]?.childLines?.[0]?.id).toBe("material");
    expect(engineInput.sensitivity?.[0]?.adjustments?.[0]?.lineId).toBe("material");

    const result = calculateCosting(engineInput);
    expect(result.persisted).toBe(false);
    expect(result.layers.fullPerOutput).toBe("20.0000");
    expect(flattenCalculatedLines(result.lines)).toMatchObject([
      { clientLineId: "assembly", parentClientLineId: null, depth: 0 },
      { clientLineId: "material", parentClientLineId: "assembly", depth: 1 },
    ]);
  });

  it("rejects JSON numbers for Decimal fields", () => {
    expect(() =>
      bodies.previewCosting.parse({ ...request, outputQuantity: 1 }),
    ).toThrow();
  });

  it("rejects a flat BOM parent cycle", () => {
    const parsed = bodies.previewCosting.parse({
      ...request,
      lines: [
        { ...request.lines[0], parentClientLineId: "material" },
        request.lines[1],
      ],
      sensitivity: undefined,
    });
    expect(() => costingPreviewRequestToEngine(parsed)).toThrowError(
      expect.objectContaining<Partial<CostingCalculationError>>({
        code: "COSTING_BOM_CYCLE",
      }),
    );
  });
});
