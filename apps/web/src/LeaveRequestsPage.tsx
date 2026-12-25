import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api, idempotencyKey } from "./api";
import { allows, type PermissionPolicy } from "./authorization";
import { useAuthorization } from "./authorization-context";
import { formatCalendarDate } from "./date-display";
import { localizedReferenceName, useI18n } from "./i18n";
import type { Employee, HrLeaveBalance, HrLeaveType, ListResponse } from "./types";
import { Button, EmptyState, Modal, PageHeader, Pagination, Spinner, TableRegion } from "./ui";
import "./leave-requests.css";

type Notice = (message: string, tone?: "success" | "error") => void;
type Reference = { id: string; nameAr: string; nameEn: string | null };
export type LeaveRequest = {
  id: string;
  employee: Reference & { employeeNumber: string };
  leaveType: Reference & { code: string };
  status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "CANCELLED";
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
  days: number;
  reason: string | null;
  decidedBy: string | null;
  decisionReason: string | null;
  cancelReason: string | null;
  actualEndDate: string | null;
  actualEndHalf: boolean;
  actualDays: number | null;
  returnReason: string | null;
  ownedByMe: boolean;
  version: number;
  createdAt: string;
};
type Mine = { employee: LeaveRequest["employee"] | null; leaveTypes: HrLeaveType[]; balances: Array<HrLeaveBalance & { pendingDays: number }>; requests: LeaveRequest[] };
type Action = "edit" | "submit" | "discard" | "withdraw" | "cancel" | "return";
type Command = { path: string; method?: "POST" | "PATCH"; body: Record<string, unknown> };
type Send = (command: Command) => Promise<string | null>;
type Open = { action: "new" | "newForEmployee" } | { action: "edit" | "cancel" | "return"; request: LeaveRequest };

const policy = (permission: string): PermissionPolicy => ({ permission });
const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

/** Commands the state allows; the server checks the same rules against the company's own date. */
export function leaveActions(request: Pick<LeaveRequest, "status" | "startDate" | "actualEndDate" | "ownedByMe">, can: { request: boolean; manage: boolean }, today = localToday()): Action[] {
  const own = can.request && request.ownedByMe;
  if (request.status === "DRAFT") return own ? ["submit", "edit", "discard"] : [];
  if (request.status === "PENDING_APPROVAL") return own ? ["withdraw"] : [];
  if (request.status !== "APPROVED" || request.actualEndDate || !can.manage) return [];
  return today < request.startDate ? ["cancel"] : ["return", "cancel"];
}

export function LeaveRequestsPage({ notify }: { notify: Notice }) {
  const { user, selectedCompany, permissionSet } = useAuthorization();
  // Company, user or permission changes discard open forms and pending callbacks.
  const identity = JSON.stringify([user.id, selectedCompany?.id, [...permissionSet].sort()]);
  return selectedCompany ? <LeaveWorkspace key={identity} notify={notify} /> : null;
}

const TABS = ["mine", "all"] as const;
type LeaveTab = (typeof TABS)[number];

