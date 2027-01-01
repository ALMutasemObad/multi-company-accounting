import type { ReactNode } from "react";
import { useI18n } from "./i18n";

/**
 * Task 269: one folded home for POS settings a regular cashier does not need
 * (terminal/drawer administration here; the same choice also opens each cart
 * line's account/tax/discount details and the shift policy). Folding is
 * presentation only: configured values stay in their existing state and are
 * still sent exactly as before.
 */
export function PosAdvancedOptions({ open, onToggle, children }: {
  open: boolean;
  onToggle: (open: boolean) => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return <details className="panel pos-advanced-options" open={open}
    onToggle={(event) => { if (event.currentTarget.open !== open) onToggle(event.currentTarget.open); }}>
    <summary>{t("pos.advancedOptions")}</summary>
    <p>{t("pos.advancedOptionsHint")}</p>
    {children}
  </details>;
}
