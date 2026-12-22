import { useEffect, useState } from "react";
import { api, ApiError, downloadFile } from "../api";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetDepreciationForecastCopy } from "../i18n/locales/fixed-asset-depreciation-forecast";
import type { FixedAssetCategory, FixedAssetReference } from "../types";
import { Button, EmptyState, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type Row = {
  id: string; code: string; nameAr: string; nameEn: string | null;
  branch: FixedAssetReference; category: FixedAssetReference;
  residualValue: string; netBookValueAtStart: string;
  monthlyAmounts: string[]; totalForecast: string; netBookValueAtEnd: string;
};
type Report = {
  fromMonth: string; months: number; monthList: string[]; generatedAt: string;
  data: Row[];
  totals: {
    rowCount: number; totalForecast: string;
    byMonth: Array<{ month: string; amount: string }>;
    byCategory: Array<{ category: FixedAssetReference; amount: string }>;
    byBranch: Array<{ branch: FixedAssetReference; amount: string }>;
  };
};

export function useDepreciationForecastCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetDepreciationForecastCopy, locale, "ar");
}

// ADR-102: the forecast follows the register's own permission.
export function fixedAssetDepreciationForecastAccess(permissionSet: ReadonlySet<string>) {
  return { canView: permissionSet.has("fixed_assets.view") };
}

/** The forecast's query for the chosen filters; empty filters stay out. */
export function depreciationForecastQuery(filters: {
  fromMonth?: string; months?: number; branchId?: string; categoryId?: string;
}) {
  const query = new URLSearchParams();
  if (filters.fromMonth) query.set("fromMonth", filters.fromMonth);
  if (filters.months) query.set("months", String(filters.months));
  if (filters.branchId) query.set("branchId", filters.branchId);
  if (filters.categoryId) query.set("categoryId", filters.categoryId);
  return query.toString();
}

export function FixedAssetDepreciationForecastSection({ categories, notify }: { categories: FixedAssetCategory[]; notify: Notice }) {
  const copy = useDepreciationForecastCopy();
  const branches = useActiveBranches();
  const [fromMonth, setFromMonth] = useState("");
  const [months, setMonths] = useState(12);
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const filters = { fromMonth, months, branchId, categoryId };
  useEffect(() => {
    let active = true;
    api<Report>(`/reports/fixed-asset-depreciation-forecast?${depreciationForecastQuery({ fromMonth, months, branchId, categoryId })}`)
      .then((value) => { if (active) { setReport(value); setError(""); } })
      .catch((cause: unknown) => {
        if (!active) return;
        const reason = cause instanceof ApiError ? cause.reason : undefined;
        setError(reason && reason in copy ? copy[reason as keyof typeof copy] : cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fromMonth, months, branchId, categoryId, copy]);

  const filter = (apply: () => void) => { apply(); setLoading(true); };
  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const download = async () => {
    try {
      await downloadFile(
        `/reports/fixed-asset-depreciation-forecast.xlsx?${depreciationForecastQuery(filters)}`,
        `fixed-asset-depreciation-forecast-${report?.fromMonth ?? fromMonth}.xlsx`,
      );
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
      <label><span>{copy.fromMonth}</span><input type="month" dir="ltr" aria-label={copy.fromMonth} value={fromMonth || report?.fromMonth || ""} onChange={(event) => filter(() => setFromMonth(event.target.value))} /></label>
      <label><span>{copy.months}</span><input type="number" dir="ltr" min={1} max={60} aria-label={copy.months} value={months} onChange={(event) => filter(() => setMonths(Math.min(60, Math.max(1, Number(event.target.value) || 1))))} /></label>
      {branches.length > 1 && <select aria-label={copy.branch} value={branchId} onChange={(event) => filter(() => setBranchId(event.target.value))}><option value="">{copy.allBranches}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select>}
      <select aria-label={copy.category} value={categoryId} onChange={(event) => filter(() => setCategoryId(event.target.value))}><option value="">{copy.allCategories}</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.code} — {localizedReferenceName(category)}</option>)}</select>
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : report && <>
      <div className="metric-grid statement-metrics">
        <article className="metric-card"><span>{copy.totalForecast}</span><strong dir="ltr">{money(report.totals.totalForecast)}</strong><small>{copy.assets}: {report.totals.rowCount.toLocaleString(activeIntlLocale())}</small></article>
        <article className="metric-card neutral"><span>{copy.byCategory}</span><strong>{report.totals.byCategory.map((entry) => `${localizedReferenceName(entry.category)}: ${money(entry.amount)}`).join(" · ")}</strong><small>{copy.byBranch}: {report.totals.byBranch.map((entry) => `${localizedReferenceName(entry.branch)}: ${money(entry.amount)}`).join(" · ")}</small></article>
      </div>
      {!report.data.length ? <EmptyState title={copy.empty} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr><th>{copy.code}</th><th>{copy.asset}</th><th>{copy.category}</th><th>{copy.branch}</th><th>{copy.netBookValueAtStart}</th>{report.monthList.map((month) => <th key={month} dir="ltr">{month}</th>)}<th>{copy.totalForecast}</th><th>{copy.netBookValueAtEnd}</th><th>{copy.residualValue}</th></tr></thead>
          <tbody>{report.data.map((row) => <tr key={row.id}>
            <td><strong dir="ltr">{row.code}</strong></td>
            <td><strong>{localizedReferenceName(row)}</strong></td>
            <td>{localizedReferenceName(row.category)}</td>
            <td>{localizedReferenceName(row.branch)}</td>
            <td dir="ltr">{money(row.netBookValueAtStart)}</td>
            {row.monthlyAmounts.map((amount, index) => <td key={report.monthList[index]} dir="ltr">{money(amount)}</td>)}
            <td dir="ltr"><strong>{money(row.totalForecast)}</strong></td>
            <td dir="ltr">{money(row.netBookValueAtEnd)}</td>
            <td dir="ltr">{money(row.residualValue)}</td>
          </tr>)}
          <tr>
            <td><strong>{copy.total}</strong></td><td /><td /><td /><td />
            {report.totals.byMonth.map((entry) => <td key={entry.month} dir="ltr"><strong>{money(entry.amount)}</strong></td>)}
            <td dir="ltr"><strong>{money(report.totals.totalForecast)}</strong></td><td /><td />
          </tr></tbody>
        </table>
      </div>}
    </>}
  </>;
}
