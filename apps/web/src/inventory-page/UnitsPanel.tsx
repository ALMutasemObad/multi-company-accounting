import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api } from "../api";
import { allows } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { localizedReferenceName, translate as t } from "../i18n";
import { inventoryPermissionPolicies } from "../inventory-permission-policies";
import type { ListResponse, UnitOfMeasure } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import { CatalogToolbar, emptyMeta, ErrorPanel, FormActions, listQuery, ReferenceName, Status, type Notice, type PageMeta } from "./inventory-page-shared";

export function UnitsPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = allows(permissionSet, inventoryPermissionPolicies.manageCatalog);
  const [items, setItems] = useState<UnitOfMeasure[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<UnitOfMeasure | "new" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<ListResponse<UnitOfMeasure>>(`/units-of-measure?${listQuery(page, submittedSearch, status)}`);
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.units.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, status, submittedSearch]);

  useEffect(() => { void load(); }, [load]);
  if (!canManage && form) setForm(null);

  async function deactivate(item: UnitOfMeasure) {
    if (!canManage) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(item) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/units-of-measure/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("inventory.units.deactivated"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("inventory.units.deactivateError"), "error");
    }
  }

  return <>
    <CatalogToolbar createPolicy={inventoryPermissionPolicies.manageCatalog} search={search} status={status} searchLabel={t("inventory.units.search")} createLabel={t("inventory.units.create")} onSearch={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} onStatus={(value) => { setPage(1); setStatus(value); }} onCreate={() => { if (canManage) setForm("new"); }} />
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.units.loading")} /> : !items.length ? <EmptyState title={t("inventory.units.emptyTitle")} description={t("inventory.units.emptyDescription")} action={<Can policy={inventoryPermissionPolicies.manageCatalog}><Button icon="plus" onClick={() => { if (canManage) setForm("new"); }}>{t("inventory.units.create")}</Button></Can>} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.code")}</th><th>{t("inventory.units.name")}</th><th>{t("inventory.units.decimals")}</th><th>{t("inventory.status")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong dir="ltr">{item.code}</strong></td><td><ReferenceName value={item} /></td><td>{item.decimalPlaces}</td><td><Status active={item.isActive} /></td><td><div className="inline-actions"><Can policy={inventoryPermissionPolicies.manageCatalog}><Button variant="ghost" icon="edit" onClick={() => { if (canManage) setForm(item); }}>{t("inventory.edit")}</Button>{item.isActive && <Button variant="ghost" icon="ban" onClick={() => void deactivate(item)}>{t("inventory.deactivate")}</Button>}</Can></div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {form && canManage && <UnitForm unit={form === "new" ? null : form} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "inventory.units.created" : "inventory.units.updated")); await load(); }} />}
    {actionDialog}
  </>;
}

function UnitForm({ unit, onClose, onSaved }: { unit: UnitOfMeasure | null; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [code, setCode] = useState(unit?.code ?? "");
  const [nameAr, setNameAr] = useState(unit?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(unit?.nameEn ?? "");
  const [decimalPlaces, setDecimalPlaces] = useState(unit?.decimalPlaces ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.manageCatalog)) return;
    setSaving(true);
    setError("");
    try {
      await api(unit ? `/units-of-measure/${unit.id}` : "/units-of-measure", { method: unit ? "PATCH" : "POST", body: JSON.stringify({ ...(unit ? { version: unit.version } : { code: code.trim() }), nameAr: nameAr.trim(), nameEn: nameEn.trim() || null, decimalPlaces }) });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.units.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={unit ? t("inventory.units.editTitle") : t("inventory.units.create")} description={t("inventory.units.formDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid"><label><span>{t("inventory.code")}</span><input dir="ltr" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} pattern="[A-Za-z][A-Za-z0-9_-]{0,19}" maxLength={20} readOnly={Boolean(unit)} required /></label><label><span>{t("inventory.nameAr")}</span><input value={nameAr} onChange={(event) => setNameAr(event.target.value)} maxLength={120} required /></label><label><span>{t("inventory.nameEn")}</span><input dir="ltr" value={nameEn} onChange={(event) => setNameEn(event.target.value)} maxLength={120} /></label><label><span>{t("inventory.units.decimals")}</span><select value={decimalPlaces} onChange={(event) => setDecimalPlaces(Number(event.target.value))}>{[0, 1, 2, 3, 4, 5, 6].map((value) => <option key={value} value={value}>{value}</option>)}</select></label></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}
