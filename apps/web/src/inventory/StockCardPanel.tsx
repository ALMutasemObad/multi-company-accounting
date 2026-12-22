import { useCallback, useEffect, useState } from "react";
import { api, downloadFile } from "../api";
import { activeIntlLocale, localizedCopyFor, localizedReferenceName, useI18n } from "../i18n";
import { inventoryStockCardCopy } from "../i18n/locales/inventory-stock-card";
import { Button, EmptyState, Modal, Spinner } from "../ui";

type Reference = { id: string; code: string; nameAr: string; nameEn: string | null };
type StockCardRow = {
  date: string;
  movementId: string;
  movementNumber: string;
  movementType: keyof typeof inventoryStockCardCopy.ar.types;
  status: "POSTED" | "REVERSED";
  sourceType: keyof typeof inventoryStockCardCopy.ar.sources | null;
  sourceDocumentNumber: string | null;
  warehouse: Reference;
  direction: "IN" | "OUT";
  quantityIn: string;
  quantityOut: string;
  unitCostBase: string;
  valueBase: string;
  isCostInitialized: boolean;
  runningQuantity: string;
  runningValueBase: string;
};
type StockCard = {
  inventoryItem: Reference & { primaryBarcode: string | null };
  warehouse: Reference | null;
  from: string;
  to: string;
  opening: { quantity: string; valueBase: string };
  rows: StockCardRow[];
  closing: { quantity: string; valueBase: string };
  totals: { rowCount: number };
};

const day = (date: Date) => date.toISOString().slice(0, 10);

export function stockCardQuery(input: {
  inventoryItemId: string;
  warehouseId: string;
  from: string;
  to: string;
}) {
  return new URLSearchParams({
    inventoryItemId: input.inventoryItemId,
    ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
    from: input.from,
    to: input.to,
  });
}

export function StockCardModal({ item, warehouse, notify, onClose }: {
  item: Reference;
  warehouse: Reference;
  notify: (message: string, tone?: "success" | "error") => void;
  onClose: () => void;
}) {
  const { locale } = useI18n();
  const copy = localizedCopyFor(inventoryStockCardCopy, locale, "ar");
  const [from, setFrom] = useState(() => {
    const today = new Date();
    return day(new Date(today.getFullYear(), today.getMonth(), 1));
  });
  const [to, setTo] = useState(() => day(new Date()));
  const [warehouseId, setWarehouseId] = useState(warehouse.id);
  const [card, setCard] = useState<StockCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const query = useCallback(
    () => stockCardQuery({ inventoryItemId: item.id, warehouseId, from, to }),
    [from, item.id, to, warehouseId],
  );
  const fetchCard = useCallback(
    () => api<StockCard>(`/reports/inventory-stock-card?${query()}`),
    [query],
  );
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setCard(await fetchCard());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.loadError);
    } finally {
      setLoading(false);
    }
  }, [copy.loadError, fetchCard]);
  useEffect(() => {
    let cancelled = false;
    fetchCard()
      .then((value) => {
        if (cancelled) return;
        setCard(value);
        setError("");
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : copy.loadError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [copy.loadError, fetchCard]);

  const download = async () => {
    try {
      await downloadFile(`/reports/inventory-stock-card.xlsx?${query()}`, "inventory-stock-card.xlsx");
      notify(copy.downloaded);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy.loadError, "error");
    }
  };
  const quantity = (value: string) =>
    Number(value).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 6 });
  const money = (value: string) =>
    Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  return <Modal title={copy.title} description={`${item.code} — ${localizedReferenceName(item)} · ${copy.description}`} onClose={onClose}>
    <div className="toolbar treasury-filters inventory-catalog-toolbar">
      <label><span>{copy.from}</span><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} required /></label>
      <label><span>{copy.to}</span><input type="date" value={to} onChange={(event) => setTo(event.target.value)} required /></label>
      <select aria-label={copy.warehouse} value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
        <option value="">{copy.allWarehouses}</option>
        <option value={warehouse.id}>{warehouse.code} — {localizedReferenceName(warehouse)}</option>
      </select>
      <Button variant="secondary" icon="document" onClick={() => void download()} disabled={loading || !card}>{copy.download}</Button>
    </div>
    {error
      ? <div className="form-error" role="alert">{error} <Button variant="ghost" onClick={() => void load()}>{copy.retry}</Button></div>
      : loading
        ? <Spinner label={copy.loading} />
        : card && <>
          <div className="metric-grid statement-metrics">
            <article className="metric-card neutral">
              <span>{copy.opening}</span>
              <strong dir="ltr">{quantity(card.opening.quantity)}</strong>
              <small dir="ltr">{money(card.opening.valueBase)}</small>
            </article>
            <article className="metric-card neutral">
              <span>{copy.closing}</span>
              <strong dir="ltr">{quantity(card.closing.quantity)}</strong>
              <small dir="ltr">{money(card.closing.valueBase)}</small>
            </article>
          </div>
          {!card.rows.length
            ? <EmptyState title={copy.empty} description={copy.description} />
            : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
              <table className="data-table">
                <thead><tr>
                  <th>{copy.date}</th><th>{copy.movement}</th><th>{copy.type}</th>
                  <th>{copy.source}</th><th>{copy.warehouse}</th><th>{copy.direction}</th>
                  <th>{copy.quantityIn}</th><th>{copy.quantityOut}</th><th>{copy.unitCost}</th>
                  <th>{copy.value}</th><th>{copy.runningQuantity}</th><th>{copy.runningValue}</th>
                </tr></thead>
                <tbody>{card.rows.map((row, index) => <tr key={`${row.movementId}-${row.direction}-${index}`}>
                  <td dir="ltr">{row.date}</td>
                  <td><strong dir="ltr">{row.movementNumber}</strong>{row.status === "REVERSED" && <small>{copy.reversed}</small>}</td>
                  <td>{copy.types[row.movementType]}</td>
                  <td>{row.sourceType ? `${copy.sources[row.sourceType]}${row.sourceDocumentNumber ? ` ${row.sourceDocumentNumber}` : ""}` : "—"}</td>
                  <td><strong>{localizedReferenceName(row.warehouse)}</strong><small dir="ltr">{row.warehouse.code}</small></td>
                  <td>{row.direction === "IN" ? copy.in : copy.out}</td>
                  <td dir="ltr">{quantity(row.quantityIn)}</td>
                  <td dir="ltr">{quantity(row.quantityOut)}</td>
                  <td dir="ltr">{row.isCostInitialized ? Number(row.unitCostBase).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 8 }) : "—"}</td>
                  <td dir="ltr">{money(row.valueBase)}</td>
                  <td dir="ltr"><strong>{quantity(row.runningQuantity)}</strong></td>
                  <td dir="ltr">{money(row.runningValueBase)}</td>
                </tr>)}</tbody>
              </table>
            </div>}
        </>}
    <div className="form-actions"><Button onClick={onClose}>{copy.close}</Button></div>
  </Modal>;
}
