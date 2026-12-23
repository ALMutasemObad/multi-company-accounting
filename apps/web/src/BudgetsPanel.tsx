import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, downloadFile, idempotencyKey } from "./api";
import { allows, requestIfAllowed, requestValue } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import { endpointPermissionPolicies } from "./endpoint-permissions";
import { localizedReferenceName, translate as t } from "./i18n";
import type { Account, Branch, FiscalYear, ListResponse } from "./types";
import { Button, EmptyState, Modal, Spinner } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type BudgetStatus = "DRAFT" | "APPROVED";
export type Budget = {
  id: string;
  fiscalYearId: string;
  fiscalYearName: string;
  branchId: string | null;
  branch: { id: string; code: string; nameAr: string; nameEn: string | null } | null;
  name: string;
  status: BudgetStatus;
  notes: string | null;
  lineCount: number;
  version: number;
  approvedAt: string | null;
};
type BudgetLine = { accountId: string; accountCode: string; accountNameAr: string; accountNameEn: string | null; fiscalPeriodId: string; periodNumber: number; amount: string };
type BudgetDetail = Budget & { lines: BudgetLine[] };
type Figures = { budget: string; actual: string; variance: string; variancePercent: string | null; favourable: boolean | null };
type BudgetVariance = {
  budget: Budget;
  throughPeriod: number;
  periods: { fiscalPeriodId: string; periodNumber: number; name: string }[];
  accounts: (Figures & { accountId: string; accountCode: string; accountNameAr: string; accountNameEn: string | null; accountClass: "REVENUE" | "EXPENSE" })[];
  totals: { revenue: Figures; expense: Figures; netIncome: Figures };
};
/** One editable row of the grid: an account and its amount for each period id. */
export type BudgetGridRow = { accountId: string; amounts: Record<string, string> };

const permission = <Code extends string>(code: Code) => ({ permission: code }) as const;
export const budgetPermissionPolicies = {
  view: permission("budgets.view"),
  manage: permission("budgets.manage"),
  approve: permission("budgets.approve"),
} as const;
const branchesPolicy = permission("branches.view");

const AMOUNT = /^(0|[1-9]\d{0,14})(\.\d{1,4})?$/;
/** True for an amount the API accepts: blank (zero) or up to four decimals, never negative. */
export function budgetAmountValid(value: string) {
  const trimmed = value.trim();
  return trimmed === "" || AMOUNT.test(trimmed);
}

/** The lines the API stores for a grid: blank and zero cells are left out. */
export function budgetGridLines(rows: BudgetGridRow[]) {
  return rows.flatMap((row) => Object.entries(row.amounts)
    .map(([fiscalPeriodId, amount]) => ({ accountId: row.accountId, fiscalPeriodId, amount: amount.trim() }))
    .filter((line) => line.amount !== "" && !/^0+(\.0+)?$/.test(line.amount)));
}

/** Splits an annual amount evenly over the periods; the last period takes the rounding remainder. */
export function spreadAnnualAmount(total: string, periodIds: string[]) {
  if (!AMOUNT.test(total.trim()) || periodIds.length === 0) return null;
  const [whole = "0", fraction = ""] = total.trim().split(".");
  const scaled = BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4));
  const share = scaled / BigInt(periodIds.length);
  const format = (value: bigint) => `${value / 10_000n}.${(value % 10_000n).toString().padStart(4, "0")}`;
  return Object.fromEntries(periodIds.map((id, index) => [id, format(index === periodIds.length - 1 ? scaled - share * BigInt(periodIds.length - 1) : share)]));
}

/** Sums four-decimal amounts exactly. */
export function sumAmounts(values: string[]) {
  let total = 0n;
  for (const value of values) {
    const trimmed = value.trim();
    if (!AMOUNT.test(trimmed)) continue;
    const [whole = "0", fraction = ""] = trimmed.split(".");
    total += BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4));
  }
  return `${total / 10_000n}.${(total % 10_000n).toString().padStart(4, "0")}`;
}

export type BudgetVarianceExportFormat = "csv" | "xlsx" | "pdf";
/** The download path for the variance report, with the same through-period as the screen. */
export function budgetVarianceExportPath(budgetId: string, format: BudgetVarianceExportFormat, throughPeriod: string) {
  return `/budgets/${budgetId}/variance/export/${format}${throughPeriod ? `?throughPeriod=${throughPeriod}` : ""}`;
}

