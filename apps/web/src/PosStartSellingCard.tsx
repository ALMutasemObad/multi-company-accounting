import { useEffect, useState } from "react";
import type { CashierContextSnapshot } from "./cashier-context-controller";
import { posSessionCopy } from "./PosSessionWizard";
import type { PosTerminal } from "./PosTerminalPicker";
import { posContextOptionsPath, type PosContextOption } from "./pos-context-reader";
import {
  buildPosStartSellingPlan, needsPosStartSelling,
  type PosStartSellingOption, type PosStartSellingPlan, type PosStartSellingStepId,
} from "./pos-start-selling";
import type { PosRequest } from "./pos-scope-transport";
import { Button } from "./ui";
import "./pos-experience-styles.css";

type Suggestions = {
  terminals: PosTerminal[];
  warehouses: PosStartSellingOption[];
  paymentMethods: PosStartSellingOption[];
  currencies: PosStartSellingOption[];
};

const emptySuggestions: Suggestions = { terminals: [], warehouses: [], paymentMethods: [], currencies: [] };

function availableOptions(rows: readonly PosContextOption[]): PosStartSellingOption[] {
  return rows.filter((row) => row.isAvailable === true && typeof row.id === "string" && row.id
    && typeof row.label === "string" && row.label.trim())
    .map((row) => ({ id: row.id, label: row.label, code: row.code,
      ...(typeof row.isBase === "boolean" ? { isBase: row.isBase } : {}),
      ...(typeof row.requiresReference === "boolean" ? { requiresReference: row.requiresReference } : {}) }));
}

const stepTitleKey: Record<PosStartSellingStepId, "pos.startSellingStepTerminal" | "pos.startSellingStepWarehouse" | "pos.startSellingStepCash"> = {
  terminal: "pos.startSellingStepTerminal",
  warehouse: "pos.startSellingStepWarehouse",
  cash: "pos.startSellingStepCash",
};

/**
 * First-open shortcut inside the session wizard: three suggested steps and one
 * button that applies them through the same cashier-controller selections the
 * pickers use. It reads only existing endpoints (terminals + context options);
 * a step it cannot prove from that data is shown as a manual choice below
 * instead of guessing. Renders nothing once the context is configured.
 */
export function PosStartSellingCard({ locale, snapshot, blocked, canUseTerminals, request, onApply }: {
  locale: "ar" | "en" | "hi" | "ur";
  snapshot: CashierContextSnapshot;
  blocked: boolean;
  /** Listing terminals needs pos.view, the same gate as the terminal picker. */
  canUseTerminals: boolean;
  request: PosRequest;
  onApply: (plan: PosStartSellingPlan) => Promise<void>;
}) {
  const copy = posSessionCopy(locale);
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [applying, setApplying] = useState(false);
  const needed = needsPosStartSelling(snapshot);

  useEffect(() => {
    if (!needed || suggestions) return;
    const controller = new AbortController();
    const options = (path: string) => request<{ data: PosContextOption[] }>(path,
      { signal: controller.signal, timeoutMs: 10_000 }).then((page) => availableOptions(page.data ?? []));
    void Promise.allSettled([
      canUseTerminals
        ? request<{ data: PosTerminal[] }>("/pos/terminals?active=true", { signal: controller.signal, timeoutMs: 10_000 })
          .then((page) => (page.data ?? []).filter((row) => row.isActive && row.warehouse?.id && row.cashBankAccount?.id))
        : Promise.resolve([] as PosTerminal[]),
      options(`${posContextOptionsPath("warehouseId")}?page=1&pageSize=20`),
      options(`${posContextOptionsPath("paymentMethodId")}?page=1&pageSize=20&search=CASH`),
      options(`${posContextOptionsPath("currencyId")}?page=1&pageSize=20`),
    ]).then(([terminals, warehouses, paymentMethods, currencies]) => {
      if (controller.signal.aborted) return;
      // A failed read only turns its step manual; it never blocks the others.
      setSuggestions({
        terminals: terminals.status === "fulfilled" ? terminals.value : [],
        warehouses: warehouses.status === "fulfilled" ? warehouses.value : [],
        paymentMethods: paymentMethods.status === "fulfilled" ? paymentMethods.value : [],
        currencies: currencies.status === "fulfilled" ? currencies.value : [],
      });
    });
    return () => controller.abort();
  }, [needed, suggestions, canUseTerminals, request]);

  if (!needed) return null;
  const plan = buildPosStartSellingPlan({ snapshot, ...(suggestions ?? emptySuggestions) });
  const settling = Object.values(snapshot.fields).some((field) => field.status === "loading");
  const canApply = !blocked && !applying && !settling && snapshot.canEdit
    && suggestions !== null && Object.keys(plan.selections).length > 0;

  return <section className="pos-start-selling" aria-label={copy["pos.startSellingTitle"]}>
    <h4>{copy["pos.startSellingTitle"]}</h4>
    <p>{copy["pos.startSellingHelp"]}</p>
    {suggestions === null
      ? <p role="status">{copy["pos.startSellingLoading"]}</p>
      : <ol className="pos-start-selling-steps">
        {plan.steps.map((step, index) => <li key={step.id} data-start-selling-step={step.id}>
          <span aria-hidden="true">{index + 1}</span>
          <div><strong>{copy[stepTitleKey[step.id]]}</strong>
            {step.label && <p><bdi>{step.label}</bdi></p>}
            {step.manual && <p>{copy["pos.startSellingManual"]}</p>}
            {step.chosen && <p>{copy["pos.startSellingChosen"]}</p>}
          </div>
        </li>)}
      </ol>}
    <Button type="button" icon="check" disabled={!canApply} onClick={() => {
      if (!canApply) return;
      setApplying(true);
      void onApply(plan).finally(() => setApplying(false));
    }}>{copy["pos.startSellingApply"]}</Button>
  </section>;
}
