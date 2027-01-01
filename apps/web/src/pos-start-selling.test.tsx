import React, { type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Narrow hook harness (same style as pos-recovery-page.test.tsx): the card is
// invoked as a function, its effects are run by hand, and the rendered tree's
// button props are inspected. This does not prove DOM/browser rendering.
const hooks = vi.hoisted(() => ({ cursor: 0, cells: [] as unknown[], effects: [] as (() => void)[] }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(),
  useState: <T,>(initial: T | (() => T)) => {
    const slot = hooks.cursor++;
    if (!(slot in hooks.cells)) hooks.cells[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
    return [hooks.cells[slot] as T, (update: T | ((value: T) => T)) => {
      hooks.cells[slot] = typeof update === "function" ? (update as (value: T) => T)(hooks.cells[slot] as T) : update;
    }];
  },
  useEffect: (effect: () => void | (() => void)) => { hooks.cursor++; hooks.effects.push(() => { effect(); }); },
}));
vi.mock("./ui", () => ({
  Modal: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
}));
vi.mock("./i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
  localizedReferenceName: (row: { nameAr: string }) => row.nameAr,
}));

import { PosStartSellingCard } from "./PosStartSellingCard";
import { needsPosStartSelling, type PosStartSellingPlan } from "./pos-start-selling";
import type { CashierContextSnapshot } from "./cashier-context-controller";
import { Button } from "./ui";

const reference = (id: string, code: string, nameAr: string) => ({ id, code, nameAr, nameEn: null });
const terminal = { ...reference("1", "T1", "Counter"), branch: reference("1", "B1", "Main"),
  warehouse: reference("10", "WH1", "Main warehouse"), cashBankAccount: reference("20", "CASH1", "Drawer"),
  isActive: true, version: 1 };

function snapshot(configured: boolean): CashierContextSnapshot {
  const field = (id: string, label: string) => configured
    ? { id, source: "choice" as const, status: "available" as const, reference: { id, label, revision: "1" } }
    : { id: null, source: "choice" as const, status: "empty" as const };
  return {
    scopeKey: "scope", documentDate: "2026-09-15", requiresWarehouse: true, lock: null,
    canEdit: true, canReview: configured, reviewed: false, hasSavedDraft: false, verificationExpired: false,
    period: { documentDate: "2026-09-15", status: "RESOLVED",
      period: { id: "1", name: "Open", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", version: 1 } },
    fields: {
      warehouseId: field("10", "Main warehouse"), cashBankAccountId: field("20", "Drawer"),
      paymentMethodId: field("30", "Cash"), currencyId: field("40", "SAR"),
    },
  };
}

function request(withTerminal: boolean) {
  return vi.fn(async (path: string) => {
    if (path === "/pos/terminals?active=true") return { data: withTerminal ? [terminal] : [] };
    if (path.startsWith("/pos/context/options/warehouseId")) return { data: [
      { id: "10", label: "WH1 — Main warehouse", code: "WH1", nameAr: "Main warehouse", nameEn: null, isAvailable: true }] };
    if (path.startsWith("/pos/context/options/paymentMethodId")) return { data: [
      { id: "31", label: "CARD — Card", code: "CARD", nameAr: "Card", nameEn: null, isAvailable: true, requiresReference: true },
      { id: "30", label: "CASH — Cash", code: "CASH", nameAr: "Cash", nameEn: null, isAvailable: true, requiresReference: false }] };
    if (path.startsWith("/pos/context/options/currencyId")) return { data: [
      { id: "41", label: "USD — Dollar", code: "USD", nameAr: "Dollar", nameEn: null, isAvailable: true, isBase: false },
      { id: "40", label: "SAR — Riyal", code: "SAR", nameAr: "Riyal", nameEn: null, isAvailable: true, isBase: true }] };
    throw new Error(`Unexpected request: ${path}`);
  });
}

function findButton(tree: ReactNode): ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>> {
  for (const child of React.Children.toArray(tree)) {
    if (!React.isValidElement<{ children?: ReactNode }>(child)) continue;
    if (child.type === Button) return child as ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>;
    try { return findButton(child.props.children); } catch { /* next branch */ }
  }
  throw new Error("Missing button");
}

async function renderCard(props: Parameters<typeof PosStartSellingCard>[0]) {
  const render = () => { hooks.cursor = 0; return PosStartSellingCard(props); };
  let tree = render();
  for (const effect of hooks.effects.splice(0)) effect();
  for (let step = 0; step < 16; step += 1) await Promise.resolve();
  tree = render();
  return tree;
}

describe("PosStartSellingCard (task 272)", () => {
  beforeEach(() => { hooks.cursor = 0; hooks.cells = []; hooks.effects = []; });

  it("shows three suggested steps when unconfigured and the button applies them", async () => {
    const onApply = vi.fn(async (_plan: PosStartSellingPlan) => {});
    const read = request(true);
    const tree = await renderCard({ locale: "en", snapshot: snapshot(false), blocked: false,
      canUseTerminals: true, request: read as never, onApply });
    const text = JSON.stringify(tree);
    expect(text).toContain("Start selling");
    expect(text).toContain("T1 — Counter");
    expect(text).toContain("WH1 — Main warehouse");
    expect(text).toContain("CASH — Cash · CASH1 — Drawer");
    expect(text).toContain("Start with the suggested values");
    // Only existing endpoints are read; no new API is invented.
    expect(read.mock.calls.map(([path]) => path)).toEqual([
      "/pos/terminals?active=true",
      "/pos/context/options/warehouseId?page=1&pageSize=20",
      "/pos/context/options/paymentMethodId?page=1&pageSize=20&search=CASH",
      "/pos/context/options/currencyId?page=1&pageSize=20",
    ]);
    const button = findButton(tree);
    expect(button.props.disabled).toBe(false);
    button.props.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].terminal?.id).toBe("1");
    expect(onApply.mock.calls[0][0].selections).toEqual({
      warehouseId: "10", cashBankAccountId: "20", paymentMethodId: "30", currencyId: "40",
    });
    expect(onApply.mock.calls[0][0].currencyIsBase).toBe(true);
  });

  it("hides once configured and reads nothing", async () => {
    const read = request(true);
    const tree = await renderCard({ locale: "en", snapshot: snapshot(true), blocked: false,
      canUseTerminals: true, request: read as never, onApply: vi.fn(async () => {}) });
    expect(tree).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(needsPosStartSelling(snapshot(true))).toBe(false);
    expect(needsPosStartSelling(snapshot(false))).toBe(true);
  });

  it("marks the drawer manual without a terminal instead of guessing a cash account", async () => {
    const onApply = vi.fn(async (_plan: PosStartSellingPlan) => {});
    const tree = await renderCard({ locale: "en", snapshot: snapshot(false), blocked: false,
      canUseTerminals: true, request: request(false) as never, onApply });
    const text = JSON.stringify(tree);
    expect(text).toContain("Needs a manual choice from the lists below.");
    findButton(tree).props.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(onApply.mock.calls[0][0].selections).toEqual({
      warehouseId: "10", paymentMethodId: "30", currencyId: "40",
    });
  });
});
