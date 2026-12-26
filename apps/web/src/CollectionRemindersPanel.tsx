import { type FormEvent, useEffect, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { allows } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import { formatMoney } from "./domain";
import { translate as t } from "./i18n";
import type { ListResponse } from "./types";
import { Button, EmptyState, Modal, Spinner } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;
export type ReminderStatus = "QUEUED" | "SENT" | "SIMULATED" | "SKIPPED" | "FAILED";
export type ReminderTrigger = "SCHEDULED" | "MANUAL";
export type ReminderPolicy = {
  enabled: boolean;
  firstReminderDays: number;
  repeatEveryDays: number;
  minPastDueAmount: string | null;
  pauseWhilePromised: boolean;
  sendHour: number;
  subjectTemplate: string;
  bodyTemplate: string;
  replyToEmail: string | null;
  lastRunOn: string | null;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; displayName: string } | null;
  timezone: string;
  deliveryMode: "EMAIL" | "LOG";
  placeholders: string[];
};
export type ReminderPolicyDraft = {
  enabled: boolean;
  firstReminderDays: string;
  repeatEveryDays: string;
  minPastDueAmount: string;
  pauseWhilePromised: boolean;
  sendHour: string;
  subjectTemplate: string;
  bodyTemplate: string;
  replyToEmail: string;
};
export type CollectionReminder = {
  id: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  runDate: string;
  trigger: ReminderTrigger;
  requestedBy: { id: string; displayName: string } | null;
  recipientEmail: string;
  pastDue: string;
  currencyCode: string;
  status: ReminderStatus;
  failureCode: string | null;
};
export type ReminderOptOut = {
  customerId: string;
  customerCode: string;
  customerName: string;
  reason: string;
  createdAt: string;
  createdBy: { id: string; displayName: string };
};
export type ReminderPreview = {
  asOf: string;
  recipientEmail: string | null;
  replyToEmail: string | null;
  subject: string;
  text: string;
  lines: { documentNumber: string; documentDate: string; dueDate: string; daysOverdue: number; total: string; outstanding: string }[];
  pastDue: string;
  totalOutstanding: string;
  currency: string;
  optedOut: boolean;
  deliveryMode: "EMAIL" | "LOG";
  problem: "CUSTOMER_OPTED_OUT" | "CUSTOMER_HAS_NO_EMAIL" | "CUSTOMER_NOT_OVERDUE" | null;
};

// ADR-140: reading the reminder setup and log needs collections.view; changing it needs its own permission.
export const reminderPermissionPolicies = {
  view: { permission: "collections.view" },
  manage: { permission: "collections.reminders.manage" },
} as const;

export const reminderPlaceholderNames = ["customerName", "companyName", "pastDue", "totalOutstanding", "currency", "asOf", "oldestDaysOverdue"] as const;

export function policyDraft(policy: ReminderPolicy): ReminderPolicyDraft {
  return {
    enabled: policy.enabled === true,
    firstReminderDays: String(policy.firstReminderDays ?? 7),
    repeatEveryDays: String(policy.repeatEveryDays ?? 7),
    minPastDueAmount: policy.minPastDueAmount && policy.minPastDueAmount.includes(".") ? policy.minPastDueAmount.replace(/\.?0+$/u, "") : policy.minPastDueAmount ?? "",
    pauseWhilePromised: policy.pauseWhilePromised !== false,
    sendHour: String(policy.sendHour ?? 9),
    subjectTemplate: policy.subjectTemplate ?? "",
    bodyTemplate: policy.bodyTemplate ?? "",
    replyToEmail: policy.replyToEmail ?? "",
  };
}

export type ReminderPolicyProblem =
  | "collectionReminders.errorDays"
  | "collectionReminders.errorRepeat"
  | "collectionReminders.errorHour"
  | "collectionReminders.errorMinimum"
  | "collectionReminders.errorSubject"
  | "collectionReminders.errorBody"
  | "collectionReminders.errorPlaceholder"
  | "collectionReminders.errorReplyTo";

