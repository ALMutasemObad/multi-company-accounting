import { useState } from "react";
import { ApiError } from "../api";
import { signedInCostingPreview, type CostingPreview } from "./costing-preview";
import { formatMoney } from "../domain";
import type { costingCopy } from "../i18n/locales/costing";
import { Button } from "../ui";
import { formToRequest, type CostingForm } from "./costing-form";
import { newScenario, withScenarios, type ScenarioDraft } from "./scenario-compare";

// ADR-061: compare what-if scenarios against the current form. The scenarios
// ride inside one unsaved preview request (sensitivity in the contract);
// nothing here saves a card or touches the ledger.
type Copy = (typeof costingCopy)[keyof typeof costingCopy];

type SensitivityResult = {
  id: string;
  label: string;
  fullPerOutput: string;
  fullPerOutputDifference: string;
  fullPerOutputDifferenceRate: string | null;
  priceExTaxPerOutput: string | null;
  priceDifference: string | null;
  breakEvenUnits: string | null;
};
type PreviewResult = {
  layers: { fullPerOutput: string };
  pricing: null | { priceExTaxPerOutput: string };
  breakEven: null | { breakEvenUnits: string | null };
  sensitivity: SensitivityResult[];
};

const signed = (value: string | null | undefined, currency: string) => {
  if (!value) return "—";
  const sign = value.startsWith("-") ? "" : "+";
  return `${sign}${formatMoney(value)} ${currency}`;
};
const percentText = (rate: string | null | undefined) => {
  if (!rate) return "—";
  const percent = Number(rate) * 100;
  return Number.isFinite(percent) ? `${percent >= 0 ? "+" : ""}${percent.toFixed(2)}%` : "—";
};

export function ScenarioComparePanel({ copy, form, preview = signedInCostingPreview }: { copy: Copy; form: CostingForm; preview?: CostingPreview }) {
  const [drafts, setDrafts] = useState<ScenarioDraft[]>(() => [
    { ...newScenario(copy.scenarioUp), percentChange: "10" },
    { ...newScenario(copy.scenarioDown), percentChange: "-10" },
  ]);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const currency = form.currencyCode.trim().toUpperCase() || "SAR";
  const money = (value: string | null | undefined) => (value ? `${formatMoney(value)} ${currency}` : "—");

  const setDraft = (key: string, patch: Partial<ScenarioDraft>) =>
    setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));

  async function compare() {
    const base = formToRequest(form, (kind) => copy[kind]);
    const body = base && withScenarios(base, form, drafts);
    if (!body) { setError(copy.scenarioInvalid); return; }
    setBusy(true);
    try {
      setResult(await preview<PreviewResult>(body));
      setError("");
    } catch (cause) {
      setResult(null);
      setError(cause instanceof ApiError ? cause.message || copy.calcError : copy.calcError);
    } finally { setBusy(false); }
  }

  return <div className="costing-scenarios">
    <h3>{copy.scenarioTitle}</h3>
    <p className="muted">{copy.scenarioHint}</p>
    <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.scenarioTitle}><table className="data-table costing-stack">
      <thead><tr><th>{copy.scenarioName}</th><th>{copy.scenarioTarget}</th><th>{copy.scenarioPercent}</th><th>{copy.scenarioOutputQuantity}</th><th>{copy.scenarioPricingPercent}</th><th></th></tr></thead>
      <tbody>{drafts.map((draft) => <tr key={draft.key}>
        <td data-label={copy.scenarioName}><input aria-label={copy.scenarioName} value={draft.label} maxLength={200} onChange={(event) => setDraft(draft.key, { label: event.target.value })} /></td>
        <td data-label={copy.scenarioTarget}><select aria-label={copy.scenarioTarget} value={draft.lineIndex} onChange={(event) => setDraft(draft.key, { lineIndex: Number(event.target.value) })}>
          <option value={-1}>{copy.scenarioAllLines}</option>
          {form.lines.map((line, index) => <option key={line.key} value={index}>{line.label.trim() || copy[line.kind]}</option>)}
        </select></td>
        <td data-label={copy.scenarioPercent}><input aria-label={copy.scenarioPercent} dir="ltr" inputMode="decimal" value={draft.percentChange} onChange={(event) => setDraft(draft.key, { percentChange: event.target.value })} /></td>
        <td data-label={copy.scenarioOutputQuantity}><input aria-label={copy.scenarioOutputQuantity} dir="ltr" inputMode="decimal" value={draft.outputQuantity} onChange={(event) => setDraft(draft.key, { outputQuantity: event.target.value })} /></td>
        <td data-label={copy.scenarioPricingPercent}><input aria-label={copy.scenarioPricingPercent} dir="ltr" inputMode="decimal" value={draft.pricingPercent} onChange={(event) => setDraft(draft.key, { pricingPercent: event.target.value })} /></td>
        <td className="costing-row-action"><Button variant="ghost" icon="ban" aria-label={copy.scenarioRemove} title={copy.scenarioRemove} onClick={() => setDrafts((current) => current.filter((item) => item.key !== draft.key))} /></td>
      </tr>)}</tbody>
    </table></div>
    <div className="toolbar">
      <Button variant="secondary" icon="plus" onClick={() => setDrafts((current) => [...current, newScenario(`${copy.scenarioName} ${current.length + 1}`)])}>{copy.scenarioAdd}</Button>
      <Button icon="check" disabled={busy || !drafts.length} onClick={() => void compare()}>{busy ? copy.calculating : copy.scenarioCompare}</Button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {result && <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.scenarioResults}><table className="data-table costing-stack">
      <thead><tr><th>{copy.scenarioName}</th><th>{copy.fullCost}</th><th>{copy.scenarioFullDiff}</th><th>{copy.suggestedPrice}</th><th>{copy.scenarioPriceDiff}</th><th>{copy.breakEven}</th></tr></thead>
      <tbody>
        <tr>
          <td data-label={copy.scenarioName}><strong>{copy.scenarioBase}</strong></td>
          <td data-label={copy.fullCost} dir="ltr">{money(result.layers.fullPerOutput)}</td>
          <td data-label={copy.scenarioFullDiff} dir="ltr">—</td>
          <td data-label={copy.suggestedPrice} dir="ltr">{money(result.pricing?.priceExTaxPerOutput)}</td>
          <td data-label={copy.scenarioPriceDiff} dir="ltr">—</td>
          <td data-label={copy.breakEven} dir="ltr">{result.breakEven?.breakEvenUnits ?? "—"}</td>
        </tr>
        {result.sensitivity.map((scenario) => <tr key={scenario.id}>
          <td data-label={copy.scenarioName}>{scenario.label}</td>
          <td data-label={copy.fullCost} dir="ltr">{money(scenario.fullPerOutput)}</td>
          <td data-label={copy.scenarioFullDiff} dir="ltr">{signed(scenario.fullPerOutputDifference, currency)} ({percentText(scenario.fullPerOutputDifferenceRate)})</td>
          <td data-label={copy.suggestedPrice} dir="ltr">{money(scenario.priceExTaxPerOutput)}</td>
          <td data-label={copy.scenarioPriceDiff} dir="ltr">{signed(scenario.priceDifference, currency)}</td>
          <td data-label={copy.breakEven} dir="ltr">{scenario.breakEvenUnits ?? "—"}</td>
        </tr>)}
      </tbody>
    </table></div>}
  </div>;
}
