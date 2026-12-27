import { FormEvent, useMemo, useState } from "react";
import { api, idempotencyKey } from "../api";
import type { ElectronicPayment } from "../electronic-payments";
import { useI18n } from "../i18n";
import type { PageMeta, SubscriptionPlanVersion, SubscriptionSnapshot } from "../types";
import { Button } from "../ui";
import { PublicPlanListingReview } from "../PublicPlanListingReview";
import type { Notice, CatalogModule, PlanDetail } from "./platform-subscriptions-page-shared";
import { localDateTime, localDateTimeFrom, optionalMoney, optionalLimit, availableCatalogModuleIds, catalogClosure, removableCatalogModules, toggleOptionalClosure } from "./platform-subscriptions-page-shared";

export function PlanEditor({ plan, modules, busy, t, onSaved, onPublish, onToggle, onNewDraft, onPublicListing }: { plan: PlanDetail; modules: CatalogModule[]; busy: boolean; t: ReturnType<typeof useI18n>["t"]; onSaved: () => Promise<void>; onPublish: (version: SubscriptionPlanVersion) => Promise<void>; onToggle: () => Promise<void>; onNewDraft: () => Promise<void>; onPublicListing: (version: SubscriptionPlanVersion) => Promise<void> }) {
  const draft = plan.versions.find((version) => version.publicationStatus === "DRAFT");
  return <><header><div><h2>{plan.code}</h2><p>{plan.active ? t("common.active") : t("common.inactive")}</p></div><div className="row-actions"><Button variant="secondary" disabled={busy} onClick={() => void onToggle()}>{plan.active ? t("common.deactivate") : t("common.activate")}</Button>{!draft && <Button disabled={busy} onClick={() => void onNewDraft()}>{t("platformSubscriptions.newVersion")}</Button>}</div></header>
    {draft ? <DraftForm key={draft.id} draft={draft} modules={modules} t={t} onSaved={onSaved} onPublish={onPublish} /> : <div className="subscription-version-list">{plan.versions.map((version) => <article key={version.id}><strong>{version.displayName} · {t("subscription.versionLabel", { value1: version.versionNumber })}</strong><span>{t("platformSubscriptions.publishedImmutable")}</span></article>)}</div>}
    <PublicPlanListingReview plan={plan} busy={busy} onPublicListing={onPublicListing} />
  </>;
}

