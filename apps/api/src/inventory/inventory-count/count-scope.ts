// ADR-160: pure rules for a partial stock count that covers one location
// and/or one shelf of a warehouse instead of every active item.

export type CountScope = { location: string | null; shelf: string | null };

type LocationFields = { location?: string | null | undefined; shelf?: string | null | undefined };

const blankToNull = (value: string | null | undefined) => {
  const normalized = value?.trim() ?? "";
  return normalized ? normalized : null;
};

/** Trims both fields; returns null (a whole-warehouse count) when both are blank. */
export function normalizeCountScope(input: LocationFields | null | undefined): CountScope | null {
  const location = blankToNull(input?.location);
  const shelf = blankToNull(input?.shelf);
  return location === null && shelf === null ? null : { location, shelf };
}

/**
 * An item belongs to the scope when its own location and shelf match every
 * field the scope sets, exactly after trimming. The item's own values are the
 * ones sent with the create request, then its ADR-063 bin location. The
 * warehouse-address fallback that fills a line's location never counts, so a
 * scope by location only takes items that were placed there.
 */
export function itemInCountScope(
  scope: CountScope,
  requested: LocationFields | undefined,
  binLocation: LocationFields | undefined,
): boolean {
  const location = blankToNull(requested?.location) ?? blankToNull(binLocation?.location);
  const shelf = blankToNull(requested?.shelf) ?? blankToNull(binLocation?.shelf);
  if (scope.location !== null && location !== scope.location) return false;
  if (scope.shelf !== null && shelf !== scope.shelf) return false;
  return true;
}
