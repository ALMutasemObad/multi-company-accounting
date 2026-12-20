// ADR-061: the costing calculator's form model. The screen edits simple rows;
// this module turns them into the API's calculation request and back.

export type CostingLayer = "DIRECT" | "PRODUCTION" | "FULL" | "COMMERCIAL";
export type CostingFormKind =
  | "COMPONENT"
  | "LABOR"
  | "MACHINE"
  | "DIRECT_EXPENSE"
  | "FIXED_PER_OUTPUT"
  | "BATCH_FIXED"
  | "SEMI_VARIABLE"
  | "STEP"
  | "PERCENT_OF_DIRECT"
  | "PERCENT_OF_LAYER"
  | "POOL_ALLOCATION";

export const costingKinds: readonly CostingFormKind[] = [
  "COMPONENT", "LABOR", "MACHINE", "DIRECT_EXPENSE", "FIXED_PER_OUTPUT", "BATCH_FIXED",
  "SEMI_VARIABLE", "STEP", "PERCENT_OF_DIRECT", "PERCENT_OF_LAYER", "POOL_ALLOCATION",
];
export const costingLayers: readonly CostingLayer[] = ["DIRECT", "PRODUCTION", "FULL", "COMMERCIAL"];

export type CostingFormLine = {
  key: string;
  label: string;
  kind: CostingFormKind;
  layer: CostingLayer;
  quantity: string;
  unitCost: string;
  scrapPercent: string;
  amount: string;
  percent: string;
  baseLayer: CostingLayer;
  stepCapacity: string;
  variableRate: string;
  poolAmount: string;
  totalDriverQuantity: string;
  driverQuantityPerOutput: string;
  denominatorKind: "PLANNED" | "NORMAL" | "ACTUAL";
};

export type CostingForm = {
  objectKind: "PRODUCT" | "SERVICE";
  currencyCode: string;
  outputQuantity: string;
  outputUnitLabel: string;
  lines: CostingFormLine[];
  pricingMethod: "" | "GROSS_MARGIN_ON_PRICE" | "MARKUP_ON_COST";
  /** "" = automatic: the engine prices on the highest layer present. */
  pricingBasis: "" | CostingLayer;
  pricingPercent: string;
  taxPercent: string;
  userPrice: string;
};

type RequestLine = Record<string, string | null | Record<string, string>>;
export type CostingRequest = {
  calculationVersion: "costing-v1";
  objectKind: "PRODUCT" | "SERVICE";
  currencyCode: string;
  outputQuantity: string;
  outputUnitLabel: string;
  lines: RequestLine[];
  pricing?: Record<string, string>;
  breakEven?: Record<string, string>;
};

const DECIMAL = /^(0|[1-9][0-9]*)(\.[0-9]{1,8})?$/;

let lineCounter = 0;
export function newLine(kind: CostingFormKind = "COMPONENT"): CostingFormLine {
  lineCounter += 1;
  return {
    key: `line-${Date.now().toString(36)}-${lineCounter}`,
    label: "",
    kind,
    layer: kind.startsWith("PERCENT_") ? "FULL" : kind === "POOL_ALLOCATION" ? "PRODUCTION" : "DIRECT",
    quantity: "1",
    unitCost: "",
    scrapPercent: "",
    amount: "",
    percent: "",
    baseLayer: "DIRECT",
    stepCapacity: "",
    variableRate: "",
    poolAmount: "",
    totalDriverQuantity: "",
    driverQuantityPerOutput: "",
    denominatorKind: "NORMAL",
  };
}

export function emptyForm(unitLabel: string, currencyCode = "SAR"): CostingForm {
  return {
    objectKind: "PRODUCT",
    currencyCode,
    outputQuantity: "1",
    outputUnitLabel: unitLabel,
    lines: [newLine()],
    pricingMethod: "GROSS_MARGIN_ON_PRICE",
    pricingBasis: "",
    pricingPercent: "25",
    taxPercent: "15",
    userPrice: "",
  };
}

/** "20" percent becomes the rate "0.2", by moving the decimal point. */
export function percentToRate(percent: string): string | null {
  const value = percent.trim();
  if (!DECIMAL.test(value)) return null;
  const [whole = "0", fraction = ""] = value.split(".");
  const digits = `${whole.padStart(3, "0")}${fraction}`;
  const head = digits.slice(0, digits.length - fraction.length - 2).replace(/^0+(?=\d)/, "");
  const tail = digits.slice(digits.length - fraction.length - 2).replace(/0+$/, "");
  return tail ? `${head}.${tail}` : head;
}

