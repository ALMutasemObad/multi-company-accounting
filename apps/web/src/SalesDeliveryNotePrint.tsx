import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "./i18n";

/** The slice of a sales order the printed sheet reads (ADR-080 data, unchanged). */
export type DeliveryNotePrintOrder = {
  orderCode: string | null;
  quotationCode: string;
  customerName: string;
  lines: Array<{ lineNumber: number; description: string }>;
};

/** The slice of one delivery note the printed sheet reads. */
export type DeliveryNotePrintDelivery = {
  code: string;
  status: "DELIVERED" | "CANCELLED";
  deliveryDate: string;
  receivedBy: string | null;
  lines: Array<{ lineNumber: number; quantity: string }>;
};

export type DeliveryNotePrintModel = {
  code: string;
  deliveryDate: string;
  orderCode: string;
  customerName: string;
  receivedBy: string | null;
  lines: Array<{ lineNumber: number; description: string; quantity: string }>;
};

/** Six-decimal contract quantities print without their padding zeros. */
export function printQuantity(quantity: string) {
  if (!quantity.includes(".")) return quantity;
  return quantity.replace(/0+$/u, "").replace(/\.$/u, "");
}

/**
 * What one delivery note prints: only the lines handed over on that note,
 * described from the order. A cancelled note has no sheet at all.
 */
export function deliveryNotePrintModel(
  order: DeliveryNotePrintOrder,
  delivery: DeliveryNotePrintDelivery,
): DeliveryNotePrintModel | null {
  if (delivery.status === "CANCELLED") return null;
  const descriptions = new Map(order.lines.map((line) => [line.lineNumber, line.description]));
  return {
    code: delivery.code,
    deliveryDate: delivery.deliveryDate,
    orderCode: order.orderCode ?? order.quotationCode,
    customerName: order.customerName,
    receivedBy: delivery.receivedBy,
    lines: delivery.lines.map((line) => ({
      lineNumber: line.lineNumber,
      description: descriptions.get(line.lineNumber) ?? `#${line.lineNumber}`,
      quantity: printQuantity(line.quantity),
    })),
  };
}

// The sheet is portalled to <body>, so print CSS can hide every other body
// child instead of fighting the modal the panel lives in. On screen the
// sheet never shows; it exists only for the print dialog.
export const salesDeliveryPrintCss = `
.sales-delivery-print { display: none; }
@media print {
  @page { margin: 16mm; }
  body > *:not(.sales-delivery-print) { display: none !important; }
  .sales-delivery-print {
    display: block;
    color: #000;
    background: #fff;
    font-size: 12pt;
    line-height: 1.5;
  }
  .sales-delivery-print h1 { font-size: 18pt; margin: 0 0 12pt; text-align: center; }
  .sales-delivery-print dl {
    display: grid;
    grid-template-columns: max-content 1fr max-content 1fr;
    gap: 4pt 12pt;
    margin: 0 0 14pt;
  }
  .sales-delivery-print dt { font-weight: 700; }
  .sales-delivery-print dd { margin: 0; }
  .sales-delivery-print table { width: 100%; border-collapse: collapse; }
  .sales-delivery-print th,
  .sales-delivery-print td {
    border: 1px solid #000;
    padding: 5pt 8pt;
    text-align: start;
  }
  .sales-delivery-print .sales-delivery-print-signatures {
    display: flex;
    gap: 24pt;
    margin-top: 36pt;
  }
  .sales-delivery-print .sales-delivery-print-signature { flex: 1; }
  .sales-delivery-print .sales-delivery-print-signature p { margin: 0 0 28pt; font-weight: 700; }
  .sales-delivery-print .sales-delivery-print-signature-line {
    border-bottom: 1px solid #000;
    min-height: 18pt;
    margin-bottom: 6pt;
  }
}
`;

/** The paper sheet itself, hidden on screen and shown only when printing. */
export function SalesDeliveryNotePrintSheet({ order, delivery }: {
  order: DeliveryNotePrintOrder;
  delivery: DeliveryNotePrintDelivery;
}) {
  const { dir, locale, t } = useI18n();
  const model = deliveryNotePrintModel(order, delivery);
  if (!model) return null;
  return <section className="sales-delivery-print" dir={dir} lang={locale} aria-hidden="true">
    <style>{salesDeliveryPrintCss}</style>
    <h1>{t("salesDeliveries.print.title")}</h1>
    <dl>
      <dt>{t("salesDeliveries.print.code")}</dt><dd><bdi>{model.code}</bdi></dd>
      <dt>{t("salesDeliveries.date")}</dt><dd><bdi>{model.deliveryDate}</bdi></dd>
      <dt>{t("salesDeliveries.print.orderCode")}</dt><dd><bdi>{model.orderCode}</bdi></dd>
      <dt>{t("salesOrders.customer")}</dt><dd>{model.customerName}</dd>
      <dt>{t("salesDeliveries.receivedBy")}</dt><dd>{model.receivedBy ?? ""}</dd>
    </dl>
    <table>
      <thead><tr>
        <th scope="col">#</th>
        <th scope="col">{t("salesOrders.lineDescription")}</th>
        <th scope="col">{t("salesDeliveries.quantity")}</th>
      </tr></thead>
      <tbody>{model.lines.map((line) => <tr key={line.lineNumber}>
        <td>{line.lineNumber}</td>
        <td>{line.description}</td>
        <td><bdi>{line.quantity}</bdi></td>
      </tr>)}</tbody>
    </table>
    <div className="sales-delivery-print-signatures">
      <div className="sales-delivery-print-signature">
        <p>{t("salesDeliveries.print.deliveredBy")}</p>
        <div className="sales-delivery-print-signature-line" />
        <span>{t("salesDeliveries.print.signature")}</span>
      </div>
      <div className="sales-delivery-print-signature">
        <p>{t("salesDeliveries.receivedBy")}</p>
        <div className="sales-delivery-print-signature-line">{model.receivedBy ?? ""}</div>
        <span>{t("salesDeliveries.print.signature")}</span>
      </div>
    </div>
  </section>;
}

/**
 * Mounts the sheet at body level, opens the browser print dialog once, and
 * reports back when it closes so the panel can unmount the sheet.
 */
export function SalesDeliveryNotePrint({ order, delivery, onDone }: {
  order: DeliveryNotePrintOrder;
  delivery: DeliveryNotePrintDelivery;
  onDone: () => void;
}) {
  const printed = useRef(false);
  const printable = delivery.status !== "CANCELLED";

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
  return createPortal(<SalesDeliveryNotePrintSheet order={order} delivery={delivery} />, document.body);
}
