import { EInvoicingPanel } from "./EInvoicingPanel";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState } from "react";
import { api,
  ApiError } from "./api";
import { localizedReferenceName,
  useI18n } from "./i18n";
import type { CompanyCurrencySetting,
  CompanyDetails,
  CompanyExchangeRate,
  PageMeta } from "./types";
import { Button,
  Spinner,
  PageHeader,
} from "./ui";
import { CompanyProfilePanel } from "./company-profile/CompanyProfilePanel";
import { BranchesPanel } from "./BranchesPanel";
import { BankReconciliationSettingsPanel } from "./BankReconciliationSettingsPanel";
import { SalesOrderShortageSettingsPanel } from "./SalesOrderShortageSettingsPanel";
import { useAuthorization } from "./authorization-context";
import { TimeZoneSelect } from "./reference-selects";
import { UnsavedSectionBadge } from "./UnsavedSectionBadge";
import {
  draftDiffers,
  sameIdSet,
  type CompanySettingsSectionId,
  type SettingsDraft,
} from "./settings-unsaved";

type Notice = (message: string, tone?: "success" | "error") => void;

function today() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Display-only trimming for stored exchange rates: "3.75000000" reads as
 * "3.75" while significant digits stay ("0.26660000" -> "0.2666"). The
 * value sent to the server keeps its full eight-decimal precision.
 */
export function formatExchangeRateForDisplay(rate: string) {
  if (!/^-?\d+\.\d+$/u.test(rate)) return rate;
  const [whole, fraction] = rate.split(".");
  const trimmed = fraction!.replace(/0+$/u, "");
  return `${whole}.${trimmed.padEnd(2, "0")}`;
}

export function companySettingsSectionAccess(permissionSet: ReadonlySet<string>) {
  const canViewCompanyConfiguration = permissionSet.has("companies.view") && permissionSet.has("settings.manage");
  const canViewCurrencies = permissionSet.has("currencies.view");
  return {
    canViewCompanyConfiguration,
    canManageCompanyConfiguration: canViewCompanyConfiguration && permissionSet.has("companies.update"),
    canViewCurrencies,
    canCreateCurrencies: canViewCurrencies && permissionSet.has("currencies.create"),
    canManageCurrencies: canViewCurrencies && permissionSet.has("currencies.manage"),
    // ADR-122: the bank reconciliation stage is read and changed with settings.manage alone.
    canManageBankReconciliation: permissionSet.has("settings.manage"),
    // ADR-181: read with the sales order view right, changed with settings.manage.
    canManageSalesShortage: permissionSet.has("settings.manage") && permissionSet.has("sales_orders.view"),
  };
}

/**
 * Unsaved currency ticks after a reload: start from what the server now has
 * enabled and replay only the user's own changes since the last save (ticks
 * added and unticks), so a currency another admin disabled meanwhile is not
 * quietly turned back on.
 */
export function keepCurrencyDraft(current: readonly string[], enabled: readonly string[], previouslySaved: readonly string[], known: ReadonlySet<string>) {
  const added = current.filter((id) => !previouslySaved.includes(id) && known.has(id));
  const removed = new Set(previouslySaved.filter((id) => !current.includes(id)));
  return [...new Set([...enabled.filter((id) => !removed.has(id)), ...added])];
}

