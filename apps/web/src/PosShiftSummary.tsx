import { useEffect, useState } from "react";
import { localizedReferenceName, useI18n } from "./i18n";
import type { PosRequest } from "./pos-scope-transport";
import { Button, Spinner } from "./ui";

type Reference = { id: string; code: string; nameAr: string; nameEn: string | null };
type Figures = { shiftsCount: number; salesCount: number; salesTotal: string; returnsCount: number; refundsTotal: string; netTotal: string; variance: string };
export type PosShiftSummaryResult = { from: string; to: string; total: Figures;
  data: Array<Figures & { branch: Reference | null; terminal: Reference | null; cashBankAccount: Reference }> };

function FigureCells({ row }: { row: Figures }) {
  return <><td>{row.shiftsCount}</td><td><bdi>{row.salesTotal}</bdi> ({row.salesCount})</td><td><bdi>{row.refundsTotal}</bdi> ({row.returnsCount})</td>
    <td><bdi dir="ltr">{row.netTotal}</bdi></td><td><bdi dir="ltr">{row.variance}</bdi></td></>;
}

export function PosShiftSummaryTable({ result }: { result: PosShiftSummaryResult }) {
  const { t } = useI18n();
  return <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
    <thead><tr><th>{t("posSummary.branch")}</th><th>{t("posTerminal.pick")}</th><th>{t("posTerminal.drawer")}</th><th>{t("posSummary.shifts")}</th>
      <th>{t("posShift.sales")}</th><th>{t("posShift.refunds")}</th><th>{t("posSummary.net")}</th><th>{t("posShift.variance")}</th></tr></thead>
    <tbody>{result.data.map((row) => <tr key={`${row.terminal?.id ?? ""}:${row.cashBankAccount.id}`}>
      <td>{row.branch ? localizedReferenceName(row.branch) : t("posSummary.shared")}</td><td>{row.terminal ? localizedReferenceName(row.terminal) : "—"}</td>
      <td>{localizedReferenceName(row.cashBankAccount)}</td><FigureCells row={row} /></tr>)}</tbody>
    <tfoot><tr><th colSpan={3} scope="row">{t("posSummary.total")}</th><FigureCells row={result.total} /></tr></tfoot>
  </table></div>;
}

// ADR-108: closed shifts of a period per branch and terminal. The server owns every figure.
export function PosShiftSummary({ request, today }: { request: PosRequest; today: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [reload, setReload] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; result: PosShiftSummaryResult | null; error: string } | null>(null);
  const key = `${from}:${to}:${reload}`;

  useEffect(() => {
    if (!expanded || !from || !to) return;
    const controller = new AbortController();
    request<PosShiftSummaryResult>(`/pos/shift-summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { signal: controller.signal, timeoutMs: 15_000 })
      .then((result) => { if (!controller.signal.aborted) setAnswer({ key, result, error: "" }); })
      .catch((cause) => { if (!controller.signal.aborted) setAnswer({ key, result: null, error: cause instanceof Error ? cause.message : t("pos.loadError") }); });
    return () => controller.abort();
  }, [request, expanded, from, to, key, t]);

  const current = answer?.key === key ? answer : null;
  return <details className="panel pos-shift-summary" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t("posSummary.title")}</summary>
    <p>{t("posSummary.description")}</p>
    <div className="pos-shift-summary-period">
      <label><span>{t("posSummary.from")}</span><input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
      <label><span>{t("posSummary.to")}</span><input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
    </div>
    {!expanded || !from || !to ? null : !current ? <Spinner label={t("common.loading")} />
      : !current.result ? <div role="alert"><p>{current.error}</p><Button type="button" variant="secondary" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>
      : current.result.data.length === 0 ? <p>{t("posSummary.empty")}</p>
      : <PosShiftSummaryTable result={current.result} />}
  </details>;
}
