import { type FormEvent, useEffect, useState } from "react";
import { documentCommandDialog, useActionDialog } from "../ActionDialog";
import { api, ApiError, idempotencyKey } from "../api";
import { useAuthorization } from "../authorization-context";
import { companyCalendarDate } from "../company-calendar-date";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetDisposalCopy } from "../i18n/locales/fixed-asset-disposal";
import type { Account, FixedAsset, FixedAssetDisposal, ListResponse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import { moneyText } from "./money";

type Notice = (message: string, tone?: "success" | "error") => void;
type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };
type DisposalCopy = ReturnType<typeof useDisposalCopy>;

const emptyMeta: PageMeta = { page: 1, pageSize: 25, total: 0, totalPages: 0 };
const documentTone = { DRAFT: "draft", POSTED: "active", CANCELLED: "inactive", REVERSED: "reversed" } as const;
const approvalTone = { NOT_REQUESTED: "inactive", PENDING: "pending", APPROVED: "active", REJECTED: "reversed" } as const;

export function useDisposalCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetDisposalCopy, locale, "ar");
}

// ADR-047: disposing of assets is its own permission; viewing follows the register.
export function fixedAssetDisposalAccess(permissionSet: ReadonlySet<string>) {
  const canView = permissionSet.has("fixed_assets.view");
  return { canView, canDispose: canView && permissionSet.has("fixed_assets.dispose") };
}

/** What each disposal may do next, from its document and approval state. */
export function disposalActions(value: Pick<FixedAssetDisposal, "approvalStatus" | "document">) {
  const draft = value.document.status === "DRAFT";
  return {
    requestApproval: draft && (value.approvalStatus === "NOT_REQUESTED" || value.approvalStatus === "REJECTED"),
    post: draft && value.approvalStatus === "APPROVED",
    cancel: draft && value.approvalStatus !== "PENDING",
    reverse: value.document.status === "POSTED",
  };
}

/** The disposal a form sends: proceeds only for a sale. */
export function disposalPayload(values: {
  fixedAssetId: string; disposalKind: "SALE" | "WRITE_OFF"; disposalDate: string; proceeds: string;
  proceedsAccountId: string; gainLossAccountId: string; notes: string;
}) {
  return {
    fixedAssetId: values.fixedAssetId,
    disposalKind: values.disposalKind,
    disposalDate: values.disposalDate,
    gainLossAccountId: values.gainLossAccountId,
    ...(values.disposalKind === "SALE"
      ? { proceeds: moneyText(values.proceeds), proceedsAccountId: values.proceedsAccountId || null }
      : {}),
    notes: values.notes.trim() || null,
  };
}

function message(cause: unknown, copy: DisposalCopy) {
  const reason = cause instanceof ApiError ? cause.reason : undefined;
  if (reason && reason in copy) return copy[reason as keyof DisposalCopy] as string;
  return cause instanceof Error ? cause.message : copy.actionError;
}

const today = () => new Date().toISOString().slice(0, 10);

