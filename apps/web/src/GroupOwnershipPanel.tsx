import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { useI18n } from "./i18n";
import { Button, Icon, Spinner } from "./ui";

type Ownership = {
  canManage: boolean;
  companies: Array<{ companyId: string; code: string; name: string; baseCurrencyCode: string; ownershipPercent: string; version: number | null; updatedAt: string | null }>;
};

const percentPattern = /^(?:100(?:\.0{1,4})?|[0-9]{1,2}(?:\.[0-9]{1,4})?)$/u;
const shown = (value: string) => `${Number(value).toLocaleString("en", { maximumFractionDigits: 4 })}%`;

/** ADR-124: the share of each company the group holds, used for non-controlling interest. */
export function GroupOwnershipPanel({ organizationId, notify, onSaved }: {
  organizationId: string;
  notify: (message: string, tone?: "success" | "error") => void;
  onSaved?: () => void;
}) {
  const { t } = useI18n();
  const [reload, setReload] = useState(0);
  const key = `${organizationId}|${reload}`;
  const [result, setResult] = useState<{ key: string; ownership?: Ownership; error?: string } | null>(null);
  const [current, setCurrent] = useState<Ownership | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<Ownership>(`/organizations/${organizationId}/ownership`, { signal: controller.signal })
      .then((ownership) => {
        if (controller.signal.aborted) return;
        setResult({ key, ownership });
        setCurrent(ownership);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setResult({ key, error: cause instanceof Error ? cause.message : t("ownership.loadError") });
      });
    return () => controller.abort();
  }, [key, organizationId, t]);

  const loading = result?.key !== key;
  const error = loading ? "" : result?.error ?? "";
  const load = () => setReload((value) => value + 1);

  return <article className="panel organization-intercompany organization-ownership">
    <header><div><h2>{t("ownership.title")}</h2><p>{t("ownership.description")}</p></div></header>
    <p className="organization-intercompany-notice"><Icon name="audit" size={18} />{t("ownership.boundary")}</p>
    {error && <div className="form-error" role="alert">{error} <Button type="button" variant="ghost" onClick={load}>{t("common.retry")}</Button></div>}
    {loading && !current ? <Spinner label={t("ownership.loading")} /> : current && <>
      {current.companies.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("ownership.title")}><table className="data-table"><thead><tr>
        <th>{t("ownership.column.company")}</th><th>{t("ownership.column.currency")}</th><th>{t("ownership.column.percent")}</th><th>{t("ownership.column.minority")}</th>
      </tr></thead><tbody>{current.companies.map((company) => <tr key={company.companyId}>
        <td>{company.name} <span dir="ltr">· {company.code}</span></td>
        <td dir="ltr">{company.baseCurrencyCode}</td>
        <td dir="ltr">{shown(company.ownershipPercent)}</td>
        <td dir="ltr">{shown(String(100 - Number(company.ownershipPercent)))}</td>
      </tr>)}</tbody></table></div> : <p className="organization-intercompany-empty">{t("ownership.empty")}</p>}
      {current.canManage && current.companies.length > 0 && <OwnershipEditor
        organizationId={organizationId}
        ownership={current}
        notify={notify}
        onSaved={() => { load(); onSaved?.(); }}
      />}
    </>}
  </article>;
}

function OwnershipEditor({ organizationId, ownership, notify, onSaved }: {
  organizationId: string;
  ownership: Ownership;
  notify: (message: string, tone?: "success" | "error") => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [companyId, setCompanyId] = useState(ownership.companies[0]!.companyId);
  const company = ownership.companies.find((item) => item.companyId === companyId) ?? ownership.companies[0]!;
  const draftKey = `${company.companyId}|${company.version ?? 0}`;
  const [draft, setDraft] = useState<{ key: string; value: string } | null>(null);
  const value = draft?.key === draftKey ? draft.value : String(Number(company.ownershipPercent));
  const valid = percentPattern.test(value) && Number(value) > 0;
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    setBusy(true);
    try {
      await api(`/organizations/${organizationId}/ownership`, {
        method: "PUT",
        body: JSON.stringify({ companyId: company.companyId, ownershipPercent: value, ...(company.version != null ? { version: company.version } : {}) }),
      });
      notify(t("ownership.saved"));
      onSaved();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("ownership.loadError"), "error");
    } finally {
      setBusy(false);
    }
  }

  return <form className="organization-member-add organization-ownership-form" onSubmit={(event) => void save(event)}>
    <label><span>{t("ownership.form.company")}</span><select value={company.companyId} onChange={(event) => setCompanyId(event.target.value)}>
      {ownership.companies.map((item) => <option key={item.companyId} value={item.companyId}>{item.name}</option>)}
    </select></label>
    <label><span>{t("ownership.form.percent")}</span>
      <input type="text" inputMode="decimal" dir="ltr" value={value} aria-invalid={!valid} aria-describedby="ownership-percent-hint"
        onChange={(event) => setDraft({ key: draftKey, value: event.target.value.trim() })} />
    </label>
    <Button type="submit" icon="check" disabled={busy || !valid}>{t("ownership.form.save")}</Button>
    <p id="ownership-percent-hint" className="organization-intercompany-hint">{t("ownership.form.hint")}</p>
  </form>;
}
