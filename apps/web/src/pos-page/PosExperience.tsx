import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import { posPermissionPolicies, type NavigationAccess } from "../app-navigation";
import { canUsePosBarcodeScanner, type PosBarcodeItem } from "../barcode";
import { InventoryBarcodeScanner, type InventoryBarcodeScannerHandle } from "../InventoryBarcodeScanner";
import { messageForError } from "../domain";
import { localizedReferenceName, useI18n } from "../i18n";
import { resolveLegacyCopyLocale } from "../i18n/locale-definition";
import type { ListResponse, PosCheckoutResult, PosSale } from "../types";
import { Button, PageHeader } from "../ui";
import { PosCatalog } from "../PosCatalog";
import { PosCart } from "../PosCart";
import { PosOperatingContext, type PosSaleContext } from "../PosOperatingContext";
import { addPosItem, applyPosSellingProfile, type PosDraftLine } from "../pos-experience-cart";
import { posCatalogPolicy, createPosCatalogReader, type PosCatalogItem } from "../pos-experience-catalog";
import { createBrowserPosRecovery } from "../pos-recovery-browser";
import { PosRecoveryPanel } from "../PosRecoveryPanel";
import { posDecimal, posSubtotal } from "../pos-experience-money";
import { readPosDisplayMode, savePosDisplayMode } from "../pos-experience-preferences";
import { createPosScopeController } from "../pos-scope-controller";
import { PosScopePanel } from "../PosScopePanel";
import { createCashierContextController, type CashierContextReviewed } from "../cashier-context-controller";
import { cashierContextScopeKey, type CashierContextScope } from "../cashier-context-model";
import { CashierContextPanel } from "../CashierContextPanel";
import { createPosContextReader, posContextOptionsPath, type PosContextOption } from "../pos-context-reader";
import { ReferenceCombobox } from "../ReferenceCombobox";
import { cashierContextDictionaries } from "../i18n/locales/cashier-context";
import { posScopeDictionaries } from "../i18n/locales/pos-scope";
import { RetailReceiptOutput } from "../RetailReceiptOutput";
import { createRetailReceiptTransport } from "../retail-receipt-transport";
import { initialPosReadinessFacts, readPosReadinessFacts } from "../retail-onboarding-read";
import type { RetailSetupTarget } from "../retail-onboarding-model";
import { isPosSessionDetailsComplete, posSessionCopy, PosSessionWizard } from "../PosSessionWizard";
import { PosShiftPanel } from "../PosShiftPanel";
import { PosShiftSummary } from "../PosShiftSummary";
import { PosTerminalAdmin } from "../PosTerminalAdmin";
import { PosTerminalPicker, type PosTerminal } from "../PosTerminalPicker";
import { hasPosContext, reapplyPosProfilesForCurrency, today, type Notice } from "./pos-page-shared";
import { posHistoryPanel, posReturnPanel } from "./pos-history-panel";
import { posSessionSummary } from "./pos-session-summary";

