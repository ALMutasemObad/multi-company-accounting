import { type FormEvent, useRef, useState } from "react";
import { api } from "../../api";
import type { FixedAssetCountCompletion, FixedAssetCountDetail, FixedAssetCountLine } from "../../types";
import { Button, Modal } from "../../ui";
import type { Notice, CountCopy } from "./fixed-asset-counts-section-shared";
import { fixedAssetScanPayload, fill } from "./fixed-asset-counts-section-shared";

export function ScanForm({ copy, countId, notify, onScanned }: { copy: CountCopy; countId: string; notify: Notice; onScanned: () => void }) {
  const [values, setValues] = useState({ code: "", observedLocation: "", observedCustodian: "", note: "" });
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = fixedAssetScanPayload(values);
    if (!body.code) return;
    setSaving(true);
    try {
      const line = await api<FixedAssetCountLine>(`/fixed-asset-counts/${countId}/scans`, { method: "POST", body: JSON.stringify(body) });
      const code = line.asset?.code ?? body.code;
      notify(fill(line.result === "FOUND" ? copy.scannedFound : copy.scannedElsewhere, { code }));
      // Location and custodian stay for the next card in the same room.
      setValues((current) => ({ ...current, code: "", note: "" }));
      onScanned();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.saveError, "error");
    } finally {
      setSaving(false);
      input.current?.focus();
    }
  }

  return <form className="document-form" onSubmit={submit}>
    <div className="form-grid">
      <label><span>{copy.scanLabel}</span><input ref={input} dir="ltr" autoFocus value={values.code} onChange={set("code")} maxLength={120} required /></label>
      <label><span>{copy.observedLocation}</span><input value={values.observedLocation} onChange={set("observedLocation")} maxLength={200} /></label>
      <label><span>{copy.observedCustodian}</span><input value={values.observedCustodian} onChange={set("observedCustodian")} maxLength={160} /></label>
      <label><span>{copy.note}</span><input value={values.note} onChange={set("note")} maxLength={500} /></label>
    </div>
    <small className="muted">{copy.scanHint}</small>
    <div className="form-actions"><Button type="submit" icon="check" disabled={saving}>{saving ? copy.saving : copy.scan}</Button></div>
  </form>;
}

export function UnregisteredForm({ copy, countId, onClose, onSaved }: { copy: CountCopy; countId: string; onClose: () => void; onSaved: () => void }) {
  const [values, setValues] = useState({ description: "", serialNumber: "", observedLocation: "", note: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(`/fixed-asset-counts/${countId}/unregistered`, {
        method: "POST",
        body: JSON.stringify({
          description: values.description.trim(),
          serialNumber: values.serialNumber.trim() || null,
          observedLocation: values.observedLocation.trim() || null,
          note: values.note.trim() || null,
        }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={copy.unregisteredTitle} description={copy.unregisteredDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.descriptionField}</span><input value={values.description} onChange={set("description")} maxLength={300} required /></label>
        <label><span>{copy.serialNumber}</span><input dir="ltr" value={values.serialNumber} onChange={set("serialNumber")} maxLength={120} /></label>
        <label><span>{copy.observedLocation}</span><input value={values.observedLocation} onChange={set("observedLocation")} maxLength={200} /></label>
        <label><span>{copy.note}</span><input value={values.note} onChange={set("note")} maxLength={500} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}

export function CompleteForm({ copy, count, onClose, onCompleted, notify }: {
  copy: CountCopy; count: FixedAssetCountDetail; onClose: () => void; onCompleted: () => void; notify: Notice;
}) {
  const [applyMoves, setApplyMoves] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const done = await api<FixedAssetCountCompletion>(`/fixed-asset-counts/${count.id}/complete`, {
        method: "POST",
        body: JSON.stringify({ version: count.version, applyMoves }),
      });
      notify([
        copy.completed,
        done.moved.length ? fill(copy.movedCards, { count: done.moved.length }) : "",
        done.skipped.length ? fill(copy.skippedCards, { count: done.skipped.length, codes: done.skipped.join("، ") }) : "",
      ].filter(Boolean).join(" "), done.skipped.length ? "error" : "success");
      onCompleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={fill(copy.completeTitle, { code: count.code })} description={copy.completeDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {count.summary.pending > 0 && <div className="inline-notice neutral">{fill(copy.pendingWillBeMissing, { count: count.summary.pending })}</div>}
      {count.summary.foundElsewhere > 0 && <>
        <label className="check-field"><input type="checkbox" checked={applyMoves} onChange={(event) => setApplyMoves(event.target.checked)} /><span>{copy.applyMoves}</span></label>
        <small className="muted">{copy.applyMovesHint}</small>
      </>}
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" icon="check" disabled={saving}>{saving ? copy.saving : copy.complete}</Button></div>
    </form>
  </Modal>;
}