const PERCENT = /^-?\d{1,4}(\.\d{1,4})?$/;
/** True for an adjustment percent the API accepts: a decimal string from -100 to 1000. */
export function budgetCopyPercentValid(value: string) {
  const trimmed = value.trim();
  if (!PERCENT.test(trimmed)) return false;
  const scaled = Math.round(Number(trimmed) * 10_000);
  return scaled >= -1_000_000 && scaled <= 10_000_000;
}
/** The copy request body; a blank percent means no adjustment. */
export function budgetCopyBody(targetFiscalYearId: string, name: string, adjustmentPercent: string) {
  return {
    targetFiscalYearId,
    ...(name.trim() ? { name: name.trim() } : {}),
    adjustmentPercent: adjustmentPercent.trim() || "0",
  };
}

const message = (cause: unknown) => cause instanceof Error ? cause.message : t("budgets.error");
const statusText = (status: BudgetStatus) => status === "APPROVED" ? t("budgets.approved") : t("budgets.draft");
const branchText = (budget: Budget) => budget.branch ? `${budget.branch.code} — ${localizedReferenceName(budget.branch)}` : t("budgets.wholeCompany");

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

function BudgetForm({ year, branches, onClose, onSaved }: { year: FiscalYear; branches: Branch[]; onClose: () => void; onSaved: (budget: Budget) => void }) {
  const [name, setName] = useState("");
  const [branchId, setBranchId] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) { setError(t("budgets.nameRequired")); return; }
    setSaving(true); setError("");
    try {
      const budget = await api<Budget>("/budgets", { method: "POST", body: JSON.stringify({ fiscalYearId: year.id, branchId: branchId || null, name: name.trim(), notes: notes.trim() || null }) });
      onSaved(budget);
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }
  return <Modal title={t("budgets.new")} description={t("budgets.newDescription", { value1: year.name })} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <label><span>{t("budgets.name")}</span><input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} required /></label>
      <label><span>{t("budgets.branch")}</span><select value={branchId} onChange={(event) => setBranchId(event.target.value)}>
        <option value="">{t("budgets.wholeCompany")}</option>
        {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} — {localizedReferenceName(branch)}</option>)}
      </select></label>
      <label><span>{t("budgets.notes")}</span><textarea value={notes} maxLength={1000} rows={2} onChange={(event) => setNotes(event.target.value)} /></label>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button><Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("budgets.create")}</Button></div>
    </form>
  </Modal>;
}

// ADR-085: copy an approved budget into another fiscal year as a draft.
function BudgetCopyForm({ budget, years, onClose, onSaved }: { budget: Budget; years: FiscalYear[]; onClose: () => void; onSaved: () => void }) {
  const targets = years.filter((item) => item.id !== budget.fiscalYearId);
  const [targetYearId, setTargetYearId] = useState(targets[0]?.id ?? "");
  const [name, setName] = useState(budget.name);
  const [percent, setPercent] = useState("0");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!targetYearId || !budgetCopyPercentValid(percent)) { setError(t("budgets.copyPercentHint")); return; }
    const body = JSON.stringify(budgetCopyBody(targetYearId, name, percent));
    // A retry of the same request keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("budget-copy", crypto.randomUUID()) };
    setSaving(true); setError("");
    try {
      await api<Budget>(`/budgets/${budget.id}/copy`, { method: "POST", body, idempotencyKey: attempt.current.key });
      attempt.current = null;
      onSaved();
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }
  return <Modal title={t("budgets.copyTitle")} description={t("budgets.copyDescription")} onClose={onClose}>
    <form className="document-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!targets.length ? <p>{t("budgets.copyNoOtherYear")}</p> : <>
        <label><span>{t("budgets.copyTargetYear")}</span><select value={targetYearId} onChange={(event) => setTargetYearId(event.target.value)} required>
          {targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label><span>{t("budgets.copyName")}</span><input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} /></label>
        <label><span>{t("budgets.copyPercent")}</span><input dir="ltr" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} required />
          <small>{t("budgets.copyPercentHint")}</small></label>
      </>}
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button>
        <Button type="submit" disabled={saving || !targets.length}>{saving ? t("pages.accounts.066") : t("budgets.copy")}</Button></div>
    </form>
  </Modal>;
}

