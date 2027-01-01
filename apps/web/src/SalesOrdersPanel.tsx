import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { documentCommandDialog, useActionDialog } from "./ActionDialog";
import { api, ApiError, idempotencyKey } from "./api";
import { companyCalendarDate } from "./company-calendar-date";
import { useAuthorization } from "./authorization-context";
import { formatMoney, statusLabel } from "./domain";
import { localizedReferenceName, translate as t, type TranslationKey } from "./i18n";
import { ReferenceCombobox } from "./ReferenceCombobox";
import { SalesDeliveryNotePrint } from "./SalesDeliveryNotePrint";
import { SalesOrderAvailabilitySection } from "./SalesOrderAvailabilitySection";
import { SalesOrderBacklogSection } from "./SalesOrderBacklogSection";
import { SalesQuotationPrint } from "./SalesQuotationPrint";
import type { Account, Currency, Customer, FiscalPeriod, InventoryItem, ListResponse, Warehouse } from "./types";
import { Button, Modal, Spinner } from "./ui";

type OrderStatus = "DRAFT" | "SENT" | "CONFIRMED" | "CLOSED" | "CANCELLED";
export type SalesOrder = {
  id: string;
  quotationCode: string;
  orderCode: string | null;
  status: OrderStatus;
  customerName: string;
  currency: { id: string; code: string };
  quotationDate: string;
  validUntil: string | null;
  total: string;
  notes: string | null;
  cancelReason: string | null;
  version: number;
  lines: Array<{ lineNumber: number; inventoryItemId: string | null; description: string; quantity: string; unitPrice: string; discountAmount: string; netAmount: string; invoicedQuantity: string; deliveredQuantity: string }>;
  invoices: Array<{ salesInvoiceId: string; documentNumber: string; status: string; total: string }>;
  deliveries: SalesDelivery[];
};
export type SalesDelivery = {
  id: string;
  code: string;
  status: "DELIVERED" | "CANCELLED";
  deliveryDate: string;
  receivedBy: string | null;
  notes: string | null;
  cancelReason: string | null;
  version: number;
  lines: Array<{ lineNumber: number; quantity: string }>;
};

type DraftLine = { inventoryItemId: string; inventoryItemLabel: string; description: string; quantity: string; unitPrice: string; discountAmount: string; revenueAccountId: string; revenueAccountLabel: string };
const todayIso = () => new Date().toISOString().slice(0, 10);
const blankLine = (): DraftLine => ({ inventoryItemId: "", inventoryItemLabel: "", description: "", quantity: "1", unitPrice: "0", discountAmount: "0", revenueAccountId: "", revenueAccountLabel: "" });

const scale6 = (value: string) => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 1_000_000n + BigInt((fraction + "000000").slice(0, 6));
};
/** What is still open on an order line, in the contract's six decimals. */
export function openSalesQuantity(line: { quantity: string; invoicedQuantity: string }) {
  const open = scale6(line.quantity) - scale6(line.invoicedQuantity);
  return open > 0n ? `${open / 1_000_000n}.${(open % 1_000_000n).toString().padStart(6, "0")}` : "0.000000";
}
/** What is still to be handed to the customer on an order line (ADR-080). */
export function undeliveredQuantity(line: { quantity: string; deliveredQuantity: string }) {
  return openSalesQuantity({ quantity: line.quantity, invoicedQuantity: line.deliveredQuantity });
}
/** The quotation code until it is confirmed, then the order code beside it. */
export function salesOrderLabel(order: Pick<SalesOrder, "quotationCode" | "orderCode">) {
  return order.orderCode ? `${order.orderCode} (${order.quotationCode})` : order.quotationCode;
}
/** A quotation past its last valid day, read against the company's own calendar day. */
export function quotationExpired(order: Pick<SalesOrder, "status" | "validUntil">, today: string) {
  return (order.status === "DRAFT" || order.status === "SENT") && order.validUntil !== null && order.validUntil < today;
}

