import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { documentCommandDialog, useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { companyCalendarDate } from "./company-calendar-date";
import { useAuthorization } from "./authorization-context";
import { formatMoney } from "./domain";
import { localizedReferenceName, translate as t, type TranslationKey } from "./i18n";
import { PurchaseRequestPrint } from "./PurchaseRequestPrint";
import { ReferenceCombobox } from "./ReferenceCombobox";
import type { Account, Currency, InventoryItem, ListResponse, Supplier, Warehouse } from "./types";
import { Button, Modal, Spinner } from "./ui";

type RequestStatus = "DRAFT" | "AWAITING_APPROVAL" | "APPROVED" | "ORDERED" | "CANCELLED";
type Reference = { id: string; code: string; nameAr: string };
export type PurchaseRequest = {
  id: string;
  publicId: string;
  code: string;
  status: RequestStatus;
  /** ADR-123: AUTO_REORDER is a draft the system made itself. */
  source: "MANUAL" | "REORDER_REPORT" | "AUTO_REORDER";
  requestDate: string;
  neededBy: string | null;
  warehouse: Reference | null;
  suggestedSupplier: Reference | null;
  purpose: string;
  estimatedTotal: string;
  requestedBy: { id: string; displayName: string };
  approvedBy: { id: string; displayName: string } | null;
  lastRejectionReason: string | null;
  purchaseOrder: { id: string; code: string; status: string } | null;
  cancelReason: string | null;
  version: number;
  lines: Array<{ lineNumber: number; inventoryItemId: string | null; description: string; quantity: string; estimatedUnitPrice: string; estimatedAmount: string; costCenterId: string | null }>;
};

type DraftLine = { inventoryItemId: string; inventoryItemLabel: string; description: string; quantity: string; estimatedUnitPrice: string };
const todayIso = () => new Date().toISOString().slice(0, 10);
const blankLine = (): DraftLine => ({ inventoryItemId: "", inventoryItemLabel: "", description: "", quantity: "1", estimatedUnitPrice: "0" });
const referenceLabel = (reference: Reference | null) => reference ? `${reference.code} — ${reference.nameAr}` : "";
const requestStatus = (status: RequestStatus) => t(`purchaseRequests.status.${status}` as TranslationKey);
const reasonMessage = (cause: unknown) => cause instanceof Error ? cause.message : t("purchaseRequests.error");

type Props = { currencies: Currency[]; notify: (message: string, tone?: "error") => void; onOrderCreated: () => void };

// ADR-092: a purchase request carries no ledger or stock effect; once approved by a second person it becomes one draft purchase order.
export function PurchaseRequestsPanel({ currencies, notify, onOrderCreated }: Props) {
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = permissionSet.has("purchase_requests.manage");
  const canOrder = permissionSet.has("purchase_orders.manage");
  const [requests, setRequests] = useState<PurchaseRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<PurchaseRequest | "new" | null>(null);
  const [selected, setSelected] = useState<PurchaseRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const submitAttempt = useRef<{ body: string; key: string } | null>(null);

  useEffect(() => {
    let active = true;
    api<ListResponse<PurchaseRequest>>("/purchase-requests?page=1&pageSize=25")
      .then((page) => { if (active) { setRequests(page.data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  async function reload(request: PurchaseRequest) {
    setSelected(await api<PurchaseRequest>(`/purchase-requests/${request.id}`));
    refresh();
  }

  async function submitForApproval(request: PurchaseRequest) {
    const body = JSON.stringify({ subjectType: "PURCHASE_REQUEST", subjectId: request.publicId, subjectVersion: request.version });
    if (submitAttempt.current?.body !== body) submitAttempt.current = { body, key: idempotencyKey("purchase-request-approval", crypto.randomUUID()) };
    setBusy(true);
    try {
      await api("/approval-requests", { method: "POST", body, idempotencyKey: submitAttempt.current.key });
      submitAttempt.current = null;
      await reload(request);
      notify(t("purchaseRequests.submitted"));
    } catch (cause) { notify(reasonMessage(cause), "error"); } finally { setBusy(false); }
  }

  async function cancel(request: PurchaseRequest) {
    const answer = await askAction(documentCommandDialog(t, "cancel", request.code, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const reason = answer.reason;
    setBusy(true);
    try {
      setSelected(await api<PurchaseRequest>(`/purchase-requests/${request.id}/cancel`, { method: "POST", body: JSON.stringify({ version: request.version, reason: reason.trim() }) }));
      refresh(); notify(t("purchaseRequests.saved"));
    } catch (cause) { notify(reasonMessage(cause), "error"); } finally { setBusy(false); }
  }

  return <article className="panel purchase-requests-panel">
    <header><div><h2>{t("purchaseRequests.title")}</h2><p>{t("purchaseRequests.description")}</p></div></header>
    {canManage && <Button icon="plus" onClick={() => setEditing("new")}>{t("purchaseRequests.new")}</Button>}
    {failed ? <div role="alert"><p>{t("purchaseRequests.loadError")}</p><Button variant="secondary" onClick={refresh}>{t("common.retry")}</Button></div>
      : !requests ? <Spinner label={t("common.loading")} />
      : requests.length === 0 ? <p>{t("purchaseRequests.empty")}</p>
      : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("purchaseRequests.code")}</th><th>{t("purchaseRequests.purpose")}</th><th>{t("purchaseRequests.requestDate")}</th><th>{t("purchaseRequests.statusLabel")}</th><th>{t("purchaseRequests.estimatedTotal")}</th><th>{t("purchaseRequests.open")}</th></tr></thead>
        <tbody>{requests.map((request) => <tr key={request.id}><td><bdi>{request.code}</bdi>{request.source === "AUTO_REORDER" && <> <span className="status-chip pending" title={t("purchaseRequests.autoReorderHint")}>{t("purchaseRequests.source.AUTO_REORDER")}</span></>}</td><td>{request.purpose}</td><td><bdi>{request.requestDate}</bdi></td><td>{requestStatus(request.status)}</td><td><bdi>{formatMoney(request.estimatedTotal)}</bdi></td>
          <td><Button variant="secondary" onClick={() => setSelected(request)}>{t("purchaseRequests.open")}</Button></td></tr>)}</tbody>
      </table></div>}
    {editing && <RequestForm initial={editing === "new" ? null : editing} onClose={() => setEditing(null)}
      onSaved={(request) => { setEditing(null); setSelected(request); refresh(); notify(t("purchaseRequests.saved")); }} />}
    {selected && !editing && <RequestDetails request={selected} currencies={currencies} canManage={canManage} canOrder={canOrder} busy={busy} onClose={() => setSelected(null)}
      onEdit={() => setEditing(selected)} onSubmit={() => void submitForApproval(selected)} onCancel={() => void cancel(selected)}
      onOrdered={(request) => { setSelected(request); refresh(); onOrderCreated(); notify(t("purchaseRequests.ordered")); }} notifyError={(message) => notify(message, "error")} />}
    {actionDialog}
  </article>;
}

function RequestForm({ initial, onClose, onSaved }: { initial: PurchaseRequest | null; onClose: () => void; onSaved: (request: PurchaseRequest) => void }) {
  const [requestDate, setRequestDate] = useState(initial?.requestDate ?? todayIso());
  const [neededBy, setNeededBy] = useState(initial?.neededBy ?? "");
  const [warehouseId, setWarehouseId] = useState(initial?.warehouse?.id ?? "");
  const [supplierId, setSupplierId] = useState(initial?.suggestedSupplier?.id ?? "");
  const [purpose, setPurpose] = useState(initial?.purpose ?? "");
  const [lines, setLines] = useState<DraftLine[]>(() => initial ? initial.lines.map((line) => ({ inventoryItemId: line.inventoryItemId ?? "", inventoryItemLabel: line.inventoryItemId ? line.description : "", description: line.description, quantity: line.quantity, estimatedUnitPrice: line.estimatedUnitPrice })) : [blankLine()]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const setLine = (index: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (purpose.trim().length < 3 || lines.some((line) => !line.description.trim())) { setError(t("purchaseRequests.incomplete")); return; }
    if (!warehouseId && lines.some((line) => line.inventoryItemId)) { setError(t("purchaseRequests.warehouseRequired")); return; }
    setSaving(true); setError("");
    const body = {
      requestDate, neededBy: neededBy || null, warehouseId: warehouseId || null, suggestedSupplierId: supplierId || null, purpose: purpose.trim(),
      lines: lines.map((line) => ({ inventoryItemId: line.inventoryItemId || null, description: line.description.trim(), quantity: line.quantity.trim(), estimatedUnitPrice: line.estimatedUnitPrice.trim() || "0" })),
    };
    try {
      onSaved(initial
        ? await api<PurchaseRequest>(`/purchase-requests/${initial.id}`, { method: "PATCH", body: JSON.stringify({ ...body, version: initial.version }) })
        : await api<PurchaseRequest>("/purchase-requests", { method: "POST", body: JSON.stringify(body) }));
    } catch (cause) { setError(reasonMessage(cause)); } finally { setSaving(false); }
  }

  return <Modal title={initial ? `${t("purchaseRequests.edit")} — ${initial.code}` : t("purchaseRequests.new")} description={t("purchaseRequests.formHint")} onClose={onClose} wide><form className="form-grid" onSubmit={(event) => void submit(event)}>
    {error && <div className="form-error full" role="alert">{error}</div>}
    {!initial && <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>}
    <label><span>{t("purchaseRequests.requestDate")}</span><input type="date" value={requestDate} onChange={(event) => setRequestDate(event.target.value)} required /></label>
    <label><span>{t("purchaseRequests.neededBy")}</span><input type="date" value={neededBy} min={requestDate} onChange={(event) => setNeededBy(event.target.value)} /></label>
    <label><span>{t("invoiceInventory.warehouse")}</span><ReferenceCombobox<Warehouse> endpoint="/warehouses?active=true" value={warehouseId} selectedLabel={referenceLabel(initial?.warehouse ?? null)} onChange={(warehouse) => setWarehouseId(warehouse?.id ?? "")} optionLabel={(warehouse) => `${warehouse.code} — ${localizedReferenceName(warehouse)}`} placeholder={t("invoiceInventory.noWarehouse")} searchLabel={t("invoiceInventory.warehouse")} optionalLabel={t("invoiceInventory.noWarehouse")} /></label>
    <label><span>{t("purchaseRequests.suggestedSupplier")}</span><ReferenceCombobox<Supplier> endpoint="/suppliers?active=true" value={supplierId} selectedLabel={referenceLabel(initial?.suggestedSupplier ?? null)} onChange={(supplier) => setSupplierId(supplier?.id ?? "")} optionLabel={(supplier) => `${supplier.code} — ${localizedReferenceName(supplier)}`} placeholder={t("purchaseRequests.noSupplier")} searchLabel={t("purchaseRequests.suggestedSupplier")} optionalLabel={t("purchaseRequests.noSupplier")} /></label>
    <label className="full"><span>{t("purchaseRequests.purpose")}</span><input minLength={3} maxLength={1000} value={purpose} onChange={(event) => setPurpose(event.target.value)} required /></label>
    <fieldset className="full invoice-lines-field"><legend>{t("purchaseRequests.lines")}</legend><div className="invoice-line-list">{lines.map((line, index) => <div className="invoice-line-editor" key={index}>
      <span className="line-index">{index + 1}</span>
      <label className="line-item"><span>{t("invoiceInventory.item")}</span><ReferenceCombobox<InventoryItem> endpoint="/inventory-items?active=true" value={line.inventoryItemId} selectedLabel={line.inventoryItemLabel}
        onChange={(item) => setLine(index, { inventoryItemId: item?.id ?? "", inventoryItemLabel: item ? `${item.code} — ${localizedReferenceName(item)}` : "", ...(item && !line.description.trim() ? { description: localizedReferenceName(item) } : {}) })}
        optionLabel={(item) => `${item.code} — ${localizedReferenceName(item)} (${item.unitOfMeasure.code})`} placeholder={t("invoiceInventory.manualLine")} searchLabel={t("invoiceInventory.item")} optionalLabel={t("invoiceInventory.manualLine")} /></label>
      <label className="line-description"><span>{t("purchaseRequests.lineDescription")}</span><input value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} required /></label>
      <label className="line-quantity"><span>{t("purchaseRequests.quantity")}</span><input dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} required /></label>
      <label className="line-unit-price"><span>{t("purchaseRequests.estimatedUnitPrice")}</span><input dir="ltr" inputMode="decimal" value={line.estimatedUnitPrice} onChange={(event) => setLine(index, { estimatedUnitPrice: event.target.value })} /></label>
      <Button type="button" className="line-delete" variant="ghost" icon="trash" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, position) => position !== index))}>{t("purchaseRequests.removeLine")}</Button>
    </div>)}</div><Button type="button" variant="secondary" icon="plus" disabled={lines.length >= 200} onClick={() => setLines((current) => [...current, blankLine()])}>{t("purchaseRequests.addLine")}</Button></fieldset>
    <div className="form-actions full"><Button type="button" variant="secondary" onClick={onClose}>{t("purchaseRequests.close")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("purchaseRequests.save")}</Button></div>
  </form></Modal>;
}

type DetailsProps = {
  request: PurchaseRequest; currencies: Currency[]; canManage: boolean; canOrder: boolean; busy: boolean;
  onClose: () => void; onEdit: () => void; onSubmit: () => void; onCancel: () => void; onOrdered: (request: PurchaseRequest) => void; notifyError: (message: string) => void;
};

function RequestDetails({ request, currencies, canManage, canOrder, busy, onClose, onEdit, onSubmit, onCancel, onOrdered, notifyError }: DetailsProps) {
  const [supplierId, setSupplierId] = useState(request.suggestedSupplier?.id ?? "");
  const [currencyId, setCurrencyId] = useState(currencies.find((currency) => currency.isBase)?.id ?? currencies[0]?.id ?? "");
  const [orderDate, setOrderDate] = useState(todayIso);
  const [prices, setPrices] = useState<Record<number, string>>(() => Object.fromEntries(request.lines.map((line) => [line.lineNumber, line.estimatedUnitPrice])));
  const [accounts, setAccounts] = useState<Record<number, { id: string; label: string }>>({});
  const [ordering, setOrdering] = useState(false);
  const [printing, setPrinting] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);

  async function createOrder(event: FormEvent) {
    event.preventDefault();
    if (!supplierId || !currencyId || request.lines.some((line) => !accounts[line.lineNumber]?.id || !prices[line.lineNumber]?.trim())) { notifyError(t("purchaseRequests.incomplete")); return; }
    const body = JSON.stringify({
      version: request.version, supplierId, currencyId, orderDate,
      lines: request.lines.map((line) => ({ lineNumber: line.lineNumber, unitPrice: prices[line.lineNumber]!.trim(), discountAmount: "0", debitAccountId: accounts[line.lineNumber]!.id })),
    });
    // A retry of the same request keeps its key, so a lost answer never makes a second order.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("purchase-request-order", crypto.randomUUID()) };
    setOrdering(true);
    try {
      const result = await api<{ purchaseOrderId: string; request: PurchaseRequest }>(`/purchase-requests/${request.id}/purchase-order`, { method: "POST", body, idempotencyKey: attempt.current.key });
      attempt.current = null;
      onOrdered(result.request);
    } catch (cause) { notifyError(reasonMessage(cause)); } finally { setOrdering(false); }
  }

  return <Modal title={`${request.code} — ${requestStatus(request.status)}`} description={`${request.requestedBy.displayName} · ${request.requestDate}${request.neededBy ? ` → ${request.neededBy}` : ""}`} onClose={onClose} wide>
    {request.status !== "CANCELLED" && <div className="detail-actions"><Button variant="secondary" icon="print" onClick={() => setPrinting(true)}>{t("purchaseRequests.print.action")}</Button></div>}
    {printing && <PurchaseRequestPrint request={request} onDone={() => setPrinting(false)} />}
    <p>{request.purpose}</p>
    {request.warehouse && <p>{t("invoiceInventory.warehouse")}: <bdi>{referenceLabel(request.warehouse)}</bdi></p>}
    {request.status === "DRAFT" && request.lastRejectionReason && <div className="inline-notice warning" role="status">{t("purchaseRequests.rejectedReason")}: {request.lastRejectionReason}</div>}
    {request.status === "AWAITING_APPROVAL" && <div className="inline-notice neutral" role="status">{t("purchaseRequests.awaitingHint")}</div>}
    {request.approvedBy && <p>{t("purchaseRequests.approvedBy")}: {request.approvedBy.displayName}</p>}
    {request.purchaseOrder && <p>{t("purchaseRequests.purchaseOrder")}: <bdi>{request.purchaseOrder.code}</bdi></p>}
    {request.cancelReason && <p role="status">{request.cancelReason}</p>}
    <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
      <thead><tr><th>#</th><th>{t("purchaseRequests.lineDescription")}</th><th>{t("purchaseRequests.quantity")}</th><th>{t("purchaseRequests.estimatedUnitPrice")}</th><th>{t("purchaseRequests.estimatedTotal")}</th></tr></thead>
      <tbody>{request.lines.map((line) => <tr key={line.lineNumber}><td>{line.lineNumber}</td><td>{line.description}</td><td><bdi>{line.quantity}</bdi></td><td><bdi>{formatMoney(line.estimatedUnitPrice)}</bdi></td><td><bdi>{formatMoney(line.estimatedAmount)}</bdi></td></tr>)}</tbody>
    </table></div>
    <p><strong>{t("purchaseRequests.estimatedTotal")}: <bdi>{formatMoney(request.estimatedTotal)}</bdi></strong></p>
    {request.status === "APPROVED" && canOrder && <form className="form-grid" onSubmit={(event) => void createOrder(event)}>
      <h3 className="full">{t("purchaseRequests.createOrder")}</h3>
      <p className="full">{t("purchaseRequests.createOrderHint")}</p>
      <label><span>{t("purchaseOrders.supplier")}</span><ReferenceCombobox<Supplier> endpoint="/suppliers?active=true" value={supplierId} selectedLabel={referenceLabel(request.suggestedSupplier)} onChange={(supplier) => setSupplierId(supplier?.id ?? "")} optionLabel={(supplier) => `${supplier.code} — ${localizedReferenceName(supplier)}`} placeholder={t("purchaseOrders.supplier")} searchLabel={t("purchaseOrders.supplier")} required /></label>
      <label><span>{t("purchaseOrders.currency")}</span><select value={currencyId} onChange={(event) => setCurrencyId(event.target.value)} required>{currencies.map((currency) => <option key={currency.id} value={currency.id}>{currency.code} — {localizedReferenceName(currency)}</option>)}</select></label>
      <label><span>{t("purchaseOrders.orderDate")}</span><input type="date" value={orderDate} onChange={(event) => setOrderDate(event.target.value)} required /></label>
      {request.lines.map((line) => <fieldset key={line.lineNumber} className="full"><legend>{`${line.lineNumber}. ${line.description}`}</legend>
        <label><span>{t("purchaseOrders.unitPrice")}</span><input dir="ltr" inputMode="decimal" value={prices[line.lineNumber] ?? ""} onChange={(event) => setPrices((current) => ({ ...current, [line.lineNumber]: event.target.value }))} required /></label>
        <label><span>{t("purchaseOrders.account")}</span><ReferenceCombobox<Account> endpoint="/accounts?active=true&allowsPosting=true&accountClasses=ASSET,EXPENSE" value={accounts[line.lineNumber]?.id ?? ""} selectedLabel={accounts[line.lineNumber]?.label ?? ""}
          onChange={(account) => setAccounts((current) => ({ ...current, [line.lineNumber]: { id: account?.id ?? "", label: account ? `${account.code} — ${localizedReferenceName(account)}` : "" } }))}
          optionLabel={(account) => `${account.code} — ${localizedReferenceName(account)}`} placeholder={t("purchaseOrders.account")} searchLabel={t("purchaseOrders.account")} required /></label>
      </fieldset>)}
      <div className="form-actions full"><Button type="submit" disabled={ordering}>{ordering ? t("common.saving") : t("purchaseRequests.createOrder")}</Button></div>
    </form>}
    {canManage && <div className="form-actions">
      {request.status === "DRAFT" && <Button variant="secondary" disabled={busy} onClick={onEdit}>{t("purchaseRequests.edit")}</Button>}
      {request.status === "DRAFT" && <Button disabled={busy} onClick={onSubmit}>{t("purchaseRequests.submit")}</Button>}
      {(request.status === "DRAFT" || request.status === "APPROVED") && <Button variant="ghost" disabled={busy} onClick={onCancel}>{t("purchaseRequests.cancel")}</Button>}
    </div>}
  </Modal>;
}