export function DraftForm({ draft, modules, t, onSaved, onPublish }: { draft: SubscriptionPlanVersion; modules: CatalogModule[]; t: ReturnType<typeof useI18n>["t"]; onSaved: () => Promise<void>; onPublish: (version: SubscriptionPlanVersion) => Promise<void> }) {
  const [value, setValue] = useState(() => draftToForm(draft));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selected = new Set(value.modules.map((module) => module.moduleId));
  const availableModuleIds = useMemo(() => availableCatalogModuleIds(modules), [modules]);
  function set(key: string, next: string) { setValue((current) => ({ ...current, [key]: next })); }
  function toggle(module: CatalogModule) {
    setValue((current) => {
      const currentIds = new Set(current.modules.map((item) => item.moduleId));
      if (currentIds.has(module.id)) {
        const removed = removableCatalogModules(modules, currentIds, module.id);
        return { ...current, modules: current.modules.filter((item) => !removed.has(item.moduleId)) };
      }
      const closure = catalogClosure(modules, [module.id]);
      return { ...current, modules: [
        ...current.modules,
        ...[...closure].filter((id) => !currentIds.has(id)).map((moduleId) => ({
          moduleId, selectionMode: "INCLUDED" as const, additionalRecurringFee: null,
        })),
      ] };
    });
  }
  function configureModule(moduleId: string, selectionMode: "INCLUDED" | "OPTIONAL", additionalRecurringFee?: string) {
    setValue((current) => ({ ...current, modules: current.modules.map((item) => item.moduleId === moduleId
      ? { ...item, selectionMode, additionalRecurringFee: selectionMode === "INCLUDED" ? null : (additionalRecurringFee ?? item.additionalRecurringFee ?? "0.0000") }
      : item) }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError("");
    try { await api(`/platform/subscription-plan-versions/${draft.id}`, { method: "PUT", body: JSON.stringify(formPayload(value, draft.version)) }); await onSaved(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); }
    finally { setSaving(false); }
  }
  return <form className="subscription-draft-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid">
    <label><span>{t("platformSubscriptions.name")}</span><input value={value.displayName} onChange={(event) => set("displayName", event.target.value)} required /></label>
    <label><span>{t("platformSubscriptions.currency")}</span><input dir="ltr" value={value.currencyCode} onChange={(event) => set("currencyCode", event.target.value.toUpperCase())} required /></label>
    <label><span>{t("platformSubscriptions.billingCycle")}</span><select value={value.billingCycle} onChange={(event) => set("billingCycle", event.target.value)}><option value="MONTHLY">{t("subscription.cycle.MONTHLY")}</option><option value="QUARTERLY">{t("subscription.cycle.QUARTERLY")}</option><option value="ANNUAL">{t("subscription.cycle.ANNUAL")}</option></select></label>
    <label><span>{t("platformSubscriptions.recurringFee")}</span><input dir="ltr" value={value.recurringFee} placeholder={t("subscription.unpriced")} onChange={(event) => set("recurringFee", event.target.value)} /></label>
    <label><span>{t("subscription.users")}</span><input dir="ltr" type="number" min="0" value={value.includedUsers} onChange={(event) => set("includedUsers", event.target.value)} /></label>
    <label><span>{t("platformSubscriptions.extraUserPrice")}</span><input dir="ltr" value={value.pricePerAdditionalUser} placeholder={t("subscription.notConfigured")} onChange={(event) => set("pricePerAdditionalUser", event.target.value)} /></label>
    <label><span>{t("subscription.employees")}</span><input dir="ltr" type="number" min="0" value={value.includedEmployees} onChange={(event) => set("includedEmployees", event.target.value)} /></label>
    <label><span>{t("platformSubscriptions.extraEmployeePrice")}</span><input dir="ltr" value={value.pricePerAdditionalEmployee} placeholder={t("subscription.notConfigured")} onChange={(event) => set("pricePerAdditionalEmployee", event.target.value)} /></label>
    <label><span>{t("subscription.documents")}</span><input dir="ltr" type="number" min="0" value={value.includedPostedDocuments} onChange={(event) => set("includedPostedDocuments", event.target.value)} /></label>
    <label><span>{t("platformSubscriptions.extraDocumentPrice")}</span><input dir="ltr" value={value.pricePerAdditionalPostedDocument} placeholder={t("subscription.notConfigured")} onChange={(event) => set("pricePerAdditionalPostedDocument", event.target.value)} /></label>
    <label><span>{t("platformSubscriptions.taxRate")}</span><input dir="ltr" value={value.taxRate} onChange={(event) => set("taxRate", event.target.value)} required /></label>
    <label><span>{t("platformSubscriptions.paymentTerms")}</span><input dir="ltr" type="number" min="0" max="365" value={value.paymentTermsDays} onChange={(event) => set("paymentTermsDays", event.target.value)} required /></label>
    <label><span>{t("platformSubscriptions.trialDays")}</span><input dir="ltr" type="number" min="0" max="365" value={value.trialDays} onChange={(event) => set("trialDays", event.target.value)} /></label>
    <label><span>{t("platformSubscriptions.effectiveFrom")}</span><input type="datetime-local" value={value.effectiveFrom} onChange={(event) => set("effectiveFrom", event.target.value)} required /></label>
    <label><span>{t("platformSubscriptions.selfService")}</span><select value={value.selfServicePolicy} onChange={(event) => set("selfServicePolicy", event.target.value)}><option value="DISABLED">{t("subscription.policy.DISABLED")}</option><option value="REQUEST_ONLY">{t("subscription.policy.REQUEST_ONLY")}</option><option value="IMMEDIATE_FREE">{t("subscription.policy.IMMEDIATE_FREE")}</option></select></label>
  </div><label><span>{t("platformSubscriptions.descriptionLabel")}</span><textarea value={value.description} onChange={(event) => set("description", event.target.value)} /></label>
  <fieldset><legend>{t("subscription.modules")}</legend><div className="subscription-module-config-grid">{modules.filter((module) => availableModuleIds.has(module.id)).map((module) => {
    const configured = value.modules.find((item) => item.moduleId === module.id);
    const includedDependent = value.modules.some((item) => item.selectionMode === "INCLUDED" && modules.find((candidate) => candidate.id === item.moduleId)?.dependencies.some((dependency) => dependency.id === module.id));
    return <article key={module.id} className={configured ? "selected" : ""}><label><input type="checkbox" checked={selected.has(module.id)} onChange={() => toggle(module)} /><span><strong>{module.displayName}</strong><small>{module.dependencies.length ? `${t("platformSubscriptions.dependsOn")}: ${module.dependencies.map((item) => item.code).join(", ")}` : module.code}</small></span></label>{configured && <div className="module-price-controls"><select aria-label={t("platformSubscriptions.moduleMode")} value={configured.selectionMode} onChange={(event) => configureModule(module.id, event.target.value as "INCLUDED" | "OPTIONAL")}><option value="INCLUDED">{t("platformSubscriptions.includedModule")}</option><option value="OPTIONAL" disabled={includedDependent}>{t("platformSubscriptions.optionalModule")}</option></select>{configured.selectionMode === "OPTIONAL" && <input aria-label={t("platformSubscriptions.optionalModulePrice")} dir="ltr" value={configured.additionalRecurringFee ?? ""} onChange={(event) => configureModule(module.id, "OPTIONAL", event.target.value)} required />}</div>}</article>;
  })}</div></fieldset>
  <div className="row-actions"><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("common.save")}</Button><Button variant="secondary" type="button" disabled={saving} onClick={() => void onPublish(draft)}>{t("platformSubscriptions.publish")}</Button></div></form>;
}

export function CreatePlan({ modules, t, onClose, onCreated }: { modules: CatalogModule[]; t: ReturnType<typeof useI18n>["t"]; onClose: () => void; onCreated: (id: string) => Promise<void> }) {
  const [code, setCode] = useState(""); const [name, setName] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  async function submit(event: FormEvent) { event.preventDefault(); setSaving(true); setError(""); try { const result = await api<{ plan: { id: string } }>("/platform/subscription-plans", { method: "POST", body: JSON.stringify({ code: code.trim().toUpperCase(), displayName: name.trim(), description: null, billingCycle: "MONTHLY", currencyCode: "SAR", recurringFee: null, includedUsers: null, pricePerAdditionalUser: null, includedEmployees: null, pricePerAdditionalEmployee: null, includedPostedDocuments: null, pricePerAdditionalPostedDocument: null, taxRate: "0", paymentTermsDays: 0, trialDays: 0, effectiveFrom: new Date().toISOString(), selfServicePolicy: "DISABLED", modules: [] }) }); await onCreated(result.plan.id); } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); } finally { setSaving(false); } }
  return <div className="modal-backdrop" role="presentation"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="create-plan-title"><header><h2 id="create-plan-title">{t("platformSubscriptions.createPlan")}</h2><button type="button" onClick={onClose}>×</button></header><form onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<label><span>{t("platformSubscriptions.code")}</span><input dir="ltr" value={code} onChange={(event) => setCode(event.target.value)} pattern="[A-Z][A-Z0-9_]{1,79}" required /></label><label><span>{t("platformSubscriptions.name")}</span><input value={name} onChange={(event) => setName(event.target.value)} required /></label><p>{t("platformSubscriptions.createDraftNote", { value1: modules.filter((item) => item.active).length })}</p><div className="row-actions"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("common.create")}</Button></div></form></section></div>;
}

