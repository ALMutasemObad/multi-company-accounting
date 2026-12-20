import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { CostingCalculationError } from "./calculation-errors.js";
import type {
  BreakEvenInput,
  BreakEvenResult,
  CalculatedLine,
  CapacityUtilizationInput,
  CapacityUtilizationResult,
  CostingCalculationInput,
  CostingCalculationResult,
  CostingLayer,
  CostingLineInput,
  CostingWarning,
  DecimalString,
  PoolAllocationShare,
  PoolDriverInput,
  PricingInput,
  PricingResult,
  SensitivityInput,
  SensitivityResult,
} from "./calculation-types.js";

const Decimal = Prisma.Decimal;
type DecimalValue = InstanceType<typeof Decimal>;

const MAX_EXPANDED_LINES = 500;
const MAX_BOM_DEPTH = 5;
const MAX_SENSITIVITY_SCENARIOS = 100;
const MAX_DECIMAL_PLACES = 12;
const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

const zero = () => new Decimal(0);
const money = (value: DecimalValue): DecimalString =>
  value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
const quantity = (value: DecimalValue): DecimalString =>
  value.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6);
const rate = (value: DecimalValue): DecimalString =>
  value.toDecimalPlaces(8, Decimal.ROUND_HALF_UP).toFixed(8);

function parseDecimal(
  value: DecimalString | undefined,
  path: string,
  options: { required?: boolean; allowNegative?: boolean } = {},
): DecimalValue {
  if (value === undefined) {
    if (options.required) {
      throw new CostingCalculationError("COSTING_INVALID_INPUT", path);
    }
    return zero();
  }
  if (
    typeof value !== "string" ||
    !DECIMAL_PATTERN.test(value) ||
    (value.split(".")[1]?.length ?? 0) > MAX_DECIMAL_PLACES
  ) {
    throw new CostingCalculationError("COSTING_INVALID_DECIMAL", path, {
      value: String(value),
    });
  }
  const parsed = new Decimal(value);
  if (!parsed.isFinite()) {
    throw new CostingCalculationError("COSTING_INVALID_DECIMAL", path, { value });
  }
  if (!options.allowNegative && parsed.isNegative()) {
    throw new CostingCalculationError(
      "COSTING_NEGATIVE_VALUE_NOT_ALLOWED",
      path,
      { value },
    );
  }
  return parsed;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
}

export function costingInputHash(input: CostingCalculationInput): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(input)), "utf8")
    .digest("hex");
}

type InternalLine = {
  calculated: CalculatedLine;
  amountPerOutput: DecimalValue;
  variablePerOutput: DecimalValue;
  fixedPerOutput: DecimalValue;
  fixedAmountForPeriod: DecimalValue;
  layer: CostingLineInput["layer"];
  traceability: CostingLineInput["traceability"];
};

/**
 * The cumulative totals per output through a percentage line's base layer.
 * A percentage line inherits this fixed/variable split, so a fixed setup
 * cost inside the base stays fixed when it is marked up (ADR-061).
 */
type LayerBase = {
  amount: DecimalValue;
  variable: DecimalValue;
  fixed: DecimalValue;
  fixedForPeriod: DecimalValue;
};

type EngineState = {
  outputQuantity: DecimalValue;
  expandedLines: number;
  warnings: CostingWarning[];
  seenLineIds: Set<string>;
};

function splitBehavior(
  line: CostingLineInput,
  amountPerOutput: DecimalValue,
  path: string,
  outputQuantity: DecimalValue,
  fixedAmountForPeriodOverride?: DecimalValue,
): { variable: DecimalValue; fixed: DecimalValue; fixedForPeriod: DecimalValue } {
  if (
    line.fixedPartPerOutput !== undefined ||
    line.variablePartPerOutput !== undefined
  ) {
    const fixed = parseDecimal(line.fixedPartPerOutput, `${path}.fixedPartPerOutput`);
    const variable = parseDecimal(
      line.variablePartPerOutput,
      `${path}.variablePartPerOutput`,
    );
    return {
      fixed,
      variable,
      fixedForPeriod:
        fixedAmountForPeriodOverride ??
        parseDecimal(line.fixedAmountForPeriod, `${path}.fixedAmountForPeriod`, {
          required: false,
        }).plus(
          line.fixedAmountForPeriod === undefined
            ? fixed.mul(outputQuantity)
            : zero(),
        ),
    };
  }

  switch (line.behavior) {
    case "VARIABLE":
      return { variable: amountPerOutput, fixed: zero(), fixedForPeriod: zero() };
    case "FIXED":
    case "STEP":
      return {
        variable: zero(),
        fixed: amountPerOutput,
        fixedForPeriod:
          fixedAmountForPeriodOverride ??
          (line.fixedAmountForPeriod === undefined
            ? amountPerOutput.mul(outputQuantity)
            : parseDecimal(line.fixedAmountForPeriod, `${path}.fixedAmountForPeriod`)),
      };
    case "SEMI_VARIABLE": {
      const variable = parseDecimal(
        line.variableRatePerOutput,
        `${path}.variableRatePerOutput`,
        { required: true },
      );
      const fixedForPeriod =
        fixedAmountForPeriodOverride ??
        parseDecimal(line.fixedAmountForPeriod, `${path}.fixedAmountForPeriod`, {
          required: true,
        });
      return {
        variable,
        fixed: amountPerOutput.minus(variable),
        fixedForPeriod,
      };
    }
  }
}

