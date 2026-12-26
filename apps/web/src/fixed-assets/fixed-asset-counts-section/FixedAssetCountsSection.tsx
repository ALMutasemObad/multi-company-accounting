import { type FormEvent, useEffect, useState } from "react";
import { api } from "../../api";
import { branchLabel, useActiveBranches } from "../../BranchesPanel";
import { activeIntlLocale, localizedReferenceName } from "../../i18n";
import type { FixedAssetCategory, FixedAssetCount, FixedAssetCountDetail, ListResponse } from "../../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../../ui";
import type { Notice, CountCopy, PageMeta } from "./fixed-asset-counts-section-shared";
import { statuses, useCountCopy, fixedAssetCountAccess } from "./fixed-asset-counts-section-shared";
import { CountDetail } from "./CountDetail";

export function FixedAssetCountsSection({ permissionSet, categories, notify }: {
  permissionSet: ReadonlySet<string>;
  categories: FixedAssetCategory[];
  notify: Notice;
}) {
  const copy = useCountCopy();
  const access = fixedAssetCountAccess(permissionSet);
  const [selected, setSelected] = useState<string | null>(null);
  if (!access.canView) return null;
  return <>
    <p className="muted">{copy.description}</p>
    {selected
      ? <CountDetail copy={copy} countId={selected} access={access} notify={notify} onBack={() => setSelected(null)} />
      : <CountList copy={copy} canManage={access.canManage} categories={categories} notify={notify} onOpen={setSelected} />}
  </>;
}

export function CountList({ copy, canManage, categories, notify, onOpen }: {
  copy: CountCopy; canManage: boolean; categories: FixedAssetCategory[]; notify: Notice; onOpen: (id: string) => void;
}) {
  const branches = useActiveBranches();
  const [rows, setRows] = useState<FixedAssetCount[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: 25, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (status) query.set("status", status);
    api<ListResponse<FixedAssetCount>>(`/fixed-asset-counts?${query}`)
      .then((result) => { if (active) { setRows(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [copy.loadError, page, status]);

  const date = (value: string) => new Date(value).toLocaleDateString(activeIntlLocale());

  return <>
    <div className="toolbar treasury-filters">
      <select aria-label={copy.status} value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); setLoading(true); }}>
        <option value="">{copy.allStatuses}</option>
        {statuses.map((value) => <option key={value} value={value}>{copy[value]}</option>)}
      </select>
      {canManage && <Button icon="plus" onClick={() => setCreating(true)}>{copy.openCount}</Button>}
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : !rows.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.view}>
      <table className="data-table">
        <thead><tr><th>{copy.code}</th><th>{copy.branch}</th><th>{copy.category}</th><th>{copy.status}</th><th>{copy.progress}</th><th>{copy.missing}</th><th>{copy.openedAt}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{rows.map((count) => <tr key={count.id}>
          <td><strong dir="ltr">{count.code}</strong>{count.notes && <small>{count.notes}</small>}</td>
          <td>{localizedReferenceName(count.branch)}{count.locationFilter && <small>{count.locationFilter}</small>}</td>
          <td>{count.category ? localizedReferenceName(count.category) : copy.allCategories}</td>
          <td><span className={`status-chip ${count.status === "OPEN" ? "active" : "inactive"}`}>{copy[count.status]}</span></td>
          <td dir="ltr">{count.summary.expected - count.summary.pending} / {count.summary.expected}</td>
          <td>{count.summary.missing}</td>
          <td dir="ltr">{date(count.openedAt)}</td>
          <td><Button variant="ghost" icon="document" onClick={() => onOpen(count.id)}>{copy.open}</Button></td>
        </tr>)}</tbody>
      </table>
    </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    {creating && <OpenCountForm copy={copy} branches={branches} categories={categories} onClose={() => setCreating(false)}
      onOpened={(id) => { setCreating(false); onOpen(id); }} notify={notify} />}
  </>;
}

export function OpenCountForm({ copy, branches, categories, onClose, onOpened, notify }: {
  copy: CountCopy; branches: ReturnType<typeof useActiveBranches>; categories: FixedAssetCategory[];
  onClose: () => void; onOpened: (id: string) => void; notify: Notice;
}) {
  const [values, setValues] = useState({ branchId: "", categoryId: "", location: "", notes: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const opened = await api<FixedAssetCountDetail>("/fixed-asset-counts", {
        method: "POST",
        body: JSON.stringify({
          ...(values.branchId ? { branchId: values.branchId } : {}),
          ...(values.categoryId ? { categoryId: values.categoryId } : {}),
          location: values.location.trim() || null,
          notes: values.notes.trim() || null,
        }),
      });
      notify(`${opened.code}: ${opened.summary.expected} ${copy.expected}`);
      onOpened(opened.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={copy.openTitle} description={copy.openDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        {branches.length > 0 && <label><span>{copy.branch}</span><select value={values.branchId} onChange={set("branchId")}>
          <option value="">{branchLabel(branches.find((branch) => branch.isHeadOffice) ?? branches[0]!)}</option>
          {branches.filter((branch) => !branch.isHeadOffice).map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}
        </select></label>}
        <label><span>{copy.category}</span><select value={values.categoryId} onChange={set("categoryId")}>
          <option value="">{copy.allCategories}</option>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.code} — {localizedReferenceName(category)}</option>)}
        </select></label>
        <label><span>{copy.location}</span><input value={values.location} onChange={set("location")} maxLength={200} placeholder={copy.locationHint} /></label>
        <label><span>{copy.notes}</span><input value={values.notes} onChange={set("notes")} maxLength={500} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.open}</Button></div>
    </form>
  </Modal>;
}
