import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { documentCommandDialog, useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { companyCalendarDate } from "./company-calendar-date";
import { useAuthorization } from "./authorization-context";
import { formatMoney, statusLabel } from "./domain";
import { localizedReferenceName, translate as t, type TranslationKey } from "./i18n";
import { PurchaseOrderBacklogSection } from "./PurchaseOrderBacklogSection";
import { PurchaseOrderPrint } from "./PurchaseOrderPrint";
import { ReferenceCombobox } from "./ReferenceCombobox";
import type { Account, Currency, FiscalPeriod, InventoryItem, ListResponse, Supplier, Warehouse } from "./types";
import { Button, Modal, Spinner } from "./ui";

type OrderStatus = "DRAFT" | "APPROVED" | "CLOSED" | "CANCELLED";
export type PurchaseOrder = {
  id: string;
  code: string;
  status: OrderStatus;
  supplierName: string;
  currency: { id: string; code: string };
  orderDate: string;
  expectedDate: string | null;
  total: string;
  notes: string | null;
  cancelReason: string | null;
  version: number;
  lines: Array<OrderLine>;
  invoices: Array<{ purchaseInvoiceId: string; documentNumber: string; status: string; total: string }>;
  receipts: Array<{ id: string; code: string; status: "RECEIVED" | "CANCELLED"; receiptDate: string; supplierDeliveryNote: string | null; version: number; lines: Array<{ lineNumber: number; quantity: string }> }>;
};
type OrderLine = { lineNumber: number; inventoryItemId: string | null; description: string; quantity: string; unitPrice: string; discountAmount: string; netAmount: string; invoicedQuantity: string; receivedQuantity: string };

type DraftLine = { inventoryItemId: string; inventoryItemLabel: string; description: string; quantity: string; unitPrice: string; discountAmount: string; debitAccountId: string; debitAccountLabel: string };
const todayIso = () => new Date().toISOString().slice(0, 10);
const blankLine = (): DraftLine => ({ inventoryItemId: "", inventoryItemLabel: "", description: "", quantity: "1", unitPrice: "0", discountAmount: "0", debitAccountId: "", debitAccountLabel: "" });

const scale6 = (value: string) => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 1_000_000n + BigInt((fraction + "000000").slice(0, 6));
};
/** What is still open on an order line, in the contract's six decimals. */
const unscale6 = (value: bigint) => value > 0n ? `${value / 1_000_000n}.${(value % 1_000_000n).toString().padStart(6, "0")}` : "0.000000";
export function openQuantity(line: { quantity: string; invoicedQuantity: string }) {
  return unscale6(scale6(line.quantity) - scale6(line.invoicedQuantity));
}
/** ADR-034: a stocked line is invoiced only up to what was received. */
export function invoiceableQuantity(line: { inventoryItemId: string | null; quantity: string; invoicedQuantity: string; receivedQuantity: string }) {
  const ceiling = line.inventoryItemId ? scale6(line.receivedQuantity) : scale6(line.quantity);
  return unscale6(ceiling - scale6(line.invoicedQuantity));
}
/** What can still be received on an order line. */
export function receivableQuantity(line: { quantity: string; receivedQuantity: string }) {
  return unscale6(scale6(line.quantity) - scale6(line.receivedQuantity));
}

const orderStatus = (status: OrderStatus) => t(`purchaseOrders.status.${status}` as TranslationKey);
const reasonMessage = (cause: unknown) => cause instanceof Error ? cause.message : t("purchaseOrders.error");

type Props = { periods: FiscalPeriod[]; currencies: Currency[]; notify: (message: string, tone?: "error") => void; onInvoiceCreated: () => void };

