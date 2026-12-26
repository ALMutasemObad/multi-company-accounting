import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { ApiError, api, downloadFile, fetchFileBlob } from "./api";
import { allows, type PermissionPolicy } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import {
  barcodePermissionPolicies,
  canManageInventoryItemBarcodes,
  canPrintInventoryBarcode,
  canViewInventoryBarcodes,
  inventoryBarcodeLabelFilename,
  inventoryCompactLabelFilename,
  inventoryBarcodeSymbologies,
} from "./barcode";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, secondaryReferenceName, translate as t, useI18n } from "./i18n";
import { inventoryPermissionPolicies } from "./inventory-permission-policies";
import { ItemSellingProfileWorkspace } from "./ItemSellingProfileWorkspace";
import { ProductImageField } from "./ProductImageField";
import { sellingWorkspace } from "./i18n/locales/selling-profile-workspace";
import type { InventoryBalance, InventoryBarcodeSymbology, InventoryItem, InventoryItemBarcode, InventoryMovement, InventoryMovementType, ListResponse, UnitOfMeasure, Warehouse } from "./types";
import { Button, EmptyState, Icon, Modal, PageHeader, Pagination, Spinner } from "./ui";
import { groupInventoryTabs, visibleInventorySections, type InventorySection, type InventoryTab } from "./page-section-navigation";
import "./inventory-tabs.css";
import { InventoryValuationReportPanel } from "./inventory-valuation-report/InventoryValuationReportPanel";
import { inventoryValuationReportCopy } from "./i18n/locales/inventory-valuation-report";
import { inventoryCountCopy } from "./i18n/locales/inventory-count";
import { ExternalStockPositionsPanel } from "./inventory-compliance-mvp/ExternalStockPositionsPanel";
import { InventoryCountPanel } from "./inventory-compliance-mvp/InventoryCountPanel";
import { inventoryRequestKey } from "./inventory-compliance-mvp/inventory-client-id";
import { BarcodeSettingsPanel, type BarcodeSettings } from "./BarcodeSettingsPanel";
import { CatalogImportModal } from "./CatalogImportModal";
import { branchLabel, useActiveBranches } from "./BranchesPanel";
import { FixedAssetsPanel } from "./fixed-assets/FixedAssetsPanel";
import { ReorderLevelsPanel } from "./inventory/ReorderLevelsPanel";
import { inventoryReorderLevelsCopy } from "./i18n/locales/inventory-reorder-levels";
import { fixedAssetsCopy } from "./i18n/locales/fixed-assets";
import { BinLocationsPanel } from "./inventory/BinLocationsPanel";
import { AbcReportPanel } from "./inventory/AbcReportPanel";
import { inventoryAbcReportCopy } from "./i18n/locales/inventory-abc-report";
import { inventoryBinLocationsCopy } from "./i18n/locales/inventory-bin-locations";
import { inventoryMovementsExportCopy } from "./i18n/locales/inventory-movements-export";
import { movementsExportQuery } from "./inventory/movements-export";
import { StockCardModal } from "./inventory/StockCardPanel";
import { inventoryStockCardCopy } from "./i18n/locales/inventory-stock-card";
import { useOnChange } from "./use-on-change";

type Notice = (message: string, tone?: "success" | "error") => void;
type Tab = InventoryTab;
type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

const emptyMeta: PageMeta = { page: 1, pageSize: 10, total: 0, totalPages: 0 };

// Primary name in the interface language, with the other language's name as a
// secondary line only when it adds information (see secondaryReferenceName).
function ReferenceName({ value }: { value: { nameAr: string; nameEn?: string | null } }) {
  const secondary = secondaryReferenceName(value);
  return <><strong>{localizedReferenceName(value)}</strong>{secondary && <small dir={secondary.dir}>{secondary.name}</small>}</>;
}

export function InventoryPage({ notify, section, onSectionChange }: {
  notify: Notice; section?: InventorySection; onSectionChange?: (section: InventorySection) => void;
}) {
  const { permissionSet } = useAuthorization();
  const { locale } = useI18n();
  const reportCopy = localizedCopyFor(inventoryValuationReportCopy, locale, "ar");
  const complianceCopy = localizedCopyFor(inventoryCountCopy, locale, "ar");
  const assetsCopy = localizedCopyFor(fixedAssetsCopy, locale, "ar");
  const reorderCopy = localizedCopyFor(inventoryReorderLevelsCopy, locale, "ar");
  const binLocationsCopy = localizedCopyFor(inventoryBinLocationsCopy, locale, "ar");
  const abcCopy = localizedCopyFor(inventoryAbcReportCopy, locale, "ar");
  const tabs: Tab[] = [...visibleInventorySections(permissionSet), ...(permissionSet.has("inventory_movements.view") ? ["valuation-report" as const, "external-stock" as const, "inventory-count" as const, "abc-report" as const] : []), ...(permissionSet.has("fixed_assets.view") ? ["fixed-assets" as const] : []), ...(permissionSet.has("inventory_catalog.view") ? ["reorder-levels" as const] : []), ...(permissionSet.has("warehouses.view") ? ["bin-locations" as const] : [])];
  const [selectedTab, setTab] = useState<Tab>(section ?? "warehouses");
  const tab = tabs.includes(selectedTab) ? selectedTab : tabs[0];
  useOnChange(section, () => setTab(section ?? "warehouses"));
  const [moreOpen, setMoreOpen] = useState(false);
  const { primary: primaryTabs, overflow: overflowTabs } = groupInventoryTabs(tabs, tab);
  const tabLabel = (value: Tab) => value === "valuation-report" ? reportCopy.tab : value === "external-stock" ? complianceCopy.externalStockTab : value === "inventory-count" ? complianceCopy.countTab : value === "fixed-assets" ? assetsCopy.tab : value === "reorder-levels" ? reorderCopy.tab : value === "bin-locations" ? binLocationsCopy.tab : value === "abc-report" ? abcCopy.tab : t(`inventory.tabs.${value}`);
  const chooseTab = (value: Tab) => {
    setTab(value);
    setMoreOpen(false);
    if (value !== "valuation-report" && value !== "external-stock" && value !== "inventory-count" && value !== "fixed-assets" && value !== "reorder-levels" && value !== "bin-locations" && value !== "abc-report") onSectionChange?.(value);
  };
  const tabButton = (value: Tab) => <button key={value} type="button" role="tab" data-tab={value} aria-selected={tab === value} className={tab === value ? "active" : ""} onClick={() => chooseTab(value)}>{tabLabel(value)}</button>;
  return <section className="workspace-page">
    <PageHeader kicker={t("inventory.kicker")} title={t("inventory.title")} description={t("inventory.description")} />
    <div className="inventory-tabs-wrap">
      <div className="section-tabs inventory-tabs" role="tablist" aria-label={t("inventory.tabs.label")}>
        {primaryTabs.map(tabButton)}
        {overflowTabs.length > 0 && <button type="button" className="inventory-tabs-more" aria-label={t("inventory.tabs.more")} aria-haspopup="true" aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)} onKeyDown={(event) => { if (event.key === "Escape") setMoreOpen(false); }}>{t("inventory.tabs.more")}</button>}
      </div>
      {moreOpen && overflowTabs.length > 0 && <div className="inventory-tabs-overflow" role="tablist" aria-label={t("inventory.tabs.more")}
        onKeyDown={(event) => { if (event.key === "Escape") setMoreOpen(false); }}>
        {overflowTabs.map(tabButton)}
      </div>}
    </div>
    {tab === "balances" && <BalancesPanel notify={notify} />}
    {tab === "movements" && <MovementsPanel notify={notify} />}
    {tab === "warehouses" && <WarehousesPanel notify={notify} />}
    {tab === "units" && <UnitsPanel notify={notify} />}
    {tab === "items" && <ItemsPanel notify={notify} />}
    {tab === "barcode-settings" && <BarcodeSettingsPanel notify={notify} />}
    {tab === "valuation-report" && <InventoryValuationReportPanel notify={notify} />}
    {tab === "external-stock" && <ExternalStockPositionsPanel notify={notify} />}
    {tab === "inventory-count" && <InventoryCountPanel notify={notify} canEnter={allows(permissionSet, inventoryPermissionPolicies.enterCount)} canManage={allows(permissionSet, inventoryPermissionPolicies.manageCounts)} canConfigure={allows(permissionSet, inventoryPermissionPolicies.configureCountApproval)} />}
    {tab === "fixed-assets" && <FixedAssetsPanel notify={notify} />}
    {tab === "reorder-levels" && <ReorderLevelsPanel notify={notify} />}
    {tab === "bin-locations" && <BinLocationsPanel notify={notify} />}
    {tab === "abc-report" && <AbcReportPanel notify={notify} />}
  </section>;
}

