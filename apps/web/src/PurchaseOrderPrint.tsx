import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { formatMoney } from "./domain";
import { useI18n } from "./i18n";
import { printQuantity } from "./SalesDeliveryNotePrint";

/** The slice of a purchase order the printed sheet reads (ADR-033 data, unchanged). */
export type PurchaseOrderPrintOrder = {
  code: string;
  status: "DRAFT" | "APPROVED" | "CLOSED" | "CANCELLED";
  supplierName: string;
  currency: { code: string };
  orderDate: string;
  expectedDate: string | null;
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

export type PurchaseOrderPrintModel = {
  code: string;
  orderDate: string;
  expectedDate: string | null;
  supplierName: string;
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

/**
 * What one purchase order prints for the supplier: its code, dates, lines
 * with quantities and prices, and the total — no internal ids, accounts or
 * received/invoiced progress. A cancelled order has no sheet at all.
 */
export function purchaseOrderPrintModel(order: PurchaseOrderPrintOrder): PurchaseOrderPrintModel | null {
  if (order.status === "CANCELLED") return null;
  return {
    code: order.code,
    orderDate: order.orderDate,
    expectedDate: order.expectedDate,
    supplierName: order.supplierName,
    currencyCode: order.currency.code,
    total: order.total,
    notes: order.notes,
    lines: order.lines.map((line) => ({
      lineNumber: line.lineNumber,
      description: line.description,
      quantity: printQuantity(line.quantity),
      unitPrice: line.unitPrice,
      discountAmount: line.discountAmount,
      netAmount: line.netAmount,
    })),
  };
}

// The sheet is portalled to <body>, so print CSS can hide every other body
// child instead of fighting the modal the panel lives in. On screen the
// sheet never shows; it exists only for the print dialog.
export const purchaseOrderPrintCss = `
.purchase-order-print { display: none; }
@media print {
  @page { margin: 16mm; }
  body > *:not(.purchase-order-print) { display: none !important; }
  .purchase-order-print {
    display: block;
    color: #000;
    background: #fff;
    font-size: 12pt;
    line-height: 1.5;
  }
  .purchase-order-print h1 { font-size: 18pt; margin: 0 0 12pt; text-align: center; }
  .purchase-order-print dl {
    display: grid;
    grid-template-columns: max-content 1fr max-content 1fr;
    gap: 4pt 12pt;
    margin: 0 0 14pt;
  }
  .purchase-order-print dt { font-weight: 700; }
  .purchase-order-print dd { margin: 0; }
  .purchase-order-print table { width: 100%; border-collapse: collapse; }
  .purchase-order-print th,
  .purchase-order-print td {
    border: 1px solid #000;
    padding: 5pt 8pt;
    text-align: start;
  }
  .purchase-order-print tfoot th { text-align: end; }
  .purchase-order-print .purchase-order-print-notes { margin-top: 14pt; }
  .purchase-order-print .purchase-order-print-signatures {
    display: flex;
    gap: 24pt;
    margin-top: 36pt;
  }
  .purchase-order-print .purchase-order-print-signature { flex: 1; }
  .purchase-order-print .purchase-order-print-signature p { margin: 0 0 28pt; font-weight: 700; }
  .purchase-order-print .purchase-order-print-signature-line {
    border-bottom: 1px solid #000;
    min-height: 18pt;
    margin-bottom: 6pt;
  }
}
`;

/** The paper sheet itself, hidden on screen and shown only when printing. */
export function PurchaseOrderPrintSheet({ order }: { order: PurchaseOrderPrintOrder }) {
  const { dir, locale, t } = useI18n();
  const model = purchaseOrderPrintModel(order);
  if (!model) return null;
  return <section className="purchase-order-print" dir={dir} lang={locale} aria-hidden="true">
    <style>{purchaseOrderPrintCss}</style>
    <h1>{t("purchaseOrders.print.title")}</h1>
    <dl>
      <dt>{t("purchaseOrders.code")}</dt><dd><bdi>{model.code}</bdi></dd>
      <dt>{t("purchaseOrders.orderDate")}</dt><dd><bdi>{model.orderDate}</bdi></dd>
      <dt>{t("purchaseOrders.supplier")}</dt><dd>{model.supplierName}</dd>
      <dt>{t("purchaseOrders.expectedDate")}</dt><dd>{model.expectedDate ? <bdi>{model.expectedDate}</bdi> : ""}</dd>
      <dt>{t("purchaseOrders.currency")}</dt><dd><bdi>{model.currencyCode}</bdi></dd>
    </dl>
    <table>
      <thead><tr>
        <th scope="col">#</th>
        <th scope="col">{t("purchaseOrders.lineDescription")}</th>
        <th scope="col">{t("purchaseOrders.quantity")}</th>
        <th scope="col">{t("purchaseOrders.unitPrice")}</th>
        <th scope="col">{t("purchaseOrders.discount")}</th>
        <th scope="col">{t("purchaseOrders.total")}</th>
      </tr></thead>
      <tbody>{model.lines.map((line) => <tr key={line.lineNumber}>
        <td>{line.lineNumber}</td>
        <td>{line.description}</td>
        <td><bdi>{line.quantity}</bdi></td>
        <td><bdi>{formatMoney(line.unitPrice)}</bdi></td>
        <td><bdi>{formatMoney(line.discountAmount)}</bdi></td>
        <td><bdi>{formatMoney(line.netAmount)}</bdi></td>
      </tr>)}</tbody>
      <tfoot><tr>
        <th scope="row" colSpan={5}>{t("purchaseOrders.total")}</th>
        <td><bdi>{formatMoney(model.total)} {model.currencyCode}</bdi></td>
      </tr></tfoot>
    </table>
    {model.notes && <p className="purchase-order-print-notes"><strong>{t("purchaseOrders.notes")}:</strong> {model.notes}</p>}
    <div className="purchase-order-print-signatures">
      <div className="purchase-order-print-signature">
        <p>{t("purchaseOrders.supplier")}</p>
        <div className="purchase-order-print-signature-line" />
        <span>{t("purchaseOrders.print.signature")}</span>
      </div>
    </div>
  </section>;
}

/**
 * Mounts the sheet at body level, opens the browser print dialog once, and
 * reports back when it closes so the panel can unmount the sheet.
 */
export function PurchaseOrderPrint({ order, onDone }: {
  order: PurchaseOrderPrintOrder;
  onDone: () => void;
}) {
  const printed = useRef(false);
  const printable = order.status !== "CANCELLED";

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
  return createPortal(<PurchaseOrderPrintSheet order={order} />, document.body);
}