const LAYER_RANK: Record<CostingLayer, number> = {
  DIRECT: 0,
  PRODUCTION: 1,
  FULL: 2,
  COMMERCIAL: 3,
};

function calculateLine(
  line: CostingLineInput,
  path: string,
  depth: number,
  ancestors: readonly string[],
  state: EngineState,
  layerBase?: LayerBase,
): InternalLine {
  if (depth > MAX_BOM_DEPTH) {
    throw new CostingCalculationError("COSTING_BOM_DEPTH_EXCEEDED", path, {
      maxDepth: String(MAX_BOM_DEPTH),
    });
  }
  state.expandedLines += 1;
  if (state.expandedLines > MAX_EXPANDED_LINES) {
    throw new CostingCalculationError("COSTING_LINE_LIMIT_EXCEEDED", path, {
      maxLines: String(MAX_EXPANDED_LINES),
    });
  }
  if (!line.id || !line.label) {
    throw new CostingCalculationError("COSTING_INVALID_INPUT", path);
  }
  if (state.seenLineIds.has(line.id)) {
    throw new CostingCalculationError("COSTING_DUPLICATE_LINE_ID", `${path}.id`, {
      id: line.id,
    });
  }
  state.seenLineIds.add(line.id);

  const identity = line.referenceId ?? line.source?.referenceId;
  if (identity && ancestors.includes(identity)) {
    throw new CostingCalculationError("COSTING_BOM_CYCLE", path, {
      referenceId: identity,
      path: [...ancestors, identity].join(" -> "),
    });
  }

  if (line.source?.kind === "MANUAL" && !line.source.note) {
    state.warnings.push({
      code: "COSTING_MANUAL_SOURCE_WITHOUT_NOTE",
      path: `${path}.source`,
      context: { lineId: line.id },
    });
  }

  let amountPerOutput = zero();
  let inputQuantityPerOutput: DecimalValue | undefined;
  let poolRate: DecimalValue | undefined;
  let unallocatedPoolAmount: DecimalValue | undefined;
  let percentageOfDirectBase: DecimalValue | undefined;
  let percentageOfLayerBase: DecimalValue | undefined;
  let percentageBaseLayer: CostingLayer | undefined;
  let percentageSplit:
    | { variable: DecimalValue; fixed: DecimalValue; fixedForPeriod: DecimalValue }
    | undefined;
  let fixedAmountForPeriodOverride: DecimalValue | undefined;
  const children: CalculatedLine[] = [];

  if (line.kind === "POOL_ALLOCATION") {
    if (!line.pool) {
      throw new CostingCalculationError("COSTING_INVALID_INPUT", `${path}.pool`);
    }
    const poolAmount = parseDecimal(line.pool.poolAmount, `${path}.pool.poolAmount`);
    const totalDriver = parseDecimal(
      line.pool.totalDriverQuantity,
      `${path}.pool.totalDriverQuantity`,
    );
    const driverPerOutput = parseDecimal(
      line.pool.driverQuantityPerOutput,
      `${path}.pool.driverQuantityPerOutput`,
    );
    if (totalDriver.isZero() && poolAmount.greaterThan(0)) {
      throw new CostingCalculationError(
        "COSTING_DRIVER_QUANTITY_ZERO",
        `${path}.pool.totalDriverQuantity`,
      );
    }
    if (totalDriver.isZero() && poolAmount.isZero()) {
      state.warnings.push({
        code: "COSTING_POOL_AND_DRIVER_ZERO",
        path: `${path}.pool`,
        context: { lineId: line.id },
      });
    }
    poolRate = totalDriver.isZero() ? zero() : poolAmount.div(totalDriver);
    amountPerOutput = poolRate.mul(driverPerOutput);
    const allocatedForBatch = amountPerOutput.mul(state.outputQuantity);
    unallocatedPoolAmount = poolAmount.minus(allocatedForBatch);
    if (!unallocatedPoolAmount.isZero()) {
      state.warnings.push({
        code: "COSTING_POOL_UNALLOCATED",
        path: `${path}.pool`,
        context: {
          lineId: line.id,
          unallocatedPoolAmount: money(unallocatedPoolAmount),
        },
      });
    }
    if (line.behavior === "FIXED") fixedAmountForPeriodOverride = poolAmount;
  } else if (
    line.kind === "PERCENT_OF_DIRECT" ||
    line.kind === "PERCENT_OF_LAYER"
  ) {
    const baseLayer: CostingLayer =
      line.kind === "PERCENT_OF_DIRECT" ? "DIRECT" : (line.baseLayer ?? "DIRECT");
    if (
      layerBase === undefined ||
      LAYER_RANK[baseLayer] >= LAYER_RANK[line.layer]
    ) {
      throw new CostingCalculationError("COSTING_INVALID_INPUT", path, {
        reason: "PERCENT_OF_LAYER_REQUIRES_PREVIOUS_LAYER_TOP_LEVEL_LINE",
        baseLayer,
        layer: line.layer,
      });
    }
    // The line follows its base's own fixed/variable split, so any explicit
    // behavior or split on it would contradict the base.
    if (
      line.behavior !== "VARIABLE" ||
      line.fixedPartPerOutput !== undefined ||
      line.variablePartPerOutput !== undefined ||
      line.fixedAmountForPeriod !== undefined ||
      line.variableRatePerOutput !== undefined
    ) {
      throw new CostingCalculationError("COSTING_INVALID_INPUT", path, {
        reason: "PERCENT_SPLIT_FOLLOWS_BASE_LAYER",
      });
    }
    const percentageRate = parseDecimal(
      line.kind === "PERCENT_OF_DIRECT"
        ? line.percentageOfDirectRate
        : line.percentageOfLayerRate,
      line.kind === "PERCENT_OF_DIRECT"
        ? `${path}.percentageOfDirectRate`
        : `${path}.percentageOfLayerRate`,
      { required: true },
    );
    percentageOfLayerBase = layerBase.amount;
    percentageBaseLayer = baseLayer;
    if (line.kind === "PERCENT_OF_DIRECT") {
      percentageOfDirectBase = layerBase.amount;
    }
    amountPerOutput = layerBase.amount.mul(percentageRate);
    percentageSplit = {
      variable: layerBase.variable.mul(percentageRate),
      fixed: layerBase.fixed.mul(percentageRate),
      fixedForPeriod: layerBase.fixedForPeriod.mul(percentageRate),
    };
  } else if (line.kind === "FIXED_PER_OUTPUT") {
    amountPerOutput = parseDecimal(line.amountPerOutput, `${path}.amountPerOutput`, {
      required: true,
    });
  } else if (line.kind === "BATCH_FIXED") {
    const batchAmount = parseDecimal(line.batchAmount, `${path}.batchAmount`, {
      required: true,
    });
    amountPerOutput = batchAmount.div(state.outputQuantity);
    fixedAmountForPeriodOverride = batchAmount;
  } else if (line.kind === "SEMI_VARIABLE") {
    const fixedForPeriod = parseDecimal(
      line.fixedAmountForPeriod,
      `${path}.fixedAmountForPeriod`,
      { required: true },
    );
    const variableRate = parseDecimal(
      line.variableRatePerOutput,
      `${path}.variableRatePerOutput`,
      { required: true },
    );
    amountPerOutput = fixedForPeriod.div(state.outputQuantity).plus(variableRate);
    fixedAmountForPeriodOverride = fixedForPeriod;
  } else if (line.kind === "STEP") {
    const stepAmount = parseDecimal(line.stepAmount, `${path}.stepAmount`, {
      required: true,
    });
    const capacity = parseDecimal(
      line.stepCapacityQuantity,
      `${path}.stepCapacityQuantity`,
      { required: true },
    );
    if (capacity.lessThanOrEqualTo(0)) {
      throw new CostingCalculationError(
        "COSTING_INVALID_INPUT",
        `${path}.stepCapacityQuantity`,
      );
    }
    const steps = state.outputQuantity.div(capacity).ceil();
    const total = stepAmount.mul(steps);
    amountPerOutput = total.div(state.outputQuantity);
    fixedAmountForPeriodOverride = total;
  } else {
    if (line.scrapRate !== undefined && line.yieldRate !== undefined) {
      throw new CostingCalculationError(
        "COSTING_SCRAP_AND_YIELD_BOTH_SET",
        path,
      );
    }
    const netQuantity = parseDecimal(
      line.quantityPerOutput,
      `${path}.quantityPerOutput`,
      { required: true },
    );
    let grossQuantity = netQuantity;
    if (line.scrapRate !== undefined) {
      const scrapRate = parseDecimal(line.scrapRate, `${path}.scrapRate`);
      if (scrapRate.greaterThanOrEqualTo(1)) {
        throw new CostingCalculationError(
          "COSTING_SCRAP_RATE_OUT_OF_RANGE",
          `${path}.scrapRate`,
          { value: line.scrapRate },
        );
      }
      grossQuantity = netQuantity.div(new Decimal(1).minus(scrapRate));
    }
    if (line.yieldRate !== undefined) {
      const yieldRate = parseDecimal(line.yieldRate, `${path}.yieldRate`);
      if (yieldRate.lessThanOrEqualTo(0) || yieldRate.greaterThan(1)) {
        throw new CostingCalculationError(
          "COSTING_YIELD_RATE_OUT_OF_RANGE",
          `${path}.yieldRate`,
          { value: line.yieldRate },
        );
      }
      grossQuantity = netQuantity.div(yieldRate);
    }
    const conversionFactor =
      line.conversionFactor === undefined
        ? new Decimal(1)
        : parseDecimal(line.conversionFactor, `${path}.conversionFactor`);
    if (conversionFactor.lessThanOrEqualTo(0)) {
      throw new CostingCalculationError(
        "COSTING_INVALID_INPUT",
        `${path}.conversionFactor`,
      );
    }
    inputQuantityPerOutput = grossQuantity.mul(conversionFactor);

    let unitCost: DecimalValue;
    if (line.childLines && line.childLines.length > 0) {
      const childAncestors = identity ? [...ancestors, identity] : ancestors;
      const internalChildren = line.childLines.map((child, index) =>
        calculateLine(
          child,
          `${path}.childLines[${index}]`,
          depth + 1,
          childAncestors,
          state,
        ),
      );
      children.push(...internalChildren.map((child) => child.calculated));
      unitCost = internalChildren.reduce(
        (sum, child) => sum.plus(child.amountPerOutput),
        zero(),
      );
    } else {
      unitCost = parseDecimal(line.unitCost, `${path}.unitCost`, {
        required: true,
      });
      if (unitCost.isZero()) {
        state.warnings.push({
          code: "COSTING_ZERO_UNIT_COST",
          path: `${path}.unitCost`,
          context: { lineId: line.id },
        });
      }
    }
    amountPerOutput = inputQuantityPerOutput.mul(unitCost);
  }

  const split =
    percentageSplit ??
    splitBehavior(
      line,
      amountPerOutput,
      path,
      state.outputQuantity,
      fixedAmountForPeriodOverride,
    );

  const calculated: CalculatedLine = {
    id: line.id,
    label: line.label,
    kind: line.kind,
    traceability: line.traceability,
    behavior: line.behavior,
    layer: line.layer,
    function: line.function,
    amountPerOutput: money(amountPerOutput),
    totalAmount: money(amountPerOutput.mul(state.outputQuantity)),
    variablePerOutput: money(split.variable),
    fixedPerOutput: money(split.fixed),
    fixedAmountForPeriod: money(split.fixedForPeriod),
    ...(inputQuantityPerOutput
      ? { inputQuantityPerOutput: quantity(inputQuantityPerOutput) }
      : {}),
    ...(poolRate ? { poolRate: rate(poolRate) } : {}),
    ...(unallocatedPoolAmount
      ? { unallocatedPoolAmount: money(unallocatedPoolAmount) }
      : {}),
    ...(percentageOfDirectBase
      ? { percentageOfDirectBasePerOutput: money(percentageOfDirectBase) }
      : {}),
    ...(percentageOfLayerBase && percentageBaseLayer
      ? {
          percentageOfLayerBasePerOutput: money(percentageOfLayerBase),
          percentageBaseLayer,
        }
      : {}),
    children,
  };

  return {
    calculated,
    amountPerOutput,
    variablePerOutput: split.variable,
    fixedPerOutput: split.fixed,
    fixedAmountForPeriod: split.fixedForPeriod,
    layer: line.layer,
    traceability: line.traceability,
  };
}

