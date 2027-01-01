import { type FormEvent, useEffect, useRef, useState } from "react";
import { idempotencyKey } from "./api";
import { activeIntlLocale, useI18n } from "./i18n";
import type { PosRequest } from "./pos-scope-transport";
import { Button, Modal, Spinner } from "./ui";

type DocumentStatus = "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED";
export type PosSaleDetail = {
  id: string;
  invoice: { documentNumber: string; customerName: string; total: string };
  lines: Array<{ lineNumber: number; description: string; quantity: string; unitPrice: string; discountAmount: string; taxAmount: string; totalAmount: string; returnedQuantity: string }>;
  returns: Array<{ id: string; completedAt: string; reason: string; creditNote: { documentNumber: string; status: DocumentStatus; total: string }; refund: { documentNumber: string; status: DocumentStatus; amount: string } }>;
};
export type PosReturnContext = { fiscalPeriodId: string; documentDate: string; cashBankAccountId: string; paymentMethodId: string; referenceRequired: boolean };

type Props = {
  saleId: string;
  request: PosRequest;
  /** The cashier's reviewed drawer and date; returns pay out of the same drawer. */
  context: PosReturnContext | null;
  onClose: () => void;
  onReturned: (message: string) => void;
};

const scale6 = (value: string) => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 1_000_000n + BigInt((fraction + "000000").slice(0, 6));
};
const format6 = (value: bigint) => `${value / 1_000_000n}.${(value % 1_000_000n).toString().padStart(6, "0")}`;
export const remainingQuantity = (line: { quantity: string; returnedQuantity: string }) => {
  const left = scale6(line.quantity) - scale6(line.returnedQuantity);
  return left > 0n ? format6(left) : "0.000000";
};
/** Normalises a typed quantity to the contract's six decimals, or null when it is not a positive number within the remaining quantity. */
export function returnQuantity(typed: string, remaining: string) {
  const value = typed.trim();
  if (!/^(0|[1-9][0-9]{0,12})(\.[0-9]{1,6})?$/.test(value)) return null;
  const scaled = scale6(value);
  if (scaled <= 0n || scaled > scale6(remaining)) return null;
  return format6(scaled);
}

// ADR-031: one return is one credit note plus one cash refund, posted together by the server.
export function PosReturnPanel({ saleId, request, context, onClose, onReturned }: Props) {
  const { t } = useI18n();
  const [sale, setSale] = useState<PosSaleDetail | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request<PosSaleDetail>(`/pos/sales/${encodeURIComponent(saleId)}`, { signal: controller.signal, timeoutMs: 10_000 })
      .then((value) => { if (!controller.signal.aborted) setSale(value); })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [request, saleId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sale || !context || busy) return;
    const lines = sale.lines.flatMap((line) => {
      const typed = quantities[line.lineNumber]?.trim();
      if (!typed) return [];
      const quantity = returnQuantity(typed, remainingQuantity(line));
      return [{ sourceLineNumber: line.lineNumber, quantity: quantity ?? "" }];
    });
    if (!lines.length || lines.some((line) => !line.quantity)) { setError(t("posReturn.invalidQuantity")); return; }
    if (reason.trim().length < 3) { setError(t("posReturn.reasonRequired")); return; }
    if (context.referenceRequired && !referenceNumber.trim()) { setError(t("pos.referenceRequired")); return; }
    const body = JSON.stringify({
      fiscalPeriodId: context.fiscalPeriodId, documentDate: context.documentDate,
      cashBankAccountId: context.cashBankAccountId, paymentMethodId: context.paymentMethodId,
      referenceNumber: referenceNumber.trim() || null, reason: reason.trim(), lines,
    });
    // A retry of the same return keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("pos-return", crypto.randomUUID()) };
    setBusy(true); setError("");
    try {
      const result = await request<{ creditNote: { documentNumber: string }; refund: { documentNumber: string; amount: string } }>(
        `/pos/sales/${encodeURIComponent(saleId)}/returns`, { method: "POST", body, idempotencyKey: attempt.current.key, timeoutMs: 20_000 });
      attempt.current = null;
      onReturned(t("posReturn.done", { creditNote: result.creditNote.documentNumber, refund: result.refund.documentNumber }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("posReturn.error"));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={t("posReturn.title")} description={t("posReturn.description")} onClose={onClose}>
    {loadError ? <p role="alert">{t("pos.loadError")}</p> : !sale ? <Spinner label={t("common.loading")} /> : <form className="document-form pos-return-form" onSubmit={(event) => void submit(event)}>
      <p><bdi>{sale.invoice.documentNumber}</bdi> · {sale.invoice.customerName} · <bdi>{sale.invoice.total}</bdi></p>
      {!context && <p role="alert">{t("posReturn.contextRequired")}</p>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <fieldset disabled={busy || !context}>
        <legend>{t("posReturn.lines")}</legend>
        <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
          <thead><tr><th>{t("posReturn.item")}</th><th>{t("posReturn.sold")}</th><th>{t("posReturn.returned")}</th><th>{t("posReturn.quantity")}</th></tr></thead>
          <tbody>{sale.lines.map((line) => {
            const remaining = remainingQuantity(line);
            return <tr key={line.lineNumber}>
              <td>{line.description}</td><td><bdi>{line.quantity}</bdi></td><td><bdi>{line.returnedQuantity}</bdi></td>
              <td><input inputMode="decimal" aria-label={`${t("posReturn.quantity")} — ${line.description}`} disabled={remaining === "0.000000"} placeholder={remaining}
                value={quantities[line.lineNumber] ?? ""} onChange={(event) => setQuantities((current) => ({ ...current, [line.lineNumber]: event.target.value }))} /></td>
            </tr>;
          })}</tbody>
        </table></div>
        <label><span>{t("posReturn.reason")}</span><input required minLength={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        {context?.referenceRequired && <label><span>{t("posReturn.reference")}</span><input required maxLength={100} value={referenceNumber} onChange={(event) => setReferenceNumber(event.target.value)} /></label>}
        <p>{t("posReturn.hint")}</p>
        <div className="form-actions"><Button type="submit" disabled={busy || !context}>{busy ? t("common.saving") : t("posReturn.submit")}</Button></div>
      </fieldset>
      {sale.returns.length > 0 && <section aria-labelledby="pos-return-history"><h3 id="pos-return-history">{t("posReturn.history")}</h3><ul>
        {sale.returns.map((item) => <li key={item.id}>{new Date(item.completedAt).toLocaleString(activeIntlLocale())} · <bdi>{item.creditNote.documentNumber}</bdi> · <bdi>{item.refund.documentNumber}</bdi> · <bdi>{item.refund.amount}</bdi> · {item.reason}</li>)}
      </ul></section>}
    </form>}
  </Modal>;
}
