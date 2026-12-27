import { useCallback, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { ApiError, api } from "../api";
import { useAuthorization } from "../authorization-context";
import { formatMoney } from "../domain";
import { localizedCopyFor, translate as t, useI18n } from "../i18n";
import { costingCopy } from "../i18n/locales/costing";
import type { ListResponse } from "../types";
import { Button, EmptyState, PageHeader, Pagination, Spinner } from "../ui";
import {
  costingKinds,
  costingLayers,
  emptyForm,
  formToRequest,
  lineFields,
  newLine,
  pricingBasisExcludesHigherLayer,
  requestToForm,
  type CostingForm,
  type CostingFormLine,
  type CostingRequest,
} from "./costing-form";
import { ScenarioComparePanel } from "./ScenarioComparePanel";
import { signedInCostingPreview, type CostingPreview } from "./costing-preview";
import { costingCsv, costingTemplate, layerSubtotals, round2, validateForm, type FieldErrorCode } from "./costing-ux";

// ADR-061: the costing calculator. A preview saves nothing; a saved cost card
// keeps the request and its result is recomputed whenever it is opened.
export type Notice = (message: string, tone?: "success" | "error") => void;
export type Copy = (typeof costingCopy)[keyof typeof costingCopy];

type CalculatedLine = {
  clientLineId: string;
  label: string;
  kind: string;
  layer: string;
  amountPerOutput: string;
  totalAmount: string;
  poolRate?: string;
  unallocatedPoolAmount?: string;
};
type CostingResult = {
  lines: CalculatedLine[];
  layers: { directPerOutput: string; variablePerOutput: string; productionOrDeliveryPerOutput: string; fullPerOutput: string; commercialPerOutput: string | null };
  pricing: null | {
    basisLayer: string;
    basisCostPerOutput: string;
    priceExTaxPerOutput: string;
    priceIncTaxPerOutput: string;
    actualGrossMarginRate: string | null;
    userPriceExTaxPerOutput: string | null;
    userPriceActualGrossMarginRate: string | null;
  };
  breakEven: null | { breakEvenWholeUnits: string | null; unavailableReason: string | null };
  warnings: Array<{ code: string; path: string }>;
};
type CostingCard = {
  id: string;
  name: string;
  objectKind: "PRODUCT" | "SERVICE";
  currencyCode: string;
  fullCostPerOutput: string;
  priceExTaxPerOutput: string | null;
  status: "ACTIVE" | "ARCHIVED";
  version: number;
  updatedAt: string;
};
type CostingCardDetail = CostingCard & { calculation: CostingRequest; result: CostingResult };

const errorText = (copy: Copy, cause: unknown, fallback: string) => {
  if (cause instanceof ApiError) {
    if (cause.status === 409) return copy.versionConflict;
    const reason = cause.reason as keyof Copy | undefined;
    if (reason && reason.startsWith("COSTING_") && reason in copy) return copy[reason] as string;
    return cause.message || fallback;
  }
  return cause instanceof Error ? cause.message : fallback;
};
const percentText = (rate: string | null | undefined) => {
  if (!rate) return "—";
  const percent = Number(rate) * 100;
  return Number.isFinite(percent) ? `${percent.toFixed(2)}%` : "—";
};

// On a narrow screen each table row becomes a card, and data-label names each
// field (styles.css, .costing-stack); a cell with nothing to enter is hidden there.
const stackCell = (label: string | null) => (label ? { "data-label": label } : { className: "costing-na" });

const fieldErrorText = (copy: Copy, code: FieldErrorCode | undefined) =>
  code === "SCRAP_100" ? copy.fieldScrap100 : code === "MARGIN_100" ? copy.fieldMargin100
  : code === "NEGATIVE" ? copy.fieldNegative : code === "OUTPUT_POSITIVE" ? copy.fieldOutputPositive : "";

export function CostingPage({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { locale } = useI18n();
  const copy = localizedCopyFor(costingCopy, locale, "ar");
  const canCalculate = permissionSet.has("costing.calculate");
  const canView = permissionSet.has("costing.view");
  const tabs = [...(canCalculate ? ["calculator" as const] : []), ...(canView ? ["cards" as const] : [])];
  const [selectedTab, setTab] = useState<"calculator" | "cards">("calculator");
  const tab = tabs.includes(selectedTab) ? selectedTab : tabs[0];
  const [form, setForm] = useState<CostingForm>(() => emptyForm(copy.defaultUnit));
  const [editing, setEditing] = useState<CostingCard | null>(null);

  const openCard = useCallback(async (id: string) => {
    try {
      const card = await api<CostingCardDetail>(`/costing/cards/${id}`);
      setForm(requestToForm(card.calculation));
      setEditing(card);
      setTab("calculator");
    } catch (cause) {
      notify(errorText(copy, cause, copy.loadError), "error");
    }
  }, [copy, notify]);

  return <section className="workspace-page costing-page">
    <PageHeader kicker={copy.kicker} title={copy.title} description={copy.description} />
    {tabs.length > 1 && <div className="section-tabs" role="tablist" aria-label={copy.tabsLabel}>
      {tabs.map((value) => <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? "active" : ""} onClick={() => setTab(value)}>{value === "calculator" ? copy.calculatorTab : copy.cardsTab}</button>)}
    </div>}
    {tab === "calculator" && <CostingCalculator copy={copy} form={form} setForm={setForm} editing={editing} setEditing={setEditing} notify={notify} canSave={permissionSet.has("costing.manage")} />}
    {tab === "cards" && <CostingCards copy={copy} notify={notify} onOpen={openCard} canManage={permissionSet.has("costing.manage")} />}
  </section>;
}

export function CostingCalculator({ copy, form, setForm, editing, setEditing, notify, canSave, preview = signedInCostingPreview, notice }: {
  copy: Copy;
  form: CostingForm;
  setForm: (update: (current: CostingForm) => CostingForm) => void;
  editing: CostingCard | null;
  setEditing: (card: CostingCard | null) => void;
  notify: Notice;
  canSave: boolean;
  preview?: CostingPreview;
  notice?: string;
}) {
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [result, setResult] = useState<CostingResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "calculate" | "save">("");

  const request = () => formToRequest(form, (kind) => copy[kind]);
  const fieldErrors = validateForm(form);
  const subtotals = layerSubtotals(form);
  const setLine = (key: string, patch: Partial<CostingFormLine>) =>
    setForm((current) => ({ ...current, lines: current.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)) }));

  async function calculate() {
    const body = request();
    if (!body) { setError(form.lines.length ? copy.invalidNumber : copy.needLine); return; }
    setBusy("calculate");
    try {
      setResult(await preview<CostingResult>(body));
      setError("");
    } catch (cause) {
      setResult(null);
      setError(errorText(copy, cause, copy.calcError));
    } finally { setBusy(""); }
  }

  async function save() {
    const body = request();
    if (!body) { setError(form.lines.length ? copy.invalidNumber : copy.needLine); return; }
    let name = editing?.name;
    if (!editing) {
      const answer = await askAction({ title: t("tradeAction.costingSave.title"), message: t("tradeAction.costingSave.message"), confirmLabel: t("tradeAction.costingSave.confirm"), reason: { label: copy.cardName, minLength: 1 } });
      if (!answer) return;
      name = answer.reason;
    }
    setBusy("save");
    try {
      const card = editing
        ? await api<CostingCardDetail>(`/costing/cards/${editing.id}`, { method: "PATCH", body: JSON.stringify({ version: editing.version, calculation: body }) })
        : await api<CostingCardDetail>("/costing/cards", { method: "POST", body: JSON.stringify({ name, calculation: body }) });
      setEditing(card);
      setResult(card.result);
      setError("");
      notify(editing ? copy.updated : copy.saved);
    } catch (cause) {
      notify(errorText(copy, cause, copy.calcError), "error");
    } finally { setBusy(""); }
  }

  function reset() {
    setForm(() => emptyForm(copy.defaultUnit));
    setEditing(null);
    setResult(null);
    setError("");
  }

  return <div className="costing-calculator">
    <p className="inline-notice neutral" role="note">{notice ?? copy.notice}</p>
    {editing && <p className="muted">{copy.editing.replace("{name}", editing.name)}</p>}
    <div className="form-grid">
      <label><span>{copy.objectKind}</span><select value={form.objectKind} onChange={(event) => setForm((current) => ({ ...current, objectKind: event.target.value as CostingForm["objectKind"] }))}>
        <option value="PRODUCT">{copy.PRODUCT}</option><option value="SERVICE">{copy.SERVICE}</option>
      </select></label>
      <label><span>{copy.outputQuantity}</span><input dir="ltr" inputMode="decimal" aria-invalid={Boolean(fieldErrors.outputQuantity)} value={form.outputQuantity} onChange={(event) => setForm((current) => ({ ...current, outputQuantity: event.target.value }))} />{fieldErrors.outputQuantity && <small className="form-error" role="alert">{fieldErrorText(copy, fieldErrors.outputQuantity)}</small>}</label>
      <label><span>{copy.outputUnit}</span><input value={form.outputUnitLabel} maxLength={50} onChange={(event) => setForm((current) => ({ ...current, outputUnitLabel: event.target.value }))} /></label>
      <label><span>{copy.currency}</span><input dir="ltr" value={form.currencyCode} maxLength={3} onChange={(event) => setForm((current) => ({ ...current, currencyCode: event.target.value.toUpperCase() }))} /></label>
    </div>

    <h3>{copy.linesTitle}</h3>
    <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.linesTitle}><table className="data-table costing-lines costing-stack">
      <thead><tr><th>{copy.lineLabel}</th><th>{copy.lineKind}</th><th>{copy.lineLayer}</th><th>{copy.quantity}</th><th>{copy.unitCost}</th><th>{copy.scrapPercent}</th><th>{copy.amount}</th><th>{copy.percent}</th><th></th></tr></thead>
      <tbody>{form.lines.map((line) => {
        const fields = lineFields(line.kind);
        return <tr key={line.key}>
          <td data-label={copy.lineLabel}><input aria-label={copy.lineLabel} value={line.label} maxLength={200} placeholder={copy[line.kind]} onChange={(event) => setLine(line.key, { label: event.target.value })} />{fieldErrors[line.key] && <small className="form-error" role="alert">{fieldErrorText(copy, fieldErrors[line.key])}</small>}</td>
          <td data-label={copy.lineKind}><select aria-label={copy.lineKind} value={line.kind} onChange={(event) => { const kind = event.target.value as CostingFormLine["kind"]; setLine(line.key, { kind, layer: kind.startsWith("PERCENT_") && line.layer === "DIRECT" ? "FULL" : kind === "POOL_ALLOCATION" && line.layer === "DIRECT" ? "PRODUCTION" : line.layer }); }}>
            {costingKinds.map((kind) => <option key={kind} value={kind}>{copy[kind]}</option>)}
          </select></td>
          <td data-label={copy.lineLayer}><select aria-label={copy.lineLayer} value={line.layer} onChange={(event) => setLine(line.key, { layer: event.target.value as CostingFormLine["layer"] })}>
            {costingLayers.map((layer) => <option key={layer} value={layer}>{copy[layer]}</option>)}
          </select></td>
          <td {...stackCell(fields.pool ? copy.driverQuantityPerOutput : fields.quantity ? copy.quantity : fields.stepCapacity ? copy.stepCapacity : fields.variableRate ? copy.variableRate : null)}>{fields.pool ? <input aria-label={copy.driverQuantityPerOutput} placeholder={copy.driverQuantityPerOutput} dir="ltr" inputMode="decimal" value={line.driverQuantityPerOutput} onChange={(event) => setLine(line.key, { driverQuantityPerOutput: event.target.value })} /> : fields.quantity ? <input aria-label={copy.quantity} dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => setLine(line.key, { quantity: event.target.value })} /> : fields.stepCapacity ? <input aria-label={copy.stepCapacity} placeholder={copy.stepCapacity} dir="ltr" inputMode="decimal" value={line.stepCapacity} onChange={(event) => setLine(line.key, { stepCapacity: event.target.value })} /> : fields.variableRate ? <input aria-label={copy.variableRate} placeholder={copy.variableRate} dir="ltr" inputMode="decimal" value={line.variableRate} onChange={(event) => setLine(line.key, { variableRate: event.target.value })} /> : "—"}</td>
          <td {...stackCell(fields.pool ? copy.totalDriverQuantity : fields.unitCost ? copy.unitCost : fields.baseLayer ? copy.baseLayer : null)}>{fields.pool ? <input aria-label={copy.totalDriverQuantity} placeholder={copy.totalDriverQuantity} dir="ltr" inputMode="decimal" value={line.totalDriverQuantity} onChange={(event) => setLine(line.key, { totalDriverQuantity: event.target.value })} /> : fields.unitCost ? <input aria-label={copy.unitCost} dir="ltr" inputMode="decimal" value={line.unitCost} onChange={(event) => setLine(line.key, { unitCost: event.target.value })} /> : fields.baseLayer ? <select aria-label={copy.baseLayer} value={line.baseLayer} onChange={(event) => setLine(line.key, { baseLayer: event.target.value as CostingFormLine["layer"] })}>{costingLayers.map((layer) => <option key={layer} value={layer}>{copy.baseLayer}: {copy[layer]}</option>)}</select> : "—"}</td>
          <td {...stackCell(fields.scrap ? copy.scrapPercent : null)}>{fields.scrap ? <input aria-label={copy.scrapPercent} dir="ltr" inputMode="decimal" value={line.scrapPercent} onChange={(event) => setLine(line.key, { scrapPercent: event.target.value })} /> : "—"}</td>
          <td {...stackCell(fields.pool ? copy.poolAmount : fields.amount ? (line.kind === "SEMI_VARIABLE" ? copy.periodFixed : copy.amount) : null)}>{fields.pool ? <input aria-label={copy.poolAmount} placeholder={copy.poolAmount} dir="ltr" inputMode="decimal" value={line.poolAmount} onChange={(event) => setLine(line.key, { poolAmount: event.target.value })} /> : fields.amount ? <input aria-label={line.kind === "SEMI_VARIABLE" ? copy.periodFixed : copy.amount} placeholder={line.kind === "SEMI_VARIABLE" ? copy.periodFixed : undefined} dir="ltr" inputMode="decimal" value={line.amount} onChange={(event) => setLine(line.key, { amount: event.target.value })} /> : "—"}</td>
          <td {...stackCell(fields.pool ? copy.denominatorKind : fields.percent ? copy.percent : null)}>{fields.pool ? <select aria-label={copy.denominatorKind} value={line.denominatorKind} onChange={(event) => setLine(line.key, { denominatorKind: event.target.value as CostingFormLine["denominatorKind"] })}>{(["PLANNED", "NORMAL", "ACTUAL"] as const).map((kind) => <option key={kind} value={kind}>{copy.denominatorKind}: {copy[kind]}</option>)}</select> : fields.percent ? <input aria-label={copy.percent} dir="ltr" inputMode="decimal" value={line.percent} onChange={(event) => setLine(line.key, { percent: event.target.value })} /> : "—"}</td>
          <td className="costing-row-action"><Button variant="ghost" icon="ban" aria-label={copy.removeLine} title={copy.removeLine} onClick={() => setForm((current) => ({ ...current, lines: current.lines.filter((item) => item.key !== line.key) }))} /></td>
        </tr>;
      })}</tbody>
    </table></div>
    <div className="toolbar">
      <Button variant="secondary" icon="plus" onClick={() => setForm((current) => ({ ...current, lines: [...current.lines, newLine()] }))}>{copy.addLine}</Button>
      <Button variant="ghost" onClick={() => { setForm(() => costingTemplate("PRODUCT", copy.defaultUnit, { material: copy.templateMaterial, labor: copy.templateLabor, setup: copy.templateSetup, overhead: copy.templateOverhead })); setEditing(null); setResult(null); }}>{copy.templateProduct}</Button>
      <Button variant="ghost" onClick={() => { setForm(() => costingTemplate("SERVICE", copy.defaultUnit, { labor: copy.templateLabor, tools: copy.templateTools, admin: copy.templateAdmin, marketing: copy.templateMarketing })); setEditing(null); setResult(null); }}>{copy.templateService}</Button>
    </div>
    <div className="metric-grid" aria-label={copy.liveSubtotals}>
      {costingLayers.map((layer) => <div className="metric-card" key={layer}><span>{copy[layer]}</span><strong dir="ltr">{formatMoney(round2(subtotals[layer]))} {form.currencyCode}</strong><small>{copy.fullCost}: {formatMoney(round2(subtotals.cumulative[layer]))}</small></div>)}
    </div>
    <p className="muted">{copy.liveSubtotals} — {copy.estimateNote}</p>

    <h3>{copy.pricingTitle}</h3>
    <div className="form-grid">
      <label><span>{copy.pricingMethod}</span><select value={form.pricingMethod} onChange={(event) => setForm((current) => ({ ...current, pricingMethod: event.target.value as CostingForm["pricingMethod"] }))}>
        <option value="GROSS_MARGIN_ON_PRICE">{copy.GROSS_MARGIN_ON_PRICE}</option><option value="MARKUP_ON_COST">{copy.MARKUP_ON_COST}</option><option value="">{copy.noPricing}</option>
      </select></label>
      {form.pricingMethod && <>
        <label><span>{copy.pricingBasis}</span><select value={form.pricingBasis} onChange={(event) => setForm((current) => ({ ...current, pricingBasis: event.target.value as CostingForm["pricingBasis"] }))}>
          <option value="">{copy.pricingBasisAuto}</option>
          {costingLayers.map((layer) => <option key={layer} value={layer}>{copy[layer]}</option>)}
        </select></label>
        <label><span>{copy.pricingRate}</span><input dir="ltr" inputMode="decimal" aria-invalid={Boolean(fieldErrors.pricingPercent)} value={form.pricingPercent} onChange={(event) => setForm((current) => ({ ...current, pricingPercent: event.target.value }))} />{fieldErrors.pricingPercent && <small className="form-error" role="alert">{fieldErrorText(copy, fieldErrors.pricingPercent)}</small>}</label>
        <label><span>{copy.taxPercent}</span><input dir="ltr" inputMode="decimal" value={form.taxPercent} onChange={(event) => setForm((current) => ({ ...current, taxPercent: event.target.value }))} /></label>
        <label><span>{copy.userPrice}</span><input dir="ltr" inputMode="decimal" value={form.userPrice} onChange={(event) => setForm((current) => ({ ...current, userPrice: event.target.value }))} /></label>
      </>}
    </div>
    {form.pricingMethod && pricingBasisExcludesHigherLayer(form) && <div className="inline-notice warning" role="status">{copy.pricingBasisExcludes}</div>}

    <div className="toolbar">
      <Button icon="check" disabled={busy !== ""} onClick={() => void calculate()}>{busy === "calculate" ? copy.calculating : copy.calculate}</Button>
      {canSave && <Button variant="secondary" disabled={busy !== ""} onClick={() => void save()}>{busy === "save" ? copy.saving : editing ? copy.saveChanges : copy.saveCard}</Button>}
      <Button variant="ghost" disabled={busy !== ""} onClick={reset}>{copy.newCalculation}</Button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {result && <CostingResultView copy={copy} result={result} currency={form.currencyCode} />}
    <ScenarioComparePanel copy={copy} form={form} preview={preview} />
    {actionDialog}
  </div>;
}

