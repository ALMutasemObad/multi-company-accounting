import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, downloadFile, idempotencyKey } from "./api";
import { allows, type PermissionPolicy } from "./authorization";
import { useAuthorization } from "./authorization-context";
import { formatCurrencyDecimal } from "./decimal-format";
import { localizedReferenceName, useI18n } from "./i18n";
import type { CashBankAccount, ListResponse } from "./types";
import { Button, EmptyState, Modal, PageHeader, Pagination, Spinner, TableRegion } from "./ui";
import "./employee-advances.css";

type Notice = (message: string, tone?: "success" | "error") => void;
type Currency = { code: string; decimals: number };
type SettlementKind = "CASH_RETURN" | "SALARY_DEDUCTION" | "EXPENSE";
type Settlement = { id: string; kind: SettlementKind; amount: string; settledOn: string; description: string; documentNumber: string; reversedOn: string | null; fromPayroll: boolean };
export type EmployeeAdvance = {
  id: string;
  employee: { employeeNumber: string; nameAr: string };
  kind: "ADVANCE" | "CUSTODY";
  status: "DRAFT" | "PAID" | "CANCELLED";
  currency: Currency;
  amount: string;
  installmentAmount: string | null;
  settledAmount: string;
  outstandingAmount: string;
  purpose: string;
  dueOn: string | null;
  paidOn: string | null;
  documentNumber: string | null;
  cancelReason: string | null;
  version: number;
  settlements: Settlement[];
};
type Balance = { employee: EmployeeAdvance["employee"]; currency: Currency; openCount: number; outstandingAmount: string; earliestDueOn: string | null };
type Options = { employees: Array<{ id: string; employeeNumber: string; nameAr: string }>; costCenters: Array<{ id: string; code: string; nameAr: string; nameEn: string | null }> };
type Action = "create" | "pay" | "settle" | "cancel" | "reverse" | "details";
type Send = (path: string, body: Record<string, unknown>) => Promise<string | null>;

const policy = (permission: string): PermissionPolicy => ({ permission });
const today = () => new Date().toISOString().slice(0, 10);
const isZero = (value: string) => !/[1-9]/.test(value);

/** PAID splits on screen into still owed and fully settled; the server keeps one state. */
export const advanceDisplayStatus = (advance: Pick<EmployeeAdvance, "status" | "outstandingAmount">) =>
  advance.status === "PAID" && isZero(advance.outstandingAmount) ? "SETTLED" as const : advance.status;

/** Commands the current state allows; the server checks the same rules again. */
export function advanceActions(advance: Pick<EmployeeAdvance, "status" | "outstandingAmount" | "settledAmount">, can: { manage: boolean; post: boolean }): Exclude<Action, "create">[] {
  if (advance.status === "DRAFT") return [...(can.post ? ["pay" as const] : []), ...(can.manage ? ["cancel" as const] : [])];
  if (advance.status !== "PAID" || !can.post) return [];
  return [...(isZero(advance.outstandingAmount) ? [] : ["settle" as const]), ...(isZero(advance.settledAmount) ? ["reverse" as const] : [])];
}

/** The export carries the screen's status filter, so the file matches the list. */
export function employeeAdvancesExportPath(status: string, format: "csv" | "xlsx" | "pdf") {
  return `/employee-advances/export/${format}${status ? `?status=${encodeURIComponent(status)}` : ""}`;
}

/** An advance is late when money is still owed after its due date. */
export const isOverdue = (dueOn: string | null, outstandingAmount: string, day = today()) => Boolean(dueOn && dueOn < day && !isZero(outstandingAmount));

export function EmployeeAdvancesPage({ notify }: { notify: Notice }) {
  const { user, selectedCompany, permissionSet } = useAuthorization();
  // Company, user or permission changes discard open forms and pending callbacks.
  const identity = JSON.stringify([user.id, selectedCompany?.id, [...permissionSet].sort()]);
  return selectedCompany ? <AdvancesWorkspace key={identity} notify={notify} /> : null;
}