const movementTypes: InventoryMovementType[] = ["OPENING_BALANCE", "RECEIPT", "ISSUE", "TRANSFER", "ADJUSTMENT_IN", "ADJUSTMENT_OUT"];
const movementTypeLabel = (value: InventoryMovementType) => t(`inventory.movements.types.${value}`);
const quantityLabel = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });

function BalancesPanel({ notify }: { notify: Notice }) {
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

function MovementsPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const canCreateMovement = allows(permissionSet, inventoryPermissionPolicies.createMovement);
  const canReverseMovement = allows(permissionSet, inventoryPermissionPolicies.reverseMovement);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [catalog, setCatalog] = useState<InventoryItem[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<InventoryMovement | null>(null);
  const [reversing, setReversing] = useState<InventoryMovement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const query = new URLSearchParams({ page: String(page), pageSize: "10", ...(typeFilter ? { movementType: typeFilter } : {}), ...(submittedSearch ? { search: submittedSearch } : {}) });
    try {
      const [result, warehouseResult, itemResult] = await Promise.all([
        api<ListResponse<InventoryMovement>>(`/inventory-movements?${query}`),
        api<ListResponse<Warehouse>>("/warehouses?page=1&pageSize=100&active=true"),
        api<ListResponse<InventoryItem>>("/inventory-items?page=1&pageSize=100&active=true"),
      ]);
      setMovements(result.data);
      setMeta(result.meta);
      setWarehouses(warehouseResult.data);
      setCatalog(itemResult.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.movements.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, submittedSearch, typeFilter]);

  useEffect(() => { void load(); }, [load]);
  if (!canCreateMovement && creating) setCreating(false);
  if (!canReverseMovement && reversing) setReversing(null);
  const { locale } = useI18n();
  const exportCopy = localizedCopyFor(inventoryMovementsExportCopy, locale, "ar");
  async function downloadExport() {
    try {
      const query = movementsExportQuery({ search: submittedSearch, movementType: typeFilter });
      await downloadFile(`/inventory-movements.xlsx${query ? `?${query}` : ""}`, "inventory-movements.xlsx");
      notify(exportCopy.exported);
    } catch (cause) {
      const reason = cause instanceof ApiError ? cause.reason : undefined;
      notify(reason && reason in exportCopy ? exportCopy[reason as keyof typeof exportCopy] : cause instanceof Error ? cause.message : exportCopy.loadError, "error");
    }
  }
  async function showDetail(id: string) {
    try { setDetail(await api<InventoryMovement>(`/inventory-movements/${id}`)); }
    catch (cause) { notify(cause instanceof Error ? cause.message : t("inventory.movements.loadError"), "error"); }
  }

  return <>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <SearchBox value={search} label={t("inventory.movements.search")} onChange={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} />
      <select aria-label={t("inventory.movements.type")} value={typeFilter} onChange={(event) => { setPage(1); setTypeFilter(event.target.value); }}><option value="">{t("inventory.movements.allTypes")}</option>{movementTypes.map((value) => <option key={value} value={value}>{movementTypeLabel(value)}</option>)}</select>
      <Button variant="secondary" icon="document" onClick={() => void downloadExport()}>{exportCopy.export}</Button>
      <Can policy={inventoryPermissionPolicies.createMovement}><Button icon="plus" disabled={!warehouses.length || !catalog.length} onClick={() => { if (canCreateMovement) setCreating(true); }}>{t("inventory.movements.create")}</Button></Can>
    </div>
    {!loading && (!warehouses.length || !catalog.length) && <div className="inline-notice neutral">{t("inventory.movements.referencesRequired")}</div>}
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.movements.loading")} /> : !movements.length ? <EmptyState title={t("inventory.movements.emptyTitle")} description={t("inventory.movements.emptyDescription")} action={warehouses.length && catalog.length ? <Can policy={inventoryPermissionPolicies.createMovement}><Button icon="plus" onClick={() => { if (canCreateMovement) setCreating(true); }}>{t("inventory.movements.create")}</Button></Can> : undefined} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.movements.number")}</th><th>{t("inventory.movements.date")}</th><th>{t("inventory.movements.type")}</th><th>{t("inventory.movements.description")}</th><th>{t("inventory.movements.lineCount")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{movements.map((movement) => <tr key={movement.id}><td><strong dir="ltr">{movement.movementNumber}</strong>{movement.externalReference && <small dir="ltr">{movement.externalReference}</small>}</td><td dir="ltr">{movement.movementDate}</td><td><span className="status-chip active">{movementTypeLabel(movement.movementType)}</span></td><td>{movement.description}</td><td>{movement.lineCount}</td><td><Button variant="ghost" onClick={() => void showDetail(movement.id)}>{t("inventory.movements.view")}</Button></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {creating && canCreateMovement && <MovementForm warehouses={warehouses} catalog={catalog} onClose={() => setCreating(false)} onSaved={async () => { setCreating(false); notify(t("inventory.movements.created")); await load(); }} />}
    {detail && <MovementDetail movement={detail} onClose={() => setDetail(null)} onReverse={() => { if (!canReverseMovement) return; setDetail(null); setReversing(detail); }} />}
    {reversing && canReverseMovement && <MovementReversalForm movement={reversing} onClose={() => setReversing(null)} onSaved={async () => { setReversing(null); notify(t("inventory.movements.reversed")); await load(); }} />}
  </>;
}

type MovementLineDraft = { inventoryItemId: string; fromWarehouseId: string; toWarehouseId: string; quantity: string; unitCostBase: string };
const emptyMovementLine = (): MovementLineDraft => ({ inventoryItemId: "", fromWarehouseId: "", toWarehouseId: "", quantity: "", unitCostBase: "" });
type OpenCountLine = { inventoryItemId: string; warehouseId: string; sessionId: string; sessionStatus: string; countDate: string; counted: boolean; late: boolean };

function MovementForm({ warehouses, catalog, onClose, onSaved }: { warehouses: Warehouse[]; catalog: InventoryItem[]; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [movementType, setMovementType] = useState<InventoryMovementType>("RECEIPT");
  const [movementDate, setMovementDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState("");
  const [externalReference, setExternalReference] = useState("");
  const [lines, setLines] = useState<MovementLineDraft[]>([emptyMovementLine()]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inbound = ["OPENING_BALANCE", "RECEIPT", "ADJUSTMENT_IN"].includes(movementType);
  const outbound = ["ISSUE", "ADJUSTMENT_OUT"].includes(movementType);
  const updateLine = (index: number, patch: Partial<MovementLineDraft>) => setLines((current) => current.map((line, currentIndex) => currentIndex === index ? { ...line, ...patch } : line));
  const { locale } = useI18n();
  const countCopy = localizedCopyFor(inventoryCountCopy, locale, "ar");
  // ADR-045: warn when a line's item is inside an open count in one of its warehouses.
  const openCountItemIds = [...new Set(lines.map((line) => line.inventoryItemId).filter(Boolean))].slice(0, 50).join(",");
  const openCountWarehouseIds = [...new Set(lines.flatMap((line) => [inbound ? "" : line.fromWarehouseId, outbound ? "" : line.toWarehouseId]).filter(Boolean))].slice(0, 20).join(",");
  const openCountQuery = openCountItemIds && openCountWarehouseIds && /^\d{4}-\d{2}-\d{2}$/u.test(movementDate)
    ? `itemIds=${openCountItemIds}&warehouseIds=${openCountWarehouseIds}&movementDate=${movementDate}` : "";
  const [openCount, setOpenCount] = useState<{ query: string; data: OpenCountLine[] }>({ query: "", data: [] });
  useEffect(() => {
    if (!openCountQuery) return;
    let active = true;
    const timer = setTimeout(() => {
      api<{ data: OpenCountLine[] }>(`/inventory-count-open-lines?${openCountQuery}`)
        .then((result) => { if (active) setOpenCount({ query: openCountQuery, data: result.data }); }, () => undefined);
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [openCountQuery]);
  const pairs = new Set(lines.flatMap((line) => [inbound ? "" : `${line.inventoryItemId}:${line.fromWarehouseId}`, outbound ? "" : `${line.inventoryItemId}:${line.toWarehouseId}`]));
  const openCountLines = openCount.query === openCountQuery ? openCount.data.filter((value) => pairs.has(`${value.inventoryItemId}:${value.warehouseId}`)) : [];
  const openCountMessage = (value: OpenCountLine) => {
    const item = catalog.find((candidate) => candidate.id === value.inventoryItemId);
    const warehouse = warehouses.find((candidate) => candidate.id === value.warehouseId);
    const template = value.late ? countCopy.openCountLate : value.counted ? countCopy.openCountCounted : countCopy.openCountPending;
    return template
      .replace("{item}", item ? `${item.code} — ${localizedReferenceName(item)}` : `#${value.inventoryItemId}`)
      .replace("{warehouse}", warehouse ? warehouse.code : `#${value.warehouseId}`)
      .replace("{session}", value.sessionId)
      .replace("{date}", value.countDate);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.createMovement)) return;
    setSaving(true);
    setError("");
    try {
      const body = {
        movementType,
        movementDate,
        description: description.trim(),
        externalReference: externalReference.trim() || null,
        lines: lines.map((line) => ({
          inventoryItemId: line.inventoryItemId,
          quantity: line.quantity,
          ...(inbound ? { unitCostBase: line.unitCostBase } : {}),
          ...(!inbound ? { fromWarehouseId: line.fromWarehouseId } : {}),
          ...(!outbound ? { toWarehouseId: line.toWarehouseId } : {}),
        })),
      };
      await api("/inventory-movements", { method: "POST", idempotencyKey: inventoryRequestKey("inventory-movement"), body: JSON.stringify(body) });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.movements.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={t("inventory.movements.create")} description={t("inventory.movements.formDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid"><label><span>{t("inventory.movements.type")}</span><select value={movementType} onChange={(event) => { setMovementType(event.target.value as InventoryMovementType); setLines([emptyMovementLine()]); }}>{movementTypes.map((value) => <option key={value} value={value}>{movementTypeLabel(value)}</option>)}</select></label><label><span>{t("inventory.movements.date")}</span><input type="date" value={movementDate} onChange={(event) => setMovementDate(event.target.value)} required /></label><label className="full"><span>{t("inventory.movements.description")}</span><input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} required /></label><label className="full"><span>{t("inventory.movements.externalReference")}</span><input dir="ltr" value={externalReference} onChange={(event) => setExternalReference(event.target.value)} maxLength={100} /></label></div><div className="line-editor"><div className="line-editor-header"><h3>{t("inventory.movements.lines")}</h3><Button type="button" variant="secondary" icon="plus" onClick={() => setLines((current) => [...current, emptyMovementLine()])}>{t("inventory.movements.addLine")}</Button></div>{lines.map((line, index) => <div className="form-grid inventory-movement-line" key={index}><label><span>{t("inventory.balances.item")}</span><select value={line.inventoryItemId} onChange={(event) => updateLine(index, { inventoryItemId: event.target.value })} required><option value="">{t("inventory.movements.selectItem")}</option>{catalog.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)} ({item.unitOfMeasure.code})</option>)}</select></label>{!inbound && <label><span>{t("inventory.movements.fromWarehouse")}</span><select value={line.fromWarehouseId} onChange={(event) => updateLine(index, { fromWarehouseId: event.target.value })} required><option value="">{t("inventory.movements.selectWarehouse")}</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>)}</select></label>}{!outbound && <label><span>{t("inventory.movements.toWarehouse")}</span><select value={line.toWarehouseId} onChange={(event) => updateLine(index, { toWarehouseId: event.target.value })} required><option value="">{t("inventory.movements.selectWarehouse")}</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>)}</select></label>}<label><span>{t("inventory.movements.quantity")}</span><input dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => updateLine(index, { quantity: event.target.value })} pattern="[0-9]{1,13}([.][0-9]{1,6})?" required /></label>{inbound && <label><span>{t("inventory.movements.unitCostBase")}</span><input dir="ltr" inputMode="decimal" value={line.unitCostBase} onChange={(event) => updateLine(index, { unitCostBase: event.target.value })} pattern="[0-9]{1,11}([.][0-9]{1,8})?" required /></label>}{lines.length > 1 && <div className="form-actions"><Button type="button" variant="ghost" icon="ban" onClick={() => setLines((current) => current.filter((_, currentIndex) => currentIndex !== index))}>{t("inventory.movements.removeLine")}</Button></div>}</div>)}</div>{openCountLines.length > 0 && <div className={`inline-notice${openCountLines.some((value) => value.late) ? "" : " neutral"}`} role="status"><strong>{countCopy.openCountTitle}</strong><ul>{openCountLines.map((value) => <li key={`${value.sessionId}:${value.inventoryItemId}`}>{openCountMessage(value)}</li>)}</ul></div>}<div className="inline-notice neutral">{t("inventory.movements.immutableNotice")}</div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}

function MovementDetail({ movement, onClose, onReverse }: { movement: InventoryMovement; onClose: () => void; onReverse: () => void }) {
  const canReverse = movement.source === null && movement.reversalOf === null && movement.status === "POSTED";
  return <Modal title={movement.movementNumber} description={`${movementTypeLabel(movement.movementType)} · ${movement.movementDate}`} onClose={onClose}><div className="detail-grid"><div><span>{t("inventory.movements.description")}</span><strong>{movement.description}</strong></div><div><span>{t("inventory.movements.status")}</span><strong>{t(`inventory.movements.statuses.${movement.status}`)}</strong></div><div><span>{t("inventory.movements.externalReference")}</span><strong dir="ltr">{movement.externalReference || "—"}</strong></div><div><span>{t("inventory.movements.createdBy")}</span><strong>{movement.createdByName}</strong></div>{movement.accounting && <><div><span>{t("inventory.movements.accountingDocument")}</span><strong dir="ltr">{movement.accounting.documentNumber}</strong></div><div><span>{t("inventory.movements.offsetAccount")}</span><strong>{movement.accounting.offsetAccount ? `${movement.accounting.offsetAccount.code} — ${movement.accounting.offsetAccount.nameAr}` : "—"}</strong></div></>}{movement.reversalOf && <div><span>{t("inventory.movements.reversalOf")}</span><strong dir="ltr">{movement.reversalOf.movementNumber}</strong></div>}{movement.reversedBy && <div><span>{t("inventory.movements.reversedBy")}</span><strong dir="ltr">{movement.reversedBy.movementNumber}</strong></div>}</div><div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>#</th><th>{t("inventory.balances.item")}</th><th>{t("inventory.movements.route")}</th><th>{t("inventory.movements.quantity")}</th><th>{t("inventory.movements.unitCostBase")}</th><th>{t("inventory.movements.totalCostBase")}</th></tr></thead><tbody>{movement.lines?.map((line) => <tr key={line.id}><td>{line.lineNumber}</td><td><strong>{line.inventoryItemName}</strong><small dir="ltr">{line.inventoryItemCode}</small></td><td>{line.fromWarehouseName || t("inventory.movements.externalSource")} → {line.toWarehouseName || t("inventory.movements.externalDestination")}</td><td><strong dir="ltr">{quantityLabel(line.quantity)}</strong> <span className="code-pill" dir="ltr">{line.unitOfMeasureCode}</span></td><td dir="ltr">{line.isCostInitialized ? Number(line.unitCostBase).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 8 }) : "—"}</td><td dir="ltr">{line.isCostInitialized ? Number(line.totalCostBase).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : "—"}</td></tr>)}</tbody></table></div><div className="form-actions">{canReverse && <Can policy={inventoryPermissionPolicies.reverseMovement}><Button variant="danger" icon="reverse" onClick={onReverse}>{t("inventory.movements.reverse")}</Button></Can>}<Button onClick={onClose}>{t("inventory.cancel")}</Button></div></Modal>;
}

function MovementReversalForm({ movement, onClose, onSaved }: { movement: InventoryMovement; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [reversalDate, setReversalDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.reverseMovement)) return;
    setSaving(true);
    setError("");
    try {
      await api(`/inventory-movements/${movement.id}/reverse`, {
        method: "POST",
        idempotencyKey: inventoryRequestKey("inventory-movement-reversal"),
        body: JSON.stringify({ version: movement.version, reversalDate, reason: reason.trim() }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.movements.reverseError"));
    } finally {
      setSaving(false);
    }
  }
  return <Modal title={t("inventory.movements.reverseTitle", { value1: movement.movementNumber })} description={t("inventory.movements.reverseDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="inline-notice neutral">{t("inventory.movements.reverseNotice")}</div><div className="form-grid"><label><span>{t("inventory.movements.reversalDate")}</span><input type="date" value={reversalDate} onChange={(event) => setReversalDate(event.target.value)} required /></label><label className="full"><span>{t("inventory.movements.reversalReason")}</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} rows={3} required /></label></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}

function WarehousesPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = allows(permissionSet, inventoryPermissionPolicies.manageWarehouses);
  const [items, setItems] = useState<Warehouse[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<Warehouse | "new" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<ListResponse<Warehouse>>(`/warehouses?${listQuery(page, submittedSearch, status)}`);
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, status, submittedSearch]);

  useEffect(() => { void load(); }, [load]);
  if (!canManage && form) setForm(null);

  async function deactivate(item: Warehouse) {
    if (!canManage) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(item) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/warehouses/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("inventory.deactivated"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("inventory.deactivateError"), "error");
    }
  }

  return <>
    <CatalogToolbar createPolicy={inventoryPermissionPolicies.manageWarehouses} search={search} status={status} searchLabel={t("inventory.search")} createLabel={t("inventory.create")} onSearch={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} onStatus={(value) => { setPage(1); setStatus(value); }} onCreate={() => { if (canManage) setForm("new"); }} />
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.loading")} /> : !items.length ? <EmptyState title={t("inventory.emptyTitle")} description={t("inventory.emptyDescription")} action={<Can policy={inventoryPermissionPolicies.manageWarehouses}><Button icon="plus" onClick={() => { if (canManage) setForm("new"); }}>{t("inventory.create")}</Button></Can>} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.code")}</th><th>{t("inventory.name")}</th><th>{t("inventory.address")}</th><th>{t("inventory.status")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong dir="ltr">{item.code}</strong></td><td><ReferenceName value={item} /></td><td>{item.address || "—"}</td><td><Status active={item.isActive} /></td><td><div className="inline-actions"><Can policy={inventoryPermissionPolicies.manageWarehouses}><Button variant="ghost" icon="edit" onClick={() => { if (canManage) setForm(item); }}>{t("inventory.edit")}</Button>{item.isActive && <Button variant="ghost" icon="ban" onClick={() => void deactivate(item)}>{t("inventory.deactivate")}</Button>}</Can></div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {form && canManage && <WarehouseForm warehouse={form === "new" ? null : form} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "inventory.created" : "inventory.updated")); await load(); }} />}
    {actionDialog}
  </>;
}

function UnitsPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canManage = allows(permissionSet, inventoryPermissionPolicies.manageCatalog);
  const [items, setItems] = useState<UnitOfMeasure[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<UnitOfMeasure | "new" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<ListResponse<UnitOfMeasure>>(`/units-of-measure?${listQuery(page, submittedSearch, status)}`);
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.units.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, status, submittedSearch]);

  useEffect(() => { void load(); }, [load]);
  if (!canManage && form) setForm(null);

  async function deactivate(item: UnitOfMeasure) {
    if (!canManage) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(item) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/units-of-measure/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason: reason.trim() }) });
      notify(t("inventory.units.deactivated"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("inventory.units.deactivateError"), "error");
    }
  }

  return <>
    <CatalogToolbar createPolicy={inventoryPermissionPolicies.manageCatalog} search={search} status={status} searchLabel={t("inventory.units.search")} createLabel={t("inventory.units.create")} onSearch={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} onStatus={(value) => { setPage(1); setStatus(value); }} onCreate={() => { if (canManage) setForm("new"); }} />
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.units.loading")} /> : !items.length ? <EmptyState title={t("inventory.units.emptyTitle")} description={t("inventory.units.emptyDescription")} action={<Can policy={inventoryPermissionPolicies.manageCatalog}><Button icon="plus" onClick={() => { if (canManage) setForm("new"); }}>{t("inventory.units.create")}</Button></Can>} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.code")}</th><th>{t("inventory.units.name")}</th><th>{t("inventory.units.decimals")}</th><th>{t("inventory.status")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong dir="ltr">{item.code}</strong></td><td><ReferenceName value={item} /></td><td>{item.decimalPlaces}</td><td><Status active={item.isActive} /></td><td><div className="inline-actions"><Can policy={inventoryPermissionPolicies.manageCatalog}><Button variant="ghost" icon="edit" onClick={() => { if (canManage) setForm(item); }}>{t("inventory.edit")}</Button>{item.isActive && <Button variant="ghost" icon="ban" onClick={() => void deactivate(item)}>{t("inventory.deactivate")}</Button>}</Can></div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {form && canManage && <UnitForm unit={form === "new" ? null : form} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "inventory.units.created" : "inventory.units.updated")); await load(); }} />}
    {actionDialog}
  </>;
}

function ItemsPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { locale } = useI18n();
  const canManageCatalog = allows(permissionSet, inventoryPermissionPolicies.manageCatalog);
  const canViewSelling = permissionSet.has("sales_catalog.view");
  const [sellingItem, setSellingItem] = useState<InventoryItem | null>(null);
  const canViewBarcodes = canViewInventoryBarcodes(permissionSet);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [units, setUnits] = useState<UnitOfMeasure[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [unitFilter, setUnitFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<InventoryItem | "new" | null>(null);
  const [barcodeItem, setBarcodeItem] = useState<InventoryItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deactivationTarget, setDeactivationTarget] = useState<InventoryItem | null>(null);
  const [deactivationReason, setDeactivationReason] = useState("");
  const [deactivationError, setDeactivationError] = useState("");
  const [deactivating, setDeactivating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = listQuery(page, submittedSearch, status);
      if (unitFilter) query.set("unitOfMeasureId", unitFilter);
      const [result, unitResult] = await Promise.all([
        api<ListResponse<InventoryItem>>(`/inventory-items?${query}`),
        api<ListResponse<UnitOfMeasure>>("/units-of-measure?page=1&pageSize=100&active=true"),
      ]);
      setItems(result.data.map((item) => ({ ...item, code: item.primaryBarcode?.value ?? "—" })));
      setMeta(result.meta);
      setUnits(unitResult.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.items.loadError"));
    } finally {
      setLoading(false);
    }
  }, [page, status, submittedSearch, unitFilter]);

  useEffect(() => { void load(); }, [load]);
  if (!canViewBarcodes && barcodeItem) setBarcodeItem(null);
  if (!canManageCatalog && form) setForm(null);

  async function deactivate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const item = deactivationTarget;
    const reason = deactivationReason.trim();
    if (!canManageCatalog || !item || reason.length < 3 || deactivating) return;
    setDeactivating(true);
    setDeactivationError("");
    try {
      await api(`/inventory-items/${item.id}/deactivate`, { method: "POST", body: JSON.stringify({ version: item.version, reason }) });
      setDeactivationTarget(null);
      setDeactivationReason("");
      notify(t("inventory.items.deactivated"));
      await load();
    } catch (cause) {
      setDeactivationError(cause instanceof Error ? cause.message : t("inventory.items.deactivateError"));
    } finally {
      setDeactivating(false);
    }
  }

  return <>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <SearchBox value={search} label={t("inventory.items.search")} onChange={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} />
      <select aria-label={t("inventory.status")} value={status} onChange={(event) => { setPage(1); setStatus(event.target.value); }}><option value="">{t("inventory.allStatuses")}</option><option value="true">{t("inventory.active")}</option><option value="false">{t("inventory.inactive")}</option></select>
      <select aria-label={t("inventory.items.unitFilter")} value={unitFilter} onChange={(event) => { setPage(1); setUnitFilter(event.target.value); }}><option value="">{t("inventory.items.allUnits")}</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {localizedReferenceName(unit)}</option>)}</select>
      <Can policy={inventoryPermissionPolicies.manageCatalog}><Button icon="plus" disabled={!units.length} onClick={() => { if (canManageCatalog) setForm("new"); }}>{t("inventory.items.create")}</Button></Can>
      <Can policy={inventoryPermissionPolicies.manageCatalog}><Button variant="ghost" disabled={!units.length} onClick={() => setImportOpen(true)}>{t("inventory.import.open")}</Button></Can>
    </div>
    {!loading && !units.length && <div className="inline-notice neutral">{t("inventory.items.unitRequired")}</div>}
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.items.loading")} /> : !items.length ? <EmptyState title={t("inventory.items.emptyTitle")} description={t("inventory.items.emptyDescription")} action={units.length ? <Can policy={inventoryPermissionPolicies.manageCatalog}><Button icon="plus" onClick={() => { if (canManageCatalog) setForm("new"); }}>{t("inventory.items.create")}</Button></Can> : undefined} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("inventory.items.image")}</th><th>{t("inventory.items.name")}</th><th>{t("inventory.items.primaryBarcode")}</th><th>{t("inventory.items.bookDetails")}</th><th>{t("inventory.items.unit")}</th><th>{t("inventory.status")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><ProductThumbnail src={item.image?.thumbnailUrl} alt={localizedReferenceName(item)} /></td><td><ReferenceName value={item} /></td><td><strong dir="ltr">{item.primaryBarcode?.value ?? "—"}</strong></td><td>{[item.author, item.publisher, item.publicationIdentifier, item.issueNumber && `${t("inventory.items.issueNumber")}: ${item.issueNumber}`, item.periodicalYear && `${t("inventory.items.periodicalYear")}: ${item.periodicalYear}`, item.publicationYear, item.edition].filter(Boolean).join(" · ") || item.description || "—"}</td><td><span className="code-pill" dir="ltr">{item.unitOfMeasure.code}</span><small>{localizedReferenceName(item.unitOfMeasure)}</small></td><td><Status active={item.isActive} /></td><td><div className="inline-actions"><Can policy={inventoryPermissionPolicies.manageCatalog}><Button variant="ghost" icon="edit" onClick={() => { if (canManageCatalog) setForm(item); }}>{t("inventory.edit")}</Button></Can>{canViewSelling && <Button variant="ghost" onClick={() => setSellingItem(item)}>{localizedCopyFor(sellingWorkspace, locale, "ar").open}</Button>}<Can policy={barcodePermissionPolicies.view}><Button variant="ghost" icon="inventory" onClick={() => setBarcodeItem(item)}>{t("inventory.barcodes.manage")}</Button></Can>{item.isActive && <Can policy={inventoryPermissionPolicies.manageCatalog}><Button variant="ghost" icon="ban" onClick={() => { setDeactivationTarget(item); setDeactivationReason(""); setDeactivationError(""); }}>{t("inventory.deactivate")}</Button></Can>}</div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {form && canManageCatalog && <ItemForm item={form === "new" ? null : form} units={units} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "inventory.items.created" : "inventory.items.updated")); await load(); }} />}
    {barcodeItem && canViewBarcodes && <BarcodeManager item={barcodeItem} notify={notify} onClose={() => setBarcodeItem(null)} />}
    {importOpen && canManageCatalog && <CatalogImportModal units={units} onClose={() => setImportOpen(false)} onImported={async (created, skipped) => { setImportOpen(false); notify(t("inventory.import.completed", { created, skipped })); await load(); }} />}
    {sellingItem && canViewSelling && <ItemSellingProfileWorkspace item={sellingItem} onClose={() => setSellingItem(null)} />}
    {deactivationTarget && canManageCatalog && <Modal title={t("inventory.deactivate")} description={localizedReferenceName(deactivationTarget)} onClose={() => { if (!deactivating) setDeactivationTarget(null); }}><form className="document-form" onSubmit={(event) => void deactivate(event)}>{deactivationError && <div className="form-error" role="alert">{deactivationError}</div>}<label><span>{t("inventory.items.deactivatePrompt", { name: localizedReferenceName(deactivationTarget) })}</span><input value={deactivationReason} onChange={(event) => setDeactivationReason(event.target.value)} minLength={3} maxLength={500} required autoFocus /></label><div className="form-actions"><Button type="button" variant="ghost" disabled={deactivating} onClick={() => setDeactivationTarget(null)}>{t("common.cancel")}</Button><Button type="submit" variant="danger" disabled={deactivating || deactivationReason.trim().length < 3}>{deactivating ? t("common.saving") : t("inventory.deactivate")}</Button></div></form></Modal>}
  </>;
}

