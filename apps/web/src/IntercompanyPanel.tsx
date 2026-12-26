import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "./api";
import { formatCurrencyDecimal } from "./decimal-format";
import { useI18n } from "./i18n";
import { Button, Icon, Spinner } from "./ui";

type Party = { id: string; code: string; nameAr: string; nameEn: string | null };
type PairStatus = "MATCHED" | "MISMATCHED" | "CURRENCY_DIFFERS" | "ONE_SIDED" | "HIDDEN";
export type IntercompanyOverview = {
  asOf: string;
  canManage: boolean;
  companies: Array<{ id: string; code: string; name: string; baseCurrencyCode: string; canViewLedger: boolean }>;
  links: Array<{
    id: string; companyId: string; counterpartyCompanyId: string; currencyCode: string;
    customer: Party | null; supplier: Party | null;
    receivable: string; payable: string; net: string; version: number; updatedAt: string;
  }>;
  pairs: Array<{ companyId: string; counterpartyCompanyId: string; companyNet: string | null; counterpartyNet: string | null; difference: string | null; status: PairStatus }>;
};
type Options = { companyId: string; canLinkCustomers: boolean; canLinkSuppliers: boolean; customers: Party[]; suppliers: Party[] };

const today = () => new Date().toISOString().slice(0, 10);
const statusTone: Record<PairStatus, string> = {
  MATCHED: "active", MISMATCHED: "cancelled", CURRENCY_DIFFERS: "pending", ONE_SIDED: "draft", HIDDEN: "draft",
};

/** ADR-120: who stands for whom in each company's books, and whether both sides agree. */
export function IntercompanyPanel({ organizationId, notify }: {
  organizationId: string;
  notify: (message: string, tone?: "success" | "error") => void;
}) {
  const { intlLocale, t } = useI18n();
  const [asOf, setAsOf] = useState(today);
  const [reload, setReload] = useState(0);
  const key = `${organizationId}|${asOf}|${reload}`;
  const [result, setResult] = useState<{ key: string; overview?: IntercompanyOverview; error?: string } | null>(null);
  const [shown, setShown] = useState<IntercompanyOverview | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<IntercompanyOverview>(`/organizations/${organizationId}/intercompany?asOf=${asOf}`, { signal: controller.signal })
      .then((overview) => {
        if (controller.signal.aborted) return;
        setResult({ key, overview });
        setShown(overview);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setResult({ key, error: cause instanceof Error ? cause.message : t("intercompany.loadError") });
      });
    return () => controller.abort();
  }, [asOf, key, organizationId, t]);

  const loading = result?.key !== key;
  const error = loading ? "" : result?.error ?? "";
  const overview = shown;
  const load = () => setReload((value) => value + 1);

  const names = useMemo(() => new Map((overview?.companies ?? []).map((company) => [company.id, company])), [overview]);
  const name = (id: string) => names.get(id)?.name ?? id;
  const money = (value: string | null, companyId: string) =>
    value == null ? "—" : formatCurrencyDecimal(value, names.get(companyId)?.baseCurrencyCode ?? "", intlLocale);
  const partyName = (party: Party | null) => party ? `${party.code} · ${party.nameAr}` : "—";

  return <article className="panel organization-intercompany">
    <header>
      <div><h2>{t("intercompany.title")}</h2><p>{t("intercompany.description")}</p></div>
      <label className="organization-intercompany-date"><span>{t("intercompany.asOf")}</span>
        <input type="date" value={asOf} max="9999-12-31" onChange={(event) => event.target.value && setAsOf(event.target.value)} />
      </label>
    </header>
    <p className="organization-intercompany-notice"><Icon name="audit" size={18} />{t("intercompany.boundary")}</p>
    {error && <div className="form-error" role="alert">{error} <Button variant="ghost" onClick={load}>{t("common.retry")}</Button></div>}
    {loading && !overview ? <Spinner label={t("intercompany.loading")} /> : overview && <>
      <h3 className="organization-intercompany-heading">{t("intercompany.pairs.title")}</h3>
      {overview.pairs.length ? <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("intercompany.pairs.title")}><table className="data-table"><thead><tr>
        <th>{t("intercompany.column.companies")}</th><th>{t("intercompany.column.firstNet")}</th><th>{t("intercompany.column.secondNet")}</th><th>{t("intercompany.column.difference")}</th><th>{t("intercompany.column.status")}</th>
      </tr></thead><tbody>{overview.pairs.map((pair) => <tr key={`${pair.companyId}-${pair.counterpartyCompanyId}`}>
        <td>{name(pair.companyId)} ⇄ {name(pair.counterpartyCompanyId)}</td>
        <td dir="ltr">{money(pair.companyNet, pair.companyId)}</td>
        <td dir="ltr">{money(pair.counterpartyNet, pair.counterpartyCompanyId)}</td>
        <td dir="ltr">{money(pair.difference, pair.companyId)}</td>
        <td><span className={`status-chip ${statusTone[pair.status]}`}>{t(`intercompany.status.${pair.status}`)}</span></td>
      </tr>)}</tbody></table></div> : <p className="organization-intercompany-empty">{t("intercompany.empty")}</p>}

      {overview.links.length > 0 && <>
        <h3 className="organization-intercompany-heading">{t("intercompany.links.title")}</h3>
        <p className="organization-intercompany-hint">{t("intercompany.netHint")}</p>
        <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("intercompany.links.title")}><table className="data-table"><thead><tr>
          <th>{t("intercompany.column.company")}</th><th>{t("intercompany.column.counterparty")}</th><th>{t("intercompany.column.customer")}</th><th>{t("intercompany.column.supplier")}</th>
          <th>{t("intercompany.column.receivable")}</th><th>{t("intercompany.column.payable")}</th><th>{t("intercompany.column.net")}</th>
        </tr></thead><tbody>{overview.links.map((link) => <tr key={link.id}>
          <td>{name(link.companyId)}</td><td>{name(link.counterpartyCompanyId)}</td>
          <td>{partyName(link.customer)}</td><td>{partyName(link.supplier)}</td>
          <td dir="ltr">{money(link.receivable, link.companyId)}</td><td dir="ltr">{money(link.payable, link.companyId)}</td><td dir="ltr">{money(link.net, link.companyId)}</td>
        </tr>)}</tbody></table></div>
      </>}

      {overview.canManage && overview.companies.length > 1 && <LinkEditor organizationId={organizationId} overview={overview} notify={notify} onSaved={load} />}
    </>}
  </article>;
}

