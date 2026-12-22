import { useEffect, useState } from "react";
import { api, downloadFile } from "./api";
import { branchLabel, useActiveBranches } from "./BranchesPanel";
import { formatMoney } from "./domain";
import { localizedCopyFor, localizedReferenceName, useI18n } from "./i18n";
import { purchaseOrderBacklogCopy } from "./i18n/locales/purchase-order-backlog";
import { ReferenceCombobox } from "./ReferenceCombobox";
import type { Supplier } from "./types";
import { Button, EmptyState, Spinner } from "./ui";

type Notice = (message: string, tone?: "error") => void;
export type PurchaseOrderBacklogRow = {
  orderId: string; code: string;
  supplierId: string; supplierName: string;
  branch: { id: string; code: string; nameAr: string; nameEn: string | null } | null;
  orderDate: string; expectedDate: string | null;
  currency: { id: string; code: string };
  lineNumber: number; description: string;
  orderedQuantity: string; receivedQuantity: string; invoicedQuantity: string;
  remainingReceiptQuantity: string; remainingInvoiceQuantity: string;
  unitPrice: string; netAmount: string;
  remainingReceiptValue: string; remainingValue: string;
};
export type PurchaseOrderBacklog = {
  asOf: string | null;
  rows: PurchaseOrderBacklogRow[];
  totalsByCurrency: Array<{ currencyCode: string; orderCount: number; lineCount: number; remainingReceiptValue: string; remainingValue: string }>;
};

export function usePurchaseOrderBacklogCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(purchaseOrderBacklogCopy, locale, "ar");
}

/** The report's query for the chosen filters; empty filters stay out. */
export function purchaseOrderBacklogQuery(filters: { asOf?: string; supplierId?: string; branchId?: string }) {
  const query = new URLSearchParams();
  if (filters.asOf) query.set("asOf", filters.asOf);
  if (filters.supplierId) query.set("supplierId", filters.supplierId);
  if (filters.branchId) query.set("branchId", filters.branchId);
  return query.toString();
}

/** The download path for the backlog export, with the same filters as the screen. */
export function purchaseOrderBacklogExportPath(format: "csv" | "xlsx" | "pdf", filters: { asOf?: string; supplierId?: string; branchId?: string }) {
  const query = purchaseOrderBacklogQuery(filters);
  return `/reports/purchase-order-backlog/export/${format}${query ? `?${query}` : ""}`;
}

