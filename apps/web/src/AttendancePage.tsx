import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { api, downloadFile, idempotencyKey } from "./api";
import { allows } from "./authorization";
import { useAuthorization } from "./authorization-context";
import { localizedReferenceName, useI18n } from "./i18n";
import type { ListResponse } from "./types";
import { Button, EmptyState, Modal, PageHeader, Pagination, Spinner, TableRegion } from "./ui";
import "./attendance.css";

type Notice = (message: string, tone?: "success" | "error") => void;
type Status = "PRESENT" | "LATE" | "ABSENT";
type Employee = { id: string; employeeNumber: string; nameAr: string; nameEn: string | null };
type DayRecord = { status: Status; checkIn: string | null; checkOut: string | null; note: string | null; workedMinutes: number | null; version: number };
export type AttendanceRow = { employee: Employee; own: boolean; leaveShare: number; record: DayRecord | null };
type DaySheet = ListResponse<AttendanceRow> & { date: string; today: string; dayType: "WORKDAY" | "WEEKEND" | "HOLIDAY"; holidayName: string | null; closed: boolean };
type MonthRow = { employee: Employee; workdays: number; presentDays: number; lateDays: number; absentDays: number; leaveDays: number; unrecordedDays: number; workedMinutes: number };
type MonthSheet = ListResponse<MonthRow> & { month: string; through: string | null; closable: boolean; closure: { closedAt: string; closedBy: string } | null };
export type AttendanceDraft = { status: Status | ""; checkIn: string; checkOut: string; note: string };

const STATUSES: Status[] = ["PRESENT", "LATE", "ABSENT"];
const PAGE_SIZE = "50";

export const draftOf = (row: AttendanceRow): AttendanceDraft => ({
  status: row.record?.status ?? "", checkIn: row.record?.checkIn ?? "", checkOut: row.record?.checkOut ?? "", note: row.record?.note ?? "",
});

/** An edit keeps the row consistent: only someone who came in has times, and no status means no record. */
export function editDraft(draft: AttendanceDraft, change: Partial<AttendanceDraft>): AttendanceDraft {
  const next = { ...draft, ...change };
  if (next.status === "") return { status: "", checkIn: "", checkOut: "", note: "" };
  return next.status === "ABSENT" ? { ...next, checkIn: "", checkOut: "" } : next;
}

export const isChanged = (row: AttendanceRow, draft: AttendanceDraft) => {
  const saved = draftOf(row);
  return (Object.keys(saved) as Array<keyof AttendanceDraft>).some((field) => saved[field] !== draft[field]);
};

/** Rows "mark the rest present" fills: nothing recorded or typed, not on leave all day, not the recorder's own. */
export const canMarkPresent = (row: AttendanceRow, draft: AttendanceDraft) => !row.own && row.leaveShare < 1 && draft.status === "" && !row.record;

export const hours = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

export function AttendancePage({ notify }: { notify: Notice }) {
  const { user, selectedCompany, permissionSet } = useAuthorization();
  // Company, user or permission changes discard unsaved rows and pending callbacks.
  const identity = JSON.stringify([user.id, selectedCompany?.id, [...permissionSet].sort()]);
  return selectedCompany ? <AttendanceWorkspace key={identity} notify={notify} /> : null;
}

const TABS = ["day", "month"] as const;

function AttendanceWorkspace({ notify }: { notify: Notice }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<(typeof TABS)[number]>("day");

  function move(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tab === "day" ? "month" : "day";
    setTab(next);
    document.getElementById(`attendance-${next}-tab`)?.focus();
  }

  return <section className="workspace-page attendance-workspace">
    <PageHeader kicker={t("nav.humanResources")} title={t("attendance.title")} description={t("attendance.description")} />
    <div className="section-tabs" role="tablist" aria-label={t("attendance.title")}>
      {TABS.map((item) => <button type="button" key={item} id={`attendance-${item}-tab`} role="tab" aria-selected={tab === item} aria-controls={`attendance-${item}-panel`}
        tabIndex={tab === item ? 0 : -1} className={tab === item ? "active" : ""} onClick={() => setTab(item)} onKeyDown={move}>{t(`attendance.tab.${item}`)}</button>)}
    </div>
    {/* Both stay mounted, so looking at the month does not drop unsaved rows of the day. */}
    <div id="attendance-day-panel" role="tabpanel" aria-labelledby="attendance-day-tab" className="attendance-panel" hidden={tab !== "day"}><DayPanel notify={notify} /></div>
    <div id="attendance-month-panel" role="tabpanel" aria-labelledby="attendance-month-tab" className="attendance-panel" hidden={tab !== "month"}>{tab === "month" && <MonthPanel notify={notify} />}</div>
  </section>;
}

