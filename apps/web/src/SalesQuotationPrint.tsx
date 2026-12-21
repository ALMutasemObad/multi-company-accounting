import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { formatMoney } from "./domain";
import { useI18n } from "./i18n";
import { printQuantity } from "./SalesDeliveryNotePrint";

/** The slice of a quotation the printed sheet reads (ADR-075 data, unchanged). */
export type QuotationPrintOrder = {
  quotationCode: string;
  customerName: string;
  currency: { code: string };
  quotationDate: string;
  validUntil: string | null;
  total: string;
  notes: string | null;
  lines: Array<{
    lineNumber: number;
    description: string;
    quantity: string;
    unitPrice: string;
    discountAmount: string;
    netAmount: string;
  }>;
};

export type QuotationPrintModel = {
  code: string;
  quotationDate: string;
  validUntil: string | null;
  customerName: string;
  currencyCode: string;
  total: string;
  notes: string | null;
  lines: Array<{
    lineNumber: number;
    description: string;
    quantity: string;
    unitPrice: string;
    discountAmount: string;
    netAmount: string;
  }>;
};

/** What the quotation sheet prints: every line, priced as quoted. */
export function quotationPrintModel(order: QuotationPrintOrder): QuotationPrintModel {
  return {
    code: order.quotationCode,
    quotationDate: order.quotationDate,
    validUntil: order.validUntil,
    customerName: order.customerName,
    currencyCode: order.currency.code,
    total: formatMoney(order.total),
    notes: order.notes,
    lines: order.lines.map((line) => ({
      lineNumber: line.lineNumber,
      description: line.description,
      quantity: printQuantity(line.quantity),
      unitPrice: formatMoney(line.unitPrice),
      discountAmount: formatMoney(line.discountAmount),
      netAmount: formatMoney(line.netAmount),
    })),
  };
}

// The sheet is portalled to <body>, so print CSS can hide every other body
// child instead of fighting the modal the panel lives in. On screen the
// sheet never shows; it exists only for the print dialog.
export const salesQuotationPrintCss = `
.sales-quotation-print { display: none; }
@media print {
  @page { margin: 16mm; }
  body > *:not(.sales-quotation-print) { display: none !important; }
  .sales-quotation-print {
    display: block;
    color: #000;
    background: #fff;
    font-size: 12pt;
    line-height: 1.5;
  }
  .sales-quotation-print h1 { font-size: 18pt; margin: 0 0 12pt; text-align: center; }
  .sales-quotation-print dl {
    display: grid;
    grid-template-columns: max-content 1fr max-content 1fr;
    gap: 4pt 12pt;
    margin: 0 0 14pt;
  }
  .sales-quotation-print dt { font-weight: 700; }
  .sales-quotation-print dd { margin: 0; }
  .sales-quotation-print table { width: 100%; border-collapse: collapse; }
  .sales-quotation-print th,
  .sales-quotation-print td {
    border: 1px solid #000;
    padding: 5pt 8pt;
    text-align: start;
  }
  .sales-quotation-print .sales-quotation-print-total {
    font-weight: 700;
    margin-top: 12pt;
    text-align: end;
  }
  .sales-quotation-print .sales-quotation-print-notes { margin-top: 12pt; }
}
`;

/** The paper sheet itself, hidden on screen and shown only when printing. */
export function SalesQuotationPrintSheet({ order }: { order: QuotationPrintOrder }) {
  const { dir, locale, t } = useI18n();
  const model = quotationPrintModel(order);
  return <section className="sales-quotation-print" dir={dir} lang={locale} aria-hidden="true">
    <style>{salesQuotationPrintCss}</style>
    <h1>{t("salesOrders.print.title")}</h1>
    <dl>
      <dt>{t("salesOrders.print.code")}</dt><dd><bdi>{model.code}</bdi></dd>
      <dt>{t("salesOrders.quotationDate")}</dt><dd><bdi>{model.quotationDate}</bdi></dd>
      <dt>{t("salesOrders.validUntil")}</dt><dd>{model.validUntil ? <bdi>{model.validUntil}</bdi> : ""}</dd>
      <dt>{t("salesOrders.customer")}</dt><dd>{model.customerName}</dd>
    </dl>
    <table>
      <thead><tr>
        <th scope="col">#</th>
        <th scope="col">{t("salesOrders.lineDescription")}</th>
        <th scope="col">{t("salesOrders.quantity")}</th>
        <th scope="col">{t("salesOrders.unitPrice")}</th>
        <th scope="col">{t("salesOrders.discount")}</th>
        <th scope="col">{t("salesOrders.print.netAmount")}</th>
      </tr></thead>
      <tbody>{model.lines.map((line) => <tr key={line.lineNumber}>
        <td>{line.lineNumber}</td>
        <td>{line.description}</td>
        <td><bdi>{line.quantity}</bdi></td>
        <td><bdi>{line.unitPrice}</bdi></td>
        <td><bdi>{line.discountAmount}</bdi></td>
        <td><bdi>{line.netAmount}</bdi></td>
      </tr>)}</tbody>
    </table>
    <p className="sales-quotation-print-total">{t("salesOrders.total")}: <bdi>{model.total} {model.currencyCode}</bdi></p>
    {model.notes && <p className="sales-quotation-print-notes">{t("salesOrders.notes")}: {model.notes}</p>}
  </section>;
}

/**
 * Mounts the sheet at body level, opens the browser print dialog once, and
 * reports back when it closes so the panel can unmount the sheet.
 */
export function SalesQuotationPrint({ order, onDone }: {
  order: QuotationPrintOrder;
  onDone: () => void;
}) {
  const printed = useRef(false);

  useEffect(() => {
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
  }, [onDone]);

  return createPortal(<SalesQuotationPrintSheet order={order} />, document.body);
}
