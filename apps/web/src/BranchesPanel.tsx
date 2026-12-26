import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api } from "./api";
import { useAuthorization } from "./authorization-context";
import { localizedReferenceName, translate as t } from "./i18n";
import type { Branch, BranchSummary, ListResponse, UserBranchAccess } from "./types";
import { Button, EmptyState, Modal, Spinner } from "./ui";
import { UnsavedSectionBadge } from "./UnsavedSectionBadge";
import { draftDiffers, sameIdSet, type UnsavedSectionReporter } from "./settings-unsaved";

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

export function branchLabel(branch: BranchSummary) {
  return `${branch.code} — ${localizedReferenceName(branch)}`;
}

export function BranchesPanel({ notify, onUnsavedChange }: { notify: Notice; onUnsavedChange?: UnsavedSectionReporter }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { canView, canManage } = branchSectionAccess(permissionSet);
  const [items, setItems] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<Branch | "new" | null>(null);
  const [branchFormUnsaved, setBranchFormUnsaved] = useState(false);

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
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(item) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/branches/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("branches.deactivated"));
      load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("branches.deactivateError"), "error");
    }
  }

  useEffect(() => {
    onUnsavedChange?.("branches", branchFormUnsaved);
  }, [branchFormUnsaved, onUnsavedChange]);
  useEffect(() => () => onUnsavedChange?.("branches", false), [onUnsavedChange]);

  if (!canView) return null;

  return <section className="settings-card">
    <div className="card-heading">
      <div>
        <div className="settings-section-title"><h2>{t("branches.title")}</h2>{branchFormUnsaved && <UnsavedSectionBadge />}</div>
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
    {canManage && <UserBranchAccessSection branches={items.filter((item) => item.isActive)} notify={notify} onUnsavedChange={onUnsavedChange} />}
    {form && canManage && <BranchForm branch={form === "new" ? null : form} onDirtyChange={setBranchFormUnsaved} onClose={() => { setBranchFormUnsaved(false); setForm(null); }} onSaved={async () => { const created = form === "new"; setBranchFormUnsaved(false); setForm(null); notify(t(created ? "branches.created" : "branches.updated")); load(); }} />}
    {actionDialog}
  </section>;
}

function BranchForm({ branch, onClose, onSaved, onDirtyChange }: {
  branch: Branch | null;
  onClose: () => void;
  onSaved: () => void;
  onDirtyChange: (unsaved: boolean) => void;
}) {
  const [nameAr, setNameAr] = useState(branch?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(branch?.nameEn ?? "");
  const [address, setAddress] = useState(branch?.address ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const unsaved = draftDiffers(
    { nameAr: branch?.nameAr ?? "", nameEn: branch?.nameEn ?? "", address: branch?.address ?? "" },
    { nameAr, nameEn, address },
  );
  useEffect(() => {
    onDirtyChange(unsaved);
  }, [unsaved, onDirtyChange]);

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
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("branches.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("branches.saving") : t("branches.saveBranch")}</Button></div>
    </form>
  </Modal>;
}

function UserBranchAccessSection({ branches, notify, onUnsavedChange }: {
  branches: Branch[];
  notify: Notice;
  onUnsavedChange?: UnsavedSectionReporter;
}) {
  const [rows, setRows] = useState<UserBranchAccess[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<UserBranchAccess | null>(null);
  const [accessFormUnsaved, setAccessFormUnsaved] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    api<{ data: UserBranchAccess[] }>("/branch-access/users")
      .then((result) => { if (active) setRows(result.data); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : t("branches.accessLoadError")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadKey]);

  useEffect(() => {
    onUnsavedChange?.("branchAccess", accessFormUnsaved);
  }, [accessFormUnsaved, onUnsavedChange]);
  useEffect(() => () => onUnsavedChange?.("branchAccess", false), [onUnsavedChange]);

  const names = new Map(branches.map((branch) => [branch.id, localizedReferenceName(branch)]));
  const summary = (row: UserBranchAccess) => row.allBranches
    ? t("branches.allBranches")
    : row.branchIds.map((id) => names.get(id) ?? id).join("، ");

  return <div className="settings-subsection">
    <div className="card-heading">
      <div>
        <div className="settings-section-title"><h3>{t("branches.accessTitle")}</h3>{accessFormUnsaved && <UnsavedSectionBadge />}</div>
        <p>{t("branches.accessDescription")}</p>
      </div>
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={t("branches.loading")} /> : !rows.length ? <EmptyState title={t("branches.accessEmpty")} description={t("branches.accessDescription")} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
      <table className="data-table">
        <thead><tr><th>{t("branches.user")}</th><th>{t("branches.userBranches")}</th><th>{t("branches.actions")}</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.userId}>
          <td><strong>{row.displayName}</strong></td>
          <td>{summary(row)}</td>
          <td><Button variant="ghost" icon="edit" onClick={() => setEditing(row)}>{t("branches.editAccess")}</Button></td>
        </tr>)}</tbody>
      </table>
    </div>}
    {editing && <UserBranchAccessForm row={editing} branches={branches} onDirtyChange={setAccessFormUnsaved}
      onClose={() => { setAccessFormUnsaved(false); setEditing(null); }}
      onSaved={() => { setAccessFormUnsaved(false); setEditing(null); notify(t("branches.accessSaved")); setLoading(true); setError(""); setReloadKey((key) => key + 1); }} />}
  </div>;
}

/** Unsaved while the access draft differs from the saved row (task 73). */
export function branchAccessDraftUnsaved(
  row: Pick<UserBranchAccess, "allBranches" | "branchIds">,
  allBranches: boolean,
  selected: readonly string[],
): boolean {
  if (allBranches !== row.allBranches) return true;
  return !allBranches && !sameIdSet(selected, row.branchIds);
}

function UserBranchAccessForm({ row, branches, onClose, onSaved, onDirtyChange }: {
  row: UserBranchAccess;
  branches: Branch[];
  onClose: () => void;
  onSaved: () => void;
  onDirtyChange: (unsaved: boolean) => void;
}) {
  const [allBranches, setAllBranches] = useState(row.allBranches);
  const [selected, setSelected] = useState<string[]>(row.branchIds);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const unsaved = branchAccessDraftUnsaved(row, allBranches, selected);
  useEffect(() => {
    onDirtyChange(unsaved);
  }, [unsaved, onDirtyChange]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allBranches && !selected.length) {
      setError(t("branches.accessPickOne"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api(`/branch-access/users/${row.userId}`, {
        method: "PUT",
        body: JSON.stringify(allBranches ? { allBranches: true } : { allBranches: false, branchIds: selected }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("branches.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={t("branches.accessFormTitle", { name: row.displayName })} description={t("branches.accessFormDescription")} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="selection-list">
        <label className="check-field"><input type="checkbox" checked={allBranches} onChange={(event) => setAllBranches(event.target.checked)} /><span><strong>{t("branches.accessAll")}</strong></span></label>
        {!allBranches && branches.map((branch) => <label className="check-field" key={branch.id}>
          <input type="checkbox" checked={selected.includes(branch.id)}
            onChange={(event) => setSelected(event.target.checked ? [...selected, branch.id] : selected.filter((id) => id !== branch.id))} />
          <span><strong>{localizedReferenceName(branch)}</strong><small dir="ltr">{branch.code}</small></span>
        </label>)}
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("branches.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("branches.saving") : t("branches.saveAccess")}</Button></div>
    </form>
  </Modal>;
}