// ADR-084: open purchase-order lines, what remains to receive and to invoice.
export function PurchaseOrderBacklogSection({ notify }: { notify: Notice }) {
  const copy = usePurchaseOrderBacklogCopy();
  const branches = useActiveBranches();
  const [asOf, setAsOf] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [report, setReport] = useState<PurchaseOrderBacklog | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState("");

  const filters = { asOf, supplierId, branchId };
  const query = purchaseOrderBacklogQuery({ asOf, supplierId, branchId });
  const loading = loadedQuery !== query;
  useEffect(() => {
    let active = true;
    api<PurchaseOrderBacklog>(`/reports/purchase-order-backlog${query ? `?${query}` : ""}`)
      .then((value) => { if (active) { setReport(value); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoadedQuery(query); });
    return () => { active = false; };
  }, [asOf, supplierId, branchId, copy.loadError, query]);
  // A partial answer (no rows or totals) shows as empty instead of failing.
  const rows = report?.rows ?? [];
  const totals = report?.totalsByCurrency ?? [];

  const download = async (format: "csv" | "xlsx" | "pdf") => {
    try {
      await downloadFile(purchaseOrderBacklogExportPath(format, filters), `purchase-order-backlog.${format}`);
      notify(copy.downloaded);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };

  return <section aria-labelledby="purchase-order-backlog">
    <div className="subsection-heading"><div><h3 id="purchase-order-backlog">{copy.title}</h3><p>{copy.description}</p></div>
      <div>
        <Button variant="secondary" icon="document" onClick={() => void download("csv")} disabled={loading || !report}>{copy.exportCsv}</Button>
        <Button variant="secondary" icon="document" onClick={() => void download("xlsx")} disabled={loading || !report}>{copy.exportXlsx}</Button>
        <Button variant="secondary" icon="document" onClick={() => void download("pdf")} disabled={loading || !report}>{copy.exportPdf}</Button>
      </div></div>
    <div className="toolbar treasury-filters">
      <label><span>{copy.asOf}</span><input type="date" dir="ltr" aria-label={copy.asOf} value={asOf} onChange={(event) => setAsOf(event.target.value)} /></label>
      <label><span>{copy.supplier}</span><ReferenceCombobox<Supplier> endpoint="/suppliers?active=true" value={supplierId}
        onChange={(supplier) => setSupplierId(supplier?.id ?? "")}
        optionLabel={(supplier) => `${supplier.code} — ${localizedReferenceName(supplier)}`}
        placeholder={copy.allSuppliers} searchLabel={copy.supplier} optionalLabel={copy.allSuppliers} /></label>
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
            <small>{copy.remainingReceiptValue}: <span dir="ltr">{formatMoney(total.remainingReceiptValue)}</span> · {total.orderCount} {copy.orders} / {total.lineCount} {copy.lines}</small>
          </article>)}
        </div>}
        {!rows.length ? <EmptyState title={copy.empty} description={copy.description} />
          : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={copy.title}>
            <table className="data-table">
              <thead><tr><th>{copy.order}</th><th>{copy.supplier}</th><th>{copy.branch}</th><th>{copy.date}</th><th>{copy.expectedDate}</th><th>{copy.line}</th><th>{copy.descriptionColumn}</th><th>{copy.currency}</th><th>{copy.ordered}</th><th>{copy.received}</th><th>{copy.invoiced}</th><th>{copy.remainingReceipt}</th><th>{copy.remainingInvoice}</th><th>{copy.unitPrice}</th><th>{copy.netAmount}</th><th>{copy.remainingReceiptValue}</th><th>{copy.remainingValue}</th></tr></thead>
              <tbody>{rows.map((row) => <tr key={`${row.orderId}-${row.lineNumber}`}>
                <td><bdi>{row.code}</bdi></td>
                <td>{row.supplierName}</td>
                <td>{row.branch ? branchLabel({ ...row.branch, isHeadOffice: false }) : ""}</td>
                <td><bdi>{row.orderDate}</bdi></td>
                <td><bdi>{row.expectedDate ?? ""}</bdi></td>
                <td>{row.lineNumber}</td>
                <td>{row.description}</td>
                <td>{row.currency.code}</td>
                <td><bdi>{row.orderedQuantity}</bdi></td>
                <td><bdi>{row.receivedQuantity}</bdi></td>
                <td><bdi>{row.invoicedQuantity}</bdi></td>
                <td><bdi>{row.remainingReceiptQuantity}</bdi></td>
                <td><bdi>{row.remainingInvoiceQuantity}</bdi></td>
                <td><bdi>{formatMoney(row.unitPrice)}</bdi></td>
                <td><bdi>{formatMoney(row.netAmount)}</bdi></td>
                <td><bdi>{formatMoney(row.remainingReceiptValue)}</bdi></td>
                <td><bdi>{formatMoney(row.remainingValue)}</bdi></td>
              </tr>)}</tbody>
              <tfoot>{totals.map((total) => <tr key={total.currencyCode}>
                <td colSpan={15}><strong>{copy.total} ({total.currencyCode})</strong></td>
                <td><bdi>{formatMoney(total.remainingReceiptValue)}</bdi></td>
                <td><bdi>{formatMoney(total.remainingValue)}</bdi></td>
              </tr>)}</tfoot>
            </table>
          </div>}
      </>}
  </section>;
}
