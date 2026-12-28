import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, downloadFile } from "../../api";
import { activeIntlLocale, localizedCopyFor, useI18n } from "../../i18n";
import { inventoryCountCopy } from "../../i18n/locales/inventory-count";
import type { ListResponse, Warehouse } from "../../types";
import { Button, EmptyState, Spinner } from "../../ui";
import { inventoryRequestKey } from "../inventory-client-id";
import type { Notice, CountStatus, CountSession, VarianceApprovalState, CountLine, Summary, DailyActivity, VarianceReasonCode, Draft, InventoryCountLocalizedCopy } from "./inventory-count-panel-shared";
import { countScopeLabel, emptySummary, today, quantityPattern, normalizeQuantity, varianceReasonCodes, countEntryPermission, countManagePermission, formatAmount, parseVarianceReason, serializeVarianceReason } from "./inventory-count-panel-shared";
import { CountHistory, QuickCountStation } from "./CountHistory";
import { CreateSessionForm, ApproveForm, ReopenForm, SettleForm, RecountCell, RecountForm, CountSettingsForm } from "./CountForms";
import "../inventory-count.css";

export function InventoryCountPanel({ notify, canEnter, canManage, canConfigure = false }: { notify: Notice; canEnter: boolean; canManage: boolean; canConfigure?: boolean }) {
  const { locale } = useI18n();
  const copy = localizedCopyFor(inventoryCountCopy, locale, "ar");
  const statusLabel: Record<CountStatus, string> = { DRAFT: copy.statusDraft, SUBMITTED: copy.statusSubmitted, APPROVED: copy.statusApproved, SETTLED: copy.statusSettled };
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [sessions, setSessions] = useState<CountSession[]>([]);
  const [session, setSession] = useState<CountSession | null>(null);
  const [lines, setLines] = useState<CountLine[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [conflicts, setConflicts] = useState<Set<string>>(new Set());
  const [summary, setSummary] = useState<Summary>(emptySummary);
  const [daily, setDaily] = useState<DailyActivity | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [showApprove, setShowApprove] = useState(false);
  const [showSettle, setShowSettle] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showReopen, setShowReopen] = useState(false);
  const [recountTarget, setRecountTarget] = useState<CountLine | null>(null);
  const [varianceApproval, setVarianceApproval] = useState<VarianceApprovalState | null>(null);
  const [requestingApproval, setRequestingApproval] = useState(false);
  const [approvalRefresh, setApprovalRefresh] = useState(0);
  const [invalidRows, setInvalidRows] = useState<Set<string>>(new Set());
  const quantityInputs = useRef(new Map<string, HTMLInputElement>());
  const reasonInputs = useRef(new Map<string, HTMLElement>());

  const loadReferences = useCallback(async () => {
    try {
      const [warehouseResult, sessionResult] = await Promise.all([
        api<ListResponse<Warehouse>>("/warehouses?page=1&pageSize=100&active=true"),
        api<{ data: CountSession[] }>("/inventory-count-sessions"),
      ]);
      setWarehouses(warehouseResult.data); setSessions(sessionResult.data);
      setSession((current) => current ?? sessionResult.data[0] ?? null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : copy.sessionsLoadError); }
    finally { setLoading(false); }
  }, [copy.sessionsLoadError]);

  const loadLines = useCallback(async () => {
    if (!session || !canManage) { setLines([]); setSummary(emptySummary); setDaily(null); setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const query = new URLSearchParams({ page: String(page), pageSize: "50", ...(submittedSearch ? { search: submittedSearch } : {}) });
      const activityRequest = api<DailyActivity>(`/inventory-count-sessions/${session.id}/daily-activity?day=${today()}&utcOffsetMinutes=${-new Date().getTimezoneOffset()}`).catch(() => null);
      const result = await api<{ data: CountLine[]; summary: Summary }>(`/inventory-count-sessions/${session.id}/lines?${query}`);
      const activity = await activityRequest;
      setLines(result.data); setSummary(result.summary); setConflicts(new Set());
      setDaily(activity);
      setDrafts(Object.fromEntries(result.data.map((line) => [line.id, { quantity: line.countedQuantity ?? "", ...parseVarianceReason(line.varianceReason), version: line.version }])));
      setDirty(new Set());
    } catch (cause) { setError(cause instanceof Error ? cause.message : copy.linesLoadError); }
    finally { setLoading(false); }
  }, [canManage, copy.linesLoadError, page, session, submittedSearch]);

  useEffect(() => { void loadReferences(); }, [loadReferences]);
  useEffect(() => { void loadLines(); }, [loadLines]);

  useEffect(() => {
    if (!session || !canManage || session.status === "DRAFT") return;
    let active = true;
    api<VarianceApprovalState>(`/inventory-count-sessions/${session.id}/variance-approval`)
      .then((value) => { if (active) setVarianceApproval(value); }, () => { if (active) setVarianceApproval(null); });
    return () => { active = false; };
  }, [approvalRefresh, canManage, session]);
  const approval = session && session.status !== "DRAFT" && varianceApproval?.sessionId === session.id ? varianceApproval : null;
  const loadVarianceApproval = () => setApprovalRefresh((value) => value + 1);

  function replaceSession(updated: CountSession) {
    setSession(updated); setSessions((current) => current.map((value) => value.id === updated.id ? updated : value));
  }
  async function requestVarianceApproval() {
    if (!session) return;
    setRequestingApproval(true);
    try {
      await api("/approval-requests", {
        method: "POST",
        idempotencyKey: inventoryRequestKey(`inventory-count-approval-${session.id}-${session.version}`),
        body: JSON.stringify({ subjectType: "STOCK_COUNT_SESSION", subjectId: session.id, subjectVersion: session.version }),
      });
      replaceSession(await api<CountSession>(`/inventory-count-sessions/${session.id}`));
      notify(copy.varianceApprovalRequested);
    } catch (cause) { notify(cause instanceof Error ? cause.message : copy.varianceApprovalError, "error"); }
    finally { setRequestingApproval(false); }
  }

  const saveRows = useCallback(async (ids?: string[]) => {
    if (!session || session.status !== "DRAFT") return false;
    const targets = (ids ?? [...dirty]).filter((id) => dirty.has(id));
    if (!targets.length) return true;
    const invalidQuantityId = targets.find((id) => !quantityPattern.test(drafts[id]?.quantity.trim() ?? ""));
    if (invalidQuantityId) {
      setInvalidRows(new Set([invalidQuantityId])); setError(copy.invalidQuantity);
      quantityInputs.current.get(invalidQuantityId)?.focus(); return false;
    }
    const missingReasonId = targets.find((id) => {
      const line = lines.find((value) => value.id === id);
      const draft = drafts[id];
      return line && draft && draft.reasonCode === "OTHER" && !draft.reasonDetails.trim();
    });
    if (missingReasonId) {
      setInvalidRows(new Set([missingReasonId])); setError(copy.varianceReasonMissing);
      reasonInputs.current.get(missingReasonId)?.focus(); return false;
    }
    setInvalidRows(new Set());
    setSaving(true); setError("");
    try {
      const result = await api<{ conflicts: Array<{ lineId: string }>; summary: Summary }>(`/inventory-count-sessions/${session.id}/counts`, {
        method: "POST",
        body: JSON.stringify({ rows: targets.map((id) => ({ lineId: id, expectedVersion: drafts[id]!.version, countedQuantity: drafts[id]!.quantity.trim(), varianceReason: serializeVarianceReason(drafts[id]!) })) }),
      });
      const conflicting = new Set(result.conflicts.map((value) => value.lineId));
      setConflicts(conflicting); setSummary(result.summary);
      if (conflicting.size) { notify(copy.concurrentConflict, "error"); return false; }
      notify(targets.length === 1 ? copy.savedOne : copy.savedMany.replace("{count}", targets.length.toLocaleString(activeIntlLocale())));
      await loadLines(); return true;
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "INVALID_VARIANCE_REASON"
        ? copy.varianceReasonMissing
        : cause instanceof ApiError && cause.reason === "INVALID_COUNT"
          ? copy.invalidQuantity
          : cause instanceof Error ? cause.message : copy.saveError);
      return false;
    }
    finally { setSaving(false); }
  }, [copy.concurrentConflict, copy.invalidQuantity, copy.saveError, copy.savedMany, copy.savedOne, copy.varianceReasonMissing, dirty, drafts, lines, loadLines, notify, session]);

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void saveRows(); }
    };
    window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler);
  }, [saveRows]);

  function updateDraft(id: string, patch: Partial<Draft>) {
    setDrafts((current) => ({ ...current, [id]: { ...current[id]!, ...patch } }));
    setDirty((current) => new Set(current).add(id));
    setConflicts((current) => { const next = new Set(current); next.delete(id); return next; });
    setInvalidRows((current) => { const next = new Set(current); next.delete(id); return next; });
    setError("");
  }
  async function enterSave(event: KeyboardEvent<HTMLInputElement>, index: number, lineId: string) {
    if (event.key !== "Enter") return; event.preventDefault();
    if (await saveRows([lineId])) quantityInputs.current.get(lines[index + 1]?.id ?? "")?.focus();
  }
  async function transition(action: "submit" | "approve", approverName?: string) {
    if (!session) return;
    try {
      const updated = await api<CountSession>(`/inventory-count-sessions/${session.id}/${action}`, { method: "POST", body: JSON.stringify({ expectedVersion: session.version, ...(approverName ? { approverName } : {}) }) });
      setSession(updated); setSessions((current) => current.map((value) => value.id === updated.id ? updated : value)); setShowApprove(false);
      notify(action === "submit" ? copy.submitted : copy.approved); await loadLines();
    } catch (cause) {
      notify(cause instanceof ApiError && cause.reason === "VARIANCE_APPROVAL_REQUIRED"
        ? copy.varianceApprovalRequiredError
        : cause instanceof ApiError && cause.reason === "APPROVAL_PENDING"
          ? copy.varianceApprovalPending
          : cause instanceof ApiError && cause.reason === "RECOUNT_REQUIRED"
            ? copy.recountRequiredError
            : cause instanceof Error ? cause.message : copy.transitionError, "error");
      loadVarianceApproval();
    }
  }

  return <div className="inventory-count-workspace">
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <select aria-label={copy.sessionLabel} value={session?.id ?? ""} onChange={(event) => { setPage(1); setSession(sessions.find((value) => value.id === event.target.value) ?? null); }}><option value="">{copy.chooseSession}</option>{sessions.map((value) => <option key={value.id} value={value.id}>{value.countDate} · {statusLabel[value.status]} · #{value.id}</option>)}</select>
      {canManage && <form className="search-box" onSubmit={(event) => { event.preventDefault(); setPage(1); setSubmittedSearch(search.trim()); }}><input aria-label={copy.searchLabel} value={search} onChange={(event) => setSearch(event.target.value)} placeholder={copy.searchPlaceholder} /><button type="submit">{copy.search}</button></form>}
      {canManage && <Button icon="plus" onClick={() => setShowCreate(true)}>{copy.newSession}</Button>}
      {canConfigure && <Button variant="secondary" onClick={() => setShowSettings(true)}>{copy.countSettings}</Button>}
    </div>
    {!canEnter && !canManage && <div className="inline-notice neutral inventory-count-access-notice" role="status">
      <strong>{copy.noCountAccess}</strong>
      <ul>
        <li><code dir="ltr">{countEntryPermission}</code> — {copy.countEntryPermissionDescription}</li>
        <li><code dir="ltr">{countManagePermission}</code> — {copy.countManagePermissionDescription}</li>
      </ul>
      <p>{copy.permissionsRefreshHint}</p>
    </div>}
    {canManage && session && <><div className="detail-grid"><div><span>{copy.state}</span><strong>{statusLabel[session.status]}</strong></div><div><span>{copy.countDate}</span><strong dir="ltr">{session.countDate}</strong></div><div><span>{copy.scope}</span><strong>{countScopeLabel(copy, session.scope)}</strong></div><div><span>{copy.lastReceipt}</span><strong dir="ltr">{session.cutoff?.receipt?.number ?? "—"}</strong></div><div><span>{copy.lastIssue}</span><strong dir="ltr">{session.cutoff?.issue?.number ?? "—"}</strong></div></div><div className="summary-cards"><SummaryCard label={copy.todayCopies} value={daily?.countedCopies ?? "0"} /><SummaryCard label={copy.todayTitles} value={daily?.countedTitles ?? 0} /><SummaryCard label={copy.totalCopies} value={summary.countedCopies} /><SummaryCard label={copy.totalItems} value={summary.total} /><SummaryCard label={copy.counted} value={summary.counted} /><SummaryCard label={copy.remaining} value={summary.remaining} /><SummaryCard label={copy.surplus} value={summary.surplus} /><SummaryCard label={copy.shortage} value={summary.shortage} /></div></>}
    {canManage && session && approval && <div className="inline-notice neutral" role="status">
      <p>{`${copy.varianceValue}: ${formatAmount(approval.varianceValueBase)} · ${copy.varianceThreshold}: ${approval.thresholdBase === null ? copy.thresholdOff : formatAmount(approval.thresholdBase)}`}</p>
      {session.status === "SUBMITTED" && approval.pending && <p>{copy.varianceApprovalPending}</p>}
      {session.status === "SUBMITTED" && !approval.pending && approval.approvalRequired && <p>{copy.varianceApprovalRequired.replace("{value}", formatAmount(approval.varianceValueBase)).replace("{threshold}", formatAmount(approval.thresholdBase ?? "0"))}</p>}
    </div>}
    {canEnter && session?.status === "DRAFT" && <QuickCountStation key={session.id} copy={copy} session={session} notify={notify} onSaved={canManage ? loadLines : async () => undefined} />}
    {conflicts.size > 0 && <div className="inline-notice" role="alert">{copy.conflictAlert}<Button variant="secondary" onClick={() => void loadLines()}>{copy.reload}</Button></div>}
    {error && <div className="error-panel" role="alert"><p>{error}</p>{lines.length === 0 && <Button variant="secondary" onClick={() => void loadLines()}>{copy.retry}</Button>}</div>}
    {canManage && (loading ? <Spinner label={copy.loading} /> : !session ? <EmptyState title={copy.noSession} description={copy.noSessionDescription} /> : !lines.length ? <EmptyState title={copy.noLines} description={copy.noLinesDescription} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.tableLabel}><table className="data-table"><thead><tr><th>{copy.item}</th><th>{copy.location}</th><th>{copy.shelf}</th><th>{copy.bookQuantity}</th><th>{copy.countedQuantity}</th><th>{copy.variance}</th><th>{copy.varianceReason}</th><th>{copy.recountColumn}</th></tr></thead><tbody>{lines.map((line, index) => {
      const draft = drafts[line.id];
      const variance = draft?.quantity ? Number(draft.quantity) - Number(line.bookQuantity) : line.varianceQuantity === null ? null : Number(line.varianceQuantity);
      return <tr key={line.id} className={conflicts.has(line.id) || invalidRows.has(line.id) ? "row-conflict" : dirty.has(line.id) ? "row-pending" : ""}>
        <td><strong>{line.title}</strong><small dir="ltr">{line.barcode ?? "—"} · {line.unitCode}</small></td>
        <td>{line.location ?? "—"}</td><td>{line.shelf ?? "—"}</td>
        <td dir="ltr">{Number(line.bookQuantity).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 })}</td>
        <td><input ref={(node) => { if (node) quantityInputs.current.set(line.id, node); else quantityInputs.current.delete(line.id); }} aria-label={copy.countedQuantityFor.replace("{title}", line.title)} dir="ltr" inputMode="decimal" value={draft?.quantity ?? ""} disabled={session.status !== "DRAFT" || saving} onChange={(event) => updateDraft(line.id, { quantity: normalizeQuantity(event.target.value) })} onKeyDown={(event) => void enterSave(event, index, line.id)} pattern="[0-9]{1,13}([.][0-9]{1,6})?" /></td>
        <td dir="ltr" className={variance && variance !== 0 ? "variance-cell" : ""}>{variance === null ? "—" : variance.toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 })}</td>
        <td><select ref={(node) => { if (node) reasonInputs.current.set(line.id, node); else reasonInputs.current.delete(line.id); }} aria-label={copy.varianceReasonFor.replace("{title}", line.title)} value={draft?.reasonCode ?? ""} disabled={session.status !== "DRAFT" || saving || !variance} onChange={(event) => updateDraft(line.id, { reasonCode: event.target.value as VarianceReasonCode, reasonDetails: event.target.value === "OTHER" ? draft?.reasonDetails ?? "" : "" })}><option value="">{variance ? copy.chooseReason : "—"}</option>{varianceReasonCodes.map((code) => <option key={code} value={code}>{copy[`reason${code}` as keyof InventoryCountLocalizedCopy]}</option>)}</select>{draft?.reasonCode === "OTHER" && <input aria-label={copy.otherReasonDetails} value={draft.reasonDetails} disabled={session.status !== "DRAFT" || saving} required maxLength={460} placeholder={copy.otherReasonDetails} onChange={(event) => updateDraft(line.id, { reasonDetails: event.target.value })} />}</td>
        <td><RecountCell copy={copy} line={line} canRecount={canEnter && session.status === "DRAFT" && !dirty.has(line.id)} onRecount={() => setRecountTarget(line)} /></td>
      </tr>;
    })}</tbody></table></div>)}
    {canManage && session?.status === "DRAFT" && (summary.recountPending ?? 0) > 0 && <div className="inline-notice" role="status">{copy.recountPendingNotice.replace("{count}", (summary.recountPending ?? 0).toLocaleString(activeIntlLocale()))}</div>}
    {canManage && session?.status === "DRAFT" && (summary.remaining > 0 || dirty.size > 0 || conflicts.size > 0) && <div className="inline-notice neutral" role="status">{`${copy.remaining}: ${summary.remaining.toLocaleString(activeIntlLocale())} · ${copy.save.replace("{count}", dirty.size.toLocaleString(activeIntlLocale()))} · ${copy.conflicts}: ${conflicts.size.toLocaleString(activeIntlLocale())}`}</div>}
    {canManage && session && <div className="form-actions inventory-count-actions"><Button variant="ghost" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>{copy.previous}</Button><span>{copy.page.replace("{page}", page.toLocaleString(activeIntlLocale()))}</span><Button variant="ghost" disabled={lines.length < 50} onClick={() => setPage((value) => value + 1)}>{copy.next}</Button><Button variant="secondary" icon="history" onClick={() => setShowHistory(true)}>{copy.history}</Button><Button variant="secondary" onClick={() => void downloadFile(`/inventory-count-sessions/${session.id}/uncounted.xlsx`, `inventory-uncounted-${session.id}.xlsx`)}>{copy.exportUncounted}</Button><Button variant="secondary" onClick={() => void downloadFile(`/inventory-count-sessions/${session.id}/report.xlsx`, `inventory-count-${session.id}.xlsx`)}>{copy.downloadReport}</Button><a className="button secondary" href={`/api/v1/reports/inventory-counts/${session.id}/pdf`} target="_blank" rel="noopener noreferrer">{copy.printReport}</a>{session.status === "DRAFT" && <><Button variant="secondary" disabled={saving || dirty.size === 0} onClick={() => void saveRows()}>{saving ? copy.saving : copy.save.replace("{count}", dirty.size.toLocaleString(activeIntlLocale()))}</Button><Button disabled={summary.remaining > 0 || (summary.recountPending ?? 0) > 0 || dirty.size > 0 || conflicts.size > 0} onClick={() => void transition("submit")}>{copy.submit}</Button></>}{session.status === "SUBMITTED" && !approval?.pending && (approval?.approvalRequired ? <Button disabled={requestingApproval} onClick={() => void requestVarianceApproval()}>{copy.requestVarianceApproval}</Button> : <Button onClick={() => setShowApprove(true)}>{copy.approveCount}</Button>)}{session.status === "APPROVED" && <Button onClick={() => setShowSettle(true)}>{copy.settleCount}</Button>}{(session.status === "APPROVED" || (session.status === "SUBMITTED" && !session.varianceApproval?.pending && !approval?.pending)) && <Button variant="secondary" onClick={() => setShowReopen(true)}>{copy.reopenCount}</Button>}</div>}
    {showHistory && session && <CountHistory copy={copy} session={session} onClose={() => setShowHistory(false)} onChanged={loadLines} notify={notify} />}
    {showCreate && <CreateSessionForm copy={copy} warehouses={warehouses} onClose={() => setShowCreate(false)} onSaved={async (created) => { setShowCreate(false); await loadReferences(); setSession(created); notify(copy.created); }} />}
    {showApprove && session && <ApproveForm copy={copy} onClose={() => setShowApprove(false)} onApprove={(name) => transition("approve", name)} />}
    {showReopen && session && <ReopenForm copy={copy} session={session} onClose={() => setShowReopen(false)} onReopened={async (updated) => { setShowReopen(false); replaceSession(updated); notify(copy.reopened); loadVarianceApproval(); await loadLines(); }} />}
    {recountTarget && session && <RecountForm copy={copy} session={session} line={recountTarget} onClose={() => setRecountTarget(null)} onSaved={async (result) => { setRecountTarget(null); notify(result.matches ? copy.recountMatched : copy.recountMismatch, result.matches ? "success" : "error"); await loadLines(); }} />}
    {showSettings && <CountSettingsForm copy={copy} notify={notify} onClose={() => setShowSettings(false)} onSaved={async () => { setShowSettings(false); loadVarianceApproval(); }} />}
    {showSettle && session && <SettleForm copy={copy} session={session} lines={lines} onClose={() => setShowSettle(false)} onSettled={async (updated) => { setShowSettle(false); setSession(updated); setSessions((current) => current.map((value) => value.id === updated.id ? updated : value)); notify(copy.settled); await loadLines(); }} />}
  </div>;
}

export function SummaryCard({ label, value }: { label: string; value: number | string }) { return <div className="summary-card"><span>{label}</span><strong>{Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 })}</strong></div>; }
