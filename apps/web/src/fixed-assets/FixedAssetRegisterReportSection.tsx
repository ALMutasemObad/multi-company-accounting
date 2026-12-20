import { useEffect, useState } from "react";
import { api, ApiError, downloadFile } from "../api";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetRegisterReportCopy } from "../i18n/locales/fixed-asset-register-report";
import type { FixedAssetCategory, FixedAssetReference } from "../types";
import { Button, EmptyState, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type RegisterStatus = "IN_USE" | "IN_STORAGE" | "UNDER_MAINTENANCE";
type Row = {
  id: string; code: string; nameAr: string; nameEn: string | null;
  branch: FixedAssetReference; category: FixedAssetReference;
  status: RegisterStatus; acquisitionDate: string;
  acquisitionCost: string; openingAccumulatedDepreciation: string; postedDepreciation: string;
  accumulatedDepreciation: string; netBookValue: string;
};
type Report = {
  asOf: string;
  generatedAt: string;
  data: Row[];
  totals: { rowCount: number; acquisitionCost: string; accumulatedDepreciation: string; netBookValue: string };
  meta: { page: number; pageSize: number; total: number; totalPages: number };
};

const statuses: RegisterStatus[] = ["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"];

export function useRegisterReportCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetRegisterReportCopy, locale, "ar");
}

// ADR-049: the report follows the register's own permission.
export function fixedAssetRegisterReportAccess(permissionSet: ReadonlySet<string>) {
  return { canView: permissionSet.has("fixed_assets.view") };
}

/** The report's query for the chosen filters; empty filters stay out. */
export function registerReportQuery(filters: {
  asOf: string; branchId?: string; categoryId?: string; status?: string; page?: number; pageSize?: number;
}) {
  const query = new URLSearchParams({ asOf: filters.asOf });
  if (filters.branchId) query.set("branchId", filters.branchId);
  if (filters.categoryId) query.set("categoryId", filters.categoryId);
  if (filters.status) query.set("status", filters.status);
  if (filters.page) query.set("page", String(filters.page));
  if (filters.pageSize) query.set("pageSize", String(filters.pageSize));
  return query.toString();
}

export function FixedAssetRegisterReportSection({ categories, notify }: { categories: FixedAssetCategory[]; notify: Notice }) {
  const copy = useRegisterReportCopy();
  const branches = useActiveBranches();
  const [asOf, setAsOf] = useState(() => new Date().toISOString().slice(0, 10));
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const filters = { asOf, branchId, categoryId, status };
  useEffect(() => {
    if (!asOf) return;
    let active = true;
    api<Report>(`/fixed-asset-register-report?${registerReportQuery({ asOf, branchId, categoryId, status, page, pageSize: 25 })}`)
      .then((value) => { if (active) { setReport(value); setError(""); } })
      .catch((cause: unknown) => {
        if (!active) return;
        const reason = cause instanceof ApiError ? cause.reason : undefined;
        setError(reason && reason in copy ? copy[reason as keyof typeof copy] : cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [asOf, branchId, categoryId, status, page, copy]);

  const filter = (apply: () => void) => { apply(); setPage(1); setLoading(true); };
  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const download = async () => {
    try {
      await downloadFile(`/fixed-asset-register-report.xlsx?${registerReportQuery(filters)}`, `fixed-asset-register-${asOf}.xlsx`);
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
      <label><span>{copy.asOf}</span><input type="date" dir="ltr" aria-label={copy.asOf} value={asOf} onChange={(event) => filter(() => setAsOf(event.target.value))} /></label>
      {branches.length > 1 && <select aria-label={copy.branch} value={branchId} onChange={(event) => filter(() => setBranchId(event.target.value))}><option value="">{copy.allBranches}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select>}
      <select aria-label={copy.category} value={categoryId} onChange={(event) => filter(() => setCategoryId(event.target.value))}><option value="">{copy.allCategories}</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.code} — {localizedReferenceName(category)}</option>)}</select>
      <select aria-label={copy.status} value={status} onChange={(event) => filter(() => setStatus(event.target.value))}><option value="">{copy.allStatuses}</option>{statuses.map((value) => <option key={value} value={value}>{copy[value]}</option>)}</select>
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : report && <>
      <div className="metric-grid statement-metrics">
        <article className="metric-card"><span>{copy.netBookValue}</span><strong dir="ltr">{money(report.totals.netBookValue)}</strong><small>{copy.assets}: {report.totals.rowCount.toLocaleString(activeIntlLocale())}</small></article>
        <article className="metric-card neutral"><span>{copy.cost}</span><strong dir="ltr">{money(report.totals.acquisitionCost)}</strong><small>{copy.accumulated}: <span dir="ltr">{money(report.totals.accumulatedDepreciation)}</span></small></article>
      </div>
      {!report.data.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr><th>{copy.code}</th><th>{copy.asset}</th><th>{copy.category}</th><th>{copy.branch}</th><th>{copy.status}</th><th>{copy.acquisitionDate}</th><th>{copy.cost}</th><th>{copy.opening}</th><th>{copy.posted}</th><th>{copy.accumulated}</th><th>{copy.netBookValue}</th></tr></thead>
          <tbody>{report.data.map((row) => <tr key={row.id}>
            <td><strong dir="ltr">{row.code}</strong></td>
            <td><strong>{localizedReferenceName(row)}</strong></td>
            <td>{localizedReferenceName(row.category)}</td>
            <td>{localizedReferenceName(row.branch)}</td>
            <td><span className="status-chip active">{copy[row.status]}</span></td>
            <td dir="ltr">{row.acquisitionDate}</td>
            <td dir="ltr">{money(row.acquisitionCost)}</td>
            <td dir="ltr">{money(row.openingAccumulatedDepreciation)}</td>
            <td dir="ltr">{money(row.postedDepreciation)}</td>
            <td dir="ltr">{money(row.accumulatedDepreciation)}</td>
            <td dir="ltr"><strong>{money(row.netBookValue)}</strong></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <Pagination {...report.meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    </>}
  </>;
}
