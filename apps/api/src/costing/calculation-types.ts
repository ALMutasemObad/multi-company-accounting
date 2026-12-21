/**
 * Monetary inputs and outputs are Decimal strings. Internal arithmetic is
 * unrounded; monetary outputs are presented to 4 decimal places with
 * ROUND_HALF_UP so intermediate layers remain auditable. Currency-final
 * values are the same results rounded once to 2 decimal places.
 */
export type DecimalString = string;

export type CostingObjectKind = "PRODUCT" | "SERVICE";
export type CostingTraceability = "DIRECT" | "INDIRECT";
export type CostingBehavior = "FIXED" | "VARIABLE" | "SEMI_VARIABLE" | "STEP";
export type CostingLayer = "DIRECT" | "PRODUCTION" | "FULL" | "COMMERCIAL";
export type CostingFunction =
  | "MATERIAL"
  | "LABOR"
  | "MACHINE"
  | "OPERATIONS"
  | "ADMINISTRATION"
  | "SELLING"
  | "FINANCING"
  | "OTHER";

export type CostingLineKind =
  | "COMPONENT"
  | "LABOR"
  | "MACHINE"
  | "DIRECT_EXPENSE"
  | "POOL_ALLOCATION"
  | "PERCENT_OF_DIRECT"
  | "PERCENT_OF_LAYER"
  | "FIXED_PER_OUTPUT"
  | "BATCH_FIXED"
  | "SEMI_VARIABLE"
  | "STEP";

export type CostingSource = {
  kind: "MANUAL" | "RATE" | "POOL" | "ITEM" | "SERVICE" | "CARD";
  referenceId?: string;
  label?: string;
  snapshotDate?: string;
  note?: string;
};

export type CostingPoolInput = {
  poolAmount: DecimalString;
  totalDriverQuantity: DecimalString;
  /** Driver quantity consumed by one output unit (for example labor hours). */
  driverQuantityPerOutput: DecimalString;
  denominatorKind?: "PLANNED" | "NORMAL" | "ACTUAL";
};

export type CostingLineInput = {
  id: string;
  label: string;
  kind: CostingLineKind;
  traceability: CostingTraceability;
  behavior: CostingBehavior;
  layer: CostingLayer;
  function: CostingFunction;
  source?: CostingSource;
  /** Stable identity used for BOM cycle detection and duplicate-source warnings. */
  referenceId?: string;

  /** Net quantity required for one good output unit. */
  quantityPerOutput?: DecimalString;
  unitCost?: DecimalString;
  /** Converts the input quantity unit into the component pricing unit. */
  conversionFactor?: DecimalString;
  /** Fraction of input lost: qInput = qNet / (1 - scrapRate). */
  scrapRate?: DecimalString;
  /** Alternative to scrapRate: qInput = qNet / yieldRate. */
  yieldRate?: DecimalString;
  /** Sub-assembly lines whose full per-unit cost becomes this component's unit cost. */
  childLines?: CostingLineInput[];

  amountPerOutput?: DecimalString;
  batchAmount?: DecimalString;

  pool?: CostingPoolInput;
  /**
   * For PERCENT_OF_DIRECT lines: indirect cost as a fraction of the direct
   * layer per output (for example "0.20" for 20% of direct cost). The line
   * itself must sit outside the DIRECT layer to avoid a circular base.
   */
  percentageOfDirectRate?: DecimalString;
  /**
   * For PERCENT_OF_LAYER lines: indirect cost as a fraction of the
   * cumulative cost of a previous layer (for example "0.20" of DIRECT, or
   * "0.10" of PRODUCTION). baseLayer must precede this line's own layer.
   * PERCENT_OF_DIRECT is the DIRECT special case kept for compatibility.
   */
  percentageOfLayerRate?: DecimalString;
  baseLayer?: CostingLayer;

  /** Explicit fixed/variable split, notably for machine rates. */
  fixedPartPerOutput?: DecimalString;
  variablePartPerOutput?: DecimalString;
  fixedAmountForPeriod?: DecimalString;
  variableRatePerOutput?: DecimalString;

  stepAmount?: DecimalString;
  stepCapacityQuantity?: DecimalString;
};

export type PricingInput = {
  /**
   * Cost layer the price is built on. When omitted, the engine prices on the
   * highest layer present: COMMERCIAL when any commercial line exists, else
   * FULL. An explicit lower layer is a deliberate choice and is honored.
   */
  basisLayer?: "DIRECT" | "PRODUCTION" | "FULL" | "COMMERCIAL";
  method: "MARKUP_ON_COST" | "GROSS_MARGIN_ON_PRICE";
  rate: DecimalString;
  /** Combined proportional deductions from the gross price, e.g. commission. */
  feeRate?: DecimalString;
  taxRate?: DecimalString;
  /** Optional commercial rounding increment, e.g. "0.05", "0.25", "1". */
  roundingIncrement?: DecimalString;
  /** Optional user-entered price (ex tax) to report its actual margin. */
  userPriceExTaxPerOutput?: DecimalString;
};

export type BreakEvenInput = {
  netPricePerUnit?: DecimalString;
  fixedCostsForPeriod?: DecimalString;
  variableCostPerUnit?: DecimalString;
  targetProfit?: DecimalString;
  expectedUnits?: DecimalString;
  nonCashFixedCostsForPeriod?: DecimalString;
};

