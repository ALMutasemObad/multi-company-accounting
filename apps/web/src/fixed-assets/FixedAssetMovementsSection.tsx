import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetMovementsCopy } from "../i18n/locales/fixed-asset-movements";
import type { FixedAsset, FixedAssetReference, ListResponse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;

export type FixedAssetMovement = {
  id: string;
  fixedAssetId: string;
  effectiveDate: string;
  fromBranch: FixedAssetReference;
  toBranch: FixedAssetReference;
  fromLocation: string | null;
  toLocation: string | null;
  fromCustodianName: string | null;
  toCustodianName: string | null;
  reason: string;
  actor: { id: string; name: string };
  assetVersion: number;
  createdAt: string;
};

export function useMovementsCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetMovementsCopy, locale, "ar");
}

/** The move request for the form values; an unchanged place stays out of it. */
export function fixedAssetMovePayload(
  asset: Pick<FixedAsset, "version" | "branch" | "location" | "custodianName">,
  values: { effectiveDate: string; branchId: string; location: string; custodianName: string; reason: string },
) {
  const location = values.location.trim() || null;
  const custodianName = values.custodianName.trim() || null;
  return {
    version: asset.version,
    effectiveDate: values.effectiveDate,
    ...(values.branchId && values.branchId !== asset.branch.id ? { toBranchId: values.branchId } : {}),
    ...(location !== asset.location ? { toLocation: location } : {}),
    ...(custodianName !== asset.custodianName ? { toCustodianName: custodianName } : {}),
    reason: values.reason.trim(),
  };
}

function reasonText(copy: ReturnType<typeof useMovementsCopy>, cause: unknown, fallback: string) {
  const reason = cause instanceof ApiError ? cause.reason : undefined;
  return reason && reason in copy
    ? copy[reason as keyof typeof copy]
    : cause instanceof Error ? cause.message : fallback;
}

// ADR-064: the movement history of one asset, under the register table.
export function FixedAssetMovementsSection({ asset, reloadKey }: { asset: FixedAsset; reloadKey: number }) {
  const copy = useMovementsCopy();
  const [rows, setRows] = useState<FixedAssetMovement[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    api<ListResponse<FixedAssetMovement>>(`/fixed-assets/${asset.id}/movements?page=${page}&pageSize=25`)
      .then((result) => { if (active) { setRows(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(reasonText(copy, cause, copy.loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [asset.id, page, reloadKey, copy]);

  const place = (branch: FixedAssetReference, location: string | null, custodian: string | null) =>
    [localizedReferenceName(branch), location, custodian].filter(Boolean).join(" · ");

  return <>
    <div className="subsection-heading"><div>
      <h2>{copy.title}: <span dir="ltr">{asset.code}</span> — {localizedReferenceName(asset)}</h2>
      <p>{copy.description}</p>
    </div></div>
    {error ? <div className="form-error" role="alert">{error}</div>
      : loading ? <Spinner label={copy.loading} />
      : !rows.length ? <EmptyState title={copy.empty} description={copy.description} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr>
            <th>{copy.effectiveDate}</th><th>{copy.fromBranch}</th><th>{copy.toBranch}</th>
            <th>{copy.reason}</th><th>{copy.actor}</th>
          </tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <td dir="ltr">{row.effectiveDate}</td>
            <td>{place(row.fromBranch, row.fromLocation, row.fromCustodianName)}</td>
            <td>{place(row.toBranch, row.toLocation, row.toCustodianName)}</td>
            <td>{row.reason}</td>
            <td>{row.actor.name}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
  </>;
}

export function FixedAssetMoveForm({ asset, onClose, onSaved }: {
  asset: FixedAsset; onClose: () => void; onSaved: (message: string) => void;
}) {
  const copy = useMovementsCopy();
  const branches = useActiveBranches();
  const [values, setValues] = useState(() => ({
    effectiveDate: new Date().toISOString().slice(0, 10),
    branchId: asset.branch.id,
    location: asset.location ?? "",
    custodianName: asset.custodianName ?? "",
    reason: "",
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
      await api(`/fixed-assets/${asset.id}/movements`, {
        method: "POST",
        body: JSON.stringify(fixedAssetMovePayload(asset, values)),
      });
      onSaved(copy.moved);
    } catch (cause) {
      setError(reasonText(copy, cause, copy.saveError));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={`${copy.moveTitle}: ${asset.code}`} description={copy.moveDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.effectiveDate}</span><input type="date" dir="ltr" value={values.effectiveDate} onChange={set("effectiveDate")} required /></label>
        <label><span>{copy.branch}</span><select value={values.branchId} onChange={set("branchId")}>
          {!branches.some((branch) => branch.id === asset.branch.id) &&
            <option value={asset.branch.id}>{branchLabel({ ...asset.branch, isHeadOffice: false })}</option>}
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}
        </select></label>
        <label><span>{copy.location}</span><input value={values.location} onChange={set("location")} maxLength={200} /></label>
        <label><span>{copy.custodian}</span><input value={values.custodianName} onChange={set("custodianName")} maxLength={160} /></label>
        <label className="full"><span>{copy.reason}</span><textarea value={values.reason} onChange={set("reason")} maxLength={500} minLength={3} rows={2} required /></label>
      </div>
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button>
        <Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button>
      </div>
    </form>
  </Modal>;
}

export type { Notice as FixedAssetMovementsNotice };
