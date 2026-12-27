import { localizedCopyFor, useI18n } from "../../i18n";
import { fixedAssetCountsCopy } from "../../i18n/locales/fixed-asset-counts";
import type { FixedAssetCountLine, FixedAssetCountResult, FixedAssetCountStatus } from "../../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type CountCopy = ReturnType<typeof useCountCopy>;
export type PageMeta = { page: number; pageSize: number; total: number; totalPages: number };

export const results: FixedAssetCountResult[] = ["PENDING", "FOUND", "FOUND_ELSEWHERE", "MISSING", "UNREGISTERED"];
export const statuses: FixedAssetCountStatus[] = ["OPEN", "COMPLETED", "CANCELLED"];
export const resultTone: Record<FixedAssetCountResult, string> = {
  PENDING: "inactive", FOUND: "active", FOUND_ELSEWHERE: "pending", MISSING: "reversed", UNREGISTERED: "draft",
};

export function useCountCopy() {
  const { locale } = useI18n();
  return localizedCopyFor(fixedAssetCountsCopy, locale, "ar");
}

// ADR-038: who may count. Viewing needs the register's view permission.
export function fixedAssetCountAccess(permissionSet: ReadonlySet<string>) {
  const canView = permissionSet.has("fixed_assets.view");
  return {
    canView,
    canEnter: canView && permissionSet.has("fixed_asset_counts.enter"),
    canManage: canView && permissionSet.has("fixed_asset_counts.manage"),
  };
}

/** The scan a form sends: the scanned value trimmed, empty observations left out. */
export function fixedAssetScanPayload(values: { code: string; observedLocation: string; observedCustodian: string; note: string }) {
  const optional = (value: string) => value.trim() || undefined;
  const observedLocation = optional(values.observedLocation);
  const observedCustodian = optional(values.observedCustodian);
  const note = optional(values.note);
  return {
    code: values.code.trim(),
    ...(observedLocation ? { observedLocation } : {}),
    ...(observedCustodian ? { observedCustodian } : {}),
    ...(note ? { note } : {}),
  };
}

/** Lines shown for a result filter; "OUT_OF_SCOPE" shows cards scanned from outside the count. */
export function visibleCountLines(lines: FixedAssetCountLine[], filter: FixedAssetCountResult | "OUT_OF_SCOPE" | "") {
  if (!filter) return lines;
  if (filter === "OUT_OF_SCOPE") return lines.filter((line) => !line.inScope);
  return lines.filter((line) => line.result === filter);
}

export function fixedAssetCountReportPath(countId: string, format: "xlsx" | "pdf") {
  return `/fixed-asset-counts/${countId}/report.${format}`;
}

export const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, String(value)), template);
