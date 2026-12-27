import { useState } from "react";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import { localizedCopyFor, translate as t, useI18n } from "../i18n";
import { inventoryPermissionPolicies } from "../inventory-permission-policies";
import { PageHeader } from "../ui";
import { groupInventoryTabs, visibleInventorySections, type InventorySection, type InventoryTab } from "../page-section-navigation";
import "../inventory-tabs.css";
import { InventoryValuationReportPanel } from "../inventory-valuation-report/InventoryValuationReportPanel";
import { inventoryValuationReportCopy } from "../i18n/locales/inventory-valuation-report";
import { inventoryCountCopy } from "../i18n/locales/inventory-count";
import { ExternalStockPositionsPanel } from "../inventory-compliance-mvp/ExternalStockPositionsPanel";
import { InventoryCountPanel } from "../inventory-compliance-mvp/InventoryCountPanel";
import { BarcodeSettingsPanel } from "../BarcodeSettingsPanel";
import { FixedAssetsPanel } from "../fixed-assets/FixedAssetsPanel";
import { ReorderLevelsPanel } from "../inventory/ReorderLevelsPanel";
import { inventoryReorderLevelsCopy } from "../i18n/locales/inventory-reorder-levels";
import { fixedAssetsCopy } from "../i18n/locales/fixed-assets";
import { BinLocationsPanel } from "../inventory/BinLocationsPanel";
import { AbcReportPanel } from "../inventory/AbcReportPanel";
import { inventoryAbcReportCopy } from "../i18n/locales/inventory-abc-report";
import { inventoryBinLocationsCopy } from "../i18n/locales/inventory-bin-locations";
import { useOnChange } from "../use-on-change";
import type { Notice } from "./inventory-page-shared";
import { BalancesPanel } from "./BalancesPanel";
import { MovementsPanel } from "./MovementsPanel";
import { WarehousesPanel } from "./WarehousesPanel";
import { UnitsPanel } from "./UnitsPanel";
import { ItemsPanel } from "./ItemsPanel";

type Tab = InventoryTab;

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
