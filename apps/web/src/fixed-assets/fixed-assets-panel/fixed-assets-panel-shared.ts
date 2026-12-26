import { localizedCopyFor, localizedReferenceName, useI18n } from "../../i18n";
import { fixedAssetsCopy } from "../../i18n/locales/fixed-assets";
import { moneyText } from "../money";
import type { FixedAssetReference } from "../../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type Copy = ReturnType<typeof useFixedAssetsCopy>;
export type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

export const activeStatuses = ["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"] as const;
export const emptyMeta: PageMeta = { page: 1, pageSize: 25, total: 0, totalPages: 0 };

export function useFixedAssetsCopy() {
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

export const referenceLabel = (reference: FixedAssetReference | null, copy: Copy) => reference ? `${reference.code} — ${localizedReferenceName(reference)}` : copy.noAccount;
