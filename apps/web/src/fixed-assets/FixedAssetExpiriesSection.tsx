import { useEffect, useState } from "react";
import { api, ApiError, downloadFile } from "../api";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetExpiriesCopy } from "../i18n/locales/fixed-asset-expiries";
import type { FixedAssetCategory, FixedAssetReference } from "../types";
import { Button, EmptyState, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type ExpiryKind = "WARRANTY" | "INSURANCE";
type ExpiryStatus = "IN_USE" | "IN_STORAGE" | "UNDER_MAINTENANCE";
type Row = {
  id: string; code: string; nameAr: string; nameEn: string | null;
  branch: FixedAssetReference; category: FixedAssetReference;
  status: ExpiryStatus; kind: ExpiryKind; endDate: string; daysRemaining: number;
  insurerName: string | null; insurancePolicyNumber: string | null;
};
type Report = {
  asOf: string;
  withinDays: number;
  includeExpired: boolean;
  generatedAt: string;
  data: Row[];
  totals: { rowCount: number; warrantyCount: number; insuranceCount: number; expiredCount: number };
  meta: { page: number; pageSize: number; total: number; totalPages: number };
};

export function useExpiriesCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetExpiriesCopy, locale, "ar");
}

// ADR-103: the expiries report follows the register's own permission.
export function fixedAssetExpiriesAccess(permissionSet: ReadonlySet<string>) {
  return { canView: permissionSet.has("fixed_assets.view") };
}

/** The report's query for the chosen filters; empty filters stay out. */
export function expiriesQuery(filters: {
  withinDays: number; includeExpired?: boolean; branchId?: string; categoryId?: string;
  page?: number; pageSize?: number;
}) {
  const query = new URLSearchParams({ withinDays: String(filters.withinDays) });
  if (filters.includeExpired) query.set("includeExpired", "true");
  if (filters.branchId) query.set("branchId", filters.branchId);
  if (filters.categoryId) query.set("categoryId", filters.categoryId);
  if (filters.page) query.set("page", String(filters.page));
  if (filters.pageSize) query.set("pageSize", String(filters.pageSize));
  return query.toString();
}

export function FixedAssetExpiriesSection({ categories, notify }: { categories: FixedAssetCategory[]; notify: Notice }) {
  const copy = useExpiriesCopy();
  const branches = useActiveBranches();
  const [withinDays, setWithinDays] = useState("60");
  const [includeExpired, setIncludeExpired] = useState(false);
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const days = Math.min(365, Math.max(0, Number(withinDays) || 0));
  const filters = { withinDays: days, includeExpired, branchId, categoryId };
  useEffect(() => {
    let active = true;
    api<Report>(`/reports/fixed-asset-expiries?${expiriesQuery({ withinDays: days, includeExpired, branchId, categoryId, page, pageSize: 25 })}`)
      .then((value) => { if (active) { setReport(value); setError(""); } })
      .catch((cause: unknown) => {
        if (!active) return;
        const reason = cause instanceof ApiError ? cause.reason : undefined;
        setError(reason && reason in copy ? copy[reason as keyof typeof copy] : cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [days, includeExpired, branchId, categoryId, page, copy]);

  const filter = (apply: () => void) => { apply(); setPage(1); setLoading(true); };
  const download = async () => {
    try {
      await downloadFile(
        `/reports/fixed-asset-expiries.xlsx?${expiriesQuery(filters)}`,
        `fixed-asset-expiries-${report?.asOf ?? ""}.xlsx`,
      );
      notify(copy.downloaded);
    } catch (cause) {
      const reason = cause instanceof ApiError ? cause.reason : undefined;
      notify(reason && reason in copy ? copy[reason as keyof typeof copy] : cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };
  const remaining = (row: Row) => row.daysRemaining < 0
    ? copy.expired
    : row.daysRemaining === 0
      ? copy.expiresToday
      : row.daysRemaining.toLocaleString(activeIntlLocale());

  return <>
    <div className="subsection-heading"><div><h2>{copy.title}</h2><p>{copy.description}</p></div>
      <Button variant="secondary" icon="document" onClick={() => void download()} disabled={loading || !report}>{copy.download}</Button></div>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <label><span>{copy.withinDays}</span><input type="number" dir="ltr" min={0} max={365} aria-label={copy.withinDays} value={withinDays} onChange={(event) => filter(() => setWithinDays(event.target.value))} /></label>
      <label className="check-field"><input type="checkbox" checked={includeExpired} onChange={(event) => filter(() => setIncludeExpired(event.target.checked))} /><span>{copy.includeExpired}</span></label>
      {branches.length > 1 && <select aria-label={copy.branch} value={branchId} onChange={(event) => filter(() => setBranchId(event.target.value))}><option value="">{copy.allBranches}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select>}
      <select aria-label={copy.category} value={categoryId} onChange={(event) => filter(() => setCategoryId(event.target.value))}><option value="">{copy.allCategories}</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.code} — {localizedReferenceName(category)}</option>)}</select>
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : report && <>
      <div className="metric-grid statement-metrics">
        <article className="metric-card"><span>{copy.expiries}</span><strong dir="ltr">{report.totals.rowCount.toLocaleString(activeIntlLocale())}</strong><small>{copy.warranties}: {report.totals.warrantyCount.toLocaleString(activeIntlLocale())} · {copy.policies}: {report.totals.insuranceCount.toLocaleString(activeIntlLocale())}</small></article>
        <article className="metric-card neutral"><span>{copy.expiredCount}</span><strong dir="ltr">{report.totals.expiredCount.toLocaleString(activeIntlLocale())}</strong></article>
      </div>
      {!report.data.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr><th>{copy.code}</th><th>{copy.asset}</th><th>{copy.category}</th><th>{copy.branch}</th><th>{copy.status}</th><th>{copy.kind}</th><th>{copy.endDate}</th><th>{copy.daysRemaining}</th><th>{copy.insurer}</th><th>{copy.policyNumber}</th></tr></thead>
          <tbody>{report.data.map((row) => <tr key={`${row.id}-${row.kind}`}>
            <td><strong dir="ltr">{row.code}</strong></td>
            <td><strong>{localizedReferenceName(row)}</strong></td>
            <td>{localizedReferenceName(row.category)}</td>
            <td>{localizedReferenceName(row.branch)}</td>
            <td><span className="status-chip active">{copy[row.status]}</span></td>
            <td>{copy[row.kind]}</td>
            <td dir="ltr">{row.endDate}</td>
            <td>{remaining(row)}</td>
            <td>{row.insurerName || "—"}</td>
            <td dir="ltr">{row.insurancePolicyNumber || "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <Pagination {...report.meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    </>}
  </>;
}
