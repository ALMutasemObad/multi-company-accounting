import { useEffect, useState } from "react";
import { api } from "../api";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { inventoryReorderLevelsCopy } from "../i18n/locales/inventory-reorder-levels";
import type { ListResponse } from "../types";
import { Button, EmptyState, Pagination, Spinner, TableRegion } from "../ui";
import { useOnChange } from "../use-on-change";

type Reference = { id: string; code: string; nameAr: string; nameEn: string | null };
export type ReorderLevel = {
  id: string;
  warehouse: Reference;
  inventoryItem: Reference & { primaryBarcode: string | null; unitOfMeasure: { code: string } };
  minimumQuantity: string;
  reorderQuantity: string | null;
};

const pageSize = 25;

/** Every configured level, also for items whose stock is above it, which the shortage report leaves out.
 * `revision` changes whenever a level is saved or cleared anywhere on the tab. */
export function ReorderLevelsList({ warehouseId, search, revision, onClear }: {
  warehouseId: string;
  search: string;
  revision: number;
  /** Absent for a user who may only read. */
  onClear?: ((level: ReorderLevel) => Promise<void>) | undefined;
}) {
  const { locale } = useI18n();
  const copy = localizedCopyFor(inventoryReorderLevelsCopy, locale, "ar");
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<(ListResponse<ReorderLevel> & { filtered: boolean }) | null>(null);
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState("");
  const term = search.trim();

  useOnChange(`${warehouseId}|${term}`, () => setPage(1));
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      ...(warehouseId ? { warehouseId } : {}),
      ...(term ? { search: term } : {}),
    });
    api<ListResponse<ReorderLevel>>(`/inventory-reorder-levels?${query}`, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        // Clearing the only level on the last page leaves that page empty.
        if (!next.data.length && page > 1) { setPage(Math.max(1, Math.min(page - 1, next.meta.totalPages))); return; }
        setResult({ ...next, filtered: Boolean(warehouseId || term) });
        setError("");
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : copy.loadError);
      });
    return () => controller.abort();
  }, [attempt, copy.loadError, page, revision, term, warehouseId]);

  const quantity = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });
  const clear = async (level: ReorderLevel) => {
    setClearing(level.id);
    try { await onClear?.(level); } finally { setClearing(""); }
  };

  return <section>
    <div className="subsection-heading"><div><h2>{copy.listTitle}</h2><p>{copy.listDescription}</p></div></div>
    {error
      ? <div className="form-error" role="alert">{error} <Button variant="ghost" onClick={() => setAttempt((value) => value + 1)}>{copy.retry}</Button></div>
      : !result
        ? <Spinner label={copy.loading} />
        : !result.data.length
          ? <EmptyState title={result.filtered ? copy.listNoMatch : copy.listEmpty} description={copy.listDescription} />
          : <>
            <TableRegion label={copy.listTitle}>
              <table className="data-table">
                <thead><tr>
                  <th>{copy.item}</th><th>{copy.unit}</th><th>{copy.warehouse}</th><th>{copy.minimum}</th><th>{copy.reorder}</th>
                  {onClear && <th>{copy.clear}</th>}
                </tr></thead>
                <tbody>{result.data.map((level) => <tr key={level.id}>
                  <td><strong>{localizedReferenceName(level.inventoryItem)}</strong><small dir="ltr">{level.inventoryItem.primaryBarcode ?? level.inventoryItem.code}</small></td>
                  <td dir="ltr">{level.inventoryItem.unitOfMeasure.code}</td>
                  <td><strong>{localizedReferenceName(level.warehouse)}</strong><small dir="ltr">{level.warehouse.code}</small></td>
                  <td dir="ltr">{quantity(level.minimumQuantity)}</td>
                  <td dir="ltr">{level.reorderQuantity === null ? "—" : quantity(level.reorderQuantity)}</td>
                  {onClear && <td><Button variant="ghost" disabled={clearing === level.id} onClick={() => void clear(level)}>{copy.clear}</Button></td>}
                </tr>)}</tbody>
              </table>
            </TableRegion>
            <Pagination page={result.meta.page} totalPages={result.meta.totalPages} total={result.meta.total} onChange={setPage} />
          </>}
  </section>;
}
