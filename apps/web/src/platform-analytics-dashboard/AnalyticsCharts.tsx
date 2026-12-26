import { useState, type CSSProperties, type ReactNode } from "react";
import { useI18n, type TranslationKey } from "../i18n";
import type { PlatformAnalyticsDashboard, PlatformComparedMoney, PlatformComparedNumber } from "../types";
import { Button, Icon, type IconName } from "../ui";
import { decimalChartValue } from "../decimal-format";
import { moduleLabels, formatMoney, formatDateRange, shortDate } from "./platform-analytics-dashboard-shared";

export function ComparisonMetric({ icon, label, value, comparison, tone = "" }: {
  icon: IconName;
  label: TranslationKey;
  value: string;
  comparison: PlatformComparedNumber | PlatformComparedMoney;
  tone?: string;
}) {
  const { t } = useI18n();
  const change = comparison.changePercent;
  const trend = change === null ? "neutral" : change > 0 ? "up" : change < 0 ? "down" : "neutral";
  return <article className={`platform-analytics-kpi ${tone}`}>
    <span className="platform-metric-icon"><Icon name={icon} /></span>
    <div><small>{t(label)}</small><strong>{value}</strong><span className={`platform-delta ${trend}`}>{change === null ? t("platform.analytics.noComparison") : `${change > 0 ? "+" : ""}${change}% · ${t("platform.analytics.vsComparison")}`}</span></div>
  </article>;
}

export function ChartPanel({ title, description, aside, className = "", children }: {
  title: string; description: string; aside?: ReactNode; className?: string; children: ReactNode;
}) {
  return <article className={`panel platform-chart-panel ${className}`}><header><div><h2>{title}</h2><p>{description}</p></div>{aside}</header><div className="platform-chart-content">{children}</div></article>;
}

export function ChartLegend({ items }: { items: Array<[string, string]> }) {
  return <div className="platform-chart-legend">{items.map(([label, color]) => <span key={label}><i style={{ background: color }} />{label}</span>)}</div>;
}

export function FinancialChart({ financial }: { financial: PlatformAnalyticsDashboard["financials"][number] }) {
  const { t } = useI18n();
  const [active, setActive] = useState(Math.max(0, financial.timeline.length - 1));
  const values = financial.timeline.flatMap((point) => [decimalChartValue(point.billed), decimalChartValue(point.collected), decimalChartValue(point.previousBilled ?? "0"), decimalChartValue(point.previousCollected ?? "0")]);
  const maximum = Math.max(1, ...values);
  const width = 760;
  const height = 250;
  const top = 18;
  const bottom = 44;
  const chartHeight = height - top - bottom;
  const slot = (width - 48) / Math.max(1, financial.timeline.length);
  const barWidth = Math.min(24, slot * .28);
  const selected = financial.timeline[active] ?? financial.timeline[0]!;
  return <div className="platform-interactive-chart">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t("platform.analytics.revenueChart")}>
      {[0, .25, .5, .75, 1].map((ratio) => <line key={ratio} x1="24" x2={width - 24} y1={top + chartHeight * ratio} y2={top + chartHeight * ratio} className="platform-chart-gridline" />)}
      {financial.timeline.map((point, index) => {
        const center = 24 + slot * index + slot / 2;
        const billedHeight = decimalChartValue(point.billed) / maximum * chartHeight;
        const collectedHeight = decimalChartValue(point.collected) / maximum * chartHeight;
        const previousHeight = decimalChartValue(point.previousBilled ?? "0") / maximum * chartHeight;
        return <g key={point.key} className={active === index ? "active" : ""}>
          <rect x={center - barWidth - 2} y={top + chartHeight - billedHeight} width={barWidth} height={Math.max(1, billedHeight)} rx="4" className="platform-bar billed" />
          <rect x={center + 2} y={top + chartHeight - collectedHeight} width={barWidth} height={Math.max(1, collectedHeight)} rx="4" className="platform-bar collected" />
          {point.previousBilled !== null && <line x1={center - barWidth - 4} x2={center + barWidth + 4} y1={top + chartHeight - previousHeight} y2={top + chartHeight - previousHeight} className="platform-previous-marker" />}
          <text x={center} y={height - 16} textAnchor="middle" className="platform-chart-axis-label">{shortDate(point.from)}</text>
          <rect x={24 + slot * index} y={top} width={slot} height={chartHeight + 28} fill="transparent" tabIndex={0} role="button" aria-label={`${formatDateRange(point.from, point.to)}: ${formatMoney(point.billed, financial.currencyCode)}`} onClick={() => setActive(index)} onFocus={() => setActive(index)} onMouseEnter={() => setActive(index)} className="platform-chart-hit-area" />
        </g>;
      })}
    </svg>
    <div className="platform-chart-tooltip" aria-live="polite"><strong>{formatDateRange(selected.from, selected.to)}</strong><span>{t("platform.analytics.billed")}: {formatMoney(selected.billed, financial.currencyCode)}</span><span>{t("platform.analytics.collected")}: {formatMoney(selected.collected, financial.currencyCode)}</span>{selected.previousBilled !== null && <span>{t("platform.analytics.previous")}: {formatMoney(selected.previousBilled, financial.currencyCode)}</span>}</div>
  </div>;
}

