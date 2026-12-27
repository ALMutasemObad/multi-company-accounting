import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { activeIntlLocale, useI18n, type TranslationKey } from "../i18n";
import type { PlatformAnalyticsComparison, PlatformAnalyticsDashboard, PlatformComparedMoney, PlatformComparedNumber } from "../types";
import { Button, EmptyState, Spinner, type IconName } from "../ui";
import { isPositiveDecimal } from "../decimal-format";
import type { CompanyTarget, RangePreset, AppliedFilters } from "./platform-analytics-dashboard-shared";
import { isoDate, presetRange, formatMoney, formatDateRange } from "./platform-analytics-dashboard-shared";
import { ComparisonMetric, ChartPanel, ChartLegend, FinancialChart, ActivityChart, AgingDonut, AlertsPanel, ModuleBars, GrowthSummary, AnalyticsError } from "./AnalyticsCharts";

export function PlatformAnalyticsDashboardView({
  revision,
  onOpenCompany,
  onOpenCompanies,
  onOpenBilling,
}: {
  revision: number;
  onOpenCompany: (company: CompanyTarget) => void;
  onOpenCompanies: () => void;
  onOpenBilling: () => void;
}) {
  const { t } = useI18n();
  const initial = useMemo(() => presetRange("30D"), []);
  const [preset, setPreset] = useState<RangePreset>("30D");
  const [draftFrom, setDraftFrom] = useState(initial.from);
  const [draftTo, setDraftTo] = useState(initial.to);
  const [draftComparison, setDraftComparison] = useState<PlatformAnalyticsComparison>("PREVIOUS_PERIOD");
  const [draftCompanyId, setDraftCompanyId] = useState("");
  const [filters, setFilters] = useState<AppliedFilters>({
    from: initial.from,
    to: initial.to,
    comparison: "PREVIOUS_PERIOD",
    companyId: "",
  });
  const [dashboard, setDashboard] = useState<PlatformAnalyticsDashboard | null>(null);
  const [currencyCode, setCurrencyCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        from: filters.from,
        to: filters.to,
        comparison: filters.comparison,
      });
      if (filters.companyId) params.set("companyId", filters.companyId);
      setDashboard(await api<PlatformAnalyticsDashboard>(`/platform/analytics?${params}`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("platform.analytics.loadError"));
    } finally {
      setLoading(false);
    }
  }, [filters, revision, t]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!dashboard?.financials.length) {
      setCurrencyCode("");
      return;
    }
    if (!dashboard.financials.some((item) => item.currencyCode === currencyCode)) {
      setCurrencyCode(dashboard.financials[0]!.currencyCode);
    }
  }, [currencyCode, dashboard]);

  const applyPreset = (value: Exclude<RangePreset, "CUSTOM">) => {
    const range = presetRange(value);
    setPreset(value);
    setDraftFrom(range.from);
    setDraftTo(range.to);
  };
  const apply = () => {
    setFilters({ from: draftFrom, to: draftTo, comparison: draftComparison, companyId: draftCompanyId });
  };
  const drillCompany = (company: CompanyTarget) => {
    setDraftCompanyId(company.id);
    setFilters((current) => ({ ...current, companyId: company.id }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return <div className="platform-tab-content platform-analytics">
    <form className="panel platform-analytics-filter" onSubmit={(event) => { event.preventDefault(); apply(); }}>
      <div className="platform-range-presets" aria-label={t("platform.analytics.presetsAria")}>
        {(["7D", "30D", "90D", "YTD"] as const).map((value) => <button
          type="button"
          key={value}
          className={preset === value ? "active" : ""}
          onClick={() => applyPreset(value)}
        >{t(`platform.analytics.preset.${value}`)}</button>)}
        <button type="button" className={preset === "CUSTOM" ? "active" : ""} onClick={() => setPreset("CUSTOM")}>{t("platform.analytics.preset.CUSTOM")}</button>
      </div>
      <div className="platform-analytics-fields">
        <label><span>{t("platform.analytics.from")}</span><input type="date" value={draftFrom} max={draftTo} onChange={(event) => { setPreset("CUSTOM"); setDraftFrom(event.target.value); }} required /></label>
        <label><span>{t("platform.analytics.to")}</span><input type="date" value={draftTo} min={draftFrom} max={isoDate()} onChange={(event) => { setPreset("CUSTOM"); setDraftTo(event.target.value); }} required /></label>
        <label><span>{t("platform.analytics.compare")}</span><select value={draftComparison} onChange={(event) => setDraftComparison(event.target.value as PlatformAnalyticsComparison)}>
          <option value="PREVIOUS_PERIOD">{t("platform.analytics.compare.previous")}</option>
          <option value="PREVIOUS_YEAR">{t("platform.analytics.compare.year")}</option>
          <option value="NONE">{t("platform.analytics.compare.none")}</option>
        </select></label>
        <label className="platform-company-filter"><span>{t("platform.analytics.companyScope")}</span><select value={draftCompanyId} onChange={(event) => setDraftCompanyId(event.target.value)}>
          <option value="">{t("platform.analytics.allCompanies")}</option>
          {dashboard?.companyOptions.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
        </select></label>
        <Button type="submit" disabled={loading}>{t("platform.analytics.apply")}</Button>
      </div>
    </form>

    {loading && !dashboard ? <Spinner label={t("platform.analytics.loading")} /> : !dashboard ? <AnalyticsError error={error} retry={load} /> : <>
      <div className="platform-analytics-meta">
        <div><strong>{dashboard.scope.company?.name ?? t("platform.analytics.allCompanies")}</strong><span>{t("platform.analytics.rangeSummary", { value1: formatDateRange(dashboard.period.from, dashboard.period.to), value2: dashboard.period.days })}</span></div>
        <div className="platform-analytics-meta-actions">
          {dashboard.financials.length > 1 && <label><span>{t("platform.analytics.currency")}</span><select value={currencyCode} onChange={(event) => setCurrencyCode(event.target.value)}>{dashboard.financials.map((financial) => <option key={financial.currencyCode} value={financial.currencyCode}>{financial.currencyCode}</option>)}</select></label>}
          <span>{t("platform.generatedAt", { value1: new Date(dashboard.generatedAt).toLocaleString(activeIntlLocale()) })}</span>
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>{t("platform.refresh")}</Button>
        </div>
      </div>
      <nav className="platform-analytics-shortcuts" aria-label={t("platform.analytics.shortcutsAria")}>
        <div><strong>{t("platform.analytics.shortcutsTitle")}</strong><span>{t("platform.analytics.shortcutsDescription")}</span></div>
        <Button variant="secondary" icon="building" onClick={onOpenCompanies}>{t("platform.analytics.openCompanies")}</Button>
        <Button variant="secondary" icon="payments" onClick={onOpenBilling}>{t("platform.analytics.openBilling")}</Button>
      </nav>
      {error && <div className="inline-notice">{t("platform.stale")}</div>}
      <AnalyticsBody dashboard={dashboard} currencyCode={currencyCode} onDrillCompany={drillCompany} onOpenCompany={onOpenCompany} />
    </>}
  </div>;
}

export function AnalyticsBody({
  dashboard,
  currencyCode,
  onDrillCompany,
  onOpenCompany,
}: {
  dashboard: PlatformAnalyticsDashboard;
  currencyCode: string;
  onDrillCompany: (company: CompanyTarget) => void;
  onOpenCompany: (company: CompanyTarget) => void;
}) {
  const { formatNumber, t } = useI18n();
  const financial = dashboard.financials.find((item) => item.currencyCode === currencyCode) ?? dashboard.financials[0] ?? null;
  const kpis: Array<{ icon: IconName; label: TranslationKey; value: string; comparison: PlatformComparedNumber | PlatformComparedMoney; tone?: string }> = [
    ...(financial ? [
      { icon: "document" as IconName, label: "platform.analytics.kpi.billed" as TranslationKey, value: formatMoney(financial.billed.current, financial.currencyCode), comparison: financial.billed },
      { icon: "receipts" as IconName, label: "platform.analytics.kpi.collected" as TranslationKey, value: formatMoney(financial.collected.current, financial.currencyCode), comparison: financial.collected },
      { icon: "wallet" as IconName, label: "platform.analytics.kpi.balance" as TranslationKey, value: formatMoney(financial.outstanding, financial.currencyCode), comparison: { current: financial.outstanding, previous: null, changePercent: null } },
      { icon: "check" as IconName, label: "platform.analytics.kpi.collectionRate" as TranslationKey, value: `${formatNumber(financial.collectionRate.current)}%`, comparison: financial.collectionRate, tone: financial.collectionRate.current >= 80 ? "positive" : "warning" },
    ] : []),
    { icon: "audit", label: "platform.analytics.kpi.operations", value: formatNumber(dashboard.metrics.operations.current), comparison: dashboard.metrics.operations },
    { icon: "platform", label: "platform.analytics.kpi.activeCompanies", value: formatNumber(dashboard.metrics.activeCompanies.current), comparison: dashboard.metrics.activeCompanies },
    { icon: "document", label: "platform.analytics.kpi.posted", value: formatNumber(dashboard.metrics.postedDocuments.current), comparison: dashboard.metrics.postedDocuments },
    { icon: "audit", label: "platform.analytics.kpi.alerts", value: formatNumber(dashboard.metrics.securityAlerts.current), comparison: dashboard.metrics.securityAlerts, tone: dashboard.metrics.securityAlerts.current ? "warning" : "positive" },
  ];
  return <>
    <div className="platform-analytics-kpis">{kpis.map((kpi) => <ComparisonMetric key={kpi.label} {...kpi} />)}</div>

    <div className="platform-analytics-main-grid">
      <ChartPanel title={t("platform.analytics.revenueChart")} description={t("platform.analytics.revenueChartDescription")} className="platform-chart-wide" aside={financial ? <ChartLegend items={[
        [t("platform.analytics.billed"), "#276b54"], [t("platform.analytics.collected"), "#c39331"], [t("platform.analytics.previous"), "#9aaba4"],
      ]} /> : undefined}>
        {financial ? <FinancialChart financial={financial} /> : <EmptyState title={t("platform.analytics.noBilling")} description={t("platform.analytics.noBillingDescription")} />}
      </ChartPanel>
      <ChartPanel title={t("platform.analytics.agingTitle")} description={t("platform.analytics.agingDescription")}>
        {financial ? <AgingDonut financial={financial} /> : <EmptyState title={t("platform.analytics.noBalances")} description={t("platform.analytics.noBillingDescription")} />}
      </ChartPanel>
    </div>

    <div className="platform-analytics-main-grid">
      <ChartPanel title={t("platform.analytics.activityChart")} description={t("platform.analytics.activityChartDescription")} className="platform-chart-wide" aside={<ChartLegend items={[
        [t("platform.operations"), "#276b54"], [t("platform.companies.documents"), "#3f86a5"], [t("platform.analytics.previous"), "#9aaba4"],
      ]} />}>
        <ActivityChart dashboard={dashboard} />
      </ChartPanel>
      <ChartPanel title={t("platform.analytics.alertsTitle")} description={t("platform.analytics.alertsDescription")}>
        <AlertsPanel alerts={dashboard.alerts} />
      </ChartPanel>
    </div>

    <div className="platform-analytics-main-grid equal">
      <ChartPanel title={t("platform.analytics.modulesTitle")} description={t("platform.analytics.modulesDescription")}>
        <ModuleBars modules={dashboard.modules} />
      </ChartPanel>
      <ChartPanel title={t("platform.analytics.growthTitle")} description={t("platform.analytics.growthDescription")}>
        <GrowthSummary dashboard={dashboard} />
      </ChartPanel>
    </div>

    <article className="panel platform-list-panel platform-analytics-companies">
      <header><div><h2>{t("platform.analytics.companyRanking")}</h2><p>{t("platform.analytics.companyRankingDescription")}</p></div><span className="code-pill">{formatNumber(dashboard.companies.length)}</span></header>
      {dashboard.companies.length ? <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr>
        <th>{t("platform.company")}</th><th>{t("platform.operations")}</th><th>{t("platform.companies.documents")}</th><th>{t("platform.analytics.billed")}</th><th>{t("platform.analytics.collected")}</th><th>{t("platform.billing.balance")}</th><th>{t("platform.billing.overdue")}</th><th />
      </tr></thead><tbody>{dashboard.companies.map((company) => <tr key={company.id}>
        <td><strong>{company.name}</strong><small>{company.lastActivityAt ? new Date(company.lastActivityAt).toLocaleString(activeIntlLocale()) : t("platform.analytics.noRecentActivity")}</small></td>
        <td>{formatNumber(company.operations)}</td><td>{formatNumber(company.postedDocuments)}</td>
        <td>{formatMoney(company.billed, company.currencyCode)}</td><td>{formatMoney(company.collected, company.currencyCode)}</td>
        <td>{formatMoney(company.outstanding, company.currencyCode)}</td><td className={isPositiveDecimal(company.overdue) ? "platform-overdue" : ""}>{formatMoney(company.overdue, company.currencyCode)}</td>
        <td><div className="platform-row-actions"><Button variant="ghost" onClick={() => onDrillCompany(company)}>{t("platform.analytics.explore")}</Button><Button variant="ghost" onClick={() => onOpenCompany(company)}>{t("platform.companies.open")}</Button></div></td>
      </tr>)}</tbody></table></div> : <EmptyState title={t("platform.noActivity")} description={t("platform.noActivityDescription")} />}
    </article>
  </>;
}
