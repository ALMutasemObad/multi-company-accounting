// The movements export takes exactly the movements list's filters.
export function inventoryMovementsExportAccess(permissionSet: ReadonlySet<string>) {
  return { canView: permissionSet.has("inventory_movements.view") };
}

export function movementsExportQuery(filters: {
  search?: string; movementType?: string; dateFrom?: string; dateTo?: string;
  warehouseId?: string; inventoryItemId?: string;
}) {
  const query = new URLSearchParams();
  if (filters.search) query.set("search", filters.search);
  if (filters.movementType) query.set("movementType", filters.movementType);
  if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
  if (filters.dateTo) query.set("dateTo", filters.dateTo);
  if (filters.warehouseId) query.set("warehouseId", filters.warehouseId);
  if (filters.inventoryItemId) query.set("inventoryItemId", filters.inventoryItemId);
  return query.toString();
}