/** Loads one sheet and reports only the latest answer. */
function useSheet<T>(path: string, failure: string) {
  const [state, setState] = useState<{ sheet: T | null; error: string }>({ sheet: null, error: "" });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api<T>(path, { signal: controller.signal })
      .then((sheet) => { if (!controller.signal.aborted) setState({ sheet, error: "" }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setState({ sheet: null, error: cause instanceof Error ? cause.message : failure }); });
    return () => controller.abort();
  }, [path, revision, failure]);
  return { ...state, reload: () => setRevision((value) => value + 1) };
}

const pathOf = (kind: string, query: Record<string, string>) =>
  `/attendance/${kind}?${new URLSearchParams(Object.entries({ ...query, pageSize: PAGE_SIZE }).filter(([, value]) => value))}`;

function SearchForm({ disabled, onSearch }: { disabled?: boolean; onSearch: (value: string) => void }) {
  const { t } = useI18n();
  return <form role="search" className="inline-actions" onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSearch(String(new FormData(event.currentTarget).get("search") ?? "").trim());
  }}>
    <label><span>{t("attendance.search")}</span><input name="search" type="search" maxLength={100} disabled={disabled} autoComplete="off" /></label>
    <Button type="submit" variant="secondary" disabled={disabled}>{t("common.search")}</Button>
  </form>;
}

