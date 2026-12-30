import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { formatCurrencyDecimal } from "./decimal-format";
import { useI18n } from "./i18n";
import { Button, Icon, Spinner } from "./ui";

type AccountClass = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";
type Amount = { companyId: string; amount: string };
type Total = { companies: Amount[]; elimination: string; consolidated: string };
type Statement = {
  statement: "FINANCIAL_POSITION" | "INCOME_STATEMENT";
  asOf: string | null;
  dateFrom: string | null;
  dateTo: string;
  currencyCode: string;
  currencyOptions: string[];
  companies: Array<{
    id: string; code: string; name: string; baseCurrencyCode: string; included: boolean;
    exclusionReason: "PERMISSION" | "CURRENCY" | "RATE_MISSING" | null; missingRateDate: string | null; ownershipPercent: string;
  }>;
  pairs: Array<{ companyId: string; counterpartyCompanyId: string; eliminated: boolean }>;
  rows: Array<{ accountClass: AccountClass; code: string; nameAr: string; nameEn: string | null; amounts: Amount[]; elimination: string; consolidated: string }>;
  totals: Partial<Record<AccountClass, Total>>;
  netIncome: string;
  translation: {
    method: "CURRENT_RATE";
    rateSourceCompanyId: string;
    companies: Array<{
      companyId: string; currencyCode: string; closingRate: { rate: string; rateDate: string };
      averageRates: Array<{ dateFrom: string; dateTo: string; rate: string; ratesCount: number; fallbackRateDate: string | null }>;
      difference: string | null;
    }>;
    difference: string | null;
  };
  nonControllingInterest: {
    companies: Array<{ companyId: string; ownershipPercent: string; netAssets: string | null; profit: string; equity: string | null; profitShare: string }>;
    equity: string | null;
    profit: string;
  };
  attributableToOwners: { equity: string | null; profit: string };
  totalEquity: string | null;
  intercompanyDifference: { balanceSheet: string | null; income: string };
  balanced: boolean;
};

