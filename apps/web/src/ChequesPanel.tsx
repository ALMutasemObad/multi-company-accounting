import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, downloadFile, idempotencyKey } from "./api";
import { allows, requestIfAllowed, requestValue } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import { formatMoney } from "./domain";
import { endpointPermissionPolicies } from "./endpoint-permissions";
import { localizedReferenceName, translate as t } from "./i18n";
import { chequePermissionPolicies } from "./treasury-permission-policies";
import type { CashBankAccount, Currency, ListResponse, Payment, Receipt } from "./types";
import { Button, EmptyState, Modal, Pagination, Spinner } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;
export type ChequeDirection = "INCOMING" | "OUTGOING";
export type ChequeStatus = "PENDING" | "DEPOSITED" | "CLEARED" | "RETURNED";
export type Cheque = {
  id: string;
  direction: ChequeDirection;
  status: ChequeStatus;
  chequeNumber: string;
  bankName: string | null;
  dueDate: string;
  currencyId: string;
  exchangeRate: string;
  amount: string;
  receiptId: string | null;
  paymentId: string | null;
  sourceDocumentNumber: string | null;
  sourceDocumentStatus: string | null;
  counterpartyName: string | null;
  holdingCashBankAccountId: string;
  bankCashBankAccountId: string | null;
  clearanceTransferId: string | null;
  clearanceDocumentNumber: string | null;
  depositedAt: string | null;
  clearedAt: string | null;
  returnedAt: string | null;
  returnReason: string | null;
  notes: string | null;
  version: number;
};
export type ChequeAction = "deposit" | "clear" | "return";

/**
 * ADR-071: what can be done to a cheque in its current state. Only incoming
 * cheques are deposited; open cheques can clear or come back returned.
 */
export function chequeActions(cheque: Pick<Cheque, "direction" | "status">): ChequeAction[] {
  if (cheque.status === "PENDING") return cheque.direction === "INCOMING" ? ["deposit", "clear", "return"] : ["clear", "return"];
  if (cheque.status === "DEPOSITED") return ["clear", "return"];
  return [];
}