function duplicateSourceWarnings(
  lines: readonly CostingLineInput[],
): CostingWarning[] {
  const direct = new Set<string>();
  const pooled = new Set<string>();
  const visit = (line: CostingLineInput) => {
    const identity = line.referenceId ?? line.source?.referenceId;
    if (identity) {
      if (line.kind === "POOL_ALLOCATION") pooled.add(identity);
      else if (line.traceability === "DIRECT") direct.add(identity);
    }
    line.childLines?.forEach(visit);
  };
  lines.forEach(visit);
  return [...direct]
    .filter((identity) => pooled.has(identity))
    .sort()
    .map((identity) => ({
      code: "COSTING_DUPLICATE_SOURCE_ACROSS_LAYERS" as const,
      path: "lines",
      context: { referenceId: identity },
    }));
}

function calculatePricing(
  pricing: PricingInput,
  layers: Record<string, DecimalValue>,
  hasCommercial: boolean,
  warnings: CostingWarning[],
): { result: PricingResult; netReceived: DecimalValue } {
  // ADR-061: with no explicit basis, price on the highest layer present, so
  // commercial items (selling, administration, financing) the user entered
  // are never silently left out of the suggested price. An explicit lower
  // basis stays available as a deliberate choice and is reported as-is.
  const basisLayer = pricing.basisLayer ?? (hasCommercial ? "COMMERCIAL" : "FULL");
  const basisCost = layers[basisLayer] ?? zero();
  const pricingRate = parseDecimal(pricing.rate, "pricing.rate", {
    required: true,
    allowNegative: pricing.method === "MARKUP_ON_COST",
  });
  let targetNet: DecimalValue;
  if (pricing.method === "MARKUP_ON_COST") {
    if (pricingRate.isNegative()) {
      warnings.push({
        code: "COSTING_NEGATIVE_MARKUP",
        path: "pricing.rate",
        context: { value: pricing.rate },
      });
    }
    targetNet = basisCost.mul(new Decimal(1).plus(pricingRate));
  } else {
    if (pricingRate.isNegative() || pricingRate.greaterThanOrEqualTo(1)) {
      throw new CostingCalculationError(
        "COSTING_GROSS_MARGIN_OUT_OF_RANGE",
        "pricing.rate",
        { value: pricing.rate },
      );
    }
    targetNet = basisCost.div(new Decimal(1).minus(pricingRate));
  }

  const feeRate = parseDecimal(pricing.feeRate, "pricing.feeRate");
  if (feeRate.greaterThanOrEqualTo(1)) {
    throw new CostingCalculationError(
      "COSTING_FEE_RATE_OUT_OF_RANGE",
      "pricing.feeRate",
      { value: pricing.feeRate ?? "" },
    );
  }
  const taxRate = parseDecimal(pricing.taxRate, "pricing.taxRate");
  let grossPrice = targetNet.div(new Decimal(1).minus(feeRate));
  const unroundedGrossPrice = grossPrice;
  if (pricing.roundingIncrement !== undefined) {
    const increment = parseDecimal(
      pricing.roundingIncrement,
      "pricing.roundingIncrement",
    );
    if (increment.lessThanOrEqualTo(0)) {
      throw new CostingCalculationError(
        "COSTING_INVALID_INPUT",
        "pricing.roundingIncrement",
      );
    }
    grossPrice = grossPrice
      .div(increment)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
      .mul(increment);
  }
  const netReceived = grossPrice.mul(new Decimal(1).minus(feeRate));
  const userPrice =
    pricing.userPriceExTaxPerOutput === undefined
      ? null
      : parseDecimal(
          pricing.userPriceExTaxPerOutput,
          "pricing.userPriceExTaxPerOutput",
        );
  const userNetReceived = userPrice?.mul(new Decimal(1).minus(feeRate)) ?? null;
  if (userNetReceived?.lessThan(basisCost)) {
    warnings.push({
      code: "COSTING_PRICE_BELOW_BASIS",
      path: "pricing.userPriceExTaxPerOutput",
      context: { basisLayer },
    });
  }
  if (netReceived.lessThan(basisCost)) {
    warnings.push({
      code: "COSTING_PRICE_BELOW_BASIS",
      path: "pricing",
      context: { basisLayer },
    });
  }

  return {
    netReceived,
    result: {
    basisLayer,
    basisCostPerOutput: money(basisCost),
    method: pricing.method,
    rate: rate(pricingRate),
    targetNetPricePerOutput: money(targetNet),
    priceExTaxPerOutput: money(grossPrice),
    priceIncTaxPerOutput: money(grossPrice.mul(new Decimal(1).plus(taxRate))),
    netReceivedPerOutput: money(netReceived),
    actualMarkupRate: basisCost.isZero()
      ? null
      : rate(netReceived.minus(basisCost).div(basisCost)),
    actualGrossMarginRate: netReceived.isZero()
      ? null
      : rate(netReceived.minus(basisCost).div(netReceived)),
    roundingDifference: money(grossPrice.minus(unroundedGrossPrice)),
    userPriceExTaxPerOutput: userPrice ? money(userPrice) : null,
    userPriceNetReceivedPerOutput: userNetReceived
      ? money(userNetReceived)
      : null,
    userPriceActualMarkupRate:
      userNetReceived && !basisCost.isZero()
        ? rate(userNetReceived.minus(basisCost).div(basisCost))
        : null,
    userPriceActualGrossMarginRate:
      userNetReceived && !userNetReceived.isZero()
        ? rate(userNetReceived.minus(basisCost).div(userNetReceived))
        : null,
    },
  };
}