/** The rate "0.2" becomes "20" percent. */
export function rateToPercent(rate: string | undefined): string {
  if (!rate || !DECIMAL.test(rate)) return "";
  const [whole = "0", fraction = ""] = rate.split(".");
  const padded = fraction.padEnd(2, "0");
  const head = `${whole}${padded.slice(0, 2)}`.replace(/^0+(?=\d)/, "");
  const tail = padded.slice(2).replace(/0+$/, "");
  return tail ? `${head}.${tail}` : head;
}

const behaviorFor = (kind: CostingFormKind) =>
  kind === "BATCH_FIXED" || kind === "POOL_ALLOCATION" ? "FIXED" : kind === "STEP" ? "STEP" : kind === "SEMI_VARIABLE" ? "SEMI_VARIABLE" : "VARIABLE";
const functionFor = (kind: CostingFormKind, layer: CostingLayer) =>
  kind === "COMPONENT" ? "MATERIAL" : kind === "LABOR" ? "LABOR" : kind === "MACHINE" ? "MACHINE" : kind === "POOL_ALLOCATION" && layer === "DIRECT" ? "OPERATIONS" : layer === "COMMERCIAL" ? "SELLING" : layer === "DIRECT" ? "OTHER" : "OPERATIONS";
const usesQuantity = (kind: CostingFormKind) => ["COMPONENT", "LABOR", "MACHINE", "DIRECT_EXPENSE"].includes(kind);

/** Which inputs a row shows for its kind. */
export function lineFields(kind: CostingFormKind) {
  return {
    quantity: usesQuantity(kind),
    unitCost: usesQuantity(kind),
    scrap: kind === "COMPONENT",
    amount: ["FIXED_PER_OUTPUT", "BATCH_FIXED", "SEMI_VARIABLE", "STEP"].includes(kind),
    percent: kind === "PERCENT_OF_DIRECT" || kind === "PERCENT_OF_LAYER",
    baseLayer: kind === "PERCENT_OF_LAYER",
    stepCapacity: kind === "STEP",
    variableRate: kind === "SEMI_VARIABLE",
    pool: kind === "POOL_ALLOCATION",
  };
}

/** Builds the API request, or null when a required number is missing or malformed. */
export function formToRequest(form: CostingForm, fallbackLabel: (kind: CostingFormKind) => string): CostingRequest | null {
  if (!DECIMAL.test(form.outputQuantity.trim()) || !form.lines.length) return null;
  const lines: RequestLine[] = [];
  for (const [index, line] of form.lines.entries()) {
    const fields = lineFields(line.kind);
    const base: RequestLine = {
      clientLineId: `L${index + 1}`,
      label: line.label.trim() || fallbackLabel(line.kind),
      kind: line.kind,
      traceability: line.layer === "DIRECT" && line.kind !== "POOL_ALLOCATION" ? "DIRECT" : "INDIRECT",
      behavior: behaviorFor(line.kind),
      layer: line.kind === "PERCENT_OF_DIRECT" && line.layer === "DIRECT" ? "FULL" : line.kind === "POOL_ALLOCATION" && line.layer === "DIRECT" ? "PRODUCTION" : line.layer,
      function: functionFor(line.kind, line.layer),
    };
    const need = (value: string) => (DECIMAL.test(value.trim()) ? value.trim() : null);
    if (fields.quantity) {
      const quantity = need(line.quantity);
      const unitCost = need(line.unitCost);
      if (quantity === null || unitCost === null) return null;
      base.quantityPerOutput = quantity;
      base.unitCost = unitCost;
    }
    if (fields.scrap && line.scrapPercent.trim()) {
      const scrap = percentToRate(line.scrapPercent);
      if (scrap === null) return null;
      base.scrapRate = scrap;
    }
    if (fields.amount) {
      const amount = need(line.amount);
      if (amount === null) return null;
      if (line.kind === "FIXED_PER_OUTPUT") base.amountPerOutput = amount;
      if (line.kind === "BATCH_FIXED") base.batchAmount = amount;
      if (line.kind === "SEMI_VARIABLE") base.fixedAmountForPeriod = amount;
      if (line.kind === "STEP") base.stepAmount = amount;
    }
    if (fields.variableRate) {
      const rate = need(line.variableRate);
      if (rate === null) return null;
      base.variableRatePerOutput = rate;
    }
    if (fields.stepCapacity) {
      const capacity = need(line.stepCapacity);
      if (capacity === null) return null;
      base.stepCapacityQuantity = capacity;
    }
    if (fields.percent) {
      const rate = percentToRate(line.percent);
      if (rate === null) return null;
      if (line.kind === "PERCENT_OF_DIRECT") base.percentageOfDirectRate = rate;
      else {
        base.percentageOfLayerRate = rate;
        base.baseLayer = line.baseLayer;
      }
    }
    if (fields.pool) {
      const poolAmount = need(line.poolAmount);
      const totalDriverQuantity = need(line.totalDriverQuantity);
      const driverQuantityPerOutput = need(line.driverQuantityPerOutput);
      if (poolAmount === null || totalDriverQuantity === null || driverQuantityPerOutput === null) return null;
      base.pool = { poolAmount, totalDriverQuantity, driverQuantityPerOutput, denominatorKind: line.denominatorKind };
    }
    lines.push(base);
  }
  const request: CostingRequest = {
    calculationVersion: "costing-v1",
    objectKind: form.objectKind,
    currencyCode: form.currencyCode.trim().toUpperCase() || "SAR",
    outputQuantity: form.outputQuantity.trim(),
    outputUnitLabel: form.outputUnitLabel.trim() || "unit",
    lines,
  };
  if (form.pricingMethod) {
    const rate = percentToRate(form.pricingPercent);
    if (rate === null) return null;
    const pricing: Record<string, string> = { method: form.pricingMethod, rate };
    if (form.pricingBasis) pricing.basisLayer = form.pricingBasis;
    if (form.taxPercent.trim()) {
      const tax = percentToRate(form.taxPercent);
      if (tax === null) return null;
      pricing.taxRate = tax;
    }
    if (form.userPrice.trim()) {
      if (!DECIMAL.test(form.userPrice.trim())) return null;
      pricing.userPriceExTaxPerOutput = form.userPrice.trim();
    }
    request.pricing = pricing;
    request.breakEven = {};
  }
  return request;
}