function DayPanel({ notify }: { notify: Notice }) {
  const { t } = useI18n();
  const { permissionSet } = useAuthorization();
  const canManage = allows(permissionSet, { permission: "attendance.manage" });
  const [query, setQuery] = useState({ date: "", search: "", page: 1 });
  const [drafts, setDrafts] = useState<Record<string, AttendanceDraft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const { sheet, error, reload } = useSheet<DaySheet>(pathOf("day", { date: query.date, search: query.search, page: String(query.page) }), t("attendance.error"));

  const rows = sheet?.data ?? [];
  const valueOf = (row: AttendanceRow) => drafts[row.employee.id] ?? draftOf(row);
  const changed = rows.filter((row) => isChanged(row, valueOf(row)));
  const markable = rows.filter((row) => canMarkPresent(row, valueOf(row)));
  const editable = canManage && sheet !== null && !sheet.closed && sheet.date <= sheet.today;
  const dirty = changed.length > 0;
  const edit = (row: AttendanceRow, change: Partial<AttendanceDraft>) =>
    setDrafts((current) => ({ ...current, [row.employee.id]: editDraft(current[row.employee.id] ?? draftOf(row), change) }));
  const discard = () => { setDrafts({}); setSaveError(""); };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!sheet || !dirty || saving) return;
    const payload = JSON.stringify({
      date: sheet.date,
      entries: changed.map((row) => {
        const { status, checkIn, checkOut, note } = valueOf(row);
        return { employeeId: row.employee.id, version: row.record?.version ?? null, status: status || null, checkIn: checkIn || null, checkOut: checkOut || null, note: note.trim() || null };
      }),
    });
    // The same rows keep their key, so a retry after a lost answer is not a version conflict.
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: idempotencyKey("attendance", crypto.randomUUID()) };
    setSaving(true);
    setSaveError("");
    try {
      await api("/attendance/day", { method: "POST", body: payload, idempotencyKey: attempt.current.key });
      attempt.current = null;
      setDrafts({});
      reload();
      notify(t("attendance.saved"));
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : t("attendance.error"));
    } finally {
      setSaving(false);
    }
  }

  return <>
    <div className="toolbar">
      <label><span>{t("attendance.date")}</span><input type="date" value={query.date || sheet?.date || ""} max={sheet?.today} disabled={dirty}
        onChange={(event) => { if (event.target.value) setQuery({ ...query, date: event.target.value, page: 1 }); }} /></label>
      <SearchForm disabled={dirty} onSearch={(search) => setQuery({ ...query, search, page: 1 })} />
      {sheet && sheet.dayType !== "WORKDAY" && <span className="status-chip pending">{t(`attendance.dayType.${sheet.dayType}`)}{sheet.holidayName && `: ${sheet.holidayName}`}</span>}
      {sheet?.closed && <span className="status-chip approved">{t("attendance.dayClosed")}</span>}
    </div>
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={reload}>{t("attendance.retry")}</Button></div>
      : !sheet ? <Spinner label={t("attendance.loading")} />
      : rows.length === 0 ? <EmptyState title={t("attendance.empty")} description={t("attendance.emptyHint")} />
      : <form className="attendance-panel" onSubmit={(event) => void save(event)}>
        {editable && <div className="attendance-actions">
          <Button type="submit" disabled={!dirty || saving}>{t("attendance.save")}</Button>
          <Button type="button" variant="secondary" disabled={markable.length === 0 || saving}
            onClick={() => setDrafts((current) => ({ ...current, ...Object.fromEntries(markable.map((row) => [row.employee.id, { status: "PRESENT" as const, checkIn: "", checkOut: "", note: "" }])) }))}>{t("attendance.markPresent")}</Button>
          {dirty && <Button type="button" variant="ghost" disabled={saving} onClick={discard}>{t("attendance.discard")}</Button>}
          <p role="status">{dirty ? t("attendance.unsaved", { count: changed.length }) : ""}</p>
        </div>}
        {saveError && <p className="form-error" role="alert">{saveError}</p>}
        <TableRegion label={t("attendance.tab.day")}><table className="data-table">
          <thead><tr>{(["employee", "status", "checkIn", "checkOut", "worked", "note"] as const).map((column) => <th scope="col" key={column}>{t(`attendance.${column}`)}</th>)}</tr></thead>
          <tbody>{rows.map((row) => {
            const draft = valueOf(row);
            const name = localizedReferenceName(row.employee);
            const locked = !editable || row.own || saving;
            const input = (field: "checkIn" | "checkOut") => <input type="time" aria-label={`${t(`attendance.${field}`)}: ${name}`} value={draft[field]}
              disabled={locked || draft.status === "" || draft.status === "ABSENT"} onChange={(event) => edit(row, { [field]: event.target.value })} />;
            return <tr key={row.employee.id} className={isChanged(row, draft) ? "changed" : undefined}>
              <th scope="row">{row.employee.employeeNumber} — {name}
                {row.leaveShare > 0 && <small className="status-chip approved">{t(row.leaveShare < 1 ? "attendance.halfLeave" : "attendance.onLeave")}</small>}
                {row.own && <small>{t("attendance.own")}</small>}</th>
              <td><select aria-label={`${t("attendance.status")}: ${name}`} value={draft.status} disabled={locked} onChange={(event) => edit(row, { status: event.target.value as Status | "" })}>
                <option value="">{t("attendance.status.NONE")}</option>
                {STATUSES.map((status) => <option key={status} value={status}
                  disabled={status === "ABSENT" && draft.status !== "ABSENT" && (sheet.dayType !== "WORKDAY" || row.leaveShare >= 1)}>{t(`attendance.status.${status}`)}</option>)}
              </select></td>
              <td>{input("checkIn")}</td><td>{input("checkOut")}</td>
              <td><bdi>{row.record?.workedMinutes != null ? hours(row.record.workedMinutes) : "—"}</bdi></td>
              <td><input className="attendance-note" aria-label={`${t("attendance.note")}: ${name}`} maxLength={300} value={draft.note} disabled={locked || draft.status === ""} onChange={(event) => edit(row, { note: event.target.value })} /></td>
            </tr>;
          })}</tbody>
        </table></TableRegion>
      </form>}
    {sheet && !dirty && <Pagination page={sheet.meta.page} totalPages={sheet.meta.totalPages} total={sheet.meta.total} onChange={(page) => setQuery({ ...query, page })} />}
  </>;
}

