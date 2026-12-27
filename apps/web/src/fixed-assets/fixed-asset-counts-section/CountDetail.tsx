import { useEffect, useState } from "react";
import { documentCommandDialog, useActionDialog } from "../../ActionDialog";
import { api, downloadFile } from "../../api";
import { useAuthorization } from "../../authorization-context";
import { companyCalendarDate } from "../../company-calendar-date";
import { activeIntlLocale, localizedReferenceName, useI18n } from "../../i18n";
import type { FixedAssetCountDetail, FixedAssetCountLine, FixedAssetCountResult } from "../../types";
import { Button, EmptyState, Spinner } from "../../ui";
import type { Notice, CountCopy } from "./fixed-asset-counts-section-shared";
import { results, resultTone, fixedAssetCountAccess, visibleCountLines, fixedAssetCountReportPath } from "./fixed-asset-counts-section-shared";
import { ScanForm, UnregisteredForm, CompleteForm } from "./CountForms";

export function CountDetail({ copy, countId, access, notify, onBack }: {
  copy: CountCopy; countId: string; access: ReturnType<typeof fixedAssetCountAccess>; notify: Notice; onBack: () => void;
}) {
  const { selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { t } = useI18n();
  const [count, setCount] = useState<FixedAssetCountDetail | null>(null);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [filter, setFilter] = useState<FixedAssetCountResult | "OUT_OF_SCOPE" | "">("");
  const [dialog, setDialog] = useState<"unregistered" | "complete" | null>(null);

  useEffect(() => {
    let active = true;
    api<FixedAssetCountDetail>(`/fixed-asset-counts/${countId}`)
      .then((value) => { if (active) { setCount(value); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); });
    return () => { active = false; };
  }, [copy.loadError, countId, reloadKey]);

  const reload = () => setReloadKey((key) => key + 1);
  const downloadReport = async (format: "xlsx" | "pdf") => {
    try {
      await downloadFile(fixedAssetCountReportPath(countId, format), `fixed-asset-count-report.${format}`);
      notify(copy.reportDownloaded);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };
  if (error) return <><Button variant="ghost" icon="back" onClick={onBack}>{copy.back}</Button><div className="form-error" role="alert">{error}</div></>;
  if (!count) return <Spinner label={copy.loading} />;

  const isOpen = count.status === "OPEN";
  const summary = count.summary;
  const lines = visibleCountLines(count.lines, filter);
  const time = (value: string | null) => value ? new Date(value).toLocaleTimeString(activeIntlLocale(), { hour: "2-digit", minute: "2-digit" }) : "—";

  async function resetLine(line: FixedAssetCountLine) {
    try {
      await api(`/fixed-asset-counts/${countId}/lines/${line.id}/reset`, { method: "POST", body: "{}" });
      notify(copy.resetDone);
      reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.saveError, "error");
    }
  }

  async function cancelCount() {
    const answer = await askAction(documentCommandDialog(t, "cancel", count!.code, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/fixed-asset-counts/${countId}/cancel`, { method: "POST", body: JSON.stringify({ version: count!.version, reason: reason.trim() }) });
      notify(copy.cancelled);
      reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.saveError, "error");
    }
  }

  return <>
    <div className="toolbar">
      <Button variant="ghost" icon="back" onClick={onBack}>{copy.back}</Button>
      <strong dir="ltr">{count.code}</strong>
      <span>{localizedReferenceName(count.branch)}{count.locationFilter ? ` — ${count.locationFilter}` : ""}{count.category ? ` — ${localizedReferenceName(count.category)}` : ""}</span>
      <span className={`status-chip ${isOpen ? "active" : "inactive"}`}>{copy[count.status]}</span>
      {isOpen && access.canEnter && <Button variant="secondary" icon="plus" onClick={() => setDialog("unregistered")}>{copy.unregisteredAdd}</Button>}
      {isOpen && access.canManage && <Button icon="check" onClick={() => setDialog("complete")}>{copy.complete}</Button>}
      {isOpen && access.canManage && <Button variant="ghost" icon="ban" onClick={() => void cancelCount()}>{copy.cancel}</Button>}
      <Button variant="secondary" icon="document" onClick={() => void downloadReport("xlsx")}>{copy.reportXlsx}</Button>
      <Button variant="secondary" icon="document" onClick={() => void downloadReport("pdf")}>{copy.reportPdf}</Button>
    </div>
    <div className="metric-grid">
      {(["expected", "found", "foundElsewhere", "missing", "pending", "unregistered", "outOfScope"] as const).map((key) =>
        <article key={key} className={`metric-card${key === "missing" && summary.missing ? " negative" : ""}`}><span>{copy[key]}</span><strong>{summary[key]}</strong></article>)}
    </div>
    {count.cancelReason && <div className="inline-notice neutral">{copy.cancelReason}: {count.cancelReason}</div>}
    {isOpen && access.canEnter
      ? <ScanForm copy={copy} countId={countId} notify={notify} onScanned={reload} />
      : !isOpen && <div className="inline-notice neutral">{copy.readOnly}</div>}
    <div className="toolbar treasury-filters">
      <select aria-label={copy.resultFilter} value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
        <option value="">{copy.allResults}</option>
        {results.map((value) => <option key={value} value={value}>{copy[value]}</option>)}
        <option value="OUT_OF_SCOPE">{copy.outsideScope}</option>
      </select>
    </div>
    {!lines.length ? <EmptyState title={copy.noLines} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={count.code}>
      <table className="data-table">
        <thead><tr><th>{copy.asset}</th><th>{copy.registered}</th><th>{copy.status}</th><th>{copy.observed}</th><th>{copy.scannedAt}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{lines.map((line) => <tr key={line.id}>
          <td>{line.asset
            ? <><strong dir="ltr">{line.asset.code}</strong><small>{localizedReferenceName(line.asset)}{line.asset.serialNumber ? ` · ${line.asset.serialNumber}` : ""}</small></>
            : <><strong>{line.unregisteredDescription}</strong>{line.unregisteredSerial && <small dir="ltr">{line.unregisteredSerial}</small>}</>}</td>
          <td>{line.expectedLocation || "—"}<small>{line.expectedCustodian || ""}</small></td>
          <td><span className={`status-chip ${resultTone[line.result]}`}>{copy[line.result]}</span>{!line.inScope && <small>{copy.outsideScope}</small>}</td>
          <td>{line.observedLocation || "—"}<small>{[line.observedCustodian, line.note].filter(Boolean).join(" · ")}</small></td>
          <td dir="ltr">{time(line.scannedAt)}</td>
          <td>{isOpen && access.canEnter && line.result !== "PENDING" && <Button variant="ghost" icon="reverse" onClick={() => void resetLine(line)}>{copy.reset}</Button>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {dialog === "unregistered" && <UnregisteredForm copy={copy} countId={countId} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); notify(copy.unregisteredSaved); reload(); }} />}
    {dialog === "complete" && <CompleteForm copy={copy} count={count} onClose={() => setDialog(null)} notify={notify} onCompleted={() => { setDialog(null); reload(); }} />}
    {actionDialog}
  </>;
}
