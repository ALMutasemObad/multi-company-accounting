import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetAcquisitionCopy } from "../i18n/locales/fixed-asset-acquisition";
import type { FixedAsset, FixedAssetPurchaseLine, ListResponse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };
type AcquisitionCopy = ReturnType<typeof useAcquisitionCopy>;

const emptyMeta: PageMeta = { page: 1, pageSize: 25, total: 0, totalPages: 0 };

export function useAcquisitionCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetAcquisitionCopy, locale, "ar");
}

// ADR-048: making cards from purchases manages the register.
export function fixedAssetAcquisitionAccess(permissionSet: ReadonlySet<string>) {
  return { canAcquire: permissionSet.has("fixed_assets.view") && permissionSet.has("fixed_assets.manage") };
}

/** How many cards a per-unit split makes, or null when the line can only be one card. */
export function perUnitCount(quantity: string) {
  const value = Number(quantity);
  return Number.isInteger(value) && value >= 2 && value <= 200 ? value : null;
}

/** The request a form sends: serials one per line, blanks dropped. */
export function acquisitionPayload(values: {
  purchaseInvoiceLineId: string; categoryId: string; split: "ONE_CARD" | "PER_UNIT";
  nameAr: string; serialNumbers: string; location: string; custodianName: string;
}) {
  const serials = values.serialNumbers.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean);
  return {
    purchaseInvoiceLineId: values.purchaseInvoiceLineId,
    categoryId: values.categoryId,
    split: values.split,
    nameAr: values.nameAr.trim() || null,
    ...(serials.length ? { serialNumbers: serials } : {}),
    location: values.location.trim() || null,
    custodianName: values.custodianName.trim() || null,
  };
}

function message(cause: unknown, copy: AcquisitionCopy) {
  const reason = cause instanceof ApiError ? cause.reason : undefined;
  if (reason && reason in copy) return copy[reason as keyof AcquisitionCopy] as string;
  return cause instanceof Error ? cause.message : copy.actionError;
}

const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function FixedAssetAcquisitionSection({ permissionSet, notify }: { permissionSet: ReadonlySet<string>; notify: Notice }) {
  const copy = useAcquisitionCopy();
  const { canAcquire } = fixedAssetAcquisitionAccess(permissionSet);
  const [rows, setRows] = useState<FixedAssetPurchaseLine[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<FixedAssetPurchaseLine | null>(null);

  useEffect(() => {
    if (!canAcquire) return;
    let active = true;
    const query = new URLSearchParams({ page: String(page), pageSize: String(emptyMeta.pageSize), open: showAll ? "false" : "true" });
    if (search.trim()) query.set("search", search.trim());
    api<ListResponse<FixedAssetPurchaseLine>>(`/fixed-assets/purchase-lines?${query.toString()}`)
      .then((result) => { if (active) { setRows(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canAcquire, copy.loadError, page, search, showAll, reloadKey]);

  if (!canAcquire) return null;
  return <>
    <div className="subsection-heading"><div><h3>{copy.title}</h3><p>{copy.description}</p></div></div>
    <div className="toolbar">
      <input type="search" value={search} placeholder={copy.search} aria-label={copy.search} onChange={(event) => { setSearch(event.target.value); setPage(1); setLoading(true); }} />
      <label className="check-field"><input type="checkbox" checked={showAll} onChange={(event) => { setShowAll(event.target.checked); setPage(1); setLoading(true); }} /><span>{copy.showAll}</span></label>
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : !rows.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
      <table className="data-table">
        <thead><tr><th>{copy.invoice}</th><th>{copy.supplier}</th><th>{copy.line}</th><th>{copy.quantity}</th><th>{copy.cost}</th><th>{copy.cards}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{rows.map((line) => <tr key={line.id}>
          <td><strong dir="ltr">{line.documentNumber}</strong><small dir="ltr">{line.documentDate}</small></td>
          <td>{line.supplierName}</td>
          <td>{line.description}<small dir="ltr">{line.account.code}</small></td>
          <td dir="ltr">{Number(line.quantity).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 })}</td>
          <td dir="ltr">{money(line.baseCost)}</td>
          <td dir="ltr">{line.liveCards.map((card) => card.code).join("، ") || "—"}</td>
          <td><Button variant="ghost" icon="plus" disabled={!line.categories.length} onClick={() => setSelected(line)}>{copy.create}</Button></td>
        </tr>)}</tbody>
      </table>
    </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    {selected && <FixedAssetAcquisitionForm line={selected} onClose={() => setSelected(null)} onSaved={(text) => {
      setSelected(null);
      notify(text);
      setLoading(true);
      setReloadKey((key) => key + 1);
    }} />}
  </>;
}

function FixedAssetAcquisitionForm({ line, onClose, onSaved }: { line: FixedAssetPurchaseLine; onClose: () => void; onSaved: (message: string) => void }) {
  const copy = useAcquisitionCopy();
  const units = perUnitCount(line.quantity);
  const [values, setValues] = useState({
    purchaseInvoiceLineId: line.id,
    categoryId: line.categories[0]?.id ?? "",
    split: (units ? "PER_UNIT" : "ONE_CARD") as "ONE_CARD" | "PER_UNIT",
    nameAr: "",
    serialNumbers: "",
    location: "",
    custodianName: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const result = await api<{ data: FixedAsset[] }>("/fixed-assets/from-purchase-line", { method: "POST", body: JSON.stringify(acquisitionPayload(values)) });
      onSaved(copy.created.replace("{count}", String(result.data.length)).replace("{codes}", result.data.map((asset) => asset.code).join("، ")));
    } catch (cause) {
      setError(message(cause, copy));
    } finally {
      setSaving(false);
    }
  }

  return <Modal
    title={copy.formTitle.replace("{document}", line.documentNumber).replace("{line}", String(line.lineNumber))}
    description={copy.formDescription.replace("{cost}", money(line.baseCost))}
    onClose={onClose}
  >
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.category}</span><select value={values.categoryId} onChange={set("categoryId")} required>
          {line.categories.map((category) => <option key={category.id} value={category.id}>{`${category.code} — ${localizedReferenceName(category)}`}</option>)}
        </select></label>
        <label><span>{copy.split}</span><select value={values.split} onChange={(event) => setValues({ ...values, split: event.target.value as "ONE_CARD" | "PER_UNIT" })}>
          <option value="ONE_CARD">{copy.ONE_CARD}</option>
          {units && <option value="PER_UNIT">{copy.PER_UNIT.replace("{count}", String(units))}</option>}
        </select></label>
        <label className="full"><span>{copy.nameAr}</span><input value={values.nameAr} onChange={set("nameAr")} maxLength={200} placeholder={line.description} /></label>
        <label><span>{copy.location}</span><input value={values.location} onChange={set("location")} maxLength={200} /></label>
        <label><span>{copy.custodian}</span><input value={values.custodianName} onChange={set("custodianName")} maxLength={160} /></label>
        <label className="full"><span>{copy.serialNumbers}</span><textarea dir="ltr" value={values.serialNumbers} onChange={set("serialNumbers")} rows={3} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" disabled={saving || !values.categoryId}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}
