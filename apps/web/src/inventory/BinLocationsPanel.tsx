import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useAuthorization } from "../authorization-context";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import type { InventoryItem, ListResponse, Warehouse } from "../types";
import { Button, EmptyState, Spinner } from "../ui";
import { inventoryBinLocationsCopy } from "../i18n/locales/inventory-bin-locations";

type Reference = { id: string; code: string; nameAr: string; nameEn: string | null };
type BinLocation = {
  id: string;
  warehouse: Reference;
  inventoryItem: Reference & { primaryBarcode: string | null };
  location: string | null;
  shelf: string | null;
  version: number;
};
type BulkResult = {
  results: Array<{ status: "SET" | "ERROR"; reason: string | null }>;
  totals: { total: number; succeeded: number; failed: number };
};

export function BinLocationsPanel({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const { permissionSet } = useAuthorization();
  const canManage = permissionSet.has("warehouses.manage");
  const { locale } = useI18n();
  const copy = localizedCopyFor(inventoryBinLocationsCopy, locale, "ar");
  const [rows, setRows] = useState<BinLocation[]>([]);
  const [total, setTotal] = useState(0);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formWarehouseId, setFormWarehouseId] = useState("");
  const [formItemIds, setFormItemIds] = useState<string[]>([]);
  const [location, setLocation] = useState("");
  const [shelf, setShelf] = useState("");
  const [saving, setSaving] = useState(false);

  const fetchAll = useCallback(async () => {
    const query = new URLSearchParams({
      page: "1",
      pageSize: "100",
      ...(warehouseId ? { warehouseId } : {}),
      ...(search.trim() ? { search: search.trim() } : {}),
    });
    const [list, warehouseResult, itemResult] = await Promise.all([
      api<ListResponse<BinLocation>>(`/inventory-bin-locations?${query}`),
      api<ListResponse<Warehouse>>("/warehouses?page=1&pageSize=100&active=true"),
      api<ListResponse<InventoryItem>>("/inventory-items?page=1&pageSize=100&active=true"),
    ]);
    return { list, warehouses: warehouseResult.data, items: itemResult.data };
  }, [search, warehouseId]);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await fetchAll();
      setRows(result.list.data);
      setTotal(result.list.meta.total);
      setWarehouses(result.warehouses);
      setItems(result.items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.loadError);
    } finally {
      setLoading(false);
    }
  }, [copy.loadError, fetchAll]);
  useEffect(() => {
    let cancelled = false;
    fetchAll()
      .then((result) => {
        if (cancelled) return;
        setRows(result.list.data);
        setTotal(result.list.meta.total);
        setWarehouses(result.warehouses);
        setItems(result.items);
        setError("");
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [copy.loadError, fetchAll]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!formWarehouseId || formItemIds.length === 0 || (!location.trim() && !shelf.trim())) {
      notify(copy.invalid, "error");
      return;
    }
    setSaving(true);
    try {
      const result = await api<BulkResult>("/inventory-bin-locations", {
        method: "POST",
        body: JSON.stringify({
          rows: formItemIds.map((inventoryItemId) => ({
            warehouseId: formWarehouseId,
            inventoryItemId,
            location: location.trim() === "" ? null : location.trim(),
            shelf: shelf.trim() === "" ? null : shelf.trim(),
          })),
        }),
      });
      notify(
        copy.bulkResult
          .replace("{succeeded}", String(result.totals.succeeded))
          .replace("{failed}", String(result.totals.failed))
          .replace("{total}", String(result.totals.total)),
        result.totals.failed ? "error" : "success",
      );
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    } finally {
      setSaving(false);
    }
  };

  const clear = async (row: BinLocation) => {
    try {
      await api(`/inventory-bin-locations/${row.warehouse.id}/${row.inventoryItem.id}`, { method: "DELETE" });
      notify(copy.cleared);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };

  return <>
    <div className="subsection-heading">
      <div><h2>{copy.title}</h2><p>{copy.description}</p></div>
    </div>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <input aria-label={copy.search} placeholder={copy.search} value={search} onChange={(event) => setSearch(event.target.value)} />
      <select aria-label={copy.warehouse} value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
        <option value="">{copy.allWarehouses}</option>
        {warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>)}
      </select>
    </div>
    {canManage && <form className="toolbar treasury-filters inventory-catalog-toolbar" onSubmit={(event) => void submit(event)}>
      <select aria-label={copy.warehouse} value={formWarehouseId} onChange={(event) => setFormWarehouseId(event.target.value)} required>
        <option value="">{copy.warehouse}</option>
        {warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>)}
      </select>
      <select
        aria-label={copy.items}
        multiple
        size={4}
        value={formItemIds}
        onChange={(event) => setFormItemIds([...event.target.selectedOptions].map((option) => option.value))}
        required
      >
        {items.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}
      </select>
      <input aria-label={`${copy.location} (${copy.optional})`} placeholder={`${copy.location} (${copy.optional})`} maxLength={300} value={location} onChange={(event) => setLocation(event.target.value)} />
      <input aria-label={`${copy.shelf} (${copy.optional})`} placeholder={`${copy.shelf} (${copy.optional})`} maxLength={120} value={shelf} onChange={(event) => setShelf(event.target.value)} />
      <Button type="submit" variant="primary" disabled={saving}>{copy.apply}</Button>
    </form>}
    {error
      ? <div className="form-error" role="alert">{error} <Button variant="ghost" onClick={() => void load()}>{copy.retry}</Button></div>
      : loading
        ? <Spinner label={copy.loading} />
        : <>
          <div className="metric-grid statement-metrics">
            <article className="metric-card neutral">
              <span>{copy.rows}</span>
              <strong>{total.toLocaleString(activeIntlLocale())}</strong>
            </article>
          </div>
          {!rows.length
            ? <EmptyState title={copy.empty} description={copy.description} />
            : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
              <table className="data-table">
                <thead><tr>
                  <th>{copy.warehouse}</th><th>{copy.location}</th><th>{copy.shelf}</th><th>{copy.item}</th>
                  {canManage && <th>{copy.clear}</th>}
                </tr></thead>
                <tbody>{rows.map((row) => <tr key={row.id}>
                  <td><strong>{localizedReferenceName(row.warehouse)}</strong><small dir="ltr">{row.warehouse.code}</small></td>
                  <td>{row.location ?? "—"}</td>
                  <td>{row.shelf ?? "—"}</td>
                  <td><strong>{localizedReferenceName(row.inventoryItem)}</strong><small dir="ltr">{row.inventoryItem.primaryBarcode ?? row.inventoryItem.code}</small></td>
                  {canManage && <td><Button variant="ghost" onClick={() => void clear(row)}>{copy.clear}</Button></td>}
                </tr>)}</tbody>
              </table>
            </div>}
        </>}
  </>;
}
