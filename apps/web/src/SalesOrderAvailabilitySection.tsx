import { useEffect, useState } from "react";
import { api } from "./api";
import { translate as t } from "./i18n";
import type { SalesOrder } from "./SalesOrdersPanel";

type AvailabilityLine = {
  lineNumber: number;
  inventoryItemId: string | null;
  requiredQuantity: string;
  onHandQuantity: string | null;
  reservedByOtherOrders: string | null;
  availableQuantity: string | null;
  shortageQuantity: string;
  status: "NOT_STOCKED" | "NO_WAREHOUSE" | "AVAILABLE" | "SHORT";
};
type Availability = { warehouseId: string | null; hasShortage: boolean; lines: AvailabilityLine[] };

/** ADR-180: what the order's warehouse can still give it after other confirmed orders. Read only. */
export function SalesOrderAvailabilitySection({ order }: { order: SalesOrder }) {
  const [data, setData] = useState<Availability | null>(null);
  const [failed, setFailed] = useState(false);
  const relevant = ["DRAFT", "SENT", "CONFIRMED"].includes(order.status) && order.lines.some((line) => line.inventoryItemId !== null);

  useEffect(() => {
    if (!relevant) return;
    let active = true;
    api<Availability>(`/sales-orders/${order.id}/availability`)
      .then((result) => { if (active) { setData(result); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [order.id, order.version, relevant]);

  if (!relevant) return null;
  const descriptions = new Map(order.lines.map((line) => [line.lineNumber, line.description]));
  const stocked = (Array.isArray(data?.lines) ? data.lines : []).filter((line) => line.status === "AVAILABLE" || line.status === "SHORT") ?? [];
  return <section aria-labelledby="so-availability">
    <h3 id="so-availability">{t("salesOrders.availability.title")}</h3>
    <p className="inline-notice neutral">{t("salesOrders.availability.hint")}</p>
    {failed && <p role="alert" className="inline-notice">{t("salesOrders.availability.loadError")}</p>}
    {data && data.hasShortage && <p role="alert" className="inline-notice">{t("salesOrders.availability.shortage")}</p>}
    {data && Array.isArray(data.lines) && data.lines.some((line) => line.status === "NO_WAREHOUSE") && <p role="alert" className="inline-notice">{t("salesOrders.availability.noWarehouse")}</p>}
    {data && stocked.length > 0 && <ul>{stocked.map((line) => <li key={line.lineNumber}>
      <strong>{line.lineNumber}. {descriptions.get(line.lineNumber)}</strong>
      {" · "}{t("salesOrders.availability.required")}: <bdi>{line.requiredQuantity}</bdi>
      {line.onHandQuantity !== null && <>{" · "}{t("salesOrders.availability.onHand")}: <bdi>{line.onHandQuantity}</bdi></>}
      {line.reservedByOtherOrders !== null && <>{" · "}{t("salesOrders.availability.reserved")}: <bdi>{line.reservedByOtherOrders}</bdi></>}
      {line.availableQuantity !== null && <>{" · "}{t("salesOrders.availability.available")}: <bdi>{line.availableQuantity}</bdi></>}
      {line.status === "SHORT" && <> {" · "}<strong>{t("salesOrders.availability.short")}: <bdi>{line.shortageQuantity}</bdi></strong></>}
    </li>)}</ul>}
  </section>;
}