function AdvancesWorkspace({ notify }: { notify: Notice }) {
  const { t, intlLocale } = useI18n();
  const { permissionSet } = useAuthorization();
  const can = { manage: allows(permissionSet, policy("employee_advances.manage")), post: allows(permissionSet, policy("employee_advances.post")) };
  const [advances, setAdvances] = useState<ListResponse<EmployeeAdvance> | null>(null);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<{ action: Action; id: string | null } | null>(null);
  const keys = useRef(new Map<string, string>());

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), pageSize: "10", ...(status ? { status } : {}) });
    void Promise.all([
      api<ListResponse<EmployeeAdvance>>(`/employee-advances?${query}`, { signal: controller.signal }),
      api<{ data: Balance[] }>("/employee-advances/balances", { signal: controller.signal }),
    ]).then(([list, owed]) => {
      if (controller.signal.aborted) return;
      setAdvances(list); setBalances(owed.data); setError("");
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("employeeAdvances.error"));
    });
    return () => controller.abort();
  }, [page, revision, status, t]);

  // The same command body keeps its key, so a retry after a lost answer cannot post twice.
  const send: Send = useCallback(async (path, body) => {
    const payload = JSON.stringify(body);
    const attempt = `${path} ${payload}`;
    const key = keys.current.get(attempt) ?? idempotencyKey("employee-advance", crypto.randomUUID());
    keys.current.set(attempt, key);
    try {
      await api(path, { method: "POST", body: payload, idempotencyKey: key });
    } catch (cause) {
      return cause instanceof Error ? cause.message : t("employeeAdvances.error");
    }
    keys.current.delete(attempt);
    setOpen(null);
    setRevision((value) => value + 1);
    notify(t("employeeAdvances.saved"));
    return null;
  }, [notify, t]);

  const money = (value: string, currency: Currency) => formatCurrencyDecimal(value, currency.code, intlLocale,
    { minimumFractionDigits: currency.decimals, maximumFractionDigits: currency.decimals, currencyDisplay: "code" });
  const due = (dueOn: string | null, outstanding: string) => <>
    <bdi>{dueOn ?? "—"}</bdi>{isOverdue(dueOn, outstanding) && <small className="status-chip cancelled">{t("employeeAdvances.overdue")}</small>}
  </>;
  const selected = advances?.data.find((row) => row.id === open?.id) ?? null;
  const close = () => setOpen(null);

  return <section className="workspace-page employee-advances-workspace">
    <PageHeader kicker={t("nav.humanResources")} title={t("employeeAdvances.title")} description={t("employeeAdvances.description")}
      actions={can.manage && <Button icon="plus" onClick={() => setOpen({ action: "create", id: null })}>{t("employeeAdvances.new")}</Button>} />

    {balances.length > 0 && <div>
      <h2>{t("employeeAdvances.balances")}</h2>
      <TableRegion label={t("employeeAdvances.balances")}><table className="data-table">
        <thead><tr><th scope="col">{t("employeeAdvances.employee")}</th><th scope="col">{t("employeeAdvances.openCount")}</th><th scope="col">{t("employeeAdvances.outstanding")}</th><th scope="col">{t("employeeAdvances.dueOn")}</th></tr></thead>
        <tbody>{balances.map((row) => <tr key={`${row.employee.employeeNumber}:${row.currency.code}`}>
          <th scope="row">{row.employee.employeeNumber} — {row.employee.nameAr}</th><td>{row.openCount}</td>
          <td><bdi>{money(row.outstandingAmount, row.currency)}</bdi></td><td>{due(row.earliestDueOn, row.outstandingAmount)}</td>
        </tr>)}</tbody>
      </table></TableRegion>
    </div>}

    <div className="toolbar">
      <label><span>{t("employeeAdvances.status")}</span><select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
        <option value="">{t("employeeAdvances.status.ALL")}</option>
        {(["DRAFT", "PAID", "SETTLED", "CANCELLED"] as const).map((value) => <option key={value} value={value}>{t(`employeeAdvances.status.${value}`)}</option>)}
      </select></label>
      <div className="report-export-actions" role="group" aria-label={t("employeeAdvances.export")}>
        {(["csv", "xlsx", "pdf"] as const).map((format) => <Button key={format} variant="secondary"
          onClick={() => void downloadFile(employeeAdvancesExportPath(status, format), `employee-advances.${format}`)}>
          {format === "xlsx" ? "Excel" : format.toUpperCase()}</Button>)}
      </div>
    </div>

    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => setRevision((value) => value + 1)}>{t("employeeAdvances.retry")}</Button></div>
      : !advances ? <Spinner label={t("employeeAdvances.loading")} />
      : advances.data.length === 0 ? <EmptyState title={t("employeeAdvances.empty")} description={t("employeeAdvances.emptyHint")} />
      : <TableRegion label={t("employeeAdvances.title")}><table className="data-table">
        <thead><tr>{(["employee", "kind", "purpose", "amount", "outstanding", "dueOn", "status", "actions"] as const)
          .map((column) => <th scope="col" key={column}>{t(`employeeAdvances.${column}`)}</th>)}</tr></thead>
        <tbody>{advances.data.map((row) => {
          const shown = advanceDisplayStatus(row);
          return <tr key={row.id}>
            <th scope="row">{row.employee.employeeNumber} — {row.employee.nameAr}</th>
            <td>{t(`employeeAdvances.kind.${row.kind}`)}</td>
            <td>{row.purpose}</td>
            <td><bdi>{money(row.amount, row.currency)}</bdi></td>
            <td><bdi>{money(row.outstandingAmount, row.currency)}</bdi></td>
            <td>{due(row.dueOn, row.outstandingAmount)}</td>
            <td><span className={`status-chip ${shown.toLowerCase()}`}>{t(`employeeAdvances.status.${shown}`)}</span></td>
            <td><div className="inline-actions">
              {[...advanceActions(row, can), "details" as const].map((action) => <Button key={action} variant={action === "pay" || action === "settle" ? "secondary" : "ghost"}
                onClick={() => setOpen({ action, id: row.id })}>{t(`employeeAdvances.action.${action}`)}</Button>)}
            </div></td>
          </tr>;
        })}</tbody>
      </table></TableRegion>}
    {advances && <Pagination page={advances.meta.page} totalPages={advances.meta.totalPages} total={advances.meta.total} onChange={setPage} />}

    {open?.action === "create" && <CreateForm send={send} onClose={close} />}
    {selected && open?.action === "pay" && <PayForm advance={selected} amount={money(selected.amount, selected.currency)} send={send} onClose={close} />}
    {selected && open?.action === "settle" && <SettleForm advance={selected} outstanding={money(selected.outstandingAmount, selected.currency)} send={send} onClose={close} />}
    {selected && (open?.action === "cancel" || open?.action === "reverse") && <UndoForm advance={selected} action={open.action} send={send} onClose={close} />}
    {selected && open?.action === "details" && <Details advance={selected} canPost={can.post} money={money} send={send} onClose={close} />}
  </section>;
}