export type SensitivityAdjustment = {
  lineId: string;
  quantityMultiplier?: DecimalString;
  unitCostMultiplier?: DecimalString;
  amountMultiplier?: DecimalString;
  poolAmountMultiplier?: DecimalString;
  percentageOfDirectRateMultiplier?: DecimalString;
  percentageOfLayerRateMultiplier?: DecimalString;
};

export type SensitivityInput = {
  id: string;
  label: string;
  adjustments?: SensitivityAdjustment[];
  outputQuantity?: DecimalString;
  pricingRate?: DecimalString;
};

export type CostingCalculationInput = {
  calculationVersion: "costing-v1";
  objectKind: CostingObjectKind;
  currencyCode: string;
  outputQuantity: DecimalString;
  outputUnitLabel: string;
  lines: CostingLineInput[];
  pricing?: PricingInput;
  breakEven?: BreakEvenInput;
  sensitivity?: SensitivityInput[];
};

export type CostingWarning = {
  code:
    | "COSTING_ZERO_UNIT_COST"
    | "COSTING_MANUAL_SOURCE_WITHOUT_NOTE"
    | "COSTING_NEGATIVE_MARKUP"
    | "COSTING_PRICE_BELOW_BASIS"
    | "COSTING_DUPLICATE_SOURCE_ACROSS_LAYERS"
    | "COSTING_POOL_UNALLOCATED"
    | "COSTING_POOL_AND_DRIVER_ZERO";
  path: string;
  context: Record<string, string>;
};

export type CalculatedLine = {
  id: string;
  label: string;
  kind: CostingLineKind;
  traceability: CostingTraceability;
  behavior: CostingBehavior;
  layer: CostingLayer;
  function: CostingFunction;
  amountPerOutput: DecimalString;
  totalAmount: DecimalString;
  variablePerOutput: DecimalString;
  fixedPerOutput: DecimalString;
  fixedAmountForPeriod: DecimalString;
  inputQuantityPerOutput?: DecimalString;
  poolRate?: DecimalString;
  unallocatedPoolAmount?: DecimalString;
  percentageOfDirectBasePerOutput?: DecimalString;
  percentageOfLayerBasePerOutput?: DecimalString;
  percentageBaseLayer?: CostingLayer;
  children: CalculatedLine[];
};

export type PricingResult = {
  basisLayer: NonNullable<PricingInput["basisLayer"]>;
  basisCostPerOutput: DecimalString;
  method: PricingInput["method"];
  rate: DecimalString;
  targetNetPricePerOutput: DecimalString;
  priceExTaxPerOutput: DecimalString;
  priceIncTaxPerOutput: DecimalString;
  netReceivedPerOutput: DecimalString;
  actualMarkupRate: DecimalString | null;
  actualGrossMarginRate: DecimalString | null;
  roundingDifference: DecimalString;
  userPriceExTaxPerOutput: DecimalString | null;
  userPriceNetReceivedPerOutput: DecimalString | null;
  userPriceActualMarkupRate: DecimalString | null;
  userPriceActualGrossMarginRate: DecimalString | null;
};

export type BreakEvenResult = {
  netPricePerUnit: DecimalString;
  variableCostPerUnit: DecimalString;
  fixedCostsForPeriod: DecimalString;
  contributionPerUnit: DecimalString;
  breakEvenUnits: DecimalString | null;
  breakEvenWholeUnits: string | null;
  breakEvenRevenue: DecimalString | null;
  targetUnits: DecimalString | null;
  targetWholeUnits: string | null;
  marginOfSafetyRate: DecimalString | null;
  cashBreakEvenUnits: DecimalString | null;
  unavailableReason: "NON_POSITIVE_CONTRIBUTION" | null;
};

export type SensitivityResult = {
  id: string;
  label: string;
  fullPerOutput: DecimalString;
  fullPerOutputDifference: DecimalString;
  fullPerOutputDifferenceRate: DecimalString | null;
  priceExTaxPerOutput: DecimalString | null;
  priceDifference: DecimalString | null;
  breakEvenUnits: DecimalString | null;
};

export type CostingCalculationResult = {
  calculationVersion: "costing-v1";
  inputHash: string;
  persisted: false;
  lines: CalculatedLine[];
  layers: {
    directPerOutput: DecimalString;
    variablePerOutput: DecimalString;
    productionOrDeliveryPerOutput: DecimalString;
    fullPerOutput: DecimalString;
    commercialPerOutput: DecimalString | null;
  };
  batch: {
    outputQuantity: DecimalString;
    variableTotalCost: DecimalString;
    fixedAmountForPeriod: DecimalString;
    totalCost: DecimalString;
  };
  pricing: PricingResult | null;
  breakEven: BreakEvenResult | null;
  sensitivity: SensitivityResult[];
  warnings: CostingWarning[];
};

export type PoolDriverInput = {
  id: string;
  quantity: DecimalString;
};

export type PoolAllocationShare = {
  id: string;
  quantity: DecimalString;
  unroundedAmount: DecimalString;
  amount: DecimalString;
};

export type CapacityUtilizationInput = {
  capacityCostForPeriod: DecimalString;
  normalProductiveHours: DecimalString;
  availableHours: DecimalString;
  productiveOrBillableHours: DecimalString;
};

export type CapacityUtilizationResult = {
  productiveHourRate: DecimalString;
  utilizationRate: DecimalString;
  idleCapacityCost: DecimalString;
};
