import { type FormEvent, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api, ApiError, downloadPdf } from "../api";
import { useAuthorization } from "../authorization-context";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { fixedAssetsCopy } from "../i18n/locales/fixed-assets";
import { fixedAssetCountsCopy } from "../i18n/locales/fixed-asset-counts";
import { FixedAssetCountsSection } from "./FixedAssetCountsSection";
import { FixedAssetImportModal } from "./FixedAssetImportModal";
import { FixedAssetDepreciationSection, useDepreciationCopy } from "./FixedAssetDepreciationSection";
import { FixedAssetDisposalForm, FixedAssetDisposalSection, fixedAssetDisposalAccess, useDisposalCopy } from "./FixedAssetDisposalSection";
import { FixedAssetRegisterReportSection, useRegisterReportCopy } from "./FixedAssetRegisterReportSection";
import { FixedAssetExpiriesSection, useExpiriesCopy } from "./FixedAssetExpiriesSection";
import { FixedAssetDepreciationForecastSection, useDepreciationForecastCopy } from "./FixedAssetDepreciationForecastSection";
import { FixedAssetMaintenanceSection, useMaintenanceCopy } from "./FixedAssetMaintenanceSection";
import { FixedAssetMoveForm, FixedAssetMovementsSection, useMovementsCopy } from "./FixedAssetMovementsSection";
import { FixedAssetAcquisitionSection, fixedAssetAcquisitionAccess, useAcquisitionCopy } from "./FixedAssetAcquisitionSection";
import { moneyText } from "./money";

export { moneyText };
import { fixedAssetImportCopy } from "../i18n/locales/fixed-asset-import";
import type { Account, FixedAsset, FixedAssetCategory, FixedAssetDepreciationSummary, FixedAssetReference, FixedAssetStatus, ListResponse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type Copy = ReturnType<typeof useFixedAssetsCopy>;
type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

const activeStatuses = ["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"] as const;
const emptyMeta: PageMeta = { page: 1, pageSize: 25, total: 0, totalPages: 0 };

function useFixedAssetsCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetsCopy, locale, "ar");
}

// ADR-037: who may see and change the register.
export function fixedAssetAccess(permissionSet: ReadonlySet<string>) {
  const canView = permissionSet.has("fixed_assets.view");
  return {
    canView,
    canManage: canView && permissionSet.has("fixed_assets.manage"),
    // ADR-039: printing labels is its own permission.
    canPrint: canView && permissionSet.has("fixed_assets.print"),
  };
}

/** ADR-039: the labels PDF for the list's filters, or for the given cards. Voided cards never get labels. */
export function fixedAssetLabelPath(filters: { search?: string; branchId?: string; categoryId?: string; status?: string; assetIds?: readonly string[] }) {
  const query = new URLSearchParams();
  if (filters.assetIds?.length) query.set("assetIds", filters.assetIds.join(","));
  if (filters.search?.trim()) query.set("search", filters.search.trim());
  if (filters.branchId) query.set("branchId", filters.branchId);
  if (filters.categoryId) query.set("categoryId", filters.categoryId);
  if (filters.status && filters.status !== "VOIDED") query.set("status", filters.status);
  const text = query.toString();
  return `/fixed-asset-labels.pdf${text ? `?${text}` : ""}`;
}

