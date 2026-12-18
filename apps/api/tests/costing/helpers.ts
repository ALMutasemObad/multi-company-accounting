import type {
  CostingCalculationInput,
  CostingLineInput,
} from "../../src/costing/calculation-types.js";

export const line = (
  partial: Partial<CostingLineInput> & Pick<CostingLineInput, "id" | "kind">,
): CostingLineInput => ({
  label: partial.id,
  traceability: "DIRECT",
  behavior: "VARIABLE",
  layer: "DIRECT",
  function: "OTHER",
  ...partial,
});

export const input = (
  lines: CostingLineInput[],
  extra: Partial<CostingCalculationInput> = {},
): CostingCalculationInput => ({
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "1",
  outputUnitLabel: "وحدة",
  lines,
  ...extra,
});
