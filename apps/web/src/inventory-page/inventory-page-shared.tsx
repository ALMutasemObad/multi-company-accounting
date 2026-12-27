import type { PermissionPolicy } from "../authorization";
import { Can } from "../authorization-context";
import { activeIntlLocale, localizedReferenceName, secondaryReferenceName, translate as t } from "../i18n";
import type { InventoryMovementType } from "../types";
import { Button, Icon } from "../ui";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

export const emptyMeta: PageMeta = { page: 1, pageSize: 10, total: 0, totalPages: 0 };

// Primary name in the interface language, with the other language's name as a
// secondary line only when it adds information (see secondaryReferenceName).
export function ReferenceName({ value }: { value: { nameAr: string; nameEn?: string | null } }) {
  const secondary = secondaryReferenceName(value);
  return <><strong>{localizedReferenceName(value)}</strong>{secondary && <small dir={secondary.dir}>{secondary.name}</small>}</>;
}

export const movementTypes: InventoryMovementType[] = ["OPENING_BALANCE", "RECEIPT", "ISSUE", "TRANSFER", "ADJUSTMENT_IN", "ADJUSTMENT_OUT"];
export const movementTypeLabel = (value: InventoryMovementType) => t(`inventory.movements.types.${value}`);
export const quantityLabel = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });

export function CatalogToolbar({ createPolicy, search, status, searchLabel, createLabel, onSearch, onSubmit, onStatus, onCreate }: { createPolicy: PermissionPolicy; search: string; status: string; searchLabel: string; createLabel: string; onSearch: (value: string) => void; onSubmit: () => void; onStatus: (value: string) => void; onCreate: () => void }) {
  return <div className="toolbar treasury-filters inventory-catalog-toolbar"><SearchBox value={search} label={searchLabel} onChange={onSearch} onSubmit={onSubmit} /><select aria-label={t("inventory.status")} value={status} onChange={(event) => onStatus(event.target.value)}><option value="">{t("inventory.allStatuses")}</option><option value="true">{t("inventory.active")}</option><option value="false">{t("inventory.inactive")}</option></select><Can policy={createPolicy}><Button icon="plus" onClick={onCreate}>{createLabel}</Button></Can></div>;
}

export function SearchBox({ value, label, onChange, onSubmit }: { value: string; label: string; onChange: (value: string) => void; onSubmit: () => void }) {
  return <form className="search-box" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}><Icon name="search" size={18} /><input aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} placeholder={label} /><button type="submit">{t("pages.accounts.026")}</button></form>;
}

export function Status({ active }: { active: boolean }) {
  return <span className={`status-chip ${active ? "active" : "inactive"}`}>{active ? t("inventory.active") : t("inventory.inactive")}</span>;
}

export function ErrorPanel({ error, retry }: { error: string; retry: () => Promise<void> }) {
  return <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void retry()}>{t("common.retry")}</Button></div>;
}

export function listQuery(page: number, search: string, status: string) {
  return new URLSearchParams({ page: String(page), pageSize: "10", ...(search ? { search } : {}), ...(status ? { active: status } : {}) });
}

export function FormActions({ saving, onClose }: { saving: boolean; onClose: () => void }) {
  return <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("inventory.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("inventory.saving") : t("inventory.save")}</Button></div>;
}
