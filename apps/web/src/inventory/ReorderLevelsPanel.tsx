import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, downloadFile, idempotencyKey } from "../api";
import { useAuthorization } from "../authorization-context";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { ReferenceCombobox } from "../ReferenceCombobox";
import type { InventoryItem, Warehouse } from "../types";
import { Button, EmptyState, Spinner } from "../ui";
import { inventoryReorderLevelsCopy } from "../i18n/locales/inventory-reorder-levels";
import { AutoReorderSettings } from "./AutoReorderSettings";
import { ReorderLevelsList } from "./ReorderLevelsList";

type Reference = { id: string; code: string; nameAr: string; nameEn: string | null };
type ReportRow = {
  warehouse: Reference;
  inventoryItem: Reference & {
    primaryBarcode: string | null;
    unitOfMeasure: { id: string; code: string; nameAr: string; nameEn: string | null; decimalPlaces: number };
  };
  onHand: string;
  minimumQuantity: string;
  reorderQuantity: string | null;
  shortageQuantity: string;
  suggestedQuantity: string;
};
type CreatedRequest = {
  request: { code: string; lines: unknown[] };
  coveredItemCount: number;
  remainingItemCount: number;
};
type Report = {
  generatedAt: string;
  basis: "CURRENT_BALANCE";
  rows: ReportRow[];
  totals: { rowCount: number; warehouseCount: number };
};

const referenceLabel = (value: Reference) => `${value.code} — ${localizedReferenceName(value)}`;

const quantityPattern = /^(?:0|[1-9][0-9]{0,12})(?:\.[0-9]{1,6})?$/u;