function calculateBreakEven(
  input: BreakEvenInput,
  defaults: {
    netPrice: DecimalValue | null;
    variableCost: DecimalValue;
    fixedCosts: DecimalValue;
  },
): BreakEvenResult {
  const netPrice =
    input.netPricePerUnit === undefined
      ? defaults.netPrice
      : parseDecimal(input.netPricePerUnit, "breakEven.netPricePerUnit");
  if (netPrice === null) {
    throw new CostingCalculationError(
      "COSTING_INVALID_INPUT",
      "breakEven.netPricePerUnit",
    );
  }
  const variableCost =
    input.variableCostPerUnit === undefined
      ? defaults.variableCost
      : parseDecimal(input.variableCostPerUnit, "breakEven.variableCostPerUnit");
  const fixedCosts =
    input.fixedCostsForPeriod === undefined
      ? defaults.fixedCosts
      : parseDecimal(input.fixedCostsForPeriod, "breakEven.fixedCostsForPeriod");
  const targetProfit = parseDecimal(input.targetProfit, "breakEven.targetProfit");
  const expectedUnits =
    input.expectedUnits === undefined
      ? null
      : parseDecimal(input.expectedUnits, "breakEven.expectedUnits");
  const nonCashFixed = parseDecimal(
    input.nonCashFixedCostsForPeriod,
    "breakEven.nonCashFixedCostsForPeriod",
  );
  const contribution = netPrice.minus(variableCost);

  if (contribution.lessThanOrEqualTo(0)) {
    return {
      netPricePerUnit: money(netPrice),
      variableCostPerUnit: money(variableCost),
      fixedCostsForPeriod: money(fixedCosts),
      contributionPerUnit: money(contribution),
      breakEvenUnits: null,
      breakEvenWholeUnits: null,
      breakEvenRevenue: null,
      targetUnits: null,
      targetWholeUnits: null,
      marginOfSafetyRate: null,
      cashBreakEvenUnits: null,
      unavailableReason: "NON_POSITIVE_CONTRIBUTION",
    };
  }

  const breakEvenUnits = fixedCosts.div(contribution);
  const targetUnits = fixedCosts.plus(targetProfit).div(contribution);
  const cashFixed = Decimal.max(fixedCosts.minus(nonCashFixed), zero());
  return {
    netPricePerUnit: money(netPrice),
    variableCostPerUnit: money(variableCost),
    fixedCostsForPeriod: money(fixedCosts),
    contributionPerUnit: money(contribution),
    breakEvenUnits: quantity(breakEvenUnits),
    breakEvenWholeUnits: breakEvenUnits
      .toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
      .ceil()
      .toFixed(0),
    breakEvenRevenue: money(breakEvenUnits.mul(netPrice)),
    targetUnits: quantity(targetUnits),
    targetWholeUnits: targetUnits
      .toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
      .ceil()
      .toFixed(0),
    marginOfSafetyRate:
      expectedUnits && !expectedUnits.isZero()
        ? rate(expectedUnits.minus(breakEvenUnits).div(expectedUnits))
        : null,
    cashBreakEvenUnits:
      input.nonCashFixedCostsForPeriod === undefined
        ? null
        : quantity(cashFixed.div(contribution)),
    unavailableReason: null,
  };
}

