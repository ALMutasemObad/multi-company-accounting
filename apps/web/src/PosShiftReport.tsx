import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { activeIntlLocale, localizedReferenceName, useI18n } from "./i18n";
import type { PosShift } from "./PosShiftPanel";

/** The Z report figures, shared by the live panel, the history and the printed sheet. */
export function PosShiftReport({ shift }: { shift: PosShift }) {
  const { t } = useI18n();
  const moment = (value: string) => new Date(value).toLocaleString(activeIntlLocale());
  return <dl className="pos-shift-report">
    {shift.terminal && <><dt>{t("posTerminal.pick")}</dt><dd><bdi>{shift.terminal.code}</bdi> {localizedReferenceName(shift.terminal)}</dd></>}
    <dt>{t("posShift.openedBy")}</dt><dd>{shift.openedBy.displayName} · {moment(shift.openedAt)}</dd>
    {shift.closedBy && shift.closedAt && <><dt>{t("posShift.closedBy")}</dt><dd>{shift.closedBy.displayName} · {moment(shift.closedAt)}</dd></>}
    <dt>{t("posShift.openingFloat")}</dt><dd><bdi>{shift.openingFloat}</bdi></dd>
    <dt>{t("posShift.sales")}</dt><dd><bdi>{shift.salesTotal}</bdi> ({shift.salesCount})</dd>
    <dt>{t("posShift.refunds")}</dt><dd><bdi>{shift.refundsTotal}</bdi> ({shift.returnsCount})</dd>
    <dt>{t("posShift.expected")}</dt><dd><bdi>{shift.expectedCash}</bdi></dd>
    {shift.countedCash !== null && <><dt>{t("posShift.counted")}</dt><dd><bdi>{shift.countedCash}</bdi></dd></>}
    {shift.variance !== null && <><dt>{t("posShift.variance")}</dt><dd><bdi dir="ltr">{shift.variance}</bdi></dd></>}
    {shift.closingNote && <><dt>{t("posShift.note")}</dt><dd>{shift.closingNote}</dd></>}
    {shift.varianceJournal && <><dt>{t("posShift.varianceJournal")}</dt><dd><bdi>{shift.varianceJournal.documentNumber}</bdi> · <bdi>{shift.varianceJournal.documentDate}</bdi></dd></>}
  </dl>;
}

// Portalled to <body> so print CSS can hide everything else, as the quotation sheet does.
// No page size is set: the same sheet prints on A4 and on a receipt roll.
export const posShiftPrintCss = `
.pos-shift-print { display: none; }
@media print {
  body > *:not(.pos-shift-print) { display: none !important; }
  .pos-shift-print { display: block; color: #000; background: #fff; font-size: 11pt; line-height: 1.5; }
  .pos-shift-print h1 { font-size: 14pt; margin: 0 0 8pt; text-align: center; }
  .pos-shift-print dl { display: grid; grid-template-columns: max-content 1fr; gap: 3pt 10pt; margin: 0; }
  .pos-shift-print dt { font-weight: 700; }
  .pos-shift-print dd { margin: 0; overflow-wrap: anywhere; }
  .pos-shift-print .pos-shift-print-signature { margin-top: 24pt; }
}
`;

export function PosShiftPrintSheet({ shift, companyName }: { shift: PosShift; companyName: string }) {
  const { dir, locale, t } = useI18n();
  return <section className="pos-shift-print" dir={dir} lang={locale} aria-hidden="true">
    <style>{posShiftPrintCss}</style>
    <h1>{t("posShift.printTitle", { number: shift.id })}</h1>
    <p>{companyName} · <bdi>{shift.cashBankAccount.code}</bdi> {localizedReferenceName(shift.cashBankAccount)}</p>
    <PosShiftReport shift={shift} />
    <p className="pos-shift-print-signature">{t("posShift.signature")}: ____________________</p>
  </section>;
}

/** Opens the browser print dialog once and unmounts itself through onDone when it closes. */
export function PosShiftPrint({ shift, companyName, onDone }: { shift: PosShift; companyName: string; onDone: () => void }) {
  const printed = useRef(false);
  useEffect(() => {
    window.addEventListener("afterprint", onDone);
    const frame = window.requestAnimationFrame(() => {
      if (printed.current) return;
      printed.current = true;
      window.print();
    });
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener("afterprint", onDone); };
  }, [onDone]);
  return createPortal(<PosShiftPrintSheet shift={shift} companyName={companyName} />, document.body);
}