function BarcodeManager({ item, notify, onClose }: { item: InventoryItem; notify: Notice; onClose: () => void }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canView = canViewInventoryBarcodes(permissionSet);
  const canManage = canManageInventoryItemBarcodes(permissionSet, item.isActive);
  const [barcodes, setBarcodes] = useState<InventoryItemBarcode[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: 25, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [commandError, setCommandError] = useState("");
  const [creating, setCreating] = useState(false);
  const [busyBarcodeId, setBusyBarcodeId] = useState("");
  const [downloadingBarcodeId, setDownloadingBarcodeId] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewBarcode, setPreviewBarcode] = useState("");
  const [previewSettings, setPreviewSettings] = useState<BarcodeSettings | null>(null);
  const [previewItem, setPreviewItem] = useState<InventoryItem | null>(null);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const load = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({
        page: String(page),
        pageSize: "25",
        ...(status ? { active: status } : {}),
      });
      const result = await api<ListResponse<InventoryItemBarcode>>(`/inventory-items/${item.id}/barcodes?${query}`);
      setBarcodes(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.barcodes.loadError"));
    } finally {
      setLoading(false);
    }
  }, [canView, item.id, page, status]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!canView) onClose(); }, [canView, onClose]);

  async function setPrimary(barcode: InventoryItemBarcode) {
    if (!canManage || busyBarcodeId) return;
    setBusyBarcodeId(barcode.id);
    setCommandError("");
    try {
      await api(`/inventory-items/${item.id}/barcodes/${barcode.id}/set-primary`, {
        method: "POST",
        body: JSON.stringify({ version: barcode.version }),
      });
      notify(t("inventory.barcodes.primarySet"));
      await load();
    } catch (cause) {
      setCommandError(cause instanceof Error ? cause.message : t("inventory.barcodes.actionError"));
    } finally {
      setBusyBarcodeId("");
    }
  }

  async function deactivate(barcode: InventoryItemBarcode) {
    if (!canManage || busyBarcodeId) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: barcode.value }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    setBusyBarcodeId(barcode.id);
    setCommandError("");
    try {
      await api(`/inventory-items/${item.id}/barcodes/${barcode.id}/deactivate`, {
        method: "POST",
        body: JSON.stringify({ version: barcode.version, reason: reason.trim() }),
      });
      notify(t("inventory.barcodes.deactivated"));
      await load();
    } catch (cause) {
      setCommandError(cause instanceof Error ? cause.message : t("inventory.barcodes.actionError"));
    } finally {
      setBusyBarcodeId("");
    }
  }

  async function downloadLabel(barcode: InventoryItemBarcode) {
    if (!canPrintInventoryBarcode(permissionSet, item.isActive, barcode.isActive)
      || busyBarcodeId
      || downloadingBarcodeId) return;
    setDownloadingBarcodeId(barcode.id);
    setCommandError("");
    try {
      await downloadFile(
        `/inventory-items/${encodeURIComponent(item.id)}/barcodes/${encodeURIComponent(barcode.id)}/label.png`,
        inventoryBarcodeLabelFilename(item.id, barcode.id),
      );
      notify(t("inventory.barcodes.labelDownloaded"));
    } catch (cause) {
      setCommandError(cause instanceof Error ? cause.message : t("inventory.barcodes.labelDownloadError"));
    } finally {
      setDownloadingBarcodeId("");
    }
  }

  async function downloadCompactLabel(barcode: InventoryItemBarcode) {
    if (!canPrintInventoryBarcode(permissionSet, item.isActive, barcode.isActive)
      || busyBarcodeId || downloadingBarcodeId) return;
    setDownloadingBarcodeId(barcode.id);
    setCommandError("");
    try {
      await downloadFile(
        `/inventory-items/${encodeURIComponent(item.id)}/barcodes/${encodeURIComponent(barcode.id)}/label-50x25.pdf`,
        inventoryCompactLabelFilename(item.id, barcode.id),
      );
    } catch (cause) {
      setCommandError(cause instanceof ApiError && cause.code === "LABEL_TOO_WIDE" ? t("inventory.barcodes.labelTooWide") : cause instanceof Error ? cause.message : t("inventory.barcodes.labelDownloadError"));
    } finally {
      setDownloadingBarcodeId("");
    }
  }

  async function viewCompactLabel(barcode: InventoryItemBarcode) {
    if (!canPrintInventoryBarcode(permissionSet, item.isActive, barcode.isActive)
      || busyBarcodeId || downloadingBarcodeId) return;
    setBusyBarcodeId(barcode.id);
    setCommandError("");
    setPreviewUrl("");
    setPreviewSettings(null);
    setPreviewItem(null);
    try {
      const [blob, settings, currentItem] = await Promise.all([
        fetchFileBlob(`/inventory-items/${encodeURIComponent(item.id)}/barcodes/${encodeURIComponent(barcode.id)}/label.png`),
        api<BarcodeSettings>("/inventory-barcode-settings", { cache: "no-store" }),
        api<InventoryItem>(`/inventory-items/${encodeURIComponent(item.id)}`, { cache: "no-store" }),
      ]);
      setPreviewUrl(URL.createObjectURL(blob));
      setPreviewBarcode(barcode.value);
      setPreviewSettings(settings);
      setPreviewItem(currentItem);
    } catch (cause) {
      setCommandError(cause instanceof Error ? cause.message : t("inventory.barcodes.labelDownloadError"));
    } finally {
      setBusyBarcodeId("");
    }
  }

  return <Modal title={t("inventory.barcodes.title", { item: localizedReferenceName(item) })} description={t("inventory.barcodes.description", { code: item.primaryBarcode?.value ?? "—" })} onClose={onClose} wide>
    <div className="barcode-manager-toolbar">
      <select aria-label={t("inventory.barcodes.statusFilter")} value={status} onChange={(event) => { setPage(1); setStatus(event.target.value); }}>
        <option value="">{t("inventory.barcodes.all")}</option>
        <option value="true">{t("inventory.active")}</option>
        <option value="false">{t("inventory.inactive")}</option>
      </select>
      {canManage && <Button icon="plus" onClick={() => setCreating((value) => !value)}>{creating ? t("common.cancel") : t("inventory.barcodes.add")}</Button>}
    </div>
    {item.publicationIdentifier && <div className="inline-notice neutral">{t("inventory.barcodes.publicationIdentifierNote", { value: item.publicationIdentifier })}</div>}
    {creating && canManage && <BarcodeCreateForm itemId={item.id} publicationIdentifier={item.publicationIdentifier} canManage={canManage} onCancel={() => setCreating(false)} onCreated={async () => { notify(t("inventory.barcodes.created")); await load(); setCreating(false); }} />}
    {commandError && <div className="inline-notice" role="alert">{commandError}</div>}
    {previewUrl && previewSettings && previewItem && <section className="barcode-label-preview" aria-label={t("inventory.barcodes.previewTitle", { value: previewBarcode })}>
      <div className="barcode-label-preview-heading"><strong>{t("inventory.barcodes.previewTitle", { value: previewBarcode })}</strong><Button variant="ghost" onClick={() => { setPreviewUrl(""); setPreviewBarcode(""); setPreviewSettings(null); setPreviewItem(null); }}>{t("common.close")}</Button></div>
      <div className={`barcode-label-preview-paper size-${previewSettings.labelSize}`}>
        {previewSettings.showItemName && <strong className="barcode-label-preview-name">{previewItem.nameAr}</strong>}
        {(previewSettings.showPeriodicalYear && previewItem.periodicalYear || previewSettings.showIssueNumber && previewItem.issueNumber || previewSettings.showPublicationYear && previewItem.publicationYear) && <span className="barcode-label-preview-details" dir="rtl">{[
          previewSettings.showPeriodicalYear && previewItem.periodicalYear && t("inventory.barcodes.previewPeriodicalYear", { value: previewItem.periodicalYear }),
          previewSettings.showIssueNumber && previewItem.issueNumber && t("inventory.barcodes.previewIssueNumber", { value: previewItem.issueNumber }),
          previewSettings.showPublicationYear && previewItem.publicationYear && String(previewItem.publicationYear),
        ].filter(Boolean).join(" ، ")}</span>}
        <img src={previewUrl} alt={t("inventory.barcodes.previewTitle", { value: previewBarcode })} />
      </div>
      <p className="barcode-label-preview-note">{t("inventory.barcodes.previewNote")}</p>
    </section>}
    {error ? <ErrorPanel error={error} retry={load} /> : loading ? <Spinner label={t("inventory.barcodes.loading")} /> : !barcodes.length ? <EmptyState title={t("inventory.barcodes.emptyTitle")} description={t("inventory.barcodes.emptyDescription")} /> : <div className="data-table-wrap flat barcode-table" role="region" tabIndex={0} aria-label={t("inventory.barcodes.tableLabel")}><table className="data-table"><thead><tr><th>{t("inventory.barcodes.value")}</th><th>{t("inventory.barcodes.symbology")}</th><th>{t("inventory.barcodes.primary")}</th><th>{t("inventory.status")}</th><th>{t("inventory.actions")}</th></tr></thead><tbody>{barcodes.map((barcode) => <tr key={barcode.id}><td><strong dir="ltr">{barcode.value}</strong></td><td><span className="code-pill" dir="ltr">{t(`inventory.barcodes.symbologies.${barcode.symbology}`)}</span></td><td><span className={`status-chip ${barcode.isPrimary ? "active" : "inactive"}`}>{t(barcode.isPrimary ? "inventory.barcodes.primaryYes" : "inventory.barcodes.primaryNo")}</span></td><td><Status active={barcode.isActive} /></td><td><div className="inline-actions">{canPrintInventoryBarcode(permissionSet, item.isActive, barcode.isActive) && <Button variant="ghost" icon="print" disabled={Boolean(busyBarcodeId || downloadingBarcodeId)} onClick={() => void downloadLabel(barcode)}>{downloadingBarcodeId === barcode.id ? t("inventory.barcodes.labelDownloading") : t("inventory.barcodes.downloadLabel")}</Button>}{canPrintInventoryBarcode(permissionSet, item.isActive, barcode.isActive) && <Button variant="ghost" disabled={Boolean(busyBarcodeId || downloadingBarcodeId)} onClick={() => void viewCompactLabel(barcode)}>{t("inventory.barcodes.viewCompactLabel")}</Button>}{canPrintInventoryBarcode(permissionSet, item.isActive, barcode.isActive) && <Button variant="ghost" icon="print" disabled={Boolean(busyBarcodeId || downloadingBarcodeId)} onClick={() => void downloadCompactLabel(barcode)}>{t("inventory.barcodes.printCompactLabel")}</Button>}{canManage && barcode.isActive && !barcode.isPrimary && <Button variant="ghost" icon="check" disabled={Boolean(busyBarcodeId || downloadingBarcodeId)} onClick={() => void setPrimary(barcode)}>{t("inventory.barcodes.setPrimary")}</Button>}{canManage && barcode.isActive && <Button variant="ghost" icon="ban" disabled={Boolean(busyBarcodeId || downloadingBarcodeId)} onClick={() => void deactivate(barcode)}>{t("inventory.barcodes.deactivate")}</Button>}</div></td></tr>)}</tbody></table></div>}
    <Pagination {...meta} page={page} onChange={setPage} />
    {actionDialog}
  </Modal>;
}

