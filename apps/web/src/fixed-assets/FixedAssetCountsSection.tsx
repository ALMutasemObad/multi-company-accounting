import { type FormEvent, useEffect, useRef, useState } from "react";
import { documentCommandDialog, useActionDialog } from "../ActionDialog";
import { api, downloadFile } from "../api";
import { useAuthorization } from "../authorization-context";
import { companyCalendarDate } from "../company-calendar-date";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetCountsCopy } from "../i18n/locales/fixed-asset-counts";
import type {
  FixedAssetCategory,
  FixedAssetCount,
  FixedAssetCountCompletion,
  FixedAssetCountDetail,
  FixedAssetCountLine,
  FixedAssetCountResult,
  FixedAssetCountStatus,
  ListResponse,
} from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type CountCopy = ReturnType<typeof useCountCopy>;
type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

const results: FixedAssetCountResult[] = ["PENDING", "FOUND", "FOUND_ELSEWHERE", "MISSING", "UNREGISTERED"];
const statuses: FixedAssetCountStatus[] = ["OPEN", "COMPLETED", "CANCELLED"];
const resultTone: Record<FixedAssetCountResult, string> = {
  PENDING: "inactive", FOUND: "active", FOUND_ELSEWHERE: "pending", MISSING: "reversed", UNREGISTERED: "draft",
};

function useCountCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetCountsCopy, locale, "ar");
}

// ADR-038: who may count. Viewing needs the register's view permission.
export function fixedAssetCountAccess(permissionSet: ReadonlySet<string>) {
  const canView = permissionSet.has("fixed_assets.view");
  return {
    canView,
    canEnter: canView && permissionSet.has("fixed_asset_counts.enter"),
    canManage: canView && permissionSet.has("fixed_asset_counts.manage"),
  };
}

/** The scan a form sends: the scanned value trimmed, empty observations left out. */
export function fixedAssetScanPayload(values: { code: string; observedLocation: string; observedCustodian: string; note: string }) {
  const optional = (value: string) => value.trim() || undefined;
  const observedLocation = optional(values.observedLocation);
  const observedCustodian = optional(values.observedCustodian);
  const note = optional(values.note);
  return {
    code: values.code.trim(),
    ...(observedLocation ? { observedLocation } : {}),
    ...(observedCustodian ? { observedCustodian } : {}),
    ...(note ? { note } : {}),
  };
}

/** Lines shown for a result filter; "OUT_OF_SCOPE" shows cards scanned from outside the count. */
export function visibleCountLines(lines: FixedAssetCountLine[], filter: FixedAssetCountResult | "OUT_OF_SCOPE" | "") {
  if (!filter) return lines;
  if (filter === "OUT_OF_SCOPE") return lines.filter((line) => !line.inScope);
  return lines.filter((line) => line.result === filter);
}

export function fixedAssetCountReportPath(countId: string, format: "xlsx" | "pdf") {
  return `/fixed-asset-counts/${countId}/report.${format}`;
}

const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, String(value)), template);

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

function CountList({ copy, canManage, categories, notify, onOpen }: {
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

function OpenCountForm({ copy, branches, categories, onClose, onOpened, notify }: {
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

function CountDetail({ copy, countId, access, notify, onBack }: {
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

function ScanForm({ copy, countId, notify, onScanned }: { copy: CountCopy; countId: string; notify: Notice; onScanned: () => void }) {
  const [values, setValues] = useState({ code: "", observedLocation: "", observedCustodian: "", note: "" });
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = fixedAssetScanPayload(values);
    if (!body.code) return;
    setSaving(true);
    try {
      const line = await api<FixedAssetCountLine>(`/fixed-asset-counts/${countId}/scans`, { method: "POST", body: JSON.stringify(body) });
      const code = line.asset?.code ?? body.code;
      notify(fill(line.result === "FOUND" ? copy.scannedFound : copy.scannedElsewhere, { code }));
      // Location and custodian stay for the next card in the same room.
      setValues((current) => ({ ...current, code: "", note: "" }));
      onScanned();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.saveError, "error");
    } finally {
      setSaving(false);
      input.current?.focus();
    }
  }

  return <form className="document-form" onSubmit={submit}>
    <div className="form-grid">
      <label><span>{copy.scanLabel}</span><input ref={input} dir="ltr" autoFocus value={values.code} onChange={set("code")} maxLength={120} required /></label>
      <label><span>{copy.observedLocation}</span><input value={values.observedLocation} onChange={set("observedLocation")} maxLength={200} /></label>
      <label><span>{copy.observedCustodian}</span><input value={values.observedCustodian} onChange={set("observedCustodian")} maxLength={160} /></label>
      <label><span>{copy.note}</span><input value={values.note} onChange={set("note")} maxLength={500} /></label>
    </div>
    <small className="muted">{copy.scanHint}</small>
    <div className="form-actions"><Button type="submit" icon="check" disabled={saving}>{saving ? copy.saving : copy.scan}</Button></div>
  </form>;
}

function UnregisteredForm({ copy, countId, onClose, onSaved }: { copy: CountCopy; countId: string; onClose: () => void; onSaved: () => void }) {
  const [values, setValues] = useState({ description: "", serialNumber: "", observedLocation: "", note: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(`/fixed-asset-counts/${countId}/unregistered`, {
        method: "POST",
        body: JSON.stringify({
          description: values.description.trim(),
          serialNumber: values.serialNumber.trim() || null,
          observedLocation: values.observedLocation.trim() || null,
          note: values.note.trim() || null,
        }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={copy.unregisteredTitle} description={copy.unregisteredDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.descriptionField}</span><input value={values.description} onChange={set("description")} maxLength={300} required /></label>
        <label><span>{copy.serialNumber}</span><input dir="ltr" value={values.serialNumber} onChange={set("serialNumber")} maxLength={120} /></label>
        <label><span>{copy.observedLocation}</span><input value={values.observedLocation} onChange={set("observedLocation")} maxLength={200} /></label>
        <label><span>{copy.note}</span><input value={values.note} onChange={set("note")} maxLength={500} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}

function CompleteForm({ copy, count, onClose, onCompleted, notify }: {
  copy: CountCopy; count: FixedAssetCountDetail; onClose: () => void; onCompleted: () => void; notify: Notice;
}) {
  const [applyMoves, setApplyMoves] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const done = await api<FixedAssetCountCompletion>(`/fixed-asset-counts/${count.id}/complete`, {
        method: "POST",
        body: JSON.stringify({ version: count.version, applyMoves }),
      });
      notify([
        copy.completed,
        done.moved.length ? fill(copy.movedCards, { count: done.moved.length }) : "",
        done.skipped.length ? fill(copy.skippedCards, { count: done.skipped.length, codes: done.skipped.join("، ") }) : "",
      ].filter(Boolean).join(" "), done.skipped.length ? "error" : "success");
      onCompleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={fill(copy.completeTitle, { code: count.code })} description={copy.completeDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {count.summary.pending > 0 && <div className="inline-notice neutral">{fill(copy.pendingWillBeMissing, { count: count.summary.pending })}</div>}
      {count.summary.foundElsewhere > 0 && <>
        <label className="check-field"><input type="checkbox" checked={applyMoves} onChange={(event) => setApplyMoves(event.target.checked)} /><span>{copy.applyMoves}</span></label>
        <small className="muted">{copy.applyMovesHint}</small>
      </>}
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.close}</Button><Button type="submit" icon="check" disabled={saving}>{saving ? copy.saving : copy.complete}</Button></div>
    </form>
  </Modal>;
}
