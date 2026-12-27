import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { localizedReferenceName, translate as t } from "../i18n";
import { api, ApiError } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import { exchangeRateForDocumentDate, missingDatedRateMessage } from "../currency-rates";
import { allocationsTotal, exchangeRateForCurrency, formatMoney, toMoney, toRate, validatePaymentDraft } from "../domain";
import type { Payment, PaymentAllocation } from "../types";
import { Button, Icon, Modal } from "../ui";
import type { References } from "./payments-page-shared";

export function PaymentForm({
  payment,
  references,
  onClose,
  onSaved,
}: {
  payment: Payment | null;
  references: References;
  onClose: () => void;
  onSaved: (payment: Payment) => void;
}) {
  const { permissionSet } = useAuthorization();
  const [counterpartyType, setCounterpartyType] = useState<"supplier" | "account">(
    payment?.counterAccountId ? "account" : "supplier",
  );
  const [supplierId, setSupplierId] = useState(payment?.supplierId ?? "");
  const [counterAccountId, setCounterAccountId] = useState(payment?.counterAccountId ?? "");
  const [amount, setAmount] = useState(payment?.amount ?? "");
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ?? "1.00000000");
  const [methodId, setMethodId] = useState(payment?.paymentMethodId ?? "");
  const [currencyId, setCurrencyId] = useState(payment?.currencyId ?? "");
  const [documentDate, setDocumentDate] = useState(() => payment?.document.documentDate ?? new Date().toISOString().slice(0, 10));
  const [counterpartyName, setCounterpartyName] = useState(
    payment?.counterpartyNameSnapshot ?? "",
  );
  const [allocations, setAllocations] = useState<PaymentAllocation[]>(payment?.allocations ?? []);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const selectedSupplier = references.suppliers.find((item) => item.id === supplierId);
  const selectedMethod = references.methods.find((item) => item.id === methodId);
  const allocationTotal = useMemo(() => allocationsTotal(allocations), [allocations]);
  const openInvoices = references.purchaseInvoices.filter((invoice) => invoice.supplierId === supplierId && invoice.currencyId === currencyId);

  if (!currencyId && references.currencies[0]) {
    setCurrencyId(references.currencies[0].id);
    setExchangeRate(exchangeRateForCurrency(references.currencies[0]));
  }

  async function selectCurrency(id: string, date = documentDate) {
    const selected = references.currencies.find((item) => item.id === id);
    setCurrencyId(id);
    try {
      setExchangeRate(await exchangeRateForDocumentDate(selected, date));
      setErrors((current) => current.filter((message) => message !== missingDatedRateMessage()));
    } catch {
      setExchangeRate("");
      setErrors([missingDatedRateMessage()]);
    }
  }

  function changeDocumentDate(value: string) {
    setDocumentDate(value);
    if (currencyId) void selectCurrency(currencyId, value);
  }

  function addAllocation() {
    setAllocations((current) => [
      ...current,
      { payableItemId: "", allocatedAmount: "" },
    ]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allows(permissionSet, payment ? actionPermissionPolicies.payments.update : actionPermissionPolicies.payments.create)) return;
    const clientErrors = validatePaymentDraft({
      supplierId: counterpartyType === "supplier" ? supplierId : "",
      counterAccountId: counterpartyType === "account" ? counterAccountId : "",
      amount,
      exchangeRate,
      allocations,
    });
    if (clientErrors.length) {
      setErrors(clientErrors);
      return;
    }
    setSaving(true);
    setErrors([]);
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const payload = {
      fiscalPeriodId: value("fiscalPeriodId"),
      documentDate: value("documentDate"),
      description: value("description"),
      supplierId: counterpartyType === "supplier" ? supplierId : null,
      counterAccountId: counterpartyType === "account" ? counterAccountId : null,
      cashBankAccountId: value("cashBankAccountId"),
      paymentMethodId: methodId,
      currencyId,
      exchangeRate: toRate(exchangeRate),
      amount: toMoney(amount),
      referenceNumber: value("referenceNumber") || null,
      counterpartyName:
        counterpartyName || localizedReferenceName(selectedSupplier) || t("pages.payments.044"),
      ...(value("counterpartyTaxNumber")
        ? { counterpartyTaxNumber: value("counterpartyTaxNumber") }
        : payment
          ? {}
          : { counterpartyTaxNumber: null }),
      counterpartyAddress: value("counterpartyAddress") || null,
      notes: value("notes") || null,
      allocations: allocations.map((allocation) => ({
        payableItemId: allocation.payableItemId,
        allocatedAmount: toMoney(allocation.allocatedAmount),
      })),
      ...(payment ? { version: payment.document.version } : {}),
    };
    try {
      const result = await api<Payment>(
        payment ? `/payments/${payment.id}` : "/payments",
        { method: payment ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      onSaved(result);
    } catch (cause) {
      setErrors([cause instanceof ApiError ? cause.message : t("pages.payments.045")]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={payment ? t("pages.payments.046", { value1: payment.document.documentNumber }) : t("pages.payments.047")}
      description={t("pages.payments.048")}
      onClose={onClose}
      wide
    >
      <form className="form-grid payment-form" onSubmit={submit}>
        {errors.length > 0 && (
          <div className="form-error full" role="alert">
            {errors.map((error) => <p key={error}>{error}</p>)}
          </div>
        )}
        <label>
          <span>{t("pages.payments.049")}</span>
          <select name="fiscalPeriodId" defaultValue={payment?.document.fiscalPeriodId} required>
            <option value="">{t("pages.manual-journals.047")}</option>
            {references.periods.map((period) => (
              <option key={period.id} value={period.id}>{period.name} — {period.startDate}{t("pages.payments.051")}{period.endDate}</option>
            ))}
          </select>
        </label>
        <label><span>{t("pages.payments.052")}</span><input name="documentDate" type="date" value={documentDate} onChange={(event) => changeDocumentDate(event.target.value)} required /></label>
        <label className="full"><span>{t("pages.payments.053")}</span><input name="description" defaultValue={payment?.document.description} maxLength={500} required /></label>

        <fieldset className="full segmented-field">
          <legend>{t("pages.payments.054")}</legend>
          <div className="segmented">
            <button type="button" className={counterpartyType === "supplier" ? "selected" : ""} onClick={() => { setCounterpartyType("supplier"); setCounterAccountId(""); setCounterpartyName(""); }}>{t("pages.payments.055")}</button>
            <button type="button" className={counterpartyType === "account" ? "selected" : ""} onClick={() => { setCounterpartyType("account"); setSupplierId(""); setCounterpartyName(""); setAllocations([]); }}>{t("pages.payments.056")}</button>
          </div>
        </fieldset>
        {counterpartyType === "supplier" ? (
          <label className="full">
            <span>{t("pages.payments.057")}</span>
            <select
              value={supplierId}
              onChange={(event) => {
                const nextId = event.target.value;
                const nextSupplier = references.suppliers.find(
                  (item) => item.id === nextId,
                );
                setSupplierId(nextId);
                setCounterpartyName(localizedReferenceName(nextSupplier) ?? "");
              }}
              required
            >
              <option value="">{t("pages.payments.058")}</option>
              {references.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.code} — {localizedReferenceName(supplier)}</option>)}
            </select>
          </label>
        ) : (
          <label className="full">
            <span>{t("pages.payments.059")}</span>
            <select value={counterAccountId} onChange={(event) => setCounterAccountId(event.target.value)} required>
              <option value="">{t("pages.customers.044")}</option>
              {references.accounts.map((account) => <option key={account.id} value={account.id}>{account.code} — {localizedReferenceName(account)}</option>)}
            </select>
          </label>
        )}
        <label><span>{t("pages.payments.061")}</span><select name="cashBankAccountId" defaultValue={payment?.cashBankAccountId} required><option value="">{t("pages.customers.044")}</option>{references.cashBanks.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)} ({item.accountType === "BANK" ? t("pages.payments.062") : t("pages.payments.063")})</option>)}</select></label>
        <label><span>{t("pages.payments.064")}</span><select value={methodId} onChange={(event) => setMethodId(event.target.value)} required><option value="">{t("pages.payments.065")}</option>{references.methods.map((item) => <option key={item.id} value={item.id}>{localizedReferenceName(item)}</option>)}</select></label>
        <label><span>{t("pages.payments.066")}</span><select value={currencyId} onChange={(event) => void selectCurrency(event.target.value)} required><option value="">{t("pages.payments.067")}</option>{references.currencies.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}</select></label>
        <label><span>{t("pages.payments.068")}</span><input value={exchangeRate} onChange={(event) => setExchangeRate(event.target.value)} inputMode="decimal" dir="ltr" placeholder="1.00000000" required /></label>
        <label><span>{t("pages.payments.069")}</span><input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" dir="ltr" placeholder="0.0000" required /></label>
        <label><span>{t("pages.payments.070")}{selectedMethod?.requiresReference && "*"}</span><input name="referenceNumber" defaultValue={payment?.referenceNumber ?? ""} maxLength={100} required={selectedMethod?.requiresReference} /></label>
        <label><span>{t("pages.payments.071")}</span><input name="counterpartyName" value={counterpartyName} onChange={(event) => setCounterpartyName(event.target.value)} maxLength={200} required /></label>
        <label><span>{t("pages.payments.072")}</span><input name="counterpartyTaxNumber" dir="ltr" maxLength={64} placeholder={payment?.counterpartyTaxMasked ?? ""} /></label>
        <label className="full"><span>{t("pages.payments.073")}</span><input name="counterpartyAddress" defaultValue={payment?.counterpartyAddressSnapshot ?? ""} maxLength={500} /></label>
        <label className="full"><span>{t("pages.payments.074")}</span><textarea name="notes" defaultValue={payment?.notes ?? ""} maxLength={1000} rows={3} /></label>

        <fieldset className="full allocations-field" hidden={counterpartyType !== "supplier"}>
          <legend>{t("pages.payments.075")}</legend>
          <div className="allocation-heading">
            <p>{t("pages.payments.076")}</p>
            <Button type="button" variant="secondary" icon="plus" onClick={addAllocation}>{t("pages.payments.077")}</Button>
          </div>
          {allocations.length === 0 ? (
            <div className="compact-empty">{t("validation.payment.allocationsRequired")}</div>
          ) : (
            <div className="allocation-list">
              {allocations.map((allocation, index) => (
                <div className="allocation-row" key={allocation.id ?? index}>
                  <label><span>{t("pages.payments.079")}</span><select value={allocation.payableItemId} onChange={(event) => { const selectedInvoice = openInvoices.find((invoice) => invoice.payableItemId === event.target.value); setAllocations((current) => current.map((item, i) => i === index ? { ...item, payableItemId: event.target.value, allocatedAmount: selectedInvoice ? selectedInvoice.outstandingAmount : item.allocatedAmount } : item)); }}><option value="">{t("pages.payments.080")}</option>{openInvoices.map((invoice) => <option key={invoice.id} value={invoice.payableItemId ?? ""}>{invoice.document.documentNumber}{invoice.supplierInvoiceNumber ? t("pages.payments.081", { value1: invoice.supplierInvoiceNumber }) : ""}{t("pages.payments.082")}{formatMoney(invoice.outstandingAmount)}</option>)}</select></label>
                  <label><span>{t("pages.dashboard.039")}</span><input dir="ltr" inputMode="decimal" value={allocation.allocatedAmount} onChange={(event) => setAllocations((current) => current.map((item, i) => i === index ? { ...item, allocatedAmount: event.target.value } : item))} /></label>
                  <button type="button" className="icon-button danger-text" aria-label={t("pages.payments.083")} onClick={() => setAllocations((current) => current.filter((_, i) => i !== index))}><Icon name="trash" size={18} /></button>
                </div>
              ))}
            </div>
          )}
          <div className={`allocation-total ${allocations.length && Math.abs(allocationTotal - Number(amount || 0)) > 0.00005 ? "mismatch" : ""}`}>
            <span>{t("pages.payments.084")}</span>
            <strong>{formatMoney(allocationTotal)}</strong>
          </div>
        </fieldset>
        <div className="modal-actions full">
          <Button type="button" variant="secondary" onClick={onClose}>{t("pages.accounts.065")}</Button>
          <Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("pages.manual-journals.077")}</Button>
        </div>
      </form>
    </Modal>
  );
}