function BudgetLinesEditor({ budget, year, onClose, onSaved }: { budget: Budget; year: FiscalYear; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const periods = useMemo(() => [...year.periods].sort((a, b) => a.periodNumber - b.periodNumber), [year.periods]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rows, setRows] = useState<BudgetGridRow[]>([]);
  const [version, setVersion] = useState(budget.version);
  const [adding, setAdding] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      api<BudgetDetail>(`/budgets/${budget.id}`),
      requestIfAllowed(permissionSet, endpointPermissionPolicies.accounts, () => api<ListResponse<Account>>("/accounts?page=1&pageSize=100&active=true&allowsPosting=true&accountClasses=REVENUE,EXPENSE")),
    ]).then(([detail, accountList]) => {
      if (!active) return;
      setVersion(detail.version);
      const grouped = new Map<string, BudgetGridRow>();
      for (const line of detail.lines) {
        const row = grouped.get(line.accountId) ?? { accountId: line.accountId, amounts: {} };
        row.amounts[line.fiscalPeriodId] = line.amount;
        grouped.set(line.accountId, row);
      }
      setRows([...grouped.values()]);
      const known = requestValue(accountList)?.data ?? [];
      const missing = detail.lines.filter((line) => !known.some((account) => account.id === line.accountId));
      setAccounts([...known, ...missing.filter((line, index) => missing.findIndex((other) => other.accountId === line.accountId) === index).map((line) => ({ id: line.accountId, code: line.accountCode, nameAr: line.accountNameAr, nameEn: line.accountNameEn } as Account))]);
    }).catch((cause: unknown) => { if (active) setError(message(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [budget.id, permissionSet]);

  const accountLabel = (id: string) => {
    const account = accounts.find((item) => item.id === id);
    return account ? `${account.code} — ${localizedReferenceName(account)}` : id;
  };
  const available = accounts.filter((account) => !rows.some((row) => row.accountId === account.id));
  const invalid = rows.some((row) => Object.values(row.amounts).some((value) => !budgetAmountValid(value)));
  const setCell = (accountId: string, periodId: string, value: string) => setRows((items) => items.map((row) => row.accountId === accountId ? { ...row, amounts: { ...row.amounts, [periodId]: value } } : row));
  async function spread(accountId: string) {
    const answer = await askAction({ title: t("financeAction.budgetSpread.title"), message: t("financeAction.budgetSpread.message"), confirmLabel: t("financeAction.budgetSpread.confirm"), reason: { label: t("financeAction.budgetSpread.amount"), minLength: 1 } });
    if (!answer) return;
    const total = answer.reason;
    const amounts = spreadAnnualAmount(total, periods.map((period) => period.id));
    if (!amounts) { setError(t("budgets.invalidAmount")); return; }
    setRows((items) => items.map((row) => row.accountId === accountId ? { ...row, amounts } : row));
  }

  async function save() {
    if (invalid) { setError(t("budgets.invalidAmount")); return; }
    setSaving(true); setError("");
    try {
      await api(`/budgets/${budget.id}/lines`, { method: "PUT", body: JSON.stringify({ version, lines: budgetGridLines(rows) }) });
      onSaved();
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }

  return <Modal title={t("budgets.editTitle", { value1: budget.name })} description={t("budgets.editDescription")} onClose={onClose} wide>
    {loading ? <Spinner label={t("budgets.loading")} /> : <div className="document-form">
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="toolbar">
        <select aria-label={t("budgets.addAccount")} value={adding} onChange={(event) => setAdding(event.target.value)}>
          <option value="">{t("budgets.addAccount")}</option>
          {available.map((account) => <option key={account.id} value={account.id}>{account.code} — {localizedReferenceName(account)}</option>)}
        </select>
        <Button type="button" variant="secondary" icon="plus" disabled={!adding} onClick={() => { setRows((items) => [...items, { accountId: adding, amounts: {} }]); setAdding(""); }}>{t("budgets.add")}</Button>
      </div>
      {!rows.length ? <EmptyState title={t("budgets.noLines")} description={t("budgets.noLinesHint")} />
        : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table budget-grid">
          <thead><tr><th>{t("budgets.account")}</th>{periods.map((period) => <th key={period.id}>{period.name}</th>)}<th>{t("budgets.total")}</th><th></th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.accountId}>
            <td><strong>{accountLabel(row.accountId)}</strong></td>
            {periods.map((period) => <td key={period.id}><input inputMode="decimal" dir="ltr" aria-label={`${accountLabel(row.accountId)} ${period.name}`} aria-invalid={!budgetAmountValid(row.amounts[period.id] ?? "")} value={row.amounts[period.id] ?? ""} onChange={(event) => setCell(row.accountId, period.id, event.target.value)} /></td>)}
            <td dir="ltr"><strong>{sumAmounts(Object.values(row.amounts))}</strong></td>
            <td className="row-actions"><Button type="button" variant="ghost" onClick={() => void spread(row.accountId)}>{t("budgets.spread")}</Button><Button type="button" variant="ghost" icon="trash" aria-label={t("budgets.removeAccount")} onClick={() => setRows((items) => items.filter((item) => item.accountId !== row.accountId))} /></td>
          </tr>)}</tbody>
        </table></div>}
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button><Button type="button" disabled={saving || invalid} onClick={() => void save()}>{saving ? t("pages.accounts.066") : t("budgets.saveLines")}</Button></div>
    </div>}
    {actionDialog}
  </Modal>;
}

