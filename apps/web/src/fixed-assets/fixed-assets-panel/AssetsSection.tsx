import { useEffect, useState } from "react";
import { useActionDialog } from "../../ActionDialog";
import { api, ApiError, downloadPdf } from "../../api";
import { branchLabel, useActiveBranches } from "../../BranchesPanel";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../../i18n";
import { FixedAssetImportModal } from "../FixedAssetImportModal";
import { useDepreciationCopy } from "../FixedAssetDepreciationSection";
import { FixedAssetDisposalForm, useDisposalCopy } from "../FixedAssetDisposalSection";
import { FixedAssetMaintenanceSection, useMaintenanceCopy } from "../FixedAssetMaintenanceSection";
import { FixedAssetMoveForm, FixedAssetMovementsSection, useMovementsCopy } from "../FixedAssetMovementsSection";
import { fixedAssetImportCopy } from "../../i18n/locales/fixed-asset-import";
import type { FixedAsset, FixedAssetCategory, ListResponse } from "../../types";
import { Button, EmptyState, Pagination, Spinner } from "../../ui";
import { AssetForm } from "./AssetForm";
import { activeStatuses, emptyMeta, fixedAssetLabelPath, referenceLabel } from "./fixed-assets-panel-shared";
import type { Copy, Notice, PageMeta } from "./fixed-assets-panel-shared";

export function AssetsSection({ copy, canManage, canPrint, canDispose, categories, notify }: { copy: Copy; canManage: boolean; canPrint: boolean; canDispose: boolean; categories: FixedAssetCategory[]; notify: Notice }) {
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
