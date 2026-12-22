import { useEffect, useState } from "react";
import { activeIntlLocale, useI18n } from "./i18n";
import type { PosRequest } from "./pos-scope-transport";
import type { PosShift } from "./PosShiftPanel";
import { PosShiftReport } from "./PosShiftReport";
import { Button, Pagination, Spinner } from "./ui";

type Page = { data: PosShift[]; meta: { page: number; totalPages: number; total: number } };

// ADR-105: closed shifts of one drawer, each with its frozen Z report.
export function PosShiftHistory({ request, cashBankAccountId, revision, onPrint }: {
  request: PosRequest; cashBankAccountId: string; revision: string; onPrint: (shift: PosShift) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Page | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [selectedId, setSelectedId] = useState("");

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    request<Page>(`/pos/shifts?status=CLOSED&cashBankAccountId=${encodeURIComponent(cashBankAccountId)}&page=${page}&pageSize=10`,
      { signal: controller.signal, timeoutMs: 10_000 })
      .then((value) => { if (!controller.signal.aborted) { setResult(value); setFailed(false); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [request, cashBankAccountId, expanded, page, revision, reload]);

  const selected = result?.data.find((row) => row.id === selectedId);
  return <details className="pos-shift-history" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t("posShift.history")}</summary>
    {failed ? <div role="alert"><p>{t("pos.loadError")}</p><Button type="button" variant="secondary" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>
      : !result ? <Spinner label={t("common.loading")} />
      : result.data.length === 0 ? <p>{t("posShift.historyEmpty")}</p>
      : <>
        <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
          <thead><tr><th>{t("posShift.closedAt")}</th><th>{t("posShift.openedBy")}</th><th>{t("posShift.expected")}</th><th>{t("posShift.counted")}</th><th>{t("posShift.variance")}</th><th>{t("posShift.zReport")}</th></tr></thead>
          <tbody>{result.data.map((row) => <tr key={row.id}>
            <td>{row.closedAt ? new Date(row.closedAt).toLocaleString(activeIntlLocale()) : ""}</td><td>{row.openedBy.displayName}</td>
            <td><bdi>{row.expectedCash}</bdi></td><td><bdi>{row.countedCash}</bdi></td><td><bdi dir="ltr">{row.variance}</bdi></td>
            <td><Button type="button" variant="secondary" aria-expanded={row.id === selectedId} onClick={() => setSelectedId(row.id === selectedId ? "" : row.id)}>{t("posShift.view")}</Button></td>
          </tr>)}</tbody>
        </table></div>
        <Pagination page={page} totalPages={result.meta.totalPages} total={result.meta.total} onChange={(next) => { setSelectedId(""); setPage(next); }} />
        {selected && <section aria-label={t("posShift.zReport")}><PosShiftReport shift={selected} />
          <div className="form-actions"><Button type="button" variant="secondary" onClick={() => onPrint(selected)}>{t("posShift.print")}</Button></div></section>}
      </>}
  </details>;
}