function BudgetVarianceView({ budget, periodCount, notify, onClose }: { budget: Budget; periodCount: number; notify: Notice; onClose: () => void }) {
  const [through, setThrough] = useState("");
  const [report, setReport] = useState<BudgetVariance | null>(null);
  const [error, setError] = useState("");
  const [downloading, setDownloading] = useState("");
  async function download(format: BudgetVarianceExportFormat) {
    setDownloading(format);
    try {
      await downloadFile(budgetVarianceExportPath(budget.id, format, through), `budget-variance-${budget.id}.${format}`);
    } catch (cause) { notify(message(cause), "error"); }
    finally { setDownloading(""); }
  }
  useEffect(() => {
    let active = true;
    api<BudgetVariance>(`/budgets/${budget.id}/variance${through ? `?throughPeriod=${through}` : ""}`)
      .then((result) => { if (active) { setReport(result); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [budget.id, through]);
  const figures = (value: Figures) => <>
    <td dir="ltr">{value.budget}</td><td dir="ltr">{value.actual}</td>
    <td dir="ltr" className={value.favourable === null ? "" : value.favourable ? "positive-text" : "negative-text"}>{value.variance}</td>
    <td dir="ltr">{value.variancePercent === null ? "—" : `${value.variancePercent}%`}</td>
  </>;
  return <Modal title={t("budgets.varianceTitle", { value1: budget.name })} description={t("budgets.varianceDescription")} onClose={onClose} wide>
    {error ? <div className="form-error" role="alert">{error}</div> : !report ? <Spinner label={t("budgets.loading")} /> : <>
      <div className="toolbar">
        <label><span>{t("budgets.throughPeriod")}</span><select value={through || String(report.throughPeriod)} onChange={(event) => setThrough(event.target.value)}>
          {Array.from({ length: Math.max(periodCount, report.throughPeriod) }, (_, index) => index + 1).map((number) => <option key={number} value={number}>{number}</option>)}
        </select></label>
        <Button type="button" variant="secondary" icon="document" disabled={downloading !== ""} onClick={() => void download("csv")}>{t("budgets.exportCsv")}</Button>
        <Button type="button" variant="secondary" icon="document" disabled={downloading !== ""} onClick={() => void download("xlsx")}>{t("budgets.exportXlsx")}</Button>
        <Button type="button" variant="secondary" icon="document" disabled={downloading !== ""} onClick={() => void download("pdf")}>{t("budgets.exportPdf")}</Button>
      </div>
      {!report.accounts.length ? <EmptyState title={t("budgets.noVariance")} description={t("budgets.noVarianceHint")} />
        : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
          <thead><tr><th>{t("budgets.account")}</th><th>{t("budgets.budgetAmount")}</th><th>{t("budgets.actual")}</th><th>{t("budgets.difference")}</th><th>{t("budgets.percent")}</th></tr></thead>
          <tbody>
            {report.accounts.map((row) => <tr key={row.accountId}><td>{row.accountCode} — {localizedReferenceName({ nameAr: row.accountNameAr, nameEn: row.accountNameEn })}</td>{figures(row)}</tr>)}
            <tr><td><strong>{t("budgets.totalRevenue")}</strong></td>{figures(report.totals.revenue)}</tr>
            <tr><td><strong>{t("budgets.totalExpense")}</strong></td>{figures(report.totals.expense)}</tr>
            <tr><td><strong>{t("budgets.netIncome")}</strong></td>{figures(report.totals.netIncome)}</tr>
          </tbody>
        </table></div>}
    </>}
  </Modal>;
}
