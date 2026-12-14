import { type FormEvent, useEffect, useState } from "react";
import { api } from "./api";
import { localizedReferenceName, useI18n } from "./i18n";
import type { CashBankAccount, ListResponse, PaymentMethod } from "./types";
import { Button } from "./ui";

export type SourceDocumentStatus = "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED";
export type SourceFinancialState = {
  accrual: { documentNumber: string; status: SourceDocumentStatus; documentDate: string } | null;
  payment: { id: string; documentNumber: string; status: SourceDocumentStatus } | null;
};
export type SourcePaymentRequest = { documentDate: string; cashBankAccountId: string; paymentMethodId: string; referenceNumber: string | null };

type Props = {
  /** Used for element ids; must be unique on the page. */
  id: string;
  financial: SourceFinancialState | null | undefined;
  /** The source document is approved and may receive its accrual. */
  canPost: boolean;
  /** The source document carries a live accrual. */
  canFulfill: boolean;
  /** Payroll posts on the period end; expense claims ask for the date. */
  askPostDate: boolean;
  canViewTreasury: boolean;
  locked: boolean;
  postHint: string;
  onPost: (documentDate: string | null) => void;
  onReverse: (reversalDate: string) => void;
  onPreparePayment: (request: SourcePaymentRequest) => void;
};

/** Maps a fulfilment failure reason to a dedicated message; null keeps the page's generic error. */
export function sourceFinanceErrorKey(reason: string | undefined) {
  if (!reason) return null;
  if (reason.includes("ACCOUNTING_DEFAULT_MAPPING")) return "sourceFinance.error.mapping" as const;
  if (reason.includes("FISCAL_PERIOD") || reason.includes("PERIOD_")) return "sourceFinance.error.period" as const;
  if (reason.includes("PAYMENT_EXISTS")) return "sourceFinance.error.paymentExists" as const;
  return null;
}

const today = () => new Date().toISOString().slice(0, 10);
const settled = (status: SourceDocumentStatus | undefined) => status === "CANCELLED" || status === "REVERSED";