export function PosExperience({ notify, onOpenSetupTarget }: { notify: Notice; onOpenSetupTarget?: (target: RetailSetupTarget) => void }) {
  const { t, locale } = useI18n();
  const copyLocale = resolveLegacyCopyLocale(locale);
  const { permissionSet, moduleSet, user, selectedCompany, modules, permissions } = useAuthorization();
  const canCheckout = allows(permissionSet, posPermissionPolicies.checkout) && Boolean(selectedCompany);
  const canHistory = allows(permissionSet, posPermissionPolicies.history) && Boolean(selectedCompany);
  const canReturn = canHistory && allows(permissionSet, posPermissionPolicies.returns);
  const [returnSaleId, setReturnSaleId] = useState("");
  const canShift = allows(permissionSet, posPermissionPolicies.shifts) && Boolean(selectedCompany);
  const canAccess = allows(permissionSet, posPermissionPolicies.access) && Boolean(selectedCompany);
  const navigationAccess = useMemo<NavigationAccess>(() => ({ permissionSet, moduleSet,
    hasSelectedCompany: Boolean(selectedCompany), platformOperations: false }), [moduleSet, permissionSet, selectedCompany]);
  const [scopeGate] = useState(() => createPosScopeController({ userId: user.id, companyId: selectedCompany?.id ?? "" }, undefined,
    canCheckout ? "checkout" : "history"));
  const scopeState = useSyncExternalStore(scopeGate.subscribe, scopeGate.getSnapshot, scopeGate.getSnapshot);
  const [receiptOutput] = useState(() => createRetailReceiptTransport({ userId: user.id, companyId: selectedCompany?.id ?? "" }, scopeGate));
  const [catalogReader] = useState(() => createPosCatalogReader(scopeGate.request));
  const [cashier] = useState(() => createCashierContextController(createPosContextReader(scopeGate.request)));
  const cashierState = useSyncExternalStore(cashier.subscribe, cashier.getSnapshot, cashier.getSnapshot);
  const cashierScope: CashierContextScope | null = selectedCompany ? { userId: user.id, companyId: selectedCompany.id,
    authorizationRevision: JSON.stringify([permissions, modules]), permissions: [...permissionSet], modules } : null;
  const currentCashierKey = cashierContextScopeKey(cashierScope);
  const [recovery] = useState(() => createBrowserPosRecovery(async (attemptKey, signal) => {
    const envelope = await scopeGate.request<Record<string, unknown>>("/pos/checkouts/recovery", {
      method: "POST", body: JSON.stringify({ attemptKey }), signal, timeoutMs: 10_000,
    });
    // The scoped transport has verified this metadata. Remove only its one reserved
    // field; N1 still receives every other field and applies its strict decoder.
    const recoveryBody = { ...envelope }; delete recoveryBody.posContext;
    return recoveryBody;
  }));
  const recoveryState = useSyncExternalStore(recovery.subscribe, recovery.getSnapshot, recovery.getSnapshot);
  const canCatalog = canCheckout && allows(permissionSet, posCatalogPolicy);
  const canScan = canUsePosBarcodeScanner(permissionSet) && Boolean(selectedCompany);
  const [context, setContext] = useState<PosSaleContext>(() => ({
    periodId: "", currencyId: "", exchangeRate: "", documentDate: today(selectedCompany?.timezone ?? "Asia/Riyadh"), description: "",
    customerId: "", customerLabel: "", warehouseId: "", warehouseLabel: "", cashAccountId: "", cashAccountLabel: "", paymentMethod: null, referenceNumber: "", notes: "",
  }));
  const contextRef = useRef(context);
  const [lines, setLines] = useState<PosDraftLine[]>([]);
  const linesRef = useRef(lines);
  const [mode, setMode] = useState(() => readPosDisplayMode(user.id, selectedCompany?.id ?? ""));
  const [sessionWizardOpen, setSessionWizardOpen] = useState(true);
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const scanner = useRef<InventoryBarcodeScannerHandle>(null);
  const [barcodePending, setBarcodePending] = useState(0);
  const barcodePendingRef = useRef(0);
  const [profilePending, setProfilePending] = useState(0);
  const profileRequests = useRef(new Map<string, AbortController>());
  const profileCache = useRef(new Map<string, PosCatalogItem>());
  const mounted = useRef(true);
  const draftEpoch = useRef(0);
  const draftTicket = draftEpoch.current;
  const transitioning = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const [page, setPage] = useState(1);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [sales, setSales] = useState<PosSale[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [readinessRevision, setReadinessRevision] = useState(0);
  const [readiness, setReadiness] = useState(() => initialPosReadinessFacts(navigationAccess));
  const blocked = !canCheckout || scopeState.status !== "ready" || preparing || recoveryState.status !== "ready";
  const result = scopeState.status === "ready" && recoveryState.status === "confirmed" ? recoveryState.result : undefined;
  const currencyReference = cashierState.fields.currencyId.reference;
  const currencyCode = currencyReference?.id === context.currencyId ? currencyReference.code ?? "" : "";
  const pending = barcodePending + profilePending;
  const canEdit = () => mounted.current && canCheckout && scopeGate.isReady() && !transitioning.current && draftEpoch.current === draftTicket
    && recovery.getSnapshot().status === "ready";

  const updateLines = useCallback((update: (current: PosDraftLine[]) => PosDraftLine[]) => {
    const next = update(linesRef.current); linesRef.current = next; setLines(next);
  }, []);
  const patchContext = (patch: Partial<PosSaleContext>) => {
    if (!canEdit()) return;
    const next = { ...contextRef.current, ...patch }; contextRef.current = next; setContext(next);
  };
  function syncCashierLock() {
    const state = recovery.getSnapshot().status;
    cashier.setLock(!scopeGate.isReady() || state === "unknown" || state === "blocked" || state === "initializing" ? "checkout-unknown"
      : state === "confirmed" || state === "rejected" ? "checkout-completed"
      : state === "pending" || state === "checking" || transitioning.current ? "checkout-pending"
      : barcodePendingRef.current > 0 || scanner.current?.hasPending() || profileRequests.current.size > 0 ? "scan-pending" : null);
  }
  const selectTerminal = useCallback((terminal: PosTerminal) => {
    void cashier.select("warehouseId", terminal.warehouse.id);
    void cashier.select("cashBankAccountId", terminal.cashBankAccount.id);
  }, [cashier]);
  function invalidateProfile(key: string) {
    profileRequests.current.get(key)?.abort(); profileRequests.current.delete(key); setProfilePending(profileRequests.current.size); syncCashierLock();
  }
  function editLine(key: string, patch: Partial<PosDraftLine>) {
    if (!canEdit()) return;
    invalidateProfile(key);
    updateLines((current) => current.map((line) => line.key === key ? { ...line, ...patch, ...(line.priceSource === "loading" ? { priceSource: "manual" as const } : {}) } : line));
  }
  function removeLine(key: string) {
    if (!canEdit()) return;
    invalidateProfile(key); profileCache.current.delete(key); updateLines((current) => current.filter((line) => line.key !== key));
  }
  function changeCurrency(currencyId: string, isBase: boolean) {
    if (!canEdit() || currencyId === contextRef.current.currencyId) return;
    for (const request of profileRequests.current.values()) request.abort();
    profileRequests.current.clear(); setProfilePending(0);
    patchContext({ currencyId, exchangeRate: isBase ? "1.00000000" : "" });
    updateLines((current) => reapplyPosProfilesForCurrency(current, profileCache.current, currencyId));
  }

  function applyReviewed(value: CashierContextReviewed) {
    if (!canEdit() || scanner.current?.hasPending() || profileRequests.current.size > 0) return;
    const reviewed = cashier.getReviewed();
    if (!reviewed || JSON.stringify(reviewed) !== JSON.stringify(value)) return;
    const fields = cashier.getSnapshot().fields;
    const payment = fields.paymentMethodId.reference; const currency = fields.currencyId.reference;
    if (!payment || payment.id !== value.paymentMethodId || typeof payment.requiresReference !== "boolean"
      || !currency || currency.id !== value.currencyId || typeof currency.isBase !== "boolean") return;
    changeCurrency(value.currencyId, currency.isBase);
    patchContext({ periodId: value.fiscalPeriodId, documentDate: value.documentDate, warehouseId: value.warehouseId ?? "",
      warehouseLabel: fields.warehouseId.reference?.label ?? "", cashAccountId: value.cashBankAccountId,
      cashAccountLabel: fields.cashBankAccountId.reference?.label ?? "", paymentMethod: { id: payment.id, label: payment.label, requiresReference: payment.requiresReference } });
  }

  async function startCashierSale() {
    if (!mounted.current || !scopeGate.isReady() || recovery.getSnapshot().status !== "ready") return;
    cashier.setScope(cashierScope); cashier.setLock(null);
    const draft = contextRef.current;
    await cashier.startSale({ documentDate: draft.documentDate, requiresWarehouse: true,
      ...(draft.currencyId ? { draft: { documentDate: draft.documentDate, values: { warehouseId: draft.warehouseId || null,
        cashBankAccountId: draft.cashAccountId || null, paymentMethodId: draft.paymentMethod?.id ?? null, currencyId: draft.currencyId } } } : {}) });
  }

  async function afterIdentity() {
    if (!mounted.current || !scopeGate.isReady() || !canCheckout) return;
    // Rehydrate only this original scope's marker; no result/body is taken from another tab.
    recovery.activate(selectedCompany ? { userId: user.id, companyId: selectedCompany.id, canCheckout } : null);
    if (recovery.getSnapshot().status === "unknown") await recovery.check();
    else await startCashierSale();
  }

  useLayoutEffect(() => {
    mounted.current = true;
    recovery.activate(selectedCompany ? { userId: user.id, companyId: selectedCompany.id, canCheckout } : null);
    const unsubscribeRecovery = recovery.subscribe(syncCashierLock);
    const unsubscribeScope = scopeGate.subscribe(() => {
      if (!["quarantined", "checking"].includes(scopeGate.getSnapshot().status)) return;
      draftEpoch.current += 1; cashier.setScope(null);
      barcodePendingRef.current = 0; setBarcodePending(0);
      for (const request of profileRequests.current.values()) request.abort(); profileRequests.current.clear(); setProfilePending(0);
      profileCache.current.clear();
      recovery.activate(selectedCompany ? { userId: user.id, companyId: selectedCompany.id, canCheckout } : null);
      setSales([]); setCheckoutError("");
    });
    if (canAccess) void scopeGate.activate().then((ready) => { if (ready) void afterIdentity(); });
    return () => { mounted.current = false; unsubscribeRecovery(); unsubscribeScope(); scopeGate.dispose(); recovery.dispose(); cashier.dispose();
      for (const request of profileRequests.current.values()) request.abort(); profileRequests.current.clear(); profileCache.current.clear(); };
  }, [scopeGate, recovery, cashier, user.id, selectedCompany?.id, canCheckout, canAccess]);
  useEffect(() => {
    const controller = new AbortController(); setHistoryLoading(true); setHistoryError(false);
    if (!canHistory || scopeState.status !== "ready") { setHistoryLoading(false); return; }
    void scopeGate.request<ListResponse<PosSale>>(`/pos/sales?page=${page}&pageSize=10`, { signal: controller.signal, timeoutMs: 10_000 }).then((response) => {
      if (!controller.signal.aborted) { setSales(response.data); setMeta(response.meta); }
    }).catch(() => { if (!controller.signal.aborted) setHistoryError(true); }).finally(() => { if (!controller.signal.aborted) setHistoryLoading(false); });
    return () => controller.abort();
  }, [canHistory, page, historyRevision, result, scopeState.status, scopeGate]);
  useEffect(() => {
    const controller = new AbortController();
    const canProbe = canCheckout && scopeState.status === "ready" && recoveryState.status === "ready";
    setReadiness(initialPosReadinessFacts(navigationAccess, canProbe));
    if (!canProbe) return () => controller.abort();
    void readPosReadinessFacts(navigationAccess, controller.signal, scopeGate.request).then((next) => {
      if (!controller.signal.aborted && scopeGate.isReady()) setReadiness(next);
    }).catch(() => { /* Scope transitions own their quarantine UI; cancelled evidence is never published. */ });
    return () => controller.abort();
  }, [canCheckout, currentCashierKey, navigationAccess, readinessRevision, recoveryState.status, scopeGate, scopeState.status]);
  useEffect(() => {
    const needsAttention = Object.values(readiness).some((state) => ["empty", "forbidden", "timeout", "error"].includes(state))
      || ["MISSING", "CLOSED", "AMBIGUOUS", "FORBIDDEN", "TIMEOUT", "ERROR"].includes(cashierState.period.status);
    if (needsAttention) setSessionWizardOpen(true);
  }, [cashierState.period.status, readiness]);

  function addItem(item: PosBarcodeItem, catalogItem?: PosCatalogItem) {
    if (!canEdit()) return "line-limit" as const;
    const added = addPosItem(linesRef.current, item);
    if (added.status === "line-limit" || added.status === "invalid-quantity") return added.status;
    linesRef.current = added.lines; setLines(added.lines);
    if (added.status === "incremented") return added.status;
    const line = added.lines.find((value) => value.inventoryItemId === item.id)!;
    const profileCurrencyId = contextRef.current.currencyId;
    if (catalogItem) {
      profileCache.current.set(line.key, catalogItem);
      updateLines((current) => current.map((value) => value.key === line.key ? applyPosSellingProfile(value, catalogItem, profileCurrencyId) : value));
    } else if (canCatalog) {
      const controller = new AbortController(); profileRequests.current.set(line.key, controller); setProfilePending(profileRequests.current.size);
      syncCashierLock();
      updateLines((current) => current.map((value) => value.key === line.key ? { ...value, priceSource: "loading" } : value));
      void catalogReader.item(item.id, controller.signal).then((row) => {
        if (!canEdit() || controller.signal.aborted || profileRequests.current.get(line.key) !== controller) return;
        profileCache.current.set(line.key, row);
        updateLines((current) => current.map((value) => value.key === line.key ? applyPosSellingProfile(value, row, profileCurrencyId) : value));
      }).catch(() => {
        if (!canEdit() || controller.signal.aborted || profileRequests.current.get(line.key) !== controller) return;
        updateLines((current) => current.map((value) => value.key === line.key ? { ...value, priceSource: "unavailable" } : value));
      }).finally(() => {
        if (profileRequests.current.get(line.key) === controller) profileRequests.current.delete(line.key);
        if (mounted.current) { setProfilePending(profileRequests.current.size); syncCashierLock(); }
      });
    }
    return added.status;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit()) return;
    if (scanner.current?.hasPending() || profileRequests.current.size > 0) { notify(t("pos.pendingBlocked"), "error"); scanner.current?.focus(); return; }
    const reviewed = cashier.getReviewed();
    if (!reviewed) { setCheckoutError(posScopeDictionaries[copyLocale].review); return; }
    const draft = contextRef.current;
    const exchangeRate = posDecimal(draft.exchangeRate, 8, 11);
    if (!hasPosContext(draft) || exchangeRate === null || /^0\.0+$/.test(exchangeRate)) { setCheckoutError(t("pos.invalidCart")); return; }
    if (!linesRef.current.length || posSubtotal(linesRef.current) === null || linesRef.current.some((line) => !line.revenueAccountId)) { setCheckoutError(t("pos.invalidCart")); return; }
    if (draft.paymentMethod?.requiresReference && !draft.referenceNumber.trim()) { setCheckoutError(t("pos.referenceRequired")); return; }
    if (reviewed.documentDate !== draft.documentDate || reviewed.fiscalPeriodId !== draft.periodId || reviewed.currencyId !== draft.currencyId
      || reviewed.warehouseId !== draft.warehouseId || reviewed.cashBankAccountId !== draft.cashAccountId
      || reviewed.paymentMethodId !== draft.paymentMethod?.id || reviewed.paymentRequiresReference !== draft.paymentMethod.requiresReference) {
      setCheckoutError(posScopeDictionaries[copyLocale].review); return;
    }
    const body = JSON.stringify({
      fiscalPeriodId: draft.periodId, documentDate: draft.documentDate, description: draft.description.trim(), customerId: draft.customerId,
      warehouseId: draft.warehouseId, currencyId: draft.currencyId, exchangeRate,
      cashBankAccountId: draft.cashAccountId, paymentMethodId: draft.paymentMethod?.id ?? "", referenceNumber: draft.referenceNumber.trim() || null, notes: draft.notes.trim() || null,
      lines: linesRef.current.map((line) => ({ inventoryItemId: line.inventoryItemId, description: line.description.trim(), quantity: posDecimal(line.quantity, 6, 13), unitPrice: posDecimal(line.unitPrice, 4), discountAmount: posDecimal(line.discountAmount, 4), revenueAccountId: line.revenueAccountId, costCenterId: null, taxRateId: line.taxRateId || null })),
    });
    setCheckoutError("");
    const epoch = draftEpoch.current; const reviewFingerprint = JSON.stringify(reviewed);
    transitioning.current = true; setPreparing(true); syncCashierLock();
    try {
      const scopeTicket = await scopeGate.preflight();
      scopeGate.assertReady(scopeTicket);
      if (!mounted.current || epoch !== draftEpoch.current || scanner.current?.hasPending() || profileRequests.current.size > 0
        || JSON.stringify(cashier.getReviewed({ forPendingCheckout: true })) !== reviewFingerprint) return;
      // Body stays unchanged. The expected user/company are headers, not fingerprint inputs.
      await recovery.begin((attemptKey, signal) => {
        scopeGate.assertReady(scopeTicket);
        if (!mounted.current || epoch !== draftEpoch.current || scanner.current?.hasPending() || profileRequests.current.size > 0
          || JSON.stringify(cashier.getReviewed({ forPendingCheckout: true })) !== reviewFingerprint) throw new Error("POS_LOCAL_CONTEXT_CHANGED");
        return scopeGate.request<PosCheckoutResult>("/pos/checkouts", { method: "POST", idempotencyKey: attemptKey, body, signal, timeoutMs: 20_000 });
      });
    } catch (cause) { if (mounted.current && scopeGate.isReady()) setCheckoutError(cause instanceof Error ? cause.message : t("pos.checkoutError")); }
    finally { transitioning.current = false; if (mounted.current) { setPreparing(false); syncCashierLock(); } }
  }

  // The scanner owns focus on the selling screen, but never steal it from a
  // field the cashier is typing in or from an open dialog/drawer.
  const sessionWizardVisible = sessionWizardOpen && recoveryState.status === "ready" && !result;
  function refocusScanner() {
    if (!canCheckout || sessionWizardVisible || returnSaleId || secondaryOpen) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (active && active !== document.body
      && (active.closest('[role="dialog"]') || active.closest(".pos-secondary-drawer")
        || (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && !active.closest(".pos-barcode-scanner")))) return;
    scanner.current?.focus();
  }
  function openSecondary() {
    setSecondaryOpen(true);
    window.requestAnimationFrame(() => { if (typeof document !== "undefined") document.getElementById("pos-secondary-close")?.focus(); });
  }
  function closeSecondary() {
    setSecondaryOpen(false);
    // Focus was inside the drawer (now hidden): return it to the scanner for
    // the next sale, or to the toggle when checkout is not available.
    if (canCheckout && !sessionWizardVisible && !returnSaleId) scanner.current?.focus();
    else if (typeof document !== "undefined") document.getElementById("pos-secondary-toggle")?.focus();
  }
  function secondaryKeyDown(event: KeyboardEvent) {
    if (!secondaryOpen) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSecondary(); return; }
    // The drawer is a modal dialog: keep Tab cycling inside it.
    if (event.key !== "Tab") return;
    const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusable.length === 0) { event.preventDefault(); return; }
    const first = focusable[0]!; const last = focusable[focusable.length - 1]!;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) { event.preventDefault(); first.focus(); }
  }

  function focusScannerAfterUnlock() {
    const epoch = draftEpoch.current;
    window.requestAnimationFrame(() => {
      if (mounted.current && scopeGate.isReady() && draftEpoch.current === epoch && recovery.getSnapshot().status === "ready"
        && !scanner.current?.hasPending() && profileRequests.current.size === 0) scanner.current?.focus();
    });
  }

  async function newSale() {
    if (!mounted.current || !scopeGate.isReady() || draftEpoch.current !== draftTicket || transitioning.current || scanner.current?.hasPending() || profileRequests.current.size > 0) return;
    transitioning.current = true; setPreparing(true);
    try {
      if (!await recovery.newSale() || !mounted.current || !scopeGate.isReady() || recovery.getSnapshot().status !== "ready") return;
      draftEpoch.current += 1;
      profileCache.current.clear(); updateLines(() => []); setCheckoutError(""); scanner.current?.reset(); focusScannerAfterUnlock();
      await startCashierSale();
    } finally { transitioning.current = false; if (mounted.current) { setPreparing(false); syncCashierLock(); } }
  }

  async function reviewRejected() {
    if (!mounted.current || !scopeGate.isReady() || draftEpoch.current !== draftTicket || transitioning.current || scanner.current?.hasPending() || profileRequests.current.size > 0) return;
    transitioning.current = true; setPreparing(true);
    try {
      if (!await recovery.reviewRejected() || !mounted.current || !scopeGate.isReady() || recovery.getSnapshot().status !== "ready") return;
      draftEpoch.current += 1;
      // A profile completion discarded while another tab held the scope is not a price.
      // Preserve all cart values and make those lines explicitly editable on review.
      updateLines((current) => current.map((line) => line.priceSource === "loading" ? { ...line, priceSource: "unavailable" } : line));
      setCheckoutError(""); focusScannerAfterUnlock();
      await startCashierSale();
    } finally { transitioning.current = false; if (mounted.current) { setPreparing(false); syncCashierLock(); } }
  }

  const contextComplete = hasPosContext(context);
  const checkoutDisabled = blocked || pending > 0 || !cashierState.reviewed || !contextComplete || lines.length === 0
    || posSubtotal(lines) === null || lines.some((line) => !line.revenueAccountId);
  const sessionComplete = isPosSessionDetailsComplete(cashierState, context);
  const sessionCopy = posSessionCopy(copyLocale);
  const sessionSummary = posSessionSummary({ result, cashierState, sessionComplete, sessionCopy, context, setSessionWizardOpen });
  const historyPanel = canHistory ? posHistoryPanel({ t, historyError, historyLoading, sales, meta, page, setPage, canReturn, setReturnSaleId, setHistoryRevision }) : null;
  // The return panel owns a <form>; rendering it inside the checkout form
  // (via historyPanel) nested one form in another, so submitting a return
  // performed a native GET reload and sent nothing. It is a modal overlay,
  // so rendering it as a sibling of the checkout form changes no layout.
  const returnPanel = posReturnPanel({ returnSaleId, request: scopeGate.request, cashier, setReturnSaleId, notify, setHistoryRevision });
  if (scopeState.status !== "ready") return <section className="workspace-page pos-experience">
    <PageHeader kicker={t("pos.kicker")} title={t("pos.title")} description={t("pos.cashierDescription")} />
    <PosScopePanel state={scopeState} locale={copyLocale} canVerify={canAccess} onVerify={() => {
      if (canAccess && mounted.current) void scopeGate.verifyIdentity().then((ready) => { if (ready) void afterIdentity(); });
    }} />
  </section>;
  return <section className="workspace-page pos-experience">
    <PageHeader kicker={t("pos.kicker")} title={t("pos.title")} description={t("pos.cashierDescription")}
      actions={<>
        {canCheckout && <Button type="button" variant="secondary" icon="settings" className="pos-experience-context-toggle"
          aria-haspopup="dialog" aria-expanded={sessionWizardOpen} onClick={() => setSessionWizardOpen(true)}>{t("pos.contextReview")}</Button>}
        {canHistory && <Button id="pos-secondary-toggle" type="button" variant="secondary" icon="history" className="pos-experience-context-toggle"
          aria-haspopup="dialog" aria-expanded={secondaryOpen} aria-controls="pos-secondary-drawer"
          onClick={() => secondaryOpen ? closeSecondary() : openSecondary()} onKeyDown={secondaryKeyDown}>{t("pos.secondaryPanels")}</Button>}
      </>} />
    {canCheckout && <form onSubmit={submit} className="pos-experience-form" onKeyDown={(event) => {
      // Keyboard-only cash sale: scan/search at the top, Ctrl+Enter to pay.
      // Never pay from inside an open dialog (the session wizard renders
      // inside this form) or while the secondary drawer is open.
      const target = event.target as Element | null;
      if (sessionWizardVisible || secondaryOpen || target?.closest?.('[role="dialog"]')) return;
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !checkoutDisabled) {
        event.preventDefault(); event.currentTarget.requestSubmit();
      }
    }}>
      <PosRecoveryPanel locale={copyLocale} state={recoveryState} canCheckout={canCheckout}
        barcodePending={pending > 0 || profileRequests.current.size > 0 || Boolean(scanner.current?.hasPending())}
        rejectionMessage={recoveryState.status === "rejected" ? messageForError(recoveryState.rejection.code, recoveryState.rejection.reason) : undefined}
        onCheck={() => { if (mounted.current && scopeGate.isReady() && draftEpoch.current === draftTicket) void recovery.check(); }} onNewSale={() => { void newSale(); }}
        onReviewRejected={() => { void reviewRejected(); }} />
      {result && <div className="pos-experience-document-links">{permissionSet.has("sales_invoices.view") && <a href="#sales">{t("pos.openSalesList")}</a>}{permissionSet.has("receipts.view") && <a href="#receipts">{t("pos.openReceiptsList")}</a>}</div>}
      {result && canHistory && <RetailReceiptOutput access={{ userId: user.id, companyId: selectedCompany?.id ?? null, permissionSet, moduleSet: new Set(modules) }}
        confirmedSalesInvoiceId={result.invoice.id} locale={copyLocale} readPreview={receiptOutput.readPreview} downloadA4={receiptOutput.downloadA4} />}
      {sessionWizardOpen && recoveryState.status === "ready" && !result && <PosSessionWizard locale={copyLocale} snapshot={cashierState} value={context} blocked={blocked} onClose={() => { setSessionWizardOpen(false); window.requestAnimationFrame(() => { if (mounted.current && !blocked) scanner.current?.focus(); }); }}
        onReview={(rememberForNextSale) => { if (!canEdit() || !isPosSessionDetailsComplete(cashierState, context)) return false;
          const reviewed = cashier.review(rememberForNextSale); if (!reviewed) return false; applyReviewed(reviewed); return true; }}
        sessionContext={<>{canHistory && <PosTerminalPicker request={scopeGate.request} userId={user.id} companyId={selectedCompany?.id ?? ""} snapshot={cashierState} blocked={blocked} onSelect={selectTerminal} />}
          <CashierContextPanel compact controller={cashier} currentScopeKey={currentCashierKey} locale={copyLocale} onReviewed={applyReviewed} blocked={blocked} canInteract={canEdit}
            readiness={readiness} setupAccess={navigationAccess} onOpenSetupTarget={onOpenSetupTarget}
            onRetryReadiness={() => { setReadinessRevision((value) => value + 1); void cashier.refresh(); }}
            onDateChange={(documentDate) => patchContext({ documentDate, periodId: "" })}
            renderPicker={(picker) => <ReferenceCombobox<PosContextOption> endpoint={posContextOptionsPath(picker.field)} reader={scopeGate.request}
              value={picker.id ?? ""} selectedLabel={picker.label} disabled={picker.disabled || blocked}
              optionLabel={(row) => row.label} optionDisabled={(row) => row.isAvailable !== true}
              onChange={(row) => { if (canEdit() && (!row || row.isAvailable === true)) picker.onSelect(row?.id ?? null); }}
              placeholder={cashierContextDictionaries[copyLocale][picker.field]} searchLabel={cashierContextDictionaries[copyLocale][picker.field]} />} /></>}
        saleDetails={<PosOperatingContext value={context} blocked={blocked} onChange={patchContext} reader={scopeGate.request} />} />}
      {sessionSummary}
      <div className="pos-experience-workspace">
        <div className="panel pos-experience-selection">
        <fieldset disabled={blocked} className="pos-experience-scanner-guard">
          <InventoryBarcodeScanner ref={scanner} reader={scopeGate.request} enabled={canScan} blocked={blocked} autoFocus maxLines={50} onPendingChange={(count) => { if (mounted.current) { barcodePendingRef.current = count; setBarcodePending(count); syncCashierLock(); } }} onResolved={(resolved) => addItem({ id: resolved.inventoryItem.id, label: `${resolved.inventoryItem.code} — ${localizedReferenceName(resolved.inventoryItem)} (${resolved.inventoryItem.unitOfMeasure.code})`, description: localizedReferenceName(resolved.inventoryItem) })} />
        </fieldset>
        <PosCatalog reader={catalogReader} enabled={canCatalog} blocked={blocked} mode={mode} onMode={(next) => { if (!canEdit()) return; setMode(next); savePosDisplayMode(user.id, selectedCompany?.id ?? "", next); }} onAdd={(item, source) => {
          if (!canEdit()) return;
          const status = addItem({ id: item.inventoryItemId, label: `${item.code} — ${localizedReferenceName(item)} (${item.unitOfMeasure.code})`, description: localizedReferenceName(item) }, item);
          if (status === "line-limit" || status === "invalid-quantity") notify(t(status === "line-limit" ? "pos.barcode.lineLimit" : "pos.barcode.quantityInvalid", { count: 50 }), "error");
          // Refocus the scanner only for keyboard/scanner flow: after a
          // touch/mouse tap, focusing the text field would pop the
          // on-screen keyboard over the selling screen.
          else if (source === "keyboard") refocusScanner();
        }} />
      </div><div className="panel pos-experience-basket-panel">
        <PosCart reader={scopeGate.request} lines={lines} blocked={blocked} currencyCode={currencyCode} onChange={editLine} onRemove={removeLine} />
        <label><span>{t("pos.notes")}</span><textarea maxLength={1000} rows={2} value={context.notes} disabled={blocked} onChange={(event) => patchContext({ notes: event.target.value })} /></label>
        {pending > 0 && <p role="status">{t("pos.pendingBlocked")}</p>}{checkoutError && <p role="alert">{checkoutError}</p>}
        {canCheckout && <Button type="submit" className="pos-experience-checkout" icon="check" aria-keyshortcuts="Control+Enter Meta+Enter" disabled={checkoutDisabled}>{recoveryState.status === "pending" || preparing ? t("pos.checkingOut") : t("pos.checkout")}</Button>}
        {canCheckout && <p className="pos-experience-checkout-hint">{t("pos.checkoutShortcut")}</p>}
      </div></div>
    </form>}
    {returnPanel}
    {/* Secondary panels live in a side drawer, closed by default, so the
        selling screen is only search/scan, basket and the pay button. The
        drawer is a sibling of the checkout form: the shift/terminal panels
        own their controls and must never nest inside that form. Panels stay
        mounted while hidden so their loading behaviour is unchanged. */}
    {canHistory && <>
      {secondaryOpen && <div className="pos-secondary-backdrop" aria-hidden="true" onClick={closeSecondary} />}
      <aside id="pos-secondary-drawer" className="pos-secondary-drawer" hidden={!secondaryOpen}
        role="dialog" aria-modal="true"
        aria-label={t("pos.secondaryPanels")} onKeyDown={secondaryKeyDown}>
        <div className="pos-secondary-drawer-header">
          <h2>{t("pos.secondaryPanels")}</h2>
          <Button id="pos-secondary-close" type="button" variant="secondary" icon="close" onClick={closeSecondary}>{t("common.close")}</Button>
        </div>
        {historyPanel}
        {canCheckout && <PosShiftPanel request={scopeGate.request} cashBankAccountId={cashierState.reviewed ? context.cashAccountId || null : null}
          cashBankAccountLabel={context.cashAccountLabel} userId={user.id} canManage={canShift}
          canSupervise={allows(permissionSet, posPermissionPolicies.supervise)} companyName={selectedCompany?.name ?? ""}
          revision={`${historyRevision}:${result?.id ?? ""}`} notify={(message) => notify(message)} />}
        {canCheckout && allows(permissionSet, posPermissionPolicies.terminals) && <PosTerminalAdmin request={scopeGate.request} notify={(message) => notify(message)} />}
        <PosShiftSummary request={scopeGate.request} today={today(selectedCompany?.timezone ?? "Asia/Riyadh")} />
      </aside>
    </>}
  </section>;
}
