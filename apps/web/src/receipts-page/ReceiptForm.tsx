import { localizedReferenceName, translate as t } from "../i18n";
import { FormEvent, useMemo, useState } from "react";
import { api, ApiError } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import {
  exchangeRateForDocumentDate,
  missingDatedRateMessage,
} from "../currency-rates";
import {
  allocationsTotal,
  exchangeRateForCurrency,
  formatMoney,
  toMoney,
  toRate,
  validateReceiptDraft,
} from "../domain";
import type { Receipt, ReceiptAllocation } from "../types";
import { Button, Icon, Modal } from "../ui";
import type { References } from "./receipts-page-shared";

export function ReceiptForm({
  receipt,
  references,
  onClose,
  onSaved,
}: {
  receipt: Receipt | null;
  references: References;
  onClose: () => void;
  onSaved: (receipt: Receipt) => void;
}) {
  const { permissionSet } = useAuthorization();
  const [counterpartyType, setCounterpartyType] = useState<"customer" | "account">(
    receipt?.counterAccountId ? "account" : "customer",
  );
  const [customerId, setCustomerId] = useState(receipt?.customerId ?? "");
  const [counterAccountId, setCounterAccountId] = useState(receipt?.counterAccountId ?? "");
  const [amount, setAmount] = useState(receipt?.amount ?? "");
  const [exchangeRate, setExchangeRate] = useState(receipt?.exchangeRate ?? "1.00000000");
  const [methodId, setMethodId] = useState(receipt?.paymentMethodId ?? "");
  const [currencyId, setCurrencyId] = useState(receipt?.currencyId ?? "");
  const [documentDate, setDocumentDate] = useState(() => receipt?.document.documentDate ?? new Date().toISOString().slice(0, 10));
  const [counterpartyName, setCounterpartyName] = useState(
    receipt?.counterpartyNameSnapshot ?? "",
  );
  const [allocations, setAllocations] = useState<ReceiptAllocation[]>(receipt?.allocations ?? []);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const selectedCustomer = references.customers.find((item) => item.id === customerId);
  const selectedMethod = references.methods.find((item) => item.id === methodId);
  const allocationTotal = useMemo(() => allocationsTotal(allocations), [allocations]);
  const eligibleInvoices = useMemo(
    () => references.openInvoices.filter(
      (invoice) => invoice.customerId === customerId && invoice.currencyId === currencyId && invoice.receivableItemId,
    ),
    [currencyId, customerId, references.openInvoices],
  );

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
      { receivableItemId: "", allocatedAmount: "" },
    ]);
  }

  function selectInvoice(index: number, receivableItemId: string) {
    const invoice = eligibleInvoices.find((item) => item.receivableItemId === receivableItemId);
    const otherTotal = allocations.reduce(
      (sum, item, itemIndex) => itemIndex === index ? sum : sum + Number(item.allocatedAmount || 0),
      0,
    );
    const remainingReceipt = Math.max(0, Number(amount || 0) - otherTotal);
    const suggestedAmount = invoice
      ? Math.min(remainingReceipt, Number(invoice.outstandingAmount))
      : 0;
    setAllocations((current) => current.map((item, itemIndex) => itemIndex === index
      ? { ...item, receivableItemId, allocatedAmount: receivableItemId ? toMoney(String(suggestedAmount)) : "" }
      : item));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allows(permissionSet, receipt ? actionPermissionPolicies.receipts.update : actionPermissionPolicies.receipts.create)) return;
    const clientErrors = validateReceiptDraft({
      customerId: counterpartyType === "customer" ? customerId : "",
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
      customerId: counterpartyType === "customer" ? customerId : null,
      counterAccountId: counterpartyType === "account" ? counterAccountId : null,
      cashBankAccountId: value("cashBankAccountId"),
      paymentMethodId: methodId,
      currencyId,
      exchangeRate: toRate(exchangeRate),
      amount: toMoney(amount),
      referenceNumber: value("referenceNumber") || null,
      counterpartyName:
        counterpartyName || localizedReferenceName(selectedCustomer) || t("pages.receipts.044"),
      ...(value("counterpartyTaxNumber")
        ? { counterpartyTaxNumber: value("counterpartyTaxNumber") }
        : receipt
          ? {}
          : { counterpartyTaxNumber: null }),
      counterpartyAddress: value("counterpartyAddress") || null,
      notes: value("notes") || null,
      allocations: allocations.map((allocation) => ({
        receivableItemId: allocation.receivableItemId,
        allocatedAmount: toMoney(allocation.allocatedAmount),
      })),
      ...(receipt ? { version: receipt.document.version } : {}),
    };
    try {
      const result = await api<Receipt>(
        receipt ? `/receipts/${receipt.id}` : "/receipts",
        { method: receipt ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      onSaved(result);
    } catch (cause) {
      setErrors([cause instanceof ApiError ? cause.message : t("pages.receipts.045")]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={receipt ? t("pages.payments.046", { value1: receipt.document.documentNumber }) : t("pages.receipts.047")}
      description={t("pages.payments.048")}
      onClose={onClose}
      wide
    >
      <form className="form-grid receipt-form" onSubmit={submit}>
        {errors.length > 0 && (
          <div className="form-error full" role="alert">
            {errors.map((error) => <p key={error}>{error}</p>)}
          </div>
        )}
        <label>
          <span>{t("pages.payments.049")}</span>
          <select name="fiscalPeriodId" defaultValue={receipt?.document.fiscalPeriodId} required>
            <option value="">{t("pages.manual-journals.047")}</option>
            {references.periods.map((period) => (
              <option key={period.id} value={period.id}>{period.name} — {period.startDate}{t("pages.payments.051")}{period.endDate}</option>
            ))}
          </select>
        </label>
        <label><span>{t("pages.payments.052")}</span><input name="documentDate" type="date" value={documentDate} onChange={(event) => changeDocumentDate(event.target.value)} required /></label>
        <label className="full"><span>{t("pages.payments.053")}</span><input name="description" defaultValue={receipt?.document.description} maxLength={500} required /></label>

        <fieldset className="full segmented-field">
          <legend>{t("pages.payments.054")}</legend>
          <div className="segmented">
            <button type="button" className={counterpartyType === "customer" ? "selected" : ""} onClick={() => { setCounterpartyType("customer"); setCounterAccountId(""); setCounterpartyName(""); }}>{t("pages.receipts.055")}</button>
            <button type="button" className={counterpartyType === "account" ? "selected" : ""} onClick={() => { setCounterpartyType("account"); setCustomerId(""); setCounterpartyName(""); setAllocations([]); }}>{t("pages.payments.056")}</button>
          </div>
        </fieldset>
        {counterpartyType === "customer" ? (
          <label className="full">
            <span>{t("pages.receipts.057")}</span>
            <select
              value={customerId}
              onChange={(event) => {
                const nextId = event.target.value;
                const nextCustomer = references.customers.find(
                  (item) => item.id === nextId,
                );
                setCustomerId(nextId);
                setCounterpartyName(localizedReferenceName(nextCustomer) ?? "");
              }}
              required
            >
              <option value="">{t("pages.receipts.058")}</option>
              {references.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.code} — {localizedReferenceName(customer)}</option>)}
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
        <label><span>{t("pages.payments.061")}</span><select name="cashBankAccountId" defaultValue={receipt?.cashBankAccountId} required><option value="">{t("pages.customers.044")}</option>{references.cashBanks.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)} ({item.accountType === "BANK" ? t("pages.payments.062") : t("pages.payments.063")})</option>)}</select></label>
        <label><span>{t("pages.payments.064")}</span><select value={methodId} onChange={(event) => setMethodId(event.target.value)} required><option value="">{t("pages.payments.065")}</option>{references.methods.map((item) => <option key={item.id} value={item.id}>{localizedReferenceName(item)}</option>)}</select></label>
        <label><span>{t("pages.payments.066")}</span><select value={currencyId} onChange={(event) => void selectCurrency(event.target.value)} required><option value="">{t("pages.payments.067")}</option>{references.currencies.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}</select></label>
        <label><span>{t("pages.payments.068")}</span><input value={exchangeRate} onChange={(event) => setExchangeRate(event.target.value)} inputMode="decimal" dir="ltr" placeholder="1.00000000" required /></label>
        <label><span>{t("pages.payments.069")}</span><input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" dir="ltr" placeholder="0.0000" required /></label>
        <label><span>{t("pages.payments.070")}{selectedMethod?.requiresReference && "*"}</span><input name="referenceNumber" defaultValue={receipt?.referenceNumber ?? ""} maxLength={100} required={selectedMethod?.requiresReference} /></label>
        <label><span>{t("pages.payments.071")}</span><input name="counterpartyName" value={counterpartyName} onChange={(event) => setCounterpartyName(event.target.value)} maxLength={200} required /></label>
        <label><span>{t("pages.payments.072")}</span><input name="counterpartyTaxNumber" dir="ltr" maxLength={64} placeholder={receipt?.counterpartyTaxMasked ?? ""} /></label>
        <label className="full"><span>{t("pages.payments.073")}</span><input name="counterpartyAddress" defaultValue={receipt?.counterpartyAddressSnapshot ?? ""} maxLength={500} /></label>
        <label className="full"><span>{t("pages.payments.074")}</span><textarea name="notes" defaultValue={receipt?.notes ?? ""} maxLength={1000} rows={3} /></label>

        <fieldset className="full allocations-field" hidden={counterpartyType !== "customer"}>
          <legend>{t("pages.receipts.075")}</legend>
          <div className="allocation-heading">
            <p>{t("pages.receipts.076")}</p>
            <Button type="button" variant="secondary" icon="plus" onClick={addAllocation}>{t("pages.payments.077")}</Button>
          </div>
          {allocations.length === 0 ? (
            <div className="compact-empty">{t("validation.receipt.allocationsRequired")}</div>
          ) : (
            <div className="allocation-list">
              {allocations.map((allocation, index) => (
                <div className="allocation-row" key={allocation.id ?? index}>
                  <label><span>{t("pages.receipts.079")}</span><select value={allocation.receivableItemId} onChange={(event) => selectInvoice(index, event.target.value)} required><option value="">{t("pages.purchase-invoices.069")}</option>{allocation.receivableItemId && !eligibleInvoices.some((invoice) => invoice.receivableItemId === allocation.receivableItemId) && <option value={allocation.receivableItemId}>{t("pages.receipts.081")}{allocation.receivableItemId}</option>}{eligibleInvoices.filter((invoice) => !allocations.some((item, itemIndex) => itemIndex !== index && item.receivableItemId === invoice.receivableItemId)).map((invoice) => <option key={invoice.id} value={invoice.receivableItemId ?? ""}>{invoice.document.documentNumber}{t("pages.receipts.082")}{formatMoney(invoice.outstandingAmount)} — {invoice.dueDate}</option>)}</select></label>
                  <label><span>{t("pages.dashboard.039")}</span><input dir="ltr" inputMode="decimal" value={allocation.allocatedAmount} onChange={(event) => setAllocations((current) => current.map((item, i) => i === index ? { ...item, allocatedAmount: event.target.value } : item))} required /></label>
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