/**
 * True when an explicit pricing basis sits below the highest layer present in
 * the lines, so those higher items stay out of the suggested price. The
 * automatic basis ("") never excludes anything.
 */
export function pricingBasisExcludesHigherLayer(form: CostingForm): boolean {
  if (!form.pricingBasis) return false;
  const basisRank = costingLayers.indexOf(form.pricingBasis);
  return form.lines.some((line) => costingLayers.indexOf(line.layer) > basisRank);
}

/** Rebuilds the form from a saved card's request, for the kinds the screen edits. */
export function requestToForm(request: CostingRequest): CostingForm {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    objectKind: request.objectKind,
    currencyCode: request.currencyCode,
    outputQuantity: request.outputQuantity,
    outputUnitLabel: request.outputUnitLabel,
    lines: request.lines
      .filter((line) => !line.parentClientLineId && costingKinds.includes(line.kind as CostingFormKind))
      .map((line) => {
        const kind = line.kind as CostingFormKind;
        return {
          ...newLine(kind),
          label: text(line.label),
          layer: (line.layer as CostingLayer) ?? "DIRECT",
          quantity: text(line.quantityPerOutput),
          unitCost: text(line.unitCost),
          scrapPercent: rateToPercent((line.scrapRate as string | null) ?? undefined),
          amount: text(line.amountPerOutput ?? line.batchAmount ?? line.fixedAmountForPeriod ?? line.stepAmount),
          percent: rateToPercent(((line.percentageOfDirectRate ?? line.percentageOfLayerRate) as string | null) ?? undefined),
          baseLayer: (line.baseLayer as CostingLayer) ?? "DIRECT",
          stepCapacity: text(line.stepCapacityQuantity),
          variableRate: text(line.variableRatePerOutput),
          poolAmount: text((line.pool as Record<string, string> | undefined)?.poolAmount),
          totalDriverQuantity: text((line.pool as Record<string, string> | undefined)?.totalDriverQuantity),
          driverQuantityPerOutput: text((line.pool as Record<string, string> | undefined)?.driverQuantityPerOutput),
          denominatorKind: ((line.pool as Record<string, string> | undefined)?.denominatorKind as CostingFormLine["denominatorKind"]) ?? "NORMAL",
        };
      }),
    pricingMethod: (request.pricing?.method as CostingForm["pricingMethod"]) ?? "",
    pricingBasis: costingLayers.includes(request.pricing?.basisLayer as CostingLayer)
      ? (request.pricing!.basisLayer as CostingLayer)
      : "",
    pricingPercent: rateToPercent(request.pricing?.rate),
    taxPercent: rateToPercent(request.pricing?.taxRate),
    userPrice: request.pricing?.userPriceExTaxPerOutput ?? "",
  };
}
