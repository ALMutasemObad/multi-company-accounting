import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useActionDialog } from "../../ActionDialog";
import { api, downloadFile } from "../../api";
import { activeIntlLocale, translate as t } from "../../i18n";
import type { InventoryItem, ListResponse, ResolvedInventoryBarcode, UnitOfMeasure } from "../../types";
import { Button, EmptyState, Modal, Spinner } from "../../ui";
import { inventoryClientId } from "../inventory-client-id";
import type { Notice, CountSession, CountEntry, CountLookupItem, CountLookupResult, InventoryCountLocalizedCopy } from "./inventory-count-panel-shared";
import { entryQuantityPattern, normalizeQuantity } from "./inventory-count-panel-shared";

export function CountHistory({ copy, session, onClose, onChanged, notify }: { copy: InventoryCountLocalizedCopy; session: CountSession; onClose: () => void; onChanged: () => Promise<void>; notify: Notice }) {
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [entries, setEntries] = useState<CountEntry[]>([]);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reversing, setReversing] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const query = new URLSearchParams({ page: String(page), pageSize: "50", ...(submittedSearch ? { search: submittedSearch } : {}) });
      const result = await api<{ data: CountEntry[]; total: number }>(`/inventory-count-sessions/${session.id}/entries?${query}`);
      setEntries(result.data); setTotal(result.total);
    } catch (cause) { setError(cause instanceof Error ? cause.message : copy.historyLoadError); }
    finally { setLoading(false); }
  }, [session.id, page, submittedSearch, copy.historyLoadError]);
  useEffect(() => { void load(); }, [load]);
  async function exportHistory() {
    setExporting(true); setError("");
    try {
      const query = new URLSearchParams(submittedSearch ? { search: submittedSearch } : {});
      await downloadFile(`/inventory-count-sessions/${session.id}/entries.xlsx${query.size ? `?${query}` : ""}`, `inventory-count-history-${session.id}.xlsx`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : copy.historyLoadError); }
    finally { setExporting(false); }
  }
  async function reverse(entry: CountEntry) {
    const answer = await askAction({ title: t("tradeAction.countUndo.title", { value1: entry.title }), message: t("tradeAction.countUndo.message"), confirmLabel: t("tradeAction.countUndo.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    setReversing(entry.id); setError("");
    try {
      await api(`/inventory-count-sessions/${session.id}/entries/${entry.id}/reverse`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) });
      await Promise.all([load(), onChanged()]); notify(copy.undoSuccess);
    } catch (cause) { setError(cause instanceof Error ? cause.message : copy.undoError); }
    finally { setReversing(null); }
  }
  return <Modal title={copy.history} description={copy.historyDescription} onClose={onClose} wide>
    <div className="count-history-controls">
      <form className="search-box" onSubmit={(event) => { event.preventDefault(); setPage(1); setSubmittedSearch(search.trim()); }}>
        <input aria-label={copy.historySearchLabel} value={search} onChange={(event) => setSearch(event.target.value)} placeholder={copy.historySearchPlaceholder} maxLength={160} />
        <button type="submit">{copy.search}</button>
      </form>
      <Button variant="secondary" disabled={exporting || loading} onClick={() => void exportHistory()}>{copy.historyExport}</Button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {loading ? <Spinner label={copy.loading} /> : <div className="count-history-list">{entries.map((entry) => <div className="count-history-entry" key={entry.id}>
      <div><strong>{entry.title}</strong><small dir="ltr">{entry.publicationIdentifier ?? entry.barcode ?? entry.code}</small></div>
      <div><strong dir="ltr">{entry.quantity}</strong><small>{entry.counterName} · {new Date(entry.createdAt).toLocaleString(activeIntlLocale())}</small></div>
      {entry.locationReference && <small>{entry.locationReference}</small>}{entry.note && <div className="count-history-note"><strong>{copy.entryNote}</strong><p>{entry.note}</p></div>}
      {entry.reversedAt ? <small>{copy.reversed}: {entry.reversalReason}</small> : session.status === "DRAFT" && entry.canReverse && <Button variant="ghost" disabled={reversing !== null} onClick={() => void reverse(entry)}>{copy.undo}</Button>}
    </div>)}{entries.length === 0 && <EmptyState title={copy.noLines} description={copy.noLinesDescription} />}</div>}
    <div className="form-actions"><Button variant="ghost" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>{copy.previous}</Button><span>{copy.page.replace("{page}", String(page))}</span><Button variant="ghost" disabled={page * 50 >= total} onClick={() => setPage((value) => value + 1)}>{copy.next}</Button></div>
    {actionDialog}
  </Modal>;
}

