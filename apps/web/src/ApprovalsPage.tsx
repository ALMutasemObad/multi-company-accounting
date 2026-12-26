import { useCallback, useEffect, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { Can, useAuthorization } from "./authorization-context";
import { canUseControlAction, controlActionPermissionPolicies } from "./control-action-permission-policies";
import { activeIntlLocale, translate as t } from "./i18n";
import { LeaveApprovalSummary } from "./LeaveRequestsPage";
import type { ApprovalRequest, ListResponse } from "./types";
import { Button, EmptyState, PageHeader, Pagination, Spinner } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type ApprovalStatus = ApprovalRequest["status"] | "";
type ApprovalCounts = { counts: Record<ApprovalRequest["status"], number>; total: number };

const approvalStatuses = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;

// A counts response that does not carry the ADR-134 shape (for example a
// generic list payload from a stale mock or proxy) must be treated like a
// failed fetch: no badges, but the tabs and list keep working.
function isApprovalCounts(value: unknown): value is ApprovalCounts {
  if (!value || typeof value !== "object") return false;
  const { counts, total } = value as { counts?: unknown; total?: unknown };
  if (!counts || typeof counts !== "object" || typeof total !== "number" || !Number.isFinite(total)) return false;
  return approvalStatuses.every((status) => {
    const count = (counts as Record<string, unknown>)[status];
    return typeof count === "number" && Number.isFinite(count);
  });
}

export function ApprovalsPage({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<ApprovalStatus>("PENDING");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [counts, setCounts] = useState<ApprovalCounts | null>(null);

  // ADR-134: badges are decoration on the tabs; a failed counts fetch leaves
  // the tabs working without badges instead of covering the list with an error.
  const loadCounts = useCallback(async () => {
    try {
      const result = await api<unknown>("/approval-requests/counts");
      setCounts(isApprovalCounts(result) ? result : null);
    } catch {
      setCounts(null);
    }
  }, []);

  const load = useCallback(async () => {
    void loadCounts();
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), pageSize: "20" });
      if (status) query.set("status", status);
      const result = await api<ListResponse<ApprovalRequest>>(`/approval-requests?${query}`);
      setRequests(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("approvals.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, status, loadCounts]);

  useEffect(() => { void load(); }, [load]);

  async function decide(request: ApprovalRequest, decision: "approve" | "reject") {
    if (request.subjectType === "PAYROLL_RUN") return;
    if (!canUseControlAction(permissionSet, "approvalsDecide")) return;
    let reason: string | undefined;
    if (decision === "approve") {
      const answer = await askAction({
        title: t("peopleAdminAction.approve.title"),
        message: t("approvals.approveConfirm"),
        confirmLabel: t("peopleAdminAction.approve.confirm"),
      });
      if (!answer) return;
    } else {
      const answer = await askAction({
        title: t("peopleAdminAction.reject.title"),
        message: t("peopleAdminAction.reject.message"),
        confirmLabel: t("peopleAdminAction.reject.confirm"),
        danger: true,
        reason: { label: t("actionDialog.reason"), minLength: 10 },
      });
      if (!answer) return;
      reason = answer.reason;
    }
    setWorking(request.id);
    try {
      await api(`/approval-requests/${request.id}/${decision}`, {
        method: "POST",
        idempotencyKey: idempotencyKey(`approval-${decision}`, request.id),
        body: JSON.stringify({ version: request.version, ...(reason ? { reason } : {}) }),
      });
      notify(t(decision === "approve" ? "approvals.approveSuccess" : "approvals.rejectSuccess"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("approvals.actionError"), "error");
      await load();
    } finally {
      setWorking("");
    }
  }

  return <section className="workspace-page">
    <PageHeader kicker={t("approvals.kicker")} title={t("approvals.title")} description={t("approvals.description")} />
    <div className="section-tabs approvals-tabs" role="tablist" aria-label={t("approvals.statusFilter")}>
      {(["PENDING", "APPROVED", "REJECTED", "CANCELLED", ""] as ApprovalStatus[]).map((value) => {
        const label = t(`approvals.status.${value || "ALL"}`);
        const count = counts ? (value ? counts.counts[value] : counts.total) : null;
        return <button key={value || "ALL"} type="button" role="tab" aria-selected={status === value} aria-label={count === null ? undefined : t("approvals.statusWithCount", { label, count })} className={status === value ? "active" : ""} onClick={() => { setStatus(value); setPage(1); }}>{label}{count === null ? null : <span className="approvals-tab-count" aria-hidden="true">{count}</span>}</button>;
      })}
    </div>
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void load()}>{t("common.retry")}</Button></div>
      : loading ? <Spinner label={t("approvals.loading")} />
      : requests.length === 0 ? <EmptyState title={t("approvals.emptyTitle")} description={t("approvals.emptyDescription")} />
      : <>
        <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
          <table className="data-table approvals-table">
            <thead><tr><th>{t("approvals.subject")}</th><th>{t("approvals.requestedBy")}</th><th>{t("approvals.requestedAt")}</th><th>{t("approvals.statusLabel")}</th><th>{t("approvals.decision")}</th><th>{t("approvals.actions")}</th></tr></thead>
            <tbody>{requests.map((request) => <tr key={request.id}>
              <td><strong>{request.subjectType === "PAYROLL_RUN" ? t("payroll.title") : t(`approvals.subject.${request.subjectType}`)}</strong>{request.subjectType === "LEAVE_REQUEST" && permissionSet.has("hr.leave.view")
                ? <LeaveApprovalSummary requestId={request.subjectId} /> : <small className="approval-reference">{request.subjectId}</small>}</td>
              <td>{request.requestedBy.displayName}<small>{request.makerCheckerRequired ? t("approvals.separationRequired") : ""}</small></td>
              <td>{new Date(request.createdAt).toLocaleString(activeIntlLocale())}</td>
              <td><span className={`status-chip ${request.status.toLowerCase()}`}>{t(`approvals.status.${request.status}`)}</span></td>
              <td>{request.decision ? <><strong>{request.decision.actor.displayName}</strong><small>{request.decision.reason ?? t("approvals.noReason")}</small></> : <span>{t("approvals.pendingDecision")}</span>}</td>
              <td className="row-actions">{request.subjectType === "PAYROLL_RUN" ? (permissionSet.has("payroll.view") ? <a href="#payroll">{t("payroll.open")}</a> : <span>—</span>) : request.status === "PENDING" ? <Can policy={controlActionPermissionPolicies.approvalsDecide}><>
                <Button disabled={working === request.id} onClick={() => void decide(request, "approve")}>{t("approvals.approve")}</Button>
                <Button variant="danger" disabled={working === request.id} onClick={() => void decide(request, "reject")}>{t("approvals.reject")}</Button>
              </></Can> : <span>—</span>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <Pagination {...meta} page={page} onChange={setPage} />
      </>}
    {actionDialog}
  </section>;
}
