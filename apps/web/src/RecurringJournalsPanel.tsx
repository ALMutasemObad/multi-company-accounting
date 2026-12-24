import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { useAuthorization } from "./authorization-context";
import { formatMoney, statusLabel } from "./domain";
import { localizedReferenceName, translate as t, type TranslationKey } from "./i18n";
import type { Account, ListResponse } from "./types";
import { Button, Modal, Spinner } from "./ui";

type Frequency = "MONTHLY" | "QUARTERLY" | "YEARLY";
type TemplateStatus = "ACTIVE" | "PAUSED" | "ENDED";
export type RecurringJournal = {
  id: string;
  name: string;
  description: string;
  frequency: Frequency;
  startDate: string;
  endDate: string | null;
  nextRunDate: string | null;
  due: boolean;
  runCount: number;
  status: TemplateStatus;
  version: number;
  total: string;
  lines: Array<{ lineNumber: number; accountId: string; costCenterId: string | null; description: string | null; debitAmount: string; creditAmount: string }>;
  runs: Array<{ runDate: string; manualJournalId: string; documentNumber: string; status: string }>;
};

type DraftLine = { accountId: string; description: string; debitAmount: string; creditAmount: string };
const blankLine = (): DraftLine => ({ accountId: "", description: "", debitAmount: "", creditAmount: "" });
const frequencies: Frequency[] = ["MONTHLY", "QUARTERLY", "YEARLY"];

const scale4 = (value: string) => {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,4})?$/u.test(trimmed)) return null;
  const [whole = "0", fraction = ""] = trimmed.split(".");
  return BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4));
};
const fixed4 = (value: bigint) => `${value / 10_000n}.${(value % 10_000n).toString().padStart(4, "0")}`;

/** Checks the lines the way the server does: one side per line, at least two lines, equal totals. */
export function recurringLinesProblem(lines: DraftLine[]): "incomplete" | "oneSide" | "unbalanced" | null {
  if (lines.length < 2 || lines.some((line) => !line.accountId)) return "incomplete";
  let debit = 0n;
  let credit = 0n;
  for (const line of lines) {
    const d = scale4(line.debitAmount || "0");
    const c = scale4(line.creditAmount || "0");
    if (d === null || c === null || (d > 0n) === (c > 0n)) return "oneSide";
    debit += d;
    credit += c;
  }
  return debit === credit ? null : "unbalanced";
}

const frequencyLabel = (frequency: Frequency) => t(`recurringJournals.frequency.${frequency}` as TranslationKey);
const templateStatus = (status: TemplateStatus) => t(`recurringJournals.status.${status}` as TranslationKey);
const reasonMessage = (cause: unknown) => cause instanceof Error ? cause.message : t("recurringJournals.error");

type Props = { accounts: Account[]; notify: (message: string, tone?: "success" | "error") => void; onDrafted: () => void };

