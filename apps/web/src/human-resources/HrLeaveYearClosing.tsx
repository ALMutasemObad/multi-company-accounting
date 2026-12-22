import { useEffect, useState } from "react";
import { api, idempotencyKey } from "../api";
import { localizedReferenceName, useI18n } from "../i18n";
import type { HrLeaveCopyKey } from "../i18n/locales/hr-leave";
import type { HrLeaveYearClosingPreview, HrLeaveYearClosingResult } from "../types";
import { Button, Modal, Pagination, Spinner, TableRegion } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;

/** ADR-050 year closing: shows what each employee keeps and loses before HR confirms. */
export function HrLeaveYearClosing({ leaveYear, copy, notify, onClose, onClosed }: {
  leaveYear: number; copy: Record<HrLeaveCopyKey, string>; notify: Notice; onClose: () => void; onClosed: () => void;
}) {
  const { formatNumber } = useI18n();
  const [preview, setPreview] = useState<HrLeaveYearClosingPreview | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState<number | null>(null);
  const working = remaining !== null;

  useEffect(() => {
    const controller = new AbortController();
    void api<HrLeaveYearClosingPreview>(`/hr/leave/year-closings?leaveYear=${leaveYear}&page=${page}&pageSize=25`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setPreview(result); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : copy["hrLeave.loadError"]); });
    return () => controller.abort();
  }, [copy, leaveYear, page]);

  async function close(total: number) {
    setError(""); setRemaining(total);
    try {
      // Each command closes a limited batch. Repeating one after a lost answer is safe: closed balances are zero.
      for (let left = total; left > 0;) {
        const result = await api<HrLeaveYearClosingResult>("/hr/leave/year-closings", {
          method: "POST", idempotencyKey: idempotencyKey("hr-leave-year", crypto.randomUUID()), body: JSON.stringify({ leaveYear }),
        });
        left = result.closedBalances > 0 ? result.remainingBalances : 0;
        setRemaining(left);
      }
      notify(copy["hrLeave.close.done"]);
      onClosed();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy["hrLeave.close.error"]);
      setRemaining(null);
    }
  }

  const blocked = !preview ? null
    : !preview.ended ? copy["hrLeave.close.notEnded"]
      : preview.pendingRequests > 0 ? copy["hrLeave.close.pending"]
        : preview.meta.total === 0 ? copy["hrLeave.close.nothing"] : null;
  return <Modal title={`${copy["hrLeave.close"]} ${leaveYear}`} description={copy["hrLeave.close.description"]} onClose={() => { if (!working) onClose(); }} wide>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!preview ? !error && <Spinner label={copy["hrLeave.loading"]} /> : <>
      {blocked && <p role="note">{blocked}{preview.ended && preview.pendingRequests > 0 && ` (${formatNumber(preview.pendingRequests)})`}</p>}
      {preview.data.length > 0 && <>
        <TableRegion label={copy["hrLeave.balances"]}><table className="data-table">
          <thead><tr>{(["employee", "leaveType", "close.remaining", "close.carry", "close.expiry"] as const).map((column) => <th scope="col" key={column}>{copy[`hrLeave.${column}`]}</th>)}</tr></thead>
          <tbody>{preview.data.map((row) => <tr key={row.balanceId}>
            <th scope="row">{row.employee.employeeNumber} — {localizedReferenceName(row.employee)}</th>
            <td>{localizedReferenceName(row.leaveType)}</td>
            <td>{formatNumber(row.remainingDays)}</td><td>{formatNumber(row.carryDays)}</td><td>{formatNumber(row.expiryDays)}</td>
          </tr>)}</tbody>
        </table></TableRegion>
        <Pagination page={preview.meta.page} totalPages={preview.meta.totalPages} total={preview.meta.total} onChange={setPage} />
      </>}
      {working && <p role="status">{copy["hrLeave.close.working"]} {formatNumber(remaining)}</p>}
      <div className="form-actions">
        <Button variant="ghost" disabled={working} onClick={onClose}>{copy["hrLeave.cancel"]}</Button>
        {!blocked && <Button disabled={working} onClick={() => void close(preview.meta.total)}>{copy["hrLeave.close.confirm"]}</Button>}
      </div>
    </>}
  </Modal>;
}
