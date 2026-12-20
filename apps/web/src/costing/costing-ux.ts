// ADR-061: calculator UX helpers — live layer subtotals while typing,
// immediate field validation, ready templates and CSV export. Subtotals are
// an on-screen estimate only; the API preview remains the final calculation.
// Arithmetic is exact decimal-string math (scaled BigInt), never floats.
import { emptyForm, newLine, type CostingForm, type CostingFormLine, type CostingLayer } from "./costing-form";

const SCALE = 100_000_000n; // 8 decimal places
const DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]{1,8})?$/;

function parse(value: string): bigint | null {
  const text = value.trim();
  if (!DECIMAL.test(text)) return null;
  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = (negative ? text.slice(1) : text).split(".");
  const scaled = BigInt(whole) * SCALE + BigInt(fraction.padEnd(8, "0") || "0");
  return negative ? -scaled : scaled;
}
const mul = (a: bigint, b: bigint) => (a * b) / SCALE;
const div = (a: bigint, b: bigint) => (b === 0n ? null : (a * SCALE) / b);
function format(scaled: bigint): string {
  const negative = scaled < 0n;
  const text = (negative ? -scaled : scaled).toString().padStart(9, "0");
  const head = text.slice(0, -8).replace(/^0+(?=\d)/, "");
  const tail = text.slice(-8).replace(/0+$/, "");
  return `${negative ? "-" : ""}${head}${tail ? `.${tail}` : ""}`;
}

/** Rounds a decimal string to 2 places (half up) for headline display. */
export function round2(value: string): string {
  const scaled = parse(value);
  if (scaled === null) return value;
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const cents = (abs + 500_000n) / 1_000_000n;
  const text = cents.toString().padStart(3, "0");
  return `${negative && cents !== 0n ? "-" : ""}${text.slice(0, -2)}.${text.slice(-2)}`;
}

export type LayerSubtotals = Record<CostingLayer, string> & { cumulative: Record<CostingLayer, string> };

const LAYERS: CostingLayer[] = ["DIRECT", "PRODUCTION", "FULL", "COMMERCIAL"];

/**
 * Estimated per-output subtotal per layer from the rows typed so far.
 * Incomplete rows contribute zero. Percent rows use the cumulative cost of
 * their base layer from the non-percent rows, mirroring the engine closely
 * enough for a live estimate.
 */
export function layerSubtotals(form: CostingForm): LayerSubtotals {
  const output = parse(form.outputQuantity) ?? SCALE;
  const totals: Record<CostingLayer, bigint> = { DIRECT: 0n, PRODUCTION: 0n, FULL: 0n, COMMERCIAL: 0n };
  const estimate = (line: CostingFormLine): bigint => {
    const quantity = parse(line.quantity);
    const unitCost = parse(line.unitCost);
    const amount = parse(line.amount);
    switch (line.kind) {
      case "COMPONENT": {
        if (quantity === null || unitCost === null) return 0n;
        const scrap = line.scrapPercent.trim() ? parse(line.scrapPercent) : 0n;
        if (scrap === null || scrap >= 100n * SCALE) return 0n;
        const gross = div(quantity, SCALE - scrap / 100n);
        return gross === null ? 0n : mul(gross, unitCost);
      }
      case "LABOR":
      case "MACHINE":
      case "DIRECT_EXPENSE":
        return quantity === null || unitCost === null ? 0n : mul(quantity, unitCost);
      case "FIXED_PER_OUTPUT":
        return amount ?? 0n;
      case "BATCH_FIXED":
        return amount === null ? 0n : (div(amount, output) ?? 0n);
      case "SEMI_VARIABLE": {
        const variable = parse(line.variableRate) ?? 0n;
        return (amount === null ? 0n : (div(amount, output) ?? 0n)) + variable;
      }
      case "STEP": {
        const capacity = parse(line.stepCapacity);
        if (amount === null || capacity === null || capacity <= 0n) return 0n;
        const steps = (output + capacity - 1n) / capacity;
        return div(amount * steps, output) ?? 0n;
      }
      case "POOL_ALLOCATION": {
        // Pool rate = pool amount / total driver quantity, times the driver per unit.
        const pool = parse(line.poolAmount);
        const total = parse(line.totalDriverQuantity);
        const perOutput = parse(line.driverQuantityPerOutput);
        if (pool === null || total === null || perOutput === null || total <= 0n) return 0n;
        return mul(div(pool, total) ?? 0n, perOutput);
      }
      default:
        return 0n;
    }
  };
  for (const line of form.lines) {
    if (line.kind.startsWith("PERCENT_")) continue;
    totals[line.layer] += estimate(line);
  }
  const cumulativeOf = (layer: CostingLayer) =>
    LAYERS.slice(0, LAYERS.indexOf(layer) + 1).reduce((sum, key) => sum + totals[key], 0n);
  for (const line of form.lines) {
    if (!line.kind.startsWith("PERCENT_")) continue;
    const percent = parse(line.percent);
    if (percent === null) continue;
    const base = line.kind === "PERCENT_OF_DIRECT" ? totals.DIRECT : cumulativeOf(line.baseLayer);
    totals[line.layer] += mul(base, percent / 100n);
  }
  const cumulative = {} as Record<CostingLayer, string>;
  let running = 0n;
  for (const layer of LAYERS) {
    running += totals[layer];
    cumulative[layer] = format(running);
  }
  return {
    DIRECT: format(totals.DIRECT),
    PRODUCTION: format(totals.PRODUCTION),
    FULL: format(totals.FULL),
    COMMERCIAL: format(totals.COMMERCIAL),
    cumulative,
  };
}