function AdvanceForm({ title, description, onClose, onSubmit, children }: {
  title: string; description: string; onClose: () => void; onSubmit: () => Promise<string | null>; children: ReactNode;
}) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setError("");
    const failure = await onSubmit();
    if (alive.current) { setError(failure ?? ""); setSaving(false); }
  }
  return <Modal title={title} description={description} onClose={onClose}>
    <form className="document-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <fieldset disabled={saving} className="form-grid"><legend className="sr-only">{title}</legend>{children}</fieldset>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{t("employeeAdvances.close")}</Button><Button type="submit" disabled={saving}>{title}</Button></div>
    </form>
  </Modal>;
}

function useOptions(search: string) {
  const [options, setOptions] = useState<Options>({ employees: [], costCenters: [] });
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api<Options>(`/employee-advances/options?${new URLSearchParams({ search })}`, { signal: controller.signal })
        .then((value) => { if (!controller.signal.aborted) setOptions(value); }).catch(() => undefined);
    }, search ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search]);
  return options;
}

function CreateForm({ send, onClose }: { send: Send; onClose: () => void }) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState<EmployeeAdvance["kind"]>("ADVANCE");
  const [amount, setAmount] = useState("");
  const [purpose, setPurpose] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [installmentAmount, setInstallment] = useState("");
  const { employees } = useOptions(search.trim());
  return <AdvanceForm title={t("employeeAdvances.new")} description={t("employeeAdvances.newHint")} onClose={onClose}
    onSubmit={() => send("/employee-advances", { employeeId, kind, amount: amount.trim(), purpose: purpose.trim(), dueOn: dueOn || null,
      ...(kind === "ADVANCE" && installmentAmount.trim() ? { installmentAmount: installmentAmount.trim() } : {}) })}>
    <label><span>{t("employeeAdvances.searchEmployee")}</span><input value={search} maxLength={100} onChange={(event) => { setSearch(event.target.value); setEmployeeId(""); }} /></label>
    <label><span>{t("employeeAdvances.employee")}</span><select required value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
      <option value="">{t("employeeAdvances.choose")}</option>
      {employees.map((row) => <option key={row.id} value={row.id}>{row.employeeNumber} — {row.nameAr}</option>)}
    </select></label>
    <label><span>{t("employeeAdvances.kind")}</span><select value={kind} onChange={(event) => setKind(event.target.value as EmployeeAdvance["kind"])}>
      {(["ADVANCE", "CUSTODY"] as const).map((value) => <option key={value} value={value}>{t(`employeeAdvances.kind.${value}`)}</option>)}
    </select></label>
    <AmountField value={amount} onChange={setAmount} />
    {kind === "ADVANCE" && <label><span>{t("employeeAdvances.installment")}</span><input dir="ltr" inputMode="decimal" pattern="(0|[1-9][0-9]{0,14})([.][0-9]{1,4})?"
      value={installmentAmount} onChange={(event) => setInstallment(event.target.value)} /></label>}
    <label><span>{t("employeeAdvances.dueOn")}</span><input type="date" value={dueOn} onChange={(event) => setDueOn(event.target.value)} /></label>
    <label className="full"><span>{t("employeeAdvances.purpose")}</span><input required minLength={3} maxLength={500} value={purpose} onChange={(event) => setPurpose(event.target.value)} /></label>
  </AdvanceForm>;
}

