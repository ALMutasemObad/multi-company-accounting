import { type FormEvent, useEffect, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, downloadFile, idempotencyKey } from "./api";
import { allows } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import { formatMoney } from "./domain";
import { translate as t } from "./i18n";
import type { ListResponse } from "./types";
import { Button, EmptyState, Modal, Spinner } from "./ui";
import { CollectionRemindersPanel, ReminderPreviewModal, reminderStatusText, type ReminderStatus, type ReminderTrigger } from "./CollectionRemindersPanel";

type Notice = (message: string, tone?: "success" | "error") => void;
export type CollectionChannel = "CALL" | "EMAIL" | "VISIT" | "MESSAGE" | "OTHER";
export type CollectionOutcome = "PROMISED_TO_PAY" | "DISPUTED" | "NO_ANSWER" | "PAYMENT_CLAIMED" | "OTHER";
export type PromiseStatus = "PENDING" | "MISSED";
export type CollectionOverviewRow = {
  customerId: string;
  customerCode: string;
  customerName: string;
  totalOutstanding: string;
  pastDue: string;
  overdueInvoices: number;
  oldestDaysOverdue: number;
  lastFollowUp: { contactedOn: string; channel: CollectionChannel; outcome: CollectionOutcome } | null;
  nextFollowUpOn: string | null;
  followUpDue: boolean;
  promise: { date: string; amount: string; status: PromiseStatus } | null;
  lastReminder: { runDate: string; status: ReminderStatus; trigger: ReminderTrigger } | null;
  reminderOptedOut: boolean;
  hasEmail: boolean;
};
export type CollectionsOverview = {
  asOf: string;
  currency: string;
  totals: { customers: number; pastDue: string; followUpsDue: number; missedPromises: number };
  data: CollectionOverviewRow[];
};
export type CollectionFollowUp = {
  id: string;
  customerId: string;
  salesInvoiceNumber: string | null;
  contactedOn: string;
  channel: CollectionChannel;
  outcome: CollectionOutcome;
  note: string;
  promisedPaymentDate: string | null;
  promisedAmount: string | null;
  nextFollowUpOn: string | null;
  status: "ACTIVE" | "VOIDED";
  version: number;
  createdBy: { id: string; displayName: string };
  voidReason: string | null;
};
export type FollowUpDraft = {
  contactedOn: string;
  channel: CollectionChannel;
  outcome: CollectionOutcome;
  note: string;
  promisedPaymentDate: string;
  promisedAmount: string;
  nextFollowUpOn: string;
};

// ADR-078: collections permissions; the overview also needs the sales entitlement.
export const collectionPermissionPolicies = {
  view: { permission: "collections.view" },
  manage: { permission: "collections.manage" },
} as const;

export const collectionChannels: CollectionChannel[] = ["CALL", "EMAIL", "VISIT", "MESSAGE", "OTHER"];
export const collectionOutcomes: CollectionOutcome[] = ["PROMISED_TO_PAY", "DISPUTED", "NO_ANSWER", "PAYMENT_CLAIMED", "OTHER"];

/**
 * ADR-078: the request body for a follow-up, or the i18n key of the first
 * problem. Mirrors the server rules so the collector sees them before saving.
 */
