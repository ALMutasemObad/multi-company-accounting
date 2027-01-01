import React, { type ReactElement, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { PosPage } from "./PosPage";
import { PosOperatingContext } from "./PosOperatingContext";
import { PosCatalog } from "./PosCatalog";
import { InventoryBarcodeScanner, type InventoryBarcodeScannerHandle } from "./InventoryBarcodeScanner";
import { type PosCatalogItem } from "./pos-experience-catalog";
import { CashierContextPanel, type CashierContextPanelProps } from "./CashierContextPanel";
import { PosSessionWizard } from "./PosSessionWizard";
import { type CashierContextField } from "./cashier-context-model";
import { key1, memoryStorage, recoveryResult, serializedLocks } from "./pos-recovery-test-fixtures";
import { loadLocale } from "./i18n/core";

// Same narrow hook/child-port harness as pos-recovery-page.test.tsx: children
// are ports, not mounted DOM. It proves drawer state, focus calls and the
// Ctrl+Enter wiring; real DOM focus, rendering and scanner hardware remain
// browser/e2e acceptance.
const hooks = vi.hoisted(() => ({ cursor: 0, cells: [] as unknown[], effects: [] as (() => void)[], cleanups: new Map<number, () => void>() }));
const auth = vi.hoisted(() => ({ user: { id: "1", displayName: "Cashier" }, selectedCompany: { id: "2", name: "Company", timezone: "Asia/Riyadh" },
  permissions: [] as string[], modules: ["POS", "SALES", "INVENTORY", "TREASURY"], permissionSet: new Set<string>(),
  moduleSet: new Set(["POS", "SALES", "INVENTORY", "TREASURY"]) }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useState: <T,>(initial: T | (() => T)) => {
    const slot = hooks.cursor++;
    if (!(slot in hooks.cells)) hooks.cells[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
    return [hooks.cells[slot] as T, (update: T | ((value: T) => T)) => { hooks.cells[slot] = typeof update === "function" ? (update as (value: T) => T)(hooks.cells[slot] as T) : update; }];
  },
  useRef: <T,>(value: T) => { const slot = hooks.cursor++; if (!(slot in hooks.cells)) hooks.cells[slot] = { current: value }; return hooks.cells[slot]; },
  useCallback: <T,>(callback: T) => callback,
  useImperativeHandle: () => undefined,
  useMemo: <T,>(factory: () => T, dependencies: unknown[]) => {
    const slot = hooks.cursor++; const old = hooks.cells[slot] as { dependencies: unknown[]; value: T } | undefined;
    if (old && old.dependencies.length === dependencies.length && old.dependencies.every((value, index) => Object.is(value, dependencies[index]))) return old.value;
    const value = factory(); hooks.cells[slot] = { dependencies, value }; return value;
  },
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useEffect: (effect: () => void | (() => void), dependencies: unknown[]) => {
    const slot = hooks.cursor++; const old = hooks.cells[slot] as unknown[] | undefined;
    if (old && old.length === dependencies.length && old.every((value, index) => Object.is(value, dependencies[index]))) return;
    hooks.cells[slot] = dependencies;
    hooks.effects.push(() => { hooks.cleanups.get(slot)?.(); const cleanup = effect(); if (cleanup) hooks.cleanups.set(slot, cleanup); });
  },
  useLayoutEffect: (effect: () => void | (() => void), dependencies: unknown[]) => {
    const slot = hooks.cursor++; const old = hooks.cells[slot] as unknown[] | undefined;
    if (old && old.length === dependencies.length && old.every((value, index) => Object.is(value, dependencies[index]))) return;
    hooks.cells[slot] = dependencies;
    hooks.effects.push(() => { hooks.cleanups.get(slot)?.(); const cleanup = effect(); if (cleanup) hooks.cleanups.set(slot, cleanup); });
  },
}));
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), api: vi.fn() }));
vi.mock("./authorization-context", async original => ({ ...await original<typeof import("./authorization-context")>(), useAuthorization: () => auth }));
vi.mock("./i18n", async original => ({ ...await original<typeof import("./i18n")>(), useI18n: () => ({ locale: "en", t: (key: string) => key }) }));

