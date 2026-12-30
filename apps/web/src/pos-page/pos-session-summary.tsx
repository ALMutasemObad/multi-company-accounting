import type { Dispatch, SetStateAction } from "react";
import { Button } from "../ui";
import type { PosSaleContext } from "../PosOperatingContext";
import type { PosCheckoutResult } from "../types";
import type { createCashierContextController } from "../cashier-context-controller";
import type { posSessionCopy } from "../PosSessionWizard";

// Called during PosExperience render so the returned element tree is the same
// tree the inline session summary produced; this is not a mounted component.
export function posSessionSummary({ result, cashierState, sessionComplete, sessionCopy, context, setSessionWizardOpen }: {
  result: PosCheckoutResult | undefined; cashierState: ReturnType<ReturnType<typeof createCashierContextController>["getSnapshot"]>;
  sessionComplete: boolean; sessionCopy: ReturnType<typeof posSessionCopy>; context: PosSaleContext;
  setSessionWizardOpen: Dispatch<SetStateAction<boolean>>;
}) {
  return !result ? <section className={`pos-session-summary ${cashierState.reviewed && sessionComplete ? "ready" : ""}`} aria-label={sessionCopy["pos.sessionSummary"]}>
    <div><strong>{sessionCopy["pos.sessionSummary"]}</strong><span>{cashierState.reviewed && sessionComplete ? sessionCopy["pos.sessionReady"] : sessionCopy["pos.sessionIncomplete"]}</span>
      <p><bdi>{cashierState.fields.warehouseId.reference?.label ?? "—"}</bdi> · <bdi>{cashierState.fields.cashBankAccountId.reference?.label ?? "—"}</bdi> · <bdi>{context.customerLabel || "—"}</bdi></p></div>
    <Button variant="secondary" icon="settings" aria-haspopup="dialog" onClick={() => setSessionWizardOpen(true)}>{sessionCopy["pos.sessionEdit"]}</Button>
  </section> : null;
}