/** The asset card values a form sends; empty optional text becomes null. */
export function fixedAssetPayload(values: {
  categoryId: string; branchId: string; nameAr: string; nameEn: string; description: string; serialNumber: string;
  acquisitionDate: string; acquisitionCost: string; location: string; custodianName: string;
  depreciationStartDate?: string; usefulLifeMonths?: string; residualValue?: string; openingAccumulatedDepreciation?: string;
  warrantyEndDate?: string; insurerName?: string; insurancePolicyNumber?: string; insuranceEndDate?: string;
}) {
  const optional = (value: string) => value.trim() || null;
  // ADR-046: empty depreciation figures fall back to the acquisition date, the
  // category's life and zero.
  const life = values.usefulLifeMonths?.trim();
  return {
    categoryId: values.categoryId,
    ...(values.branchId ? { branchId: values.branchId } : {}),
    nameAr: values.nameAr.trim(),
    nameEn: optional(values.nameEn),
    description: optional(values.description),
    serialNumber: optional(values.serialNumber),
    acquisitionDate: values.acquisitionDate,
    acquisitionCost: moneyText(values.acquisitionCost),
    location: optional(values.location),
    custodianName: optional(values.custodianName),
    ...(values.depreciationStartDate === undefined ? {} : { depreciationStartDate: optional(values.depreciationStartDate) }),
    ...(life === undefined ? {} : { usefulLifeMonths: life ? Number(life) : null }),
    ...(values.residualValue === undefined ? {} : { residualValue: moneyText(values.residualValue || "0") }),
    ...(values.openingAccumulatedDepreciation === undefined
      ? {}
      : { openingAccumulatedDepreciation: moneyText(values.openingAccumulatedDepreciation || "0") }),
    // ADR-103: empty cover fields mean no warranty or policy on the card.
    ...(values.warrantyEndDate === undefined ? {} : { warrantyEndDate: optional(values.warrantyEndDate) }),
    ...(values.insurerName === undefined ? {} : { insurerName: optional(values.insurerName) }),
    ...(values.insurancePolicyNumber === undefined ? {} : { insurancePolicyNumber: optional(values.insurancePolicyNumber) }),
    ...(values.insuranceEndDate === undefined ? {} : { insuranceEndDate: optional(values.insuranceEndDate) }),
  };
}

const referenceLabel = (reference: FixedAssetReference | null, copy: Copy) => reference ? `${reference.code} — ${localizedReferenceName(reference)}` : copy.noAccount;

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

