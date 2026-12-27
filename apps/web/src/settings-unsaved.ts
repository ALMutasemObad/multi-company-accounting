/**
 * Unsaved-changes tracking for the company settings page (task 73).
 *
 * Each editable section compares its current draft with the last loaded or
 * successfully saved baseline. A section is "unsaved" only while the two
 * differ, so reverting an edit by hand clears the marker exactly like a
 * successful save does. This is display-only: it never blocks navigation
 * and never changes a request body.
 */
export type CompanySettingsSectionId =
  | "profileBusiness"
  | "profileCompliance"
  | "branches"
  | "branchAccess"
  | "basics"
  | "currencies"
  | "exchangeRates";

export type UnsavedSectionReporter = (section: CompanySettingsSectionId, unsaved: boolean) => void;

export type SettingsDraft = Record<string, string | number | boolean>;

/** True while any draft field differs from the saved baseline. */
export function draftDiffers(baseline: SettingsDraft | null, draft: SettingsDraft): boolean {
  if (!baseline) return false;
  return Object.keys(draft).some((key) => draft[key] !== baseline[key]);
}

/** Order-insensitive comparison for checkbox-style id selections. */
export function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}
