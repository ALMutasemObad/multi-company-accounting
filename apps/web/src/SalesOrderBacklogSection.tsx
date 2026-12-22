import { useEffect, useState } from "react";
import { api, downloadFile } from "./api";
import { branchLabel, useActiveBranches } from "./BranchesPanel";
import { formatMoney } from "./domain";
import { localizedCopyFor, localizedReferenceName, useI18n } from "./i18n";
import { salesOrderBacklogCopy } from "./i18n/locales/sales-order-backlog";
import { ReferenceCombobox } from "./ReferenceCombobox";
import type { Customer } from "./types";
import { Button, EmptyState, Spinner } from "./ui";

type Notice = (message: string, tone?: "error") => void;
export type SalesOrderBacklogRow = {
  orderId: string; orderCode: string | null; quotationCode: string;
  customerId: string; customerName: string;
  branch: { id: string; code: string; nameAr: string; nameEn: string | null } | null;
  quotationDate: string;
  currency: { id: string; code: string };
  lineNumber: number; description: string;
  orderedQuantity: string; deliveredQuantity: string; invoicedQuantity: string;
  remainingDeliveryQuantity: string; remainingInvoiceQuantity: string;
  unitPrice: string; netAmount: string;
  remainingDeliveryValue: string; remainingValue: string;
};
export type SalesOrderBacklog = {
  asOf: string | null;
  rows: SalesOrderBacklogRow[];
  totalsByCurrency: Array<{ currencyCode: string; orderCount: number; lineCount: number; remainingDeliveryValue: string; remainingValue: string }>;
};

export function useSalesOrderBacklogCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(salesOrderBacklogCopy, locale, "ar");
}

/** The report's query for the chosen filters; empty filters stay out. */
export function salesOrderBacklogQuery(filters: { asOf?: string; customerId?: string; branchId?: string }) {
  const query = new URLSearchParams();
  if (filters.asOf) query.set("asOf", filters.asOf);
  if (filters.customerId) query.set("customerId", filters.customerId);
  if (filters.branchId) query.set("branchId", filters.branchId);
  return query.toString();
}

/** The download path for the backlog export, with the same filters as the screen. */
export function salesOrderBacklogExportPath(format: "csv" | "xlsx" | "pdf", filters: { asOf?: string; customerId?: string; branchId?: string }) {
  const query = salesOrderBacklogQuery(filters);
  return `/reports/sales-order-backlog/export/${format}${query ? `?${query}` : ""}`;
}