function BarcodeCreateForm({ itemId, publicationIdentifier, canManage, onCancel, onCreated }: { itemId: string; publicationIdentifier: string | null; canManage: boolean; onCancel: () => void; onCreated: () => Promise<void> }) {
  const [symbology, setSymbology] = useState<InventoryBarcodeSymbology>("CODE_128");
  const [value, setValue] = useState("");
  const [isPrimary, setIsPrimary] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { let active = true; void api<BarcodeSettings>("/inventory-barcode-settings").then((settings) => { if (active) setSymbology(settings.defaultSymbology); }).catch(() => {}); return () => { active = false; }; }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage) return;
    setSaving(true);
    setError("");
    try {
      await api<InventoryItemBarcode>(`/inventory-items/${itemId}/barcodes`, {
        method: "POST",
        body: JSON.stringify({ symbology, value: value.trim(), isPrimary }),
      });
      await onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.barcodes.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <form className="barcode-create-form" onSubmit={submit}>
    <div className="barcode-create-copy"><strong>{t("inventory.barcodes.createTitle")}</strong><span>{t("inventory.barcodes.createDescription")}</span></div>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="form-grid">
      <label><span>{t("inventory.barcodes.symbology")}</span><select value={symbology} onChange={(event) => setSymbology(event.target.value as InventoryBarcodeSymbology)}>{inventoryBarcodeSymbologies.map((option) => <option key={option} value={option}>{t(`inventory.barcodes.symbologies.${option}`)}</option>)}</select></label>
      <label><span>{t("inventory.barcodes.value")}</span><input dir="ltr" inputMode="text" autoComplete="off" maxLength={255} value={value} onChange={(event) => setValue(event.target.value)} required /></label>
      {publicationIdentifier && <Button type="button" variant="secondary" onClick={() => setValue(publicationIdentifier)}>{t("inventory.barcodes.usePublicationIdentifier")}</Button>}
      <label className="checkbox-line"><input type="checkbox" checked={isPrimary} onChange={(event) => setIsPrimary(event.target.checked)} />{t("inventory.barcodes.makePrimary")}</label>
    </div>
    <div className="form-actions"><Button type="button" variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button><Button type="submit" disabled={saving || !value.trim()}>{saving ? t("common.saving") : t("inventory.barcodes.add")}</Button></div>
  </form>;
}

