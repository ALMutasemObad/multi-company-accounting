import { type FormEvent, useEffect, useState } from "react";
import { api, downloadFile, idempotencyKey } from "./api";
import { useI18n } from "./i18n";
import { Button, Spinner, TableRegion } from "./ui";

type AccountRow = {
  employeeId: string; employeeNumber: string; nameAr: string;
  account: null | { id: string; ibanLast4: string; bankCode: string; beneficiaryName: string; nationalIdSet: boolean; version: number; updatedAt: string };
};
type Readiness = { runId: string; period: string; currencyCode: string; employeeCount: number; total: string; ready: boolean;
  missing: Array<{ employeeId: string; employeeNumber: string; nameAr: string }>;
  wps: { settingsReady: boolean; currencyIsSar: boolean; ready: boolean;
    issues: Array<{ employeeId: string; employeeNumber: string; nameAr: string; reason: "NATIONAL_ID_MISSING" | "IBAN_NOT_SAUDI" | "BANK_UNKNOWN" | "NAME_LANGUAGE" }> } };
type WpsSettings = { debitIban: string; bankId: string | null; establishmentBankId: string; molEstablishmentId: string; version: number; updatedAt: string };
type Notify = (message: string, tone?: "success" | "error") => void;

function useLoad<T>(path: string, refresh: number) {
  const key = `${path}|${refresh}`;
  const [state, setState] = useState<{ key: string; data?: T; error?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<T>(path, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ key, data }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setState({ key, error: cause instanceof Error ? cause.message : "" }); });
    return () => controller.abort();
  }, [key, path]);
  return state?.key === key ? state : null;
}

/** ADR-111: each employee's salary IBAN, kept sealed; only its last four digits come back. */
export function PayrollBankAccounts({ notify }: { notify: Notify }) {
  const { t } = useI18n();
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState("");
  const loaded = useLoad<{ data: AccountRow[] }>("/payroll/bank-accounts", refresh);
  const reload = () => setRefresh((value) => value + 1);
  const masked = (last4: string) => `•••• ${last4}`;
  return <section className="card" aria-labelledby="payroll-bank-title">
    <header className="payroll-card-header"><h2 id="payroll-bank-title">{t("payroll.bank.title")}</h2></header>
    <p>{t("payroll.bank.description")}</p>
    {!loaded ? <Spinner /> : loaded.error !== undefined ? <p role="alert">{loaded.error || t("payroll.error")} <Button variant="ghost" onClick={reload}>{t("payroll.retry")}</Button></p>
      : loaded.data && <TableRegion label={t("payroll.bank.title")}><table className="data-table">
        <thead><tr>
          <th scope="col">{t("payroll.employee")}</th><th scope="col">{t("payroll.bank.iban")}</th><th scope="col">{t("payroll.bank.bankCode")}</th>
          <th scope="col">{t("payroll.bank.beneficiary")}</th><th scope="col">{t("payroll.bank.action")}</th>
        </tr></thead>
        <tbody>{loaded.data.data.map((row) => <tr key={row.employeeId}>
          <th scope="row">{row.employeeNumber} — {row.nameAr}</th>
          {editing === row.employeeId
            ? <td colSpan={4}><AccountForm row={row} notify={notify} onDone={(changed) => { setEditing(""); if (changed) reload(); }} /></td>
            : <>
              <td dir="ltr">{row.account ? masked(row.account.ibanLast4) : t("payroll.bank.none")}</td>
              <td dir="ltr">{row.account?.bankCode ?? "—"}</td>
              <td>{row.account?.beneficiaryName ?? "—"}{row.account && <small className="muted"> · {t(row.account.nationalIdSet ? "payroll.bank.idSet" : "payroll.bank.idMissing")}</small>}</td>
              <td><Button variant="secondary" onClick={() => setEditing(row.employeeId)}>{row.account ? t("payroll.bank.change") : t("payroll.bank.add")}</Button></td>
            </>}
        </tr>)}</tbody>
      </table></TableRegion>}
  </section>;
}