export function ActivityChart({ dashboard }: { dashboard: PlatformAnalyticsDashboard }) {
  const { formatNumber, t } = useI18n();
  const [active, setActive] = useState(Math.max(0, dashboard.activityTimeline.length - 1));
  const values = dashboard.activityTimeline.flatMap((point) => [point.operations, point.postedDocuments, point.previousOperations ?? 0]);
  const maximum = Math.max(1, ...values);
  const width = 760;
  const height = 250;
  const left = 34;
  const top = 20;
  const bottom = 44;
  const chartHeight = height - top - bottom;
  const chartWidth = width - left * 2;
  const x = (index: number) => left + (dashboard.activityTimeline.length === 1 ? chartWidth / 2 : index / (dashboard.activityTimeline.length - 1) * chartWidth);
  const y = (value: number) => top + chartHeight - value / maximum * chartHeight;
  const path = (selector: (point: PlatformAnalyticsDashboard["activityTimeline"][number]) => number | null) => dashboard.activityTimeline.map((point, index) => `${index ? "L" : "M"}${x(index)},${y(selector(point) ?? 0)}`).join(" ");
  const selected = dashboard.activityTimeline[active] ?? dashboard.activityTimeline[0]!;
  return <div className="platform-interactive-chart">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t("platform.analytics.activityChart")}>
      {[0, .25, .5, .75, 1].map((ratio) => <line key={ratio} x1={left} x2={width - left} y1={top + chartHeight * ratio} y2={top + chartHeight * ratio} className="platform-chart-gridline" />)}
      <path d={path((point) => point.previousOperations)} className="platform-line previous" />
      <path d={path((point) => point.postedDocuments)} className="platform-line documents" />
      <path d={path((point) => point.operations)} className="platform-line operations" />
      {dashboard.activityTimeline.map((point, index) => <g key={point.key}>
        <circle cx={x(index)} cy={y(point.operations)} r={active === index ? 7 : 5} className="platform-chart-point" />
        <text x={x(index)} y={height - 16} textAnchor="middle" className="platform-chart-axis-label">{shortDate(point.from)}</text>
        <rect x={x(index) - Math.max(24, chartWidth / Math.max(1, dashboard.activityTimeline.length - 1) / 2)} y={top} width={Math.max(48, chartWidth / Math.max(1, dashboard.activityTimeline.length - 1))} height={chartHeight + 28} fill="transparent" tabIndex={0} role="button" aria-label={`${formatDateRange(point.from, point.to)}: ${point.operations}`} onClick={() => setActive(index)} onFocus={() => setActive(index)} onMouseEnter={() => setActive(index)} className="platform-chart-hit-area" />
      </g>)}
    </svg>
    <div className="platform-chart-tooltip" aria-live="polite"><strong>{formatDateRange(selected.from, selected.to)}</strong><span>{t("platform.operations")}: {formatNumber(selected.operations)}</span><span>{t("platform.companies.documents")}: {formatNumber(selected.postedDocuments)}</span><span>{t("platform.metric.alerts")}: {formatNumber(selected.securityAlerts)}</span></div>
  </div>;
}

export function AgingDonut({ financial }: { financial: PlatformAnalyticsDashboard["financials"][number] }) {
  const { t } = useI18n();
  const items = [
    { key: "notDue", label: t("platform.analytics.aging.notDue"), rawValue: financial.aging.notDue, chartValue: decimalChartValue(financial.aging.notDue), color: "#2d795d" },
    { key: "days1To30", label: t("platform.analytics.aging.1to30"), rawValue: financial.aging.days1To30, chartValue: decimalChartValue(financial.aging.days1To30), color: "#d7a13b" },
    { key: "days31To60", label: t("platform.analytics.aging.31to60"), rawValue: financial.aging.days31To60, chartValue: decimalChartValue(financial.aging.days31To60), color: "#d57943" },
    { key: "days61Plus", label: t("platform.analytics.aging.61plus"), rawValue: financial.aging.days61Plus, chartValue: decimalChartValue(financial.aging.days61Plus), color: "#a8463b" },
  ];
  const [activeKey, setActiveKey] = useState(items[0]!.key);
  const total = items.reduce((sum, item) => sum + item.chartValue, 0);
  let cursor = 0;
  const stops = items.map((item) => {
    const start = cursor;
    cursor += total ? item.chartValue / total * 100 : 0;
    return `${item.color} ${start}% ${cursor}%`;
  });
  const active = items.find((item) => item.key === activeKey) ?? items[0]!;
  const style = { "--platform-donut": total ? `conic-gradient(${stops.join(",")})` : "#edf3ef" } as CSSProperties;
  return <div className="platform-aging">
    <div className="platform-donut" style={style} role="img" aria-label={t("platform.analytics.agingTitle")}><div><strong>{formatMoney(active.rawValue, financial.currencyCode)}</strong><span>{active.label}</span></div></div>
    <div className="platform-aging-legend">{items.map((item) => <button type="button" key={item.key} className={active.key === item.key ? "active" : ""} onClick={() => setActiveKey(item.key)}><i style={{ background: item.color }} /><span>{item.label}</span><strong>{formatMoney(item.rawValue, financial.currencyCode)}</strong></button>)}</div>
  </div>;
}