function cloneInput(input: CostingCalculationInput): CostingCalculationInput {
  return JSON.parse(JSON.stringify(input)) as CostingCalculationInput;
}

function applySensitivity(
  base: CostingCalculationInput,
  scenario: SensitivityInput,
): CostingCalculationInput {
  const input = cloneInput(base);
  delete input.sensitivity;
  if (scenario.outputQuantity !== undefined) {
    input.outputQuantity = scenario.outputQuantity;
  }
  if (scenario.pricingRate !== undefined && input.pricing) {
    input.pricing.rate = scenario.pricingRate;
  }
  const byId = new Map<string, CostingLineInput>();
  const collect = (line: CostingLineInput) => {
    byId.set(line.id, line);
    line.childLines?.forEach(collect);
  };
  input.lines.forEach(collect);

  for (const adjustment of scenario.adjustments ?? []) {
    const line = byId.get(adjustment.lineId);
    if (!line) {
      throw new CostingCalculationError(
        "COSTING_INVALID_INPUT",
        `sensitivity.${scenario.id}.adjustments`,
        { lineId: adjustment.lineId },
      );
    }
    const multiply = (
      current: DecimalString | undefined,
      multiplier: DecimalString | undefined,
      path: string,
    ): DecimalString | undefined => {
      if (multiplier === undefined) return current;
      if (current === undefined) {
        throw new CostingCalculationError("COSTING_INVALID_INPUT", path, {
          lineId: adjustment.lineId,
        });
      }
      return parseDecimal(current, path)
        .mul(parseDecimal(multiplier, path))
        .toFixed(MAX_DECIMAL_PLACES);
    };
    if (adjustment.quantityMultiplier !== undefined) {
      line.quantityPerOutput = multiply(
        line.quantityPerOutput,
        adjustment.quantityMultiplier,
        `sensitivity.${scenario.id}.quantityMultiplier`,
      )!;
    }
    if (adjustment.unitCostMultiplier !== undefined) {
      line.unitCost = multiply(
        line.unitCost,
        adjustment.unitCostMultiplier,
        `sensitivity.${scenario.id}.unitCostMultiplier`,
      )!;
    }
    if (adjustment.amountMultiplier !== undefined) {
      // ADR-061: an amount multiplier scales every money amount the line
      // carries (per output, per batch, the period-fixed and per-unit parts of
      // a semi-variable cost, or a step's amount). A line with none of them is
      // invalid input, as before.
      const path = `sensitivity.${scenario.id}.amountMultiplier`;
      const fields = ["amountPerOutput", "batchAmount", "fixedAmountForPeriod", "variableRatePerOutput", "stepAmount"] as const;
      const present = fields.filter((field) => line[field] !== undefined);
      if (present.length === 0) {
        throw new CostingCalculationError("COSTING_INVALID_INPUT", path, { lineId: adjustment.lineId });
      }
      for (const field of present) {
        line[field] = multiply(line[field], adjustment.amountMultiplier, path)!;
      }
    }
    if (line.pool) {
      line.pool.poolAmount =
        multiply(
          line.pool.poolAmount,
          adjustment.poolAmountMultiplier,
          `sensitivity.${scenario.id}.poolAmountMultiplier`,
        ) ?? line.pool.poolAmount;
    } else if (adjustment.poolAmountMultiplier !== undefined) {
      throw new CostingCalculationError(
        "COSTING_INVALID_INPUT",
        `sensitivity.${scenario.id}.poolAmountMultiplier`,
        { lineId: adjustment.lineId },
      );
    }
    if (adjustment.percentageOfDirectRateMultiplier !== undefined) {
      line.percentageOfDirectRate = multiply(
        line.percentageOfDirectRate,
        adjustment.percentageOfDirectRateMultiplier,
        `sensitivity.${scenario.id}.percentageOfDirectRateMultiplier`,
      )!;
    }
    if (adjustment.percentageOfLayerRateMultiplier !== undefined) {
      line.percentageOfLayerRate = multiply(
        line.percentageOfLayerRate,
        adjustment.percentageOfLayerRateMultiplier,
        `sensitivity.${scenario.id}.percentageOfLayerRateMultiplier`,
      )!;
    }
  }
  return input;
}

