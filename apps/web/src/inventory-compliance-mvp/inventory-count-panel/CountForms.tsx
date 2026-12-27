import { type FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "../../api";
import { activeIntlLocale } from "../../i18n";
import type { Warehouse } from "../../types";
import { Button, Modal, Spinner } from "../../ui";
import { inventoryRequestKey } from "../inventory-client-id";
import type { Notice, CountSession, CountSettings, CountLine, RecountResult, InventoryCountLocalizedCopy } from "./inventory-count-panel-shared";
import { today, normalizeQuantity, thresholdPattern, recountThresholdPattern } from "./inventory-count-panel-shared";

export function CreateSessionForm({ copy, warehouses, onClose, onSaved }: { copy: InventoryCountLocalizedCopy; warehouses: Warehouse[]; onClose: () => void; onSaved: (session: CountSession) => Promise<void> }) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? ""); const [countDate, setCountDate] = useState(today()); const [scopeLocation, setScopeLocation] = useState(""); const [scopeShelf, setScopeShelf] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError("");
    // ADR-160: a location and/or shelf limits the session to the items placed there.
    const scope = scopeLocation.trim() || scopeShelf.trim() ? { location: scopeLocation.trim() || null, shelf: scopeShelf.trim() || null } : undefined;
    try { const created = await api<CountSession>("/inventory-count-sessions", { method: "POST", idempotencyKey: inventoryRequestKey("inventory-count"), body: JSON.stringify({ warehouseId, countDate, ...(scope ? { scope } : {}) }) }); await onSaved(created); } catch (cause) { setError(cause instanceof Error ? cause.message : copy.createError); } finally { setSaving(false); } }
  return <Modal title={copy.createTitle} description={copy.createDescription} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid"><label><span>{copy.warehouse}</span><select value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)} required>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.nameAr}</option>)}</select></label><label><span>{copy.countDate}</span><input type="date" value={countDate} onChange={(event) => setCountDate(event.target.value)} required /></label><label><span>{copy.scopeLocation}</span><input value={scopeLocation} onChange={(event) => setScopeLocation(event.target.value)} maxLength={300} /></label><label><span>{copy.scopeShelf}</span><input value={scopeShelf} onChange={(event) => setScopeShelf(event.target.value)} maxLength={120} /></label></div><p className="form-hint">{copy.scopeHint}</p><div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving || !warehouseId}>{saving ? copy.creating : copy.create}</Button></div></form></Modal>;
}

export function ApproveForm({ copy, onClose, onApprove }: { copy: InventoryCountLocalizedCopy; onClose: () => void; onApprove: (name: string) => Promise<void> }) {
  const [name, setName] = useState(""); const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) { event.preventDefault(); setSaving(true); try { await onApprove(name.trim()); } finally { setSaving(false); } }
  return <Modal title={copy.approvalTitle} description={copy.approvalDescription} onClose={onClose}><form className="document-form" onSubmit={submit}><label><span>{copy.approverName}</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required /></label><div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving || !name.trim()}>{saving ? copy.approving : copy.approve}</Button></div></form></Modal>;
}

// ADR-043: reopening clears the submission and every approval, so it asks for a reason that stays in the audit log.
export function ReopenForm({ copy, session, onClose, onReopened }: { copy: InventoryCountLocalizedCopy; session: CountSession; onClose: () => void; onReopened: (session: CountSession) => Promise<void> }) {
  const [reason, setReason] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const updated = await api<CountSession>(`/inventory-count-sessions/${session.id}/reopen`, { method: "POST", body: JSON.stringify({ expectedVersion: session.version, reason: reason.trim() }) });
      await onReopened(updated);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "APPROVAL_PENDING" ? copy.varianceApprovalPending : cause instanceof Error ? cause.message : copy.reopenError);
    } finally { setSaving(false); }
  }
  return <Modal title={copy.reopenTitle} description={copy.reopenDescription} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<label><span>{copy.reopenReason}</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} required autoFocus /></label><div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving || !reason.trim()}>{saving ? copy.reopening : copy.reopen}</Button></div></form></Modal>;
}

export function SettleForm({ copy, session, lines, onClose, onSettled }: { copy: InventoryCountLocalizedCopy; session: CountSession; lines: CountLine[]; onClose: () => void; onSettled: (session: CountSession) => Promise<void> }) {
  const needsCost = lines.filter((line) => Number(line.varianceQuantity) > 0 && Number(line.bookUnitCostBase) <= 0);
  const [settlementDate, setSettlementDate] = useState(today());
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (needsCost.some((line) => !costs[line.inventoryItemId] || Number(costs[line.inventoryItemId]) <= 0)) { setError(copy.surplusCostRequired); return; }
    setSaving(true); setError("");
    try {
      await api(`/inventory-count-sessions/${session.id}/settle`, {
        method: "POST",
        idempotencyKey: inventoryRequestKey(`inventory-count-settle-${session.id}`),
        body: JSON.stringify({ expectedVersion: session.version, settlementDate, surplusUnitCosts: costs }),
      });
      const updated = await api<CountSession>(`/inventory-count-sessions/${session.id}`);
      await onSettled(updated);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "MISSING_SURPLUS_COST"
        ? copy.surplusCostRequired
        : cause instanceof ApiError && cause.reason === "VARIANCE_CHANGED_SINCE_APPROVAL"
          ? copy.varianceChanged
          : cause instanceof ApiError && cause.reason === "VARIANCE_APPROVAL_REQUIRED"
            ? copy.varianceApprovalRequiredError
            : cause instanceof Error ? cause.message : copy.settlementError);
    } finally { setSaving(false); }
  }
  return <Modal title={copy.settlementTitle} description={copy.settlementDescription} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid"><label><span>{copy.settlementDate}</span><input type="date" value={settlementDate} onChange={(event) => setSettlementDate(event.target.value)} required /></label>{needsCost.map((line) => <label key={line.id}><span>{copy.surplusUnitCost.replace("{title}", line.title)}</span><input dir="ltr" inputMode="decimal" value={costs[line.inventoryItemId] ?? ""} onChange={(event) => setCosts((current) => ({ ...current, [line.inventoryItemId]: normalizeQuantity(event.target.value) }))} required /></label>)}</div><div className="inline-notice neutral">{copy.settlementNotice}</div><div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving}>{saving ? copy.settling : copy.confirmSettlement}</Button></div></form></Modal>;
}

