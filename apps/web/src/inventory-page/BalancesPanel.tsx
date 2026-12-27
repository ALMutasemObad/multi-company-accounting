import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { allows } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, translate as t, useI18n } from "../i18n";
import { inventoryPermissionPolicies } from "../inventory-permission-policies";
import type { InventoryBalance, InventoryItem, ListResponse, Warehouse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import { inventoryRequestKey } from "../inventory-compliance-mvp/inventory-client-id";
import { StockCardModal } from "../inventory/StockCardPanel";
import { inventoryStockCardCopy } from "../i18n/locales/inventory-stock-card";
import { emptyMeta, ErrorPanel, FormActions, quantityLabel, type Notice, type PageMeta } from "./inventory-page-shared";

export function BalancesPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { locale } = useI18n();
  const stockCardCopy = localizedCopyFor(inventoryStockCardCopy, locale, "ar");
  const canViewStockCard = permissionSet.has("inventory_movements.view");
  const [stockCardBalance, setStockCardBalance] = useState<InventoryBalance | null>(null);
  const canInitializeValuation = allows(permissionSet, inventoryPermissionPolicies.createMovement);
  const [balances, setBalances] = useState<InventoryBalance[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [catalog, setCatalog] = useState<InventoryItem[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [warehouseId, setWarehouseId] = useState("");
  const [inventoryItemId, setInventoryItemId] = useState("");
  const [nonZero, setNonZero] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [valuationBalance, setValuationBalance] = useState<InventoryBalance | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const query = new URLSearchParams({ page: String(page), pageSize: "10", nonZero: String(nonZero), ...(warehouseId ? { warehouseId } : {}), ...(inventoryItemId ? { inventoryItemId } : {}) });
    try {
      const [result, warehouseResult, itemResult] = await Promise.all([
        api<ListResponse<InventoryBalance>>(`/inventory-balances?${query}`),
        api<ListResponse<Warehouse>>("/warehouses?page=1&pageSize=100&active=true"),
        api<ListResponse<InventoryItem>>("/inventory-items?page=1&pageSize=100&active=true"),
      ]);
      setBalances(result.data);
      setMeta(result.meta);
      setWarehouses(warehouseResult.data);
      setCatalog(itemResult.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.balances.loadError"));
    } finally {
      setLoading(false);
    }
  }, [inventoryItemId, nonZero, page, warehouseId]);

  useEffect(() => { void load(); }, [load]);
  if (!canInitializeValuation && valuationBalance) setValuationBalance(null);
  return <>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <select aria-label={t("inventory.balances.warehouse")} value={warehouseId} onChange={(event) => { setPage(1); setWarehouseId(event.target.value); }}><option value="">{t("inventory.balances.allWarehouses")}</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>)}</select>
      <select aria-label={t("inventory.balances.item")} value={inventoryItemId} onChange={(event) => { setPage(1); setInventoryItemId(event.target.value); }}><option value="">{t("inventory.balances.allItems")}</option>{catalog.map((item) => <option key={item.id} value={item.id}>{item.primaryBarcode?.value ? `${item.primaryBarcode.value} — ` : ""}{localizedReferenceName(item)}</option>)}</select>
      <label className="checkbox-line"><input type="checkbox" checked={nonZero} onChange={(event) => { setPage(1); setNonZero(event.target.checked); }} />{t("inventory.balances.nonZero")}</label>
    </div>
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.balances.loading")} /> : !balances.length ? <EmptyState title={t("inventory.balances.emptyTitle")} description={t("inventory.balances.emptyDescription")} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.balances.warehouse")}</th><th>{t("inventory.balances.item")}</th><th>{t("inventory.balances.onHand")}</th><th>{t("inventory.balances.value")}</th><th>{t("inventory.balances.averageCost")}</th><th>{t("inventory.balances.valuationStatus")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{balances.map((balance) => <tr key={balance.id}><td><strong>{localizedReferenceName(balance.warehouse)}</strong><small dir="ltr">{balance.warehouse.code}</small></td><td><strong>{localizedReferenceName(balance.inventoryItem)}</strong><small dir="ltr">{balance.inventoryItem.code}</small></td><td><strong dir="ltr">{quantityLabel(balance.onHand)}</strong> <span className="code-pill" dir="ltr">{balance.inventoryItem.unitOfMeasure.code}</span></td><td dir="ltr">{balance.isValuationInitialized ? Number(balance.inventoryValueBase).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : "—"}</td><td dir="ltr">{balance.isValuationInitialized ? Number(balance.averageUnitCostBase).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 8 }) : "—"}</td><td><span className={`status-chip ${balance.isValuationInitialized ? "active" : "inactive"}`}>{t(balance.isValuationInitialized ? "inventory.balances.valued" : "inventory.balances.requiresValuation")}</span></td><td><div className="inline-actions">{canViewStockCard && <Button variant="ghost" onClick={() => setStockCardBalance(balance)}>{stockCardCopy.action}</Button>}{!balance.isValuationInitialized && <Can policy={inventoryPermissionPolicies.createMovement}><Button variant="ghost" onClick={() => { if (canInitializeValuation) setValuationBalance(balance); }}>{t("inventory.balances.initializeValuation")}</Button></Can>}</div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {stockCardBalance && canViewStockCard && <StockCardModal item={stockCardBalance.inventoryItem} warehouse={stockCardBalance.warehouse} notify={notify} onClose={() => setStockCardBalance(null)} />}
    {valuationBalance && canInitializeValuation && <ValuationInitializationForm balance={valuationBalance} onClose={() => setValuationBalance(null)} onSaved={async () => { setValuationBalance(null); notify(t("inventory.balances.valuationInitialized")); await load(); }} />}
  </>;
}

function ValuationInitializationForm({ balance, onClose, onSaved }: { balance: InventoryBalance; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [unitCostBase, setUnitCostBase] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.createMovement)) return;
    setSaving(true);
    setError("");
    try {
      await api(`/inventory-balances/${balance.id}/initialize-valuation`, {
        method: "POST",
        idempotencyKey: inventoryRequestKey("inventory-valuation"),
        body: JSON.stringify({ version: balance.version, unitCostBase, reason: reason.trim() }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.balances.valuationError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={t("inventory.balances.initializeValuation")} description={`${localizedReferenceName(balance.inventoryItem)} · ${localizedReferenceName(balance.warehouse)}`} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="inline-notice neutral">{t("inventory.balances.valuationNotice", { quantity: quantityLabel(balance.onHand) })}</div><div className="form-grid"><label><span>{t("inventory.balances.unitCostBase")}</span><input dir="ltr" inputMode="decimal" value={unitCostBase} onChange={(event) => setUnitCostBase(event.target.value)} pattern="[0-9]{1,11}([.][0-9]{1,8})?" required /></label><label className="full"><span>{t("inventory.balances.valuationReason")}</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} rows={3} required /></label></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}