const wholeNumber = (value: string, min: number, max: number) => /^\d{1,3}$/u.test(value.trim()) && Number(value) >= min && Number(value) <= max;

/** Placeholders in braces that the server will refuse, so the user sees it before saving. */
export function unknownReminderPlaceholders(template: string) {
  const unknown = new Set<string>();
  const pattern = /\{\{\s*([A-Za-z]+)\s*\}\}/gu;
  for (const match of template.matchAll(pattern)) if (!(reminderPlaceholderNames as readonly string[]).includes(match[1]!)) unknown.add(match[1]!);
  const rest = template.replace(pattern, "");
  if (rest.includes("{{") || rest.includes("}}")) unknown.add("{{");
  return [...unknown];
}

/**
 * ADR-140: the PUT body for the reminder policy, or the i18n key of the first
 * problem. Mirrors the server limits.
 */
export function reminderPolicyRequest(draft: ReminderPolicyDraft, version: number):
  | { body: Record<string, unknown> }
  | { error: ReminderPolicyProblem } {
  if (!wholeNumber(draft.firstReminderDays, 1, 365)) return { error: "collectionReminders.errorDays" };
  if (!wholeNumber(draft.repeatEveryDays, 1, 90)) return { error: "collectionReminders.errorRepeat" };
  if (!wholeNumber(draft.sendHour, 0, 23)) return { error: "collectionReminders.errorHour" };
  const minimum = draft.minPastDueAmount.trim();
  if (minimum && (!/^\d{1,15}(\.\d{1,4})?$/u.test(minimum) || !/[1-9]/u.test(minimum))) return { error: "collectionReminders.errorMinimum" };
  const subject = draft.subjectTemplate.trim();
  if (subject.length < 3 || subject.length > 200) return { error: "collectionReminders.errorSubject" };
  const body = draft.bodyTemplate.trim();
  if (body.length < 10 || body.length > 4000) return { error: "collectionReminders.errorBody" };
  if (unknownReminderPlaceholders(subject).length || unknownReminderPlaceholders(body).length) return { error: "collectionReminders.errorPlaceholder" };
  const replyTo = draft.replyToEmail.trim();
  if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(replyTo)) return { error: "collectionReminders.errorReplyTo" };
  return {
    body: {
      version,
      enabled: draft.enabled,
      firstReminderDays: Number(draft.firstReminderDays),
      repeatEveryDays: Number(draft.repeatEveryDays),
      minPastDueAmount: minimum || null,
      pauseWhilePromised: draft.pauseWhilePromised,
      sendHour: Number(draft.sendHour),
      subjectTemplate: subject,
      bodyTemplate: body,
      replyToEmail: replyTo || null,
    },
  };
}

const statusKeys = {
  QUEUED: "collectionReminders.statusQueued",
  SENT: "collectionReminders.statusSent",
  SIMULATED: "collectionReminders.statusSimulated",
  SKIPPED: "collectionReminders.statusSkipped",
  FAILED: "collectionReminders.statusFailed",
} as const;
export const reminderStatusText = (status: ReminderStatus) => t(statusKeys[status]);
const problemKeys = {
  CUSTOMER_OPTED_OUT: "collectionReminders.problemOptedOut",
  CUSTOMER_HAS_NO_EMAIL: "collectionReminders.problemNoEmail",
  CUSTOMER_NOT_OVERDUE: "collectionReminders.problemNotOverdue",
} as const;
const message = (cause: unknown) => cause instanceof Error ? cause.message : t("collections.error");

