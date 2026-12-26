import { useEffect, useState } from "react";
import { api } from "../../api";
import { useAuthorization } from "../../authorization-context";
import { localizedCopyFor, useI18n } from "../../i18n";
import { fixedAssetCountsCopy } from "../../i18n/locales/fixed-asset-counts";
import { FixedAssetCountsSection } from "../FixedAssetCountsSection";
import { FixedAssetDepreciationSection, useDepreciationCopy } from "../FixedAssetDepreciationSection";
import { FixedAssetDisposalSection, fixedAssetDisposalAccess, useDisposalCopy } from "../FixedAssetDisposalSection";
import { FixedAssetRegisterReportSection, useRegisterReportCopy } from "../FixedAssetRegisterReportSection";
import { FixedAssetExpiriesSection, useExpiriesCopy } from "../FixedAssetExpiriesSection";
import { FixedAssetDepreciationForecastSection, useDepreciationForecastCopy } from "../FixedAssetDepreciationForecastSection";
import { FixedAssetAcquisitionSection, fixedAssetAcquisitionAccess, useAcquisitionCopy } from "../FixedAssetAcquisitionSection";
import type { FixedAssetCategory, ListResponse } from "../../types";
import { Button } from "../../ui";
import { AssetsSection } from "./AssetsSection";
import { CategoriesSection } from "./CategoriesSection";
import { fixedAssetAccess, useFixedAssetsCopy } from "./fixed-assets-panel-shared";
import type { Notice } from "./fixed-assets-panel-shared";

export function FixedAssetsPanel({ notify }: { notify: Notice }) {
  const copy = useFixedAssetsCopy();
  const { permissionSet } = useAuthorization();
  const { canView, canManage, canPrint } = fixedAssetAccess(permissionSet);
  const [view, setView] = useState<"assets" | "categories" | "counts" | "depreciation" | "disposals" | "purchases" | "registerReport" | "depreciationForecast" | "expiries">("assets");
  const acquisitionCopy = useAcquisitionCopy();
  const { canAcquire } = fixedAssetAcquisitionAccess(permissionSet);
  const depreciationCopy = useDepreciationCopy();
  const disposalCopy = useDisposalCopy();
  const registerReportCopy = useRegisterReportCopy();
  const expiriesCopy = useExpiriesCopy();
  const depreciationForecastCopy = useDepreciationForecastCopy();
  const { locale } = useI18n();
  const countsTab = localizedCopyFor(fixedAssetCountsCopy, locale, "ar").view;
  const [categories, setCategories] = useState<FixedAssetCategory[]>([]);
  const [categoriesKey, setCategoriesKey] = useState(0);

  useEffect(() => {
    if (!canView) return;
    let active = true;
    api<ListResponse<FixedAssetCategory>>("/fixed-asset-categories?page=1&pageSize=100")
      .then((result) => { if (active) setCategories(result.data); })
      .catch(() => { if (active) setCategories([]); });
    return () => { active = false; };
  }, [canView, categoriesKey]);

  if (!canView) return null;
  return <>
    <div className="subsection-heading"><div><h2>{copy.title}</h2><p>{copy.description}</p></div></div>
    <div className="toolbar">
      <Button variant={view === "assets" ? "primary" : "secondary"} onClick={() => setView("assets")}>{copy.assetsView}</Button>
      <Button variant={view === "categories" ? "primary" : "secondary"} onClick={() => setView("categories")}>{copy.categoriesView}</Button>
      <Button variant={view === "counts" ? "primary" : "secondary"} onClick={() => setView("counts")}>{countsTab}</Button>
      <Button variant={view === "depreciation" ? "primary" : "secondary"} onClick={() => setView("depreciation")}>{depreciationCopy.view}</Button>
      <Button variant={view === "disposals" ? "primary" : "secondary"} onClick={() => setView("disposals")}>{disposalCopy.view}</Button>
      <Button variant={view === "registerReport" ? "primary" : "secondary"} onClick={() => setView("registerReport")}>{registerReportCopy.view}</Button>
      <Button variant={view === "expiries" ? "primary" : "secondary"} onClick={() => setView("expiries")}>{expiriesCopy.view}</Button>
      <Button variant={view === "depreciationForecast" ? "primary" : "secondary"} onClick={() => setView("depreciationForecast")}>{depreciationForecastCopy.view}</Button>
      {canAcquire && <Button variant={view === "purchases" ? "primary" : "secondary"} onClick={() => setView("purchases")}>{acquisitionCopy.view}</Button>}
    </div>
    {view === "assets"
      ? <AssetsSection copy={copy} canManage={canManage} canPrint={canPrint} canDispose={fixedAssetDisposalAccess(permissionSet).canDispose} categories={categories} notify={notify} />
      : view === "counts"
        ? <FixedAssetCountsSection permissionSet={permissionSet} categories={categories} notify={notify} />
        : view === "depreciation"
          ? <FixedAssetDepreciationSection permissionSet={permissionSet} notify={notify} />
          : view === "disposals"
            ? <FixedAssetDisposalSection permissionSet={permissionSet} notify={notify} />
            : view === "registerReport"
              ? <FixedAssetRegisterReportSection categories={categories} notify={notify} />
            : view === "depreciationForecast"
              ? <FixedAssetDepreciationForecastSection categories={categories} notify={notify} />
            : view === "expiries"
              ? <FixedAssetExpiriesSection categories={categories} notify={notify} />
            : view === "purchases"
              ? <FixedAssetAcquisitionSection permissionSet={permissionSet} notify={notify} />
        : <CategoriesSection copy={copy} canManage={canManage} categories={categories} notify={notify} onChanged={() => setCategoriesKey((key) => key + 1)} />}
  </>;
}
