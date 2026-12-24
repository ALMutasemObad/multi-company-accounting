import { type FormEvent, useEffect, useState } from "react";
import { documentCommandDialog, useActionDialog } from "../ActionDialog";
import { api, ApiError, idempotencyKey } from "../api";
import { useAuthorization } from "../authorization-context";
import { companyCalendarDate } from "../company-calendar-date";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetDepreciationCopy } from "../i18n/locales/fixed-asset-depreciation";
import type {
  FixedAssetDepreciationPreview,
  FixedAssetDepreciationRun,
  ListResponse,
} from "../types";
import { Button, EmptyState, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };
type DepreciationCopy = ReturnType<typeof useDepreciationCopy>;

const emptyMeta: PageMeta = { page: 1, pageSize: 25, total: 0, totalPages: 0 };
const statusTone = { DRAFT: "draft", POSTED: "active", CANCELLED: "inactive", REVERSED: "reversed" } as const;

export function useDepreciationCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetDepreciationCopy, locale, "ar");
}

// ADR-046: running depreciation is its own permission; viewing follows the register.
export function fixedAssetDepreciationAccess(permissionSet: ReadonlySet<string>) {
  const canView = permissionSet.has("fixed_assets.view");
  return { canView, canDepreciate: canView && permissionSet.has("fixed_assets.depreciate") };
}

/** The month before `today`, as `YYYY-MM`: the month usually closed next. */
export function previousMonth(today = new Date()) {
  const year = today.getUTCMonth() === 0 ? today.getUTCFullYear() - 1 : today.getUTCFullYear();
  const month = today.getUTCMonth() === 0 ? 12 : today.getUTCMonth();
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** The last day of a `YYYY-MM` month, as `YYYY-MM-DD`: where a reversal is dated. */
export function lastDayOfMonth(month: string) {
  const [year, value] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, value, 0)).toISOString().slice(0, 10);
}

/** A server refusal in the user's words when the copy knows its reason. */
export function depreciationErrorMessage(cause: unknown, copy: DepreciationCopy) {
  const reason = cause instanceof ApiError ? cause.reason : undefined;
  if (reason && reason in copy) return copy[reason as keyof DepreciationCopy] as string;
  return cause instanceof Error ? cause.message : copy.actionError;
}