export type FieldErrorCode = "SCRAP_100" | "MARGIN_100" | "NEGATIVE" | "OUTPUT_POSITIVE";

/** Immediate per-field validation; keys are line keys or form field names. */
export function validateForm(form: CostingForm): Record<string, FieldErrorCode> {
  const errors: Record<string, FieldErrorCode> = {};
  const output = parse(form.outputQuantity);
  if (form.outputQuantity.trim() && (output === null || output <= 0n)) errors.outputQuantity = "OUTPUT_POSITIVE";
  if (form.pricingMethod === "GROSS_MARGIN_ON_PRICE") {
    const margin = parse(form.pricingPercent);
    if (margin !== null && margin >= 100n * SCALE) errors.pricingPercent = "MARGIN_100";
    else if (margin !== null && margin < 0n) errors.pricingPercent = "NEGATIVE";
  } else if (form.pricingMethod) {
    const rate = parse(form.pricingPercent);
    if (rate !== null && rate < 0n) errors.pricingPercent = "NEGATIVE";
  }
  for (const field of ["taxPercent", "userPrice"] as const) {
    const value = parse(form[field]);
    if (value !== null && value < 0n) errors[field] = "NEGATIVE";
  }
  const numericFields = ["quantity", "unitCost", "scrapPercent", "amount", "percent", "stepCapacity", "variableRate", "poolAmount", "totalDriverQuantity", "driverQuantityPerOutput"] as const;
  for (const line of form.lines) {
    const scrap = parse(line.scrapPercent);
    if (line.kind === "COMPONENT" && scrap !== null && scrap >= 100n * SCALE) {
      errors[line.key] = "SCRAP_100";
      continue;
    }
    if (numericFields.some((field) => {
      const value = parse(line[field]);
      return value !== null && value < 0n;
    })) errors[line.key] = "NEGATIVE";
  }
  return errors;
}

/** Ready starting points; amounts are placeholders the user replaces. */
export function costingTemplate(kind: "PRODUCT" | "SERVICE", unitLabel: string, labels: Record<string, string>): CostingForm {
  const form = emptyForm(unitLabel);
  form.objectKind = kind;
  form.outputQuantity = kind === "PRODUCT" ? "100" : "20";
  form.lines = kind === "PRODUCT"
    ? [
        { ...newLine("COMPONENT"), label: labels.material ?? "", quantity: "1", unitCost: "10", scrapPercent: "5" },
        { ...newLine("LABOR"), label: labels.labor ?? "", quantity: "0.5", unitCost: "20" },
        { ...newLine("BATCH_FIXED"), label: labels.setup ?? "", layer: "PRODUCTION", amount: "500" },
        { ...newLine("PERCENT_OF_DIRECT"), label: labels.overhead ?? "", percent: "15" },
      ]
    : [
        { ...newLine("LABOR"), label: labels.labor ?? "", quantity: "2", unitCost: "30" },
        { ...newLine("FIXED_PER_OUTPUT"), label: labels.tools ?? "", layer: "PRODUCTION", amount: "5" },
        { ...newLine("PERCENT_OF_LAYER"), label: labels.admin ?? "", layer: "FULL", baseLayer: "PRODUCTION", percent: "10" },
        { ...newLine("PERCENT_OF_LAYER"), label: labels.marketing ?? "", layer: "COMMERCIAL", baseLayer: "FULL", percent: "5" },
      ];
  return form;
}

type CsvResult = {
  lines: Array<{ label: string; kind: string; layer: string; amountPerOutput: string; totalAmount: string }>;
  layers: { directPerOutput: string; productionOrDeliveryPerOutput: string; fullPerOutput: string; commercialPerOutput: string | null };
  pricing: null | { priceExTaxPerOutput: string; priceIncTaxPerOutput: string };
};

const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`;

/** Excel-ready CSV (UTF-8 BOM added by the caller, like the reports page). */
export function costingCsv(copy: Record<string, string>, result: CsvResult, currency: string): string {
  const rows: string[][] = [
    [copy.lineLabel ?? "label", copy.lineKind ?? "kind", copy.lineLayer ?? "layer", `${copy.perUnit ?? "per unit"} (${currency})`, `${copy.batchTotal ?? "batch"} (${currency})`],
    ...result.lines.map((line) => [line.label, copy[line.kind] ?? line.kind, copy[line.layer] ?? line.layer, line.amountPerOutput, line.totalAmount]),
    [],
    [copy.directCost ?? "direct", "", "", result.layers.directPerOutput, ""],
    [copy.productionCost ?? "production", "", "", result.layers.productionOrDeliveryPerOutput, ""],
    [copy.fullCost ?? "full", "", "", result.layers.fullPerOutput, ""],
    ...(result.layers.commercialPerOutput ? [[copy.COMMERCIAL ?? "commercial", "", "", result.layers.commercialPerOutput, ""]] : []),
    ...(result.pricing ? [
      [copy.suggestedPrice ?? "price", "", "", result.pricing.priceExTaxPerOutput, ""],
      [copy.priceIncTax ?? "price inc tax", "", "", result.pricing.priceIncTaxPerOutput, ""],
    ] : []),
  ];
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