function CatalogToolbar({ createPolicy, search, status, searchLabel, createLabel, onSearch, onSubmit, onStatus, onCreate }: { createPolicy: PermissionPolicy; search: string; status: string; searchLabel: string; createLabel: string; onSearch: (value: string) => void; onSubmit: () => void; onStatus: (value: string) => void; onCreate: () => void }) {
  return <div className="toolbar treasury-filters inventory-catalog-toolbar"><SearchBox value={search} label={searchLabel} onChange={onSearch} onSubmit={onSubmit} /><select aria-label={t("inventory.status")} value={status} onChange={(event) => onStatus(event.target.value)}><option value="">{t("inventory.allStatuses")}</option><option value="true">{t("inventory.active")}</option><option value="false">{t("inventory.inactive")}</option></select><Can policy={createPolicy}><Button icon="plus" onClick={onCreate}>{createLabel}</Button></Can></div>;
}

function SearchBox({ value, label, onChange, onSubmit }: { value: string; label: string; onChange: (value: string) => void; onSubmit: () => void }) {
  return <form className="search-box" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}><Icon name="search" size={18} /><input aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} placeholder={label} /><button type="submit">{t("pages.accounts.026")}</button></form>;
}

function Status({ active }: { active: boolean }) {
  return <span className={`status-chip ${active ? "active" : "inactive"}`}>{active ? t("inventory.active") : t("inventory.inactive")}</span>;
}

function ErrorPanel({ error, retry }: { error: string; retry: () => Promise<void> }) {
  return <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void retry()}>{t("common.retry")}</Button></div>;
}

function listQuery(page: number, search: string, status: string) {
  return new URLSearchParams({ page: String(page), pageSize: "10", ...(search ? { search } : {}), ...(status ? { active: status } : {}) });
}

