export type CostingErrorCode =
  | "COSTING_INVALID_DECIMAL"
  | "COSTING_INVALID_INPUT"
  | "COSTING_OUTPUT_QUANTITY_NOT_POSITIVE"
  | "COSTING_NEGATIVE_VALUE_NOT_ALLOWED"
  | "COSTING_SCRAP_AND_YIELD_BOTH_SET"
  | "COSTING_SCRAP_RATE_OUT_OF_RANGE"
  | "COSTING_YIELD_RATE_OUT_OF_RANGE"
  | "COSTING_BOM_CYCLE"
  | "COSTING_BOM_DEPTH_EXCEEDED"
  | "COSTING_LINE_LIMIT_EXCEEDED"
  | "COSTING_DRIVER_QUANTITY_ZERO"
  | "COSTING_GROSS_MARGIN_OUT_OF_RANGE"
  | "COSTING_FEE_RATE_OUT_OF_RANGE"
  | "COSTING_SENSITIVITY_LIMIT_EXCEEDED"
  | "COSTING_DUPLICATE_LINE_ID";

export class CostingCalculationError extends Error {
  readonly code: CostingErrorCode;
  readonly path: string;
  readonly context: Readonly<Record<string, string>>;

  constructor(
    code: CostingErrorCode,
    path: string,
    context: Record<string, string> = {},
  ) {
    super(`${code} at ${path}`);
    this.name = "CostingCalculationError";
    this.code = code;
    this.path = path;
    this.context = context;
  }
}
