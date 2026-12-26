import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api } from "../api";
import { allows } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { localizedReferenceName, translate as t } from "../i18n";
import { inventoryPermissionPolicies } from "../inventory-permission-policies";
import type { ListResponse, Warehouse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { CatalogToolbar, emptyMeta, ErrorPanel, FormActions, listQuery, ReferenceName, Status, type Notice, type PageMeta } from "./inventory-page-shared";

export function WarehousesPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = allows(permissionSet, inventoryPermissionPolicies.manageWarehouses);
  const [items, setItems] = useState<Warehouse[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<Warehouse | "new" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<ListResponse<Warehouse>>(`/warehouses?${listQuery(page, submittedSearch, status)}`);
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, status, submittedSearch]);

  useEffect(() => { void load(); }, [load]);
  if (!canManage && form) setForm(null);

  async function deactivate(item: Warehouse) {
    if (!canManage) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(item) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/warehouses/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("inventory.deactivated"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("inventory.deactivateError"), "error");
    }
  }

  return <>
    <CatalogToolbar createPolicy={inventoryPermissionPolicies.manageWarehouses} search={search} status={status} searchLabel={t("inventory.search")} createLabel={t("inventory.create")} onSearch={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} onStatus={(value) => { setPage(1); setStatus(value); }} onCreate={() => { if (canManage) setForm("new"); }} />
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.loading")} /> : !items.length ? <EmptyState title={t("inventory.emptyTitle")} description={t("inventory.emptyDescription")} action={<Can policy={inventoryPermissionPolicies.manageWarehouses}><Button icon="plus" onClick={() => { if (canManage) setForm("new"); }}>{t("inventory.create")}</Button></Can>} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.code")}</th><th>{t("inventory.name")}</th><th>{t("inventory.address")}</th><th>{t("inventory.status")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong dir="ltr">{item.code}</strong></td><td><ReferenceName value={item} /></td><td>{item.address || "—"}</td><td><Status active={item.isActive} /></td><td><div className="inline-actions"><Can policy={inventoryPermissionPolicies.manageWarehouses}><Button variant="ghost" icon="edit" onClick={() => { if (canManage) setForm(item); }}>{t("inventory.edit")}</Button>{item.isActive && <Button variant="ghost" icon="ban" onClick={() => void deactivate(item)}>{t("inventory.deactivate")}</Button>}</Can></div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {form && canManage && <WarehouseForm warehouse={form === "new" ? null : form} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "inventory.created" : "inventory.updated")); await load(); }} />}
    {actionDialog}
  </>;
}

function WarehouseForm({ warehouse, onClose, onSaved }: { warehouse: Warehouse | null; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [nameAr, setNameAr] = useState(warehouse?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(warehouse?.nameEn ?? "");
  const [address, setAddress] = useState(warehouse?.address ?? "");
  const branches = useActiveBranches();
  const [branchId, setBranchId] = useState(warehouse?.branchId ?? "");
  const showBranch = branches.length > 1;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.manageWarehouses)) return;
    setSaving(true);
    setError("");
    try {
      await api(warehouse ? `/warehouses/${warehouse.id}` : "/warehouses", { method: warehouse ? "PATCH" : "POST", body: JSON.stringify({ ...(warehouse ? { version: warehouse.version } : {}), nameAr: nameAr.trim(), nameEn: nameEn.trim() || null, address: address.trim() || null, ...(showBranch && branchId ? { branchId } : {}) }) });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={warehouse ? t("inventory.editTitle") : t("inventory.create")} description={t("inventory.formDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid">{warehouse ? <label><span>{t("inventory.code")}</span><input dir="ltr" value={warehouse.code} readOnly /></label> : <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>}<label><span>{t("inventory.nameAr")}</span><input value={nameAr} onChange={(event) => setNameAr(event.target.value)} maxLength={160} required /></label><label><span>{t("inventory.nameEn")}</span><input dir="ltr" value={nameEn} onChange={(event) => setNameEn(event.target.value)} maxLength={160} /></label>{showBranch && <label className="full"><span>{t("branches.branch")}</span><select value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">{t("branches.headOfficeDefault")}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select></label>}<label className="full"><span>{t("inventory.address")}</span><textarea value={address} onChange={(event) => setAddress(event.target.value)} maxLength={300} rows={3} /></label></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}