function LeaveWorkspace({ notify }: { notify: Notice }) {
  const { t, formatNumber } = useI18n();
  const { permissionSet } = useAuthorization();
  const canRequest = allows(permissionSet, policy("hr.leave.request"));
  const canView = allows(permissionSet, policy("hr.leave.view"));
  const [tab, setTab] = useState<LeaveTab>("mine");

  function move(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tab === "mine" ? "all" : "mine";
    setTab(next);
    document.getElementById(`leave-${next}-tab`)?.focus();
  }

  const canManage = allows(permissionSet, policy("hr.leave.manage"));
  const canPickEmployee = canManage && canView && allows(permissionSet, policy("hr.employees.view"));
  const [mine, setMine] = useState<Mine | null>(null);
  const [all, setAll] = useState<ListResponse<LeaveRequest> | null>(null);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState("");
  const keys = useRef(new Map<string, string>());

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), pageSize: "10", ...(status ? { status } : {}) });
    void Promise.all([
      canRequest ? api<Mine>("/hr/leave/my", { signal: controller.signal }) : null,
      canView ? api<ListResponse<LeaveRequest>>(`/hr/leave/requests?${query}`, { signal: controller.signal }) : null,
    ]).then(([own, list]) => {
      if (controller.signal.aborted) return;
      setMine(own); setAll(list); setError("");
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("leaveRequests.error"));
    });
    return () => controller.abort();
  }, [canRequest, canView, page, revision, status, t]);

  // The same command body keeps its key, so a retry after a lost answer cannot act twice.
  const send: Send = async ({ path, method = "POST", body }) => {
    const payload = JSON.stringify(body);
    const attempt = `${method} ${path} ${payload}`;
    const key = keys.current.get(attempt) ?? idempotencyKey("hr-leave", crypto.randomUUID());
    keys.current.set(attempt, key);
    try {
      await api(path, { method, body: payload, idempotencyKey: key });
    } catch (cause) {
      return cause instanceof Error ? cause.message : t("leaveRequests.error");
    }
    keys.current.delete(attempt);
    setOpen(null);
    setRevision((value) => value + 1);
    notify(t("leaveRequests.saved"));
    return null;
  };

  async function act(request: LeaveRequest, action: Action) {
    if (action === "edit" || action === "cancel" || action === "return") { setOpen({ action, request }); return; }
    const subject = { subjectType: "LEAVE_REQUEST", subjectId: request.id, subjectVersion: request.version };
    setBusy(request.id);
    const failure = await send(action === "submit" ? { path: "/approval-requests", body: subject }
      : action === "withdraw" ? { path: "/approval-requests/cancel", body: subject }
        : { path: pathOf(request, "discard"), body: { version: request.version } });
    setBusy("");
    if (failure) notify(failure, "error");
  }

  // data-label repeats the column heading so the phone card layout (leave-requests.css)
  // can name each field without a second copy of the strings.
  const table = (label: string, rows: LeaveRequest[], showEmployee: boolean) => <TableRegion label={label}><table className="data-table leave-requests-table">
    <thead><tr>{showEmployee && <th scope="col">{t("leaveRequests.employee")}</th>}{(["type", "dates", "days", "status", "note", "actions"] as const)
      .map((column) => <th scope="col" key={column}>{t(`leaveRequests.${column}`)}</th>)}</tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      {showEmployee && <th scope="row" data-label={t("leaveRequests.employee")}>{row.employee.employeeNumber} — {localizedReferenceName(row.employee)}</th>}
      <td data-label={t("leaveRequests.type")}>{localizedReferenceName(row.leaveType)}</td>
      <td data-label={t("leaveRequests.dates")}><LeaveDates request={row} /></td>
      <td data-label={t("leaveRequests.days")}>{formatNumber(row.actualDays ?? row.days)}</td>
      <td data-label={t("leaveRequests.status")}><span className={`status-chip ${row.status.toLowerCase()}`}>{t(`leaveRequests.status.${row.status}`)}</span></td>
      <td data-label={t("leaveRequests.note")}>{row.returnReason ?? row.cancelReason ?? row.decisionReason ?? row.reason ?? "—"}</td>
      <td data-label={t("leaveRequests.actions")}><div className="inline-actions">{leaveActions(row, { request: canRequest, manage: canManage })
        .map((action) => <Button key={action} variant={action === "submit" ? "secondary" : action === "discard" || action === "cancel" ? "danger" : "ghost"} disabled={busy === row.id}
          onClick={() => void act(row, action)}>{t(`leaveRequests.action.${action}`)}</Button>)}</div></td>
    </tr>)}</tbody>
  </table></TableRegion>;

  const ready = (!canRequest || mine) && (!canView || all);
  // Tabs only separate two sections that both exist: without hr.leave.view
  // there is no company list, and without hr.leave.request no own list, so a
  // single section keeps its heading and shows no tab bar at all.
  const showTabs = Boolean(mine && all);
  const panel = (name: LeaveTab) => showTabs
    ? { id: `leave-${name}-panel`, role: "tabpanel" as const, "aria-labelledby": `leave-${name}-tab`, hidden: tab !== name }
    : {};
  return <section className="workspace-page leave-requests-workspace">
    <PageHeader kicker={t("nav.humanResources")} title={t("leaveRequests.title")} description={t("leaveRequests.pageDescription")}
      actions={<div className="page-actions">
        {canPickEmployee && <Button variant="secondary" onClick={() => setOpen({ action: "newForEmployee" })}>{t("leaveRequests.newForEmployee")}</Button>}
        {mine?.employee && <Button icon="plus" onClick={() => setOpen({ action: "new" })}>{t("leaveRequests.new")}</Button>}
      </div>} />

    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => setRevision((value) => value + 1)}>{t("leaveRequests.retry")}</Button></div>
      : !ready ? <Spinner label={t("leaveRequests.loading")} /> : <>
        {showTabs && <div className="section-tabs" role="tablist" aria-label={t("leaveRequests.title")}>
          {TABS.map((item) => <button type="button" key={item} id={`leave-${item}-tab`} role="tab" aria-selected={tab === item} aria-controls={`leave-${item}-panel`}
            tabIndex={tab === item ? 0 : -1} className={tab === item ? "active" : ""} onClick={() => setTab(item)} onKeyDown={move}>{t(`leaveRequests.${item}`)}</button>)}
        </div>}
        {/* Both panels stay mounted, so switching tabs keeps the company filter, page and row actions. */}
        {mine && <div {...panel("mine")}>
          {!showTabs && <h2>{t("leaveRequests.mine")}</h2>}
          {!mine.employee ? <p role="note">{t("leaveRequests.notLinked")}</p> : <>
            {mine.balances.length > 0 && <TableRegion label={t("leaveRequests.balances")}><table className="data-table leave-balances-table">
              <thead><tr>{(["type", "leaveYear", "entitlement", "remaining", "pending"] as const).map((column) => <th scope="col" key={column}>{t(`leaveRequests.${column}`)}</th>)}</tr></thead>
              <tbody>{mine.balances.map((row) => <tr key={row.id}>
                <th scope="row" data-label={t("leaveRequests.type")}>{localizedReferenceName(row.leaveType)}</th>
                <td data-label={t("leaveRequests.leaveYear")}><bdi>{row.leaveYear}</bdi></td>
                <td data-label={t("leaveRequests.entitlement")}>{formatNumber(row.entitlementDays)} {t("leaveRequests.dayUnit")}</td>
                <td className="leave-balance-remaining" data-label={t("leaveRequests.remaining")}><strong>{formatNumber(row.currentBalanceDays)} {t("leaveRequests.dayUnit")}</strong></td>
                <td data-label={t("leaveRequests.pending")}>{formatNumber(row.pendingDays)} {t("leaveRequests.dayUnit")}</td>
              </tr>)}</tbody>
            </table></TableRegion>}
            {mine.requests.length === 0 ? <EmptyState title={t("leaveRequests.empty")} description={t("leaveRequests.emptyHint")} />
              : table(t("leaveRequests.mine"), mine.requests, false)}
          </>}
        </div>}
        {all && <div {...panel("all")}>
          {!showTabs && <h2>{t("leaveRequests.all")}</h2>}
          <div className="toolbar"><label><span>{t("leaveRequests.status")}</span><select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">{t("leaveRequests.status.ALL")}</option>
            {(["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"] as const).map((value) => <option key={value} value={value}>{t(`leaveRequests.status.${value}`)}</option>)}
          </select></label></div>
          {all.data.length === 0 ? <EmptyState title={t("leaveRequests.empty")} description={t("leaveRequests.allEmptyHint")} /> : table(t("leaveRequests.all"), all.data, true)}
          <Pagination page={all.meta.page} totalPages={all.meta.totalPages} total={all.meta.total} onChange={setPage} />
        </div>}
      </>}

    {(open?.action === "new" || open?.action === "newForEmployee") && <RequestForm pickEmployee={open.action === "newForEmployee"} types={mine?.leaveTypes ?? null} send={send} onClose={() => setOpen(null)} />}
    {open?.action === "edit" && <RequestForm request={open.request} types={mine?.leaveTypes.length ? mine.leaveTypes : null} send={send} onClose={() => setOpen(null)} />}
    {open?.action === "cancel" && <CancelForm request={open.request} send={send} onClose={() => setOpen(null)} />}
    {open?.action === "return" && <ReturnForm request={open.request} send={send} onClose={() => setOpen(null)} />}
  </section>;
}

