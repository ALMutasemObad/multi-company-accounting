import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useAuthorization } from "../authorization-context";
import { useI18n } from "../i18n";
import type { CurrentAuthorization, SubscriptionCatalog, SubscriptionSnapshot } from "../types";
import { clearSubscriptionPlanPreference, subscriptionPlanForRoute, subscriptionRouteBase } from "../public-plans";
import { subscriptionRouteIntent, withoutSubscriptionPlanIntent, type SubscriptionRouteIntent } from "../subscription-route-intent";
import { resolveSubscriptionPlanSelection } from "../subscription-usage";
import { withinRequest } from "../request-scope";
import { createSubscriptionChangeAttempt, createSubscriptionChangeReview, isSubscriptionContextMismatch, rememberedSubscriptionChange, rememberSubscriptionChange, sendSubscriptionChange, subscriptionChangeAttemptMatchesCompany, subscriptionChangeFailure, subscriptionChangeFingerprint, SubscriptionContextMismatch, SUBSCRIPTION_CHANGE_READ_MS, type SubscriptionChangeRecord, type SubscriptionChangeReview } from "../subscription-change-safety";
import { type OptionalModulesInput } from "../optional-modules/OptionalModulesCatalog";
import { authorizationScope } from "../optional-modules/authorization-scope";
import type { Notice } from "./company-subscription-page-shared";

