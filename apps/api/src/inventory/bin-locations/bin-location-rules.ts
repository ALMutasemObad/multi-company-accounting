// ADR-063: pure rules for an item's default bin location and shelf in a
// warehouse, shared by the bin-location service and stock-count creation.

export const MAX_BIN_LOCATION_LENGTH = 300;
export const MAX_BIN_SHELF_LENGTH = 120;
export const MAX_BULK_BIN_LOCATION_ROWS = 500;

export type BinLocationInput = {
  location?: string | null | undefined;
  shelf?: string | null | undefined;
};

export type NormalizedBinLocation = {
  location: string | null;
  shelf: string | null;
};

const trimmed = (value: string | null | undefined) => {
  const normalized = value?.trim() ?? "";
  return normalized ? normalized : null;
};

/**
 * Trims both fields and turns blanks into null. Returns null when neither
 * field carries a value, or when a field exceeds the stock-count line
 * limits (location 300, shelf 120); the caller maps that to its own error.
 */
export function normalizeBinLocation(input: BinLocationInput): NormalizedBinLocation | null {
  const location = trimmed(input.location);
  const shelf = trimmed(input.shelf);
  if (location !== null && location.length > MAX_BIN_LOCATION_LENGTH) return null;
  if (shelf !== null && shelf.length > MAX_BIN_SHELF_LENGTH) return null;
  if (location === null && shelf === null) return null;
  return { location, shelf };
}

/**
 * ADR-063: the location a new stock-count line snapshots. A location or
 * shelf sent with the create request wins field by field; a missing field
 * falls back to the item's bin location in that warehouse, and a still
 * missing location keeps the previous warehouse-address fallback.
 */
export function resolveCountBinLocation(
  requested: BinLocationInput | undefined,
  binLocation: NormalizedBinLocation | undefined,
  warehouseAddress: string | null,
): NormalizedBinLocation {
  return {
    location: trimmed(requested?.location) ?? binLocation?.location ?? warehouseAddress,
    shelf: trimmed(requested?.shelf) ?? binLocation?.shelf ?? null,
  };
}