const pathOf = (request: LeaveRequest, action: string) => `/hr/leave/requests/${encodeURIComponent(request.id)}/${action}`;

export function LeaveDates({ request }: { request: LeaveRequest }) {
  const { t } = useI18n();
  const endHalf = request.actualEndDate ? request.actualEndHalf : request.endHalf;
  // ADR-132 dates in reading order (start first in RTL and LTR alike); the
  // half day is its own badge instead of a parenthetical inside the period.
  return <span className="leave-dates">
    <bdi>{formatCalendarDate(request.startDate)}</bdi>
    {request.startHalf && <span className="status-chip leave-half-badge">{t("leaveRequests.fromMidday")}</span>}
    <span aria-hidden="true">–</span>
    <bdi>{formatCalendarDate(request.actualEndDate ?? request.endDate)}</bdi>
    {endHalf && <span className="status-chip leave-half-badge">{t("leaveRequests.toMidday")}</span>}
    {request.actualEndDate && <small>{t("leaveRequests.returnedEarly", { date: formatCalendarDate(request.endDate) })}</small>}
  </span>;
}

function LeaveForm({ title, description, onClose, onSubmit, submitVariant, children }: {
  title: string; description: string; onClose: () => void; onSubmit: () => Promise<string | null>;
  submitVariant?: "primary" | "danger"; children: ReactNode;
}) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setError("");
    const failure = await onSubmit();
    if (alive.current) { setError(failure ?? ""); setSaving(false); }
  }
  return <Modal title={title} description={description} onClose={onClose}>
    <form className="document-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <fieldset disabled={saving} className="form-grid"><legend className="sr-only">{title}</legend>{children}</fieldset>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("leaveRequests.close")}</Button><Button type="submit" variant={submitVariant} disabled={saving}>{title}</Button></div>
    </form>
  </Modal>;
}