export function CompanySettingsPage({ notify }: { notify: Notice }) {
  const { formatDateTime, formatNumber, locale, t } = useI18n();
  const { permissionSet } = useAuthorization();
  const {
    canViewCompanyConfiguration, canManageCompanyConfiguration, canViewCurrencies,
    canCreateCurrencies, canManageCurrencies, canManageBankReconciliation, canManageSalesShortage,
  } = companySettingsSectionAccess(permissionSet);
  const [company, setCompany] = useState<CompanyDetails | null>(null);
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState("");
  const [makerChecker, setMakerChecker] = useState(true);
  const [currencies, setCurrencies] = useState<CompanyCurrencySetting[]>([]);
  const [selectedCurrencyIds, setSelectedCurrencyIds] = useState<string[]>([]);
  const [rates, setRates] = useState<CompanyExchangeRate[]>([]);
  const [rateMeta, setRateMeta] = useState<PageMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
  const [rateCurrencyId, setRateCurrencyId] = useState("");
  const [rateDate, setRateDate] = useState(today());
  const [rate, setRate] = useState("");
  const [rateSource, setRateSource] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingCurrencies, setSavingCurrencies] = useState(false);
  const [showCurrencyForm, setShowCurrencyForm] = useState(false);
  const [currencyCode, setCurrencyCode] = useState("");
  const [currencyName, setCurrencyName] = useState("");
  const [currencyDecimals, setCurrencyDecimals] = useState(2);
  const [creatingCurrency, setCreatingCurrency] = useState(false);
  const [savingRate, setSavingRate] = useState(false);
  const [error, setError] = useState("");
  // Last loaded/saved values per section; a section is unsaved only while
  // its draft differs from its baseline, so a manual revert clears the
  // marker just like a successful save (task 73, display only).
  const [savedBasics, setSavedBasics] = useState<SettingsDraft | null>(null);
  const [savedCurrencyIds, setSavedCurrencyIds] = useState<string[] | null>(null);
  const [savedRateForm, setSavedRateForm] = useState<SettingsDraft | null>(null);
  const [childUnsaved, setChildUnsaved] = useState<Partial<Record<CompanySettingsSectionId, boolean>>>({});
  const reportUnsaved = useCallback((section: CompanySettingsSectionId, unsaved: boolean) => {
    setChildUnsaved((current) => (current[section] === unsaved ? current : { ...current, [section]: unsaved }));
  }, []);

  const enabledForeignCurrencies = useMemo(
    () => currencies.filter((currency) => currency.isEnabled && !currency.isBase),
    [currencies],
  );

  /**
   * Reloads currencies and rates. With keepDraft, unsaved currency ticks
   * survive the reload (creating a currency or saving a rate reloads too);
   * a currency that became enabled on the server since the last save, such
   * as one just created, is added to them.
   */
  async function loadCurrencyData(page = 1, keepDraft = false) {
    const previouslySaved = savedCurrencyIds ?? [];
    const [currencyResponse, rateResponse] = await Promise.all([
      api<{ data: CompanyCurrencySetting[] }>("/company-currencies"),
      api<{ data: CompanyExchangeRate[]; meta: PageMeta }>(`/exchange-rates?page=${page}&pageSize=20`),
    ]);
    setCurrencies(currencyResponse.data);
    const enabledIds = currencyResponse.data.filter((currency) => currency.isEnabled).map((currency) => currency.id);
    const known = new Set(currencyResponse.data.map((currency) => currency.id));
    setSelectedCurrencyIds((current) => keepDraft ? keepCurrencyDraft(current, enabledIds, previouslySaved, known) : enabledIds);
    setSavedCurrencyIds(enabledIds);
    setRates(rateResponse.data);
    setRateMeta(rateResponse.meta);
    const enabledForeign = currencyResponse.data.find((currency) => currency.isEnabled && !currency.isBase);
    const nextRateCurrencyId = currencyResponse.data.some(
      (currency) => currency.id === rateCurrencyId && currency.isEnabled && !currency.isBase,
    )
      ? rateCurrencyId
      : enabledForeign?.id || "";
    setRateCurrencyId(nextRateCurrencyId);
    // Seed the exchange-rate baseline on first load; afterwards only move
    // it when the baseline currency itself was disabled, so a programmatic
    // switch never looks like a user edit. A typed rate/source or a changed
    // date/currency keeps the section marked until saved or reverted.
    setSavedRateForm((current) => {
      if (!current) return { currencyId: nextRateCurrencyId, rateDate: today() };
      const baselineStillEnabled = currencyResponse.data.some(
        (currency) => currency.id === current.currencyId && currency.isEnabled && !currency.isBase,
      );
      return baselineStillEnabled ? current : { ...current, currencyId: nextRateCurrencyId };
    });
  }

  useEffect(() => {
    const loads: Promise<unknown>[] = [];
    if (canViewCompanyConfiguration) loads.push(Promise.all([
      api<CompanyDetails>("/companies/current"),
      api<{ data: Array<{ key: string; value: boolean }> }>("/settings"),
    ]).then(([details, settings]) => {
      const loadedMakerChecker = settings.data[0]?.value ?? details.manualJournalMakerCheckerEnabled ?? true;
      setCompany(details);
      setName(details.name);
      setTimezone(details.timezone);
      setMakerChecker(loadedMakerChecker);
      setSavedBasics({ name: details.name, timezone: details.timezone, makerChecker: loadedMakerChecker });
    }));
    if (canViewCurrencies) loads.push(loadCurrencyData());
    void Promise.all(loads)
      .catch((cause) => setError(cause instanceof Error ? cause.message : t("settings.loadError")))
      .finally(() => setLoading(false));
  }, [canViewCompanyConfiguration, canViewCurrencies]);

  async function submitCompany(event: FormEvent) {
    event.preventDefault();
    if (!canManageCompanyConfiguration) return;
    setSaving(true);
    setError("");
    try {
      const updated = await api<CompanyDetails>("/companies/current", {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim(), timezone: timezone.trim() }),
      });
      await api("/settings", {
        method: "PUT",
        body: JSON.stringify({
          settings: [{ key: "accounting.manual_journal_maker_checker_enabled", value: makerChecker }],
        }),
      });
      setCompany(updated);
      setName(name.trim());
      setTimezone(timezone.trim());
      setSavedBasics({ name: name.trim(), timezone: timezone.trim(), makerChecker });
      notify(t("settings.saveSuccess"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.saveError"));
    } finally {
      setSaving(false);
    }
  }

  function toggleCurrency(currency: CompanyCurrencySetting) {
    if (currency.isBase) return;
    setSelectedCurrencyIds((current) =>
      current.includes(currency.id) ? current.filter((id) => id !== currency.id) : [...current, currency.id],
    );
  }

  async function saveCurrencies() {
    setSavingCurrencies(true);
    setError("");
    try {
      await api("/company-currencies", {
        method: "PUT",
        body: JSON.stringify({ currencyIds: selectedCurrencyIds }),
      });
      await loadCurrencyData(rateMeta.page, true);
      notify(t("settings.currenciesSuccess"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.currenciesError"));
    } finally {
      setSavingCurrencies(false);
    }
  }

  function closeCurrencyForm() {
    setShowCurrencyForm(false);
    setCurrencyCode("");
    setCurrencyName("");
    setCurrencyDecimals(2);
  }

  async function createCurrency(event: FormEvent) {
    event.preventDefault();
    setCreatingCurrency(true);
    setError("");
    try {
      await api<CompanyCurrencySetting>("/company-currencies", {
        method: "POST",
        body: JSON.stringify({
          code: currencyCode.trim().toUpperCase(),
          nameAr: currencyName.trim(),
          decimals: currencyDecimals,
        }),
      });
      await loadCurrencyData(rateMeta.page, true);
      closeCurrencyForm();
      notify(t("settings.createCurrencySuccess"));
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.reason === "CURRENCY_CODE_EXISTS"
          ? t("settings.currencyCodeExists")
          : cause instanceof Error
            ? cause.message
            : t("settings.createCurrencyError"),
      );
    } finally {
      setCreatingCurrency(false);
    }
  }

  async function saveRate(event: FormEvent) {
    event.preventDefault();
    if (!rateCurrencyId) return;
    setSavingRate(true);
    setError("");
    try {
      const numericRate = Number(rate);
      if (!Number.isFinite(numericRate) || numericRate <= 0) throw new Error(t("settings.positiveRate"));
      await api("/exchange-rates", {
        method: "PUT",
        body: JSON.stringify({
          currencyId: rateCurrencyId,
          rateDate,
          rate: numericRate.toFixed(8),
          source: rateSource.trim() || null,
        }),
      });
      await loadCurrencyData(1, true);
      setRate("");
      setRateSource("");
      setSavedRateForm({ currencyId: rateCurrencyId, rateDate });
      notify(t("settings.rateSuccess"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.rateError"));
    } finally {
      setSavingRate(false);
    }
  }

  const basicsUnsaved = canManageCompanyConfiguration && draftDiffers(savedBasics, { name, timezone, makerChecker });
  const currenciesUnsaved = (canManageCurrencies && savedCurrencyIds !== null && !sameIdSet(selectedCurrencyIds, savedCurrencyIds))
    || (showCurrencyForm && Boolean(currencyCode || currencyName || currencyDecimals !== 2));
  const exchangeRatesUnsaved = canManageCurrencies && (Boolean(rate.trim() || rateSource.trim())
    || draftDiffers(savedRateForm, { currencyId: rateCurrencyId, rateDate }));
  const unsavedSectionLabels = [
    ...(childUnsaved.profileBusiness ? [t("companyProfile.businessTitle")] : []),
    ...(childUnsaved.profileCompliance ? [t("companyProfile.complianceTitle")] : []),
    ...(childUnsaved.branches ? [t("branches.title")] : []),
    ...(childUnsaved.branchAccess ? [t("branches.accessTitle")] : []),
    ...(basicsUnsaved ? [t("settings.companyBasicsTitle")] : []),
    ...(currenciesUnsaved ? [t("settings.companyCurrencies")] : []),
    ...(exchangeRatesUnsaved ? [t("settings.exchangeRates")] : []),
  ];

  if (loading) return <Spinner label={t("settings.loading")} />;

  return (
    <section className="workspace-page">
      <PageHeader kicker={t("settings.kicker")} title={t("settings.title")} description={t("settings.description")} />

      {unsavedSectionLabels.length > 0 && (
        <p className="settings-unsaved-summary" role="status">
          {t("settings.unsavedSections", {
            sections: new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(unsavedSectionLabels),
          })}
        </p>
      )}

      {error && <div className="form-error" role="alert">{error}</div>}

      <CompanyProfilePanel notify={notify} onUnsavedChange={reportUnsaved} />

      <BranchesPanel notify={notify} onUnsavedChange={reportUnsaved} />

      <EInvoicingPanel notify={notify} />

      {canViewCompanyConfiguration && company && <form className="settings-card company-basics-card" onSubmit={submitCompany}>
        <div className="card-heading">
          <div>
            <div className="settings-section-title"><h2>{t("settings.companyBasicsTitle")}</h2>{basicsUnsaved && <UnsavedSectionBadge />}</div>
            <p>{t("settings.companyBasicsDescription")}</p>
          </div>
        </div>
        <div className="form-grid">
          <label>
            <span>{t("settings.companyName")}</span>
            <input value={name} onChange={(event) => setName(event.target.value)} disabled={!canManageCompanyConfiguration} required />
          </label>
          <label>
            <span>{t("settings.timezone")}</span>
            <TimeZoneSelect value={timezone} onChange={setTimezone} ariaLabel={t("settings.timezone")} disabled={!canManageCompanyConfiguration} required />
          </label>
          <div className="static-field">
            <span>{t("settings.baseCurrency")}</span>
            <strong>{company.baseCurrency.code} — {localizedReferenceName(company.baseCurrency)}</strong>
            <small>{t("settings.baseCurrencyFixedNote")}</small>
          </div>
          <label className="check-field full setting-switch">
            <input type="checkbox" checked={makerChecker} onChange={(event) => setMakerChecker(event.target.checked)} disabled={!canManageCompanyConfiguration} aria-describedby={!canManageCompanyConfiguration ? "maker-checker-read-only-note" : undefined} />
            <span>
              <strong>{t("settings.makerChecker")}</strong>
              <small>{t("settings.makerCheckerDescription")}</small>
              {!canManageCompanyConfiguration && <small id="maker-checker-read-only-note">{t("settings.makerCheckerReadOnlyNote")}</small>}
            </span>
          </label>
        </div>
        {canManageCompanyConfiguration && <div className="form-actions">
          <Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("settings.save")}</Button>
        </div>}
      </form>}

      {canManageBankReconciliation && <BankReconciliationSettingsPanel notify={notify} />}

      {canManageSalesShortage && <SalesOrderShortageSettingsPanel notify={notify} />}

      {canViewCurrencies && <section className="settings-card currency-settings-card">
        <div className="card-heading">
          <div>
            <div className="settings-section-title"><h2>{t("settings.companyCurrencies")}</h2>{currenciesUnsaved && <UnsavedSectionBadge />}</div>
            <p>{t("settings.companyCurrenciesDescription")}</p>
          </div>
          {canCreateCurrencies && <Button
            type="button"
            variant="secondary"
            icon="plus"
            aria-expanded={showCurrencyForm}
            onClick={() => setShowCurrencyForm((current) => !current)}
          >
            {t("settings.createCurrency")}
          </Button>}
        </div>
        {showCurrencyForm && (
          <form className="currency-create-form" onSubmit={createCurrency}>
            <p>{t("settings.createCurrencyDescription")}</p>
            <label>
              <span>{t("settings.currencyCode")}</span>
              <input
                dir="ltr"
                value={currencyCode}
                onChange={(event) => setCurrencyCode(event.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3))}
                minLength={3}
                maxLength={3}
                pattern="[A-Z]{3}"
                placeholder="XYE"
                aria-describedby="currency-code-hint"
                required
              />
              <small id="currency-code-hint">{t("settings.currencyCodeHint")}</small>
            </label>
            <label>
              <span>{t("settings.currencyName")}</span>
              <input value={currencyName} onChange={(event) => setCurrencyName(event.target.value)} minLength={2} maxLength={100} placeholder={t("settings.currencyNamePlaceholder")} required />
            </label>
            <label>
              <span>{t("settings.decimalPlaces")}</span>
              <input dir="ltr" type="number" min={0} max={8} step={1} value={currencyDecimals} onChange={(event) => setCurrencyDecimals(Number(event.target.value))} required />
            </label>
            <div className="currency-create-actions">
              <Button type="button" variant="ghost" disabled={creatingCurrency} onClick={closeCurrencyForm}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={creatingCurrency || currencyCode.length !== 3}>{creatingCurrency ? t("settings.creatingCurrency") : t("settings.createCurrencySubmit")}</Button>
            </div>
          </form>
        )}
        <div className="currency-selection-grid">
          {currencies.map((currency) => {
            const checked = selectedCurrencyIds.includes(currency.id) || currency.isBase;
            return (
              <label className={`currency-option${currency.isBase ? " base" : ""}`} key={currency.id}>
                <input type="checkbox" checked={checked} disabled={currency.isBase || !canManageCurrencies} onChange={() => toggleCurrency(currency)} />
                <span>
                  <strong dir="ltr">{currency.code}</strong>
                  <small>{localizedReferenceName(currency)}{currency.isBase ? ` — ${t("settings.baseCurrencySuffix")}` : ""}</small>
                  {currency.isCustom && <small className="currency-custom-badge">{t("settings.customCurrencySuffix")}</small>}
                  {!currency.isBase && currency.latestExchangeRate && (
                    <small>{t("settings.latestRate", { rate: formatExchangeRateForDisplay(currency.latestExchangeRate), date: currency.latestExchangeRateDate ?? "—" })}</small>
                  )}
                </span>
              </label>
            );
          })}
        </div>
        {canManageCurrencies && <div className="form-actions">
          <Button type="button" disabled={savingCurrencies} onClick={() => void saveCurrencies()}>
            {savingCurrencies ? t("common.saving") : t("settings.saveCurrencies")}
          </Button>
        </div>}
      </section>}

      {canViewCurrencies && <section className="settings-card currency-settings-card">
        <div className="card-heading">
          <div>
            <div className="settings-section-title"><h2>{t("settings.exchangeRates")}</h2>{exchangeRatesUnsaved && <UnsavedSectionBadge />}</div>
            <p>{t("settings.exchangeRatesDescription")}</p>
          </div>
        </div>
        {enabledForeignCurrencies.length === 0 ? (
          <p className="currency-empty">{t("settings.enableForeignCurrency")}</p>
        ) : canManageCurrencies ? (
          <form className="exchange-rate-form" onSubmit={saveRate}>
            <label>
              <span>{t("settings.currency")}</span>
              <select value={rateCurrencyId} onChange={(event) => setRateCurrencyId(event.target.value)} required>
                {enabledForeignCurrencies.map((currency) => <option key={currency.id} value={currency.id}>{currency.code} — {localizedReferenceName(currency)}</option>)}
              </select>
            </label>
            <label>
              <span>{t("settings.rateDate")}</span>
              <input type="date" value={rateDate} onChange={(event) => setRateDate(event.target.value)} required />
            </label>
            <label>
              <span>{t("settings.rate")}</span>
              <input dir="ltr" type="number" min="0.00000001" step="0.00000001" value={rate} onChange={(event) => setRate(event.target.value)} placeholder="3.75" required />
            </label>
            <label>
              <span>{t("settings.sourceOptional")}</span>
              <input value={rateSource} onChange={(event) => setRateSource(event.target.value)} maxLength={100} placeholder={t("settings.sourcePlaceholder")} />
            </label>
            <div className="form-actions">
              <Button type="submit" disabled={savingRate}>{savingRate ? t("common.saving") : t("settings.saveRate")}</Button>
            </div>
          </form>
        ) : null}

        <div className="data-table-wrap currency-rates-table" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
          <table className="data-table">
            <thead><tr><th>{t("settings.currency")}</th><th>{t("settings.date")}</th><th>{t("settings.rate")}</th><th>{t("settings.source")}</th><th>{t("settings.lastUpdated")}</th></tr></thead>
            <tbody>
              {rates.map((item) => (
                <tr key={item.id}>
                  <td><strong dir="ltr">{item.currency.code}</strong><small>{localizedReferenceName(item.currency)}</small></td>
                  <td>{item.rateDate}</td>
                  <td dir="ltr" title={item.rate}>{formatExchangeRateForDisplay(item.rate)}</td>
                  <td>{item.source || "—"}</td>
                  <td>{item.updatedBy.displayName}<small>{formatDateTime(item.updatedAt)}</small></td>
                </tr>
              ))}
              {rates.length === 0 && <tr><td colSpan={5}>{t("settings.noRates")}</td></tr>}
            </tbody>
          </table>
        </div>
        {rateMeta.totalPages > 1 && (
          <div className="currency-rate-pagination">
            <Button type="button" variant="secondary" disabled={rateMeta.page <= 1} onClick={() => void loadCurrencyData(rateMeta.page - 1, true)}>{t("common.previous")}</Button>
            <span>{t("settings.pageOf", { page: formatNumber(rateMeta.page), totalPages: formatNumber(rateMeta.totalPages) })}</span>
            <Button type="button" variant="secondary" disabled={rateMeta.page >= rateMeta.totalPages} onClick={() => void loadCurrencyData(rateMeta.page + 1, true)}>{t("common.next")}</Button>
          </div>
        )}
      </section>}
    </section>
  );
}
