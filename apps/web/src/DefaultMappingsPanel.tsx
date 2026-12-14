import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { localizedReferenceName, useI18n, type TranslationKey } from "./i18n";
import type { Account, AccountType } from "./types";
import { Button, Spinner } from "./ui";

type AccountClass = AccountType["code"];
type Mapping = {
  key: string;
  accountClass: AccountClass;
  requiresControlAccount: boolean;
  status: "CONFIGURED" | "UNMAPPED" | "INVALID";
  version: number | null;
  account: { id: string; code: string; nameAr: string; nameEn: string | null } | null;
};
type Props = { accounts: Account[]; types: AccountType[]; canManage: boolean; notify: (message: string, tone?: "success" | "error") => void };

// ADR-023/030: the accounts that automatic postings (payroll, expense claims, year close) resolve.
export function DefaultMappingsPanel({ accounts, types, canManage, notify }: Props) {
  const { t } = useI18n();
  const [rows, setRows] = useState<Mapping[] | null>(null);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState("");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [refresh, setRefresh] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    let active = true;
    api<{ data: Mapping[] }>("/accounting/default-mappings")
      .then(result => { if (active) { setRows(result.data); setChoice({}); } })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [refresh]);
  const reload = () => { setError(false); setRefresh(value => value + 1); };

  const classOf = new Map(types.map(type => [type.id, type.code]));
  const eligible = (mapping: Mapping) => accounts.filter(account => account.isActive && account.allowsPosting
    && classOf.get(account.accountTypeId) === mapping.accountClass && (!mapping.requiresControlAccount || account.isControlAccount));
  const label = (key: string) => t(`defaultMappings.key.${key}` as TranslationKey);

  async function save(mapping: Mapping) {
    const accountId = choice[mapping.key];
    if (!canManage || saving || !accountId || accountId === mapping.account?.id) return;
    setSaving(mapping.key);
    try {
      await api(`/accounting/default-mappings/${encodeURIComponent(mapping.key)}`, {
        method: "PUT", body: JSON.stringify({ accountId, expectedVersion: mapping.version }),
      });
      if (!alive.current) return;
      notify(t("defaultMappings.saved"));
    } catch (cause) {
      if (!alive.current) return;
      const conflict = cause instanceof ApiError && cause.status === 409;
      notify(t(conflict ? "defaultMappings.conflict" : "defaultMappings.error"), "error");
    } finally {
      if (alive.current) { setSaving(""); reload(); }
    }
  }

  if (error) return <div className="error-panel" role="alert"><p>{t("defaultMappings.error")}</p><Button variant="secondary" onClick={reload}>{t("common.retry")}</Button></div>;
  if (!rows) return <Spinner />;
  return <section className="panel default-mappings" aria-labelledby="default-mappings-title">
    <h2 id="default-mappings-title">{t("defaultMappings.title")}</h2>
    <p>{t("defaultMappings.description")}</p>
    <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
      <thead><tr><th scope="col">{t("defaultMappings.purpose")}</th><th scope="col">{t("defaultMappings.status")}</th><th scope="col">{t("defaultMappings.account")}</th>{canManage && <th scope="col">{t("defaultMappings.change")}</th>}</tr></thead>
      <tbody>{rows.map(mapping => <tr key={mapping.key}>
        <th scope="row">{label(mapping.key)}</th>
        <td><span className={`status-chip ${mapping.status.toLowerCase()}`}>{t(`defaultMappings.state.${mapping.status}`)}</span></td>
        <td>{mapping.account ? `${mapping.account.code} · ${localizedReferenceName(mapping.account)}` : "—"}</td>
        {canManage && <td><form className="inline-form" onSubmit={event => { event.preventDefault(); void save(mapping); }}>
          <select aria-label={`${t("defaultMappings.change")} — ${label(mapping.key)}`} disabled={Boolean(saving)} value={choice[mapping.key] ?? mapping.account?.id ?? ""}
            onChange={event => setChoice(current => ({ ...current, [mapping.key]: event.target.value }))}>
            <option value="">{t("defaultMappings.choose")}</option>
            {eligible(mapping).map(account => <option key={account.id} value={account.id}>{account.code} · {localizedReferenceName(account)}</option>)}
          </select>
          <Button type="submit" variant="secondary" disabled={Boolean(saving) || !choice[mapping.key] || choice[mapping.key] === mapping.account?.id}>{saving === mapping.key ? t("common.saving") : t("defaultMappings.save")}</Button>
        </form></td>}
      </tr>)}</tbody>
    </table></div>
  </section>;
}