// ADR-030: the accrual and the draft voucher are owned by Core Accounting and Payments;
// this panel only shows their state and issues the source module's commands.
export function SourceFinancePanel(props: Props) {
  const { t } = useI18n();
  const { financial, locked } = props;
  const [postDate, setPostDate] = useState(today);
  const [reversalDate, setReversalDate] = useState(today);
  const [paymentDate, setPaymentDate] = useState(today);
  const [cashBankAccountId, setCashBankAccountId] = useState("");
  const [paymentMethodId, setPaymentMethodId] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [treasury, setTreasury] = useState<{ accounts: CashBankAccount[]; methods: PaymentMethod[] } | null>(null);
  const [treasuryError, setTreasuryError] = useState(false);
  const livePayment = financial?.payment && !settled(financial.payment.status) ? financial.payment : null;
  const showPayment = props.canFulfill && !livePayment && props.canViewTreasury;

  useEffect(() => {
    if (!showPayment) return;
    const controller = new AbortController();
    void Promise.all([
      api<ListResponse<CashBankAccount>>("/cash-bank-accounts?page=1&pageSize=100", { signal: controller.signal }),
      api<{ data: PaymentMethod[] }>("/payment-methods", { signal: controller.signal }),
    ]).then(([accounts, methods]) => {
      if (!controller.signal.aborted) setTreasuryError(false);
      if (!controller.signal.aborted) setTreasury({ accounts: accounts.data.filter(row => row.isActive), methods: methods.data.filter(row => row.isActive) });
    }).catch(() => { if (!controller.signal.aborted) setTreasuryError(true); });
    return () => controller.abort();
  }, [showPayment]);

  const method = treasury?.methods.find(row => row.id === paymentMethodId);
  function preparePayment(event: FormEvent) {
    event.preventDefault();
    if (locked || !cashBankAccountId || !paymentMethodId || !paymentDate) return;
    if (method?.requiresReference && !referenceNumber.trim()) return;
    props.onPreparePayment({ documentDate: paymentDate, cashBankAccountId, paymentMethodId, referenceNumber: referenceNumber.trim() || null });
  }
  const status = (value: SourceDocumentStatus) => t(`sourceFinance.documentStatus.${value}`);

  return <section className="source-finance-panel" aria-labelledby={`${props.id}-finance-title`}>
    <h3 id={`${props.id}-finance-title`}>{t("sourceFinance.title")}</h3>
    <dl className="source-finance-state">
      <div><dt>{t("sourceFinance.accrual")}</dt><dd>{financial?.accrual
        ? `${financial.accrual.documentNumber} · ${status(financial.accrual.status)} · ${financial.accrual.documentDate.slice(0, 10)}`
        : t("sourceFinance.none")}</dd></div>
      <div><dt>{t("sourceFinance.payment")}</dt><dd>{financial?.payment
        ? `${financial.payment.documentNumber} · ${status(financial.payment.status)}`
        : t("sourceFinance.none")}</dd></div>
    </dl>

    {props.canPost && <form onSubmit={event => { event.preventDefault(); if (!locked) props.onPost(props.askPostDate ? postDate : null); }}>
      <fieldset disabled={locked} className="form-grid">
        <legend>{t("sourceFinance.post")}</legend>
        <p>{props.postHint}</p>
        {props.askPostDate && <label>{t("sourceFinance.documentDate")}<input type="date" required value={postDate} onChange={event => setPostDate(event.target.value)} /></label>}
        <Button type="submit">{t("sourceFinance.post")}</Button>
      </fieldset>
    </form>}

    {props.canFulfill && livePayment && <p role="note">{t("sourceFinance.paymentPrepared")}</p>}
    {props.canFulfill && !props.canViewTreasury && !livePayment && <p role="note">{t("sourceFinance.treasuryUnavailable")}</p>}
    {showPayment && <form onSubmit={preparePayment}>
      <fieldset disabled={locked || !treasury} className="form-grid">
        <legend>{t("sourceFinance.preparePayment")}</legend>
        <p>{t("sourceFinance.paymentHint")}</p>
        {treasuryError && <p role="alert">{t("sourceFinance.treasuryError")}</p>}
        <label>{t("sourceFinance.paymentDate")}<input type="date" required value={paymentDate} onChange={event => setPaymentDate(event.target.value)} /></label>
        <label>{t("sourceFinance.cashBank")}<select required value={cashBankAccountId} onChange={event => setCashBankAccountId(event.target.value)}>
          <option value="">{t("sourceFinance.choose")}</option>
          {treasury?.accounts.map(row => <option key={row.id} value={row.id}>{row.code} · {localizedReferenceName(row)}</option>)}
        </select></label>
        <label>{t("sourceFinance.paymentMethod")}<select required value={paymentMethodId} onChange={event => setPaymentMethodId(event.target.value)}>
          <option value="">{t("sourceFinance.choose")}</option>
          {treasury?.methods.map(row => <option key={row.id} value={row.id}>{row.code} · {row.nameAr}</option>)}
        </select></label>
        <label>{t("sourceFinance.reference")}<input maxLength={100} required={Boolean(method?.requiresReference)} value={referenceNumber} onChange={event => setReferenceNumber(event.target.value)} /></label>
        <Button type="submit">{t("sourceFinance.preparePayment")}</Button>
      </fieldset>
    </form>}

    {props.canFulfill && <form onSubmit={event => { event.preventDefault(); if (!locked && !livePayment) props.onReverse(reversalDate); }}>
      <fieldset disabled={locked || Boolean(livePayment)} className="form-grid">
        <legend>{t("sourceFinance.reverse")}</legend>
        <p>{t("sourceFinance.reverseHint")}</p>
        <label>{t("sourceFinance.reversalDate")}<input type="date" required value={reversalDate} onChange={event => setReversalDate(event.target.value)} /></label>
        <Button type="submit" variant="secondary">{t("sourceFinance.reverse")}</Button>
      </fieldset>
    </form>}
  </section>;
}
