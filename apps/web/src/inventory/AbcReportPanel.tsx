import { useEffect, useState } from "react";
import { api, ApiError, downloadFile } from "../api";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { inventoryAbcReportCopy } from "../i18n/locales/inventory-abc-report";
import type { ListResponse, Warehouse } from "../types";
import { Button, EmptyState, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type ItemReference = {
  id: string; code: string; primaryBarcode: string | null;
  nameAr: string; nameEn: string | null;
  unitOfMeasure: { id: string; code: string; nameAr: string; nameEn: string | null; decimalPlaces: number };
};
type Row = {
  rank: number; inventoryItem: ItemReference;
  outboundQuantity: string; outboundValue: string;
  sharePercent: string; cumulativePercent: string;
  classification: "A" | "B" | "C";
};
type Report = {
  from: string; to: string; aPercent: number; bPercent: number; generatedAt: string;
  rows: Row[]; noMovement: ItemReference[];
  totals: {
    totalOutboundValue: string;
    byClassification: Array<{ classification: "A" | "B" | "C"; itemCount: number; outboundValue: string }>;
  };
};

// ADR-104: the report follows the movements view permission.
export function inventoryAbcReportAccess(permissionSet: ReadonlySet<string>) {
  return { canView: permissionSet.has("inventory_movements.view") };
}

/** The report's query for the chosen filters; empty filters stay out. */
export function abcReportQuery(filters: {
  from: string; to: string; warehouseId?: string; aPercent?: number; bPercent?: number;
}) {
  const query = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.warehouseId) query.set("warehouseId", filters.warehouseId);
  if (filters.aPercent !== undefined) query.set("aPercent", String(filters.aPercent));
  if (filters.bPercent !== undefined) query.set("bPercent", String(filters.bPercent));
  return query.toString();
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export function AbcReportPanel({ notify }: { notify: Notice }) {
  const { locale } = useI18n();
  const copy = localizedCopyFor(inventoryAbcReportCopy, locale, "ar");
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 364 * 86_400_000)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [warehouseId, setWarehouseId] = useState("");
  const [aPercent, setAPercent] = useState(80);
  const [bPercent, setBPercent] = useState(95);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const filters = { from, to, warehouseId, aPercent, bPercent };
  useEffect(() => {
    let active = true;
    api<ListResponse<Warehouse>>("/warehouses?page=1&pageSize=100&active=true")
      .then((result) => { if (active) setWarehouses(result.data); })
      .catch(() => { if (active) setWarehouses([]); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!from || !to || from > to || !(aPercent > 0 && aPercent < bPercent && bPercent <= 100)) return;
    let active = true;
    api<Report>(`/reports/inventory-abc?${abcReportQuery({ from, to, warehouseId, aPercent, bPercent })}`)
      .then((value) => { if (active) { setReport(value); setError(""); } })
      .catch((cause: unknown) => {
        if (!active) return;
        const reason = cause instanceof ApiError ? cause.reason : undefined;
        setError(reason && reason in copy ? copy[reason as keyof typeof copy] : cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [from, to, warehouseId, aPercent, bPercent, copy]);

  const filter = (apply: () => void) => { apply(); setLoading(true); };
  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const quantity = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });
  const download = async () => {
    try {
      await downloadFile(`/reports/inventory-abc.xlsx?${abcReportQuery(filters)}`, `inventory-abc-${from}-${to}.xlsx`);
      notify(copy.downloaded);
    } catch (cause) {
      const reason = cause instanceof ApiError ? cause.reason : undefined;
      notify(reason && reason in copy ? copy[reason as keyof typeof copy] : cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };

  return <>
    <div className="subsection-heading"><div><h2>{copy.title}</h2><p>{copy.description}</p></div>
      <Button variant="secondary" icon="document" onClick={() => void download()} disabled={loading || !report}>{copy.download}</Button></div>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <label><span>{copy.from}</span><input type="date" dir="ltr" aria-label={copy.from} value={from} onChange={(event) => filter(() => setFrom(event.target.value))} /></label>
      <label><span>{copy.to}</span><input type="date" dir="ltr" aria-label={copy.to} value={to} onChange={(event) => filter(() => setTo(event.target.value))} /></label>
      <select aria-label={copy.warehouse} value={warehouseId} onChange={(event) => filter(() => setWarehouseId(event.target.value))}><option value="">{copy.allWarehouses}</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>)}</select>
      <label><span>{copy.aPercent}</span><input type="number" dir="ltr" min={1} max={99} aria-label={copy.aPercent} value={aPercent} onChange={(event) => filter(() => setAPercent(Number(event.target.value)))} /></label>
      <label><span>{copy.bPercent}</span><input type="number" dir="ltr" min={2} max={100} aria-label={copy.bPercent} value={bPercent} onChange={(event) => filter(() => setBPercent(Number(event.target.value)))} /></label>
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : report && <>
      <div className="metric-grid statement-metrics">
        {report.totals.byClassification.map((entry) => (
          <article key={entry.classification} className="metric-card">
            <span>{copy.classification} {entry.classification}</span>
            <strong dir="ltr">{money(entry.outboundValue)}</strong>
            <small>{copy.items}: {entry.itemCount.toLocaleString(activeIntlLocale())}</small>
          </article>
        ))}
        <article className="metric-card neutral"><span>{copy.total}</span><strong dir="ltr">{money(report.totals.totalOutboundValue)}</strong><small>{copy.noMovement}: {report.noMovement.length.toLocaleString(activeIntlLocale())}</small></article>
      </div>
      {!report.rows.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr><th>{copy.rank}</th><th>{copy.code}</th><th>{copy.item}</th><th>{copy.unit}</th><th>{copy.outboundQuantity}</th><th>{copy.outboundValue}</th><th>{copy.sharePercent}</th><th>{copy.cumulativePercent}</th><th>{copy.classification}</th></tr></thead>
          <tbody>{report.rows.map((row) => <tr key={row.inventoryItem.id}>
            <td dir="ltr">{row.rank}</td>
            <td><strong dir="ltr">{row.inventoryItem.code}</strong></td>
            <td><strong>{localizedReferenceName(row.inventoryItem)}</strong></td>
            <td>{localizedReferenceName(row.inventoryItem.unitOfMeasure)}</td>
            <td dir="ltr">{quantity(row.outboundQuantity)}</td>
            <td dir="ltr">{money(row.outboundValue)}</td>
            <td dir="ltr">{money(row.sharePercent)}</td>
            <td dir="ltr">{money(row.cumulativePercent)}</td>
            <td><span className="status-chip active">{row.classification}</span></td>
          </tr>)}</tbody>
        </table>
      </div>}
      {report.noMovement.length > 0 && <>
        <div className="subsection-heading"><div><h2>{copy.noMovement}</h2></div></div>
        <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.noMovement}>
          <table className="data-table">
            <thead><tr><th>{copy.code}</th><th>{copy.item}</th><th>{copy.unit}</th></tr></thead>
            <tbody>{report.noMovement.map((item) => <tr key={item.id}>
              <td><strong dir="ltr">{item.code}</strong></td>
              <td><strong>{localizedReferenceName(item)}</strong></td>
              <td>{localizedReferenceName(item.unitOfMeasure)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </>}
  </>;
}