// ADR-083: open sales-order lines, what remains to deliver and to invoice.
export function SalesOrderBacklogSection({ notify }: { notify: Notice }) {
  const copy = useSalesOrderBacklogCopy();
  const branches = useActiveBranches();
  const [asOf, setAsOf] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [report, setReport] = useState<SalesOrderBacklog | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState("");

  const filters = { asOf, customerId, branchId };
  const query = salesOrderBacklogQuery(filters);
  // Loading until the answer for the current filters arrives, so the effect
  // sets no state before its request.
  const loading = loadedQuery !== query;
  useEffect(() => {
    let active = true;
    api<SalesOrderBacklog>(`/reports/sales-order-backlog${query ? `?${query}` : ""}`)
      .then((value) => { if (active) { setReport(value); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoadedQuery(query); });
    return () => { active = false; };
  }, [query, copy.loadError]);
  const rows = report?.rows ?? [];
  const totals = report?.totalsByCurrency ?? [];

  const download = async (format: "csv" | "xlsx" | "pdf") => {
    try {
      await downloadFile(salesOrderBacklogExportPath(format, filters), `sales-order-backlog.${format}`);
      notify(copy.downloaded);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };

  return <section aria-labelledby="sales-order-backlog">
    <div className="subsection-heading"><div><h3 id="sales-order-backlog">{copy.title}</h3><p>{copy.description}</p></div>
      <div>
        <Button variant="secondary" icon="document" onClick={() => void download("csv")} disabled={loading || !report}>{copy.exportCsv}</Button>
        <Button variant="secondary" icon="document" onClick={() => void download("xlsx")} disabled={loading || !report}>{copy.exportXlsx}</Button>
        <Button variant="secondary" icon="document" onClick={() => void download("pdf")} disabled={loading || !report}>{copy.exportPdf}</Button>
      </div></div>
    <div className="toolbar treasury-filters">
      <label><span>{copy.asOf}</span><input type="date" dir="ltr" aria-label={copy.asOf} value={asOf} onChange={(event) => setAsOf(event.target.value)} /></label>
      <label><span>{copy.customer}</span><ReferenceCombobox<Customer> endpoint="/customers?active=true" value={customerId}
        onChange={(customer) => setCustomerId(customer?.id ?? "")}
        optionLabel={(customer) => `${customer.code} — ${localizedReferenceName(customer)}`}
        placeholder={copy.allCustomers} searchLabel={copy.customer} optionalLabel={copy.allCustomers} /></label>
      {branches.length > 1 && <label><span>{copy.branch}</span><select aria-label={copy.branch} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
        <option value="">{copy.allBranches}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select></label>}
    </div>
    {error ? <div className="form-error" role="alert">{error}</div>
      : loading ? <Spinner label={copy.loading} />
      : report && <>
        {totals.length > 0 && <div className="metric-grid statement-metrics">
          {totals.map((total) => <article className="metric-card" key={total.currencyCode}>
            <span>{copy.remainingValue} — {total.currencyCode}</span>
            <strong dir="ltr">{formatMoney(total.remainingValue)}</strong>
            <small>{copy.remainingDeliveryValue}: <span dir="ltr">{formatMoney(total.remainingDeliveryValue)}</span> · {total.orderCount} {copy.orders} / {total.lineCount} {copy.lines}</small>
          </article>)}
        </div>}
        {!rows.length ? <EmptyState title={copy.empty} description={copy.description} />
          : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={copy.title}>
            <table className="data-table">
              <thead><tr><th>{copy.order}</th><th>{copy.customer}</th><th>{copy.branch}</th><th>{copy.date}</th><th>{copy.line}</th><th>{copy.descriptionColumn}</th><th>{copy.currency}</th><th>{copy.ordered}</th><th>{copy.delivered}</th><th>{copy.invoiced}</th><th>{copy.remainingDelivery}</th><th>{copy.remainingInvoice}</th><th>{copy.unitPrice}</th><th>{copy.netAmount}</th><th>{copy.remainingDeliveryValue}</th><th>{copy.remainingValue}</th></tr></thead>
              <tbody>{rows.map((row) => <tr key={`${row.orderId}-${row.lineNumber}`}>
                <td><bdi>{row.orderCode ?? row.quotationCode}</bdi></td>
                <td>{row.customerName}</td>
                <td>{row.branch ? branchLabel({ ...row.branch, isHeadOffice: false }) : ""}</td>
                <td><bdi>{row.quotationDate}</bdi></td>
                <td>{row.lineNumber}</td>
                <td>{row.description}</td>
                <td>{row.currency.code}</td>
                <td><bdi>{row.orderedQuantity}</bdi></td>
                <td><bdi>{row.deliveredQuantity}</bdi></td>
                <td><bdi>{row.invoicedQuantity}</bdi></td>
                <td><bdi>{row.remainingDeliveryQuantity}</bdi></td>
                <td><bdi>{row.remainingInvoiceQuantity}</bdi></td>
                <td><bdi>{formatMoney(row.unitPrice)}</bdi></td>
                <td><bdi>{formatMoney(row.netAmount)}</bdi></td>
                <td><bdi>{formatMoney(row.remainingDeliveryValue)}</bdi></td>
                <td><bdi>{formatMoney(row.remainingValue)}</bdi></td>
              </tr>)}</tbody>
              <tfoot>{totals.map((total) => <tr key={total.currencyCode}>
                <td colSpan={14}><strong>{copy.total} ({total.currencyCode})</strong></td>
                <td><bdi>{formatMoney(total.remainingDeliveryValue)}</bdi></td>
                <td><bdi>{formatMoney(total.remainingValue)}</bdi></td>
              </tr>)}</tfoot>
            </table>
          </div>}
      </>}
  </section>;
}