export function CompanyLifecycle({ snapshot, publishedVersions, t, notify, reload }: { snapshot: SubscriptionSnapshot; publishedVersions: SubscriptionPlanVersion[]; t: ReturnType<typeof useI18n>["t"]; notify: Notice; reload: () => Promise<void> }) {
  const [versionId, setVersionId] = useState(publishedVersions[0]?.id ?? ""); const [optionalIds, setOptionalIds] = useState<string[]>([]); const [effectiveAt, setEffectiveAt] = useState(localDateTime()); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const selectedVersion = publishedVersions.find((version) => version.id === versionId);
  const optionalModules = selectedVersion?.modules.filter((module) => module.active && module.selectionMode === "OPTIONAL") ?? [];
  async function schedule(event: FormEvent) { event.preventDefault(); if (!versionId) return; setBusy(true); setError(""); try { await api(`/platform/companies/${snapshot.company!.id}/subscription-changes`, { method: "POST", idempotencyKey: idempotencyKey("operator-subscription-change", snapshot.company!.id), body: JSON.stringify({ targetPlanVersionId: versionId, optionalModuleIds: optionalIds, effectiveAt: new Date(effectiveAt).toISOString(), subscriptionVersion: snapshot.subscription.version }) }); notify(t("platformSubscriptions.changeScheduled")); await reload(); } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); } finally { setBusy(false); } }
  async function decide(decision: "APPROVE" | "REJECT") { if (!snapshot.pending?.id) return; setBusy(true); setError(""); try { await api(`/platform/subscription-change-requests/${snapshot.pending.id}/decision`, { method: "POST", idempotencyKey: idempotencyKey("operator-subscription-decision", snapshot.pending.id), body: JSON.stringify({ decision, effectiveAt: decision === "APPROVE" ? new Date(effectiveAt).toISOString() : null, reason: decision === "REJECT" ? t("platformSubscriptions.rejectedReason") : null, subscriptionVersion: snapshot.subscription.version }) }); notify(t("platformSubscriptions.decisionSaved")); await reload(); } catch (cause) { setError(cause instanceof Error ? cause.message : t("platformSubscriptions.saveError")); } finally { setBusy(false); } }
  return <><header><div><h2>{snapshot.company!.name}</h2><p>{snapshot.current.plan.displayName} · {t(`subscription.status.${snapshot.subscription.status}`)}</p></div></header><div className="subscription-admin-company">{error && <div className="form-error" role="alert">{error}</div>}<dl className="subscription-facts"><div><dt>{t("subscription.currentPlan")}</dt><dd>{snapshot.current.plan.displayName}</dd></div><div><dt>{t("subscription.modules")}</dt><dd>{snapshot.effectiveModules.length}</dd></div></dl>{snapshot.pending && <div className="subscription-safe-note"><strong>{t("subscription.pendingChange")}</strong><span>{snapshot.pending.plan.displayName} · {snapshot.pending.quote.totalRecurringFee} {snapshot.pending.quote.currencyCode}</span><small dir="ltr">{t("platformSubscriptions.changeId")}: {snapshot.pending.id}</small><div className="row-actions"><Button disabled={busy} onClick={() => void decide("APPROVE")}>{t("common.approve")}</Button><Button disabled={busy} variant="danger" onClick={() => void decide("REJECT")}>{t("common.reject")}</Button></div></div>}<form onSubmit={schedule}><label><span>{t("platformSubscriptions.targetVersion")}</span><select value={versionId} onChange={(event) => { setVersionId(event.target.value); setOptionalIds([]); }}><option value="">{t("platformSubscriptions.choosePublishedVersion")}</option>{publishedVersions.map((version) => <option key={version.id} value={version.id}>{version.displayName} · {t("subscription.versionLabel", { value1: version.versionNumber })}</option>)}</select></label>{selectedVersion && optionalModules.length > 0 && <fieldset><legend>{t("subscription.optionalModules")}</legend><div className="subscription-option-grid">{optionalModules.map((module) => <label key={module.id}><input type="checkbox" checked={optionalIds.includes(module.id)} onChange={() => setOptionalIds((current) => toggleOptionalClosure(selectedVersion, current, module.id))} /><span><strong>{module.displayName}</strong><small>{module.additionalRecurringFee} {selectedVersion.currencyCode}</small></span></label>)}</div></fieldset>}<label><span>{t("platformSubscriptions.effectiveAt")}</span><input type="datetime-local" value={effectiveAt} onChange={(event) => setEffectiveAt(event.target.value)} required /></label><Button type="submit" disabled={busy || !versionId}>{t("platformSubscriptions.schedule")}</Button><small>{publishedVersions.length ? t("platformSubscriptions.selectedCatalogHint") : t("platformSubscriptions.selectPlanFirst")}</small></form></div></>;
}

