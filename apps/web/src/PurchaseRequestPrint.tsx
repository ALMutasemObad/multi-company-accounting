import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { formatMoney } from "./domain";
import { useI18n, type TranslationKey } from "./i18n";
import { printQuantity } from "./SalesDeliveryNotePrint";

/** The slice of a purchase request the printed sheet reads (ADR-092 data, unchanged). */
export type PurchaseRequestPrintRequest = {
  code: string;
  status: "DRAFT" | "AWAITING_APPROVAL" | "APPROVED" | "ORDERED" | "CANCELLED";
  requestDate: string;
  neededBy: string | null;
  suggestedSupplier: { nameAr: string } | null;
  estimatedTotal: string;
  lines: Array<{
    lineNumber: number;
    description: string;
    quantity: string;
    estimatedUnitPrice: string;
    estimatedAmount: string;
  }>;
};

export type PurchaseRequestPrintModel = {
  code: string;
  status: PurchaseRequestPrintRequest["status"];
  requestDate: string;
  neededBy: string | null;
  suggestedSupplierName: string | null;
  estimatedTotal: string;
  lines: Array<{
    lineNumber: number;
    description: string;
    quantity: string;
    estimatedUnitPrice: string;
    estimatedAmount: string;
  }>;
};

/**
 * What one purchase request prints: its code, dates, suggested supplier,
 * status, and lines with quantities and estimated prices — no internal ids,
 * accounts or approval bookkeeping. A cancelled request has no sheet at all.
 */
export function purchaseRequestPrintModel(request: PurchaseRequestPrintRequest): PurchaseRequestPrintModel | null {
  if (request.status === "CANCELLED") return null;
  return {
    code: request.code,
    status: request.status,
    requestDate: request.requestDate,
    neededBy: request.neededBy,
    suggestedSupplierName: request.suggestedSupplier?.nameAr ?? null,
    estimatedTotal: request.estimatedTotal,
    lines: request.lines.map((line) => ({
      lineNumber: line.lineNumber,
      description: line.description,
      quantity: printQuantity(line.quantity),
      estimatedUnitPrice: line.estimatedUnitPrice,
      estimatedAmount: line.estimatedAmount,
    })),
  };
}

// The sheet is portalled to <body>, so print CSS can hide every other body
// child instead of fighting the modal the panel lives in. On screen the
// sheet never shows; it exists only for the print dialog.
export const purchaseRequestPrintCss = `
.purchase-request-print { display: none; }
@media print {
  @page { margin: 16mm; }
  body > *:not(.purchase-request-print) { display: none !important; }
  .purchase-request-print {
    display: block;
    color: #000;
    background: #fff;
    font-size: 12pt;
    line-height: 1.5;
  }
  .purchase-request-print h1 { font-size: 18pt; margin: 0 0 12pt; text-align: center; }
  .purchase-request-print dl {
    display: grid;
    grid-template-columns: max-content 1fr max-content 1fr;
    gap: 4pt 12pt;
    margin: 0 0 14pt;
  }
  .purchase-request-print dt { font-weight: 700; }
  .purchase-request-print dd { margin: 0; }
  .purchase-request-print table { width: 100%; border-collapse: collapse; }
  .purchase-request-print th,
  .purchase-request-print td {
    border: 1px solid #000;
    padding: 5pt 8pt;
    text-align: start;
  }
  .purchase-request-print tfoot th { text-align: end; }
  .purchase-request-print .purchase-request-print-signatures {
    display: flex;
    gap: 24pt;
    margin-top: 36pt;
  }
  .purchase-request-print .purchase-request-print-signature { flex: 1; }
  .purchase-request-print .purchase-request-print-signature p { margin: 0 0 28pt; font-weight: 700; }
  .purchase-request-print .purchase-request-print-signature-line {
    border-bottom: 1px solid #000;
    min-height: 18pt;
    margin-bottom: 6pt;
  }
}
`;

/** The paper sheet itself, hidden on screen and shown only when printing. */
export function PurchaseRequestPrintSheet({ request }: { request: PurchaseRequestPrintRequest }) {
  const { dir, locale, t } = useI18n();
  const model = purchaseRequestPrintModel(request);
  if (!model) return null;
  return <section className="purchase-request-print" dir={dir} lang={locale} aria-hidden="true">
    <style>{purchaseRequestPrintCss}</style>
    <h1>{t("purchaseRequests.print.title")}</h1>
    <dl>
      <dt>{t("purchaseRequests.code")}</dt><dd><bdi>{model.code}</bdi></dd>
      <dt>{t("purchaseRequests.requestDate")}</dt><dd><bdi>{model.requestDate}</bdi></dd>
      <dt>{t("purchaseRequests.neededBy")}</dt><dd>{model.neededBy ? <bdi>{model.neededBy}</bdi> : ""}</dd>
      <dt>{t("purchaseRequests.suggestedSupplier")}</dt><dd>{model.suggestedSupplierName ?? t("purchaseRequests.noSupplier")}</dd>
      <dt>{t("purchaseRequests.statusLabel")}</dt><dd>{t(`purchaseRequests.status.${model.status}` as TranslationKey)}</dd>
    </dl>
    <table>
      <thead><tr>
        <th scope="col">#</th>
        <th scope="col">{t("purchaseRequests.lineDescription")}</th>
        <th scope="col">{t("purchaseRequests.quantity")}</th>
        <th scope="col">{t("purchaseRequests.estimatedUnitPrice")}</th>
        <th scope="col">{t("purchaseRequests.print.estimatedAmount")}</th>
      </tr></thead>
      <tbody>{model.lines.map((line) => <tr key={line.lineNumber}>
        <td>{line.lineNumber}</td>
        <td>{line.description}</td>
        <td><bdi>{line.quantity}</bdi></td>
        <td><bdi>{formatMoney(line.estimatedUnitPrice)}</bdi></td>
        <td><bdi>{formatMoney(line.estimatedAmount)}</bdi></td>
      </tr>)}</tbody>
      <tfoot><tr>
        <th scope="row" colSpan={4}>{t("purchaseRequests.estimatedTotal")}</th>
        <td><bdi>{formatMoney(model.estimatedTotal)}</bdi></td>
      </tr></tfoot>
    </table>
    <div className="purchase-request-print-signatures">
      <div className="purchase-request-print-signature">
        <p>{t("purchaseRequests.print.requestedBy")}</p>
        <div className="purchase-request-print-signature-line" />
        <span>{t("purchaseRequests.print.signature")}</span>
      </div>
    </div>
  </section>;
}

/**
 * Mounts the sheet at body level, opens the browser print dialog once, and
 * reports back when it closes so the panel can unmount the sheet.
 */
export function PurchaseRequestPrint({ request, onDone }: {
  request: PurchaseRequestPrintRequest;
  onDone: () => void;
}) {
  const printed = useRef(false);
  const printable = request.status !== "CANCELLED";

  useEffect(() => {
    if (!printable) { onDone(); return; }
    const done = () => onDone();
    window.addEventListener("afterprint", done);
    const frame = window.requestAnimationFrame(() => {
      if (printed.current) return;
      printed.current = true;
      window.print();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
    };
  }, [onDone, printable]);

  if (!printable) return null;
  return createPortal(<PurchaseRequestPrintSheet request={request} />, document.body);
}
