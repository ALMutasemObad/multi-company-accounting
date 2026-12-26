import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { ApiError, api, downloadFile, fetchFileBlob } from "../api";
import { useAuthorization } from "../authorization-context";
import {
  canManageInventoryItemBarcodes,
  canPrintInventoryBarcode,
  canViewInventoryBarcodes,
  inventoryBarcodeLabelFilename,
  inventoryCompactLabelFilename,
  inventoryBarcodeSymbologies,
} from "../barcode";
import { localizedReferenceName, translate as t } from "../i18n";
import type { InventoryBarcodeSymbology, InventoryItem, InventoryItemBarcode, ListResponse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import type { BarcodeSettings } from "../BarcodeSettingsPanel";
import { ErrorPanel, Status, type Notice, type PageMeta } from "./inventory-page-shared";

export function BarcodeManager({ item, notify, onClose }: { item: InventoryItem; notify: Notice; onClose: () => void }) {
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