export function QuickCountStation({ copy, session, notify, onSaved }: { copy: InventoryCountLocalizedCopy; session: CountSession; notify: Notice; onSaved: () => Promise<void> }) {
  const codeRef = useRef<HTMLInputElement>(null); const quantityRef = useRef<HTMLInputElement>(null);
  const lookupEpoch = useRef(0);
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const entryKey = useRef(inventoryClientId());
  const [code, setCode] = useState(""); const [quantity, setQuantity] = useState(""); const [locationReference, setLocationReference] = useState(""); const [note, setNote] = useState("");
  const [item, setItem] = useState<ResolvedInventoryBarcode["inventoryItem"] | InventoryItem | CountLookupItem | null>(null);
  const [countedSoFar, setCountedSoFar] = useState<string | null>(null); const [unknownBarcode, setUnknownBarcode] = useState("");
  const [matches, setMatches] = useState<CountLookupItem[]>([]); const [matchTotal, setMatchTotal] = useState(0); const [matchPage, setMatchPage] = useState(1);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");

  function choose(candidate: CountLookupItem, invalidatePending = true) {
    if (invalidatePending) { lookupEpoch.current += 1; setBusy(false); }
    setItem(candidate); setCountedSoFar(candidate.countedQuantity); setMatches([]); setMatchTotal(0);
    queueMicrotask(() => quantityRef.current?.focus());
  }
  useEffect(() => () => { if (scanTimer.current) clearTimeout(scanTimer.current); }, []);
  async function lookup(value: string, page: number, quiet = false) {
    const epoch = ++lookupEpoch.current;
    setBusy(true); setError(""); setUnknownBarcode(""); setItem(null); setCountedSoFar(null);
    try {
      const result = await api<CountLookupResult>(`/inventory-count-sessions/${session.id}/lookup?query=${encodeURIComponent(value)}&page=${page}`);
      if (epoch !== lookupEpoch.current) return;
      if (result.total === 1 && result.data[0]) choose(result.data[0], false);
      else if (result.total > 1) { setMatches(result.data); setMatchTotal(result.total); setMatchPage(page); }
      else { setMatches([]); setMatchTotal(0); if (!quiet) { setUnknownBarcode(value); setError(copy.unknownCode); } }
    } catch (cause) {
      if (epoch === lookupEpoch.current) setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally { if (epoch === lookupEpoch.current) setBusy(false); }
  }
  async function resolve(event: FormEvent) { event.preventDefault(); if (scanTimer.current) clearTimeout(scanTimer.current); const value = code.trim(); if (value) await lookup(value, 1); }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!item || !entryQuantityPattern.test(quantity) || Number(quantity) === 0 || Number(countedSoFar ?? 0) + Number(quantity) < 0) { setError(copy.invalidEntryQuantity); quantityRef.current?.focus(); return; }
    setBusy(true); setError("");
    try {
      await api<{ duplicate: boolean; line: { countedQuantity: string | null } }>(`/inventory-count-sessions/${session.id}/entries`, { method: "POST", body: JSON.stringify({ inventoryItemId: item.id, quantity, locationReference: locationReference.trim() || null, note: note.trim() || null, entryKey: entryKey.current }) });
      entryKey.current = inventoryClientId(); setCountedSoFar(null); setMatches([]); notify(copy.entrySaved); setCode(""); setQuantity(""); setNote(""); setItem(null); await onSaved(); queueMicrotask(() => codeRef.current?.focus());
    } catch (cause) { setError(cause instanceof Error ? cause.message : copy.saveError); }
    finally { setBusy(false); }
  }
  return <section className="quick-count-station" aria-labelledby="quick-count-title"><div className="quick-count-heading"><div><h3 id="quick-count-title">{copy.stationTitle}</h3><p>{copy.stationDescription}</p></div><small>{copy.blindCountNote}</small></div>{error && <div className="form-error" role="alert">{error}</div>}<form className="quick-count-grid" onSubmit={item ? save : resolve}><label><span>{copy.barcodeOrCode}</span><input ref={codeRef} dir="ltr" autoComplete="off" value={code} onChange={(event) => { const value = event.target.value; entryKey.current = inventoryClientId(); lookupEpoch.current += 1; setBusy(false); setCode(value); setItem(null); setMatches([]); setMatchTotal(0); setCountedSoFar(null); setError(""); setUnknownBarcode(""); if (scanTimer.current) clearTimeout(scanTimer.current); if (/^(?:\d{8,14}|BK-[\d-]{5,})$/u.test(value.trim())) scanTimer.current = setTimeout(() => { void lookup(value.trim(), 1, true); }, 450); }} autoFocus /></label><label><span>{copy.locationReference}</span><input value={locationReference} onChange={(event) => setLocationReference(event.target.value)} maxLength={200} placeholder={copy.locationReferenceHint} /></label>{item && <><div className="quick-count-item"><strong>{item.nameAr}</strong><span dir="ltr">{code}</span>{"issueNumber" in item && [item.periodicalYear, item.issueNumber].filter(Boolean).length > 0 && <small>{[item.periodicalYear, item.issueNumber].filter(Boolean).join(" · ")}</small>}{countedSoFar !== null && <small>{copy.countedSoFar}: {countedSoFar}</small>}</div><label><span>{copy.batchQuantity}</span><input ref={quantityRef} dir="ltr" inputMode="decimal" value={quantity} onChange={(event) => setQuantity(normalizeQuantity(event.target.value))} /></label><label className="count-note-field"><span>{copy.entryNote}</span><input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} list="count-note-suggestions" placeholder={copy.entryNoteHint} /><datalist id="count-note-suggestions"><option value={copy.noteDispose} /><option value={copy.noteNoIdentifiers} /><option value={copy.notePrintBarcode} /></datalist></label></>}<Button type="submit" disabled={busy || !code.trim() || (Boolean(item) && !quantity)}>{item ? copy.addAndNext : copy.resolve}</Button></form><p className="count-lookup-hint">{copy.lookupHint} {copy.negativeHint}</p>{matchTotal > 1 && <div className="count-lookup-results" role="region" aria-label={copy.matchesTitle}><p>{copy.matchesFound.replace("{count}", String(matchTotal))}</p><div className="count-lookup-list">{matches.map((candidate) => <button type="button" key={candidate.id} className="count-lookup-choice" onClick={() => choose(candidate)}><strong>{candidate.nameAr}</strong><span>{[candidate.periodicalYear, candidate.issueNumber, candidate.publicationYear, candidate.author].filter(Boolean).join(" · ") || candidate.publisher || "—"}</span><small dir="ltr">{candidate.barcode ?? candidate.code}{candidate.countedQuantity !== null ? ` · ${copy.countedSoFar}: ${candidate.countedQuantity}` : ""}</small></button>)}</div>{matchTotal > 50 && <div className="count-lookup-pages"><Button type="button" variant="ghost" disabled={busy || matchPage === 1} onClick={() => void lookup(code.trim(), matchPage - 1)}>{copy.previous}</Button><span>{copy.page.replace("{page}", String(matchPage))}</span><Button type="button" variant="ghost" disabled={busy || matchPage * 50 >= matchTotal} onClick={() => void lookup(code.trim(), matchPage + 1)}>{copy.next}</Button></div>}</div>}{unknownBarcode && <QuickAddBook copy={copy} barcode={unknownBarcode} onClose={() => { setUnknownBarcode(""); setError(""); queueMicrotask(() => codeRef.current?.focus()); }} onCreated={(created) => { setItem(created); setUnknownBarcode(""); setError(""); notify(copy.addedAndReady); queueMicrotask(() => quantityRef.current?.focus()); }} />}</section>;
}