/** Self-service gets its types from /hr/leave/my; HR staff without an employee record read them from the type list. */
function useLeaveTypes(known: HrLeaveType[] | null) {
  const [types, setTypes] = useState<HrLeaveType[]>([]);
  const missing = !known?.length;
  useEffect(() => {
    if (!missing) return;
    const controller = new AbortController();
    void api<{ data: HrLeaveType[] }>("/hr/leave/types?active=true", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setTypes(result.data); }).catch(() => undefined);
    return () => controller.abort();
  }, [missing]);
  return known?.length ? known : types;
}

function RequestForm({ request, pickEmployee = false, types: known, send, onClose }: {
  request?: LeaveRequest; pickEmployee?: boolean; types: HrLeaveType[] | null; send: Send; onClose: () => void;
}) {
  const { t } = useI18n();
  const types = useLeaveTypes(known);
  const [leaveTypeId, setType] = useState(request?.leaveType.id ?? "");
  const [startDate, setStart] = useState(request?.startDate ?? "");
  const [endDate, setEnd] = useState(request?.endDate ?? "");
  const [startHalf, setStartHalf] = useState(request?.startHalf ?? false);
  const [endHalf, setEndHalf] = useState(request?.endHalf ?? false);
  const [reason, setReason] = useState(request?.reason ?? "");
  const [employeeId, setEmployeeId] = useState("");
  const halfAllowed = types.find((type) => type.id === leaveTypeId)?.allowHalfDay ?? false;
  const body = { leaveTypeId, startDate, endDate, startHalf: halfAllowed && startHalf, endHalf: halfAllowed && endHalf, reason: reason.trim() || null };
  return <LeaveForm title={t(request ? "leaveRequests.action.edit" : pickEmployee ? "leaveRequests.newForEmployee" : "leaveRequests.new")} description={t("leaveRequests.newHint")} onClose={onClose}
    onSubmit={() => send(request ? { path: `/hr/leave/requests/${encodeURIComponent(request.id)}`, method: "PATCH", body: { ...body, version: request.version } }
      : { path: "/hr/leave/requests", body: pickEmployee ? { ...body, employeeId } : body })}>
    {pickEmployee && <EmployeeField value={employeeId} onChange={setEmployeeId} />}
    <label className="full"><span>{t("leaveRequests.type")}</span><select required value={leaveTypeId} onChange={(event) => setType(event.target.value)}>
      <option value="">{t("leaveRequests.choose")}</option>
      {types.map((type) => <option key={type.id} value={type.id}>{localizedReferenceName(type)}</option>)}
    </select></label>
    <label><span>{t("leaveRequests.startDate")}</span><input type="date" required value={startDate} onChange={(event) => { setStart(event.target.value); if (!endDate || endDate < event.target.value) setEnd(event.target.value); }} /></label>
    <label><span>{t("leaveRequests.endDate")}</span><input type="date" required min={startDate || undefined} value={endDate} onChange={(event) => setEnd(event.target.value)} /></label>
    {halfAllowed && <>
      <label className="checkbox-field"><input type="checkbox" checked={startHalf} onChange={(event) => setStartHalf(event.target.checked)} /><span>{t("leaveRequests.startHalf")}</span></label>
      <label className="checkbox-field"><input type="checkbox" checked={endHalf} onChange={(event) => setEndHalf(event.target.checked)} /><span>{t("leaveRequests.endHalf")}</span></label>
    </>}
    <label className="full"><span>{t("leaveRequests.optionalReason")}</span><input maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
  </LeaveForm>;
}

function EmployeeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [employees, setEmployees] = useState<Employee[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: "1", pageSize: "50", ...(search.trim() ? { search: search.trim() } : {}) });
    const timer = setTimeout(() => {
      void api<ListResponse<Employee>>(`/hr/employees?${query}`, { signal: controller.signal })
        .then((list) => { if (!controller.signal.aborted) setEmployees(list.data.filter((row) => row.status !== "TERMINATED")); }).catch(() => undefined);
    }, search ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search]);
  return <>
    <label><span>{t("leaveRequests.searchEmployee")}</span><input value={search} maxLength={160} onChange={(event) => { setSearch(event.target.value); onChange(""); }} /></label>
    <label><span>{t("leaveRequests.employee")}</span><select required value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t("leaveRequests.choose")}</option>
      {employees.map((row) => <option key={row.id} value={row.id}>{row.employeeNumber} — {localizedReferenceName(row)}</option>)}
    </select></label>
  </>;
}

type RowForm = { request: LeaveRequest; send: Send; onClose: () => void };

function CancelForm({ request, send, onClose }: RowForm) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  return <LeaveForm title={t("leaveRequests.action.cancel")} description={t("leaveRequests.cancelHint")} onClose={onClose} submitVariant="danger"
    onSubmit={() => send({ path: pathOf(request, "cancel"), body: { version: request.version, reason: reason.trim() } })}>
    <ReasonField value={reason} onChange={setReason} />
  </LeaveForm>;
}

function ReturnForm({ request, send, onClose }: RowForm) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [lastLeaveDate, setLast] = useState("");
  const [lastHalf, setHalf] = useState(false);
  return <LeaveForm title={t("leaveRequests.action.return")} description={t("leaveRequests.returnHint")} onClose={onClose}
    onSubmit={() => send({ path: pathOf(request, "return"), body: { version: request.version, lastLeaveDate, lastHalf, reason: reason.trim() } })}>
    <label><span>{t("leaveRequests.lastLeaveDate")}</span><input type="date" required min={request.startDate} max={request.endDate} value={lastLeaveDate} onChange={(event) => setLast(event.target.value)} /></label>
    <label className="checkbox-field"><input type="checkbox" checked={lastHalf} onChange={(event) => setHalf(event.target.checked)} /><span>{t("leaveRequests.endHalf")}</span></label>
    <ReasonField value={reason} onChange={setReason} />
  </LeaveForm>;
}

function ReasonField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  return <label className="full"><span>{t("leaveRequests.reason")}</span><input required minLength={3} maxLength={500} value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

/** What a checker needs to know in the shared approvals inbox. */
export function LeaveApprovalSummary({ requestId }: { requestId: string }) {
  const { formatNumber, t } = useI18n();
  const [request, setRequest] = useState<LeaveRequest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ request: LeaveRequest }>(`/hr/leave/requests/${encodeURIComponent(requestId)}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setRequest(result.request); }).catch(() => undefined);
    return () => controller.abort();
  }, [requestId]);
  if (!request) return null;
  return <small>{localizedReferenceName(request.employee)} · {localizedReferenceName(request.leaveType)} · <LeaveDates request={request} /> · {t("leaveRequests.dayCount", { days: formatNumber(request.days) })}</small>;
}
