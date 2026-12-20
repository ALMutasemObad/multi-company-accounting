import { describe, expect, it } from "vitest";
import { CostingCardService, type CostingPreviewRequest } from "../../src/costing/costing-card-service.js";

// Pool allocation through the existing preview contract: no contract change,
// the pool object already exists in CostingPreviewLine.
const request = (outputQuantity: string): CostingPreviewRequest => ({
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity,
  outputUnitLabel: "وحدة",
  lines: [
    {
      clientLineId: "material", label: "مادة", kind: "COMPONENT", traceability: "DIRECT",
      behavior: "VARIABLE", layer: "DIRECT", function: "MATERIAL",
      quantityPerOutput: "1", unitCost: "10",
    },
    {
      clientLineId: "power-pool", label: "مجمع الكهرباء", kind: "POOL_ALLOCATION", traceability: "INDIRECT",
      behavior: "FIXED", layer: "PRODUCTION", function: "OPERATIONS",
      pool: { poolAmount: "6000", totalDriverQuantity: "1000", driverQuantityPerOutput: "2", denominatorKind: "NORMAL" },
    },
  ],
});

describe("costing pool preview (existing contract)", () => {
  it("allocates the pool by driver rate and reports the unallocated remainder", () => {
    const preview = new CostingCardService({} as never).preview(request("100"));
    const pool = preview.lines.find((line) => line.clientLineId === "power-pool")!;
    // rate 6000/1000 = 6 per driver unit; 2 per output => 12 per output.
    expect(pool.poolRate).toBe("6.00000000");
    expect(pool.amountPerOutput).toBe("12.0000");
    // batch allocates 12*100 = 1200 of 6000, leaving 4800 unallocated.
    expect(pool.unallocatedPoolAmount).toBe("4800.0000");
    expect(preview.layers.productionOrDeliveryPerOutput).toBe("22.0000");
    expect(preview.warnings.map((warning) => warning.code)).toContain("COSTING_POOL_UNALLOCATED");
    expect(preview.persisted).toBe(false);
  });
});