export type FollowUpProblem = "collections.errorNote" | "collections.errorContactDate" | "collections.errorPromise" | "collections.errorDates";
export function followUpRequest(draft: FollowUpDraft, today: string):
  | { body: Record<string, string> }
  | { error: FollowUpProblem } {
  const note = draft.note.trim();
  if (note.length < 3) return { error: "collections.errorNote" };
  if (!draft.contactedOn || draft.contactedOn > today) return { error: "collections.errorContactDate" };
  const promised = draft.outcome === "PROMISED_TO_PAY";
  const amount = draft.promisedAmount.trim();
  if (promised) {
    if (!draft.promisedPaymentDate || !/^\d+(\.\d{1,4})?$/.test(amount) || !/[1-9]/.test(amount)) return { error: "collections.errorPromise" };
    if (draft.promisedPaymentDate < draft.contactedOn) return { error: "collections.errorDates" };
  }
  if (draft.nextFollowUpOn && draft.nextFollowUpOn < draft.contactedOn) return { error: "collections.errorDates" };
  return {
    body: {
      contactedOn: draft.contactedOn,
      channel: draft.channel,
      outcome: draft.outcome,
      note,
      ...(promised ? { promisedPaymentDate: draft.promisedPaymentDate, promisedAmount: amount } : {}),
      ...(draft.nextFollowUpOn ? { nextFollowUpOn: draft.nextFollowUpOn } : {}),
    },
  };
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export function collectionsOverviewExportPath(asOf: string, format: "csv" | "xlsx" | "pdf") {
  return `/collections/overview/export/${format}?asOf=${asOf}`;
}
const message = (cause: unknown) => cause instanceof Error ? cause.message : t("collections.error");
const channelKeys = { CALL: "collections.channelCall", EMAIL: "collections.channelEmail", VISIT: "collections.channelVisit", MESSAGE: "collections.channelMessage", OTHER: "collections.channelOther" } as const;
const outcomeKeys = { PROMISED_TO_PAY: "collections.outcomePromised", DISPUTED: "collections.outcomeDisputed", NO_ANSWER: "collections.outcomeNoAnswer", PAYMENT_CLAIMED: "collections.outcomeClaimed", OTHER: "collections.outcomeOther" } as const;
const channelText = (channel: CollectionChannel) => t(channelKeys[channel]);
const outcomeText = (outcome: CollectionOutcome) => t(outcomeKeys[outcome]);

// ADR-078: overdue customers with their last follow-up and any promise to pay.
export function CollectionsPanel({ notify }: { notify: Notice }) {
  const [asOf, setAsOf] = useState(todayIso());
  const [report, setReport] = useState<CollectionsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [logging, setLogging] = useState<CollectionOverviewRow | null>(null);
  const [history, setHistory] = useState<CollectionOverviewRow | null>(null);
  const [reminding, setReminding] = useState<CollectionOverviewRow | null>(null);

  useEffect(() => {
    let active = true;
    api<CollectionsOverview>(`/collections/overview?asOf=${asOf}`)
      .then((result) => { if (active) { setReport(result); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(message(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [asOf, revision]);
  const reload = () => { setLoading(true); setRevision((value) => value + 1); };

  return <article className="panel collections-panel">
    <header><div><h2>{t("collections.title")}</h2><p>{t("collections.description")}</p></div></header>
    <div className="report-toolbar"><label><span>{t("collections.asOf")}</span><input type="date" value={asOf} onChange={(event) => { if (event.target.value) { setLoading(true); setAsOf(event.target.value); } }} /></label><Button variant="secondary" onClick={reload}>{t("collections.refresh")}</Button><div className="report-export-actions"><Button variant="secondary" onClick={() => void downloadFile(collectionsOverviewExportPath(asOf, "csv"), `collections-overview-${asOf}.csv`)}>CSV</Button><Button variant="secondary" onClick={() => void downloadFile(collectionsOverviewExportPath(asOf, "xlsx"), `collections-overview-${asOf}.xlsx`)}>Excel</Button><Button variant="secondary" onClick={() => void downloadFile(collectionsOverviewExportPath(asOf, "pdf"), `collections-overview-${asOf}.pdf`)}>PDF</Button></div></div>
    {report && !error && <dl className="collections-summary">
      <div><dt>{t("collections.customers")}</dt><dd>{report.totals.customers}</dd></div>
      <div><dt>{t("collections.pastDue")}</dt><dd dir="ltr">{formatMoney(report.totals.pastDue)} {report.currency}</dd></div>
      <div><dt>{t("collections.followUpsDue")}</dt><dd>{report.totals.followUpsDue}</dd></div>
      <div><dt>{t("collections.missedPromises")}</dt><dd className={report.totals.missedPromises ? "text-danger" : ""}>{report.totals.missedPromises}</dd></div>
    </dl>}
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={reload}>{t("pages.accounts.030")}</Button></div>
      : loading ? <Spinner label={t("collections.loading")} />
      : !report?.data.length ? <EmptyState title={t("collections.empty")} description={t("collections.emptyHint")} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table collections-table">
        <thead><tr><th>{t("pages.sales-invoices.039")}</th><th>{t("collections.pastDue")}</th><th>{t("collections.oldest")}</th><th>{t("collections.lastFollowUp")}</th><th>{t("collections.nextFollowUp")}</th><th>{t("collections.promise")}</th><th>{t("collectionReminders.lastReminder")}</th><th></th></tr></thead>
        <tbody>{report.data.map((row) => <tr key={row.customerId} className={row.followUpDue ? "collections-due" : ""}>
          <td><strong>{row.customerName}</strong><small dir="ltr">{row.customerCode}</small></td>
          <td className="money-cell">{formatMoney(row.pastDue)}<small>{t("collections.invoiceCount", { value1: String(row.overdueInvoices) })}</small></td>
          <td>{t("collections.days", { value1: String(row.oldestDaysOverdue) })}</td>
          <td>{row.lastFollowUp ? <><span dir="ltr">{row.lastFollowUp.contactedOn}</span><small>{channelText(row.lastFollowUp.channel)} · {outcomeText(row.lastFollowUp.outcome)}</small></> : <span className="muted">{t("collections.never")}</span>}</td>
          <td><span dir="ltr">{row.nextFollowUpOn ?? "—"}</span>{row.followUpDue && <small className="text-danger">{t("collections.dueNow")}</small>}</td>
          <td>{row.promise ? <><span dir="ltr">{formatMoney(row.promise.amount)} · {row.promise.date}</span><small className={row.promise.status === "MISSED" ? "text-danger" : ""}>{t(row.promise.status === "MISSED" ? "collections.promiseMissed" : "collections.promisePending")}</small></> : "—"}</td>
          <td>{row.reminderOptedOut ? <span className="muted">{t("collectionReminders.optedOutLabel")}</span>
            : row.lastReminder ? <><span dir="ltr">{row.lastReminder.runDate}</span><small>{reminderStatusText(row.lastReminder.status)}</small></>
            : !row.hasEmail ? <span className="muted">{t("collectionReminders.noEmailLabel")}</span>
            : <span className="muted">{t("collections.never")}</span>}</td>
          <td><div className="inline-actions">
            <Can policy={collectionPermissionPolicies.manage}><Button variant="secondary" icon="plus" onClick={() => setLogging(row)}>{t("collections.log")}</Button></Can>
            <Button variant="ghost" onClick={() => setHistory(row)}>{t("collections.history")}</Button>
            <Button variant="ghost" onClick={() => setReminding(row)}>{t("collectionReminders.preview")}</Button>
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    {logging && <FollowUpForm row={logging} onClose={() => setLogging(null)} onSaved={() => { setLogging(null); notify(t("collections.saved")); reload(); }} />}
    {history && <FollowUpHistory row={history} notify={notify} onClose={() => setHistory(null)} onChanged={reload} />}
    {reminding && <ReminderPreviewModal customerId={reminding.customerId} customerName={reminding.customerName} notify={notify} onClose={() => setReminding(null)} onChanged={reload} />}
    <CollectionRemindersPanel notify={notify} revision={revision} onChanged={reload} />
  </article>;
}

function FollowUpForm({ row, onClose, onSaved }: { row: CollectionOverviewRow; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [draft, setDraft] = useState<FollowUpDraft>({ contactedOn: todayIso(), channel: "CALL", outcome: "NO_ANSWER", note: "", promisedPaymentDate: "", promisedAmount: "", nextFollowUpOn: "" });
  // A retry of the same request reuses its key; an edited request gets a new one.
  const [attempt, setAttempt] = useState<{ body: string; key: string } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof FollowUpDraft>(field: K, value: FollowUpDraft[K]) => setDraft((current) => ({ ...current, [field]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, collectionPermissionPolicies.manage)) return;
    const request = followUpRequest(draft, todayIso());
    if ("error" in request) { setError(t(request.error)); return; }
    const body = JSON.stringify(request.body);
    const key = attempt?.body === body ? attempt.key : idempotencyKey("collection-follow-up", row.customerId);
    setAttempt({ body, key });
    setSaving(true); setError("");
    try {
      await api(`/customers/${row.customerId}/collection-follow-ups`, { method: "POST", idempotencyKey: key, body });
      onSaved();
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }

  return <Modal title={t("collections.logTitle", { value1: row.customerName })} description={t("collections.logHint")} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{t("collections.contactedOn")}</span><input type="date" value={draft.contactedOn} max={todayIso()} onChange={(event) => set("contactedOn", event.target.value)} required /></label>
        <label><span>{t("collections.channel")}</span><select value={draft.channel} onChange={(event) => set("channel", event.target.value as CollectionChannel)}>{collectionChannels.map((value) => <option key={value} value={value}>{channelText(value)}</option>)}</select></label>
        <label><span>{t("collections.outcome")}</span><select value={draft.outcome} onChange={(event) => set("outcome", event.target.value as CollectionOutcome)}>{collectionOutcomes.map((value) => <option key={value} value={value}>{outcomeText(value)}</option>)}</select></label>
        <label><span>{t("collections.nextFollowUp")}</span><input type="date" value={draft.nextFollowUpOn} min={draft.contactedOn} onChange={(event) => set("nextFollowUpOn", event.target.value)} /></label>
        {draft.outcome === "PROMISED_TO_PAY" && <>
          <label><span>{t("collections.promisedDate")}</span><input type="date" value={draft.promisedPaymentDate} min={draft.contactedOn} onChange={(event) => set("promisedPaymentDate", event.target.value)} required /></label>
          <label><span>{t("collections.promisedAmount")}</span><input dir="ltr" inputMode="decimal" value={draft.promisedAmount} onChange={(event) => set("promisedAmount", event.target.value)} required /></label>
        </>}
        <label className="wide"><span>{t("collections.note")}</span><textarea value={draft.note} maxLength={1000} rows={3} onChange={(event) => set("note", event.target.value)} required /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button><Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("pages.accounts.067")}</Button></div>
    </form>
  </Modal>;
}

function FollowUpHistory({ row, notify, onClose, onChanged }: { row: CollectionOverviewRow; notify: Notice; onClose: () => void; onChanged: () => void }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [items, setItems] = useState<CollectionFollowUp[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    api<ListResponse<CollectionFollowUp>>(`/customers/${row.customerId}/collection-follow-ups?page=1&pageSize=50&includeVoided=true`)
      .then((result) => { if (active) setItems(result.data); })
      .catch((cause: unknown) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [row.customerId, revision]);

  async function voidFollowUp(item: CollectionFollowUp) {
    if (!allows(permissionSet, collectionPermissionPolicies.manage)) return;
    const answer = await askAction({ title: t("financeAction.collectionVoid.title"), message: t("financeAction.collectionVoid.message"), confirmLabel: t("financeAction.collectionVoid.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    setBusy(item.id);
    // Voiding twice is refused by the version check, so each press may use a fresh key.
    try {
      await api(`/collection-follow-ups/${item.id}/void`, { method: "POST", idempotencyKey: idempotencyKey("collection-follow-up-void", item.id), body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("collections.voided"));
      setRevision((value) => value + 1);
      onChanged();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(""); }
  }

  return <Modal title={t("collections.historyTitle", { value1: row.customerName })} onClose={onClose} wide>
    {error ? <div className="form-error" role="alert">{error}</div>
      : !items ? <Spinner label={t("collections.loading")} />
      : !items.length ? <EmptyState title={t("collections.noHistory")} description={t("collections.logHint")} />
      : <ul className="collections-history">{items.map((item) => <li key={item.id} className={item.status === "VOIDED" ? "voided" : ""}>
        <div><strong dir="ltr">{item.contactedOn}</strong> · {channelText(item.channel)} · {outcomeText(item.outcome)}{item.salesInvoiceNumber && <span dir="ltr"> · {item.salesInvoiceNumber}</span>}</div>
        <p>{item.note}</p>
        <small>
          {item.createdBy.displayName}
          {item.promisedAmount && item.promisedPaymentDate && <> · {t("collections.promise")}: <span dir="ltr">{formatMoney(item.promisedAmount)} · {item.promisedPaymentDate}</span></>}
          {item.nextFollowUpOn && <> · {t("collections.nextFollowUp")}: <span dir="ltr">{item.nextFollowUpOn}</span></>}
          {item.status === "VOIDED" && <> · {t("collections.voidedLabel")}: {item.voidReason}</>}
        </small>
        {item.status === "ACTIVE" && <Can policy={collectionPermissionPolicies.manage}><Button variant="ghost" icon="ban" disabled={busy === item.id} onClick={() => void voidFollowUp(item)}>{t("collections.void")}</Button></Can>}
      </li>)}</ul>}
    {actionDialog}
  </Modal>;
}
