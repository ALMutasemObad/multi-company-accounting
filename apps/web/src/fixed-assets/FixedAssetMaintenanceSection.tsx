import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetMaintenanceCopy } from "../i18n/locales/fixed-asset-maintenance";
import type { FixedAsset, ListResponse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import { moneyText } from "./money";

type Notice = (message: string, tone?: "success" | "error") => void;
type MaintenanceStatus = "OPEN" | "RETURNED" | "CANCELLED";
type PreviousStatus = "IN_USE" | "IN_STORAGE" | "UNDER_MAINTENANCE";

export type FixedAssetMaintenanceRecord = {
  id: string;
  fixedAssetId: string;
  sentDate: string;
  expectedReturnDate: string | null;
  returnedDate: string | null;
  vendorName: string;
  description: string;
  cost: string | null;
  status: MaintenanceStatus;
  previousStatus: PreviousStatus;
  cancelReason: string | null;
  openedBy: { id: string; name: string };
  closedBy: { id: string; name: string } | null;
  assetVersion: number;
  version: number;
  createdAt: string;
};

export function useMaintenanceCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetMaintenanceCopy, locale, "ar");
}

/** The open request for the form values; empty optional fields stay out or null. */
export function fixedAssetMaintenancePayload(
  asset: Pick<FixedAsset, "version">,
  values: { sentDate: string; expectedReturnDate: string; vendorName: string; description: string; cost: string },
) {
  return {
    version: asset.version,
    sentDate: values.sentDate,
    expectedReturnDate: values.expectedReturnDate || null,
    vendorName: values.vendorName.trim(),
    description: values.description.trim(),
    cost: values.cost.trim() ? moneyText(values.cost) : null,
  };
}

function reasonText(copy: ReturnType<typeof useMaintenanceCopy>, cause: unknown, fallback: string) {
  const reason = cause instanceof ApiError ? cause.reason : undefined;
  return reason && reason in copy
    ? copy[reason as keyof typeof copy]
    : cause instanceof Error ? cause.message : fallback;
}

