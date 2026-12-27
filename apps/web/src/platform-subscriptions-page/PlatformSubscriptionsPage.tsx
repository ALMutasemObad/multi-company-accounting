import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, idempotencyKey } from "../api";
import { formatCurrencyDecimal } from "../decimal-format";
import { canRefundElectronicPayment, electronicPaymentStates, type BillingPage, type ElectronicPayment, type ElectronicPaymentState } from "../electronic-payments";
import { useI18n } from "../i18n";
import type { PageMeta, SubscriptionPlanVersion, SubscriptionSnapshot } from "../types";
import { Button, PageHeader, Spinner } from "../ui";
import type { Notice, CatalogModule, PlanRow, PlanDetail, SubscriptionRow } from "./platform-subscriptions-page-shared";
import { emptyMeta } from "./platform-subscriptions-page-shared";
import { PlanEditor, CreatePlan, CompanyLifecycle, RefundDialog, Pager } from "./PlanEditors";

export function PlatformSubscriptionsPage({ notify }: { notify: Notice }) {
  const { formatDateTime, intlLocale, t } = useI18n();
  const [tab, setTab] = useState<"plans" | "subscriptions" | "payments">("plans");
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [planMeta, setPlanMeta] = useState(emptyMeta);
  const [modules, setModules] = useState<CatalogModule[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRow[]>([]);
  const [subscriptionMeta, setSubscriptionMeta] = useState(emptyMeta);
  const [selectedPlan, setSelectedPlan] = useState<PlanDetail | null>(null);
  const [selectedCompany, setSelectedCompany] = useState<SubscriptionSnapshot | null>(null);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [operatorPayments, setOperatorPayments] = useState<ElectronicPayment[]>([]);
  const [operatorPaymentMeta, setOperatorPaymentMeta] = useState(emptyMeta);
  const [operatorPaymentState, setOperatorPaymentState] = useState<"ALL" | ElectronicPaymentState>("ALL");
  const [operatorCompanyId, setOperatorCompanyId] = useState("");
  const [appliedPaymentState, setAppliedPaymentState] = useState<"ALL" | ElectronicPaymentState>("ALL");
  const [appliedCompanyId, setAppliedCompanyId] = useState("");
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [paymentProviderAvailable, setPaymentProviderAvailable] = useState(false);
  const [refundTarget, setRefundTarget] = useState<ElectronicPayment | null>(null);
  const [refundBusy, setRefundBusy] = useState(false);

  const loadPlans = useCallback(async (page = 1, term = "") => {
    const response = await api<{ plans: PlanRow[]; meta: PageMeta }>(`/platform/subscription-plans?page=${page}&pageSize=20&search=${encodeURIComponent(term)}&active=ALL&publicationStatus=ALL`);
    setPlans(response.plans); setPlanMeta(response.meta);
  }, []);
  const loadSubscriptions = useCallback(async (page = 1, term = "") => {
    const response = await api<{ subscriptions: SubscriptionRow[]; meta: PageMeta }>(`/platform/subscriptions?page=${page}&pageSize=20&search=${encodeURIComponent(term)}&status=ALL`);
    setSubscriptions(response.subscriptions); setSubscriptionMeta(response.meta);
  }, []);
  const loadOperatorPayments = useCallback(async (
    page = 1,
    state: "ALL" | ElectronicPaymentState = appliedPaymentState,
    companyId = appliedCompanyId,
  ) => {
    const query = new URLSearchParams({ page: String(page), pageSize: "20", state });
    if (companyId.trim()) query.set("companyId", companyId.trim());
    const response = await api<BillingPage<ElectronicPayment>>(`/platform/electronic-payments?${query}`);
    setOperatorPayments(response.items); setOperatorPaymentMeta(response.meta); setPaymentProviderAvailable(response.provider.available);
  }, [appliedCompanyId, appliedPaymentState]);
  const loadInitial = useCallback(async () => {
    setError("");
    try {
      const [moduleResponse] = await Promise.all([
        api<{ modules: CatalogModule[] }>("/platform/subscription-modules"),
        loadPlans(), loadSubscriptions(),
      ]);
      setModules(moduleResponse.modules);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("platformSubscriptions.loadError"));
    } finally { setLoading(false); }
  }, [loadPlans, loadSubscriptions, t]);
  useEffect(() => { void loadInitial(); }, [loadInitial]);

  async function openPlan(id: string) {
    setBusy(true); setError("");
    try { setSelectedPlan((await api<{ plan: PlanDetail }>(`/platform/subscription-plans/${id}`)).plan); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.loadError")); }
    finally { setBusy(false); }
  }
  async function openCompany(id: string) {
    setBusy(true); setError("");
    try { setSelectedCompany(await api<SubscriptionSnapshot>(`/platform/companies/${id}/subscription?page=1&pageSize=20`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.loadError")); }
    finally { setBusy(false); }
  }
  async function refreshSelectedPlan() {
    if (!selectedPlan) return;
    await openPlan(selectedPlan.id); await loadPlans(planMeta.page, appliedSearch);
  }
  async function updatePlanStatus() {
    if (!selectedPlan) return;
    setBusy(true);
    try {
      await api(`/platform/subscription-plans/${selectedPlan.id}`, { method: "PATCH", body: JSON.stringify({ active: !selectedPlan.active, version: selectedPlan.version }) });
      notify(t("platformSubscriptions.planStatusSaved")); await refreshSelectedPlan();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); }
    finally { setBusy(false); }
  }
  async function createNextDraft() {
    if (!selectedPlan) return;
    setBusy(true);
    try {
      await api(`/platform/subscription-plans/${selectedPlan.id}/versions`, { method: "POST" });
      notify(t("platformSubscriptions.draftCreated")); await refreshSelectedPlan();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); }
    finally { setBusy(false); }
  }
  async function publish(version: SubscriptionPlanVersion) {
    setBusy(true);
    try {
      await api(`/platform/subscription-plan-versions/${version.id}/publish`, { method: "POST", body: JSON.stringify({ version: version.version }) });
      notify(t("platformSubscriptions.published")); await refreshSelectedPlan();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.publishError")); }
    finally { setBusy(false); }
  }
  async function setPublicListing(version: SubscriptionPlanVersion) {
    setBusy(true); setError("");
    try {
      await api(`/platform/subscription-plan-versions/${version.id}/public-listing`, {
        method: "PUT", body: JSON.stringify({ publiclyListed: !version.publiclyListed, version: version.version }),
      });
      notify(t("publicPlans.listingSaved")); await refreshSelectedPlan();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); }
    finally { setBusy(false); }
  }
  async function searchNow(event: FormEvent) {
    event.preventDefault(); setLoading(true); setError("");
    setAppliedSearch(search);
    try { if (tab === "plans") await loadPlans(1, search); else await loadSubscriptions(1, search); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.loadError")); }
    finally { setLoading(false); }
  }

  async function selectTab(next: "plans" | "subscriptions" | "payments") {
    setTab(next);
    if (next !== "payments") return;
    setPaymentsLoading(true); setPaymentError("");
    try { await loadOperatorPayments(1); }
    catch (cause) { setPaymentError(cause instanceof Error ? cause.message : t("platformPayments.loadError")); }
    finally { setPaymentsLoading(false); }
  }

  async function filterPayments(event: FormEvent) {
    event.preventDefault(); setPaymentsLoading(true); setPaymentError("");
    setAppliedPaymentState(operatorPaymentState); setAppliedCompanyId(operatorCompanyId.trim());
    try { await loadOperatorPayments(1, operatorPaymentState, operatorCompanyId); }
    catch (cause) { setPaymentError(cause instanceof Error ? cause.message : t("platformPayments.loadError")); }
    finally { setPaymentsLoading(false); }
  }

  async function pageOperatorPayments(page: number) {
    setPaymentsLoading(true); setPaymentError("");
    try { await loadOperatorPayments(page); }
    catch (cause) { setPaymentError(cause instanceof Error ? cause.message : t("platformPayments.loadError")); }
    finally { setPaymentsLoading(false); }
  }

  async function refundPayment(reason: string) {
    if (!refundTarget) return;
    setRefundBusy(true); setPaymentError("");
    try {
      await api(`/platform/electronic-payments/${refundTarget.id}/refund`, {
        method: "POST",
        idempotencyKey: idempotencyKey("platform-payment-refund", refundTarget.id),
        body: JSON.stringify({ version: refundTarget.version, reason }),
      });
      setRefundTarget(null);
      notify(t("platformPayments.refunded"));
      await loadOperatorPayments(operatorPaymentMeta.page);
    } catch (cause) {
      setPaymentError(cause instanceof Error ? cause.message : t("platformPayments.refundError"));
    } finally { setRefundBusy(false); }
  }

  if (loading) return <Spinner label={t("platformSubscriptions.loading")} />;
  return <section className="workspace-page platform-subscriptions-page">
    <PageHeader kicker={t("platformSubscriptions.kicker")} title={t("platformSubscriptions.title")} description={t("platformSubscriptions.description")} actions={tab === "plans" ? <Button onClick={() => setShowCreate(true)} icon="plus">{t("platformSubscriptions.createPlan")}</Button> : undefined} />
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="subscription-admin-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === "plans"} className={tab === "plans" ? "active" : ""} onClick={() => void selectTab("plans")}>{t("platformSubscriptions.plans")}</button>
      <button type="button" role="tab" aria-selected={tab === "subscriptions"} className={tab === "subscriptions" ? "active" : ""} onClick={() => void selectTab("subscriptions")}>{t("platformSubscriptions.subscriptions")}</button>
      <button type="button" role="tab" aria-selected={tab === "payments"} className={tab === "payments" ? "active" : ""} onClick={() => void selectTab("payments")}>{t("platformPayments.tab")}</button>
    </div>
    {tab !== "payments" && <form className="toolbar" onSubmit={searchNow}><label className="search-field"><span>{t("common.search")}</span><input value={search} onChange={(event) => setSearch(event.target.value)} /></label><Button type="submit" variant="secondary">{t("common.search")}</Button></form>}
    {tab === "plans" ? <div className="subscription-admin-layout">
      <section className="panel platform-list-panel"><header><div><h2>{t("platformSubscriptions.catalog")}</h2><p>{t("platformSubscriptions.catalogDescription")}</p></div><span>{planMeta.total}</span></header>
        {plans.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("platformSubscriptions.plan")}</th><th>{t("platformSubscriptions.publication")}</th><th>{t("platformSubscriptions.updated")}</th></tr></thead><tbody>{plans.map((plan) => <tr key={plan.id} onClick={() => void openPlan(plan.id)} className={selectedPlan?.id === plan.id ? "selected-row" : ""}><td><button type="button" className="public-offers-plan-open" disabled={busy} onClick={(event) => { event.stopPropagation(); void openPlan(plan.id); }}>{plan.latestVersion?.displayName ?? plan.code}</button><small>{plan.code} · {plan.active ? t("common.active") : t("common.inactive")}</small></td><td>{plan.latestVersion ? t(`platformSubscriptions.publication.${plan.latestVersion.publicationStatus}` as never) : "—"}</td><td>{formatDateTime(plan.updatedAt)}</td></tr>)}</tbody></table></div> : <div className="empty-state"><h3>{t("platformSubscriptions.noPlans")}</h3><p>{t("platformSubscriptions.noPlansDescription")}</p></div>}
        <Pager meta={planMeta} onPage={(page) => void loadPlans(page, appliedSearch)} t={t} />
      </section>
      <section className="panel subscription-admin-detail">{busy ? <Spinner /> : selectedPlan ? <PlanEditor plan={selectedPlan} modules={modules} busy={busy} t={t} onSaved={refreshSelectedPlan} onPublish={publish} onToggle={updatePlanStatus} onNewDraft={createNextDraft} onPublicListing={setPublicListing} /> : <div className="empty-state"><h3>{t("platformSubscriptions.selectPlan")}</h3><p>{t("platformSubscriptions.selectPlanDescription")}</p></div>}</section>
    </div> : tab === "subscriptions" ? <div className="subscription-admin-layout">
      <section className="panel platform-list-panel"><header><div><h2>{t("platformSubscriptions.companySubscriptions")}</h2><p>{t("platformSubscriptions.companySubscriptionsDescription")}</p></div><span>{subscriptionMeta.total}</span></header>
        {subscriptions.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("platformSubscriptions.company")}</th><th>{t("subscription.status")}</th><th>{t("subscription.currentPlan")}</th></tr></thead><tbody>{subscriptions.map((item) => <tr key={item.company.id} onClick={() => void openCompany(item.company.id)} className={selectedCompany?.company?.id === item.company.id ? "selected-row" : ""}><td>{item.company.name}<small>{item.company.code}</small></td><td>{item.status}</td><td>{item.recordedPlan.displayName}</td></tr>)}</tbody></table></div> : <div className="empty-state"><h3>{t("platformSubscriptions.noSubscriptions")}</h3><p>{t("platformSubscriptions.noSubscriptionsDescription")}</p></div>}
        <Pager meta={subscriptionMeta} onPage={(page) => void loadSubscriptions(page, appliedSearch)} t={t} />
      </section>
      <section className="panel subscription-admin-detail">{busy ? <Spinner /> : selectedCompany ? <CompanyLifecycle snapshot={selectedCompany} publishedVersions={selectedPlan?.versions.filter((version) => version.publicationStatus === "PUBLISHED") ?? []} t={t} notify={notify} reload={() => openCompany(selectedCompany.company!.id)} /> : <div className="empty-state"><h3>{t("platformSubscriptions.selectCompany")}</h3><p>{t("platformSubscriptions.selectCompanyDescription")}</p></div>}</section>
    </div> : <section className="panel platform-payment-panel">
      <header><div><h2>{t("platformPayments.title")}</h2><p>{t("platformPayments.description")}</p></div><span>{operatorPaymentMeta.total}</span></header>
      <form className="platform-payment-filter" onSubmit={filterPayments}>
        <label><span>{t("platformPayments.state")}</span><select value={operatorPaymentState} onChange={(event) => setOperatorPaymentState(event.target.value as "ALL" | ElectronicPaymentState)}><option value="ALL">{t("subscriptionBilling.all")}</option>{electronicPaymentStates.map((state) => <option key={state} value={state}>{t(`subscriptionBilling.paymentState.${state}`)}</option>)}</select></label>
        <label><span>{t("platformPayments.companyId")}</span><input dir="ltr" value={operatorCompanyId} onChange={(event) => setOperatorCompanyId(event.target.value)} placeholder={t("platformPayments.allCompanies")} /></label>
        <Button type="submit" variant="secondary">{t("subscriptionBilling.apply")}</Button>
      </form>
      {paymentError && <div className="form-error" role="alert">{paymentError}</div>}
      {!paymentsLoading && !paymentProviderAvailable && <div className="subscription-safe-note">{t("subscriptionBilling.providerUnavailable")}</div>}
      {paymentsLoading ? <Spinner label={t("platformPayments.loading")} /> : operatorPayments.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("platformPayments.company")}</th><th>{t("subscriptionBilling.invoice")}</th><th>{t("subscriptionBilling.amounts")}</th><th>{t("platformPayments.provider")}</th><th>{t("platformPayments.state")}</th><th>{t("subscriptionBilling.actions")}</th></tr></thead><tbody>{operatorPayments.map((payment) => <tr key={payment.id}><td><strong>{payment.companyName ?? t("platformPayments.companyFallback", { value1: payment.companyId ?? "—" })}</strong>{payment.companyId && <small dir="ltr">{payment.companyId}</small>}</td><td><strong dir="ltr">{payment.invoiceNumber}</strong><small>{formatDateTime(payment.createdAt)}</small></td><td><strong dir="ltr">{formatCurrencyDecimal(payment.amount, payment.currencyCode, intlLocale)}</strong><small dir="ltr">{t("platformPayments.minorUnits", { value1: payment.amountMinor })}</small></td><td><strong>{payment.provider}</strong><small>{payment.environment}</small></td><td><span className={`payment-state ${payment.state.toLowerCase()}`}>{t(`subscriptionBilling.paymentState.${payment.state}`)}</span>{payment.lastFailureCode && <small dir="ltr">{payment.lastFailureCode}</small>}</td><td>{paymentProviderAvailable && canRefundElectronicPayment(payment.state) && <Button variant="danger" onClick={() => setRefundTarget(payment)}>{t("platformPayments.refund")}</Button>}</td></tr>)}</tbody></table></div> : <div className="empty-state"><h3>{t("platformPayments.empty")}</h3><p>{t("platformPayments.emptyDescription")}</p></div>}
      <Pager meta={operatorPaymentMeta} onPage={(page) => void pageOperatorPayments(page)} t={t} />
    </section>}
    {showCreate && <CreatePlan modules={modules} t={t} onClose={() => setShowCreate(false)} onCreated={async (id) => { setShowCreate(false); await loadPlans(1, appliedSearch); await openPlan(id); notify(t("platformSubscriptions.created")); }} />}
    {refundTarget && <RefundDialog payment={refundTarget} busy={refundBusy} t={t} onClose={() => setRefundTarget(null)} onSubmit={refundPayment} />}
  </section>;
}
