import { useEffect, useId, useRef, useState } from "react";
import type { CashierContextSnapshot } from "./cashier-context-controller";
import { localizedReferenceName, useI18n } from "./i18n";
import { readPosTerminal, savePosTerminal } from "./pos-experience-preferences";
import type { PosRequest } from "./pos-scope-transport";

type Reference = { id: string; code: string; nameAr: string; nameEn: string | null };
export type PosTerminal = Reference & { branch: Reference; warehouse: Reference; cashBankAccount: Reference; isActive: boolean; version: number };

export const posTerminalLabel = (value: Reference) => `${value.code} — ${localizedReferenceName(value)}`;

/** The terminal whose warehouse and drawer are both in the cashier's draft, if any. */
export function selectedPosTerminal(terminals: readonly PosTerminal[], fields: Pick<CashierContextSnapshot["fields"], "warehouseId" | "cashBankAccountId">) {
  return terminals.find((row) => row.warehouse.id === fields.warehouseId.id && row.cashBankAccount.id === fields.cashBankAccountId.id);
}

// ADR-107: choosing a terminal only fills the warehouse and drawer; the cashier still reviews the context.
export function PosTerminalPicker({ request, userId, companyId, snapshot, blocked, onSelect }: {
  request: PosRequest; userId: string; companyId: string; snapshot: CashierContextSnapshot; blocked: boolean;
  onSelect: (terminal: PosTerminal) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [terminals, setTerminals] = useState<PosTerminal[]>([]);
  const restored = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    request<{ data: PosTerminal[] }>("/pos/terminals?active=true", { signal: controller.signal, timeoutMs: 10_000 })
      .then((page) => { if (!controller.signal.aborted) setTerminals(page.data); })
      .catch(() => { /* The warehouse and drawer can still be chosen one by one below. */ });
    return () => controller.abort();
  }, [request]);

  const { canEdit, fields } = snapshot;
  const untouched = fields.warehouseId.id === null && fields.cashBankAccountId.id === null;
  useEffect(() => {
    if (restored.current || terminals.length === 0 || !canEdit || blocked) return;
    restored.current = true;
    const remembered = untouched ? terminals.find((row) => row.id === readPosTerminal(userId, companyId)) : undefined;
    if (remembered) onSelect(remembered);
  }, [terminals, canEdit, blocked, untouched, userId, companyId, onSelect]);

  if (terminals.length === 0) return null;
  return <div className="pos-terminal-picker"><label htmlFor={id}>{t("posTerminal.pick")}</label>
    <select id={id} aria-describedby={`${id}-hint`} value={selectedPosTerminal(terminals, fields)?.id ?? ""} disabled={blocked || !canEdit} onChange={(event) => {
      const terminal = terminals.find((row) => row.id === event.target.value);
      if (!terminal) return;
      savePosTerminal(userId, companyId, terminal.id);
      onSelect(terminal);
    }}>
      <option value="" disabled>{t("posTerminal.choose")}</option>
      {terminals.map((row) => <option key={row.id} value={row.id}>{posTerminalLabel(row)} · {localizedReferenceName(row.branch)}</option>)}
    </select>
    <small id={`${id}-hint`}>{t("posTerminal.pickHint")}</small>
  </div>;
}