// ADR-065: the maintenance log of one asset, under the register table.
export function FixedAssetMaintenanceSection({ asset, canManage, notify, onChanged }: {
  asset: FixedAsset; canManage: boolean; notify: Notice; onChanged: () => void;
}) {
  const copy = useMaintenanceCopy();
  const [rows, setRows] = useState<FixedAssetMaintenanceRecord[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState<{ record: FixedAssetMaintenanceRecord; kind: "return" | "cancel" } | null>(null);
  const open = rows.find((row) => row.status === "OPEN");

  useEffect(() => {
    let active = true;
    api<ListResponse<FixedAssetMaintenanceRecord>>(`/fixed-assets/${asset.id}/maintenance?page=${page}&pageSize=25`)
      .then((result) => { if (active) { setRows(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(reasonText(copy, cause, copy.loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [asset.id, page, copy]);

  const money = (value: string | null) => value === null
    ? "—"
    : Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const done = (message: string) => { notify(message); onChanged(); };

  return <>
    <div className="subsection-heading"><div>
      <h2>{copy.title}: <span dir="ltr">{asset.code}</span> — {localizedReferenceName(asset)}</h2>
      <p>{copy.description}</p>
    </div>
    {canManage && !open && asset.status !== "VOIDED" && asset.status !== "DISPOSED" &&
      <Button icon="plus" onClick={() => setSending(true)}>{copy.send}</Button>}
    </div>
    {error ? <div className="form-error" role="alert">{error}</div>
      : loading ? <Spinner label={copy.loading} />
      : !rows.length ? <EmptyState title={copy.empty} description={copy.description} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr>
            <th>{copy.sentDate}</th><th>{copy.vendorName}</th><th>{copy.descriptionField}</th>
            <th>{copy.expectedReturnDate}</th><th>{copy.returnedDate}</th><th>{copy.cost}</th>
            <th>{copy.status}</th><th>{copy.openedBy}</th><th>{copy.actions}</th>
          </tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <td dir="ltr">{row.sentDate}</td>
            <td>{row.vendorName}</td>
            <td>{row.description}{row.cancelReason && <small>{copy.cancelReason}: {row.cancelReason}</small>}</td>
            <td dir="ltr">{row.expectedReturnDate ?? "—"}</td>
            <td dir="ltr">{row.returnedDate ?? "—"}</td>
            <td dir="ltr">{money(row.cost)}</td>
            <td><span className={`status-chip ${row.status === "OPEN" ? "active" : "inactive"}`}>{copy[row.status]}</span>
              <small>{copy.previousStatus}: {copy[row.previousStatus]}</small></td>
            <td>{row.openedBy.name}</td>
            <td>{canManage && row.status === "OPEN" && <div className="inline-actions">
              <Button variant="ghost" icon="check" onClick={() => setClosing({ record: row, kind: "return" })}>{copy.returnAsset}</Button>
              <Button variant="ghost" icon="ban" onClick={() => setClosing({ record: row, kind: "cancel" })}>{copy.cancelRecord}</Button>
            </div>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    {sending && canManage && <MaintenanceOpenForm asset={asset} onClose={() => setSending(false)}
      onSaved={(message) => { setSending(false); done(message); }} />}
    {closing && canManage && <MaintenanceCloseForm asset={asset} record={closing.record} kind={closing.kind}
      onClose={() => setClosing(null)} onSaved={(message) => { setClosing(null); done(message); }} />}
  </>;
}

function MaintenanceOpenForm({ asset, onClose, onSaved }: {
  asset: FixedAsset; onClose: () => void; onSaved: (message: string) => void;
}) {
  const copy = useMaintenanceCopy();
  const [values, setValues] = useState(() => ({
    sentDate: new Date().toISOString().slice(0, 10),
    expectedReturnDate: "",
    vendorName: "",
    description: "",
    cost: "",
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) =>
    setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(`/fixed-assets/${asset.id}/maintenance`, {
        method: "POST",
        body: JSON.stringify(fixedAssetMaintenancePayload(asset, values)),
      });
      onSaved(copy.opened);
    } catch (cause) {
      setError(reasonText(copy, cause, copy.saveError));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={`${copy.sendTitle}: ${asset.code}`} description={copy.sendDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.sentDate}</span><input type="date" dir="ltr" value={values.sentDate} onChange={set("sentDate")} required /></label>
        <label><span>{copy.expectedReturnDate}</span><input type="date" dir="ltr" value={values.expectedReturnDate} onChange={set("expectedReturnDate")} /></label>
        <label><span>{copy.vendorName}</span><input value={values.vendorName} onChange={set("vendorName")} maxLength={160} required /></label>
        <label><span>{copy.cost}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.cost} onChange={set("cost")} /></label>
        <label className="full"><span>{copy.descriptionField}</span><textarea value={values.description} onChange={set("description")} maxLength={500} minLength={3} rows={2} required /></label>
      </div>
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button>
        <Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button>
      </div>
    </form>
  </Modal>;
}

function MaintenanceCloseForm({ asset, record, kind, onClose, onSaved }: {
  asset: FixedAsset;
  record: FixedAssetMaintenanceRecord;
  kind: "return" | "cancel";
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const copy = useMaintenanceCopy();
  const [returnedDate, setReturnedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cost, setCost] = useState(record.cost ?? "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(`/fixed-assets/${asset.id}/maintenance/${record.id}/${kind}`, {
        method: "POST",
        body: JSON.stringify(kind === "return"
          ? { version: asset.version, returnedDate, cost: cost.trim() ? moneyText(cost) : null }
          : { version: asset.version, reason: reason.trim() }),
      });
      onSaved(kind === "return" ? copy.returned : copy.cancelled);
    } catch (cause) {
      setError(reasonText(copy, cause, copy.saveError));
    } finally {
      setSaving(false);
    }
  }

  return <Modal
    title={`${kind === "return" ? copy.returnTitle : copy.cancelTitle}: ${asset.code}`}
    description={kind === "cancel" ? copy.cancelDescription : copy.description}
    onClose={onClose}
  >
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        {kind === "return" ? <>
          <label><span>{copy.returnedDate}</span><input type="date" dir="ltr" value={returnedDate} onChange={(event) => setReturnedDate(event.target.value)} required /></label>
          <label><span>{copy.cost}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={cost} onChange={(event) => setCost(event.target.value)} /></label>
        </> : <label className="full"><span>{copy.reason}</span>
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} minLength={3} rows={2} required /></label>}
      </div>
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button>
        <Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button>
      </div>
    </form>
  </Modal>;
}