function AmountField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  return <label><span>{t("employeeAdvances.amount")}</span><input required dir="ltr" inputMode="decimal" pattern="(0|[1-9][0-9]{0,14})([.][0-9]{1,4})?"
    value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function CashAccountField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const { permissionSet } = useAuthorization();
  const allowed = allows(permissionSet, policy("cash_bank_accounts.view"));
  const [accounts, setAccounts] = useState<CashBankAccount[]>([]);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    void api<ListResponse<CashBankAccount>>("/cash-bank-accounts?page=1&pageSize=100", { signal: controller.signal })
      .then((list) => { if (!controller.signal.aborted) setAccounts(list.data.filter((row) => row.isActive)); }).catch(() => undefined);
    return () => controller.abort();
  }, [allowed]);
  if (!allowed) return <p role="note">{t("employeeAdvances.cashUnavailable")}</p>;
  return <label><span>{t("employeeAdvances.cashAccount")}</span><select required value={value} onChange={(event) => onChange(event.target.value)}>
    <option value="">{t("employeeAdvances.choose")}</option>
    {accounts.map((row) => <option key={row.id} value={row.id}>{row.code} — {localizedReferenceName(row)}</option>)}
  </select></label>;
}

type RowForm = { advance: EmployeeAdvance; send: Send; onClose: () => void };
const pathOf = (advance: EmployeeAdvance, action: string) => `/employee-advances/${encodeURIComponent(advance.id)}/${action}`;

function PayForm({ advance, amount, send, onClose }: RowForm & { amount: string }) {
  const { t } = useI18n();
  const [paidOn, setPaidOn] = useState(today);
  const [cashBankAccountId, setCash] = useState("");
  return <AdvanceForm title={t("employeeAdvances.action.pay")} description={t("employeeAdvances.payHint", { amount, employee: advance.employee.nameAr })} onClose={onClose}
    onSubmit={() => cashBankAccountId ? send(pathOf(advance, "pay"), { version: advance.version, paidOn, cashBankAccountId }) : Promise.resolve(t("employeeAdvances.cashUnavailable"))}>
    <label><span>{t("employeeAdvances.date")}</span><input type="date" required value={paidOn} onChange={(event) => setPaidOn(event.target.value)} /></label>
    <CashAccountField value={cashBankAccountId} onChange={setCash} />
  </AdvanceForm>;
}

function SettleForm({ advance, outstanding, send, onClose }: RowForm & { outstanding: string }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<SettlementKind>(advance.kind === "CUSTODY" ? "EXPENSE" : "SALARY_DEDUCTION");
  const [amount, setAmount] = useState("");
  const [settledOn, setSettledOn] = useState(today);
  const [description, setDescription] = useState("");
  const [cashBankAccountId, setCash] = useState("");
  const [costCenterId, setCostCenter] = useState("");
  const { costCenters } = useOptions("");
  return <AdvanceForm title={t("employeeAdvances.action.settle")} description={t("employeeAdvances.settleHint", { amount: outstanding })} onClose={onClose}
    onSubmit={() => kind === "CASH_RETURN" && !cashBankAccountId ? Promise.resolve(t("employeeAdvances.cashUnavailable"))
      : send(pathOf(advance, "settlements"), { version: advance.version, kind, amount: amount.trim(), settledOn, description: description.trim(),
        ...(kind === "CASH_RETURN" ? { cashBankAccountId } : {}), ...(kind === "EXPENSE" && costCenterId ? { costCenterId } : {}) })}>
    <label><span>{t("employeeAdvances.settlementKind")}</span><select value={kind} onChange={(event) => setKind(event.target.value as SettlementKind)}>
      {(["SALARY_DEDUCTION", "EXPENSE", "CASH_RETURN"] as const).map((value) => <option key={value} value={value}>{t(`employeeAdvances.settlement.${value}`)}</option>)}
    </select></label>
    <AmountField value={amount} onChange={setAmount} />
    <label><span>{t("employeeAdvances.date")}</span><input type="date" required min={advance.paidOn ?? undefined} value={settledOn} onChange={(event) => setSettledOn(event.target.value)} /></label>
    {kind === "CASH_RETURN" && <CashAccountField value={cashBankAccountId} onChange={setCash} />}
    {kind === "EXPENSE" && <label><span>{t("employeeAdvances.costCenter")}</span><select value={costCenterId} onChange={(event) => setCostCenter(event.target.value)}>
      <option value="">{t("employeeAdvances.noCostCenter")}</option>
      {costCenters.map((row) => <option key={row.id} value={row.id}>{row.code} — {localizedReferenceName(row)}</option>)}
    </select></label>}
    <label className="full"><span>{t("employeeAdvances.settlementDescription")}</span><input required minLength={3} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
    {kind === "SALARY_DEDUCTION" && <p role="note" className="full">{t("employeeAdvances.salaryHint")}</p>}
  </AdvanceForm>;
}

