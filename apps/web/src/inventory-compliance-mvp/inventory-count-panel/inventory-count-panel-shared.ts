import { activeIntlLocale } from "../../i18n";
import { inventoryCountCopy } from "../../i18n/locales/inventory-count";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type CountStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "SETTLED";
export type CountSession = {
  id: string; warehouseId: string; countDate: string; snapshotAt: string; status: CountStatus; version: number;
  scope?: { location: string | null; shelf: string | null } | null;
  cutoff: { receipt: { id: string; number: string } | null; issue: { id: string; number: string } | null };
  approvedByName: string | null;
  settlement: { date: string; settledAt: string; surplusMovementId: string | null; shortageMovementId: string | null } | null;
  varianceApproval?: { valueBase: string; pending: boolean } | null;
};
export type VarianceApprovalState = {
  sessionId: string; thresholdBase: string | null; varianceValueBase: string; approvalRequired: boolean;
  pending: boolean; approvedThroughEngine: boolean; approvedVarianceValueBase: string | null;
};
export type CountSettings = { varianceApprovalThresholdBase: string | null; recountVarianceQuantity?: string | null; version: number; updatedAt: string | null };
export type CountLine = {
  id: string; inventoryItemId: string; code: string; barcode: string | null; title: string; unitCode: string; location: string | null; shelf: string | null;
  bookQuantity: string; bookUnitCostBase: string; countedQuantity: string | null; varianceQuantity: string | null; varianceReason: string | null; version: number;
  recountRequired?: boolean; recountPending?: boolean; recountQuantity?: string | null; recountByName?: string | null; recountAt?: string | null;
};
export type Summary = { total: number; counted: number; remaining: number; surplus: number; shortage: number; conflicts: number; countedCopies: string; recountPending?: number };
export type RecountResult = { lineId: string; matches: boolean };
export type DailyActivity = { day: string; countedCopies: string; countedTitles: number };
export type CountEntry = { id: string; lineId: string; code: string; title: string; publicationIdentifier: string | null; barcode: string | null; quantity: string; locationReference: string | null; note: string | null; entryKind: string; counterName: string; createdAt: string; reversedAt: string | null; reversalReason: string | null; canReverse: boolean };
export type CountLookupItem = {
  id: string; nameAr: string; code: string; barcode: string | null; unitCode: string;
  author: string | null; publisher: string | null; publicationIdentifier: string | null;
  issueNumber: string | null; periodicalYear: string | null; publicationYear: number | null;
  countedQuantity: string | null;
};
export type CountLookupResult = { data: CountLookupItem[]; total: number; page: number };
export type VarianceReasonCode = "" | "DAMAGED" | "MISSING" | "MISPLACED" | "BOOK_ERROR" | "UNRECORDED_RECEIPT" | "UNRECORDED_ISSUE" | "DUPLICATE_COUNT" | "OTHER";
export type Draft = { quantity: string; reasonCode: VarianceReasonCode; reasonDetails: string; version: number };
export type InventoryCountLocalizedCopy = { [Key in keyof typeof inventoryCountCopy.ar]: string };
export const emptySummary: Summary = { total: 0, counted: 0, remaining: 0, surplus: 0, shortage: 0, conflicts: 0, countedCopies: "0" };
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
export const quantityPattern = /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/u;
export const entryQuantityPattern = /^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/u;
export const normalizeQuantity = (value: string) => value
  .replace(/[\u0660-\u0669]/gu, (digit) => String("\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669".indexOf(digit)))
  .replace(/[\u06f0-\u06f9]/gu, (digit) => String("\u06f0\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7\u06f8\u06f9".indexOf(digit)))
  .replace(/[\u066c,\s]/gu, "")
  .replace(/\u066b/gu, ".");
export const varianceReasonCodes: Exclude<VarianceReasonCode, "">[] = ["DAMAGED", "MISSING", "MISPLACED", "BOOK_ERROR", "UNRECORDED_RECEIPT", "UNRECORDED_ISSUE", "DUPLICATE_COUNT", "OTHER"];
export const countEntryPermission = "inventory_counts.enter";
export const countManagePermission = "inventory_counts.manage";
export const thresholdPattern = /^\d{1,15}(?:\.\d{1,4})?$/u;
export const recountThresholdPattern = /^\d{1,13}(?:\.\d{1,6})?$/u;
export const formatAmount = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });
export function parseVarianceReason(value: string | null): Pick<Draft, "reasonCode" | "reasonDetails"> {
  if (!value) return { reasonCode: "", reasonDetails: "" };
  const [code, ...details] = value.split(":");
  if (varianceReasonCodes.includes(code as Exclude<VarianceReasonCode, "">)) return { reasonCode: code as VarianceReasonCode, reasonDetails: details.join(":").trim() };
  return { reasonCode: "OTHER", reasonDetails: value };
}
export function serializeVarianceReason(draft: Draft) {
  if (!draft.reasonCode) return null;
  return draft.reasonCode === "OTHER" ? `OTHER: ${draft.reasonDetails.trim()}` : draft.reasonCode;
}

// ADR-160: how a session's scope reads in its header.
export function countScopeLabel(copy: Pick<InventoryCountLocalizedCopy, "scopeWhole" | "scopeLocationLabel" | "scopeShelfLabel">, scope: CountSession["scope"]): string {
  if (!scope || (scope.location === null && scope.shelf === null)) return copy.scopeWhole;
  return [scope.location === null ? null : `${copy.scopeLocationLabel}: ${scope.location}`, scope.shelf === null ? null : `${copy.scopeShelfLabel}: ${scope.shelf}`]
    .filter((part): part is string => part !== null).join(" · ");
}
