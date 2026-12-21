import { useEffect, useRef, useState } from "react";
import { idempotencyKey } from "./api";
import { activeIntlLocale, useI18n } from "./i18n";
import type { PosRequest } from "./pos-scope-transport";
import { Button, Spinner } from "./ui";

export type PosShift = {
  id: string;
  status: "OPEN" | "CLOSED";
  cashBankAccount: { id: string; code: string; nameAr: string; nameEn: string | null };
  openedBy: { id: string; displayName: string };
  openedAt: string;
  openingFloat: string;
  closedAt: string | null;
  salesCount: number;
  salesTotal: string;
  returnsCount: number;
  refundsTotal: string;
  expectedCash: string;
  countedCash: string | null;
  variance: string | null;
  closingNote: string | null;
  /** ADR-091: the cash over/short journal posted when the shift closed with a difference. */
  varianceJournal?: { documentId: string; documentNumber: string; documentDate: string; status: string } | null;
};

/** Normalises a typed cash amount to the contract's four decimals, or null. */
export function shiftAmount(typed: string) {
  const value = typed.trim();
  if (!/^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$/.test(value)) return null;
  const [whole = "0", fraction = ""] = value.split(".");
  return `${whole}.${(fraction + "0000").slice(0, 4)}`;
}

type Props = {
  request: PosRequest;
  /** The cashier's reviewed drawer; a shift always belongs to one cash account. */
  cashBankAccountId: string | null;
  cashBankAccountLabel: string;
  userId: string;
  canManage: boolean;
  /** Changes after each sale or return so the live Z report refreshes. */
  revision: string;
  notify: (message: string) => void;
};

// ADR-032: open a shift with a float, watch its live Z report, close it with the counted cash.
export function PosShiftPanel({ request, cashBankAccountId, cashBankAccountLabel, userId, canManage, revision, notify }: Props) {
  const { t } = useI18n();
  const [shift, setShift] = useState<PosShift | null>(null);
  const [lastClosed, setLastClosed] = useState<PosShift | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  // Reads start only when the cashier expands the panel, so a sale never waits on shift reads.
  const [expanded, setExpanded] = useState(false);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);

  useEffect(() => {
    if (!cashBankAccountId || !expanded) return;
    const controller = new AbortController();
    request<{ data: PosShift[] }>("/pos/shifts?status=OPEN&page=1&pageSize=100", { signal: controller.signal, timeoutMs: 10_000 })
      .then((page) => {
        if (controller.signal.aborted) return;
        setShift(page.data.find((row) => row.cashBankAccount.id === cashBankAccountId) ?? null);
        setLoaded(cashBankAccountId);
        setLoadError(false);
      })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [request, cashBankAccountId, expanded, revision, reload]);

  async function send(path: string, payload: object, prefix: string) {
    const body = JSON.stringify(payload);
    // A retry of the same command keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey(prefix, crypto.randomUUID()) };
    setBusy(true); setError("");
    try {
      const result = await request<PosShift>(path, { method: "POST", body, idempotencyKey: attempt.current.key, timeoutMs: 20_000 });
      attempt.current = null;
      setAmount(""); setNote("");
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("posShift.error"));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function open() {
    const openingFloat = shiftAmount(amount);
    if (!cashBankAccountId || openingFloat === null) { setError(t("posShift.invalidAmount")); return; }
    const opened = await send("/pos/shifts", { cashBankAccountId, openingFloat }, "pos-shift-open");
    if (opened) { setLastClosed(null); notify(t("posShift.opened")); setReload((value) => value + 1); }
  }

  async function close() {
    if (!shift) return;
    const countedCash = shiftAmount(amount);
    if (countedCash === null) { setError(t("posShift.invalidAmount")); return; }
    const closed = await send(`/pos/shifts/${encodeURIComponent(shift.id)}/close`, { countedCash, closingNote: note.trim() || null }, "pos-shift-close");
    if (closed) { setLastClosed(closed); notify(t("posShift.closed")); setReload((value) => value + 1); }
  }

  const report = (value: PosShift) => <dl className="pos-shift-report">
    <dt>{t("posShift.openedBy")}</dt><dd>{value.openedBy.displayName} · {new Date(value.openedAt).toLocaleString(activeIntlLocale())}</dd>
    <dt>{t("posShift.openingFloat")}</dt><dd><bdi>{value.openingFloat}</bdi></dd>
    <dt>{t("posShift.sales")}</dt><dd><bdi>{value.salesTotal}</bdi> ({value.salesCount})</dd>
    <dt>{t("posShift.refunds")}</dt><dd><bdi>{value.refundsTotal}</bdi> ({value.returnsCount})</dd>
    <dt>{t("posShift.expected")}</dt><dd><bdi>{value.expectedCash}</bdi></dd>
    {value.countedCash !== null && <><dt>{t("posShift.counted")}</dt><dd><bdi>{value.countedCash}</bdi></dd></>}
    {value.variance !== null && <><dt>{t("posShift.variance")}</dt><dd><bdi>{value.variance}</bdi></dd></>}
    {value.closingNote && <><dt>{t("posShift.note")}</dt><dd>{value.closingNote}</dd></>}
    {value.varianceJournal && <><dt>{t("posShift.varianceJournal")}</dt><dd><bdi>{value.varianceJournal.documentNumber}</bdi> · <bdi>{value.varianceJournal.documentDate}</bdi></dd></>}
  </dl>;

  const current = loaded === cashBankAccountId ? shift : null;
  const mine = current?.openedBy.id === userId;
  return <details className="panel pos-shift-panel" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t("posShift.title")}{current ? ` · ${t("posShift.openState")}` : ""}</summary>
    <p>{t("posShift.description")}</p>
    {!cashBankAccountId ? <p>{t("posShift.noAccount")}</p>
      : loadError ? <div role="alert"><p>{t("pos.loadError")}</p><Button variant="secondary" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>
      : loaded !== cashBankAccountId ? <Spinner label={t("common.loading")} />
      : <div className="document-form">
        <p><bdi>{cashBankAccountLabel}</bdi></p>
        {error && <div className="form-error" role="alert">{error}</div>}
        {current ? <>
          {report(current)}
          {!mine && <p role="status">{t("posShift.heldByOther")}</p>}
          {canManage && mine && <fieldset disabled={busy}>
            <label><span>{t("posShift.counted")}</span><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
            <label><span>{t("posShift.note")}</span><input maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></label>
            <p>{t("posShift.noteHint")}</p>
            <p>{t("posShift.varianceHint")}</p>
            <div className="form-actions"><Button type="button" onClick={() => void close()}>{busy ? t("common.saving") : t("posShift.close")}</Button></div>
          </fieldset>}
        </> : <>
          <p>{t("posShift.none")}</p>
          {canManage && <fieldset disabled={busy}>
            <label><span>{t("posShift.openingFloat")}</span><input inputMode="decimal" placeholder="0.0000" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
            <div className="form-actions"><Button type="button" onClick={() => void open()}>{busy ? t("common.saving") : t("posShift.open")}</Button></div>
          </fieldset>}
        </>}
        {lastClosed && <section aria-labelledby="pos-shift-z"><h3 id="pos-shift-z">{t("posShift.zReport")}</h3>{report(lastClosed)}</section>}
      </div>}
  </details>;
}
