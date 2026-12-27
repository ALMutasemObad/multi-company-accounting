import { Can } from "../authorization-context";
import type { CurrentAuthorization } from "../types";
import { SubscriptionBillingCenter } from "../SubscriptionBillingCenter";
import { Button, PageHeader, Spinner } from "../ui";
import { CompanySubscriptionUsagePanel } from "../CompanySubscriptionUsagePanel";
import { SubscriptionChangeReviewDetails } from "../subscription-change-review";
import { subscriptionChangeAttemptMatchesCompany } from "../subscription-change-safety";
import { OptionalModulesCatalog } from "../optional-modules/OptionalModulesCatalog";
import { useCompanySubscriptionData } from "./use-company-subscription-data";
import { PlanPreview } from "./PlanPreview";
import { moneyText } from "./company-subscription-page-shared";
import type { Notice } from "./company-subscription-page-shared";

export function CompanySubscriptionBody({ notify, companyId, scope, authorization, onAuthorizationRead }: { notify: Notice; companyId: string; scope: string; authorization: CurrentAuthorization; onAuthorizationRead?: (value: CurrentAuthorization) => void }) {
  const { t, formatDateTime, actorId, moduleRead, snapshot, catalog, selectedPlanId, optionalIds, loading, saving, review, setReview, acknowledged, setAcknowledged, record, readSucceeded, error, catalogLoading, selectionMissing, contextBlocked, reviewHeading, selectedPlan, optionalModules, selectPlan, toggleOptional, submit, confirm, load, pageCatalog, command, recordRef, contextBlockedRef, catalogBusy, readSucceededRef, saveRecord } = useCompanySubscriptionData({ notify, companyId, scope, authorization, onAuthorizationRead });

  const attemptIdentityBlocked = Boolean(record && !subscriptionChangeAttemptMatchesCompany(record.attempt, companyId));
  const submissionBlocked = contextBlocked || attemptIdentityBlocked;
  const contextNotice = submissionBlocked && <div className="form-error subscription-context-notice" role="alert">
    <p>{t("subscriptionChanges.contextUnverified")}</p>
    {record && (record.status === "sending" || record.status === "uncertain") && <p>{t("subscriptionChanges.contextAttemptUncertain")}</p>}
    {attemptIdentityBlocked && <p>{t("subscriptionChanges.contextLegacyAttempt")}</p>}
  </div>;
  const recordRecovery = record && <div className="subscription-change-recovery" role="status" aria-live="polite">
    <p>{t(record.status === "sending" ? "subscriptionChanges.waiting" : record.status === "succeeded" ? record.result === "PENDING_APPROVAL" ? "subscriptionChanges.pending" : "subscriptionChanges.succeeded" : `subscriptionChanges.${record.status}`)}</p>
    {record.status === "uncertain" && <p>{t("subscriptionChanges.memoryLimit")}</p>}
    {record.status === "succeeded" && error && <p>{t("subscriptionChanges.reloadFailed")}</p>}
    <div className="subscription-change-actions">
      {record.status === "sending" && <Button type="button" variant="secondary" onClick={() => command.current?.abort()}>{t("subscriptionChanges.cancelWait")}</Button>}
      {record.status !== "sending" && <Button type="button" variant="secondary" disabled={saving || catalogLoading} onClick={() => void load()}>{t("subscriptionChanges.refreshOnly")}</Button>}
      {record.status === "uncertain" && <Button type="button" disabled={saving || catalogLoading || submissionBlocked} onClick={() => void confirm(true)}>{t("subscriptionChanges.retrySame")}</Button>}
      {record.status !== "sending" && record.status !== "uncertain" && <Button type="button" disabled={saving || catalogLoading || !readSucceeded || submissionBlocked} onClick={() => {
        const currentRecord = recordRef.current;
        if (contextBlockedRef.current || catalogBusy.current || command.current || !readSucceededRef.current || !currentRecord
          || !subscriptionChangeAttemptMatchesCompany(currentRecord.attempt, companyId)
          || currentRecord.status === "sending" || currentRecord.status === "uncertain") return;
        saveRecord(null); setReview(null); setAcknowledged(false);
      }}>{t("subscriptionChanges.newReview")}</Button>}
    </div>
  </div>;
  if (loading && !record) return <Spinner label={t("subscription.loading")} />;
  if (!snapshot) return (
    <section className="workspace-page subscription-page">
      <PageHeader kicker={t("subscription.kicker")} title={t("subscription.title")} description={t("subscription.description")} />
      {contextNotice}
      {loading ? <Spinner label={t("subscription.loading")} /> : <div className="error-panel" role="alert"><h3>{t("subscription.errorTitle")}</h3>{!contextBlocked && <p>{error || t("subscription.loadError")}</p>}<Button disabled={catalogLoading} onClick={() => void load()}>{t("common.retry")}</Button></div>}
      {record && <Can policy={{ permission: "subscriptions.manage" }}><section className="panel subscription-panel"><SubscriptionChangeReviewDetails review={record.attempt.review} />{recordRecovery}</section></Can>}
      <CompanySubscriptionUsagePanel />
    </section>
  );

  const current = snapshot.current;
  return (
    <section className="workspace-page subscription-page">
      <PageHeader
        kicker={t("subscription.kicker")}
        title={t("subscription.title")}
        description={t("subscription.description")}
        actions={<Button variant="secondary" disabled={saving || catalogLoading} onClick={() => void load()}>{t("common.refresh")}</Button>}
      />
      {contextNotice}
      {error && !contextBlocked && <div className="form-error" role="alert">{error}</div>}

      <div className="subscription-summary-grid">
        <article className="metric-card"><span>{t("subscription.currentPlan")}</span><strong>{current.plan.displayName}</strong><small>{current.plan.planCode} · {t("subscription.versionLabel", { value1: current.plan.versionNumber })}</small></article>
        <article className="metric-card"><span>{t("subscription.status")}</span><strong>{t(`subscription.status.${snapshot.subscription.status}`)}</strong><small>{snapshot.subscription.trialEndsAt ? t("subscription.trialUntil", { value1: formatDateTime(snapshot.subscription.trialEndsAt) }) : t("subscription.noTrial")}</small></article>
        <article className="metric-card"><span>{t("subscription.recurringFee")}</span><strong>{moneyText(current.quote.totalRecurringFee, current.quote.currencyCode, t("subscription.unpriced"))}</strong><small>{t(`subscription.cycle.${current.plan.billingCycle}`)}</small></article>
      </div>

      <CompanySubscriptionUsagePanel key={current.plan.id} />
      <OptionalModulesCatalog companyId={companyId} userId={actorId} read={moduleRead} />

      {([{ change: snapshot.pending, pending: true }, { change: snapshot.scheduled, pending: false }]).map(({ change, pending }) => change && <section key={pending ? "pending" : "scheduled"} className="panel subscription-panel subscription-attention">
        <header><div><h2>{pending ? t("subscription.pendingChange") : t("subscription.scheduledChange")}</h2><p>{pending ? t("subscription.pendingPaymentSafe") : t("subscription.effectiveOn", { value1: change.effectiveAt ? formatDateTime(change.effectiveAt) : "—" })}</p></div></header>
        <div className="subscription-change-card">
          <strong>{change.plan.displayName}</strong>
          <span>{moneyText(change.quote.totalRecurringFee, change.quote.currencyCode, t("subscription.unpriced"))}</span>
        </div>
      </section>)}

      <Can policy={{ permission: "subscriptions.manage" }}>
        <form className="panel subscription-panel subscription-change-form" onSubmit={submit}>
          <header><div><h2>{t("subscription.choosePlan")}</h2><p>{t("subscription.choosePlanDescription")}</p></div></header>
          {selectionMissing && <p className="subscription-catalog-notice" role="status">{t("subscriptionUsage.selectionMissing")}</p>}
          {catalog.plans.length ? <div className="subscription-form-body">
            <label><span>{t("subscription.plan")}</span><select disabled={catalogLoading || saving || Boolean(record) || submissionBlocked} value={selectedPlanId} onChange={(event) => selectPlan(event.target.value)}><option value="">{t("subscriptionUsage.selectPlan")}</option>{catalog.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.displayName} — {moneyText(plan.recurringFee, plan.currencyCode, t("subscription.unpriced"))}</option>)}</select></label>
            {selectedPlan && <PlanPreview plan={selectedPlan} t={t} />}
            {optionalModules.length > 0 && <fieldset disabled={catalogLoading || saving || Boolean(record) || submissionBlocked}><legend>{t("subscription.optionalModules")}</legend><div className="subscription-option-grid">{optionalModules.map((module) => <label key={module.id}><input type="checkbox" checked={optionalIds.includes(module.id)} onChange={() => toggleOptional(module.id)} /><span><strong>{module.displayName}</strong><small>{moneyText(module.additionalRecurringFee, selectedPlan!.currencyCode, t("subscriptionChanges.notConfigured"))}</small></span></label>)}</div></fieldset>}
            <div className="subscription-safe-note">{t("subscription.paymentSafety")}</div>
            {!record && <Button type="submit" disabled={!selectedPlan || saving || catalogLoading || !readSucceeded || submissionBlocked}>{t("subscriptionChanges.review")}</Button>}
          </div> : <div className="empty-state"><h3>{t("subscription.noPlans")}</h3><p>{t("subscription.noPlansDescription")}</p></div>}
          {catalog.meta.totalPages > 1 && <div className="pagination subscription-catalog-pagination">
            <Button type="button" variant="ghost" disabled={catalogLoading || saving || Boolean(record) || submissionBlocked || catalog.meta.page <= 1} onClick={() => void pageCatalog(catalog.meta.page - 1)}>{t("common.previous")}</Button>
            <span>{t("subscriptionUsage.catalogPage", { value1: catalog.meta.page, value2: catalog.meta.totalPages })}</span>
            <Button type="button" variant="ghost" disabled={catalogLoading || saving || Boolean(record) || submissionBlocked || catalog.meta.page >= catalog.meta.totalPages} onClick={() => void pageCatalog(catalog.meta.page + 1)}>{t("common.next")}</Button>
          </div>}
          {(review || record) && <div ref={reviewHeading}>
            <SubscriptionChangeReviewDetails review={record?.attempt.review ?? review!} />
            {(snapshot.pending || snapshot.scheduled) && <p>{t("subscriptionChanges.existingChange")}</p>}
            {!record && <>
              <label className="subscription-change-confirmation"><input type="checkbox" disabled={submissionBlocked} checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /><span>{t("subscriptionChanges.acknowledge")}</span></label>
              <div className="subscription-change-actions"><Button type="button" disabled={!acknowledged || catalogLoading || !readSucceeded || submissionBlocked} onClick={() => void confirm()}>{t("subscriptionChanges.confirm")}</Button><Button type="button" variant="secondary" onClick={() => { setReview(null); setAcknowledged(false); }}>{t("subscriptionChanges.edit")}</Button></div>
            </>}
          </div>}
          {recordRecovery}
        </form>
      </Can>

      <SubscriptionBillingCenter notify={notify} />

      <section className="panel subscription-panel">
        <header><div><h2>{t("subscription.history")}</h2><p>{t("subscription.historyDescription")}</p></div></header>
        {snapshot.history.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("subscription.plan")}</th><th>{t("subscription.changeState")}</th><th>{t("subscription.requestedAt")}</th><th>{t("subscription.effectiveAt")}</th></tr></thead><tbody>{snapshot.history.map((item, index) => <tr key={item.id ?? `${item.requestedAt}-${index}`}><td>{item.plan.displayName}<small>{item.plan.planCode} · {t("subscription.versionLabel", { value1: item.plan.versionNumber })}</small></td><td>{t(`subscription.changeState.${item.state}`)}</td><td>{formatDateTime(item.requestedAt)}</td><td>{item.effectiveAt ? formatDateTime(item.effectiveAt) : "—"}</td></tr>)}</tbody></table></div>
          : <div className="empty-state"><h3>{t("subscription.noHistory")}</h3><p>{t("subscription.noHistoryDescription")}</p></div>}
      </section>
    </section>
  );
}