// ADR-033: orders carry no ledger effect; an approved order drafts purchase invoices within its open quantities.
export function PurchaseOrdersPanel({ periods, currencies, notify, onInvoiceCreated }: Props) {
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = permissionSet.has("purchase_orders.manage");
  const canInvoice = permissionSet.has("purchase_invoices.create");
  const canReceive = permissionSet.has("purchase_orders.receive");
  const [orders, setOrders] = useState<PurchaseOrder[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<PurchaseOrder | null>(null);

  useEffect(() => {
    let active = true;
    api<ListResponse<PurchaseOrder>>("/purchase-orders?page=1&pageSize=25")
      .then((page) => { if (active) { setOrders(page.data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  async function cancelReceipt(order: PurchaseOrder, receipt: PurchaseOrder["receipts"][number]) {
    const answer = await askAction(documentCommandDialog(t, "cancel", receipt.code, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    try {
      const updated = await api<PurchaseOrder>(`/purchase-orders/${order.id}/receipts/${receipt.id}/cancel`, { method: "POST", body: JSON.stringify({ version: receipt.version, reason: reason.trim() }) });
      setSelected(updated); refresh(); notify(t("purchaseOrders.saved"));
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  async function command(order: PurchaseOrder, action: "approve" | "close" | "cancel") {
    let reason = "";
    if (action === "cancel") {
      const answer = await askAction(documentCommandDialog(t, "cancel", order.code, companyCalendarDate(selectedCompany?.timezone)));
      if (!answer) return;
      reason = answer.reason;
    }
    try {
      const updated = await api<PurchaseOrder>(`/purchase-orders/${order.id}/${action}`, { method: "POST", body: JSON.stringify({ version: order.version, ...(reason ? { reason: reason.trim() } : {}) }) });
      setSelected(updated); refresh(); notify(t("purchaseOrders.saved"));
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  return <article className="panel purchase-orders-panel">
    <header><div><h2>{t("purchaseOrders.title")}</h2><p>{t("purchaseOrders.description")}</p></div></header>
    {canManage && <Button icon="plus" onClick={() => setCreating(true)}>{t("purchaseOrders.new")}</Button>}
    {failed ? <div role="alert"><p>{t("purchaseOrders.loadError")}</p><Button variant="secondary" onClick={refresh}>{t("common.retry")}</Button></div>
      : !orders ? <Spinner label={t("common.loading")} />
      : orders.length === 0 ? <p>{t("purchaseOrders.empty")}</p>
      : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("purchaseOrders.code")}</th><th>{t("purchaseOrders.supplier")}</th><th>{t("purchaseOrders.orderDate")}</th><th>{t("purchaseOrders.statusLabel")}</th><th>{t("purchaseOrders.total")}</th><th>{t("purchaseOrders.open")}</th></tr></thead>
        <tbody>{orders.map((order) => <tr key={order.id}><td><bdi>{order.code}</bdi></td><td>{order.supplierName}</td><td><bdi>{order.orderDate}</bdi></td><td>{orderStatus(order.status)}</td><td><bdi>{formatMoney(order.total)} {order.currency.code}</bdi></td>
          <td><Button variant="secondary" onClick={() => setSelected(order)}>{t("purchaseOrders.open")}</Button></td></tr>)}</tbody>
      </table></div>}
    <PurchaseOrderBacklogSection notify={notify} />
    {creating && <OrderForm currencies={currencies} onClose={() => setCreating(false)} onSaved={(order) => { setCreating(false); setSelected(order); refresh(); notify(t("purchaseOrders.saved")); }} />}
    {selected && <OrderDetails order={selected} periods={periods} canManage={canManage} canInvoice={canInvoice} canReceive={canReceive} onClose={() => setSelected(null)} onCommand={(action) => void command(selected, action)}
      onReceived={(order) => { setSelected(order); refresh(); notify(t("purchaseOrders.received")); }} onCancelReceipt={(receipt) => void cancelReceipt(selected, receipt)}
      onInvoiced={(order) => { setSelected(order); refresh(); onInvoiceCreated(); notify(t("purchaseOrders.invoiced")); }} notifyError={(message) => notify(message, "error")} />}
    {actionDialog}
  </article>;
}

function OrderForm({ currencies, onClose, onSaved }: { currencies: Currency[]; onClose: () => void; onSaved: (order: PurchaseOrder) => void }) {
  const [supplierId, setSupplierId] = useState("");
  const [currencyId, setCurrencyId] = useState(currencies.find((currency) => currency.isBase)?.id ?? currencies[0]?.id ?? "");
  const [orderDate, setOrderDate] = useState(todayIso);
  const [expectedDate, setExpectedDate] = useState("");
  const [notes, setNotes] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const setLine = (index: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!supplierId || lines.some((line) => !line.debitAccountId || !line.description.trim())) { setError(t("purchaseOrders.incomplete")); return; }
    if (!warehouseId && lines.some((line) => line.inventoryItemId)) { setError(t("purchaseOrders.warehouseRequired")); return; }
    setSaving(true); setError("");
    try {
      onSaved(await api<PurchaseOrder>("/purchase-orders", { method: "POST", body: JSON.stringify({
        supplierId, warehouseId: warehouseId || null, currencyId, orderDate, expectedDate: expectedDate || null, notes: notes.trim() || null,
        lines: lines.map((line) => ({ inventoryItemId: line.inventoryItemId || null, description: line.description.trim(), quantity: line.quantity.trim(), unitPrice: line.unitPrice.trim(), discountAmount: line.discountAmount.trim() || "0", debitAccountId: line.debitAccountId })),
      }) }));
    } catch (cause) { setError(reasonMessage(cause)); } finally { setSaving(false); }
  }

  return <Modal title={t("purchaseOrders.new")} description={t("purchaseOrders.formHint")} onClose={onClose} wide><form className="form-grid" onSubmit={(event) => void submit(event)}>
    {error && <div className="form-error full" role="alert">{error}</div>}
    <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>
    <label><span>{t("purchaseOrders.supplier")}</span><ReferenceCombobox<Supplier> endpoint="/suppliers?active=true" value={supplierId} onChange={(supplier) => setSupplierId(supplier?.id ?? "")} optionLabel={(supplier) => `${supplier.code} — ${localizedReferenceName(supplier)}`} placeholder={t("purchaseOrders.supplier")} searchLabel={t("purchaseOrders.supplier")} required /></label>
    <label><span>{t("purchaseOrders.currency")}</span><select value={currencyId} onChange={(event) => setCurrencyId(event.target.value)} required>{currencies.map((currency) => <option key={currency.id} value={currency.id}>{currency.code} — {localizedReferenceName(currency)}</option>)}</select></label>
    <label><span>{t("purchaseOrders.orderDate")}</span><input type="date" value={orderDate} onChange={(event) => setOrderDate(event.target.value)} required /></label>
    <label><span>{t("purchaseOrders.expectedDate")}</span><input type="date" value={expectedDate} min={orderDate} onChange={(event) => setExpectedDate(event.target.value)} /></label>
    <label className="full"><span>{t("invoiceInventory.warehouse")}</span><ReferenceCombobox<Warehouse> endpoint="/warehouses?active=true" value={warehouseId} onChange={(warehouse) => setWarehouseId(warehouse?.id ?? "")} optionLabel={(warehouse) => `${warehouse.code} — ${localizedReferenceName(warehouse)}`} placeholder={t("invoiceInventory.noWarehouse")} searchLabel={t("invoiceInventory.warehouse")} optionalLabel={t("invoiceInventory.noWarehouse")} /></label>
    <label className="full"><span>{t("purchaseOrders.notes")}</span><input maxLength={1000} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
    <fieldset className="full invoice-lines-field"><legend>{t("purchaseOrders.lines")}</legend><div className="invoice-line-list">{lines.map((line, index) => <div className="invoice-line-editor" key={index}>
      <span className="line-index">{index + 1}</span>
      <label className="line-item"><span>{t("invoiceInventory.item")}</span><ReferenceCombobox<InventoryItem> endpoint="/inventory-items?active=true" value={line.inventoryItemId} selectedLabel={line.inventoryItemLabel}
        onChange={(item) => setLine(index, { inventoryItemId: item?.id ?? "", inventoryItemLabel: item ? `${item.code} — ${localizedReferenceName(item)}` : "", ...(item && !line.description.trim() ? { description: localizedReferenceName(item) } : {}) })}
        optionLabel={(item) => `${item.code} — ${localizedReferenceName(item)} (${item.unitOfMeasure.code})`} placeholder={t("invoiceInventory.manualLine")} searchLabel={t("invoiceInventory.item")} optionalLabel={t("invoiceInventory.manualLine")} /></label>
      <label className="line-description"><span>{t("purchaseOrders.lineDescription")}</span><input value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} required /></label>
      <label className="line-quantity"><span>{t("purchaseOrders.quantity")}</span><input dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} required /></label>
      <label className="line-unit-price"><span>{t("purchaseOrders.unitPrice")}</span><input dir="ltr" inputMode="decimal" value={line.unitPrice} onChange={(event) => setLine(index, { unitPrice: event.target.value })} required /></label>
      <label className="line-discount"><span>{t("purchaseOrders.discount")}</span><input dir="ltr" inputMode="decimal" value={line.discountAmount} onChange={(event) => setLine(index, { discountAmount: event.target.value })} /></label>
      <label className="line-account"><span>{t("purchaseOrders.account")}</span><ReferenceCombobox<Account> endpoint="/accounts?active=true&allowsPosting=true&accountClasses=ASSET,EXPENSE" value={line.debitAccountId} selectedLabel={line.debitAccountLabel}
        onChange={(account) => setLine(index, { debitAccountId: account?.id ?? "", debitAccountLabel: account ? `${account.code} — ${localizedReferenceName(account)}` : "" })} optionLabel={(account) => `${account.code} — ${localizedReferenceName(account)}`} placeholder={t("purchaseOrders.account")} searchLabel={t("purchaseOrders.account")} required /></label>
      <Button type="button" className="line-delete" variant="ghost" icon="trash" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, position) => position !== index))}>{t("purchaseOrders.removeLine")}</Button>
    </div>)}</div><Button type="button" variant="secondary" icon="plus" disabled={lines.length >= 200} onClick={() => setLines((current) => [...current, blankLine()])}>{t("purchaseOrders.addLine")}</Button></fieldset>
    <div className="form-actions full"><Button type="button" variant="secondary" onClick={onClose}>{t("purchaseOrders.close")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("purchaseOrders.save")}</Button></div>
  </form></Modal>;
}

type DetailsProps = {
  order: PurchaseOrder; periods: FiscalPeriod[]; canManage: boolean; canInvoice: boolean; canReceive: boolean;
  onClose: () => void; onCommand: (action: "approve" | "close" | "cancel") => void; onInvoiced: (order: PurchaseOrder) => void; notifyError: (message: string) => void;
  onReceived: (order: PurchaseOrder) => void; onCancelReceipt: (receipt: PurchaseOrder["receipts"][number]) => void;
};

function OrderDetails({ order, periods, canManage, canInvoice, canReceive, onClose, onCommand, onInvoiced, notifyError, onReceived, onCancelReceipt }: DetailsProps) {
  const open = periods.filter((period) => period.status !== "CLOSED");
  const [periodId, setPeriodId] = useState(open[0]?.id ?? "");
  const [documentDate, setDocumentDate] = useState(todayIso);
  const [dueDate, setDueDate] = useState(todayIso);
  const [exchangeRate, setExchangeRate] = useState("1.00000000");
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState("");
  const [quantities, setQuantities] = useState<Record<number, string>>(() => Object.fromEntries(order.lines.map((line) => [line.lineNumber, invoiceableQuantity(line) === "0.000000" ? "" : invoiceableQuantity(line)])));
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);

  async function draftInvoice(event: FormEvent) {
    event.preventDefault();
    const lines = order.lines.flatMap((line) => {
      const quantity = quantities[line.lineNumber]?.trim();
      return quantity && Number(quantity) > 0 ? [{ lineNumber: line.lineNumber, quantity }] : [];
    });
    if (!periodId || lines.length === 0) { notifyError(t("purchaseOrders.incomplete")); return; }
    const body = JSON.stringify({ fiscalPeriodId: periodId, documentDate, dueDate, exchangeRate, supplierInvoiceNumber: supplierInvoiceNumber.trim() || null, lines });
    // A retry of the same request keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("purchase-order-invoice", crypto.randomUUID()) };
    setBusy(true);
    try {
      const result = await api<{ purchaseInvoiceId: string; order: PurchaseOrder }>(`/purchase-orders/${order.id}/invoices`, { method: "POST", body, idempotencyKey: attempt.current.key });
      attempt.current = null;
      onInvoiced(result.order);
    } catch (cause) { notifyError(reasonMessage(cause)); } finally { setBusy(false); }
  }

  return <Modal title={`${order.code} — ${order.supplierName}`} description={`${orderStatus(order.status)} · ${order.orderDate}${order.expectedDate ? ` → ${order.expectedDate}` : ""}`} onClose={onClose} wide>
    {order.status !== "CANCELLED" && <div className="detail-actions"><Button variant="secondary" icon="print" onClick={() => setPrinting(true)}>{t("purchaseOrders.print.action")}</Button></div>}
    {printing && <PurchaseOrderPrint order={order} onDone={() => setPrinting(false)} />}
    {order.notes && <p>{order.notes}</p>}
    {order.cancelReason && <p role="status">{order.cancelReason}</p>}
    <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
      <thead><tr><th>#</th><th>{t("purchaseOrders.lineDescription")}</th><th>{t("purchaseOrders.quantity")}</th><th>{t("purchaseOrders.receivedQuantity")}</th><th>{t("purchaseOrders.invoicedQuantity")}</th><th>{t("purchaseOrders.unitPrice")}</th><th>{t("purchaseOrders.total")}</th>{order.status === "APPROVED" && canInvoice && <th>{t("purchaseOrders.invoiceQuantity")}</th>}</tr></thead>
      <tbody>{order.lines.map((line) => <tr key={line.lineNumber}><td>{line.lineNumber}</td><td>{line.description}</td><td><bdi>{line.quantity}</bdi></td><td><bdi>{line.receivedQuantity}</bdi></td><td><bdi>{line.invoicedQuantity}</bdi></td><td><bdi>{formatMoney(line.unitPrice)}</bdi></td><td><bdi>{formatMoney(line.netAmount)}</bdi></td>
        {order.status === "APPROVED" && canInvoice && <td><input dir="ltr" inputMode="decimal" aria-label={`${t("purchaseOrders.invoiceQuantity")} — ${line.description}`} placeholder={invoiceableQuantity(line)} disabled={invoiceableQuantity(line) === "0.000000"}
          value={quantities[line.lineNumber] ?? ""} onChange={(event) => setQuantities((current) => ({ ...current, [line.lineNumber]: event.target.value }))} /></td>}</tr>)}</tbody>
    </table></div>
    <p><strong>{t("purchaseOrders.total")}: <bdi>{formatMoney(order.total)} {order.currency.code}</bdi></strong></p>
    {order.invoices.length > 0 && <section aria-labelledby="po-invoices"><h3 id="po-invoices">{t("purchaseOrders.invoices")}</h3><ul>{order.invoices.map((invoice) => <li key={invoice.purchaseInvoiceId}><bdi>{invoice.documentNumber}</bdi> · {statusLabel(invoice.status as Parameters<typeof statusLabel>[0])} · <bdi>{formatMoney(invoice.total)}</bdi></li>)}</ul></section>}
    {(order.receipts.length > 0 || (order.status === "APPROVED" && canReceive)) && <ReceiptsSection order={order} canReceive={canReceive} onReceived={onReceived} onCancelReceipt={onCancelReceipt} notifyError={notifyError} />}
    {order.status === "APPROVED" && canInvoice && <form className="form-grid" onSubmit={(event) => void draftInvoice(event)}>
      <h3 className="full">{t("purchaseOrders.draftInvoice")}</h3>
      <label><span>{t("purchaseOrders.period")}</span><select value={periodId} onChange={(event) => setPeriodId(event.target.value)} required>{open.map((period) => <option key={period.id} value={period.id}>{period.name}</option>)}</select></label>
      <label><span>{t("purchaseOrders.documentDate")}</span><input type="date" value={documentDate} onChange={(event) => setDocumentDate(event.target.value)} required /></label>
      <label><span>{t("purchaseOrders.dueDate")}</span><input type="date" value={dueDate} min={documentDate} onChange={(event) => setDueDate(event.target.value)} required /></label>
      <label><span>{t("purchaseOrders.exchangeRate")}</span><input dir="ltr" value={exchangeRate} onChange={(event) => setExchangeRate(event.target.value)} required /></label>
      <label><span>{t("purchaseOrders.supplierInvoiceNumber")}</span><input maxLength={100} value={supplierInvoiceNumber} onChange={(event) => setSupplierInvoiceNumber(event.target.value)} /></label>
      <div className="form-actions full"><Button type="submit" disabled={busy}>{busy ? t("common.saving") : t("purchaseOrders.draftInvoice")}</Button></div>
    </form>}
    {canManage && <div className="form-actions">
      {order.status === "DRAFT" && <Button onClick={() => onCommand("approve")}>{t("purchaseOrders.approve")}</Button>}
      {order.status === "APPROVED" && <Button variant="secondary" onClick={() => onCommand("close")}>{t("purchaseOrders.closeOrder")}</Button>}
      {(order.status === "DRAFT" || order.status === "APPROVED") && <Button variant="ghost" onClick={() => onCommand("cancel")}>{t("purchaseOrders.cancel")}</Button>}
    </div>}
  </Modal>;
}

type ReceiptsProps = Pick<DetailsProps, "order" | "canReceive" | "onReceived" | "onCancelReceipt" | "notifyError">;

// ADR-034: a receipt records what arrived; it moves no stock and posts nothing.
function ReceiptsSection({ order, canReceive, onReceived, onCancelReceipt, notifyError }: ReceiptsProps) {
  const [receiptDate, setReceiptDate] = useState(todayIso);
  const [deliveryNote, setDeliveryNote] = useState("");
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const canAct = canReceive && order.status === "APPROVED";

  async function receive(event: FormEvent) {
    event.preventDefault();
    const lines = order.lines.flatMap((line) => {
      const quantity = quantities[line.lineNumber]?.trim();
      return quantity && Number(quantity) > 0 ? [{ lineNumber: line.lineNumber, quantity }] : [];
    });
    if (lines.length === 0) { notifyError(t("purchaseOrders.incomplete")); return; }
    const body = JSON.stringify({ receiptDate, supplierDeliveryNote: deliveryNote.trim() || null, lines });
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("purchase-receipt", crypto.randomUUID()) };
    setBusy(true);
    try {
      const result = await api<{ purchaseReceiptId: string; order: PurchaseOrder }>(`/purchase-orders/${order.id}/receipts`, { method: "POST", body, idempotencyKey: attempt.current.key });
      attempt.current = null;
      setQuantities({}); setDeliveryNote("");
      onReceived(result.order);
    } catch (cause) { notifyError(reasonMessage(cause)); } finally { setBusy(false); }
  }

  return <section aria-labelledby="po-receipts"><h3 id="po-receipts">{t("purchaseOrders.receipts")}</h3>
    <p>{t("purchaseOrders.receiptHint")}</p>
    {order.receipts.length > 0 && <ul>{order.receipts.map((receipt) => <li key={receipt.id}>
      <bdi>{receipt.code}</bdi> · <bdi>{receipt.receiptDate}</bdi> · {t(`purchaseOrders.receiptStatus.${receipt.status}` as TranslationKey)}{receipt.supplierDeliveryNote ? <> · <bdi>{receipt.supplierDeliveryNote}</bdi></> : null}
      {" "}({receipt.lines.map((line) => `#${line.lineNumber}: ${line.quantity}`).join("، ")})
      {canAct && receipt.status === "RECEIVED" && <> <Button variant="ghost" onClick={() => onCancelReceipt(receipt)}>{t("purchaseOrders.cancelReceipt")}</Button></>}
    </li>)}</ul>}
    {canAct && <form className="form-grid" onSubmit={(event) => void receive(event)}>
      <label><span>{t("purchaseOrders.receiptDate")}</span><input type="date" value={receiptDate} min={order.orderDate} onChange={(event) => setReceiptDate(event.target.value)} required /></label>
      <label><span>{t("purchaseOrders.deliveryNote")}</span><input maxLength={100} value={deliveryNote} onChange={(event) => setDeliveryNote(event.target.value)} /></label>
      {order.lines.map((line) => <label key={line.lineNumber}><span>{`${line.lineNumber}. ${line.description}`}</span>
        <input dir="ltr" inputMode="decimal" aria-label={`${t("purchaseOrders.receiveQuantity")} — ${line.description}`} placeholder={receivableQuantity(line)} disabled={receivableQuantity(line) === "0.000000"}
          value={quantities[line.lineNumber] ?? ""} onChange={(event) => setQuantities((current) => ({ ...current, [line.lineNumber]: event.target.value }))} /></label>)}
      <div className="form-actions full"><Button type="submit" disabled={busy}>{busy ? t("common.saving") : t("purchaseOrders.receive")}</Button></div>
    </form>}
  </section>;
}