type AnyElement = ReactElement<Record<string, unknown>>;
function collect(node: ReactNode, found: AnyElement[] = []): AnyElement[] {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement<Record<string, unknown>>(child)) continue;
    found.push(child as AnyElement);
    for (const branch of [child.props.children, child.props.actions, child.props.sessionContext, child.props.saleDetails]) {
      collect(branch as ReactNode, found);
    }
  }
  return found;
}
const item: PosCatalogItem = { inventoryItemId: "55", code: "ITM-55", nameAr: "Item", nameEn: "Item", description: null, isActive: true, image: null,
  unitOfMeasure: { id: "1", code: "EA", nameAr: "Each", nameEn: "Each", decimalPlaces: 0, isActive: true },
  sellingProfile: { id: "56", unitPrice: "1.2500", currencyId: "3", currencyCode: "SAR", revenueAccountId: "57", taxRateId: null, isActive: true, version: 1 },
  isReady: true, readinessReason: null };
const notify = vi.fn(); const transport = vi.mocked(api);
const permissions = ["pos.view", "pos.checkout", "sales_catalog.view", "inventory_barcodes.resolve", "warehouses.view", "cash_bank_accounts.view", "currencies.view"];
const contextIds: Record<CashierContextField, string> = { warehouseId: "6", cashBankAccountId: "7", paymentMethodId: "8", currencyId: "3" };
const echo = (body: object = {}) => ({ ...body, posContext: { userId: auth.user.id, companyId: auth.selectedCompany.id } });
async function route(path: string): Promise<object> {
  if (path.startsWith("/pos/context/identity")) return echo();
  if (path.startsWith("/pos/context/period?")) {
    const documentDate = new URL(path, "https://test.local").searchParams.get("documentDate")!;
    return echo({ documentDate, status: "RESOLVED", period: { id: "4", name: "Owner period", status: "OPEN", version: 1, startDate: documentDate, endDate: documentDate } });
  }
  if (path.startsWith("/pos/context/references/")) {
    const [, , , , field, id] = path.split("/");
    return echo({ status: "available", reference: { id, label: `Owner ${id}`, revision: "1", code: "SAR", nameAr: "Owner", nameEn: "Owner",
      ...(field === "paymentMethodId" ? { requiresReference: false } : {}), ...(field === "currencyId" ? { isBase: id === "3" } : {}) } });
  }
  if (path.startsWith("/pos/context/options/")) return echo({ data: [{ id: "1" }], meta: { page: 1, pageSize: 1, total: 1, totalPages: 1 } });
  if (path === "/sales/catalog?page=1&pageSize=1") return echo({ data: [item], meta: { page: 1, pageSize: 1, total: 1, totalPages: 1 } });
  if (path === "/pos/checkouts") return echo(recoveryResult);
  if (path.startsWith("/pos/sales?")) return echo({ data: [], meta: { page: 1, pageSize: 10, total: 0, totalPages: 0 } });
  throw new Error(`Unexpected test request: ${path}`);
}
let tree: ReactElement;
const scannerHandle: InventoryBarcodeScannerHandle = { hasPending: () => false, reset: vi.fn(), focus: vi.fn() };
const elements = () => collect(tree);
const byClass = (name: string) => elements().filter((element) => String(element.props.className ?? "").split(/\s+/).includes(name));
const drawer = () => elements().find((element) => element.type === "aside" && element.props.id === "pos-secondary-drawer")!;
const toggle = () => elements().find((element) => element.props["aria-controls"] === "pos-secondary-drawer")!;
const form = () => elements().find((element) => element.type === "form")!;
const catalog = () => elements().find((element) => element.type === PosCatalog)!.props as Parameters<typeof PosCatalog>[0];
const context = () => elements().find((element) => element.type === PosOperatingContext)!.props as Parameters<typeof PosOperatingContext>[0];
const cashier = () => elements().find((element) => element.type === CashierContextPanel)!.props as CashierContextPanelProps;
const scannerProps = () => elements().find((element) => element.type === InventoryBarcodeScanner)!.props as unknown as React.ComponentProps<typeof InventoryBarcodeScanner>;
function render() {
  hooks.cursor = 0;
  const outer = PosPage({ notify }); const experience = outer.type as (props: { notify: typeof notify }) => ReactElement;
  tree = experience({ notify });
  try { const ref = scannerProps().ref as React.RefObject<InventoryBarcodeScannerHandle | null>; ref.current = scannerHandle; } catch { /* Hidden while scoped identity is unavailable. */ }
  const effects = hooks.effects.splice(0); for (const effect of effects) effect();
}
function unmount() { for (const cleanup of hooks.cleanups.values()) cleanup(); hooks.cleanups.clear(); hooks.cells = []; hooks.effects = []; }
async function settle() { for (let pass = 0; pass < 3; pass += 1) { for (let step = 0; step < 32; step += 1) await Promise.resolve(); render(); } }
async function prepareCart() {
  const controller = cashier().controller;
  for (const field of Object.keys(contextIds) as CashierContextField[]) await controller.select(field, contextIds[field]);
  render(); cashier().onReviewed(controller.review()!); render();
  context().onChange({ description: "Sale", customerId: "5" }); render();
  // Activating the session closes the wizard (its onClose), freeing scanner focus.
  const wizard = elements().find((element) => element.type === PosSessionWizard);
  (wizard!.props.onClose as () => void)(); render();
}