export function FixedAssetDepreciationSection({ permissionSet, notify }: { permissionSet: ReadonlySet<string>; notify: Notice }) {
  const copy = useDepreciationCopy();
  const { selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { t } = useI18n();
  const { canView, canDepreciate } = fixedAssetDepreciationAccess(permissionSet);
  const [runs, setRuns] = useState<FixedAssetDepreciationRun[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [month, setMonth] = useState(previousMonth());
  const [preview, setPreview] = useState<FixedAssetDepreciationPreview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canView) return;
    let active = true;
    api<ListResponse<FixedAssetDepreciationRun>>(`/fixed-asset-depreciation-runs?page=${page}&pageSize=${emptyMeta.pageSize}`)
      .then((result) => { if (active) { setRuns(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canView, copy.loadError, page, reloadKey]);

  const reload = () => { setLoading(true); setReloadKey((key) => key + 1); };
  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      notify(success);
      reload();
      return true;
    } catch (cause) {
      notify(depreciationErrorMessage(cause, copy), "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function loadPreview(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      setPreview(await api<FixedAssetDepreciationPreview>(`/fixed-asset-depreciation-runs/preview?month=${encodeURIComponent(month)}`));
    } catch (cause) {
      setPreview(null);
      notify(depreciationErrorMessage(cause, copy), "error");
    } finally {
      setBusy(false);
    }
  }

  async function createDraft() {
    if (!preview) return;
    const done = await run(
      () => api("/fixed-asset-depreciation-runs", { method: "POST", body: JSON.stringify({ month: preview.month }) }),
      copy.created,
    );
    if (done) setPreview(null);
  }

  async function post(value: FixedAssetDepreciationRun) {
    const answer = await askAction({
      ...documentCommandDialog(t, "post", value.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)),
      message: copy.confirmPost.replace("{month}", value.month).replace("{total}", money(value.totalAmount)),
    });
    if (!answer) return;
    void run(() => api(`/fixed-asset-depreciation-runs/${value.id}/post`, {
      method: "POST",
      idempotencyKey: idempotencyKey("fad-post", value.id),
      body: JSON.stringify({ version: value.document.version }),
    }), copy.posted);
  }

  async function cancel(value: FixedAssetDepreciationRun) {
    const answer = await askAction(documentCommandDialog(t, "cancel", value.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    void run(() => api(`/fixed-asset-depreciation-runs/${value.id}/cancel`, {
      method: "POST",
      body: JSON.stringify({ version: value.document.version, reason: reason.trim() }),
    }), copy.cancelled);
  }

  async function reverse(value: FixedAssetDepreciationRun) {
    // The reversal date stays the month's last day, as before; the dialog only makes it visible.
    const answer = await askAction(documentCommandDialog(t, "reverse", value.document.documentNumber, lastDayOfMonth(value.month)));
    if (!answer) return;
    const reason = answer.reason;
    void run(() => api(`/fixed-asset-depreciation-runs/${value.id}/reverse`, {
      method: "POST",
      idempotencyKey: idempotencyKey("fad-reverse", value.id),
      body: JSON.stringify({ version: value.document.version, reversalDate: answer.date, reason: reason.trim() }),
    }), copy.reversed);
  }

  if (!canView) return null;
  return <>
    <div className="subsection-heading"><div><h3>{copy.title}</h3><p>{copy.description}</p></div></div>
    {canDepreciate && <form className="toolbar treasury-filters" onSubmit={loadPreview}>
      <label><span>{copy.month}</span><input type="month" dir="ltr" value={month} onChange={(event) => { setMonth(event.target.value); setPreview(null); }} required /></label>
      <Button type="submit" variant="secondary" disabled={busy || !month}>{busy && !preview ? copy.previewing : copy.preview}</Button>
      {preview && preview.lines.length > 0 && <Button type="button" icon="plus" disabled={busy} onClick={() => void createDraft()}>{copy.createDraft}</Button>}
    </form>}
    {preview && <PreviewTables copy={copy} preview={preview} money={money} />}
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : !runs.length ? <EmptyState title={copy.emptyRuns} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
      <table className="data-table">
        <thead><tr><th>{copy.month}</th><th>{copy.documentNumber}</th><th>{copy.assets}</th><th>{copy.total}</th><th>{copy.status}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{runs.map((value) => <tr key={value.id}>
          <td dir="ltr"><strong>{value.month}</strong><small>{value.document.documentDate}</small></td>
          <td dir="ltr">{value.document.documentNumber}</td>
          <td dir="ltr">{value.assetCount}</td>
          <td dir="ltr">{money(value.totalAmount)}</td>
          <td><span className={`status-chip ${statusTone[value.document.status]}`}>{copy[value.document.status]}</span></td>
          <td>{canDepreciate && <div className="inline-actions">
            {value.document.status === "DRAFT" && <Button variant="ghost" icon="check" disabled={busy} onClick={() => void post(value)}>{copy.post}</Button>}
            {value.document.status === "DRAFT" && <Button variant="ghost" icon="ban" disabled={busy} onClick={() => void cancel(value)}>{copy.cancelRun}</Button>}
            {value.document.status === "POSTED" && <Button variant="ghost" icon="reverse" disabled={busy} onClick={() => void reverse(value)}>{copy.reverse}</Button>}
          </div>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    {actionDialog}
  </>;
}

function PreviewTables({ copy, preview, money }: { copy: DepreciationCopy; preview: FixedAssetDepreciationPreview; money: (value: string) => string }) {
  return <>
    {!preview.lines.length ? <div className="inline-notice neutral">{copy.emptyPreview}</div> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={`${copy.preview} ${preview.month}`}>
      <table className="data-table">
        <thead><tr><th>{copy.asset}</th><th>{copy.amount}</th><th>{copy.accumulatedBefore}</th><th>{copy.remainingMonths}</th></tr></thead>
        <tbody>{preview.lines.map((line) => <tr key={line.fixedAsset.id}>
          <td><strong dir="ltr">{line.fixedAsset.code}</strong><small>{localizedReferenceName(line.fixedAsset)}</small></td>
          <td dir="ltr">{money(line.amount)}</td>
          <td dir="ltr">{money(line.accumulatedBefore)}</td>
          <td dir="ltr">{line.remainingMonthsBefore}</td>
        </tr>)}</tbody>
        <tfoot><tr><th>{copy.total}</th><th dir="ltr">{money(preview.totalAmount)}</th><th /><th /></tr></tfoot>
      </table>
    </div>}
    {preview.skipped.length > 0 && <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.skippedTitle}>
      <table className="data-table">
        <thead><tr><th>{copy.skippedTitle}</th><th>{copy.reason}</th></tr></thead>
        <tbody>{preview.skipped.map((skip) => <tr key={skip.fixedAsset.id}>
          <td><strong dir="ltr">{skip.fixedAsset.code}</strong><small>{localizedReferenceName(skip.fixedAsset)}</small></td>
          <td>{copy[skip.reason]}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </>;
}