const orderStatus = (status: OrderStatus) => t(`salesOrders.status.${status}` as TranslationKey);
const blockedByShortage = (cause: unknown): cause is ApiError =>
  cause instanceof ApiError && (cause.reason === "STOCK_SHORTAGE" || cause.reason === "WAREHOUSE_REQUIRED");
const reasonMessage = (cause: unknown) => cause instanceof Error ? cause.message : t("salesOrders.error");

type Props = { periods: FiscalPeriod[]; currencies: Currency[]; today: string; notify: (message: string, tone?: "error") => void; onInvoiceCreated: () => void };

// ADR-075: a quotation becomes a sales order on confirmation; neither posts anything. A confirmed order drafts sales invoices.
export function SalesOrdersPanel({ periods, currencies, today, notify, onInvoiceCreated }: Props) {
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = permissionSet.has("sales_orders.manage");
  const canInvoice = permissionSet.has("sales_invoices.create");
  const canDeliver = permissionSet.has("sales_orders.deliver");
  const canOverrideShortage = permissionSet.has("sales_orders.override_shortage");
  const [orders, setOrders] = useState<SalesOrder[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<SalesOrder | null>(null);

  useEffect(() => {
    let active = true;
    api<ListResponse<SalesOrder>>("/sales-orders?page=1&pageSize=25")
      .then((page) => { if (active) { setOrders(page.data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  async function command(order: SalesOrder, action: "send" | "confirm" | "close" | "cancel") {
    let reason = "";
    if (action === "cancel") {
      const answer = await askAction(documentCommandDialog(t, "cancel", salesOrderLabel(order), companyCalendarDate(selectedCompany?.timezone)));
      if (!answer) return;
      reason = answer.reason;
    }
    const send = (extra: object) => api<SalesOrder>(`/sales-orders/${order.id}/${action}`, { method: "POST", body: JSON.stringify({ version: order.version, ...extra }) });
    try {
      let updated: SalesOrder;
      try {
        updated = await send(reason ? { reason: reason.trim() } : {});
      } catch (cause) {
        // ADR-181: the refused order is unchanged; whoever holds the right may confirm it with a reason.
        if (action !== "confirm" || !canOverrideShortage || !blockedByShortage(cause)) throw cause;
        const answer = await askAction({
          title: t("salesOrders.shortageOverride.title", { value1: salesOrderLabel(order) }),
          message: `${cause.message} ${t("salesOrders.shortageOverride.message")}`,
          confirmLabel: t("salesOrders.shortageOverride.confirm"),
          danger: true,
          reason: { label: t("actionDialog.reason"), minLength: 10, maxLength: 500 },
        });
        if (!answer) return;
        updated = await send({ shortageOverrideReason: answer.reason });
      }
      setSelected(updated); refresh(); notify(t(action === "confirm" ? "salesOrders.confirmed" : "salesOrders.saved"));
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  return <article className="panel sales-orders-panel">
    <header><div><h2>{t("salesOrders.title")}</h2><p>{t("salesOrders.description")}</p></div></header>
    {canManage && <Button icon="plus" onClick={() => setCreating(true)}>{t("salesOrders.new")}</Button>}
    {failed ? <div role="alert"><p>{t("salesOrders.loadError")}</p><Button variant="secondary" onClick={refresh}>{t("common.retry")}</Button></div>
      : !orders ? <Spinner label={t("common.loading")} />
      : orders.length === 0 ? <p>{t("salesOrders.empty")}</p>
      : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("salesOrders.code")}</th><th>{t("salesOrders.customer")}</th><th>{t("salesOrders.quotationDate")}</th><th>{t("salesOrders.statusLabel")}</th><th>{t("salesOrders.total")}</th><th>{t("salesOrders.open")}</th></tr></thead>
        <tbody>{orders.map((order) => <tr key={order.id}><td><bdi>{salesOrderLabel(order)}</bdi></td><td>{order.customerName}</td><td><bdi>{order.quotationDate}</bdi></td>
          <td>{orderStatus(order.status)}{quotationExpired(order, today) && <small> · {t("salesOrders.expired")}</small>}</td><td><bdi>{formatMoney(order.total)} {order.currency.code}</bdi></td>
          <td><Button variant="secondary" onClick={() => setSelected(order)}>{t("salesOrders.open")}</Button></td></tr>)}</tbody>
      </table></div>}
    <SalesOrderBacklogSection notify={notify} />
    {creating && <OrderForm currencies={currencies} today={today} onClose={() => setCreating(false)} onSaved={(order) => { setCreating(false); setSelected(order); refresh(); notify(t("salesOrders.saved")); }} />}
    {selected && <OrderDetails order={selected} periods={periods} today={today} canManage={canManage} canInvoice={canInvoice} canDeliver={canDeliver} onClose={() => setSelected(null)} onCommand={(action) => void command(selected, action)}
      onInvoiced={(order) => { setSelected(order); refresh(); onInvoiceCreated(); notify(t("salesOrders.invoiced")); }}
      onDelivered={(order, message) => { setSelected(order); refresh(); notify(message); }} notifyError={(message) => notify(message, "error")} />}
    {actionDialog}
  </article>;
}

function OrderForm({ currencies, today, onClose, onSaved }: { currencies: Currency[]; today: string; onClose: () => void; onSaved: (order: SalesOrder) => void }) {
  const [customerId, setCustomerId] = useState("");
  const [currencyId, setCurrencyId] = useState(currencies.find((currency) => currency.isBase)?.id ?? currencies[0]?.id ?? "");
  const [quotationDate, setQuotationDate] = useState(today || todayIso());
  const [validUntil, setValidUntil] = useState("");
  const [notes, setNotes] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const setLine = (index: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!customerId || lines.some((line) => !line.revenueAccountId || !line.description.trim())) { setError(t("salesOrders.incomplete")); return; }
    if (!warehouseId && lines.some((line) => line.inventoryItemId)) { setError(t("salesOrders.warehouseRequired")); return; }
    setSaving(true); setError("");
    try {
      onSaved(await api<SalesOrder>("/sales-orders", { method: "POST", body: JSON.stringify({
        customerId, warehouseId: warehouseId || null, currencyId, quotationDate, validUntil: validUntil || null, notes: notes.trim() || null,
        lines: lines.map((line) => ({ inventoryItemId: line.inventoryItemId || null, description: line.description.trim(), quantity: line.quantity.trim(), unitPrice: line.unitPrice.trim(), discountAmount: line.discountAmount.trim() || "0", revenueAccountId: line.revenueAccountId })),
      }) }));
    } catch (cause) { setError(reasonMessage(cause)); } finally { setSaving(false); }
  }

  return <Modal title={t("salesOrders.new")} description={t("salesOrders.formHint")} onClose={onClose} wide><form className="form-grid" onSubmit={(event) => void submit(event)}>
    {error && <div className="form-error full" role="alert">{error}</div>}
    <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>
    <label><span>{t("salesOrders.customer")}</span><ReferenceCombobox<Customer> endpoint="/customers?active=true" value={customerId} onChange={(customer) => setCustomerId(customer?.id ?? "")} optionLabel={(customer) => `${customer.code} — ${localizedReferenceName(customer)}`} placeholder={t("salesOrders.customer")} searchLabel={t("salesOrders.customer")} required /></label>
    <label><span>{t("salesOrders.currency")}</span><select value={currencyId} onChange={(event) => setCurrencyId(event.target.value)} required>{currencies.map((currency) => <option key={currency.id} value={currency.id}>{currency.code} — {localizedReferenceName(currency)}</option>)}</select></label>
    <label><span>{t("salesOrders.quotationDate")}</span><input type="date" value={quotationDate} onChange={(event) => setQuotationDate(event.target.value)} required /></label>
    <label><span>{t("salesOrders.validUntil")}</span><input type="date" value={validUntil} min={quotationDate} onChange={(event) => setValidUntil(event.target.value)} /></label>
    <label className="full"><span>{t("invoiceInventory.warehouse")}</span><ReferenceCombobox<Warehouse> endpoint="/warehouses?active=true" value={warehouseId} onChange={(warehouse) => setWarehouseId(warehouse?.id ?? "")} optionLabel={(warehouse) => `${warehouse.code} — ${localizedReferenceName(warehouse)}`} placeholder={t("invoiceInventory.noWarehouse")} searchLabel={t("invoiceInventory.warehouse")} optionalLabel={t("invoiceInventory.noWarehouse")} /></label>
    <label className="full"><span>{t("salesOrders.notes")}</span><input maxLength={1000} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
    <fieldset className="full invoice-lines-field"><legend>{t("salesOrders.lines")}</legend><div className="invoice-line-list">{lines.map((line, index) => <div className="invoice-line-editor" key={index}>
      <span className="line-index">{index + 1}</span>
      <label className="line-item"><span>{t("invoiceInventory.item")}</span><ReferenceCombobox<InventoryItem> endpoint="/inventory-items?active=true" value={line.inventoryItemId} selectedLabel={line.inventoryItemLabel}
        onChange={(item) => setLine(index, { inventoryItemId: item?.id ?? "", inventoryItemLabel: item ? `${item.code} — ${localizedReferenceName(item)}` : "", ...(item && !line.description.trim() ? { description: localizedReferenceName(item) } : {}) })}
        optionLabel={(item) => `${item.code} — ${localizedReferenceName(item)} (${item.unitOfMeasure.code})`} placeholder={t("invoiceInventory.manualLine")} searchLabel={t("invoiceInventory.item")} optionalLabel={t("invoiceInventory.manualLine")} /></label>
      <label className="line-description"><span>{t("salesOrders.lineDescription")}</span><input value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} required /></label>
      <label className="line-quantity"><span>{t("salesOrders.quantity")}</span><input dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} required /></label>
      <label className="line-unit-price"><span>{t("salesOrders.unitPrice")}</span><input dir="ltr" inputMode="decimal" value={line.unitPrice} onChange={(event) => setLine(index, { unitPrice: event.target.value })} required /></label>
      <label className="line-discount"><span>{t("salesOrders.discount")}</span><input dir="ltr" inputMode="decimal" value={line.discountAmount} onChange={(event) => setLine(index, { discountAmount: event.target.value })} /></label>
      <label className="line-account"><span>{t("salesOrders.account")}</span><ReferenceCombobox<Account> endpoint="/accounts?active=true&allowsPosting=true&accountClasses=REVENUE" value={line.revenueAccountId} selectedLabel={line.revenueAccountLabel}
        onChange={(account) => setLine(index, { revenueAccountId: account?.id ?? "", revenueAccountLabel: account ? `${account.code} — ${localizedReferenceName(account)}` : "" })} optionLabel={(account) => `${account.code} — ${localizedReferenceName(account)}`} placeholder={t("salesOrders.account")} searchLabel={t("salesOrders.account")} required /></label>
      <Button type="button" className="line-delete" variant="ghost" icon="trash" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, position) => position !== index))}>{t("salesOrders.removeLine")}</Button>
    </div>)}</div><Button type="button" variant="secondary" icon="plus" disabled={lines.length >= 200} onClick={() => setLines((current) => [...current, blankLine()])}>{t("salesOrders.addLine")}</Button></fieldset>
    <div className="form-actions full"><Button type="button" variant="secondary" onClick={onClose}>{t("salesOrders.close")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("salesOrders.save")}</Button></div>
  </form></Modal>;
}

type DetailsProps = {
  order: SalesOrder; periods: FiscalPeriod[]; today: string; canManage: boolean; canInvoice: boolean; canDeliver: boolean;
  onClose: () => void; onCommand: (action: "send" | "confirm" | "close" | "cancel") => void; onInvoiced: (order: SalesOrder) => void;
  onDelivered: (order: SalesOrder, message: string) => void; notifyError: (message: string) => void;
};

function OrderDetails({ order, periods, today, canManage, canInvoice, canDeliver, onClose, onCommand, onInvoiced, onDelivered, notifyError }: DetailsProps) {
  const open = periods.filter((period) => period.status !== "CLOSED");
  const [periodId, setPeriodId] = useState(open[0]?.id ?? "");
  const [documentDate, setDocumentDate] = useState(today || todayIso());
  const [dueDate, setDueDate] = useState(today || todayIso());
  const [exchangeRate, setExchangeRate] = useState("1.00000000");
  const [quantities, setQuantities] = useState<Record<number, string>>(() => Object.fromEntries(order.lines.map((line) => [line.lineNumber, openSalesQuantity(line) === "0.000000" ? "" : openSalesQuantity(line)])));
  const [busy, setBusy] = useState(false);
  const [printingQuotation, setPrintingQuotation] = useState(false);
  const stopPrintingQuotation = useCallback(() => setPrintingQuotation(false), []);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const canDraft = order.status === "CONFIRMED" && canInvoice;
  const expired = quotationExpired(order, today);

  async function draftInvoice(event: FormEvent) {
    event.preventDefault();
    const lines = order.lines.flatMap((line) => {
      const quantity = quantities[line.lineNumber]?.trim();
      return quantity && Number(quantity) > 0 ? [{ lineNumber: line.lineNumber, quantity }] : [];
    });
    if (!periodId || lines.length === 0) { notifyError(t("salesOrders.incomplete")); return; }
    const body = JSON.stringify({ fiscalPeriodId: periodId, documentDate, dueDate, exchangeRate, lines });
    // A retry of the same request keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("sales-order-invoice", crypto.randomUUID()) };
    setBusy(true);
    try {
      const result = await api<{ salesInvoiceId: string; order: SalesOrder }>(`/sales-orders/${order.id}/invoices`, { method: "POST", body, idempotencyKey: attempt.current.key });
      attempt.current = null;
      onInvoiced(result.order);
    } catch (cause) { notifyError(reasonMessage(cause)); } finally { setBusy(false); }
  }

  return <Modal title={`${salesOrderLabel(order)} — ${order.customerName}`} description={`${orderStatus(order.status)} · ${order.quotationDate}${order.validUntil ? ` → ${order.validUntil}` : ""}`} onClose={onClose} wide>
    {expired && <p className="inline-notice" role="status">{t("salesOrders.expiredHint")}</p>}
    {order.notes && <p>{order.notes}</p>}
    {order.cancelReason && <p role="status">{order.cancelReason}</p>}
    <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
      <thead><tr><th>#</th><th>{t("salesOrders.lineDescription")}</th><th>{t("salesOrders.quantity")}</th><th>{t("salesOrders.invoicedQuantity")}</th><th>{t("salesDeliveries.deliveredQuantity")}</th><th>{t("salesOrders.unitPrice")}</th><th>{t("salesOrders.total")}</th>{canDraft && <th>{t("salesOrders.invoiceQuantity")}</th>}</tr></thead>
      <tbody>{order.lines.map((line) => <tr key={line.lineNumber}><td>{line.lineNumber}</td><td>{line.description}</td><td><bdi>{line.quantity}</bdi></td><td><bdi>{line.invoicedQuantity}</bdi></td><td><bdi>{line.deliveredQuantity}</bdi></td><td><bdi>{formatMoney(line.unitPrice)}</bdi></td><td><bdi>{formatMoney(line.netAmount)}</bdi></td>
        {canDraft && <td><input dir="ltr" inputMode="decimal" aria-label={`${t("salesOrders.invoiceQuantity")} — ${line.description}`} placeholder={openSalesQuantity(line)} disabled={openSalesQuantity(line) === "0.000000"}
          value={quantities[line.lineNumber] ?? ""} onChange={(event) => setQuantities((current) => ({ ...current, [line.lineNumber]: event.target.value }))} /></td>}</tr>)}</tbody>
    </table></div>
    <p><strong>{t("salesOrders.total")}: <bdi>{formatMoney(order.total)} {order.currency.code}</bdi></strong></p>
    <div className="form-actions"><Button variant="secondary" icon="print" onClick={() => setPrintingQuotation(true)}>{t("salesOrders.print.action")}</Button></div>
    {printingQuotation && <SalesQuotationPrint order={order} onDone={stopPrintingQuotation} />}
    {order.invoices.length > 0 && <section aria-labelledby="so-invoices"><h3 id="so-invoices">{t("salesOrders.invoices")}</h3><ul>{order.invoices.map((invoice) => <li key={invoice.salesInvoiceId}><bdi>{invoice.documentNumber}</bdi> · {statusLabel(invoice.status as Parameters<typeof statusLabel>[0])} · <bdi>{formatMoney(invoice.total)}</bdi></li>)}</ul></section>}
    <SalesOrderAvailabilitySection key={order.id} order={order} />
    <DeliveriesSection order={order} today={today} canDeliver={canDeliver} onDelivered={onDelivered} notifyError={notifyError} />
    {canDraft && <form className="form-grid" onSubmit={(event) => void draftInvoice(event)}>
      <h3 className="full">{t("salesOrders.draftInvoice")}</h3>
      <label><span>{t("salesOrders.period")}</span><select value={periodId} onChange={(event) => setPeriodId(event.target.value)} required>{open.map((period) => <option key={period.id} value={period.id}>{period.name}</option>)}</select></label>
      <label><span>{t("salesOrders.documentDate")}</span><input type="date" value={documentDate} onChange={(event) => setDocumentDate(event.target.value)} required /></label>
      <label><span>{t("salesOrders.dueDate")}</span><input type="date" value={dueDate} min={documentDate} onChange={(event) => setDueDate(event.target.value)} required /></label>
      <label><span>{t("salesOrders.exchangeRate")}</span><input dir="ltr" value={exchangeRate} onChange={(event) => setExchangeRate(event.target.value)} required /></label>
      <div className="form-actions full"><Button type="submit" disabled={busy}>{busy ? t("common.saving") : t("salesOrders.draftInvoice")}</Button></div>
    </form>}
    {canManage && <div className="form-actions">
      {order.status === "DRAFT" && <Button variant="secondary" onClick={() => onCommand("send")}>{t("salesOrders.markSent")}</Button>}
      {(order.status === "DRAFT" || order.status === "SENT") && !expired && <Button onClick={() => onCommand("confirm")}>{t("salesOrders.confirm")}</Button>}
      {order.status === "CONFIRMED" && <Button variant="secondary" onClick={() => onCommand("close")}>{t("salesOrders.closeOrder")}</Button>}
      {(order.status === "DRAFT" || order.status === "SENT" || order.status === "CONFIRMED") && <Button variant="ghost" onClick={() => onCommand("cancel")}>{t("salesOrders.cancel")}</Button>}
    </div>}
  </Modal>;
}

type DeliveriesProps = { order: SalesOrder; today: string; canDeliver: boolean; onDelivered: (order: SalesOrder, message: string) => void; notifyError: (message: string) => void };

// ADR-080: a delivery note records what was handed to the customer. It moves no stock and does not limit invoicing.
function DeliveriesSection({ order, today, canDeliver, onDelivered, notifyError }: DeliveriesProps) {
  const { selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const pending = (line: SalesOrder["lines"][number]) => undeliveredQuantity(line) === "0.000000" ? "" : undeliveredQuantity(line);
  const [deliveryDate, setDeliveryDate] = useState(today || todayIso());
  const [receivedBy, setReceivedBy] = useState("");
  const [notes, setNotes] = useState("");
  const [quantities, setQuantities] = useState<Record<number, string>>(() => Object.fromEntries(order.lines.map((line) => [line.lineNumber, pending(line)])));
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState<SalesDelivery | null>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const canRecord = canDeliver && order.status === "CONFIRMED" && order.lines.some((line) => undeliveredQuantity(line) !== "0.000000");
  const stopPrinting = useCallback(() => setPrinting(null), []);
  const numbers = new Map(order.lines.map((line) => [line.lineNumber, line.description]));

  async function record(event: FormEvent) {
    event.preventDefault();
    const lines = order.lines.flatMap((line) => {
      const quantity = quantities[line.lineNumber]?.trim();
      return quantity && Number(quantity) > 0 ? [{ lineNumber: line.lineNumber, quantity }] : [];
    });
    if (lines.length === 0) { notifyError(t("salesDeliveries.noQuantity")); return; }
    const body = JSON.stringify({ deliveryDate, receivedBy: receivedBy.trim() || null, notes: notes.trim() || null, lines });
    // A retry of the same request keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("sales-delivery", crypto.randomUUID()) };
    setBusy(true);
    try {
      const result = await api<{ salesDeliveryId: string; order: SalesOrder }>(`/sales-orders/${order.id}/deliveries`, { method: "POST", body, idempotencyKey: attempt.current.key });
      attempt.current = null;
      setQuantities(Object.fromEntries(result.order.lines.map((line) => [line.lineNumber, pending(line)])));
      setReceivedBy(""); setNotes("");
      onDelivered(result.order, t("salesDeliveries.recorded"));
    } catch (cause) { notifyError(reasonMessage(cause)); } finally { setBusy(false); }
  }

  async function cancel(delivery: SalesDelivery) {
    const answer = await askAction(documentCommandDialog(t, "cancel", delivery.code, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    try {
      const updated = await api<SalesOrder>(`/sales-orders/${order.id}/deliveries/${delivery.id}/cancel`, { method: "POST", body: JSON.stringify({ version: delivery.version, reason: reason.trim() }) });
      setQuantities(Object.fromEntries(updated.lines.map((line) => [line.lineNumber, pending(line)])));
      onDelivered(updated, t("salesDeliveries.cancelled"));
    } catch (cause) { notifyError(reasonMessage(cause)); }
  }

  if (order.deliveries.length === 0 && !canRecord) return null;
  return <section aria-labelledby="so-deliveries">
    <h3 id="so-deliveries">{t("salesDeliveries.title")}</h3>
    <p className="inline-notice neutral">{t("salesDeliveries.hint")}</p>
    {order.deliveries.length > 0 && <ul>{order.deliveries.map((delivery) => <li key={delivery.id}>
      <bdi>{delivery.code}</bdi> · <bdi>{delivery.deliveryDate}</bdi> · {t(`salesDeliveries.status.${delivery.status}` as TranslationKey)}
      {delivery.receivedBy && <> · {t("salesDeliveries.receivedBy")}: {delivery.receivedBy}</>}
      <small> — {delivery.lines.map((line) => `${numbers.get(line.lineNumber) ?? line.lineNumber}: ${line.quantity}`).join(" · ")}</small>
      {delivery.cancelReason && <small> · {delivery.cancelReason}</small>}
      {delivery.status !== "CANCELLED" && <> <Button variant="ghost" onClick={() => setPrinting(delivery)}>{t("salesDeliveries.print.action")}</Button></>}
      {canDeliver && order.status === "CONFIRMED" && delivery.status === "DELIVERED" && <> <Button variant="ghost" onClick={() => void cancel(delivery)}>{t("salesDeliveries.cancel")}</Button></>}
    </li>)}</ul>}
    {printing && <SalesDeliveryNotePrint order={order} delivery={printing} onDone={stopPrinting} />}
    {canRecord && <form className="form-grid" onSubmit={(event) => void record(event)}>
      <h4 className="full">{t("salesDeliveries.record")}</h4>
      <label><span>{t("salesDeliveries.date")}</span><input type="date" value={deliveryDate} min={order.quotationDate} onChange={(event) => setDeliveryDate(event.target.value)} required /></label>
      <label><span>{t("salesDeliveries.receivedBy")}</span><input maxLength={200} value={receivedBy} onChange={(event) => setReceivedBy(event.target.value)} /></label>
      <label className="full"><span>{t("salesOrders.notes")}</span><input maxLength={1000} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
      {order.lines.map((line) => <label key={line.lineNumber}><span>{t("salesDeliveries.quantity")} — {line.description}</span>
        <input dir="ltr" inputMode="decimal" placeholder={undeliveredQuantity(line)} disabled={undeliveredQuantity(line) === "0.000000"}
          value={quantities[line.lineNumber] ?? ""} onChange={(event) => setQuantities((current) => ({ ...current, [line.lineNumber]: event.target.value }))} /></label>)}
      <div className="form-actions full"><Button type="submit" disabled={busy}>{busy ? t("common.saving") : t("salesDeliveries.record")}</Button></div>
    </form>}
    {actionDialog}
  </section>;
}