export function useCompanySubscriptionData({ notify, companyId, scope, authorization, onAuthorizationRead }: { notify: Notice; companyId: string; scope: string; authorization: CurrentAuthorization; onAuthorizationRead?: (value: CurrentAuthorization) => void }) {

  const { formatDateTime, t } = useI18n();
  const { permissionSet } = useAuthorization();
  const actorId = authorization.user.id;
  const authorizationKey = authorizationScope(authorization);
  const [moduleRead, setModuleRead] = useState<OptionalModulesInput['read']>({ state: 'loading' });
  const [snapshot, setSnapshot] = useState<SubscriptionSnapshot | null>(null);
  const [catalog, setCatalog] = useState<SubscriptionCatalog>({ plans: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 } });
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [optionalIds, setOptionalIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState<SubscriptionChangeReview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [record, setRecord] = useState<SubscriptionChangeRecord | null>(() => rememberedSubscriptionChange(scope));
  const [readSucceeded, setReadSucceeded] = useState(false);
  const readSucceededRef = useRef(false);
  // Every mount needs a fresh, authorized owner read before it may dispatch.
  // A remembered refusal must not be bypassed by remounting into a failed read.
  const [contextBlocked, setContextBlocked] = useState(true);
  const contextBlockedRef = useRef(true);
  const contextRevision = useRef(0);
  const recordRef = useRef(record);
  const command = useRef<AbortController | null>(null);
  const read = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const reviewHeading = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [selectionMissing, setSelectionMissing] = useState(false);
  const selectionInitialized = useRef(false);
  const selectionRef = useRef("");
  const selectedDefinition = useRef("");
  const catalogPageRef = useRef(1);
  const catalogRequest = useRef(0);
  const currentCatalog = useRef<SubscriptionCatalog | null>(null);
  const catalogBusy = useRef(true);
  const observedRouteIntent = useRef(subscriptionRouteIntent(location.hash)?.key ?? null);
  const pendingRouteIntent = useRef<SubscriptionRouteIntent | null>(null);
  const intentRevision = useRef(0);
  const reviewIntentRevision = useRef(-1);

  function saveRecord(next: SubscriptionChangeRecord | null) {
    recordRef.current = next;
    rememberSubscriptionChange(scope, next);
    if (mounted.current) setRecord(next);
  }
  const blockContext = useCallback(() => {
    // This latch is about the read/transport scope, not a financial outcome.
    // A late read started before this observation cannot unlock it.
    contextBlockedRef.current = true;
    ++contextRevision.current;
    readSucceededRef.current = false;
    setContextBlocked(true); setReadSucceeded(false);
    setModuleRead({ state: 'unavailable' });
    if (!recordRef.current) { setReview(null); setAcknowledged(false); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++catalogRequest.current;
      read.current?.abort();
      if (command.current && recordRef.current?.status === "sending") {
        rememberSubscriptionChange(scope, { ...recordRef.current, status: "uncertain" });
      }
      command.current?.abort();
    };
  }, [scope]);

  useEffect(() => {
    if (!review) return;
    const section = reviewHeading.current?.querySelector<HTMLElement>("section");
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "start" });
  }, [review]);

  const applyCatalog = useCallback((nextCatalog: SubscriptionCatalog) => {
    setReview(null); setAcknowledged(false);
    currentCatalog.current = nextCatalog;
    const routeChoice = pendingRouteIntent.current;
    const candidate = routeChoice ? routeChoice.planId ?? "" : selectionInitialized.current ? selectionRef.current
      : recordRef.current?.attempt.review.plan.id ?? subscriptionPlanForRoute(location.hash) ?? "";
    // Never turn an invalid/removed/missing link into the first available plan.
    const resolved = resolveSubscriptionPlanSelection(nextCatalog.plans.map((plan) => plan.id), candidate, false);
    const definition = JSON.stringify(nextCatalog.plans.find(plan => plan.id === resolved.selectedId) ?? null);
    if (resolved.selectedId !== selectionRef.current || resolved.missing || (selectedDefinition.current && selectedDefinition.current !== definition)) setOptionalIds([]);
    selectedDefinition.current = definition;
    if (routeChoice) { setSelectionMissing(resolved.missing); pendingRouteIntent.current = null; }
    else if (resolved.missing) setSelectionMissing(true);
    // Once a choice is missing, another page never selects a replacement (or restores it) implicitly.
    selectionInitialized.current = true;
    selectionRef.current = resolved.selectedId;
    setSelectedPlanId(resolved.selectedId);
    setCatalog(nextCatalog);
    catalogPageRef.current = nextCatalog.meta.page;
  }, []);

  useEffect(() => {
    const onPlanRouteChange = () => {
      const intent = subscriptionRouteIntent(location.hash);
      if (!intent) return;
      // A link cannot clear, replace, remount, or queue work behind any protected
      // attempt. Recovery keeps its original immutable body/key/review.
      if (command.current || recordRef.current) {
        pendingRouteIntent.current = null;
        // EntryPage may have saved this link as a preference. Ignoring it must
        // not leave a stored choice that reappears after recovery/remount.
        clearSubscriptionPlanPreference();
        // Consume the URL too, including duplicate events and remounts. Otherwise
        // a rejected attempt's later dismissal could expose this ignored intent.
        const nextHash = withoutSubscriptionPlanIntent(location.hash);
        if (nextHash !== location.hash) {
          history.replaceState(history.state, '', `${location.pathname}${location.search}${nextHash}`);
        }
        observedRouteIntent.current = subscriptionRouteIntent(nextHash)!.key;
        return;
      }
      // A duplicate no-plan event (including mount) must not resurrect storage.
      if (!intent.planId) clearSubscriptionPlanPreference();
      if (intent.key === observedRouteIntent.current) return;
      observedRouteIntent.current = intent.key;
      ++intentRevision.current; // Also invalidates confirmation before React renders.
      setReview(null); setAcknowledged(false); setOptionalIds([]);
      pendingRouteIntent.current = intent;
      selectionRef.current = ''; selectedDefinition.current = '';
      setSelectedPlanId(''); setSelectionMissing(false);
      if (!catalogBusy.current && currentCatalog.current) applyCatalog(currentCatalog.current);
    };
    window.addEventListener('hashchange', onPlanRouteChange);
    window.addEventListener('popstate', onPlanRouteChange);
    // Covers navigation between render and effect registration.
    onPlanRouteChange();
    return () => {
      window.removeEventListener('hashchange', onPlanRouteChange);
      window.removeEventListener('popstate', onPlanRouteChange);
    };
  }, [applyCatalog]);

  const load = useCallback(async () => {
    setModuleRead({ state: 'loading' });
    const requestId = ++catalogRequest.current;
    const startedContextRevision = contextRevision.current;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    catalogBusy.current = true;
    setCatalogLoading(true);
    readSucceededRef.current = false;
    setReadSucceeded(false);
    setError("");
    try {
      const [nextSnapshot, nextCatalog, nextAuthorization] = await withinRequest(signal => Promise.all([
        api<SubscriptionSnapshot>("/subscription?page=1&pageSize=20", { signal }).then(result => {
          if (!signal.aborted && mounted.current && !controller.signal.aborted && requestId === catalogRequest.current
            && startedContextRevision === contextRevision.current && result?.company?.id !== companyId) {
            // Observe identity before joining the catalogue result: its failure
            // must not swallow an already received company mismatch.
            blockContext();
            throw new SubscriptionContextMismatch();
          }
          return result;
        }),
        api<SubscriptionCatalog>(`/subscription/catalog?page=${catalogPageRef.current}&pageSize=100`, { signal }),
        api<CurrentAuthorization>("/auth/me", { signal }),
      ]), { signal: controller.signal, timeoutMs: SUBSCRIPTION_CHANGE_READ_MS });
      if (!mounted.current || controller.signal.aborted || requestId !== catalogRequest.current
        || startedContextRevision !== contextRevision.current) return false;
      // The owner response must identify its actual company. Capturing the tab's
      // scope alone is not proof of the cookie-backed session's current company.
      if (nextSnapshot?.company?.id !== companyId) throw new SubscriptionContextMismatch();
      if (nextAuthorization.user.id !== actorId || nextAuthorization.selectedCompany?.id !== companyId) throw new SubscriptionContextMismatch();
      if (authorizationScope(nextAuthorization) !== authorizationKey) {
        blockContext();
        onAuthorizationRead?.(nextAuthorization);
        return false;
      }
      setModuleRead({ state: 'ready', companyId, userId: actorId, authorization: nextAuthorization, snapshot: nextSnapshot });
      setSnapshot(nextSnapshot);
      applyCatalog(nextCatalog);
      contextBlockedRef.current = false;
      readSucceededRef.current = true;
      setContextBlocked(false);
      setReadSucceeded(true);
      return true;
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted && requestId === catalogRequest.current
        && startedContextRevision === contextRevision.current) {
        if (isSubscriptionContextMismatch(cause)) blockContext();
        else setModuleRead({ state: 'error' });
        setError(t("subscriptionChanges.readFailed"));
      }
      return false;
    } finally {
      if (mounted.current && requestId === catalogRequest.current) { catalogBusy.current = false; setLoading(false); setCatalogLoading(false); }
    }
  }, [applyCatalog, blockContext, companyId, actorId, authorizationKey, onAuthorizationRead, t]);

  async function pageCatalog(page: number) {
    if (command.current || recordRef.current || contextBlockedRef.current) return;
    const requestId = ++catalogRequest.current;
    read.current?.abort();
    const controller = new AbortController(); read.current = controller;
    catalogBusy.current = true;
    setReview(null); setAcknowledged(false);
    setCatalogLoading(true); setError("");
    try {
      const result = await api<SubscriptionCatalog>(`/subscription/catalog?page=${page}&pageSize=100`, { signal: controller.signal, timeoutMs: SUBSCRIPTION_CHANGE_READ_MS });
      if (mounted.current && !controller.signal.aborted && requestId === catalogRequest.current) applyCatalog(result);
    } catch {
      if (mounted.current && !controller.signal.aborted && requestId === catalogRequest.current) setError(t("subscriptionChanges.readFailed"));
    } finally {
      if (mounted.current && requestId === catalogRequest.current) { catalogBusy.current = false; setCatalogLoading(false); }
    }
  }

  useEffect(() => { void load(); }, [load]);

  const selectedPlan = useMemo(
    () => catalog.plans.find((plan) => plan.id === selectedPlanId) ?? null,
    [catalog.plans, selectedPlanId],
  );
  const optionalModules = selectedPlan?.modules.filter((module) => module.selectionMode === "OPTIONAL" && module.active) ?? [];

  function selectPlan(id: string) {
    if (command.current || recordRef.current || contextBlockedRef.current) return;
    pendingRouteIntent.current = null;
    setReview(null); setAcknowledged(false);
    selectionRef.current = id;
    selectedDefinition.current = JSON.stringify(catalog.plans.find(plan => plan.id === id) ?? null);
    setSelectionMissing(false);
    setSelectedPlanId(id);
    setOptionalIds([]);
  }

  function toggleOptional(id: string) {
    if (!selectedPlan || command.current || recordRef.current || contextBlockedRef.current) return;
    setReview(null); setAcknowledged(false);
    setOptionalIds((current) => {
      const selected = new Set(current);
      if (!selected.has(id)) {
        const byId = new Map(selectedPlan.modules.map((module) => [module.id, module]));
        const visit = (moduleId: string) => {
          const module = byId.get(moduleId);
          if (!module?.active || module.selectionMode !== "OPTIONAL" || selected.has(moduleId)) return;
          selected.add(moduleId);
          module.dependencyIds.forEach((dependencyId) => {
            if (byId.get(dependencyId)?.selectionMode === "OPTIONAL") visit(dependencyId);
          });
        };
        visit(id);
      } else {
        const removed = new Set([id]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const module of selectedPlan.modules) {
            if (module.selectionMode === "OPTIONAL" && selected.has(module.id) && !removed.has(module.id)
              && module.dependencyIds.some((dependencyId) => removed.has(dependencyId))) {
              removed.add(module.id); changed = true;
            }
          }
        }
        removed.forEach((moduleId) => selected.delete(moduleId));
      }
      return [...selected];
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!snapshot || snapshot.company?.id !== companyId || !selectedPlan || catalogBusy.current || contextBlockedRef.current
      || !readSucceededRef.current || command.current || recordRef.current || !permissionSet.has("subscriptions.manage")) return;
    if (selectedPlan.id !== selectionRef.current) return;
    setAcknowledged(false);
    reviewIntentRevision.current = intentRevision.current;
    setReview(createSubscriptionChangeReview(companyId, selectedPlan, optionalIds, snapshot.subscription.version));
  }

  async function confirm(sameAttempt = false) {
    if (command.current || catalogBusy.current || contextBlockedRef.current || !permissionSet.has("subscriptions.manage")) return;
    const previous = recordRef.current;
    if (sameAttempt ? previous?.status !== "uncertain" : Boolean(previous)) return;
    if (sameAttempt && !subscriptionChangeAttemptMatchesCompany(previous!.attempt, companyId)) {
      blockContext(); return; // Preserve old/invalid attempt bytes; never infer an identity.
    }
    if (!sameAttempt && (!review || !acknowledged || !snapshot || !selectedPlan
      || !readSucceededRef.current || review.companyId !== companyId || snapshot.company?.id !== companyId
      || subscriptionRouteIntent(location.hash)?.key !== observedRouteIntent.current
      || reviewIntentRevision.current !== intentRevision.current
      || review.fingerprint !== subscriptionChangeFingerprint(companyId, selectedPlan, optionalIds, snapshot.subscription.version))) {
      setReview(null); setAcknowledged(false); return;
    }
    const attempt = sameAttempt ? previous!.attempt : createSubscriptionChangeAttempt(review!);
    const controller = new AbortController();
    command.current = controller; // synchronous lock, before React's next render
    saveRecord({ attempt, status: "sending" });
    setSaving(true);
    readSucceededRef.current = false;
    setReadSucceeded(false);
    setError("");
    try {
      const result = await sendSubscriptionChange(attempt, companyId, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      saveRecord({ attempt, status: "succeeded", result });
      notify(t(result === "PENDING_APPROVAL" ? "subscriptionChanges.pending" : "subscriptionChanges.succeeded"));
      clearSubscriptionPlanPreference();
      if (subscriptionRouteBase(location.hash) === "#subscription") {
        const nextHash = withoutSubscriptionPlanIntent(location.hash);
        if (nextHash !== location.hash) history.replaceState(history.state, "", `${location.pathname}${location.search}${nextHash}`);
        observedRouteIntent.current = subscriptionRouteIntent(nextHash)!.key;
      }
      await load();
    } catch (cause) {
      if (mounted.current) {
        const failure = subscriptionChangeFailure(attempt, cause, previous);
        if (failure.requiresContextRead) blockContext();
        saveRecord(failure.record);
      }
    } finally {
      if (mounted.current && command.current === controller) { command.current = null; setSaving(false); }
    }
  }


  return { t, formatDateTime, actorId, moduleRead, snapshot, catalog, selectedPlanId, optionalIds, loading, saving, review, setReview, acknowledged, setAcknowledged, record, readSucceeded, error, catalogLoading, selectionMissing, contextBlocked, reviewHeading, selectedPlan, optionalModules, selectPlan, toggleOptional, submit, confirm, load, pageCatalog, command, recordRef, contextBlockedRef, catalogBusy, readSucceededRef, saveRecord };
}