/** Days until the due date (negative once overdue), counted in whole calendar days. */
export function chequeDaysToDue(dueDate: string, today: string) {
  const day = (value: string) => Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
  return Math.round((day(dueDate) - day(today)) / 86_400_000);
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export function chequesExportPath(filters: { status: string; direction: string }, format: "csv" | "xlsx" | "pdf") {
  const query = new URLSearchParams({ ...(filters.status ? { status: filters.status } : {}), ...(filters.direction ? { direction: filters.direction } : {}) });
  const suffix = query.toString();
  return `/cheques/export/${format}${suffix ? `?${suffix}` : ""}`;
}
const message = (cause: unknown) => cause instanceof Error ? cause.message : t("cheques.error");
const statusKeys = { PENDING: "cheques.statusPending", DEPOSITED: "cheques.statusDeposited", CLEARED: "cheques.statusCleared", RETURNED: "cheques.statusReturned" } as const;
const statusText = (status: ChequeStatus) => t(statusKeys[status]);

// ADR-071: post-dated cheques sit in a holding account until they clear.
export function ChequesPanel({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const policies = chequePermissionPolicies;
  const [items, setItems] = useState<Cheque[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [direction, setDirection] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [accounts, setAccounts] = useState<CashBankAccount[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [registering, setRegistering] = useState(false);
  const [acting, setActing] = useState<{ cheque: Cheque; action: "deposit" | "clear" } | null>(null);
  const [busy, setBusy] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), pageSize: "10", ...(status ? { status } : {}), ...(direction ? { direction } : {}) });
    Promise.all([
      api<ListResponse<Cheque>>(`/cheques?${query}`),
      requestIfAllowed(permissionSet, endpointPermissionPolicies.cashBankAccounts, () => api<ListResponse<CashBankAccount>>("/cash-bank-accounts?page=1&pageSize=100")),
      requestIfAllowed(permissionSet, endpointPermissionPolicies.currencies, () => api<{ data: Currency[] }>("/currencies")),
    ]).then(([list, cashBanks, currencyList]) => {
      if (!active) return;
      setItems(list.data); setMeta(list.meta); setError("");
      setAccounts(requestValue(cashBanks)?.data ?? []);
      setCurrencies(requestValue(currencyList)?.data ?? []);
    }).catch((cause: unknown) => { if (active) setError(message(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, permissionSet, status, direction, revision]);
  const load = useCallback(() => { setLoading(true); setRevision((value) => value + 1); }, []);

  const accountLabel = useCallback((id: string | null) => {
    const account = accounts.find((item) => item.id === id);
    return account ? `${account.code} — ${localizedReferenceName(account)}` : "—";
  }, [accounts]);
  const currencyCode = useCallback((id: string) => currencies.find((item) => item.id === id)?.code ?? "", [currencies]);
  const today = todayIso();

  async function markReturned(cheque: Cheque) {
    if (!allows(permissionSet, policies.manage)) return;
    const answer = await askAction({ title: t("financeAction.chequeReturn.title", { value1: cheque.chequeNumber }), message: t("financeAction.chequeReturn.message"), confirmLabel: t("financeAction.chequeReturn.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    setBusy(cheque.id);
    try {
      await api(`/cheques/${cheque.id}/return`, { method: "POST", body: JSON.stringify({ version: cheque.version, reason: reason.trim() }) });
      notify(t("cheques.returned"));
      load();
    } catch (cause) { notify(message(cause), "error"); }
    finally { setBusy(""); }
  }

  return <div className="cheques-panel">
    <div className="toolbar treasury-filters">
      <select aria-label={t("cheques.directionFilter")} value={direction} onChange={(event) => { setLoading(true); setPage(1); setDirection(event.target.value); }}>
        <option value="">{t("cheques.directionFilter")}</option>
        <option value="INCOMING">{t("cheques.incoming")}</option>
        <option value="OUTGOING">{t("cheques.outgoing")}</option>
      </select>
      <select aria-label={t("cheques.statusFilter")} value={status} onChange={(event) => { setLoading(true); setPage(1); setStatus(event.target.value); }}>
        <option value="">{t("cheques.statusFilter")}</option>
        {(["PENDING", "DEPOSITED", "CLEARED", "RETURNED"] as const).map((value) => <option key={value} value={value}>{statusText(value)}</option>)}
      </select>
      <div className="report-export-actions"><Button variant="secondary" onClick={() => void downloadFile(chequesExportPath({ status, direction }, "csv"), "cheques.csv")}>CSV</Button><Button variant="secondary" onClick={() => void downloadFile(chequesExportPath({ status, direction }, "xlsx"), "cheques.xlsx")}>Excel</Button><Button variant="secondary" onClick={() => void downloadFile(chequesExportPath({ status, direction }, "pdf"), "cheques.pdf")}>PDF</Button></div>
      <Can policy={policies.manage}><Button icon="plus" onClick={() => setRegistering(true)}>{t("cheques.new")}</Button></Can>
    </div>
    <p className="muted">{t("cheques.description")}</p>
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void load()}>{t("pages.accounts.030")}</Button></div>
      : loading ? <Spinner label={t("cheques.loading")} />
      : !items.length ? <EmptyState title={t("cheques.empty")} description={t("cheques.emptyHint")} action={<Can policy={policies.manage}><Button icon="plus" onClick={() => setRegistering(true)}>{t("cheques.new")}</Button></Can>} />
      : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("cheques.number")}</th><th>{t("cheques.direction")}</th><th>{t("cheques.dueDate")}</th><th>{t("cheques.counterparty")}</th><th>{t("cheques.holding")}</th><th>{t("cheques.amount")}</th><th>{t("cheques.statusLabel")}</th><th></th></tr></thead>
        <tbody>{items.map((item) => {
          const days = chequeDaysToDue(item.dueDate, today);
          const open = item.status === "PENDING" || item.status === "DEPOSITED";
          const actions = chequeActions(item);
          return <tr key={item.id}>
            <td><strong dir="ltr">{item.chequeNumber}</strong><small>{item.bankName ?? ""} {item.sourceDocumentNumber ? `· ${item.sourceDocumentNumber}` : ""}</small></td>
            <td>{item.direction === "INCOMING" ? t("cheques.incoming") : t("cheques.outgoing")}</td>
            <td dir="ltr">{item.dueDate}{open && days < 0 && <small className="text-danger">{t("cheques.overdue")}</small>}</td>
            <td>{item.counterpartyName ?? "—"}</td>
            <td>{accountLabel(item.holdingCashBankAccountId)}{item.bankCashBankAccountId && <small>{t("cheques.bankAccount")}: {accountLabel(item.bankCashBankAccountId)}</small>}</td>
            <td dir="ltr">{formatMoney(item.amount)} {currencyCode(item.currencyId)}</td>
            <td><span className={`status-chip ${item.status.toLowerCase()}`}>{statusText(item.status)}</span>{item.clearanceDocumentNumber && <small dir="ltr">{item.clearanceDocumentNumber}</small>}</td>
            <td><div className="inline-actions">
              {actions.includes("deposit") && <Can policy={policies.manage}><Button variant="ghost" disabled={busy === item.id} onClick={() => setActing({ cheque: item, action: "deposit" })}>{t("cheques.deposit")}</Button></Can>}
              {actions.includes("clear") && <Can policy={policies.post}><Button variant="secondary" disabled={busy === item.id} onClick={() => setActing({ cheque: item, action: "clear" })}>{t("cheques.clear")}</Button></Can>}
              {actions.includes("return") && <Can policy={policies.manage}><Button variant="ghost" icon="ban" disabled={busy === item.id} onClick={() => void markReturned(item)}>{t("cheques.return")}</Button></Can>}
            </div></td>
          </tr>;
        })}</tbody>
      </table></div>}
    <Pagination {...meta} page={page} onChange={(next) => { setLoading(true); setPage(next); }} />
    {registering && allows(permissionSet, policies.manage) && <ChequeRegisterForm accounts={accounts} onClose={() => setRegistering(false)} onSaved={() => { setRegistering(false); notify(t("cheques.created")); load(); }} />}
    {acting && <ChequeActionForm cheque={acting.cheque} action={acting.action} accounts={accounts} onClose={() => setActing(null)} onSaved={() => { const done = acting.action; setActing(null); notify(t(done === "deposit" ? "cheques.deposited" : "cheques.cleared")); load(); }} />}
    {actionDialog}
  </div>;
}

function ChequeRegisterForm({ accounts, onClose, onSaved }: { accounts: CashBankAccount[]; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const [direction, setDirection] = useState<ChequeDirection>("INCOMING");
  const [sources, setSources] = useState<Array<Receipt | Payment>>([]);
  const [sourceId, setSourceId] = useState("");
  const [chequeNumber, setNumber] = useState("");
  const [bankName, setBankName] = useState("");
  const [dueDate, setDueDate] = useState(todayIso());
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const holding = useMemo(() => new Set(accounts.filter((item) => item.holdsCheques).map((item) => item.id)), [accounts]);

  useEffect(() => {
    let active = true;
    const policy = direction === "INCOMING" ? endpointPermissionPolicies.receipts : endpointPermissionPolicies.payments;
    requestIfAllowed(permissionSet, policy, () => api<ListResponse<Receipt | Payment>>(`/${direction === "INCOMING" ? "receipts" : "payments"}?page=1&pageSize=100`))
      .then((result) => { if (active) setSources(requestValue(result)?.data ?? []); })
      .catch((cause: unknown) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [direction, permissionSet]);

  const choices = sources.filter((item) => holding.has(item.cashBankAccountId) && (item.document.status === "DRAFT" || item.document.status === "POSTED"));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, chequePermissionPolicies.manage)) return;
    if (!sourceId || !chequeNumber.trim()) { setError(t("cheques.incomplete")); return; }
    setSaving(true); setError("");
    try {
      await api("/cheques", {
        method: "POST",
        body: JSON.stringify({
          direction,
          ...(direction === "INCOMING" ? { receiptId: sourceId } : { paymentId: sourceId }),
          chequeNumber: chequeNumber.trim(), bankName: bankName.trim() || null, dueDate, notes: notes.trim() || null,
        }),
      });
      onSaved();
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }

  return <Modal title={t("cheques.new")} description={t("cheques.formHint")} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!holding.size && <div className="inline-notice neutral">{t("cheques.noHoldingAccount")}</div>}
      <div className="form-grid">
        <label><span>{t("cheques.direction")}</span><select value={direction} onChange={(event) => { setDirection(event.target.value as ChequeDirection); setSourceId(""); }}><option value="INCOMING">{t("cheques.incoming")}</option><option value="OUTGOING">{t("cheques.outgoing")}</option></select></label>
        <label><span>{direction === "INCOMING" ? t("cheques.receipt") : t("cheques.payment")}</span><select value={sourceId} onChange={(event) => setSourceId(event.target.value)} required><option value="">{t("pages.customers.044")}</option>{choices.map((item) => <option key={item.id} value={item.id}>{item.document.documentNumber ?? item.document.description} — {item.counterpartyNameSnapshot} — {formatMoney(item.amount)}</option>)}</select></label>
        <label><span>{t("cheques.number")}</span><input dir="ltr" value={chequeNumber} maxLength={60} onChange={(event) => setNumber(event.target.value)} required /></label>
        <label><span>{t("cheques.bankName")}</span><input value={bankName} maxLength={160} onChange={(event) => setBankName(event.target.value)} /></label>
        <label><span>{t("cheques.dueDate")}</span><input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} required /></label>
        <label><span>{t("cheques.notes")}</span><input value={notes} maxLength={1000} onChange={(event) => setNotes(event.target.value)} /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button><Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("pages.accounts.067")}</Button></div>
    </form>
  </Modal>;
}

function ChequeActionForm({ cheque, action, accounts, onClose, onSaved }: { cheque: Cheque; action: "deposit" | "clear"; accounts: CashBankAccount[]; onClose: () => void; onSaved: () => void }) {
  const { permissionSet } = useAuthorization();
  const banks = accounts.filter((item) => item.isActive && item.id !== cheque.holdingCashBankAccountId);
  const [bankId, setBankId] = useState(cheque.bankCashBankAccountId ?? "");
  const [actionDate, setActionDate] = useState(todayIso());
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, action === "deposit" ? chequePermissionPolicies.manage : chequePermissionPolicies.post)) return;
    if (!bankId) { setError(t("cheques.bankRequired")); return; }
    setSaving(true); setError("");
    try {
      await api(`/cheques/${cheque.id}/${action}`, {
        method: "POST",
        body: JSON.stringify(action === "deposit"
          ? { version: cheque.version, bankCashBankAccountId: bankId, depositDate: actionDate }
          : { version: cheque.version, clearDate: actionDate, bankCashBankAccountId: bankId }),
        ...(action === "clear" ? { idempotencyKey: idempotencyKey("cheque-clear", cheque.id) } : {}),
      });
      onSaved();
    } catch (cause) { setError(message(cause)); }
    finally { setSaving(false); }
  }

  return <Modal title={t(action === "deposit" ? "cheques.depositTitle" : "cheques.clearTitle", { value1: cheque.chequeNumber })} description={t(action === "deposit" ? "cheques.depositHint" : "cheques.clearHint")} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{t("cheques.bankAccount")}</span><select value={bankId} onChange={(event) => setBankId(event.target.value)} required><option value="">{t("pages.customers.044")}</option>{banks.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}</select></label>
        <label><span>{t(action === "deposit" ? "cheques.depositDate" : "cheques.clearDate")}</span><input type="date" value={actionDate} onChange={(event) => setActionDate(event.target.value)} required /></label>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("pages.accounts.065")}</Button><Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t(action === "deposit" ? "cheques.deposit" : "cheques.clear")}</Button></div>
    </form>
  </Modal>;
}