/** Closing freezes the month's days and totals; reopening asks for a reason that stays in the audit log. */
function MonthStateForm({ month, action, onClose, onDone }: { month: string; action: "close" | "reopen"; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ payload: string; key: string } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const payload = JSON.stringify(action === "close" ? { month } : { month, reason: reason.trim() });
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: idempotencyKey("attendance-month", crypto.randomUUID()) };
    setSaving(true);
    setError("");
    try {
      await api(`/attendance/month/${action}`, { method: "POST", body: payload, idempotencyKey: attempt.current.key });
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("attendance.error"));
      setSaving(false);
    }
  }

  return <Modal title={t(`attendance.${action}Title`, { month })} description={t(`attendance.${action}Hint`)} onClose={onClose}>
    <form className="document-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {action === "reopen" && <label><span>{t("attendance.reopenReason")}</span><input required minLength={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>}
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onClose}>{t("attendance.cancel")}</Button>
        <Button type="submit" disabled={saving}>{t(`attendance.${action}Month`)}</Button>
      </div>
    </form>
  </Modal>;
}

function MonthPanel({ notify }: { notify: Notice }) {
  const { t, formatNumber, formatDateTime } = useI18n();
  const { permissionSet } = useAuthorization();
  const canClose = allows(permissionSet, { permission: "attendance.close" });
  const [action, setAction] = useState<"close" | "reopen" | null>(null);
  const [query, setQuery] = useState({ month: "", search: "", page: 1 });
  const { sheet, error, reload } = useSheet<MonthSheet>(pathOf("month", { month: query.month, search: query.search, page: String(query.page) }), t("attendance.error"));
  const download = async () => {
    if (!sheet) return;
    try {
      await downloadFile(`/attendance/month.xlsx?${new URLSearchParams({ month: sheet.month, ...(query.search ? { search: query.search } : {}) })}`, `attendance-${sheet.month}.xlsx`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("attendance.error"), "error");
    }
  };
  return <>
    <div className="toolbar">
      <label><span>{t("attendance.month")}</span><input type="month" value={query.month || sheet?.month || ""}
        onChange={(event) => { if (event.target.value) setQuery({ ...query, month: event.target.value, page: 1 }); }} /></label>
      <SearchForm onSearch={(search) => setQuery({ ...query, search, page: 1 })} />
      {sheet?.through && <span>{t("attendance.through", { date: sheet.through })}</span>}
      <Button variant="secondary" icon="document" disabled={!sheet} onClick={() => void download()}>{t("attendance.download")}</Button>
      {canClose && sheet?.closable && <Button variant="secondary" onClick={() => setAction("close")}>{t("attendance.closeMonth")}</Button>}
      {canClose && sheet?.closure && <Button variant="secondary" onClick={() => setAction("reopen")}>{t("attendance.reopenMonth")}</Button>}
    </div>
    {sheet?.closure && <p className="inline-notice neutral">{t("attendance.monthClosed", { date: formatDateTime(sheet.closure.closedAt), name: sheet.closure.closedBy })}</p>}
    {sheet && action && <MonthStateForm month={sheet.month} action={action} onClose={() => setAction(null)}
      onDone={() => { setAction(null); reload(); notify(t(action === "close" ? "attendance.monthClosedNotice" : "attendance.monthReopenedNotice")); }} />}
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={reload}>{t("attendance.retry")}</Button></div>
      : !sheet ? <Spinner label={t("attendance.loading")} />
      : sheet.data.length === 0 ? <EmptyState title={t("attendance.empty")} description={t("attendance.emptyHint")} />
      : <TableRegion label={t("attendance.tab.month")}><table className="data-table">
        <thead><tr>{(["employee", "workdays", "presentDays", "lateDays", "absentDays", "leaveDays", "unrecordedDays", "worked"] as const).map((column) => <th scope="col" key={column}>{t(`attendance.${column}`)}</th>)}</tr></thead>
        <tbody>{sheet.data.map((row) => <tr key={row.employee.id}>
          <th scope="row">{row.employee.employeeNumber} — {localizedReferenceName(row.employee)}</th>
          {(["workdays", "presentDays", "lateDays", "absentDays", "leaveDays", "unrecordedDays"] as const).map((column) => <td key={column}>{formatNumber(row[column])}</td>)}
          <td><bdi>{hours(row.workedMinutes)}</bdi></td>
        </tr>)}</tbody>
      </table></TableRegion>}
    {sheet && <Pagination page={sheet.meta.page} totalPages={sheet.meta.totalPages} total={sheet.meta.total} onChange={(page) => setQuery({ ...query, page })} />}
  </>;
}