export function RefundDialog({ payment, busy, t, onClose, onSubmit }: {
  payment: ElectronicPayment;
  busy: boolean;
  t: ReturnType<typeof useI18n>["t"];
  onClose: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  return <div className="modal-backdrop" role="presentation"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="refund-payment-title"><header><div><h2 id="refund-payment-title">{t("platformPayments.refundTitle")}</h2><p dir="ltr">{payment.invoiceNumber}</p></div><button type="button" aria-label={t("common.close")} onClick={onClose}>×</button></header><form onSubmit={(event) => { event.preventDefault(); void onSubmit(reason.trim()); }}><label><span>{t("platformPayments.refundReason")}</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} required /></label><p className="subscription-safe-note">{t("platformPayments.refundSafety")}</p><div className="row-actions"><Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" variant="danger" disabled={busy || reason.trim().length < 3}>{busy ? t("common.saving") : t("platformPayments.refund")}</Button></div></form></section></div>;
}

export function draftToForm(draft: SubscriptionPlanVersion) { return { displayName: draft.displayName, description: draft.description ?? "", billingCycle: draft.billingCycle, currencyCode: draft.currencyCode, recurringFee: draft.recurringFee ?? "", includedUsers: draft.includedUsers?.toString() ?? "", pricePerAdditionalUser: draft.pricePerAdditionalUser ?? "", includedEmployees: draft.includedEmployees?.toString() ?? "", pricePerAdditionalEmployee: draft.pricePerAdditionalEmployee ?? "", includedPostedDocuments: draft.includedPostedDocuments?.toString() ?? "", pricePerAdditionalPostedDocument: draft.pricePerAdditionalPostedDocument ?? "", taxRate: draft.taxRate, paymentTermsDays: draft.paymentTermsDays.toString(), trialDays: draft.trialDays.toString(), effectiveFrom: localDateTimeFrom(draft.effectiveFrom), selfServicePolicy: draft.selfServicePolicy, modules: draft.modules.map((module) => ({ moduleId: module.id, selectionMode: module.selectionMode, additionalRecurringFee: module.additionalRecurringFee })) }; }
export function formPayload(value: ReturnType<typeof draftToForm>, version: number) { return { displayName: value.displayName.trim(), description: value.description.trim() || null, billingCycle: value.billingCycle, currencyCode: value.currencyCode, recurringFee: optionalMoney(value.recurringFee), includedUsers: optionalLimit(value.includedUsers), pricePerAdditionalUser: optionalMoney(value.pricePerAdditionalUser), includedEmployees: optionalLimit(value.includedEmployees), pricePerAdditionalEmployee: optionalMoney(value.pricePerAdditionalEmployee), includedPostedDocuments: optionalLimit(value.includedPostedDocuments), pricePerAdditionalPostedDocument: optionalMoney(value.pricePerAdditionalPostedDocument), taxRate: value.taxRate.trim(), paymentTermsDays: Number(value.paymentTermsDays), trialDays: Number(value.trialDays), effectiveFrom: new Date(value.effectiveFrom).toISOString(), selfServicePolicy: value.selfServicePolicy, modules: value.modules, version }; }
export function Pager({ meta, onPage, t }: { meta: PageMeta; onPage: (page: number) => void; t: ReturnType<typeof useI18n>["t"] }) { return <div className="pagination"><Button variant="ghost" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>{t("common.previous")}</Button><span>{meta.page} / {Math.max(meta.totalPages, 1)}</span><Button variant="ghost" disabled={meta.page >= meta.totalPages} onClick={() => onPage(meta.page + 1)}>{t("common.next")}</Button></div>; }