function AccountForm({ row, notify, onDone }: { row: AccountRow; notify: Notify; onDone: (changed: boolean) => void }) {
  const { t } = useI18n();
  const [iban, setIban] = useState("");
  const [beneficiaryName, setBeneficiaryName] = useState(row.account?.beneficiaryName ?? row.nameAr);
  const [nationalId, setNationalId] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(path: string, method: "PUT" | "POST", body: unknown, message: string) {
    setBusy(true);
    try {
      await api(path, { method, body: JSON.stringify(body), idempotencyKey: idempotencyKey("payroll-bank", row.employeeId) });
      notify(message);
      onDone(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("payroll.error"), "error");
    } finally {
      setBusy(false);
    }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    void run(`/payroll/bank-accounts/${row.employeeId}`, "PUT",
      { iban, beneficiaryName, ...(nationalId.trim() ? { nationalId: nationalId.trim() } : {}),
        ...(row.account ? { expectedVersion: row.account.version } : {}) }, t("payroll.bank.saved"));
  }
  return <form className="payroll-bank-form" onSubmit={save}><fieldset disabled={busy}>
    <label>{t("payroll.bank.iban")}<input required dir="ltr" autoComplete="off" spellCheck={false} maxLength={42}
      value={iban} onChange={(event) => setIban(event.target.value)} /></label>
    <label>{t("payroll.bank.beneficiary")}<input required maxLength={140} value={beneficiaryName} onChange={(event) => setBeneficiaryName(event.target.value)} /></label>
    <label>{t("payroll.bank.nationalId")}<input dir="ltr" inputMode="numeric" autoComplete="off" maxLength={12} value={nationalId}
      onChange={(event) => setNationalId(event.target.value)} aria-describedby={`national-id-hint-${row.employeeId}`} />
      <small id={`national-id-hint-${row.employeeId}`}>{t(row.account?.nationalIdSet ? "payroll.bank.nationalIdKeep" : "payroll.bank.nationalIdHint")}</small></label>
    <div className="toolbar">
      <Button type="submit">{t("payroll.save")}</Button>
      {row.account && <Button type="button" variant="secondary" onClick={() => void run(`/payroll/bank-accounts/${row.employeeId}/remove`, "POST",
        { expectedVersion: row.account!.version }, t("payroll.bank.removed"))}>{t("payroll.bank.remove")}</Button>}
      <Button type="button" variant="ghost" onClick={() => onDone(false)}>{t("actionDialog.back")}</Button>
    </div>
  </fieldset></form>;
}

/** ADR-111: who a posted run pays, who still has no IBAN, and the file for the bank. */
export function PayrollBankFile({ runId, money }: { runId: string; money: (value: string, currency?: string) => string }) {
  const { t } = useI18n();
  const [refresh, setRefresh] = useState(0);
  const loaded = useLoad<Readiness>(`/payroll/runs/${runId}/bank-file`, refresh);
  const readiness = loaded?.data;
  return <section className="payroll-bank-file" aria-labelledby={`payroll-bank-file-${runId}`}>
    <h3 id={`payroll-bank-file-${runId}`}>{t("payroll.bankFile.title")}</h3>
    <p>{t("payroll.bankFile.description")}</p>
    {!loaded ? <Spinner /> : loaded.error !== undefined ? <p role="alert">{loaded.error || t("payroll.error")} <Button variant="ghost" onClick={() => setRefresh((value) => value + 1)}>{t("payroll.retry")}</Button></p>
      : readiness && <>
        <p>{t("payroll.bankFile.summary", { count: readiness.employeeCount, total: money(readiness.total, readiness.currencyCode) })}</p>
        {readiness.missing.length > 0 && <div role="status"><p>{t("payroll.bankFile.missing")}</p>
          <ul>{readiness.missing.map((row) => <li key={row.employeeId}>{row.employeeNumber} — {row.nameAr}</li>)}</ul></div>}
        {readiness.wps.issues.length > 0 && <div role="status"><p>{t("payroll.wps.issues")}</p>
          <ul>{readiness.wps.issues.map((issue) => <li key={`${issue.employeeId}-${issue.reason}`}>{issue.employeeNumber} — {issue.nameAr}: {t(`payroll.wps.issue.${issue.reason}`)}</li>)}</ul></div>}
        {!readiness.wps.settingsReady && <p role="status">{t("payroll.wps.settingsMissing")}</p>}
        {!readiness.wps.currencyIsSar && <p role="status">{t("payroll.wps.notSar")}</p>}
        <div className="toolbar">
          <Button icon="arrowDown" variant="secondary" disabled={!readiness.wps.ready}
            onClick={() => void downloadFile(`/payroll/runs/${runId}/bank-file/export/wps`, `wps-wages-${readiness.period}.txt`)}>{t("payroll.wps.download")}</Button>
          {(["xlsx", "csv"] as const).map((format) => <Button key={format} icon="arrowDown" variant="secondary" disabled={!readiness.ready}
            onClick={() => void downloadFile(`/payroll/runs/${runId}/bank-file/export/${format}`, `payroll-bank-transfer-${readiness.period}.${format}`)}>
            {t(format === "xlsx" ? "payroll.bankFile.excel" : "payroll.bankFile.csv")}</Button>)}
        </div>
      </>}
  </section>;
}