function CostingResultView({ copy, result, currency }: { copy: Copy; result: CostingResult; currency: string }) {
  const money = (value: string | null | undefined) => (value ? `${formatMoney(value)} ${currency}` : "—");
  const money2 = (value: string | null | undefined) => (value ? `${formatMoney(round2(value))} ${currency}` : "—");
  function exportCsv() {
    const blob = new Blob(["\uFEFF", costingCsv(copy as unknown as Record<string, string>, result, currency)], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "costing-card.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  const breakEven = result.breakEven
    ? result.breakEven.breakEvenWholeUnits ? copy.breakEvenUnits.replace("{units}", result.breakEven.breakEvenWholeUnits) : copy.noBreakEven
    : "—";
  return <div className="costing-result">
    <h3>{copy.resultsTitle}</h3>
    <div className="toolbar"><Button variant="secondary" onClick={exportCsv}>{copy.exportCsv}</Button></div>
    <div className="metric-grid">
      <div className="metric-card"><span>{copy.directCost}</span><strong dir="ltr">{money2(result.layers.directPerOutput)}</strong></div>
      <div className="metric-card"><span>{copy.productionCost}</span><strong dir="ltr">{money2(result.layers.productionOrDeliveryPerOutput)}</strong></div>
      <div className="metric-card"><span>{copy.fullCost}</span><strong dir="ltr">{money2(result.layers.fullPerOutput)}</strong><small>{copy.variableCost}: {money2(result.layers.variablePerOutput)}</small>{result.layers.commercialPerOutput && <small>{copy.commercialCost}: {money2(result.layers.commercialPerOutput)}</small>}</div>
      <div className="metric-card"><span>{copy.suggestedPrice}</span><strong dir="ltr">{money2(result.pricing?.priceExTaxPerOutput)}</strong><small>{copy.priceIncTax}: {money2(result.pricing?.priceIncTaxPerOutput)}</small>{result.pricing && <small>{copy.pricingBasis}: {(copy as Record<string, string>)[result.pricing.basisLayer] ?? result.pricing.basisLayer} ({money(result.pricing.basisCostPerOutput)})</small>}</div>
      <div className="metric-card"><span>{copy.actualMargin}</span><strong dir="ltr">{percentText(result.pricing?.actualGrossMarginRate)}</strong>{result.pricing?.userPriceExTaxPerOutput && <small>{copy.userMargin}: {percentText(result.pricing.userPriceActualGrossMarginRate)}</small>}</div>
      <div className="metric-card"><span>{copy.breakEven}</span><strong>{breakEven}</strong></div>
    </div>
    <h3>{copy.lineResults}</h3>
    <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.lineResults}><table className="data-table costing-stack">
      <thead><tr><th>{copy.lineLabel}</th><th>{copy.lineKind}</th><th>{copy.lineLayer}</th><th>{copy.perUnit}</th><th>{copy.batchTotal}</th></tr></thead>
      <tbody>{result.lines.map((line) => <tr key={line.clientLineId}>
        <td data-label={copy.lineLabel}>{line.label}{line.poolRate && <small> {copy.poolRate}: <span dir="ltr">{money(line.poolRate)}</span>{line.unallocatedPoolAmount && <> · {copy.unallocatedPool}: <span dir="ltr">{money(line.unallocatedPoolAmount)}</span></>}</small>}</td>
        <td data-label={copy.lineKind}>{(copy as Record<string, string>)[line.kind] ?? line.kind}</td>
        <td data-label={copy.lineLayer}>{(copy as Record<string, string>)[line.layer] ?? line.layer}</td>
        <td data-label={copy.perUnit} dir="ltr">{money(line.amountPerOutput)}</td>
        <td data-label={copy.batchTotal} dir="ltr">{money(line.totalAmount)}</td>
      </tr>)}</tbody>
    </table></div>
    {result.warnings.length > 0 && <div className="inline-notice warning" role="status"><strong>{copy.warnings}</strong><ul>{result.warnings.map((warning) => <li key={`${warning.code}-${warning.path}`}>{(copy as Record<string, string>)[warning.code] ?? warning.code}</li>)}</ul></div>}
  </div>;
}

function CostingCards({ copy, notify, onOpen, canManage }: { copy: Copy; notify: Notice; onOpen: (id: string) => Promise<void>; canManage: boolean }) {
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [items, setItems] = useState<CostingCard[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), pageSize: "20", status, ...(search.trim() ? { search: search.trim() } : {}) });
    api<ListResponse<CostingCard>>(`/costing/cards?${query}`)
      .then((list) => { if (active) { setItems(list.data); setMeta(list.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(errorText(copy, cause, copy.loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [copy, page, revision, search, status]);

  async function duplicate(card: CostingCard) {
    try {
      const detail = await api<CostingCardDetail>(`/costing/cards/${card.id}`);
      const answer = await askAction({ title: t("tradeAction.costingDuplicate.title"), message: t("tradeAction.costingDuplicate.message"), confirmLabel: t("tradeAction.costingDuplicate.confirm"), reason: { label: copy.cardName, minLength: 1, initial: `${card.name} — ${copy.copySuffix}` } });
      if (!answer) return;
      const name = answer.reason;
      await api("/costing/cards", { method: "POST", body: JSON.stringify({ name, calculation: detail.calculation }) });
      notify(copy.duplicated);
      setLoading(true);
      setRevision((value) => value + 1);
    } catch (cause) { notify(errorText(copy, cause, copy.loadError), "error"); }
  }

  async function toggle(card: CostingCard) {
    try {
      await api(`/costing/cards/${card.id}/${card.status === "ACTIVE" ? "archive" : "restore"}`, { method: "POST", body: JSON.stringify({ version: card.version }) });
      notify(card.status === "ACTIVE" ? copy.archived : copy.restored);
      setLoading(true);
      setRevision((value) => value + 1);
    } catch (cause) { notify(errorText(copy, cause, copy.loadError), "error"); }
  }

  return <div className="costing-cards">
    <div className="toolbar">
      <select aria-label={copy.statusFilter} value={status} onChange={(event) => { setLoading(true); setPage(1); setStatus(event.target.value as "ACTIVE" | "ARCHIVED"); }}>
        <option value="ACTIVE">{copy.ACTIVE}</option><option value="ARCHIVED">{copy.ARCHIVED}</option>
      </select>
      <input aria-label={copy.search} placeholder={copy.search} value={search} maxLength={200} onChange={(event) => { setLoading(true); setPage(1); setSearch(event.target.value); }} />
    </div>
    {error ? <div className="error-panel" role="alert"><p>{error}</p></div>
      : loading ? <Spinner label={copy.loading} />
      : !items.length ? <EmptyState title={copy.cardsEmpty} description={copy.cardsEmptyHint} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.cardsTab}><table className="data-table">
        <thead><tr><th>{copy.cardName}</th><th>{copy.objectKind}</th><th>{copy.fullCost}</th><th>{copy.suggestedPrice}</th><th>{copy.updatedAt}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{items.map((card) => <tr key={card.id}>
          <td><strong>{card.name}</strong></td>
          <td>{copy[card.objectKind]}</td>
          <td dir="ltr">{formatMoney(card.fullCostPerOutput)} {card.currencyCode}</td>
          <td dir="ltr">{card.priceExTaxPerOutput ? `${formatMoney(card.priceExTaxPerOutput)} ${card.currencyCode}` : "—"}</td>
          <td dir="ltr">{card.updatedAt.slice(0, 10)}</td>
          <td><div className="inline-actions">
            {card.status === "ACTIVE" && <Button variant="ghost" icon="edit" onClick={() => void onOpen(card.id)}>{copy.open}</Button>}
            {canManage && card.status === "ACTIVE" && <Button variant="ghost" onClick={() => void duplicate(card)}>{copy.duplicate}</Button>}
            {canManage && <Button variant="ghost" onClick={() => void toggle(card)}>{card.status === "ACTIVE" ? copy.archive : copy.restore}</Button>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    <Pagination {...meta} page={page} onChange={(next) => { setLoading(true); setPage(next); }} />
    {actionDialog}
  </div>;
}
