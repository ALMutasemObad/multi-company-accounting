// ADR-061: scenario comparison on top of the existing sensitivity support in
// the preview contract. A scenario is a percent change applied to one form
// line (or every line), optionally with a different batch quantity or pricing
// percent. Nothing is saved: scenarios ride inside one preview request.
import { percentToRate, type CostingForm, type CostingRequest } from "./costing-form";

export type ScenarioDraft = {
  key: string;
  label: string;
  /** Index into form.lines, or -1 for every line. */
  lineIndex: number;
  /** Signed percent change, e.g. "10" or "-5". */
  percentChange: string;
  outputQuantity: string;
  pricingPercent: string;
};

export type SensitivityScenario = {
  id: string;
  label: string;
  adjustments: Array<Record<string, string>>;
  outputQuantity?: string;
  pricingRate?: string;
};

let scenarioCounter = 0;
export function newScenario(label: string): ScenarioDraft {
  scenarioCounter += 1;
  return {
    key: `scenario-${Date.now().toString(36)}-${scenarioCounter}`,
    label,
    lineIndex: -1,
    percentChange: "10",
    outputQuantity: "",
    pricingPercent: "",
  };
}

const SIGNED_DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]{1,8})?$/;
const DECIMAL = /^(0|[1-9][0-9]*)(\.[0-9]{1,8})?$/;

/** "10" -> "1.1", "-5" -> "0.95", by exact decimal-point arithmetic. */
export function percentChangeToMultiplier(percentChange: string): string | null {
  const value = percentChange.trim();
  if (!SIGNED_DECIMAL.test(value)) return null;
  const negative = value.startsWith("-");
  const rate = percentToRate(negative ? value.slice(1) : value);
  if (rate === null) return null;
  // multiplier = 1 +/- rate, computed on scaled integers (8 decimal places).
  const [whole = "0", fraction = ""] = rate.split(".");
  const scaled = BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, "0").slice(0, 8) || "0");
  const result = negative ? 100_000_000n - scaled : 100_000_000n + scaled;
  if (result < 0n) return null;
  const text = result.toString().padStart(9, "0");
  const head = text.slice(0, -8).replace(/^0+(?=\d)/, "");
  const tail = text.slice(-8).replace(/0+$/, "");
  return tail ? `${head}.${tail}` : head;
}

const multiplierFieldFor = (kind: string) =>
  ["COMPONENT", "LABOR", "MACHINE", "DIRECT_EXPENSE"].includes(kind)
    ? "unitCostMultiplier"
    : kind === "PERCENT_OF_DIRECT"
      ? "percentageOfDirectRateMultiplier"
      : kind === "PERCENT_OF_LAYER"
        ? "percentageOfLayerRateMultiplier"
        : kind === "POOL_ALLOCATION"
          ? "poolAmountMultiplier"
          : "amountMultiplier";

/**
 * Builds sensitivity scenarios from the form lines. Returns null when any
 * scenario is malformed (bad percent, unknown line, bad overrides).
 * Line ids match formToRequest's L1..Ln naming.
 */
export function buildScenarios(form: CostingForm, drafts: ScenarioDraft[]): SensitivityScenario[] | null {
  const scenarios: SensitivityScenario[] = [];
  for (const [index, draft] of drafts.entries()) {
    const multiplier = percentChangeToMultiplier(draft.percentChange);
    if (multiplier === null) return null;
    const targets = draft.lineIndex === -1 ? form.lines.map((_, i) => i) : [draft.lineIndex];
    if (!targets.length || targets.some((i) => i < 0 || i >= form.lines.length)) return null;
    const scenario: SensitivityScenario = {
      id: `S${index + 1}`,
      label: draft.label.trim() || `S${index + 1}`,
      adjustments: targets.map((i) => ({
        clientLineId: `L${i + 1}`,
        [multiplierFieldFor(form.lines[i]!.kind)]: multiplier,
      })),
    };
    if (draft.outputQuantity.trim()) {
      if (!DECIMAL.test(draft.outputQuantity.trim())) return null;
      scenario.outputQuantity = draft.outputQuantity.trim();
    }
    if (draft.pricingPercent.trim()) {
      const rate = percentToRate(draft.pricingPercent);
      if (rate === null) return null;
      scenario.pricingRate = rate;
    }
    scenarios.push(scenario);
  }
  return scenarios;
}

/** Attaches scenarios to a preview request without mutating the original. */
export function withScenarios(
  request: CostingRequest,
  form: CostingForm,
  drafts: ScenarioDraft[],
): (CostingRequest & { sensitivity: SensitivityScenario[] }) | null {
  const sensitivity = buildScenarios(form, drafts);
  return sensitivity ? { ...request, sensitivity } : null;
}