/** ADR-112: the establishment details the Wages Protection System file header needs. */
export function PayrollWpsSettings({ notify }: { notify: Notify }) {
  const { t } = useI18n();
  const [refresh, setRefresh] = useState(0);
  const loaded = useLoad<{ data: WpsSettings | null }>("/payroll/wps-settings", refresh);
  const current = loaded?.data?.data ?? null;
  const [form, setForm] = useState<{ debitIban: string; establishmentBankId: string; molEstablishmentId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const values = form ?? { debitIban: current?.debitIban ?? "", establishmentBankId: current?.establishmentBankId ?? "", molEstablishmentId: current?.molEstablishmentId ?? "" };
  const change = (field: keyof typeof values, value: string) => setForm({ ...values, [field]: value });
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/payroll/wps-settings", { method: "PUT", idempotencyKey: idempotencyKey("payroll-wps", "settings"),
        body: JSON.stringify({ ...values, ...(current ? { expectedVersion: current.version } : {}) }) });
      notify(t("payroll.wps.saved"));
      setForm(null);
      setRefresh((value) => value + 1);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("payroll.error"), "error");
    } finally {
      setBusy(false);
    }
  }
  return <section className="card" aria-labelledby="payroll-wps-title">
    <header className="payroll-card-header"><h2 id="payroll-wps-title">{t("payroll.wps.title")}</h2></header>
    <p>{t("payroll.wps.description")}</p>
    {!loaded ? <Spinner /> : loaded.error !== undefined ? <p role="alert">{loaded.error || t("payroll.error")} <Button variant="ghost" onClick={() => setRefresh((value) => value + 1)}>{t("payroll.retry")}</Button></p>
      : <form className="payroll-bank-form" onSubmit={save}><fieldset disabled={busy}>
        <label>{t("payroll.wps.debitIban")}<input required dir="ltr" autoComplete="off" spellCheck={false} maxLength={42}
          value={values.debitIban} onChange={(event) => change("debitIban", event.target.value)} /></label>
        <label>{t("payroll.wps.establishmentBankId")}<input required dir="ltr" inputMode="numeric" maxLength={10}
          value={values.establishmentBankId} onChange={(event) => change("establishmentBankId", event.target.value)} /></label>
        <label>{t("payroll.wps.molEstablishmentId")}<input required dir="ltr" maxLength={20}
          value={values.molEstablishmentId} onChange={(event) => change("molEstablishmentId", event.target.value)} /></label>
        {current?.bankId && <p className="muted">{t("payroll.wps.bank", { bank: current.bankId })}</p>}
        <div className="toolbar"><Button type="submit">{t("payroll.save")}</Button></div>
      </fieldset></form>}
  </section>;
}
