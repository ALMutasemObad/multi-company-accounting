import { useCallback, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api } from "../api";
import { allows, requestIfAllowed, requestValue } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { translate as t } from "../i18n";
import type { Branch, FiscalYear, ListResponse } from "../types";
import { Button, EmptyState, Spinner } from "../ui";
import type { Notice, Budget } from "./budgets-panel-shared";
import { budgetPermissionPolicies, branchesPolicy, message, statusText, branchText } from "./budgets-panel-shared";
import { BudgetForm, BudgetCopyForm, BudgetLinesEditor, BudgetVarianceView } from "./BudgetForms";

// ADR-074: annual operating budgets and budget versus actual.
export function BudgetsPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const policies = budgetPermissionPolicies;
  const [years, setYears] = useState<FiscalYear[]>([]);
  const [yearId, setYearId] = useState("");
  const [items, setItems] = useState<Budget[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Budget | null>(null);
  const [viewing, setViewing] = useState<Budget | null>(null);
  const [copying, setCopying] = useState<Budget | null>(null);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      api<ListResponse<FiscalYear>>("/fiscal-years?page=1&pageSize=50"),
      requestIfAllowed(permissionSet, branchesPolicy, () => api<ListResponse<Branch>>("/branches?page=1&pageSize=100&active=true")),
    ]).then(([yearList, branchList]) => {
      if (!active) return;
      setYears(yearList.data);
      setBranches(requestValue(branchList)?.data ?? []);
      setYearId((current) => current || yearList.data[0]?.id || "");
      if (!yearList.data.length) setLoading(false);
    }).catch((cause: unknown) => { if (active) { setError(message(cause)); setLoading(false); } });
    return () => { active = false; };
  }, [permissionSet]);

  useEffect(() => {
    if (!yearId) return;
    let active = true;
    api<{ data: Budget[] }>(`/budgets?fiscalYearId=${yearId}`)
      .then((result) => { if (active) { setItems(result.data); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(message(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [yearId, revision]);
  const load = useCallback(() => { setLoading(true); setRevision((value) => value + 1); }, []);
  const year = years.find((item) => item.id === yearId);

  async function command(item: Budget, action: "approve" | "reopen" | "delete") {
    const policy = action === "delete" ? policies.manage : policies.approve;
    if (!allows(permissionSet, policy)) return;
    let body: Record<string, unknown> = { version: item.version };
    if (action === "reopen") {
      const answer = await askAction({ title: t("financeAction.budgetReopen.title", { value1: item.name }), message: t("financeAction.budgetReopen.message"), confirmLabel: t("financeAction.budgetReopen.confirm"), reason: { label: t("actionDialog.reason") } });
      if (!answer) return;
      body = { ...body, reason: answer.reason };
    }
    if (action === "delete") {
      const answer = await askAction({ title: t("financeAction.budgetDelete.title", { value1: item.name }), message: t("financeAction.budgetDelete.message"), confirmLabel: t("financeAction.budgetDelete.confirm"), danger: true });
      if (!answer) return;
    }
    setBusy(item.id);
    try {
      await api(action === "delete" ? `/budgets/${item.id}` : `/budgets/${item.id}/${action}`, {
        method: action === "delete" ? "DELETE" : "POST",
        body: JSON.stringify(body),
      });
      notify(t(action === "approve" ? "budgets.approvedNotice" : action === "reopen" ? "budgets.reopenedNotice" : "budgets.deletedNotice"));
      load();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(""); }
  }

  return <div className="budgets-panel">
    <div className="toolbar fiscal-filters">
      <select aria-label={t("budgets.year")} value={yearId} onChange={(event) => { setLoading(true); setYearId(event.target.value); }}>
        {years.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {year && <Can policy={policies.manage}><Button icon="plus" onClick={() => setCreating(true)}>{t("budgets.new")}</Button></Can>}
    </div>
    <p className="muted">{t("budgets.description")}</p>
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => load()}>{t("pages.accounts.030")}</Button></div>
      : loading ? <Spinner label={t("budgets.loading")} />
      : !years.length ? <EmptyState title={t("budgets.noYears")} description={t("budgets.noYearsHint")} />
      : !items.length ? <EmptyState title={t("budgets.empty")} description={t("budgets.emptyHint")} action={<Can policy={policies.manage}><Button icon="plus" onClick={() => setCreating(true)}>{t("budgets.new")}</Button></Can>} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("budgets.name")}</th><th>{t("budgets.branch")}</th><th>{t("budgets.lines")}</th><th>{t("budgets.status")}</th><th></th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}>
          <td><strong>{item.name}</strong>{item.notes && <small>{item.notes}</small>}</td>
          <td>{branchText(item)}</td>
          <td dir="ltr">{item.lineCount}</td>
          <td><span className={`status-chip ${item.status.toLowerCase()}`}>{statusText(item.status)}</span></td>
          <td className="row-actions">
            <Button variant="ghost" icon="reports" onClick={() => setViewing(item)}>{t("budgets.variance")}</Button>
            {item.status === "DRAFT" && <Can policy={policies.manage}><Button variant="ghost" icon="edit" onClick={() => setEditing(item)}>{t("budgets.editLines")}</Button></Can>}
            {item.status === "DRAFT" && <Can policy={policies.approve}><Button variant="secondary" icon="check" disabled={busy === item.id || item.lineCount === 0} onClick={() => void command(item, "approve")}>{t("budgets.approve")}</Button></Can>}
            {item.status === "APPROVED" && <Can policy={policies.approve}><Button variant="secondary" icon="reverse" disabled={busy === item.id} onClick={() => void command(item, "reopen")}>{t("budgets.reopen")}</Button></Can>}
            {item.status === "APPROVED" && <Can policy={policies.manage}><Button variant="ghost" icon="document" disabled={busy === item.id} onClick={() => setCopying(item)}>{t("budgets.copy")}</Button></Can>}
            {item.status === "DRAFT" && <Can policy={policies.manage}><Button variant="ghost" icon="trash" disabled={busy === item.id} onClick={() => void command(item, "delete")}>{t("budgets.delete")}</Button></Can>}
          </td>
        </tr>)}</tbody>
      </table></div>}
    {creating && year && allows(permissionSet, policies.manage) && <BudgetForm year={year} branches={branches} onClose={() => setCreating(false)} onSaved={(budget) => { setCreating(false); notify(t("budgets.createdNotice")); load(); setEditing(budget); }} />}
    {editing && year && allows(permissionSet, policies.manage) && <BudgetLinesEditor budget={editing} year={year} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify(t("budgets.savedNotice")); load(); }} />}
    {copying && allows(permissionSet, policies.manage) && <BudgetCopyForm budget={copying} years={years} onClose={() => setCopying(null)} onSaved={() => { setCopying(null); notify(t("budgets.copiedNotice")); load(); }} />}
    {viewing && <BudgetVarianceView budget={viewing} periodCount={year?.periods.length ?? 0} notify={notify} onClose={() => setViewing(null)} />}
    {actionDialog}
  </div>;
}
