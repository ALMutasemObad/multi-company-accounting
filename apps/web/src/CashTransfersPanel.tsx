import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { documentCommandDialog, useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { companyCalendarDate } from "./company-calendar-date";
import { allows, requestIfAllowed, requestValue } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import { exchangeRateForDocumentDate } from "./currency-rates";
import { exchangeRateForCurrency, formatMoney, statusLabel, toMoney, toRate } from "./domain";
import { endpointPermissionPolicies } from "./endpoint-permissions";
import { localizedReferenceName, translate as t } from "./i18n";
import { cashTransferPermissionPolicies } from "./treasury-permission-policies";
import type { CashBankAccount, Currency, FiscalPeriod, ListResponse } from "./types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;
type DocumentStatus = "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED";
export type CashTransfer = {
  id: string;
  document: { id: string; documentNumber: string | null; documentDate: string; description: string; status: DocumentStatus; fiscalPeriodId: string; version: number };
  fromCashBankAccountId: string;
  toCashBankAccountId: string;
  currencyId: string;
  exchangeRate: string;
  amount: string;
  baseAmount: string;
  referenceNumber: string | null;
  notes: string | null;
};

const decimalScale = (value: string, scale: number) => {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [whole = "0", fraction = ""] = trimmed.split(".");
  if (fraction.length > scale) return null;
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt((fraction + "0".repeat(scale)).slice(0, scale));
};

/**
 * ADR-070: the base amount the server will store, amount × rate rounded half up
 * to four decimals, so the form shows what will be posted. Null for bad input.
 */
export function transferBaseAmount(amount: string, exchangeRate: string) {
  const scaledAmount = decimalScale(amount, 4);
  const scaledRate = decimalScale(exchangeRate, 8);
  if (scaledAmount === null || scaledRate === null || scaledAmount <= 0n || scaledRate <= 0n) return null;
  const product = scaledAmount * scaledRate; // twelve decimals
  const rounded = (product + 50_000_000n) / 100_000_000n; // half up to four
  return `${rounded / 10_000n}.${(rounded % 10_000n).toString().padStart(4, "0")}`;
}

/** The two sides of a transfer must be different cash or bank accounts. */
export function transferSidesValid(fromId: string, toId: string) {
  return Boolean(fromId && toId && fromId !== toId);
}

const todayIso = () => new Date().toISOString().slice(0, 10);
const message = (cause: unknown) => cause instanceof Error ? cause.message : t("cashTransfers.error");

// ADR-070: a transfer moves one currency between two of the company's cash or bank accounts.
export function CashTransfersPanel({ notify }: { notify: Notice }) {
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const policies = cashTransferPermissionPolicies;
  const [items, setItems] = useState<CashTransfer[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [accounts, setAccounts] = useState<CashBankAccount[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [periods, setPeriods] = useState<FiscalPeriod[]>([]);
  const [form, setForm] = useState<CashTransfer | "new" | null>(null);
  const [busy, setBusy] = useState("");

  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), pageSize: "10", ...(status ? { status } : {}) });
    Promise.all([
      api<ListResponse<CashTransfer>>(`/cash-transfers?${query}`),
      requestIfAllowed(permissionSet, endpointPermissionPolicies.cashBankAccounts, () => api<ListResponse<CashBankAccount>>("/cash-bank-accounts?page=1&pageSize=100")),
      requestIfAllowed(permissionSet, endpointPermissionPolicies.currencies, () => api<{ data: Currency[] }>("/currencies")),
      requestIfAllowed(permissionSet, endpointPermissionPolicies.fiscalPeriods, () => api<ListResponse<FiscalPeriod>>("/fiscal-periods?page=1&pageSize=100")),
    ]).then(([list, cashBanks, currencyList, periodList]) => {
      if (!active) return;
      setItems(list.data); setMeta(list.meta); setError("");
      setAccounts(requestValue(cashBanks)?.data ?? []);
      setCurrencies(requestValue(currencyList)?.data ?? []);
      setPeriods(requestValue(periodList)?.data ?? []);
    }).catch((cause: unknown) => { if (active) setError(message(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, permissionSet, status, revision]);
  const load = useCallback(() => { setLoading(true); setRevision((value) => value + 1); }, []);

  const accountLabel = useCallback((id: string) => {
    const account = accounts.find((item) => item.id === id);
    return account ? `${account.code} — ${localizedReferenceName(account)}` : "—";
  }, [accounts]);
  const currencyCode = useCallback((id: string) => currencies.find((item) => item.id === id)?.code ?? "", [currencies]);

  async function command(item: CashTransfer, action: "post" | "cancel" | "reverse") {
    const policy = action === "cancel" ? policies.manage : policies.post;
    if (!allows(permissionSet, policy)) return;
    const answer = await askAction(documentCommandDialog(t, action, item.document.documentNumber ?? item.document.description, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const body: Record<string, unknown> = { version: item.document.version, ...(action !== "post" ? { reason: answer.reason } : {}), ...(action === "reverse" ? { reversalDate: answer.date } : {}) };
    setBusy(item.id);
    try {
      await api(`/cash-transfers/${item.id}/${action}`, {
        method: "POST",
        body: JSON.stringify(body),
        ...(action === "cancel" ? {} : { idempotencyKey: idempotencyKey(`cash-transfer-${action}`, item.id) }),
      });
      notify(t(action === "post" ? "cashTransfers.posted" : action === "cancel" ? "cashTransfers.cancelled" : "cashTransfers.reversed"));
      load();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(""); }
  }

  return <div className="cash-transfers-panel">
    <div className="toolbar treasury-filters">
      <select aria-label={t("cashTransfers.statusFilter")} value={status} onChange={(event) => { setLoading(true); setPage(1); setStatus(event.target.value); }}>
        <option value="">{t("cashTransfers.statusFilter")}</option>
        {(["DRAFT", "POSTED", "REVERSED", "CANCELLED"] as const).map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}
      </select>
      <Can policy={policies.manage}><Button icon="plus" onClick={() => setForm("new")}>{t("cashTransfers.new")}</Button></Can>
    </div>
    <p className="muted">{t("cashTransfers.description")}</p>
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void load()}>{t("pages.accounts.030")}</Button></div>
      : loading ? <Spinner label={t("cashTransfers.loading")} />
      : !items.length ? <EmptyState title={t("cashTransfers.empty")} description={t("cashTransfers.emptyHint")} action={<Can policy={policies.manage}><Button icon="plus" onClick={() => setForm("new")}>{t("cashTransfers.new")}</Button></Can>} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("cashTransfers.number")}</th><th>{t("cashTransfers.date")}</th><th>{t("cashTransfers.from")}</th><th>{t("cashTransfers.to")}</th><th>{t("cashTransfers.amount")}</th><th>{t("cashTransfers.statusLabel")}</th><th></th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}>
          <td><strong dir="ltr">{item.document.documentNumber ?? "—"}</strong><small>{item.document.description}</small></td>
          <td dir="ltr">{item.document.documentDate}</td>
          <td>{accountLabel(item.fromCashBankAccountId)}</td>
          <td>{accountLabel(item.toCashBankAccountId)}</td>
          <td dir="ltr">{formatMoney(item.amount)} {currencyCode(item.currencyId)}</td>
          <td><span className={`status-chip ${item.document.status.toLowerCase()}`}>{statusLabel(item.document.status)}</span></td>
          <td><div className="inline-actions">
            {item.document.status === "DRAFT" && <Can policy={policies.manage}><Button variant="ghost" icon="edit" disabled={busy === item.id} onClick={() => setForm(item)}>{t("pages.accounts.048")}</Button><Button variant="ghost" icon="ban" disabled={busy === item.id} onClick={() => void command(item, "cancel")}>{t("cashTransfers.cancel")}</Button></Can>}
            {item.document.status === "DRAFT" && <Can policy={policies.post}><Button variant="secondary" disabled={busy === item.id} onClick={() => void command(item, "post")}>{t("cashTransfers.post")}</Button></Can>}
            {item.document.status === "POSTED" && <Can policy={policies.post}><Button variant="ghost" disabled={busy === item.id} onClick={() => void command(item, "reverse")}>{t("cashTransfers.reverse")}</Button></Can>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    <Pagination {...meta} page={page} onChange={(next) => { setLoading(true); setPage(next); }} />
    {form && allows(permissionSet, policies.manage) && <CashTransferForm transfer={form === "new" ? null : form} accounts={accounts} currencies={currencies} periods={periods} onClose={() => setForm(null)} onSaved={async () => { const created = form === "new"; setForm(null); notify(t(created ? "cashTransfers.created" : "cashTransfers.saved")); load(); }} />}
    {actionDialog}
  </div>;
}

function CashTransferForm({ transfer, accounts, currencies, periods, onClose, onSaved }: { transfer: CashTransfer | null; accounts: CashBankAccount[]; currencies: Currency[]; periods: FiscalPeriod[]; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const activeAccounts = useMemo(() => accounts.filter((item) => item.isActive || item.id === transfer?.fromCashBankAccountId || item.id === transfer?.toCashBankAccountId), [accounts, transfer]);
  const openPeriods = useMemo(() => periods.filter((item) => item.status !== "CLOSED"), [periods]);
  const [documentDate, setDocumentDate] = useState(transfer?.document.documentDate ?? todayIso());
  const [fiscalPeriodId, setPeriod] = useState(transfer?.document.fiscalPeriodId ?? "");
  const [description, setDescription] = useState(transfer?.document.description ?? "");
  const [fromId, setFrom] = useState(transfer?.fromCashBankAccountId ?? "");
  const [toId, setTo] = useState(transfer?.toCashBankAccountId ?? "");
  const initialCurrency = transfer ? currencies.find((item) => item.id === transfer.currencyId) : currencies.find((item) => item.isBase) ?? currencies[0];
  const [currencyId, setCurrency] = useState(transfer?.currencyId ?? initialCurrency?.id ?? "");
  const [exchangeRate, setRate] = useState(transfer?.exchangeRate ?? (exchangeRateForCurrency(initialCurrency) || "1.00000000"));
  const [amount, setAmount] = useState(transfer?.amount ?? "");
  const [referenceNumber, setReference] = useState(transfer?.referenceNumber ?? "");
  const [notes, setNotes] = useState(transfer?.notes ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const currency = currencies.find((item) => item.id === currencyId);
  const baseAmount = transferBaseAmount(amount, exchangeRate || "0");

  // The period follows the date until the user picks one.
  const periodId = fiscalPeriodId || openPeriods.find((item) => item.startDate <= documentDate && documentDate <= item.endDate)?.id || "";

  async function changeCurrency(id: string, date = documentDate) {
    setCurrency(id);
    const selected = currencies.find((item) => item.id === id);
    try { setRate(await exchangeRateForDocumentDate(selected, date)); }
    catch { setRate(exchangeRateForCurrency(selected)); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, cashTransferPermissionPolicies.manage)) return;
    if (!transferSidesValid(fromId, toId)) { setError(t("cashTransfers.sameAccount")); return; }
    if (!periodId || !currencyId || !description.trim()) { setError(t("cashTransfers.incomplete")); return; }
    if (baseAmount === null) { setError(t("cashTransfers.invalidAmount")); return; }
    setSaving(true); setError("");
    const payload = {
      fiscalPeriodId: periodId, documentDate, description: description.trim(), fromCashBankAccountId: fromId, toCashBankAccountId: toId,
      currencyId, exchangeRate: toRate(exchangeRate), amount: toMoney(amount),
      referenceNumber: referenceNumber.trim() || null, notes: notes.trim() || null,
    };
    try {
      await api(transfer ? `/cash-transfers/${transfer.id}` : "/cash-transfers", {
        method: transfer ? "PATCH" : "POST",
        body: JSON.stringify(transfer ? { ...payload, version: transfer.document.version } : payload),
      });
      onSaved();
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }

  const accountOption = (item: CashBankAccount) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>;
  return <Modal title={transfer ? t("cashTransfers.edit") : t("cashTransfers.new")} description={t("cashTransfers.formHint")} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{t("cashTransfers.date")}</span><input type="date" value={documentDate} onChange={(event) => { setDocumentDate(event.target.value); setPeriod(""); if (currencyId) void changeCurrency(currencyId, event.target.value); }} required /></label>
        <label><span>{t("cashTransfers.period")}</span><select value={periodId} onChange={(event) => setPeriod(event.target.value)} required><option value="">{t("pages.customers.044")}</option>{openPeriods.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label><span>{t("cashTransfers.from")}</span><select value={fromId} onChange={(event) => setFrom(event.target.value)} required><option value="">{t("pages.customers.044")}</option>{activeAccounts.map(accountOption)}</select></label>
        <label><span>{t("cashTransfers.to")}</span><select value={toId} onChange={(event) => setTo(event.target.value)} required><option value="">{t("pages.customers.044")}</option>{activeAccounts.filter((item) => item.id !== fromId).map(accountOption)}</select></label>
        <label><span>{t("cashTransfers.currency")}</span><select value={currencyId} onChange={(event) => void changeCurrency(event.target.value)} required>{currencies.map((item) => <option key={item.id} value={item.id}>{item.code}</option>)}</select></label>
        <label><span>{t("cashTransfers.exchangeRate")}</span><input dir="ltr" inputMode="decimal" value={exchangeRate} onChange={(event) => setRate(event.target.value)} readOnly={Boolean(currency?.isBase)} required /></label>
        <label><span>{t("cashTransfers.amount")}</span><input dir="ltr" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} required /></label>
        <label><span>{t("cashTransfers.baseAmount")}</span><input dir="ltr" value={baseAmount ?? ""} readOnly /></label>
        <label className="full"><span>{t("cashTransfers.descriptionField")}</span><input value={description} maxLength={500} onChange={(event) => setDescription(event.target.value)} required /></label>
        <label><span>{t("cashTransfers.reference")}</span><input dir="ltr" value={referenceNumber} maxLength={100} onChange={(event) => setReference(event.target.value)} /></label>
        <label><span>{t("cashTransfers.notes")}</span><input value={notes} maxLength={1000} onChange={(event) => setNotes(event.target.value)} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button><Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("pages.accounts.067")}</Button></div>
    </form>
  </Modal>;
}
