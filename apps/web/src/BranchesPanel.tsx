import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { useAuthorization } from "./authorization-context";
import { localizedReferenceName, translate as t } from "./i18n";
import type { Branch, ListResponse } from "./types";
import { Button, EmptyState, Modal, Spinner } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;

// ADR-035: operating branches inside the selected company.
export function branchSectionAccess(permissionSet: ReadonlySet<string>) {
  const canView = permissionSet.has("branches.view");
  return { canView, canManage: canView && permissionSet.has("branches.manage") };
}

/** Active branches for pickers; empty when the user cannot see branches. */
export function useActiveBranches() {
  const { permissionSet } = useAuthorization();
  const canView = permissionSet.has("branches.view");
  const [branches, setBranches] = useState<Branch[]>([]);
  useEffect(() => {
    if (!canView) return;
    let active = true;
    api<ListResponse<Branch>>("/branches?page=1&pageSize=100&active=true")
      .then((result) => { if (active) setBranches(result.data); })
      .catch(() => { if (active) setBranches([]); });
    return () => { active = false; };
  }, [canView]);
  return branches;
}

export function branchLabel(branch: Branch) {
  return `${branch.code} — ${localizedReferenceName(branch)}`;
}

export function BranchesPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { canView, canManage } = branchSectionAccess(permissionSet);
  const [items, setItems] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<Branch | "new" | null>(null);

  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => {
    setLoading(true);
    setError("");
    setReloadKey((key) => key + 1);
  }, []);

  useEffect(() => {
    if (!canView) return;
    let active = true;
    api<ListResponse<Branch>>("/branches?page=1&pageSize=100")
      .then((result) => { if (active) setItems(result.data); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : t("branches.loadError")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canView, reloadKey]);

  async function deactivate(item: Branch) {
    if (!canManage) return;
    const reason = window.prompt(t("branches.deactivatePrompt", { name: localizedReferenceName(item) }));
    if (!reason || reason.trim().length < 3) return;
    try {
      await api(`/branches/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("branches.deactivated"));
      load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("branches.deactivateError"), "error");
    }
  }

  if (!canView) return null;

  return <section className="settings-card">
    <div className="card-heading">
      <div>
        <h2>{t("branches.title")}</h2>
        <p>{t("branches.description")}</p>
      </div>
      {canManage && <Button icon="plus" onClick={() => setForm("new")}>{t("branches.create")}</Button>}
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={t("branches.loading")} /> : !items.length ? <EmptyState title={t("branches.emptyTitle")} description={t("branches.description")} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
      <table className="data-table">
        <thead><tr><th>{t("branches.code")}</th><th>{t("branches.name")}</th><th>{t("branches.address")}</th><th>{t("branches.status")}</th><th>{t("branches.actions")}</th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}>
          <td><strong dir="ltr">{item.code}</strong></td>
          <td><strong>{localizedReferenceName(item)}</strong>{item.isHeadOffice && <small>{t("branches.headOffice")}</small>}</td>
          <td>{item.address || "—"}</td>
          <td><span className={`status-chip ${item.isActive ? "active" : "inactive"}`}>{item.isActive ? t("branches.active") : t("branches.inactive")}</span></td>
          <td>{canManage && <div className="inline-actions">
            <Button variant="ghost" icon="edit" onClick={() => setForm(item)}>{t("branches.edit")}</Button>
            {item.isActive && !item.isHeadOffice && <Button variant="ghost" icon="ban" onClick={() => void deactivate(item)}>{t("branches.deactivate")}</Button>}
          </div>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {form && canManage && <BranchForm branch={form === "new" ? null : form} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "branches.created" : "branches.updated")); load(); }} />}
  </section>;
}

function BranchForm({ branch, onClose, onSaved }: { branch: Branch | null; onClose: () => void; onSaved: () => void }) {
  const [nameAr, setNameAr] = useState(branch?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(branch?.nameEn ?? "");
  const [address, setAddress] = useState(branch?.address ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(branch ? `/branches/${branch.id}` : "/branches", {
        method: branch ? "PATCH" : "POST",
        body: JSON.stringify({ ...(branch ? { version: branch.version } : {}), nameAr: nameAr.trim(), nameEn: nameEn.trim() || null, address: address.trim() || null }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("branches.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={branch ? t("branches.editTitle") : t("branches.create")} description={t("branches.formDescription")} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        {branch ? <label><span>{t("branches.code")}</span><input dir="ltr" value={branch.code} readOnly /></label> : <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>}
        <label><span>{t("branches.nameAr")}</span><input value={nameAr} onChange={(event) => setNameAr(event.target.value)} maxLength={160} required /></label>
        <label><span>{t("branches.nameEn")}</span><input dir="ltr" value={nameEn} onChange={(event) => setNameEn(event.target.value)} maxLength={160} /></label>
        <label className="full"><span>{t("branches.address")}</span><textarea value={address} onChange={(event) => setAddress(event.target.value)} maxLength={300} rows={3} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("branches.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("branches.saving") : t("branches.save")}</Button></div>
    </form>
  </Modal>;
}
