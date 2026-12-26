import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api, downloadFile } from "../api";
import { allows } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, translate as t, useI18n } from "../i18n";
import { inventoryPermissionPolicies } from "../inventory-permission-policies";
import type { InventoryItem, InventoryMovement, InventoryMovementType, ListResponse, Warehouse } from "../types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "../ui";
import { inventoryCountCopy } from "../i18n/locales/inventory-count";
import { inventoryRequestKey } from "../inventory-compliance-mvp/inventory-client-id";
import { inventoryMovementsExportCopy } from "../i18n/locales/inventory-movements-export";
import { movementsExportQuery } from "../inventory/movements-export";
import { emptyMeta, ErrorPanel, FormActions, movementTypeLabel, movementTypes, quantityLabel, SearchBox, type Notice, type PageMeta } from "./inventory-page-shared";

export function MovementsPanel({ notify }: { notify: Notice }) {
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