export function QuickAddBook({ copy, barcode, onClose, onCreated }: { copy: InventoryCountLocalizedCopy; barcode: string; onClose: () => void; onCreated: (item: InventoryItem) => void }) {
  const [units, setUnits] = useState<UnitOfMeasure[]>([]); const [unitId, setUnitId] = useState(""); const [title, setTitle] = useState(""); const [author, setAuthor] = useState(""); const [publisher, setPublisher] = useState(""); const [year, setYear] = useState(""); const [edition, setEdition] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  useEffect(() => { void api<ListResponse<UnitOfMeasure>>("/units-of-measure?page=1&pageSize=100&active=true").then((result) => { setUnits(result.data); setUnitId(result.data[0]?.id ?? ""); }).catch((cause) => setError(cause instanceof Error ? cause.message : copy.createError)); }, [copy.createError]);
  async function submit(event: FormEvent) { event.preventDefault(); setSaving(true); setError(""); try { const created = await api<InventoryItem>("/inventory-items", { method: "POST", body: JSON.stringify({ unitOfMeasureId: unitId, nameAr: title.trim(), author: author.trim() || null, publisher: publisher.trim() || null, publicationYear: year ? Number(year) : null, edition: edition.trim() || null, primaryBarcodeValue: barcode, primaryBarcodeSymbology: /^\d{13}$/u.test(barcode) ? "EAN_13" : "CODE_128" }) }); onCreated(created); } catch (cause) { setError(cause instanceof Error ? cause.message : copy.createError); } finally { setSaving(false); } }
  return <Modal title={copy.quickAddTitle} description={barcode} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid"><label><span>{copy.titleRequired}</span><input value={title} onChange={(event) => setTitle(event.target.value)} autoFocus required /></label><label><span>{copy.unitOfMeasure}</span><select value={unitId} onChange={(event) => setUnitId(event.target.value)} required>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {unit.nameAr}</option>)}</select></label><label><span>{copy.author}</span><input value={author} onChange={(event) => setAuthor(event.target.value)} /></label><label><span>{copy.publisher}</span><input value={publisher} onChange={(event) => setPublisher(event.target.value)} /></label><label><span>{copy.publicationYear}</span><input type="number" min="1000" max="9999" value={year} onChange={(event) => setYear(event.target.value)} /></label><label><span>{copy.edition}</span><input value={edition} onChange={(event) => setEdition(event.target.value)} /></label></div><div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving || !unitId || !title.trim()}>{saving ? copy.creating : copy.quickAdd}</Button></div></form></Modal>;
}