// ADR-140: the reminder setup, opt-outs and the reminder log under the collections overview.
export function CollectionRemindersPanel({ notify, revision, onChanged }: { notify: Notice; revision: number; onChanged: () => void }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [policy, setPolicy] = useState<ReminderPolicy | null>(null);
  const [draft, setDraft] = useState<ReminderPolicyDraft | null>(null);
  const [optOuts, setOptOuts] = useState<ReminderOptOut[]>([]);
  const [log, setLog] = useState<CollectionReminder[] | null>(null);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [local, setLocal] = useState(0);
  const canManage = allows(permissionSet, reminderPermissionPolicies.manage);

  useEffect(() => {
    let active = true;
    Promise.all([
      api<ReminderPolicy>("/collections/reminder-policy"),
      api<{ data: ReminderOptOut[] }>("/collections/reminder-opt-outs"),
      api<ListResponse<CollectionReminder>>("/collections/reminders?page=1&pageSize=25"),
    ])
      .then(([loadedPolicy, loadedOptOuts, loadedLog]) => {
        if (!active) return;
        setPolicy(loadedPolicy);
        setDraft(policyDraft(loadedPolicy));
        setOptOuts(loadedOptOuts.data ?? []);
        setLog(loadedLog.data ?? []);
        setError("");
      })
      .catch((cause: unknown) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [revision, local]);

  const set = <K extends keyof ReminderPolicyDraft>(field: K, value: ReminderPolicyDraft[K]) => setDraft((current) => current ? { ...current, [field]: value } : current);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canManage || !draft || !policy) return;
    const request = reminderPolicyRequest(draft, policy.version);
    if ("error" in request) { setFormError(t(request.error)); return; }
    setSaving(true); setFormError("");
    try {
      const saved = await api<ReminderPolicy>("/collections/reminder-policy", { method: "PUT", body: JSON.stringify(request.body) });
      setPolicy(saved);
      setDraft(policyDraft(saved));
      notify(t("collectionReminders.saved"));
    } catch (cause) { setFormError(message(cause)); }
    finally { setSaving(false); }
  }

  async function removeOptOut(row: ReminderOptOut) {
    if (!canManage) return;
    const answer = await askAction({ title: t("collectionReminders.optInTitle"), message: t("collectionReminders.optInMessage", { value1: row.customerName }), confirmLabel: t("collectionReminders.optInConfirm") });
    if (!answer) return;
    setBusy(row.customerId);
    try {
      await api(`/customers/${row.customerId}/collection-reminder-opt-out`, { method: "DELETE" });
      notify(t("collectionReminders.optedIn"));
      setLocal((value) => value + 1);
      onChanged();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(""); }
  }

  if (error) return <section className="panel collection-reminders"><div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => setLocal((value) => value + 1)}>{t("pages.accounts.030")}</Button></div></section>;
  if (!policy || !draft || !log) return <section className="panel collection-reminders"><Spinner label={t("collections.loading")} /></section>;

  return <section className="panel collection-reminders">
    <header><div><h3>{t("collectionReminders.title")}</h3><p>{t("collectionReminders.description")}</p></div></header>
    {policy.deliveryMode === "LOG"
      ? <p className="inline-notice" role="status">{t("collectionReminders.logModeNotice")}</p>
      : <p className="inline-notice neutral" role="status">{t("collectionReminders.emailModeNotice")}</p>}
    <form className="document-form" onSubmit={save}>
      {formError && <div className="form-error" role="alert">{formError}</div>}
      <fieldset disabled={!canManage || saving}>
        <div className="form-grid">
          <label className="check-field full"><input type="checkbox" checked={draft.enabled} onChange={(event) => set("enabled", event.target.checked)} /><span>{t("collectionReminders.enabled")}</span></label>
          <label><span>{t("collectionReminders.firstReminderDays")}</span><input inputMode="numeric" dir="ltr" value={draft.firstReminderDays} onChange={(event) => set("firstReminderDays", event.target.value)} /></label>
          <label><span>{t("collectionReminders.repeatEveryDays")}</span><input inputMode="numeric" dir="ltr" value={draft.repeatEveryDays} onChange={(event) => set("repeatEveryDays", event.target.value)} /></label>
          <label><span>{t("collectionReminders.sendHour", { value1: policy.timezone })}</span><input inputMode="numeric" dir="ltr" value={draft.sendHour} onChange={(event) => set("sendHour", event.target.value)} /></label>
          <label><span>{t("collectionReminders.minPastDue")}</span><input inputMode="decimal" dir="ltr" value={draft.minPastDueAmount} onChange={(event) => set("minPastDueAmount", event.target.value)} /></label>
          <label className="check-field full"><input type="checkbox" checked={draft.pauseWhilePromised} onChange={(event) => set("pauseWhilePromised", event.target.checked)} /><span>{t("collectionReminders.pauseWhilePromised")}</span></label>
          <label className="full"><span>{t("collectionReminders.replyTo")}</span><input type="email" dir="ltr" value={draft.replyToEmail} onChange={(event) => set("replyToEmail", event.target.value)} /></label>
          <label className="full"><span>{t("collectionReminders.subject")}</span><input value={draft.subjectTemplate} maxLength={200} onChange={(event) => set("subjectTemplate", event.target.value)} /></label>
          <label className="full"><span>{t("collectionReminders.body")}</span><textarea value={draft.bodyTemplate} maxLength={4000} rows={9} onChange={(event) => set("bodyTemplate", event.target.value)} /></label>
        </div>
        <p className="muted">{t("collectionReminders.placeholdersHint")} <span dir="ltr">{(policy.placeholders ?? reminderPlaceholderNames).map((name) => `{{${name}}}`).join(" ")}</span></p>
      </fieldset>
      <div className="form-actions">
        {policy.lastRunOn && <small className="muted">{t("collectionReminders.lastRun")} <span dir="ltr">{policy.lastRunOn}</span></small>}
        <Can policy={reminderPermissionPolicies.manage}><Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("collectionReminders.save")}</Button></Can>
      </div>
    </form>

    <h4>{t("collectionReminders.optOutsTitle")}</h4>
    {!optOuts.length ? <p className="muted">{t("collectionReminders.noOptOuts")}</p>
      : <ul className="collections-history">{optOuts.map((row) => <li key={row.customerId}>
        <div><strong>{row.customerName}</strong> <small dir="ltr">{row.customerCode}</small></div>
        <p>{row.reason}</p>
        <small>{row.createdBy.displayName} · <span dir="ltr">{row.createdAt.slice(0, 10)}</span></small>
        <Can policy={reminderPermissionPolicies.manage}><Button variant="ghost" disabled={busy === row.customerId} onClick={() => void removeOptOut(row)}>{t("collectionReminders.optIn")}</Button></Can>
      </li>)}</ul>}

    <h4>{t("collectionReminders.logTitle")}</h4>
    {!log.length ? <EmptyState title={t("collectionReminders.noLog")} description={t("collectionReminders.noLogHint")} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("collectionReminders.logTitle")}><table className="data-table">
        <thead><tr><th>{t("collectionReminders.runDate")}</th><th>{t("pages.sales-invoices.039")}</th><th>{t("collectionReminders.recipient")}</th><th>{t("collections.pastDue")}</th><th>{t("collectionReminders.trigger")}</th><th>{t("collectionReminders.status")}</th></tr></thead>
        <tbody>{log.map((row) => <tr key={row.id}>
          <td dir="ltr">{row.runDate}</td>
          <td><strong>{row.customerName}</strong><small dir="ltr">{row.customerCode}</small></td>
          <td dir="ltr">{row.recipientEmail}</td>
          <td className="money-cell">{formatMoney(row.pastDue)} <small>{row.currencyCode}</small></td>
          <td>{row.trigger === "SCHEDULED" ? t("collectionReminders.triggerScheduled") : t("collectionReminders.triggerManual", { value1: row.requestedBy?.displayName ?? "" })}</td>
          <td><span className={row.status === "FAILED" ? "text-danger" : ""}>{reminderStatusText(row.status)}</span>{row.failureCode && <small dir="ltr">{row.failureCode}</small>}</td>
        </tr>)}</tbody>
      </table></div>}
    {actionDialog}
  </section>;
}