function calculateInternal(
  input: CostingCalculationInput,
  includeSensitivity: boolean,
): CostingCalculationResult {
  if (input.calculationVersion !== "costing-v1") {
    throw new CostingCalculationError(
      "COSTING_INVALID_INPUT",
      "calculationVersion",
    );
  }
  if (!/^[A-Z]{3}$/.test(input.currencyCode)) {
    throw new CostingCalculationError("COSTING_INVALID_INPUT", "currencyCode");
  }
  if (!input.outputUnitLabel) {
    throw new CostingCalculationError("COSTING_INVALID_INPUT", "outputUnitLabel");
  }
  const outputQuantity = parseDecimal(input.outputQuantity, "outputQuantity", {
    required: true,
    allowNegative: true,
  });
  if (outputQuantity.lessThanOrEqualTo(0)) {
    throw new CostingCalculationError(
      "COSTING_OUTPUT_QUANTITY_NOT_POSITIVE",
      "outputQuantity",
      { value: input.outputQuantity },
    );
  }
  if ((input.sensitivity?.length ?? 0) > MAX_SENSITIVITY_SCENARIOS) {
    throw new CostingCalculationError(
      "COSTING_SENSITIVITY_LIMIT_EXCEEDED",
      "sensitivity",
      { maxScenarios: String(MAX_SENSITIVITY_SCENARIOS) },
    );
  }

  const state: EngineState = {
    outputQuantity,
    expandedLines: 0,
    warnings: duplicateSourceWarnings(input.lines),
    seenLineIds: new Set(),
  };
  const internalByIndex = new Map<number, InternalLine>();
  const isPercentOfLayer = (line: CostingLineInput) =>
    line.kind === "PERCENT_OF_DIRECT" || line.kind === "PERCENT_OF_LAYER";
  input.lines.forEach((line, index) => {
    if (!isPercentOfLayer(line)) {
      internalByIndex.set(
        index,
        calculateLine(line, `lines[${index}]`, 1, [], state),
      );
    }
  });
  // Percent-of-layer lines resolve in layer order; each base is the
  // cumulative cost through its base layer, including percent lines already
  // resolved into that layer or earlier ones.
  const percentIndexes = input.lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => isPercentOfLayer(line))
    .sort((a, b) => LAYER_RANK[a.line.layer] - LAYER_RANK[b.line.layer]);
  for (const { line, index } of percentIndexes) {
    const baseLayer: CostingLayer =
      line.kind === "PERCENT_OF_DIRECT" ? "DIRECT" : (line.baseLayer ?? "DIRECT");
    const baseLines = [...internalByIndex.values()].filter(
      (entry) => LAYER_RANK[entry.layer] <= LAYER_RANK[baseLayer],
    );
    const sumBase = (pick: (entry: InternalLine) => DecimalValue) =>
      baseLines.reduce((sum, entry) => sum.plus(pick(entry)), zero());
    const layerBase: LayerBase = {
      amount: sumBase((entry) => entry.amountPerOutput),
      variable: sumBase((entry) => entry.variablePerOutput),
      fixed: sumBase((entry) => entry.fixedPerOutput),
      fixedForPeriod: sumBase((entry) => entry.fixedAmountForPeriod),
    };
    internalByIndex.set(
      index,
      calculateLine(line, `lines[${index}]`, 1, [], state, layerBase),
    );
  }
  const internalLines = input.lines.map((_, index) => internalByIndex.get(index)!);

  const sumWhere = (predicate: (line: InternalLine) => boolean) =>
    internalLines
      .filter(predicate)
      .reduce((sum, line) => sum.plus(line.amountPerOutput), zero());
  const direct = sumWhere((line) => line.layer === "DIRECT");
  const production = direct.plus(sumWhere((line) => line.layer === "PRODUCTION"));
  const full = production.plus(sumWhere((line) => line.layer === "FULL"));
  const commercialAmount = sumWhere((line) => line.layer === "COMMERCIAL");
  const hasCommercial = internalLines.some((line) => line.layer === "COMMERCIAL");
  const commercial = full.plus(commercialAmount);
  const variable = internalLines.reduce(
    (sum, line) => sum.plus(line.variablePerOutput),
    zero(),
  );
  const fixedForPeriod = internalLines.reduce(
    (sum, line) => sum.plus(line.fixedAmountForPeriod),
    zero(),
  );

  const pricingCalculation = input.pricing
    ? calculatePricing(
        input.pricing,
        { DIRECT: direct, PRODUCTION: production, FULL: full, COMMERCIAL: commercial },
        hasCommercial,
        state.warnings,
      )
    : null;
  const pricing = pricingCalculation?.result ?? null;
  const pricingNet = pricingCalculation?.netReceived ?? null;
  const breakEven = input.breakEven
    ? calculateBreakEven(input.breakEven, {
        netPrice: pricingNet,
        variableCost: variable,
        fixedCosts: fixedForPeriod,
      })
    : null;

  const sensitivity: SensitivityResult[] = [];
  if (includeSensitivity) {
    for (const scenario of input.sensitivity ?? []) {
      const result = calculateInternal(applySensitivity(input, scenario), false);
      const scenarioFull = new Decimal(result.layers.fullPerOutput);
      const difference = scenarioFull.minus(full);
      const scenarioPrice = result.pricing
        ? new Decimal(result.pricing.priceExTaxPerOutput)
        : null;
      const basePrice = pricing
        ? new Decimal(pricing.priceExTaxPerOutput)
        : null;
      sensitivity.push({
        id: scenario.id,
        label: scenario.label,
        fullPerOutput: result.layers.fullPerOutput,
        fullPerOutputDifference: money(difference),
        fullPerOutputDifferenceRate: full.isZero()
          ? null
          : rate(difference.div(full)),
        priceExTaxPerOutput: result.pricing?.priceExTaxPerOutput ?? null,
        priceDifference:
          scenarioPrice && basePrice
            ? money(scenarioPrice.minus(basePrice))
            : null,
        breakEvenUnits: result.breakEven?.breakEvenUnits ?? null,
      });
    }
  }

  return {
    calculationVersion: "costing-v1",
    inputHash: costingInputHash(input),
    persisted: false,
    lines: internalLines.map((line) => line.calculated),
    layers: {
      directPerOutput: money(direct),
      variablePerOutput: money(variable),
      productionOrDeliveryPerOutput: money(production),
      fullPerOutput: money(full),
      commercialPerOutput: hasCommercial ? money(commercial) : null,
    },
    batch: {
      outputQuantity: quantity(outputQuantity),
      variableTotalCost: money(variable.mul(outputQuantity)),
      fixedAmountForPeriod: money(fixedForPeriod),
      totalCost: money(full.mul(outputQuantity)),
    },
    pricing,
    breakEven,
    sensitivity,
    warnings: state.warnings,
  };
}