beforeAll(async () => { await loadLocale("ar"); });
beforeEach(async () => {
  unmount(); vi.clearAllMocks();
  auth.permissions = [...permissions]; auth.permissionSet = new Set(permissions);
  const { storage } = memoryStorage(); const locks = serializedLocks();
  vi.stubGlobal("window", { localStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn(), requestAnimationFrame: vi.fn() });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", { locks: { request: (name: string, _options: unknown, work: () => Promise<unknown>) => locks.run(name, work) } });
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => key1) });
  transport.mockImplementation(async <T,>(path: string) => await route(path) as T);
  render(); await settle();
});
afterEach(() => { unmount(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("POS one-screen layout (task 270)", () => {
  it("keeps secondary panels in a drawer that is closed by default, outside the checkout form", () => {
    expect(drawer().props.hidden).toBe(true);
    expect(drawer().props.role).toBe("dialog");
    expect(drawer().props["aria-modal"]).toBe("true");
    expect(toggle().props["aria-haspopup"]).toBe("dialog");
    expect(toggle().props["aria-expanded"]).toBe(false);
    // History lives inside the drawer, not inside the checkout form.
    const inDrawer = collect(drawer().props.children as ReactNode);
    expect(inDrawer.some((element) => String(element.props.className ?? "").includes("pos-experience-history"))).toBe(true);
    const inForm = collect(form().props.children as ReactNode);
    expect(inForm.some((element) => String(element.props.className ?? "").includes("pos-experience-history"))).toBe(false);
    // The selling screen itself: scanner autofocused at the top, big pay button.
    expect(scannerProps().autoFocus).toBe(true);
    const checkout = byClass("pos-experience-checkout")[0]!;
    expect(checkout.props.type).toBe("submit");
    expect(checkout.props["aria-keyshortcuts"]).toContain("Control+Enter");
    expect(byClass("pos-experience-checkout-hint")).toHaveLength(1);
  });

  it("opens the drawer from its button and closes it with Escape, returning focus to the scanner", () => {
    const wizard = elements().find((element) => element.type === PosSessionWizard);
    (wizard!.props.onClose as () => void)(); render();
    (toggle().props.onClick as () => void)(); render();
    expect(drawer().props.hidden).toBe(false);
    expect(toggle().props["aria-expanded"]).toBe(true);
    // Tab is trapped inside the modal drawer: from the last focusable it
    // wraps to the first, and Shift+Tab from the first wraps to the last.
    const first = { focus: vi.fn() }; const last = { focus: vi.fn() };
    const drawerElement = { querySelectorAll: () => [first, last], contains: (node: unknown) => node === first || node === last };
    const tab = (shiftKey: boolean) => (drawer().props.onKeyDown as (event: object) => void)(
      { key: "Tab", shiftKey, preventDefault: vi.fn(), stopPropagation: () => undefined, currentTarget: drawerElement });
    vi.stubGlobal("document", { activeElement: last, body: {} });
    tab(false); expect(first.focus).toHaveBeenCalledOnce();
    vi.stubGlobal("document", { activeElement: first, body: {} });
    tab(true); expect(last.focus).toHaveBeenCalledOnce();
    delete (globalThis as { document?: unknown }).document;
    let prevented = false;
    (drawer().props.onKeyDown as (event: object) => void)({ key: "Escape", preventDefault: () => { prevented = true; }, stopPropagation: () => undefined });
    render();
    expect(prevented).toBe(true);
    expect(drawer().props.hidden).toBe(true);
    expect(scannerHandle.focus).toHaveBeenCalled();
  });

  it("refocuses the scanner after adding an item and pays with Ctrl+Enter only when checkout is enabled", async () => {
    await prepareCart();
    vi.mocked(scannerHandle.focus).mockClear();
    const requestSubmit = vi.fn(() => {
      (form().props.onSubmit as (event: object) => void)({ preventDefault: () => undefined });
    });
    const keyDown = () => form().props.onKeyDown as (event: object) => void;
    // Empty basket: the shortcut must not submit.
    keyDown()({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => undefined, currentTarget: { requestSubmit } });
    expect(requestSubmit).not.toHaveBeenCalled();
    // A touch/mouse tap adds the item without refocusing the scanner field
    // (which would pop the on-screen keyboard); keyboard activation refocuses.
    catalog().onAdd(item, "pointer"); render();
    expect(scannerHandle.focus).not.toHaveBeenCalled();
    catalog().onAdd(item, "keyboard"); render();
    expect(scannerHandle.focus).toHaveBeenCalled();
    // Plain Enter is not the pay shortcut either.
    keyDown()({ key: "Enter", ctrlKey: false, metaKey: false, preventDefault: () => undefined, currentTarget: { requestSubmit } });
    expect(requestSubmit).not.toHaveBeenCalled();
    // Ctrl+Enter from inside a dialog, or while the session wizard is open,
    // must not complete the sale behind the dialog.
    keyDown()({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => undefined,
      target: { closest: (selector: string) => selector === '[role="dialog"]' ? {} : null }, currentTarget: { requestSubmit } });
    expect(requestSubmit).not.toHaveBeenCalled();
    const wizardToggle = elements().find((element) => element.props["aria-haspopup"] === "dialog"
      && element.props["aria-controls"] !== "pos-secondary-drawer")!;
    (wizardToggle.props.onClick as () => void)(); render();
    keyDown()({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => undefined, target: null, currentTarget: { requestSubmit } });
    expect(requestSubmit).not.toHaveBeenCalled();
    const wizard = elements().find((element) => element.type === PosSessionWizard);
    (wizard!.props.onClose as () => void)(); render();
    // Ctrl+Enter with a complete basket submits exactly one checkout.
    keyDown()({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => undefined, target: null, currentTarget: { requestSubmit } });
    expect(requestSubmit).toHaveBeenCalledOnce();
    await settle();
    expect(transport.mock.calls.filter(([path]) => path === "/pos/checkouts")).toHaveLength(1);
  });

  it("scanner ignores Ctrl/Meta+Enter (the pay shortcut) and scans on plain Enter", async () => {
    const reader = vi.fn(async () => ({ inventoryItem: { id: "55", code: "ITM-55", nameAr: "Item", nameEn: "Item",
      unitOfMeasure: { id: "1", code: "EA" } } }));
    const onResolved = vi.fn(() => "added" as const);
    // Render the scanner alone on fresh hook slots.
    hooks.cursor = 1000;
    const renderScanner = (InventoryBarcodeScanner as unknown as {
      render: (props: object, ref: null) => ReactElement }).render;
    const scannerTree = renderScanner({ enabled: true, maxLines: 50, onResolved, reader }, null);
    const input = collect(scannerTree).find((element) => element.type === "input")!;
    const press = (modifiers: object) => {
      const preventDefault = vi.fn();
      (input.props.onKeyDown as (event: object) => void)(
        { key: "Enter", ctrlKey: false, metaKey: false, ...modifiers, preventDefault, currentTarget: { value: "123456" } });
      return preventDefault;
    };
    expect(press({ ctrlKey: true })).not.toHaveBeenCalled();
    expect(press({ metaKey: true })).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
    expect(press({})).toHaveBeenCalledOnce();
    await settle();
    expect(reader).toHaveBeenCalledOnce();
    expect(onResolved).toHaveBeenCalledOnce();
  });
});