const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getUTCFullYear()}-01-01`;
const positionClasses: AccountClass[] = ["ASSET", "LIABILITY", "EQUITY"];
const incomeClasses: AccountClass[] = ["REVENUE", "EXPENSE"];

const percentLabel = (value: string) => `${Number(value).toLocaleString("en", { maximumFractionDigits: 4 })}%`;

/** ADR-121 and ADR-124: the group's statements, translated, with intercompany balances removed and minority shares shown. */
export function ConsolidatedStatementsPanel({ organizationId, refreshKey = 0 }: { organizationId: string; refreshKey?: number }) {
  const { intlLocale, locale, t } = useI18n();
  const [kind, setKind] = useState<Statement["statement"]>("FINANCIAL_POSITION");
  const [asOf, setAsOf] = useState(today);
  const [dateFrom, setDateFrom] = useState(yearStart);
  const [dateTo, setDateTo] = useState(today);
  const [currencyCode, setCurrencyCode] = useState("");
  const [reload, setReload] = useState(0);
  const path = kind === "FINANCIAL_POSITION"
    ? `/organizations/${organizationId}/consolidated-statements/financial-position?asOf=${asOf}`
    : `/organizations/${organizationId}/consolidated-statements/income-statement?dateFrom=${dateFrom}&dateTo=${dateTo}`;
  const url = `${path}${currencyCode ? `&currencyCode=${currencyCode}` : ""}`;
  const key = `${url}|${reload}|${refreshKey}`;
  const [result, setResult] = useState<{ key: string; statement?: Statement; error?: string } | null>(null);
  const [shown, setShown] = useState<Statement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<Statement>(url, { signal: controller.signal })
      .then((statement) => {
        if (controller.signal.aborted) return;
        setResult({ key, statement });
        setShown(statement);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setResult({ key, error: cause instanceof Error ? cause.message : t("consolidation.loadError") });
      });
    return () => controller.abort();
  }, [key, t, url]);

  const loading = result?.key !== key;
  const error = loading ? "" : result?.error ?? "";
  const statement = shown;
  const included = useMemo(() => (statement?.companies ?? []).filter(({ included: on }) => on), [statement]);
  const excluded = (statement?.companies ?? []).filter(({ included: on }) => !on);
  const names = new Map((statement?.companies ?? []).map((company) => [company.id, company.name]));
  const oneSided = (statement?.pairs ?? []).filter(({ eliminated }) => !eliminated);
  const money = (value: string) => formatCurrencyDecimal(value, statement?.currencyCode ?? "", intlLocale);
  const exclusionText = (company: Statement["companies"][number]) => company.exclusionReason === "RATE_MISSING"
    ? t("consolidation.exclusion.RATE_MISSING", { currency: company.baseCurrencyCode, date: company.missingRateDate ?? "" })
    : t(`consolidation.exclusion.${company.exclusionReason ?? "PERMISSION"}`);
  const position = statement?.statement === "FINANCIAL_POSITION";
  const minority = statement?.nonControllingInterest;
  const classes = statement?.statement === "INCOME_STATEMENT" ? incomeClasses : positionClasses;
  const separator = locale === "ar" || locale === "ur" ? "، " : ", ";
  const accountName = (row: Statement["rows"][number]) => (locale === "ar" || !row.nameEn ? row.nameAr : row.nameEn);

  return <article className="panel organization-consolidation">
    <header>
      <div><h2>{t("consolidation.title")}</h2><p>{t("consolidation.description")}</p></div>
      <div className="organization-consolidation-filters">
        <label><span>{t("consolidation.statement")}</span><select value={kind} onChange={(event) => setKind(event.target.value as Statement["statement"])}>
          <option value="FINANCIAL_POSITION">{t("consolidation.statement.FINANCIAL_POSITION")}</option>
          <option value="INCOME_STATEMENT">{t("consolidation.statement.INCOME_STATEMENT")}</option>
        </select></label>
        {kind === "FINANCIAL_POSITION"
          ? <label><span>{t("consolidation.asOf")}</span><input type="date" value={asOf} max="9999-12-31" onChange={(event) => event.target.value && setAsOf(event.target.value)} /></label>
          : <>
            <label><span>{t("consolidation.from")}</span><input type="date" value={dateFrom} max={dateTo} onChange={(event) => event.target.value && setDateFrom(event.target.value)} /></label>
            <label><span>{t("consolidation.to")}</span><input type="date" value={dateTo} min={dateFrom} max="9999-12-31" onChange={(event) => event.target.value && setDateTo(event.target.value)} /></label>
          </>}
        {statement && statement.currencyOptions.length > 1 && <label><span>{t("consolidation.currency")}</span>
          <select value={currencyCode || statement.currencyCode} onChange={(event) => setCurrencyCode(event.target.value)}>
            {statement.currencyOptions.map((code) => <option key={code} value={code}>{code}</option>)}
          </select></label>}
      </div>
    </header>
    <p className="organization-intercompany-notice"><Icon name="audit" size={18} />{t("consolidation.boundary")}</p>
    {error && <div className="form-error" role="alert">{error} <Button variant="ghost" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>}
    {loading && !statement ? <Spinner label={t("consolidation.loading")} /> : statement && <>
      {excluded.length > 0 && <p className="organization-consolidation-note">{t("consolidation.excluded")} {excluded.map((company) =>
        `${company.name} (${exclusionText(company)})`).join(separator)}</p>}
      {oneSided.length > 0 && <p className="organization-consolidation-note">{t("consolidation.oneSided")} {oneSided.map((pair) =>
        `${names.get(pair.companyId)} ⇄ ${names.get(pair.counterpartyCompanyId)}`).join(separator)}</p>}
      {!statement.balanced && statement.intercompanyDifference.balanceSheet && <p className="organization-consolidation-warning" role="status">
        {t("consolidation.balanceDifference", { amount: money(statement.intercompanyDifference.balanceSheet) })}</p>}
      {Number(statement.intercompanyDifference.income) !== 0 && <p className="organization-consolidation-note">
        {t("consolidation.incomeDifference", { amount: money(statement.intercompanyDifference.income) })}</p>}
      {statement.rows.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("consolidation.title")}><table className="data-table organization-consolidation-table"><thead><tr>
        <th>{t("consolidation.column.account")}</th>
        {included.map((company) => <th key={company.id}>{company.name}{Number(company.ownershipPercent) < 100 && <span className="organization-consolidation-share"> {percentLabel(company.ownershipPercent)}</span>}</th>)}
        <th>{t("consolidation.column.elimination")}</th><th>{t("consolidation.column.consolidated")}</th>
      </tr></thead><tbody>
        {classes.map((accountClass) => {
          const rows = statement.rows.filter((row) => row.accountClass === accountClass);
          const total = statement.totals[accountClass];
          if (!rows.length && !total) return null;
          return <Fragment key={accountClass}>
            {rows.map((row) => <tr key={`${row.accountClass}-${row.code}`}>
              <td><span dir="ltr">{row.code}</span> · {accountName(row)}</td>
              {row.amounts.map((item) => <td key={item.companyId} dir="ltr">{money(item.amount)}</td>)}
              <td dir="ltr">{money(row.elimination)}</td><td dir="ltr"><strong>{money(row.consolidated)}</strong></td>
            </tr>)}
            {total && <tr className="organization-consolidation-total">
              <th scope="row">{t(`consolidation.total.${accountClass}`)}</th>
              {total.companies.map((item) => <td key={item.companyId} dir="ltr">{money(item.amount)}</td>)}
              <td dir="ltr">{money(total.elimination)}</td><td dir="ltr">{money(total.consolidated)}</td>
            </tr>}
          </Fragment>;
        })}
      </tbody></table></div> : <p className="organization-intercompany-empty">{t("consolidation.empty")}</p>}
      <dl className="organization-consolidation-summary">
        <div className="organization-consolidation-net"><dt>{t(statement.statement === "INCOME_STATEMENT" ? "consolidation.netIncome" : "consolidation.currentEarnings")}</dt>
          <dd dir="ltr"><strong>{money(statement.netIncome)}</strong></dd></div>
        {position && statement.translation.companies.length > 0 && statement.translation.difference != null && <div><dt>{t("consolidation.translationDifference")}</dt><dd dir="ltr">{money(statement.translation.difference)}</dd></div>}
        {position && statement.totalEquity != null && <div><dt>{t("consolidation.totalEquity")}</dt><dd dir="ltr">{money(statement.totalEquity)}</dd></div>}
        {minority && minority.companies.length > 0 && <>
          {position && statement.attributableToOwners.equity != null && <div><dt>{t("consolidation.ownersEquity")}</dt><dd dir="ltr">{money(statement.attributableToOwners.equity)}</dd></div>}
          {position && minority.equity != null && <div><dt>{t("consolidation.minorityEquity")}</dt><dd dir="ltr">{money(minority.equity)}</dd></div>}
          <div><dt>{t("consolidation.ownersProfit")}</dt><dd dir="ltr">{money(statement.attributableToOwners.profit)}</dd></div>
          <div><dt>{t("consolidation.minorityProfit")}</dt><dd dir="ltr">{money(minority.profit)}</dd></div>
        </>}
      </dl>
      {minority && minority.companies.length > 0 && <p className="organization-consolidation-note">{t("consolidation.minorityNote")} {minority.companies.map((item) =>
        `${names.get(item.companyId) ?? item.companyId} (${percentLabel(item.ownershipPercent)})`).join(separator)}</p>}
      {statement.translation.companies.length > 0 && <>
        <h3 className="organization-intercompany-heading">{t("consolidation.rates.title")}</h3>
        <p className="organization-intercompany-hint">{t("consolidation.rates.hint", { company: names.get(statement.translation.rateSourceCompanyId) ?? "", currency: statement.currencyCode })}</p>
        <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("consolidation.rates.title")}><table className="data-table"><thead><tr>
          <th>{t("consolidation.rates.company")}</th><th>{t("consolidation.rates.closing")}</th><th>{t("consolidation.rates.average")}</th>
          {position && <th>{t("consolidation.translationDifference")}</th>}
        </tr></thead><tbody>{statement.translation.companies.map((item) => <tr key={item.companyId}>
          <td>{names.get(item.companyId) ?? item.companyId} <span dir="ltr">({item.currencyCode} → {statement.currencyCode})</span></td>
          <td><span dir="ltr">{item.closingRate.rate}</span> · {t("consolidation.rates.on", { date: item.closingRate.rateDate })}</td>
          <td>{item.averageRates.map((average) => <div key={average.dateFrom}>
            <span dir="ltr">{average.rate}</span> · {average.fallbackRateDate
              ? t("consolidation.rates.fallback", { from: average.dateFrom, to: average.dateTo, date: average.fallbackRateDate })
              : t("consolidation.rates.averageOf", { from: average.dateFrom, to: average.dateTo, count: String(average.ratesCount) })}
          </div>)}</td>
          {position && <td dir="ltr">{item.difference == null ? "—" : money(item.difference)}</td>}
        </tr>)}</tbody></table></div>
      </>}
    </>}
  </article>;
}
