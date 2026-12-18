import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { CostingCardService, type CostingPreviewRequest } from "../../src/costing/costing-card-service.js";
import { openApiResponseBodySchemas } from "../../src/generated/openapi-request-guards.js";

// ADR-061: the API's real responses must satisfy the published contract,
// which the app enforces at runtime.
const service = new CostingCardService({} as never);
const request: CostingPreviewRequest = {
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "100",
  outputUnitLabel: "وحدة",
  lines: [
    { clientLineId: "frame", label: "Frame", kind: "COMPONENT", traceability: "DIRECT", behavior: "VARIABLE", layer: "DIRECT", function: "MATERIAL", quantityPerOutput: "1" },
    { clientLineId: "wood", parentClientLineId: "frame", label: "Wood", kind: "COMPONENT", traceability: "DIRECT", behavior: "VARIABLE", layer: "DIRECT", function: "MATERIAL", quantityPerOutput: "2", unitCost: "5", scrapRate: "0.05" },
    { clientLineId: "labor", label: "Labor", kind: "LABOR", traceability: "DIRECT", behavior: "VARIABLE", layer: "DIRECT", function: "LABOR", quantityPerOutput: "0.5", unitCost: "40" },
    { clientLineId: "setup", label: "Setup", kind: "BATCH_FIXED", traceability: "DIRECT", behavior: "FIXED", layer: "DIRECT", function: "OTHER", batchAmount: "1000" },
    { clientLineId: "rent", label: "Rent", kind: "SEMI_VARIABLE", traceability: "INDIRECT", behavior: "SEMI_VARIABLE", layer: "PRODUCTION", function: "OPERATIONS", fixedAmountForPeriod: "500", variableRatePerOutput: "1" },
    { clientLineId: "shift", label: "Shift", kind: "STEP", traceability: "INDIRECT", behavior: "STEP", layer: "PRODUCTION", function: "OPERATIONS", stepAmount: "300", stepCapacityQuantity: "60" },
    { clientLineId: "pool", label: "Pool", kind: "POOL_ALLOCATION", traceability: "INDIRECT", behavior: "VARIABLE", layer: "PRODUCTION", function: "OPERATIONS", pool: { poolAmount: "1200", totalDriverQuantity: "1000", driverQuantityPerOutput: "1" } },
    { clientLineId: "overhead", label: "Overhead", kind: "PERCENT_OF_DIRECT", traceability: "INDIRECT", behavior: "VARIABLE", layer: "FULL", function: "ADMINISTRATION", percentageOfDirectRate: "0.2" },
    { clientLineId: "selling", label: "Selling", kind: "PERCENT_OF_LAYER", traceability: "INDIRECT", behavior: "VARIABLE", layer: "COMMERCIAL", function: "SELLING", percentageOfLayerRate: "0.05", baseLayer: "FULL" },
  ],
  pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.3", taxRate: "0.15", userPriceExTaxPerOutput: "90" },
  breakEven: {},
  sensitivity: [{ id: "wood-up", label: "Wood +10%", adjustments: [{ clientLineId: "wood", unitCostMultiplier: "1.1" }] }],
};

const schema = (operationId: keyof typeof openApiResponseBodySchemas, status: string) =>
  (openApiResponseBodySchemas[operationId] as Record<string, { safeParse: (value: unknown) => { success: boolean; error?: { issues: unknown } } }>)[status]!;
const expectValid = (operationId: keyof typeof openApiResponseBodySchemas, status: string, body: unknown) => {
  const result = schema(operationId, status).safeParse(body);
  expect(result.success ? [] : result.error?.issues).toEqual([]);
};

const record = {
  id: 7n,
  companyId: 1n,
  name: "Chair",
  objectKind: "PRODUCT" as const,
  currencyCode: "SAR",
  calculationVersion: "costing-v1",
  inputSnapshot: request as unknown as Prisma.JsonValue,
  inputHash: "a".repeat(64),
  fullCostPerOutput: new Prisma.Decimal("54.1234"),
  priceExTaxPerOutput: null,
  notes: null,
  status: "ACTIVE" as const,
  version: 0,
  createdById: 2n,
  updatedById: 2n,
  createdAt: new Date("2026-12-19T00:00:00.000Z"),
  updatedAt: new Date("2026-12-19T00:00:00.000Z"),
};

describe("costing API responses match the OpenAPI contract", () => {
  it("covers every line kind, a BOM, pricing with an own price and sensitivity", () => {
    expectValid("previewCosting", "200", service.preview(request));
  });

  it("covers a calculation with no pricing and no break-even", () => {
    const { pricing: _pricing, breakEven: _breakEven, sensitivity: _sensitivity, ...bare } = request;
    expectValid("previewCosting", "200", service.preview(bare));
  });

  it("covers cards in lists, details and commands", () => {
    expectValid("listCostingCards", "200", { data: [CostingCardService.json(record)], meta: { page: 1, pageSize: 25, total: 1, totalPages: 1 } });
    expectValid("getCostingCard", "200", CostingCardService.detailJson(record));
    expectValid("createCostingCard", "201", CostingCardService.detailJson(record));
    expectValid("updateCostingCard", "200", CostingCardService.detailJson({ ...record, notes: "x", version: 1 }));
    expectValid("archiveCostingCard", "200", CostingCardService.json({ ...record, status: "ARCHIVED" }));
    expectValid("restoreCostingCard", "200", CostingCardService.json(record));
  });
});