function UndoForm({ advance, action, send, onClose }: RowForm & { action: "cancel" | "reverse" }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [reversalDate, setReversalDate] = useState(today);
  return <AdvanceForm title={t(`employeeAdvances.action.${action}`)} description={t(`employeeAdvances.${action}Hint`)} onClose={onClose}
    onSubmit={() => send(pathOf(advance, action), { version: advance.version, reason: reason.trim(), ...(action === "reverse" ? { reversalDate } : {}) })}>
    {action === "reverse" && <label><span>{t("employeeAdvances.date")}</span><input type="date" required min={advance.paidOn ?? undefined} value={reversalDate} onChange={(event) => setReversalDate(event.target.value)} /></label>}
    <label className="full"><span>{t("employeeAdvances.reason")}</span><input required minLength={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
  </AdvanceForm>;
}

function Details({ advance, canPost, money, send, onClose }: RowForm & { canPost: boolean; money: (value: string, currency: Currency) => string }) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reversalDate, setReversalDate] = useState(today);
  async function undo(settlement: Settlement) {
    setBusy(true);
    const failure = await send(pathOf(advance, `settlements/${encodeURIComponent(settlement.id)}/reverse`), { version: advance.version, reversalDate });
    if (failure) { setError(failure); setBusy(false); }
  }
  const live = advance.settlements.some((row) => !row.reversedOn && !row.fromPayroll);
  return <Modal wide title={`${t(`employeeAdvances.kind.${advance.kind}`)} — ${advance.employee.nameAr}`} description={advance.purpose} onClose={onClose}>
    <div className="employee-advance-details">
    {error && <div className="form-error" role="alert">{error}</div>}
    <p>{t("employeeAdvances.document")}: <bdi>{advance.documentNumber ?? "—"}</bdi> · {t("employeeAdvances.paidOn")}: <bdi>{advance.paidOn ?? "—"}</bdi></p>
    {advance.installmentAmount && <p>{t("employeeAdvances.installmentShort")}: <bdi>{money(advance.installmentAmount, advance.currency)}</bdi></p>}
    {advance.cancelReason && <p>{t("employeeAdvances.reason")}: {advance.cancelReason}</p>}
    {advance.settlements.length === 0 ? <p>{t("employeeAdvances.noSettlements")}</p> : <>
      {canPost && live && <label><span>{t("employeeAdvances.reversalDate")}</span><input type="date" required value={reversalDate} onChange={(event) => setReversalDate(event.target.value)} /></label>}
      <TableRegion label={t("employeeAdvances.settlements")}><table className="data-table">
        <thead><tr>{(["settlementKind", "date", "amount", "settlementDescription", "document", "actions"] as const).map((column) => <th scope="col" key={column}>{t(`employeeAdvances.${column}`)}</th>)}</tr></thead>
        <tbody>{advance.settlements.map((row) => <tr key={row.id}>
          <th scope="row">{t(`employeeAdvances.settlement.${row.kind}`)}</th><td><bdi>{row.settledOn}</bdi></td><td><bdi>{money(row.amount, advance.currency)}</bdi></td><td>{row.description}</td><td><bdi>{row.documentNumber}</bdi></td>
          <td>{row.reversedOn ? <>{t("employeeAdvances.reversedOn")} <bdi>{row.reversedOn}</bdi></>
            : row.fromPayroll ? t("employeeAdvances.fromPayroll")
            : canPost && <Button variant="ghost" disabled={busy || !reversalDate} onClick={() => void undo(row)}>{t("employeeAdvances.action.reverseSettlement")}</Button>}</td>
        </tr>)}</tbody>
      </table></TableRegion>
    </>}
    </div>
  </Modal>;
}