export function ReorderLevelsPanel({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const { permissionSet } = useAuthorization();
  const canManage = permissionSet.has("inventory_catalog.manage");
  const canRequest = permissionSet.has("purchase_requests.manage");
  const { locale } = useI18n();
  const copy = localizedCopyFor(inventoryReorderLevelsCopy, locale, "ar");
  const [report, setReport] = useState<Report | null>(null);
  const [warehouseId, setWarehouseId] = useState("");
  const [search, setSearch] = useState("");
  // What the report and the list of levels ask for: one request each when typing pauses.
  const [term, setTerm] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formWarehouseId, setFormWarehouseId] = useState("");
  const [formItemId, setFormItemId] = useState("");
  const [minimumQuantity, setMinimumQuantity] = useState("");
  const [reorderQuantity, setReorderQuantity] = useState("");
  const [saving, setSaving] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [levelsRevision, setLevelsRevision] = useState(0);
  const requestAttempt = useRef<{ warehouseId: string; body: string; key: string } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const query = useCallback(
    () => new URLSearchParams({
      ...(warehouseId ? { warehouseId } : {}),
      ...(term ? { search: term } : {}),
    }),
    [term, warehouseId],
  );
  const fetchReport = useCallback(() => api<Report>(`/inventory-reorder-report?${query()}`), [query]);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setReport(await fetchReport());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.loadError);
    } finally {
      setLoading(false);
    }
  }, [copy.loadError, fetchReport]);
  useEffect(() => {
    let cancelled = false;
    fetchReport()
      .then((result) => {
        if (cancelled) return;
        setReport(result);
        setError("");
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [copy.loadError, fetchReport]);

  const download = async () => {
    try {
      await downloadFile(`/inventory-reorder-report.xlsx?${query()}`, "inventory-reorder-report.xlsx");
      notify(copy.downloaded);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };

  // The shortage report and the list of levels show the same setting.
  const levelChanged = async () => {
    setLevelsRevision((value) => value + 1);
    await load();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!formWarehouseId || !formItemId
      || !quantityPattern.test(minimumQuantity.trim())
      || (reorderQuantity.trim() !== "" && !quantityPattern.test(reorderQuantity.trim()))) {
      notify(copy.invalidQuantity, "error");
      return;
    }
    setSaving(true);
    try {
      await api(`/inventory-reorder-levels/${formWarehouseId}/${formItemId}`, {
        method: "PUT",
        body: JSON.stringify({
          minimumQuantity: minimumQuantity.trim(),
          reorderQuantity: reorderQuantity.trim() === "" ? null : reorderQuantity.trim(),
        }),
      });
      notify(copy.saved);
      setMinimumQuantity("");
      setReorderQuantity("");
      await levelChanged();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    } finally {
      setSaving(false);
    }
  };

  const clear = async (row: { warehouse: Reference; inventoryItem: Reference }) => {
    try {
      await api(`/inventory-reorder-levels/${row.warehouse.id}/${row.inventoryItem.id}`, { method: "DELETE" });
      notify(copy.cleared);
      await levelChanged();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };

  // ADR-106: a request is for one warehouse and takes all its short items, so a
  // text filter would show fewer rows than the request asks for.
  const requestWarehouseId = warehouseId || (report?.totals.warehouseCount === 1 ? report.rows[0]!.warehouse.id : "");
  const requestable = Boolean(report?.rows.length && requestWarehouseId && !search.trim() && !term);
  const createRequest = async () => {
    // A retry after a lost answer sends the same body and key, so it cannot create a second request.
    if (requestAttempt.current?.warehouseId !== requestWarehouseId) {
      requestAttempt.current = {
        warehouseId: requestWarehouseId,
        body: JSON.stringify({
          warehouseId: requestWarehouseId,
          requestDate: new Date().toISOString().slice(0, 10),
          purpose: copy.requestPurpose,
        }),
        key: idempotencyKey("purchase-request-reorder", crypto.randomUUID()),
      };
    }
    const attempt = requestAttempt.current;
    setRequesting(true);
    try {
      const created = await api<CreatedRequest>("/purchase-requests/from-reorder-report", {
        method: "POST", body: attempt.body, idempotencyKey: attempt.key,
      });
      requestAttempt.current = null;
      const count = (value: number) => value.toLocaleString(activeIntlLocale());
      notify([
        copy.requestCreated.replace("{code}", created.request.code).replace("{lines}", count(created.request.lines.length)),
        ...(created.coveredItemCount ? [copy.requestCovered.replace("{count}", count(created.coveredItemCount))] : []),
        ...(created.remainingItemCount ? [copy.requestRemaining.replace("{count}", count(created.remainingItemCount))] : []),
      ].join(" "));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    } finally {
      setRequesting(false);
    }
  };

  const quantity = (value: string) =>
    Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });

  return <>
    <div className="subsection-heading">
      <div><h2>{copy.title}</h2><p>{copy.description}</p></div>
      <div className="inline-actions">
        {canRequest && <Button icon="plus" onClick={() => void createRequest()} disabled={loading || requesting || !requestable}>{copy.createRequest}</Button>}
        <Button variant="secondary" icon="document" onClick={() => void download()} disabled={loading || !report}>{copy.download}</Button>
      </div>
    </div>
    {canRequest && !loading && Boolean(report?.rows.length) && !requestable && <p>{copy.createRequestHint}</p>}
    <AutoReorderSettings notify={notify} />
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <input aria-label={copy.search} placeholder={copy.search} maxLength={200} value={search} onChange={(event) => setSearch(event.target.value)} />
      <ReferenceCombobox<Warehouse> endpoint="/warehouses?active=true" value={warehouseId} onChange={(warehouse) => setWarehouseId(warehouse?.id ?? "")} optionLabel={referenceLabel} placeholder={copy.allWarehouses} searchLabel={copy.warehouseFilter} optionalLabel={copy.allWarehouses} />
    </div>
    {canManage && <form className="toolbar treasury-filters inventory-catalog-toolbar" onSubmit={(event) => void submit(event)}>
      <ReferenceCombobox<Warehouse> endpoint="/warehouses?active=true" value={formWarehouseId} onChange={(warehouse) => setFormWarehouseId(warehouse?.id ?? "")} optionLabel={referenceLabel} placeholder={copy.warehouse} searchLabel={copy.warehouse} required />
      <ReferenceCombobox<InventoryItem> endpoint="/inventory-items?active=true" value={formItemId} onChange={(item) => setFormItemId(item?.id ?? "")} optionLabel={referenceLabel} placeholder={copy.item} searchLabel={copy.item} required />
      <input aria-label={copy.minimum} placeholder={copy.minimum} inputMode="decimal" dir="ltr" value={minimumQuantity} onChange={(event) => setMinimumQuantity(event.target.value)} required />
      <input aria-label={`${copy.reorder} (${copy.optional})`} placeholder={`${copy.reorder} (${copy.optional})`} inputMode="decimal" dir="ltr" value={reorderQuantity} onChange={(event) => setReorderQuantity(event.target.value)} />
      <Button type="submit" variant="primary" disabled={saving}>{copy.set}</Button>
    </form>}
    {error
      ? <div className="form-error" role="alert">{error} <Button variant="ghost" onClick={() => void load()}>{copy.retry}</Button></div>
      : loading
        ? <Spinner label={copy.loading} />
        : report && <>
          <div className="metric-grid statement-metrics">
            <article className="metric-card neutral">
              <span>{copy.rows}</span>
              <strong>{report.totals.rowCount.toLocaleString(activeIntlLocale())}</strong>
              <small>{new Date(report.generatedAt).toLocaleString(activeIntlLocale())}</small>
            </article>
          </div>
          {!report.rows.length
            ? <EmptyState title={copy.empty} description={copy.description} />
            : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
              <table className="data-table">
                <thead><tr>
                  <th>{copy.item}</th><th>{copy.unit}</th><th>{copy.warehouse}</th>
                  <th>{copy.onHand}</th><th>{copy.minimum}</th><th>{copy.reorder}</th>
                  <th>{copy.shortage}</th><th>{copy.suggested}</th>
                  {canManage && <th>{copy.clear}</th>}
                </tr></thead>
                <tbody>{report.rows.map((row) => <tr key={`${row.warehouse.id}-${row.inventoryItem.id}`}>
                  <td><strong>{localizedReferenceName(row.inventoryItem)}</strong><small dir="ltr">{row.inventoryItem.primaryBarcode ?? row.inventoryItem.code}</small></td>
                  <td dir="ltr">{row.inventoryItem.unitOfMeasure.code}</td>
                  <td><strong>{localizedReferenceName(row.warehouse)}</strong><small dir="ltr">{row.warehouse.code}</small></td>
                  <td dir="ltr">{quantity(row.onHand)}</td>
                  <td dir="ltr">{quantity(row.minimumQuantity)}</td>
                  <td dir="ltr">{row.reorderQuantity === null ? "—" : quantity(row.reorderQuantity)}</td>
                  <td dir="ltr">{quantity(row.shortageQuantity)}</td>
                  <td dir="ltr"><strong>{quantity(row.suggestedQuantity)}</strong></td>
                  {canManage && <td><Button variant="ghost" onClick={() => void clear(row)}>{copy.clear}</Button></td>}
                </tr>)}</tbody>
              </table>
            </div>}
        </>}
    <ReorderLevelsList warehouseId={warehouseId} search={term} revision={levelsRevision} onClear={canManage ? clear : undefined} />
  </>;
}