export function RecountCell({ copy, line, canRecount, onRecount }: { copy: InventoryCountLocalizedCopy; line: CountLine; canRecount: boolean; onRecount: () => void }) {
  if (!line.recountRequired) return <>—</>;
  if (!line.recountPending) return <small>{copy.recountConfirmed.replace("{name}", line.recountByName ?? "—")}</small>;
  const label = line.recountQuantity ? copy.recountMismatchBadge.replace("{quantity}", Number(line.recountQuantity).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 })) : copy.recountNeeded;
  return <><strong>{label}</strong>{canRecount && <Button variant="secondary" onClick={onRecount}>{copy.recountAction}</Button>}</>;
}

export function RecountForm({ copy, session, line, onClose, onSaved }: { copy: InventoryCountLocalizedCopy; session: CountSession; line: CountLine; onClose: () => void; onSaved: (result: RecountResult) => Promise<void> }) {
  const [quantity, setQuantity] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  const format = (value: string | null) => value === null ? "—" : Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });
  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const result = await api<RecountResult>(`/inventory-count-sessions/${session.id}/lines/${line.id}/recount`, { method: "POST", body: JSON.stringify({ quantity: normalizeQuantity(quantity.trim()) }) });
      await onSaved(result);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "SAME_COUNTER" ? copy.sameCounterError : cause instanceof Error ? cause.message : copy.recountError);
    } finally { setSaving(false); }
  }
  return <Modal title={copy.recountTitle} description={copy.recountDescription} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<p>{copy.recountLine.replace("{title}", line.title).replace("{counted}", format(line.countedQuantity)).replace("{book}", format(line.bookQuantity))}</p><label><span>{copy.recountQuantity}</span><input dir="ltr" inputMode="decimal" value={quantity} onChange={(event) => setQuantity(normalizeQuantity(event.target.value))} pattern="[0-9]{1,13}([.][0-9]{1,6})?" required autoFocus /></label><div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving || !quantity.trim()}>{saving ? copy.saving : copy.recountAction}</Button></div></form></Modal>;
}

export function CountSettingsForm({ copy, notify, onClose, onSaved }: { copy: InventoryCountLocalizedCopy; notify: Notice; onClose: () => void; onSaved: () => Promise<void> }) {
  const [settings, setSettings] = useState<CountSettings | null>(null);
  const [value, setValue] = useState("");
  const [recountValue, setRecountValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<CountSettings>("/inventory-count-settings")
      .then((result) => { setSettings(result); setValue(result.varianceApprovalThresholdBase ?? ""); setRecountValue(result.recountVarianceQuantity ? String(Number(result.recountVarianceQuantity)) : ""); })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : copy.settingsError));
  }, [copy.settingsError]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    const normalized = normalizeQuantity(value.trim());
    if (normalized && (!thresholdPattern.test(normalized) || Number(normalized) <= 0)) { setError(copy.thresholdInvalid); return; }
    const recount = normalizeQuantity(recountValue.trim());
    if (recount && (!recountThresholdPattern.test(recount) || Number(recount) <= 0)) { setError(copy.recountThresholdInvalid); return; }
    setSaving(true); setError("");
    try {
      await api("/inventory-count-settings", { method: "PUT", body: JSON.stringify({ expectedVersion: settings.version, varianceApprovalThresholdBase: normalized || null, recountVarianceQuantity: recount || null }) });
      notify(copy.settingsSaved); await onSaved();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "INVALID_THRESHOLD" ? copy.thresholdInvalid : cause instanceof Error ? cause.message : copy.settingsError);
    } finally { setSaving(false); }
  }
  return <Modal title={copy.settingsTitle} description={copy.settingsDescription} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}{!settings && !error ? <Spinner label={copy.loading} /> : <><label><span>{copy.thresholdLabel}</span><input dir="ltr" inputMode="decimal" value={value} placeholder={copy.thresholdOff} onChange={(event) => setValue(event.target.value)} /></label><label><span>{copy.recountThresholdLabel}</span><input dir="ltr" inputMode="decimal" value={recountValue} placeholder={copy.thresholdOff} onChange={(event) => setRecountValue(event.target.value)} /><small>{copy.recountThresholdHint}</small></label></>}<div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving || !settings}>{saving ? copy.saving : copy.saveSettings}</Button></div></form></Modal>;
}