export function AlertsPanel({ alerts }: { alerts: PlatformAnalyticsDashboard["alerts"] }) {
  const { formatNumber, t } = useI18n();
  const items: Array<{ label: TranslationKey; value: number; severity: "critical" | "warning" | "neutral" }> = [
    { label: "platform.analytics.alert.overdue", value: alerts.overdueInvoices, severity: alerts.overdueInvoices ? "critical" : "neutral" },
    { label: "platform.analytics.alert.dueSoon", value: alerts.dueSoonInvoices, severity: alerts.dueSoonInvoices ? "warning" : "neutral" },
    { label: "platform.analytics.alert.security", value: alerts.unacknowledgedSecurity, severity: alerts.unacknowledgedSecurity ? "critical" : "neutral" },
    { label: "platform.analytics.alert.failedOutbox", value: alerts.failedOutbox, severity: alerts.failedOutbox ? "critical" : "neutral" },
    { label: "platform.analytics.alert.pendingOutbox", value: alerts.pendingOutbox, severity: alerts.pendingOutbox ? "warning" : "neutral" },
    { label: "platform.analytics.alert.stale", value: alerts.staleCompanies, severity: alerts.staleCompanies ? "warning" : "neutral" },
  ];
  return <div className="platform-alert-grid">{items.map((item) => <div key={item.label} className={item.severity}><span>{t(item.label)}</span><strong>{formatNumber(item.value)}</strong><small>{item.value ? t("platform.analytics.needsAttention") : t("platform.analytics.allClear")}</small></div>)}</div>;
}

export function ModuleBars({ modules }: { modules: PlatformAnalyticsDashboard["modules"] }) {
  const { formatNumber, t } = useI18n();
  const maximum = Math.max(1, ...modules.map((module) => Math.max(module.current, module.previous ?? 0)));
  return <div className="platform-module-bars">{modules.map((module) => <div key={module.code}>
    <div><strong>{t(moduleLabels[module.code])}</strong><span>{formatNumber(module.current)}{module.changePercent === null ? "" : ` · ${module.changePercent > 0 ? "+" : ""}${module.changePercent}%`}</span></div>
    <div className="platform-module-bar"><i style={{ width: `${module.current / maximum * 100}%` }} />{module.previous !== null && <em style={{ insetInlineStart: `${module.previous / maximum * 100}%` }} />}</div>
  </div>)}</div>;
}

export function GrowthSummary({ dashboard }: { dashboard: PlatformAnalyticsDashboard }) {
  const { formatNumber, t } = useI18n();
  const items = [
    { label: t("platform.analytics.growth.active"), metric: dashboard.metrics.activeCompanies },
    { label: t("platform.analytics.growth.new"), metric: dashboard.metrics.newCompanies },
    { label: t("platform.analytics.growth.operations"), metric: dashboard.metrics.operations },
    { label: t("platform.analytics.growth.documents"), metric: dashboard.metrics.postedDocuments },
  ];
  return <div className="platform-growth-grid">{items.map((item) => {
    const delta = item.metric.changePercent;
    return <div key={item.label}><span>{item.label}</span><strong>{formatNumber(item.metric.current)}</strong><small className={delta === null ? "neutral" : delta >= 0 ? "up" : "down"}>{delta === null ? t("platform.analytics.noComparison") : `${delta > 0 ? "+" : ""}${delta}%`}</small></div>;
  })}</div>;
}

export function AnalyticsError({ error, retry }: { error: string; retry: () => Promise<void> }) {
  const { t } = useI18n();
  return <div className="error-panel" role="alert"><h3>{t("platform.errorTitle")}</h3><p>{error}</p><Button onClick={() => void retry()}>{t("common.retry")}</Button></div>;
}