// ADR-140: the reminder a customer would get today, with send-now and opt-out actions.
export function ReminderPreviewModal({ customerId, customerName, notify, onClose, onChanged }: { customerId: string; customerName: string; notify: Notice; onClose: () => void; onChanged: () => void }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [preview, setPreview] = useState<ReminderPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sendKey] = useState(() => idempotencyKey("collection-reminder", customerId));

  useEffect(() => {
    let active = true;
    api<ReminderPreview>(`/customers/${customerId}/collection-reminders/preview`)
      .then((result) => { if (active) setPreview(result); })
      .catch((cause: unknown) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [customerId]);

  async function send() {
    if (!allows(permissionSet, reminderPermissionPolicies.manage) || !preview) return;
    const answer = await askAction({
      title: t("collectionReminders.sendTitle"),
      message: preview.deliveryMode === "LOG" ? t("collectionReminders.sendMessageLog", { value1: preview.recipientEmail ?? "" }) : t("collectionReminders.sendMessage", { value1: preview.recipientEmail ?? "" }),
      confirmLabel: t("collectionReminders.sendConfirm"),
    });
    if (!answer) return;
    setBusy(true);
    // One key per opened preview: a retry after a lost answer is not sent twice.
    try {
      await api(`/customers/${customerId}/collection-reminders`, { method: "POST", idempotencyKey: sendKey });
      notify(t("collectionReminders.queued"));
      onChanged();
      onClose();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(false); }
  }

  async function optOut() {
    if (!allows(permissionSet, reminderPermissionPolicies.manage)) return;
    const answer = await askAction({ title: t("collectionReminders.optOutTitle"), message: t("collectionReminders.optOutMessage", { value1: customerName }), confirmLabel: t("collectionReminders.optOutConfirm"), reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    setBusy(true);
    try {
      await api(`/customers/${customerId}/collection-reminder-opt-out`, { method: "POST", body: JSON.stringify({ reason: answer.reason.trim() }) });
      notify(t("collectionReminders.optedOut"));
      onChanged();
      onClose();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(false); }
  }

  return <Modal title={t("collectionReminders.previewTitle", { value1: customerName })} onClose={onClose} wide>
    {error ? <div className="form-error" role="alert">{error}</div>
      : !preview ? <Spinner label={t("collections.loading")} />
      : <div className="reminder-preview">
        {preview.deliveryMode === "LOG" && <p className="inline-notice" role="status">{t("collectionReminders.logModeNotice")}</p>}
        {preview.problem && <p className="form-error" role="alert">{t(problemKeys[preview.problem])}</p>}
        <dl className="collections-summary">
          <div><dt>{t("collectionReminders.recipient")}</dt><dd dir="ltr">{preview.recipientEmail ?? "—"}</dd></div>
          <div><dt>{t("collections.pastDue")}</dt><dd dir="ltr">{formatMoney(preview.pastDue)} {preview.currency}</dd></div>
          <div><dt>{t("collectionReminders.totalOutstanding")}</dt><dd dir="ltr">{formatMoney(preview.totalOutstanding)} {preview.currency}</dd></div>
        </dl>
        <p><strong>{t("collectionReminders.subject")}:</strong> {preview.subject}</p>
        <pre className="reminder-preview-body">{preview.text}</pre>
        <div className="form-actions">
          <Can policy={reminderPermissionPolicies.manage}>
            {!preview.optedOut && <Button variant="ghost" icon="ban" disabled={busy} onClick={() => void optOut()}>{t("collectionReminders.optOut")}</Button>}
            <Button disabled={busy || preview.problem !== null} onClick={() => void send()}>{t("collectionReminders.sendNow")}</Button>
          </Can>
        </div>
      </div>}
    {actionDialog}
  </Modal>;
}
