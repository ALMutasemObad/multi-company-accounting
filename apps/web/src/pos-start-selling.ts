import type { CashierContextSnapshot } from "./cashier-context-controller";
import type { CashierContextField } from "./cashier-context-model";
import { posTerminalLabel, type PosTerminal } from "./PosTerminalPicker";

/** One available row from the existing POS context-options endpoints. */
export type PosStartSellingOption = {
  id: string;
  label: string;
  code?: string;
  isBase?: boolean;
  requiresReference?: boolean;
};

export type PosStartSellingStepId = "terminal" | "warehouse" | "cash";
export type PosStartSellingStep = {
  id: PosStartSellingStepId;
  /** Suggested (or already chosen) value to show; null when nothing can be suggested. */
  label: string | null;
  /** True when the cashier still has to choose this step by hand below. */
  manual: boolean;
  /** True when the step is already satisfied by a manual choice that matches no terminal. */
  chosen: boolean;
};

export type PosStartSellingPlan = {
  terminal: PosTerminal | null;
  steps: readonly PosStartSellingStep[];
  /** Field selections the one-click button applies through the existing cashier controller. */
  selections: Partial<Record<CashierContextField, string>>;
  /** The suggested/chosen currency is the base currency, so its rate is exactly 1. */
  currencyIsBase: boolean;
};

/**
 * "Not configured" for the start-selling card: the session context has not been
 * reviewed yet and at least one required reference is not an available choice.
 * Once every reference is chosen (by hand, by a remembered terminal, or by this
 * card) the card disappears; reviewing/activating stays with the wizard.
 */
export function needsPosStartSelling(snapshot: Pick<CashierContextSnapshot, "fields" | "reviewed">): boolean {
  if (snapshot.reviewed) return false;
  return (Object.keys(snapshot.fields) as CashierContextField[])
    .some((field) => !["available", "not-required"].includes(snapshot.fields[field].status));
}

function chosen(snapshot: Pick<CashierContextSnapshot, "fields">, field: CashierContextField) {
  const value = snapshot.fields[field];
  return value.status === "available" && value.id && value.reference
    ? { id: value.id, label: value.reference.label }
    : null;
}

/**
 * Build the three suggested steps from data the existing endpoints already
 * return. An available manual choice is never overridden. The cash drawer is
 * only suggested from a terminal: the cash-account options projection does not
 * expose the account type, so "first available" there could be a bank account
 * and must not be presented as a cash drawer (that step stays manual instead
 * of inventing an API). The cash payment method is provable by its CASH code.
 * The base currency rides along with the button so the wizard can complete;
 * it is not a fourth step.
 */
export function buildPosStartSellingPlan(input: {
  snapshot: Pick<CashierContextSnapshot, "fields">;
  terminals: readonly PosTerminal[];
  warehouses: readonly PosStartSellingOption[];
  paymentMethods: readonly PosStartSellingOption[];
  currencies: readonly PosStartSellingOption[];
}): PosStartSellingPlan {
  const { snapshot } = input;
  const warehouse = chosen(snapshot, "warehouseId");
  const drawer = chosen(snapshot, "cashBankAccountId");
  const payment = chosen(snapshot, "paymentMethodId");
  const currency = chosen(snapshot, "currencyId");

  const terminal = input.terminals.find((row) => row.isActive
    && (!warehouse || row.warehouse.id === warehouse.id)
    && (!drawer || row.cashBankAccount.id === drawer.id)) ?? null;

  const suggestedWarehouse = warehouse
    ?? (terminal ? { id: terminal.warehouse.id, label: posTerminalLabel(terminal.warehouse) } : null)
    ?? input.warehouses[0] ?? null;
  const suggestedDrawer = drawer
    ?? (terminal ? { id: terminal.cashBankAccount.id, label: posTerminalLabel(terminal.cashBankAccount) } : null);
  const suggestedPayment = payment
    ?? input.paymentMethods.find((row) => row.code === "CASH" && row.requiresReference === false) ?? null;
  const suggestedCurrency: PosStartSellingOption | null = currency
    ?? input.currencies.find((row) => row.isBase === true) ?? input.currencies[0] ?? null;

  const selections: Partial<Record<CashierContextField, string>> = {};
  const offer = (field: CashierContextField, current: { id: string } | null, suggested: { id: string } | null) => {
    if (suggested && suggested.id !== current?.id) selections[field] = suggested.id;
  };
  offer("warehouseId", warehouse, suggestedWarehouse);
  offer("cashBankAccountId", drawer, suggestedDrawer);
  offer("paymentMethodId", payment, suggestedPayment);
  offer("currencyId", currency, suggestedCurrency);

  const cashLabel = [suggestedPayment?.label, suggestedDrawer?.label].filter(Boolean).join(" · ") || null;
  return {
    terminal,
    selections,
    currencyIsBase: currency
      ? snapshot.fields.currencyId.reference?.isBase === true
      : suggestedCurrency?.isBase === true,
    steps: [
      { id: "terminal", label: terminal ? posTerminalLabel(terminal) : null,
        manual: !terminal && !(warehouse && drawer), chosen: !terminal && Boolean(warehouse && drawer) },
      { id: "warehouse", label: suggestedWarehouse?.label ?? null, manual: !suggestedWarehouse, chosen: false },
      { id: "cash", label: cashLabel, manual: !suggestedPayment || !suggestedDrawer, chosen: false },
    ],
  };
}