// ADR-076: a template writes nothing to the ledger. On a due date a person drafts the manual journal, then posts it as usual.
export function RecurringJournalsPanel({ accounts, notify, onDrafted }: Props) {
  const { dialog, ask } = useActionDialog();
  const { permissionSet } = useAuthorization();
  const canManage = permissionSet.has("recurring_journals.manage");
  const canDraft = canManage && permissionSet.has("manual_journals.create");
  const [expanded, setExpanded] = useState(false);
  const [dueOnly, setDueOnly] = useState(false);
  const [templates, setTemplates] = useState<RecurringJournal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<RecurringJournal | null>(null);
  const attempts = useRef(new Map<string, string>());

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    api<ListResponse<RecurringJournal>>(`/recurring-journals?page=1&pageSize=50${dueOnly ? "&dueOnly=true" : ""}`)
      .then((page) => { if (active) { setTemplates(page.data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [expanded, dueOnly, revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  async function command(template: RecurringJournal, action: "pause" | "resume" | "end") {
    if (action === "end" && !(await ask({ title: t("recurringJournals.endDialog.title"), message: t("recurringJournals.endConfirm"), confirmLabel: t("recurringJournals.endDialog.confirm"), danger: true }))) return;
    try {
      setSelected(await api<RecurringJournal>(`/recurring-journals/${template.id}/${action}`, { method: "POST", body: JSON.stringify({ version: template.version }) }));
      refresh(); notify(t("recurringJournals.saved"), "success");
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  async function draft(template: RecurringJournal) {
    // A retry for the same due date keeps its key, so a lost response cannot draft twice.
    const attempt = `${template.id}:${template.nextRunDate}`;
    const key = attempts.current.get(attempt) ?? idempotencyKey("recurring-journal", crypto.randomUUID());
    attempts.current.set(attempt, key);
    try {
      const result = await api<{ manualJournalId: string; documentNumber: string; template: RecurringJournal }>(`/recurring-journals/${template.id}/generate`, { method: "POST", body: "{}", idempotencyKey: key });
      attempts.current.delete(attempt);
      setSelected(result.template); refresh(); onDrafted();
      notify(t("recurringJournals.drafted", { value1: result.documentNumber }), "success");
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  const accountName = (id: string) => {
    const account = accounts.find((candidate) => candidate.id === id);
    return account ? `${account.code} — ${localizedReferenceName(account)}` : id;
  };

  return <details className="panel recurring-journals-panel" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t("recurringJournals.title")}</summary>
    <p>{t("recurringJournals.description")}</p>
    <div className="toolbar">
      {canManage && <Button icon="plus" onClick={() => setCreating(true)}>{t("recurringJournals.new")}</Button>}
      <label className="checkbox"><input type="checkbox" checked={dueOnly} onChange={(event) => setDueOnly(event.target.checked)} /> {t("recurringJournals.dueOnly")}</label>
    </div>
    {failed ? <div role="alert"><p>{t("recurringJournals.loadError")}</p><Button variant="secondary" onClick={refresh}>{t("common.retry")}</Button></div>
      : !templates ? (expanded ? <Spinner label={t("common.loading")} /> : null)
      : templates.length === 0 ? <p>{t(dueOnly ? "recurringJournals.noneDue" : "recurringJournals.empty")}</p>
      : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("recurringJournals.name")}</th><th>{t("recurringJournals.frequencyLabel")}</th><th>{t("recurringJournals.nextRunDate")}</th><th>{t("recurringJournals.statusLabel")}</th><th>{t("recurringJournals.total")}</th><th>{t("recurringJournals.open")}</th></tr></thead>
        <tbody>{templates.map((template) => <tr key={template.id}><td>{template.name}</td><td>{frequencyLabel(template.frequency)}</td>
          <td><bdi>{template.nextRunDate ?? "—"}</bdi>{template.due && <small> · {t("recurringJournals.dueNow")}</small>}</td><td>{templateStatus(template.status)}</td><td><bdi>{formatMoney(template.total)}</bdi></td>
          <td><Button variant="secondary" onClick={() => setSelected(template)}>{t("recurringJournals.open")}</Button></td></tr>)}</tbody>
      </table></div>}
    {creating && <TemplateForm accounts={accounts} onClose={() => setCreating(false)} onSaved={(template) => { setCreating(false); setSelected(template); refresh(); notify(t("recurringJournals.saved"), "success"); }} />}
    {selected && <Modal title={selected.name} description={`${frequencyLabel(selected.frequency)} · ${templateStatus(selected.status)} · ${selected.startDate}${selected.endDate ? ` → ${selected.endDate}` : ""}`} onClose={() => setSelected(null)} wide>
      <p>{selected.description}</p>
      <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>#</th><th>{t("recurringJournals.account")}</th><th>{t("recurringJournals.lineDescription")}</th><th>{t("recurringJournals.debit")}</th><th>{t("recurringJournals.credit")}</th></tr></thead>
        <tbody>{selected.lines.map((line) => <tr key={line.lineNumber}><td>{line.lineNumber}</td><td>{accountName(line.accountId)}</td><td>{line.description ?? ""}</td><td><bdi>{formatMoney(line.debitAmount)}</bdi></td><td><bdi>{formatMoney(line.creditAmount)}</bdi></td></tr>)}</tbody>
      </table></div>
      <p>{selected.nextRunDate ? t("recurringJournals.nextHint", { value1: selected.nextRunDate }) : t("recurringJournals.noNext")}</p>
      {selected.runs.length > 0 && <section aria-labelledby="rj-runs"><h3 id="rj-runs">{t("recurringJournals.runs")}</h3><ul>{selected.runs.map((run) => <li key={run.manualJournalId}><bdi>{run.runDate}</bdi> · <bdi>{run.documentNumber}</bdi> · {statusLabel(run.status as Parameters<typeof statusLabel>[0])}</li>)}</ul></section>}
      {canManage && <div className="form-actions">
        {canDraft && selected.due && <Button onClick={() => void draft(selected)}>{t("recurringJournals.draftNext")}</Button>}
        {selected.status === "ACTIVE" && <Button variant="secondary" onClick={() => void command(selected, "pause")}>{t("recurringJournals.pause")}</Button>}
        {selected.status === "PAUSED" && <Button variant="secondary" onClick={() => void command(selected, "resume")}>{t("recurringJournals.resume")}</Button>}
        {selected.status !== "ENDED" && <Button variant="ghost" onClick={() => void command(selected, "end")}>{t("recurringJournals.end")}</Button>}
      </div>}
    </Modal>}
    {dialog}
  </details>;
}

function TemplateForm({ accounts, onClose, onSaved }: { accounts: Account[]; onClose: () => void; onSaved: (template: RecurringJournal) => void }) {
  const postable = accounts.filter((account) => account.isActive && account.allowsPosting);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [frequency, setFrequency] = useState<Frequency>("MONTHLY");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([blankLine(), blankLine()]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const setLine = (index: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line));
  const totals = lines.reduce((sum, line) => ({ debit: sum.debit + (scale4(line.debitAmount || "0") ?? 0n), credit: sum.credit + (scale4(line.creditAmount || "0") ?? 0n) }), { debit: 0n, credit: 0n });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = recurringLinesProblem(lines);
    if (!name.trim() || !description.trim() || !startDate || problem) { setError(t(`recurringJournals.problem.${problem ?? "incomplete"}` as TranslationKey)); return; }
    setSaving(true); setError("");
    try {
      onSaved(await api<RecurringJournal>("/recurring-journals", { method: "POST", body: JSON.stringify({
        name: name.trim(), description: description.trim(), frequency, startDate, endDate: endDate || null,
        lines: lines.map((line) => ({ accountId: line.accountId, description: line.description.trim() || null, debitAmount: fixed4(scale4(line.debitAmount || "0")!), creditAmount: fixed4(scale4(line.creditAmount || "0")!) })),
      }) }));
    } catch (cause) { setError(reasonMessage(cause)); } finally { setSaving(false); }
  }

  return <Modal title={t("recurringJournals.new")} description={t("recurringJournals.formHint")} onClose={onClose} wide><form className="form-grid" onSubmit={(event) => void submit(event)}>
    {error && <div className="form-error full" role="alert">{error}</div>}
    <label><span>{t("recurringJournals.name")}</span><input maxLength={200} value={name} onChange={(event) => setName(event.target.value)} required /></label>
    <label><span>{t("recurringJournals.frequencyLabel")}</span><select value={frequency} onChange={(event) => setFrequency(event.target.value as Frequency)}>{frequencies.map((value) => <option key={value} value={value}>{frequencyLabel(value)}</option>)}</select></label>
    <label className="full"><span>{t("recurringJournals.journalDescription")}</span><input maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} required /></label>
    <label><span>{t("recurringJournals.startDate")}</span><input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} required /></label>
    <label><span>{t("recurringJournals.endDate")}</span><input type="date" value={endDate} min={startDate} onChange={(event) => setEndDate(event.target.value)} /></label>
    <fieldset className="full"><legend>{t("recurringJournals.lines")}</legend>{lines.map((line, index) => <div className="journal-line-editor" key={index}>
      <span className="line-index">{index + 1}</span>
      <label><span>{t("recurringJournals.account")}</span><select value={line.accountId} onChange={(event) => setLine(index, { accountId: event.target.value })} required>
        <option value="">{t("recurringJournals.chooseAccount")}</option>{postable.map((account) => <option key={account.id} value={account.id}>{account.code} — {localizedReferenceName(account)}</option>)}</select></label>
      <label><span>{t("recurringJournals.lineDescription")}</span><input maxLength={500} value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} /></label>
      <label><span>{t("recurringJournals.debit")}</span><input dir="ltr" inputMode="decimal" value={line.debitAmount} onChange={(event) => setLine(index, { debitAmount: event.target.value })} /></label>
      <label><span>{t("recurringJournals.credit")}</span><input dir="ltr" inputMode="decimal" value={line.creditAmount} onChange={(event) => setLine(index, { creditAmount: event.target.value })} /></label>
      <Button type="button" variant="ghost" icon="trash" disabled={lines.length <= 2} onClick={() => setLines((current) => current.filter((_, position) => position !== index))}>{t("recurringJournals.removeLine")}</Button>
    </div>)}
      <Button type="button" variant="secondary" icon="plus" disabled={lines.length >= 200} onClick={() => setLines((current) => [...current, blankLine()])}>{t("recurringJournals.addLine")}</Button>
      <p role="status">{t("recurringJournals.totals", { value1: formatMoney(fixed4(totals.debit)), value2: formatMoney(fixed4(totals.credit)) })}</p>
    </fieldset>
    <div className="form-actions full"><Button type="button" variant="secondary" onClick={onClose}>{t("recurringJournals.close")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("recurringJournals.save")}</Button></div>
  </form></Modal>;
}