export function FixedAssetDisposalSection({ permissionSet, notify }: { permissionSet: ReadonlySet<string>; notify: Notice }) {
  const copy = useDisposalCopy();
  const { selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { t } = useI18n();
  const { canView, canDispose } = fixedAssetDisposalAccess(permissionSet);
  const [rows, setRows] = useState<FixedAssetDisposal[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canView) return;
    let active = true;
    api<ListResponse<FixedAssetDisposal>>(`/fixed-asset-disposals?page=${page}&pageSize=${emptyMeta.pageSize}`)
      .then((result) => { if (active) { setRows(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canView, copy.loadError, page, reloadKey]);

  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      notify(success);
      setLoading(true);
      setReloadKey((key) => key + 1);
    } catch (cause) {
      notify(message(cause, copy), "error");
    } finally {
      setBusy(false);
    }
  }

  const requestApproval = (value: FixedAssetDisposal) => void run(() => api("/approval-requests", {
    method: "POST",
    idempotencyKey: idempotencyKey("fax-approval", value.id),
    body: JSON.stringify({ subjectType: "FIXED_ASSET_DISPOSAL", subjectId: value.id, subjectVersion: value.document.version }),
  }), copy.requested);

  async function post(value: FixedAssetDisposal) {
    const answer = await askAction({
      ...documentCommandDialog(t, "post", value.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)),
      message: copy.confirmPost.replace("{code}", value.fixedAsset.code),
    });
    if (!answer) return;
    void run(() => api(`/fixed-asset-disposals/${value.id}/post`, {
      method: "POST",
      idempotencyKey: idempotencyKey("fax-post", value.id),
      body: JSON.stringify({ version: value.document.version }),
    }), copy.posted);
  }

  async function cancel(value: FixedAssetDisposal) {
    const answer = await askAction(documentCommandDialog(t, "cancel", value.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    void run(() => api(`/fixed-asset-disposals/${value.id}/cancel`, {
      method: "POST",
      body: JSON.stringify({ version: value.document.version, reason: reason.trim() }),
    }), copy.cancelled);
  }

  async function reverse(value: FixedAssetDisposal) {
    const answer = await askAction(documentCommandDialog(t, "reverse", value.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    void run(() => api(`/fixed-asset-disposals/${value.id}/reverse`, {
      method: "POST",
      idempotencyKey: idempotencyKey("fax-reverse", value.id),
      body: JSON.stringify({ version: value.document.version, reversalDate: answer.date, reason: reason.trim() }),
    }), copy.reversed);
  }

  if (!canView) return null;
  return <>
    <div className="subsection-heading"><div><h3>{copy.title}</h3><p>{copy.description}</p></div></div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : !rows.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
      <table className="data-table">
        <thead><tr><th>{copy.asset}</th><th>{copy.kind}</th><th>{copy.netBookValue}</th><th>{copy.proceeds}</th><th>{copy.gainLoss}</th><th>{copy.approval}</th><th>{copy.status}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{rows.map((value) => {
          const can = disposalActions(value);
          return <tr key={value.id}>
            <td><strong dir="ltr">{value.fixedAsset.code}</strong><small>{localizedReferenceName(value.fixedAsset)}</small></td>
            <td>{copy[value.disposalKind]}<small dir="ltr">{value.document.documentDate}</small></td>
            <td dir="ltr">{money(value.netBookValue)}</td>
            <td dir="ltr">{money(value.proceeds)}</td>
            <td dir="ltr">{money(value.gainLoss)}</td>
            <td><span className={`status-chip ${approvalTone[value.approvalStatus]}`}>{copy[value.approvalStatus]}</span>{value.rejectionReason && <small>{value.rejectionReason}</small>}</td>
            <td><span className={`status-chip ${documentTone[value.document.status]}`}>{copy[value.document.status]}</span><small dir="ltr">{value.document.documentNumber}</small></td>
            <td>{canDispose && <div className="inline-actions">
              {can.requestApproval && <Button variant="ghost" icon="check" disabled={busy} onClick={() => requestApproval(value)}>{copy.requestApproval}</Button>}
              {can.post && <Button variant="ghost" icon="journal" disabled={busy} onClick={() => void post(value)}>{copy.post}</Button>}
              {can.cancel && <Button variant="ghost" icon="ban" disabled={busy} onClick={() => void cancel(value)}>{copy.cancel}</Button>}
              {can.reverse && <Button variant="ghost" icon="reverse" disabled={busy} onClick={() => void reverse(value)}>{copy.reverse}</Button>}
            </div>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    {actionDialog}
  </>;
}

export function FixedAssetDisposalForm({ asset, onClose, onSaved }: { asset: FixedAsset; onClose: () => void; onSaved: (message: string) => void }) {
  const copy = useDisposalCopy();
  const [values, setValues] = useState({
    fixedAssetId: asset.id, disposalKind: "SALE" as "SALE" | "WRITE_OFF", disposalDate: today(), proceeds: "",
    proceedsAccountId: "", gainLossAccountId: "", notes: "",
  });
  const [proceedsAccounts, setProceedsAccounts] = useState<Account[]>([]);
  const [gainLossAccounts, setGainLossAccounts] = useState<Account[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const accounts = (classes: string) => api<ListResponse<Account>>(`/accounts?page=1&pageSize=100&active=true&allowsPosting=true&accountClasses=${classes}`);
    Promise.all([accounts("ASSET"), accounts("REVENUE,EXPENSE")])
      .then(([assets, results]) => { if (active) { setProceedsAccounts(assets.data); setGainLossAccounts(results.data); } })
      .catch(() => { if (active) setError(copy.accountsError); });
    return () => { active = false; };
  }, [copy.accountsError]);

  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api("/fixed-asset-disposals", { method: "POST", body: JSON.stringify(disposalPayload(values)) });
      onSaved(copy.created);
    } catch (cause) {
      setError(message(cause, copy));
    } finally {
      setSaving(false);
    }
  }

  const label = (account: Account) => `${account.code} — ${localizedReferenceName(account)}`;
  return <Modal title={copy.formTitle.replace("{code}", asset.code)} description={copy.formDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.kind}</span><select value={values.disposalKind} onChange={(event) => setValues({ ...values, disposalKind: event.target.value as "SALE" | "WRITE_OFF" })}>
          <option value="SALE">{copy.SALE}</option><option value="WRITE_OFF">{copy.WRITE_OFF}</option>
        </select></label>
        <label><span>{copy.disposalDate}</span><input type="date" dir="ltr" value={values.disposalDate} onChange={set("disposalDate")} required /></label>
        {values.disposalKind === "SALE" && <>
          <label><span>{copy.proceeds}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.proceeds} onChange={set("proceeds")} required /></label>
          <label><span>{copy.proceedsAccount}</span><select value={values.proceedsAccountId} onChange={set("proceedsAccountId")} required><option value="" />{proceedsAccounts.map((account) => <option key={account.id} value={account.id}>{label(account)}</option>)}</select></label>
        </>}
        <label><span>{copy.gainLossAccount}</span><select value={values.gainLossAccountId} onChange={set("gainLossAccountId")} required><option value="" />{gainLossAccounts.map((account) => <option key={account.id} value={account.id}>{label(account)}</option>)}</select></label>
        <label className="full"><span>{copy.notes}</span><textarea value={values.notes} onChange={set("notes")} maxLength={500} rows={2} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}