export function calculateCosting(
  input: CostingCalculationInput,
): CostingCalculationResult {
  return calculateInternal(input, true);
}

/**
 * Allocates a pool by driver quantities and rounds shares to currency places
 * using the largest-remainder method. Negative pools are allocated by
 * magnitude and then re-signed, preserving the exact total.
 */
export function allocatePoolByDrivers(
  poolAmountInput: DecimalString,
  drivers: readonly PoolDriverInput[],
  currencyDecimalPlaces = 2,
): PoolAllocationShare[] {
  if (
    !Number.isInteger(currencyDecimalPlaces) ||
    currencyDecimalPlaces < 0 ||
    currencyDecimalPlaces > 8
  ) {
    throw new CostingCalculationError(
      "COSTING_INVALID_INPUT",
      "currencyDecimalPlaces",
    );
  }
  const poolAmount = parseDecimal(poolAmountInput, "poolAmount", {
    required: true,
    allowNegative: true,
  });
  const quantities = drivers.map((driver, index) =>
    parseDecimal(driver.quantity, `drivers[${index}].quantity`, {
      required: true,
    }),
  );
  const totalDriver = quantities.reduce((sum, value) => sum.plus(value), zero());
  if (totalDriver.isZero() && !poolAmount.isZero()) {
    throw new CostingCalculationError(
      "COSTING_DRIVER_QUANTITY_ZERO",
      "drivers",
    );
  }

  const sign = poolAmount.isNegative() ? new Decimal(-1) : new Decimal(1);
  const magnitude = poolAmount.abs();
  const scale = new Decimal(10).pow(currencyDecimalPlaces);
  const exact = quantities.map((driverQuantity) =>
    totalDriver.isZero()
      ? zero()
      : magnitude.mul(driverQuantity).div(totalDriver),
  );
  const flooredUnits = exact.map((value) => value.mul(scale).floor());
  const targetUnits = magnitude.mul(scale).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  let remaining = targetUnits.minus(
    flooredUnits.reduce((sum, value) => sum.plus(value), zero()),
  );
  const order = exact
    .map((value, index) => ({
      index,
      remainder: value.mul(scale).minus(flooredUnits[index]!),
    }))
    .sort((a, b) => {
      const byRemainder = b.remainder.comparedTo(a.remainder);
      return byRemainder !== 0 ? byRemainder : a.index - b.index;
    });
  const units = [...flooredUnits];
  for (const entry of order) {
    if (remaining.lessThanOrEqualTo(0)) break;
    units[entry.index] = units[entry.index]!.plus(1);
    remaining = remaining.minus(1);
  }

  return drivers.map((driver, index) => ({
    id: driver.id,
    quantity: quantity(quantities[index]!),
    unroundedAmount: exact[index]!
      .mul(sign)
      .toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
      .toFixed(6),
    amount: units[index]!
      .div(scale)
      .mul(sign)
      .toFixed(currencyDecimalPlaces),
  }));
}

export function calculateCapacityUtilization(
  input: CapacityUtilizationInput,
): CapacityUtilizationResult {
  const capacityCost = parseDecimal(
    input.capacityCostForPeriod,
    "capacityCostForPeriod",
    { required: true },
  );
  const normalHours = parseDecimal(
    input.normalProductiveHours,
    "normalProductiveHours",
    { required: true },
  );
  const availableHours = parseDecimal(input.availableHours, "availableHours", {
    required: true,
  });
  const productiveHours = parseDecimal(
    input.productiveOrBillableHours,
    "productiveOrBillableHours",
    { required: true },
  );
  if (normalHours.isZero() || availableHours.isZero()) {
    throw new CostingCalculationError(
      "COSTING_DRIVER_QUANTITY_ZERO",
      normalHours.isZero() ? "normalProductiveHours" : "availableHours",
    );
  }
  const utilization = productiveHours.div(availableHours);
  return {
    productiveHourRate: rate(capacityCost.div(normalHours)),
    utilizationRate: rate(utilization),
    idleCapacityCost: money(
      capacityCost.mul(Decimal.max(new Decimal(1).minus(utilization), zero())),
    ),
  };
}
