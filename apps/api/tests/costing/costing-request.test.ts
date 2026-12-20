import { describe, expect, it } from "vitest";
import { CostingCalculationError } from "../../src/costing/calculation-errors.js";
import {
  CostingCardService,
  costingRequestToEngine,
  type CostingPreviewRequest,
} from "../../src/costing/costing-card-service.js";
import { openApiRequestBodySchemas } from "../../src/generated/openapi-request-guards.js";

const base = (lines: CostingPreviewRequest["lines"]): CostingPreviewRequest => ({
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "1",
  outputUnitLabel: "وحدة",
  lines,
});

const line = (clientLineId: string, parentClientLineId: string | null, extra: Record<string, string> = {}) => ({
  clientLineId,
  parentClientLineId,
  label: clientLineId,
  kind: "COMPONENT" as const,
  traceability: "DIRECT" as const,
  behavior: "VARIABLE" as const,
  layer: "DIRECT" as const,
  function: "MATERIAL" as const,
  quantityPerOutput: "1",
  ...extra,
});

describe("costing request conversion (ADR-061)", () => {
  it("builds the BOM tree from flat lines and flattens the result back", () => {
    const request = base([
      line("frame", null),
      line("wood", "frame", { unitCost: "12" }),
      line("glue", "frame", { quantityPerOutput: "0.5", unitCost: "4" }),
    ]);
    const engine = costingRequestToEngine(request);
    expect(engine.lines).toHaveLength(1);
    expect(engine.lines[0]!.childLines?.map((child) => child.id)).toEqual(["wood", "glue"]);

    const preview = new CostingCardService({} as never).preview(request);
    expect(preview.persisted).toBe(false);
    expect(preview.currencyCode).toBe("SAR");
    expect(preview.layers.directPerOutput).toBe("14.0000");
    expect(preview.lines.map((entry) => [entry.clientLineId, entry.parentClientLineId, entry.depth])).toEqual([
      ["frame", null, 0],
      ["wood", "frame", 1],
      ["glue", "frame", 1],
    ]);
  });

  it("leaves an omitted pricing basis to the engine instead of injecting FULL", () => {
    const body = {
      ...base([line("wood", null, { unitCost: "10" })]),
      pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.3" },
    };
    const parsed = openApiRequestBodySchemas.previewCosting.parse(body) as CostingPreviewRequest;
    expect(parsed.pricing?.basisLayer).toBeUndefined();

    const explicit = openApiRequestBodySchemas.previewCosting.parse({
      ...body,
      pricing: { ...body.pricing, basisLayer: "FULL" },
    }) as CostingPreviewRequest;
    expect(explicit.pricing?.basisLayer).toBe("FULL");
  });

  it("maps sensitivity adjustments to engine line ids", () => {
    const engine = costingRequestToEngine({
      ...base([line("wood", null, { unitCost: "10" })]),
      sensitivity: [{ id: "up", label: "+10%", adjustments: [{ clientLineId: "wood", unitCostMultiplier: "1.1" }] }],
    });
    expect(engine.sensitivity?.[0]?.adjustments).toEqual([{ lineId: "wood", unitCostMultiplier: "1.1" }]);
  });

  it("rejects duplicate ids, unknown parents and cycles", () => {
    const code = (request: CostingPreviewRequest) => {
      try {
        costingRequestToEngine(request);
      } catch (error) {
        return error instanceof CostingCalculationError ? error.code : "OTHER";
      }
      return "NONE";
    };
    expect(code(base([line("a", null), line("a", null)]))).toBe("COSTING_DUPLICATE_LINE_ID");
    expect(code(base([line("a", "missing")]))).toBe("COSTING_INVALID_INPUT");
    expect(code(base([line("a", "b"), line("b", "a")]))).toBe("COSTING_BOM_CYCLE");
  });
});