function WarehouseForm({ warehouse, onClose, onSaved }: { warehouse: Warehouse | null; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [nameAr, setNameAr] = useState(warehouse?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(warehouse?.nameEn ?? "");
  const [address, setAddress] = useState(warehouse?.address ?? "");
  const branches = useActiveBranches();
  const [branchId, setBranchId] = useState(warehouse?.branchId ?? "");
  const showBranch = branches.length > 1;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.manageWarehouses)) return;
    setSaving(true);
    setError("");
    try {
      await api(warehouse ? `/warehouses/${warehouse.id}` : "/warehouses", { method: warehouse ? "PATCH" : "POST", body: JSON.stringify({ ...(warehouse ? { version: warehouse.version } : {}), nameAr: nameAr.trim(), nameEn: nameEn.trim() || null, address: address.trim() || null, ...(showBranch && branchId ? { branchId } : {}) }) });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={warehouse ? t("inventory.editTitle") : t("inventory.create")} description={t("inventory.formDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid">{warehouse ? <label><span>{t("inventory.code")}</span><input dir="ltr" value={warehouse.code} readOnly /></label> : <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>}<label><span>{t("inventory.nameAr")}</span><input value={nameAr} onChange={(event) => setNameAr(event.target.value)} maxLength={160} required /></label><label><span>{t("inventory.nameEn")}</span><input dir="ltr" value={nameEn} onChange={(event) => setNameEn(event.target.value)} maxLength={160} /></label>{showBranch && <label className="full"><span>{t("branches.branch")}</span><select value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">{t("branches.headOfficeDefault")}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select></label>}<label className="full"><span>{t("inventory.address")}</span><textarea value={address} onChange={(event) => setAddress(event.target.value)} maxLength={300} rows={3} /></label></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}

function UnitForm({ unit, onClose, onSaved }: { unit: UnitOfMeasure | null; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [code, setCode] = useState(unit?.code ?? "");
  const [nameAr, setNameAr] = useState(unit?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(unit?.nameEn ?? "");
  const [decimalPlaces, setDecimalPlaces] = useState(unit?.decimalPlaces ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.manageCatalog)) return;
    setSaving(true);
    setError("");
    try {
      await api(unit ? `/units-of-measure/${unit.id}` : "/units-of-measure", { method: unit ? "PATCH" : "POST", body: JSON.stringify({ ...(unit ? { version: unit.version } : { code: code.trim() }), nameAr: nameAr.trim(), nameEn: nameEn.trim() || null, decimalPlaces }) });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("inventory.units.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={unit ? t("inventory.units.editTitle") : t("inventory.units.create")} description={t("inventory.units.formDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid"><label><span>{t("inventory.code")}</span><input dir="ltr" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} pattern="[A-Za-z][A-Za-z0-9_-]{0,19}" maxLength={20} readOnly={Boolean(unit)} required /></label><label><span>{t("inventory.nameAr")}</span><input value={nameAr} onChange={(event) => setNameAr(event.target.value)} maxLength={120} required /></label><label><span>{t("inventory.nameEn")}</span><input dir="ltr" value={nameEn} onChange={(event) => setNameEn(event.target.value)} maxLength={120} /></label><label><span>{t("inventory.units.decimals")}</span><select value={decimalPlaces} onChange={(event) => setDecimalPlaces(Number(event.target.value))}>{[0, 1, 2, 3, 4, 5, 6].map((value) => <option key={value} value={value}>{value}</option>)}</select></label></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}

function ItemForm({ item, units, onClose, onSaved }: { item: InventoryItem | null; units: UnitOfMeasure[]; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const choices = item && !units.some(({ id }) => id === item.unitOfMeasure.id) ? [item.unitOfMeasure, ...units] : units;
  const [unitOfMeasureId, setUnitOfMeasureId] = useState(item?.unitOfMeasure.id ?? units[0]?.id ?? "");
  const [nameAr, setNameAr] = useState(item?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(item?.nameEn ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [author, setAuthor] = useState(item?.author ?? "");
  const [publisher, setPublisher] = useState(item?.publisher ?? "");
  const [publicationYear, setPublicationYear] = useState(item?.publicationYear?.toString() ?? "");
  const [edition, setEdition] = useState(item?.edition ?? "");
  const [publicationIdentifier, setPublicationIdentifier] = useState(item?.publicationIdentifier ?? "");
  const [issueNumber, setIssueNumber] = useState(item?.issueNumber ?? "");
  const [periodicalYear, setPeriodicalYear] = useState(item?.periodicalYear ?? "");
  const [primaryBarcodeValue, setPrimaryBarcodeValue] = useState(item?.primaryBarcode?.value ?? "");
  const [primaryBarcodeSymbology, setPrimaryBarcodeSymbology] = useState<InventoryBarcodeSymbology>(item?.primaryBarcode?.symbology ?? "EAN_13");
  useEffect(() => { if (item) return; let active = true; void api<BarcodeSettings>("/inventory-barcode-settings").then((settings) => { if (active) setPrimaryBarcodeSymbology(settings.defaultSymbology); }).catch(() => {}); return () => { active = false; }; }, [item]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [pendingImage, setPendingImage] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [persistedItem, setPersistedItem] = useState(item);
  const expectedImageVersion = item?.image?.version ?? null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, inventoryPermissionPolicies.manageCatalog)) return;
    setSaving(true);
    setError("");
    let catalogSaved = false;
    try {
      const target = persistedItem;
      const saved = await api<InventoryItem>(target ? `/inventory-items/${target.id}` : "/inventory-items", { method: target ? "PATCH" : "POST", body: JSON.stringify({ ...(target ? { version: target.version, ...(unitOfMeasureId === target.unitOfMeasure.id ? {} : { unitOfMeasureId }) } : { unitOfMeasureId, primaryBarcodeValue: primaryBarcodeValue.trim() || null, primaryBarcodeSymbology }), nameAr: nameAr.trim(), nameEn: nameEn.trim() || null, description: description.trim() || null, author: author.trim() || null, publisher: publisher.trim() || null, publicationYear: publicationYear ? Number(publicationYear) : null, edition: edition.trim() || null, publicationIdentifier: publicationIdentifier.trim() || null, issueNumber: issueNumber.trim() || null, periodicalYear: periodicalYear.trim() || null }) });
      setPersistedItem(saved);
      catalogSaved = true;
      if (pendingImage) await api(`/inventory-items/${saved.id}/image`, { method: "PUT", headers: { "Content-Type": pendingImage.type, ...(expectedImageVersion ? { "If-Match": `"product-image-v${expectedImageVersion}"` } : { "If-None-Match": "*" }) }, body: pendingImage });
      if (removeImage && !pendingImage && expectedImageVersion) await api(`/inventory-items/${saved.id}/image`, { method: "DELETE", headers: { "If-Match": `"product-image-v${expectedImageVersion}"` } });
      onSaved();
    } catch (cause) {
      setError(catalogSaved ? t("inventory.items.imagePartialSaveError") : cause instanceof Error ? cause.message : t("inventory.items.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={item ? t("inventory.items.editTitle") : t("inventory.items.create")} description={t("inventory.items.formDescription")} onClose={onClose}><form className="document-form" onSubmit={submit}>{error && <div className="form-error" role="alert">{error}</div>}<div className="form-grid">{item ? <label><span>{t("inventory.code")}</span><input dir="ltr" value={item.code} readOnly /></label> : <div className="inline-notice neutral full">{t("common.autoGeneratedCode")}</div>}<label><span>{t("inventory.items.unit")}</span><select value={unitOfMeasureId} onChange={(event) => setUnitOfMeasureId(event.target.value)} required>{choices.map((unit) => <option key={unit.id} value={unit.id} disabled={!unit.isActive}>{unit.code} — {localizedReferenceName(unit)}</option>)}</select></label><label><span>{t("inventory.nameAr")}</span><input value={nameAr} onChange={(event) => setNameAr(event.target.value)} maxLength={200} required autoFocus /></label><label><span>{t("inventory.nameEn")}</span><input dir="ltr" value={nameEn} onChange={(event) => setNameEn(event.target.value)} maxLength={200} /></label><label><span>{t("inventory.items.author")}</span><input value={author} onChange={(event) => setAuthor(event.target.value)} maxLength={200} /></label><label><span>{t("inventory.items.publisher")}</span><input value={publisher} onChange={(event) => setPublisher(event.target.value)} maxLength={200} /></label><label><span>{t("inventory.items.publicationIdentifier")}</span><input dir="ltr" name="publication-identifier" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.querySelector<HTMLInputElement>('[name="issue-number"]')?.focus(); } }} value={publicationIdentifier} onChange={(event) => setPublicationIdentifier(event.target.value)} maxLength={40} /></label><label><span>{t("inventory.items.issueNumber")}</span><input dir="ltr" name="issue-number" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.querySelector<HTMLInputElement>('[name="periodical-year"]')?.focus(); } }} value={issueNumber} onChange={(event) => setIssueNumber(event.target.value)} maxLength={40} /></label><label><span>{t("inventory.items.periodicalYear")}</span><input name="periodical-year" value={periodicalYear} onChange={(event) => setPeriodicalYear(event.target.value)} maxLength={40} placeholder={t("inventory.items.periodicalYearHint")} /></label><label><span>{t("inventory.items.publicationYear")}</span><input dir="ltr" inputMode="numeric" type="number" min="1000" max="9999" value={publicationYear} onChange={(event) => setPublicationYear(event.target.value)} /></label><label><span>{t("inventory.items.edition")}</span><input value={edition} onChange={(event) => setEdition(event.target.value)} maxLength={120} /></label>{!item && <><label><span>{t("inventory.items.primaryBarcode")}</span><input dir="ltr" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.querySelector<HTMLTextAreaElement>("textarea")?.focus(); } }} value={primaryBarcodeValue} onChange={(event) => setPrimaryBarcodeValue(event.target.value.trim())} maxLength={255} placeholder={t("inventory.items.barcodeAutoHint")} /></label><label><span>{t("inventory.barcodes.symbology")}</span><select value={primaryBarcodeSymbology} onChange={(event) => setPrimaryBarcodeSymbology(event.target.value as InventoryBarcodeSymbology)}>{inventoryBarcodeSymbologies.map((option) => <option key={option} value={option}>{t(`inventory.barcodes.symbologies.${option}`)}</option>)}</select></label></>}<label className="full"><span>{t("inventory.items.description")}</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} rows={3} /></label><div className="full"><ProductImageField value={persistedItem?.image?.thumbnailUrl} onUpload={async (file) => { setPendingImage(file); setRemoveImage(false); }} onRemove={async () => { setPendingImage(null); setRemoveImage(true); }} disabled={saving} /></div></div><FormActions saving={saving} onClose={onClose} /></form></Modal>;
}

function ProductThumbnail({ src, alt }: { src?: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  useOnChange(src, () => setFailed(false));
  return <span className="product-thumbnail">{src && !failed ? <img src={src} alt={alt} width={48} height={48} loading="lazy" decoding="async" onError={() => setFailed(true)} /> : <span aria-hidden="true" />}</span>;
}

function FormActions({ saving, onClose }: { saving: boolean; onClose: () => void }) {
  return <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("inventory.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("inventory.saving") : t("inventory.save")}</Button></div>;
}