function AssetsSection({ copy, canManage, canPrint, canDispose, categories, notify }: { copy: Copy; canManage: boolean; canPrint: boolean; canDispose: boolean; categories: FixedAssetCategory[]; notify: Notice }) {
  const branches = useActiveBranches();
  const [rows, setRows] = useState<FixedAsset[]>([]);
  const [meta, setMeta] = useState<PageMeta>(emptyMeta);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<FixedAsset | "new" | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [importing, setImporting] = useState(false);
  const [disposing, setDisposing] = useState<FixedAsset | null>(null);
  const [maintenanceAsset, setMaintenanceAsset] = useState<FixedAsset | null>(null);
  const maintenanceCopy = useMaintenanceCopy();
  const [moving, setMoving] = useState<FixedAsset | null>(null);
  const [historyAsset, setHistoryAsset] = useState<FixedAsset | null>(null);
  const movementsCopy = useMovementsCopy();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { locale, t } = useI18n();
  const importCopy = localizedCopyFor(fixedAssetImportCopy, locale, "ar");
  const depreciationCopy = useDepreciationCopy();
  const disposalCopy = useDisposalCopy();

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), pageSize: String(emptyMeta.pageSize) });
    if (search.trim()) query.set("search", search.trim());
    if (branchId) query.set("branchId", branchId);
    if (categoryId) query.set("categoryId", categoryId);
    if (status) query.set("status", status);
    api<ListResponse<FixedAsset>>(`/fixed-assets?${query}`)
      .then((result) => { if (active) { setRows(result.data); setMeta(result.meta); setError(""); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : copy.loadError); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [branchId, categoryId, copy.loadError, page, reloadKey, search, status]);

  const reload = () => { setLoading(true); setReloadKey((key) => key + 1); };
  const filter = (apply: () => void) => { apply(); setPage(1); setLoading(true); };
  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  async function voidCard(asset: FixedAsset) {
    const answer = await askAction({
      title: t("peopleAdminAction.assetVoid.title", { value1: asset.code }),
      message: t("peopleAdminAction.assetVoid.message"),
      confirmLabel: t("peopleAdminAction.assetVoid.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/fixed-assets/${asset.id}/void`, { method: "POST", body: JSON.stringify({ version: asset.version, reason: reason.trim() }) });
      notify(copy.assetVoided);
      reload();
    } catch (cause) {
      notify(cause instanceof ApiError && cause.reason === "DEPRECIATION_POSTED" ? depreciationCopy.DEPRECIATION_POSTED
        : cause instanceof Error ? cause.message : copy.saveError, "error");
    }
  }

  const [printing, setPrinting] = useState(false);
  async function printLabels(assetIds?: readonly string[]) {
    setPrinting(true);
    try {
      await downloadPdf(fixedAssetLabelPath({ search, branchId, categoryId, status, ...(assetIds ? { assetIds } : {}) }));
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : undefined;
      notify(code === "TOO_MANY_LABELS" ? copy.tooManyLabels
        : code === "NO_LABELS" ? copy.noLabels
          : code === "LABEL_TOO_WIDE" ? copy.labelTooWide
            : cause instanceof Error ? cause.message : copy.labelsError, "error");
    } finally {
      setPrinting(false);
    }
  }

  return <>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <input aria-label={copy.search} placeholder={copy.search} value={search} onChange={(event) => filter(() => setSearch(event.target.value))} />
      {branches.length > 1 && <select aria-label={copy.branch} value={branchId} onChange={(event) => filter(() => setBranchId(event.target.value))}><option value="">{copy.allBranches}</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select>}
      <select aria-label={copy.category} value={categoryId} onChange={(event) => filter(() => setCategoryId(event.target.value))}><option value="">{copy.allCategories}</option>{categories.map((category) => <option key={category.id} value={category.id}>{referenceLabel(category, copy)}</option>)}</select>
      <select aria-label={copy.status} value={status} onChange={(event) => filter(() => setStatus(event.target.value))}><option value="">{copy.allStatuses}</option>{[...activeStatuses, "VOIDED" as const, "DISPOSED" as const].map((value) => <option key={value} value={value}>{copy[value]}</option>)}</select>
      {canManage && <Button icon="plus" onClick={() => setForm("new")} disabled={!categories.some((category) => category.isActive)}>{copy.createAsset}</Button>}
      {canManage && <Button variant="secondary" icon="arrowUp" title={importCopy.openHint} onClick={() => setImporting(true)} disabled={!categories.some((category) => category.isActive)}>{importCopy.open}</Button>}
      {canPrint && <Button variant="secondary" icon="print" title={copy.printLabelsHint} onClick={() => void printLabels()} disabled={printing || !meta.total || status === "VOIDED"}>{copy.printLabels}</Button>}
    </div>
    {canManage && !categories.length && <div className="inline-notice neutral">{copy.needCategory}</div>}
    {error ? <div className="form-error" role="alert">{error}</div> : loading ? <Spinner label={copy.loading} /> : !rows.length ? <EmptyState title={copy.emptyAssets} description={copy.description} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
      <table className="data-table">
        <thead><tr><th>{copy.code}</th><th>{copy.name}</th><th>{copy.category}</th><th>{copy.branch}</th><th>{copy.location}</th><th>{copy.custodian}</th><th>{copy.acquisitionCost}</th><th>{copy.status}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{rows.map((asset) => <tr key={asset.id}>
          <td><strong dir="ltr">{asset.code}</strong>{asset.serialNumber && <small dir="ltr">{asset.serialNumber}</small>}</td>
          <td><strong>{localizedReferenceName(asset)}</strong><small dir="ltr">{asset.acquisitionDate}</small>{(asset.warrantyEndDate || asset.insuranceEndDate) && <small>{[asset.warrantyEndDate ? `${copy.warrantyUntil} ${asset.warrantyEndDate}` : "", asset.insuranceEndDate ? `${copy.insuranceUntil} ${asset.insuranceEndDate}` : ""].filter(Boolean).join(" · ")}</small>}</td>
          <td>{localizedReferenceName(asset.category)}</td>
          <td>{localizedReferenceName(asset.branch)}</td>
          <td>{asset.location || "—"}</td>
          <td>{asset.custodianName || "—"}</td>
          <td dir="ltr">{money(asset.acquisitionCost)}</td>
          <td><span className={`status-chip ${asset.status === "VOIDED" || asset.status === "DISPOSED" ? "inactive" : "active"}`}>{copy[asset.status]}</span>{asset.voidReason && <small>{asset.voidReason}</small>}</td>
          <td><div className="inline-actions">
            <Button variant="ghost" icon="settings" onClick={() => setMaintenanceAsset(asset)}>{maintenanceCopy.view}</Button>
            <Button variant="ghost" icon="history" onClick={() => setHistoryAsset(asset)}>{movementsCopy.view}</Button>
            {(canManage || canPrint || canDispose) && asset.status !== "VOIDED" && asset.status !== "DISPOSED" && <>
            {canManage && <Button variant="ghost" icon="edit" onClick={() => setForm(asset)}>{copy.edit}</Button>}
            {canManage && <Button variant="ghost" icon="location" onClick={() => setMoving(asset)}>{movementsCopy.move}</Button>}
            {canPrint && <Button variant="ghost" icon="print" disabled={printing} onClick={() => void printLabels([asset.id])}>{copy.printLabel}</Button>}
            {canDispose && <Button variant="ghost" icon="trash" onClick={() => setDisposing(asset)}>{disposalCopy.dispose}</Button>}
            {canManage && <Button variant="ghost" icon="ban" onClick={() => void voidCard(asset)}>{copy.void}</Button>}
            </>}
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>}
    <Pagination {...meta} page={page} onChange={(next) => { setPage(next); setLoading(true); }} />
    {maintenanceAsset && <FixedAssetMaintenanceSection key={`maintenance-${maintenanceAsset.id}-${reloadKey}`}
      asset={rows.find((row) => row.id === maintenanceAsset.id) ?? maintenanceAsset}
      canManage={canManage} notify={notify} onChanged={reload} />}
    {historyAsset && <FixedAssetMovementsSection key={`movements-${historyAsset.id}-${reloadKey}`} asset={historyAsset} reloadKey={reloadKey} />}
    {form && canManage && <AssetForm copy={copy} asset={form === "new" ? null : form} categories={categories} branches={branches}
      onClose={() => setForm(null)} onSaved={() => { const created = form === "new"; setForm(null); notify(created ? copy.assetCreated : copy.assetUpdated); reload(); }} />}
    {moving && canManage && <FixedAssetMoveForm asset={moving} onClose={() => setMoving(null)}
      onSaved={(message) => { setHistoryAsset(moving); setMoving(null); notify(message); reload(); }} />}
    {disposing && canDispose && <FixedAssetDisposalForm asset={disposing} onClose={() => setDisposing(null)}
      onSaved={(message) => { setDisposing(null); notify(message); reload(); }} />}
    {importing && canManage && <FixedAssetImportModal categories={categories} onClose={() => setImporting(false)}
      onImported={(message) => { setImporting(false); notify(message); reload(); }} />}
    {actionDialog}
  </>;
}

function AssetForm({ copy, asset, categories, branches, onClose, onSaved }: {
  copy: Copy; asset: FixedAsset | null; categories: FixedAssetCategory[]; branches: ReturnType<typeof useActiveBranches>; onClose: () => void; onSaved: () => void;
}) {
  const [values, setValues] = useState({
    categoryId: asset?.category.id ?? categories.find((category) => category.isActive)?.id ?? "",
    branchId: asset?.branch.id ?? "",
    nameAr: asset?.nameAr ?? "", nameEn: asset?.nameEn ?? "", description: asset?.description ?? "", serialNumber: asset?.serialNumber ?? "",
    acquisitionDate: asset?.acquisitionDate ?? "", acquisitionCost: asset?.acquisitionCost ?? "", location: asset?.location ?? "", custodianName: asset?.custodianName ?? "",
    depreciationStartDate: asset?.depreciationStartDate ?? "", usefulLifeMonths: asset?.usefulLifeMonths?.toString() ?? "",
    residualValue: asset?.residualValue ?? "", openingAccumulatedDepreciation: asset?.openingAccumulatedDepreciation ?? "",
    warrantyEndDate: asset?.warrantyEndDate ?? "", insurerName: asset?.insurerName ?? "",
    insurancePolicyNumber: asset?.insurancePolicyNumber ?? "", insuranceEndDate: asset?.insuranceEndDate ?? "",
  });
  const depreciationCopy = useDepreciationCopy();
  const movementsCopy = useMovementsCopy();
  const [summary, setSummary] = useState<FixedAssetDepreciationSummary | null>(null);
  useEffect(() => {
    if (!asset) return;
    let active = true;
    api<FixedAssetDepreciationSummary>(`/fixed-assets/${asset.id}/depreciation`)
      .then((value) => { if (active) setSummary(value); })
      .catch(() => { if (active) setSummary(null); });
    return () => { active = false; };
  }, [asset]);
  const [status, setStatus] = useState<Exclude<FixedAssetStatus, "VOIDED">>(asset && asset.status !== "VOIDED" ? asset.status : "IN_USE");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const body = fixedAssetPayload(values);
      // ADR-064: branch, location and custodian move only through a recorded movement.
      const { branchId: _branchId, location: _location, custodianName: _custodianName, ...updateBody } = body;
      await api(asset ? `/fixed-assets/${asset.id}` : "/fixed-assets", {
        method: asset ? "PATCH" : "POST",
        body: JSON.stringify(asset ? { ...updateBody, version: asset.version, status } : body),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "INVALID_DEPRECIATION_VALUES" ? depreciationCopy.INVALID_DEPRECIATION_VALUES
        : cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  const choosable = categories.filter((category) => category.isActive || category.id === values.categoryId);
  return <Modal title={asset ? copy.editAssetTitle : copy.createAsset} description={copy.assetFormDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.category}</span><select value={values.categoryId} onChange={set("categoryId")} required>{choosable.map((category) => <option key={category.id} value={category.id}>{referenceLabel(category, copy)}</option>)}</select></label>
        {branches.length > 0 && <label><span>{copy.branch}</span><select value={values.branchId} onChange={set("branchId")} disabled={Boolean(asset)}>{!asset && <option value="">{branchLabel(branches.find((branch) => branch.isHeadOffice) ?? branches[0]!)}</option>}{asset && !branches.some((branch) => branch.id === asset.branch.id) && <option value={asset.branch.id}>{branchLabel({ ...asset.branch, isHeadOffice: false })}</option>}{branches.filter((branch) => asset || !branch.isHeadOffice).map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select></label>}
        <label><span>{copy.nameAr}</span><input value={values.nameAr} onChange={set("nameAr")} maxLength={200} required /></label>
        <label><span>{copy.nameEn}</span><input dir="ltr" value={values.nameEn} onChange={set("nameEn")} maxLength={200} /></label>
        <label><span>{copy.serialNumber}</span><input dir="ltr" value={values.serialNumber} onChange={set("serialNumber")} maxLength={120} /></label>
        <label><span>{copy.acquisitionDate}</span><input type="date" dir="ltr" value={values.acquisitionDate} onChange={set("acquisitionDate")} required /></label>
        <label><span>{copy.acquisitionCost}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.acquisitionCost} onChange={set("acquisitionCost")} required /></label>
        {asset && <label><span>{copy.status}</span><select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>{activeStatuses.map((value) => <option key={value} value={value}>{copy[value]}</option>)}</select></label>}
        <label><span>{copy.location}</span><input value={values.location} onChange={set("location")} maxLength={200} readOnly={Boolean(asset)} /></label>
        <label><span>{copy.custodian}</span><input value={values.custodianName} onChange={set("custodianName")} maxLength={160} readOnly={Boolean(asset)} /></label>
        {asset && <div className="inline-notice neutral full">{movementsCopy.editHint}</div>}
        <label className="full"><span>{copy.descriptionField}</span><textarea value={values.description} onChange={set("description")} maxLength={500} rows={2} /></label>
      </div>
      <fieldset className="form-grid">
        <legend>{depreciationCopy.sectionTitle}</legend>
        <label><span>{depreciationCopy.depreciationStartDate}</span><input type="date" dir="ltr" value={values.depreciationStartDate} onChange={set("depreciationStartDate")} placeholder={depreciationCopy.depreciationStartHint} /><small>{depreciationCopy.depreciationStartHint}</small></label>
        <label><span>{depreciationCopy.usefulLifeOverride}</span><input dir="ltr" inputMode="numeric" pattern="[1-9][0-9]{0,3}" value={values.usefulLifeMonths} onChange={set("usefulLifeMonths")} /><small>{depreciationCopy.usefulLifeHint}</small></label>
        <label><span>{depreciationCopy.residualValue}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.residualValue} onChange={set("residualValue")} /></label>
        <label><span>{depreciationCopy.openingAccumulated}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.openingAccumulatedDepreciation} onChange={set("openingAccumulatedDepreciation")} /><small>{depreciationCopy.openingAccumulatedHint}</small></label>
        {summary && <p className="full">{depreciationCopy.accumulatedDepreciation}: <span dir="ltr">{summary.accumulatedDepreciation}</span> · {depreciationCopy.netBookValue}: <span dir="ltr">{summary.netBookValue}</span></p>}
      </fieldset>
      <fieldset className="form-grid">
        <legend>{copy.coverSection}</legend>
        <label><span>{copy.warrantyEndDate}</span><input type="date" dir="ltr" value={values.warrantyEndDate} onChange={set("warrantyEndDate")} /></label>
        <label><span>{copy.insurerName}</span><input value={values.insurerName} onChange={set("insurerName")} maxLength={160} /></label>
        <label><span>{copy.insurancePolicyNumber}</span><input dir="ltr" value={values.insurancePolicyNumber} onChange={set("insurancePolicyNumber")} maxLength={80} /></label>
        <label><span>{copy.insuranceEndDate}</span><input type="date" dir="ltr" value={values.insuranceEndDate} onChange={set("insuranceEndDate")} /></label>
      </fieldset>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}

function CategoriesSection({ copy, canManage, categories, notify, onChanged }: { copy: Copy; canManage: boolean; categories: FixedAssetCategory[]; notify: Notice; onChanged: () => void }) {
  const [form, setForm] = useState<FixedAssetCategory | "new" | null>(null);
  return <>
    {canManage && <div className="toolbar"><Button icon="plus" onClick={() => setForm("new")}>{copy.createCategory}</Button></div>}
    {!categories.length ? <EmptyState title={copy.emptyCategories} description={copy.needCategory} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.categoriesView}>
      <table className="data-table">
        <thead><tr><th>{copy.code}</th><th>{copy.name}</th><th>{copy.assetAccount}</th><th>{copy.accumulatedAccount}</th><th>{copy.expenseAccount}</th><th>{copy.usefulLife}</th><th>{copy.status}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{categories.map((category) => <tr key={category.id}>
          <td><strong dir="ltr">{category.code}</strong></td>
          <td><strong>{localizedReferenceName(category)}</strong></td>
          <td>{referenceLabel(category.assetAccount, copy)}</td>
          <td>{referenceLabel(category.accumulatedDepreciationAccount, copy)}</td>
          <td>{referenceLabel(category.depreciationExpenseAccount, copy)}</td>
          <td dir="ltr">{category.usefulLifeMonths ?? "—"}</td>
          <td><span className={`status-chip ${category.isActive ? "active" : "inactive"}`}>{category.isActive ? copy.active : copy.inactive}</span></td>
          <td>{canManage && <Button variant="ghost" icon="edit" onClick={() => setForm(category)}>{copy.edit}</Button>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {form && canManage && <CategoryForm copy={copy} category={form === "new" ? null : form} onClose={() => setForm(null)}
      onSaved={() => { const created = form === "new"; setForm(null); notify(created ? copy.categoryCreated : copy.categoryUpdated); onChanged(); }} />}
  </>;
}

function CategoryForm({ copy, category, onClose, onSaved }: { copy: Copy; category: FixedAssetCategory | null; onClose: () => void; onSaved: () => void }) {
  const [assetAccounts, setAssetAccounts] = useState<Account[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<Account[]>([]);
  const [values, setValues] = useState({
    nameAr: category?.nameAr ?? "", nameEn: category?.nameEn ?? "",
    assetAccountId: category?.assetAccount.id ?? "",
    accumulatedDepreciationAccountId: category?.accumulatedDepreciationAccount?.id ?? "",
    depreciationExpenseAccountId: category?.depreciationExpenseAccount?.id ?? "",
    usefulLifeMonths: category?.usefulLifeMonths?.toString() ?? "",
  });
  const [isActive, setIsActive] = useState(category?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  useEffect(() => {
    let active = true;
    const accounts = (classes: string) => api<ListResponse<Account>>(`/accounts?page=1&pageSize=100&active=true&allowsPosting=true&accountClasses=${classes}`);
    Promise.all([accounts("ASSET"), accounts("EXPENSE")])
      .then(([assets, expenses]) => { if (active) { setAssetAccounts(assets.data); setExpenseAccounts(expenses.data); } })
      .catch(() => { if (active) setError(copy.loadError); });
    return () => { active = false; };
  }, [copy.loadError]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const optional = (value: string) => value || null;
    const body = {
      nameAr: values.nameAr.trim(),
      nameEn: values.nameEn.trim() || null,
      assetAccountId: values.assetAccountId,
      accumulatedDepreciationAccountId: optional(values.accumulatedDepreciationAccountId),
      depreciationExpenseAccountId: optional(values.depreciationExpenseAccountId),
      usefulLifeMonths: values.usefulLifeMonths ? Number(values.usefulLifeMonths) : null,
    };
    try {
      await api(category ? `/fixed-asset-categories/${category.id}` : "/fixed-asset-categories", {
        method: category ? "PATCH" : "POST",
        body: JSON.stringify(category ? { ...body, version: category.version, isActive } : body),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  const accountOptions = (accounts: Account[], current: FixedAssetReference | null | undefined) => {
    const listed = accounts.some((account) => account.id === current?.id);
    return <>{current && !listed && <option value={current.id}>{referenceLabel(current, copy)}</option>}{accounts.map((account) => <option key={account.id} value={account.id}>{account.code} — {localizedReferenceName(account)}</option>)}</>;
  };
  return <Modal title={category ? copy.editCategoryTitle : copy.createCategory} description={copy.categoryFormDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        {category ? <label><span>{copy.code}</span><input dir="ltr" value={category.code} readOnly /></label> : null}
        <label><span>{copy.nameAr}</span><input value={values.nameAr} onChange={set("nameAr")} maxLength={160} required /></label>
        <label><span>{copy.nameEn}</span><input dir="ltr" value={values.nameEn} onChange={set("nameEn")} maxLength={160} /></label>
        <label><span>{copy.assetAccount}</span><select value={values.assetAccountId} onChange={set("assetAccountId")} required><option value="" disabled>—</option>{accountOptions(assetAccounts, category?.assetAccount)}</select></label>
        <label><span>{copy.accumulatedAccount}</span><select value={values.accumulatedDepreciationAccountId} onChange={set("accumulatedDepreciationAccountId")}><option value="">{copy.noAccount}</option>{accountOptions(assetAccounts, category?.accumulatedDepreciationAccount)}</select></label>
        <label><span>{copy.expenseAccount}</span><select value={values.depreciationExpenseAccountId} onChange={set("depreciationExpenseAccountId")}><option value="">{copy.noAccount}</option>{accountOptions(expenseAccounts, category?.depreciationExpenseAccount)}</select></label>
        <label><span>{copy.usefulLife}</span><input type="number" dir="ltr" min={1} max={1200} value={values.usefulLifeMonths} onChange={set("usefulLifeMonths")} /></label>
        {category && <label className="check-field"><input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} /><span>{copy.categoryActive}</span></label>}
        <div className="inline-notice neutral full">{copy.accountsHint} {category ? copy.categoryLocked : ""}</div>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}