function LinkEditor({ organizationId, overview, notify, onSaved }: {
  organizationId: string;
  overview: IntercompanyOverview;
  notify: (message: string, tone?: "success" | "error") => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [companyId, setCompanyId] = useState(overview.companies[0]!.id);
  const counterparts = useMemo(() => overview.companies.filter(({ id }) => id !== companyId), [overview.companies, companyId]);
  const [chosenCounterparty, setCounterpartyCompanyId] = useState("");
  const counterpartyCompanyId = counterparts.some(({ id }) => id === chosenCounterparty) ? chosenCounterparty : counterparts[0]?.id ?? "";
  const [loaded, setLoaded] = useState<{ companyId: string; options?: Options; error?: string } | null>(null);
  const options = loaded?.companyId === companyId ? loaded.options ?? null : null;
  const optionsError = loaded?.companyId === companyId ? loaded.error ?? "" : "";
  const existing = overview.links.find((link) => link.companyId === companyId && link.counterpartyCompanyId === counterpartyCompanyId);
  const linkKey = `${companyId}>${counterpartyCompanyId}>${existing?.version ?? 0}`;
  const [draft, setDraft] = useState<{ key: string; customerId: string; supplierId: string } | null>(null);
  const customerId = draft?.key === linkKey ? draft.customerId : existing?.customer?.id ?? "";
  const supplierId = draft?.key === linkKey ? draft.supplierId : existing?.supplier?.id ?? "";
  const setCustomerId = (value: string) => setDraft({ key: linkKey, customerId: value, supplierId });
  const setSupplierId = (value: string) => setDraft({ key: linkKey, customerId, supplierId: value });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api<Options>(`/organizations/${organizationId}/intercompany/options?companyId=${companyId}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setLoaded({ companyId, options: result }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setLoaded({ companyId, error: cause instanceof Error ? cause.message : t("intercompany.loadError") }); });
    return () => controller.abort();
  }, [companyId, organizationId, t]);

  // A linked party that is now inactive still shows, so saving keeps it unless changed.
  const withCurrent = (list: Party[], current: Party | null | undefined) =>
    current && !list.some(({ id }) => id === current.id) ? [current, ...list] : list;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!counterpartyCompanyId) return;
    setBusy(true);
    try {
      const body = { companyId, counterpartyCompanyId, customerId: customerId || null, supplierId: supplierId || null, ...(existing ? { version: existing.version } : {}) };
      const result = await api<{ link: unknown }>(`/organizations/${organizationId}/intercompany/counterparties`, { method: "PUT", body: JSON.stringify(body) });
      notify(result.link ? t("intercompany.saved") : t("intercompany.removed"));
      onSaved();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("intercompany.loadError"), "error");
    } finally {
      setBusy(false);
    }
  }

  return <form className="organization-member-add organization-intercompany-form" onSubmit={(event) => void save(event)}>
    <label><span>{t("intercompany.form.company")}</span><select value={companyId} onChange={(event) => setCompanyId(event.target.value)}>
      {overview.companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
    </select></label>
    <label><span>{t("intercompany.form.counterparty")}</span><select value={counterpartyCompanyId} onChange={(event) => setCounterpartyCompanyId(event.target.value)}>
      {counterparts.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
    </select></label>
    {optionsError ? <p className="form-error" role="alert">{optionsError}</p> : !options ? <Spinner label={t("intercompany.loading")} /> : <>
      <label><span>{t("intercompany.form.customer")}</span><select value={customerId} disabled={!options.canLinkCustomers} onChange={(event) => setCustomerId(event.target.value)}>
        <option value="">{t("intercompany.form.none")}</option>
        {withCurrent(options.customers, existing?.customer).map((party) => <option key={party.id} value={party.id}>{party.code} · {party.nameAr}</option>)}
      </select></label>
      <label><span>{t("intercompany.form.supplier")}</span><select value={supplierId} disabled={!options.canLinkSuppliers} onChange={(event) => setSupplierId(event.target.value)}>
        <option value="">{t("intercompany.form.none")}</option>
        {withCurrent(options.suppliers, existing?.supplier).map((party) => <option key={party.id} value={party.id}>{party.code} · {party.nameAr}</option>)}
      </select></label>
      <Button type="submit" icon="check" disabled={busy || !counterpartyCompanyId}>{existing && !customerId && !supplierId ? t("intercompany.form.remove") : t("intercompany.form.save")}</Button>
    </>}
  </form>;
}
