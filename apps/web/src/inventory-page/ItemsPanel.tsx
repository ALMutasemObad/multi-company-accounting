import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { allows } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { barcodePermissionPolicies, canViewInventoryBarcodes, inventoryBarcodeSymbologies } from "../barcode";
import { localizedCopyFor, localizedReferenceName, translate as t, useI18n } from "../i18n";
import { inventoryPermissionPolicies } from "../inventory-permission-policies";
import { ItemSellingProfileWorkspace } from "../ItemSellingProfileWorkspace";
import { ProductImageField } from "../ProductImageField";
import { sellingWorkspace } from "../i18n/locales/selling-profile-workspace";
import type { InventoryBarcodeSymbology, InventoryItem, ListResponse, UnitOfMeasure } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import type { BarcodeSettings } from "../BarcodeSettingsPanel";
import { CatalogImportModal } from "../CatalogImportModal";
import { useOnChange } from "../use-on-change";
import { emptyMeta, ErrorPanel, FormActions, listQuery, ReferenceName, SearchBox, Status, type Notice, type PageMeta } from "./inventory-page-shared";
import { BarcodeManager } from "./BarcodeManager";

export function ItemsPanel({ notify }: { notify: Notice }) {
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
