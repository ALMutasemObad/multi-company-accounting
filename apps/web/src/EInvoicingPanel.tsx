import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { allows } from "./authorization";
import { useAuthorization } from "./authorization-context";
import { translate as t } from "./i18n";
import type { Customer, ListResponse } from "./types";
import { Button, Spinner } from "./ui";

/** ADR-150: ZATCA e-invoicing settings, zero-rate categories, buyer profiles and the issued log. */
export const eInvoicingPermissionPolicies = {
  view: { permission: "e_invoicing.view" },
  manage: { permission: "e_invoicing.manage" },
} as const;

type InvoiceTypeMode = "SIMPLIFIED_ONLY" | "BY_BUYER";
type SettingsForm = {
  isEnabled: boolean; invoiceTypeMode: InvoiceTypeMode; sellerName: string; vatNumber: string; otherIdScheme: string; otherIdValue: string;
  street: string; buildingNumber: string; additionalNumber: string; district: string; city: string; postalCode: string;
};
type SettingsView = {
  settings: (Omit<SettingsForm, "additionalNumber"> & { additionalNumber: string | null; version: number; environment: string; enabledAt: string | null }) | null;
  readiness: { baseCurrencyCode: string | null; currencySupported: boolean; zeroRateTaxRatesWithoutCategory: Array<{ id: string; code: string; nameAr: string }> };
  chain: { lastCounter: number };
};
type TaxCategoryRow = { taxRate: { id: string; code: string; nameAr: string; rate: string; isActive: boolean }; category: { category: "Z" | "E" | "O"; exemptionReasonCode: string; exemptionReason: string; version: number } | null };
type TaxCategoryList = { reasons: Array<{ code: string; category: "Z" | "E" | "O" }>; items: TaxCategoryRow[] };
type BuyerProfile = { vatNumber: string | null; otherIdScheme: string | null; otherIdValue: string | null; street: string; buildingNumber: string | null; additionalNumber: string | null; district: string | null; city: string; postalCode: string | null; countryCode: string; version: number };
type EInvoiceDocument = { id: string; salesInvoiceId: string; documentNumber: string; counter: number; invoiceKind: "STANDARD" | "SIMPLIFIED"; typeCode: string; issueTimestamp: string; invoiceHash: string; currencyCode: string; payableAmount: string; taxAmount: string; submissionStatus: "NOT_SUBMITTED" | "REPORTED" | "CLEARED" | "REJECTED" };

const SELLER_SCHEMES = ["CRN", "MOM", "MLS", "700", "SAG", "OTH"] as const;
const BUYER_SCHEMES = ["TIN", "CRN", "MOM", "MLS", "700", "SAG", "NAT", "GCC", "IQA", "PAS", "OTH"] as const;
const emptySettings: SettingsForm = { isEnabled: false, invoiceTypeMode: "SIMPLIFIED_ONLY", sellerName: "", vatNumber: "", otherIdScheme: "CRN", otherIdValue: "", street: "", buildingNumber: "", additionalNumber: "", district: "", city: "", postalCode: "" };
const emptyBuyer = { vatNumber: "", otherIdScheme: "", otherIdValue: "", street: "", buildingNumber: "", additionalNumber: "", district: "", city: "", postalCode: "", countryCode: "SA" };
const orNull = (value: string) => (value.trim() ? value.trim() : null);
const fetchEInvoicing = () => Promise.all([
  api<SettingsView>("/e-invoicing/settings"),
  api<TaxCategoryList>("/e-invoicing/tax-categories"),
  api<{ items: EInvoiceDocument[] }>("/e-invoicing/documents?page=1&pageSize=20"),
]);

export function EInvoicingPanel({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const { permissionSet } = useAuthorization();
  const canView = allows(permissionSet, eInvoicingPermissionPolicies.view);
  const canManage = allows(permissionSet, eInvoicingPermissionPolicies.manage);
  const [view, setView] = useState<SettingsView | null>(null);
  const [form, setForm] = useState<SettingsForm>(emptySettings);
  const [categories, setCategories] = useState<TaxCategoryList | null>(null);
  const [documents, setDocuments] = useState<EInvoiceDocument[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [buyerCustomerId, setBuyerCustomerId] = useState("");
  const [buyer, setBuyer] = useState(emptyBuyer);
  const [buyerVersion, setBuyerVersion] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(canView);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const apply = useCallback(([settings, taxCategories, issued]: Awaited<ReturnType<typeof fetchEInvoicing>>) => {
    setView(settings);
    setCategories(taxCategories);
    setDocuments(issued.items);
    if (settings.settings) setForm({ ...settings.settings, additionalNumber: settings.settings.additionalNumber ?? "" });
  }, []);
  const load = useCallback(async () => apply(await fetchEInvoicing()), [apply]);

  useEffect(() => {
    if (!canView) return;
    let active = true;
    void fetchEInvoicing()
      .then((result) => { if (active) apply(result); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : t("eInvoicing.loadError")); })
      .finally(() => { if (active) setLoading(false); });
    if (canManage) {
      void api<ListResponse<Customer>>("/customers?page=1&pageSize=100&active=true")
        .then((result) => { if (active) setCustomers(result.data); })
        .catch(() => undefined);
    }
    return () => { active = false; };
  }, [canView, canManage, apply]);

  if (!canView) return null;
  if (loading) return <Spinner label={t("eInvoicing.loading")} />;

  const field = (key: keyof SettingsForm) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!canManage || saving) return;
    setSaving(true); setError("");
    try {
      await api("/e-invoicing/settings", { method: "PUT", body: JSON.stringify({ ...form, additionalNumber: orNull(form.additionalNumber), ...(view?.settings ? { version: view.settings.version } : {}) }) });
      await load();
      notify(t("eInvoicing.saved"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("eInvoicing.saveError")); } finally { setSaving(false); }
  }

  async function saveCategory(row: TaxCategoryRow, category: "Z" | "E" | "O", exemptionReasonCode: string, exemptionReason: string) {
    setError("");
    try {
      await api(`/e-invoicing/tax-categories/${row.taxRate.id}`, { method: "PUT", body: JSON.stringify({ category, exemptionReasonCode, exemptionReason, ...(row.category ? { version: row.category.version } : {}) }) });
      await load();
      notify(t("eInvoicing.categorySaved"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("eInvoicing.saveError")); }
  }

  async function pickBuyer(customerId: string) {
    setBuyerCustomerId(customerId);
    setBuyer(emptyBuyer); setBuyerVersion(undefined);
    if (!customerId) return;
    try {
      const result = await api<{ profile: BuyerProfile | null }>(`/e-invoicing/buyer-profiles/${customerId}`);
      if (result.profile) {
        const profile = result.profile;
        setBuyer({ vatNumber: profile.vatNumber ?? "", otherIdScheme: profile.otherIdScheme ?? "", otherIdValue: profile.otherIdValue ?? "", street: profile.street, buildingNumber: profile.buildingNumber ?? "", additionalNumber: profile.additionalNumber ?? "", district: profile.district ?? "", city: profile.city, postalCode: profile.postalCode ?? "", countryCode: profile.countryCode });
        setBuyerVersion(profile.version);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("eInvoicing.loadError")); }
  }

  async function saveBuyer(event: FormEvent) {
    event.preventDefault();
    if (!buyerCustomerId) return;
    setError("");
    try {
      const saved = await api<BuyerProfile>(`/e-invoicing/buyer-profiles/${buyerCustomerId}`, { method: "PUT", body: JSON.stringify({
        vatNumber: orNull(buyer.vatNumber), otherIdScheme: orNull(buyer.otherIdScheme), otherIdValue: orNull(buyer.otherIdValue), street: buyer.street, buildingNumber: orNull(buyer.buildingNumber),
        additionalNumber: orNull(buyer.additionalNumber), district: orNull(buyer.district), city: buyer.city, postalCode: orNull(buyer.postalCode), countryCode: buyer.countryCode.trim().toUpperCase(),
        ...(buyerVersion !== undefined ? { version: buyerVersion } : {}),
      }) });
      setBuyerVersion(saved.version);
      notify(t("eInvoicing.buyerSaved"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("eInvoicing.saveError")); }
  }

  const buyerField = (key: keyof typeof emptyBuyer) => (event: { target: { value: string } }) => setBuyer({ ...buyer, [key]: event.target.value });
  const missing = view?.readiness.zeroRateTaxRatesWithoutCategory ?? [];

  return <section className="settings-card e-invoicing-card">
    <div className="card-heading"><div><h2>{t("eInvoicing.title")}</h2><p>{t("eInvoicing.description")}</p></div></div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {view && !view.readiness.currencySupported && <div className="form-error" role="alert">{t("eInvoicing.currencyNotSupported")}</div>}
    {missing.length > 0 && <div className="form-hint" role="status">{t("eInvoicing.missingCategories")} {missing.map((rate) => rate.code).join("، ")}</div>}
    <p className="form-hint">{t("eInvoicing.phaseNote")}</p>

    <form onSubmit={(event) => void saveSettings(event)}>
      <div className="form-grid">
        <label className="check-field full setting-switch">
          <input type="checkbox" checked={form.isEnabled} disabled={!canManage} onChange={(event) => setForm({ ...form, isEnabled: event.target.checked })} />
          <span><strong>{t("eInvoicing.enabled")}</strong><small>{t("eInvoicing.enabledNote")}</small></span>
        </label>
        <label><span>{t("eInvoicing.mode")}</span><select value={form.invoiceTypeMode} disabled={!canManage} onChange={(event) => setForm({ ...form, invoiceTypeMode: event.target.value as InvoiceTypeMode })}>
          <option value="SIMPLIFIED_ONLY">{t("eInvoicing.modeSimplified")}</option>
          <option value="BY_BUYER">{t("eInvoicing.modeByBuyer")}</option>
        </select></label>
        <label><span>{t("eInvoicing.sellerName")}</span><input value={form.sellerName} disabled={!canManage} onChange={field("sellerName")} maxLength={200} required /></label>
        <label><span>{t("eInvoicing.vatNumber")}</span><input value={form.vatNumber} dir="ltr" inputMode="numeric" pattern="3[0-9]{13}3" disabled={!canManage} onChange={field("vatNumber")} required /></label>
        <label><span>{t("eInvoicing.otherIdScheme")}</span><select value={form.otherIdScheme} disabled={!canManage} onChange={field("otherIdScheme")}>{SELLER_SCHEMES.map((scheme) => <option key={scheme} value={scheme}>{t(`eInvoicing.schemes.${scheme}`)}</option>)}</select></label>
        <label><span>{t("eInvoicing.otherIdValue")}</span><input value={form.otherIdValue} dir="ltr" disabled={!canManage} onChange={field("otherIdValue")} maxLength={50} required /></label>
        <label><span>{t("eInvoicing.street")}</span><input value={form.street} disabled={!canManage} onChange={field("street")} maxLength={200} required /></label>
        <label><span>{t("eInvoicing.buildingNumber")}</span><input value={form.buildingNumber} dir="ltr" inputMode="numeric" pattern="[0-9]{4}" disabled={!canManage} onChange={field("buildingNumber")} required /></label>
        <label><span>{t("eInvoicing.additionalNumber")}</span><input value={form.additionalNumber} dir="ltr" inputMode="numeric" pattern="[0-9]{4}" disabled={!canManage} onChange={field("additionalNumber")} /></label>
        <label><span>{t("eInvoicing.district")}</span><input value={form.district} disabled={!canManage} onChange={field("district")} maxLength={120} required /></label>
        <label><span>{t("eInvoicing.city")}</span><input value={form.city} disabled={!canManage} onChange={field("city")} maxLength={120} required /></label>
        <label><span>{t("eInvoicing.postalCode")}</span><input value={form.postalCode} dir="ltr" inputMode="numeric" pattern="[0-9]{5}" disabled={!canManage} onChange={field("postalCode")} required /></label>
      </div>
      {canManage && <div className="form-actions"><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("common.save")}</Button></div>}
    </form>

    {categories && categories.items.length > 0 && <>
      <h3>{t("eInvoicing.categoriesTitle")}</h3>
      <p className="form-hint">{t("eInvoicing.categoriesDescription")}</p>
      <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("eInvoicing.taxRate")}</th><th>{t("eInvoicing.category")}</th><th>{t("eInvoicing.reasonCode")}</th><th>{t("eInvoicing.reasonText")}</th><th></th></tr></thead>
        <tbody>{categories.items.map((row) => <TaxCategoryEditor key={row.taxRate.id} row={row} reasons={categories.reasons} disabled={!canManage} onSave={saveCategory} />)}</tbody>
      </table></div>
    </>}

    {canManage && <>
      <h3>{t("eInvoicing.buyerTitle")}</h3>
      <p className="form-hint">{t("eInvoicing.buyerDescription")}</p>
      <form onSubmit={(event) => void saveBuyer(event)}>
        <div className="form-grid">
          <label className="full"><span>{t("eInvoicing.customer")}</span><select value={buyerCustomerId} onChange={(event) => void pickBuyer(event.target.value)}>
            <option value="">{t("eInvoicing.chooseCustomer")}</option>
            {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.code} — {customer.nameAr}</option>)}
          </select></label>
          {buyerCustomerId && <>
            <label><span>{t("eInvoicing.vatNumber")}</span><input value={buyer.vatNumber} dir="ltr" inputMode="numeric" pattern="3[0-9]{13}3" onChange={buyerField("vatNumber")} /></label>
            <label><span>{t("eInvoicing.otherIdScheme")}</span><select value={buyer.otherIdScheme} onChange={buyerField("otherIdScheme")}><option value="">—</option>{BUYER_SCHEMES.map((scheme) => <option key={scheme} value={scheme}>{t(`eInvoicing.schemes.${scheme}`)}</option>)}</select></label>
            <label><span>{t("eInvoicing.otherIdValue")}</span><input value={buyer.otherIdValue} dir="ltr" onChange={buyerField("otherIdValue")} maxLength={50} /></label>
            <label><span>{t("eInvoicing.street")}</span><input value={buyer.street} onChange={buyerField("street")} maxLength={200} required /></label>
            <label><span>{t("eInvoicing.buildingNumber")}</span><input value={buyer.buildingNumber} dir="ltr" inputMode="numeric" onChange={buyerField("buildingNumber")} /></label>
            <label><span>{t("eInvoicing.district")}</span><input value={buyer.district} onChange={buyerField("district")} maxLength={120} /></label>
            <label><span>{t("eInvoicing.city")}</span><input value={buyer.city} onChange={buyerField("city")} maxLength={120} required /></label>
            <label><span>{t("eInvoicing.postalCode")}</span><input value={buyer.postalCode} dir="ltr" onChange={buyerField("postalCode")} maxLength={10} /></label>
            <label><span>{t("eInvoicing.countryCode")}</span><input value={buyer.countryCode} dir="ltr" maxLength={2} onChange={buyerField("countryCode")} required /></label>
          </>}
        </div>
        {buyerCustomerId && <div className="form-actions"><Button type="submit">{t("eInvoicing.saveBuyer")}</Button></div>}
      </form>
    </>}

    <h3>{t("eInvoicing.logTitle")}</h3>
    <p className="form-hint">{t("eInvoicing.logDescription")} {view?.chain.lastCounter ?? 0}</p>
    {documents.length === 0 ? <p>{t("eInvoicing.logEmpty")}</p> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
      <thead><tr><th>{t("eInvoicing.counter")}</th><th>{t("eInvoicing.documentNumber")}</th><th>{t("eInvoicing.kind")}</th><th>{t("eInvoicing.issuedAt")}</th><th>{t("eInvoicing.payable")}</th><th>{t("eInvoicing.tax")}</th><th>{t("eInvoicing.status")}</th><th></th></tr></thead>
      <tbody>{documents.map((document) => <tr key={document.id}>
        <td dir="ltr">{document.counter}</td>
        <td dir="ltr">{document.documentNumber}</td>
        <td>{t(document.typeCode === "381" ? "eInvoicing.kinds.CREDIT" : `eInvoicing.kinds.${document.invoiceKind}`)}</td>
        <td dir="ltr">{document.issueTimestamp.replace("T", " ")}</td>
        <td dir="ltr">{document.payableAmount} {document.currencyCode}</td>
        <td dir="ltr">{document.taxAmount}</td>
        <td>{t(`eInvoicing.statuses.${document.submissionStatus}`)}</td>
        <td><a href={`/api/v1/sales-invoices/${document.salesInvoiceId}/e-invoice.xml`} download>{t("eInvoicing.downloadXml")}</a></td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function TaxCategoryEditor({ row, reasons, disabled, onSave }: { row: TaxCategoryRow; reasons: TaxCategoryList["reasons"]; disabled: boolean; onSave: (row: TaxCategoryRow, category: "Z" | "E" | "O", code: string, text: string) => Promise<void> }) {
  const [category, setCategory] = useState<"Z" | "E" | "O">(row.category?.category ?? "Z");
  const [code, setCode] = useState(row.category?.exemptionReasonCode ?? "");
  const [text, setText] = useState(row.category?.exemptionReason ?? "");
  const options = reasons.filter((reason) => reason.category === category);
  return <tr>
    <td><strong dir="ltr">{row.taxRate.code}</strong> {row.taxRate.nameAr}</td>
    <td><select aria-label={t("eInvoicing.category")} value={category} disabled={disabled} onChange={(event) => { setCategory(event.target.value as "Z" | "E" | "O"); setCode(""); }}>
      <option value="Z">{t("eInvoicing.categories.Z")}</option><option value="E">{t("eInvoicing.categories.E")}</option><option value="O">{t("eInvoicing.categories.O")}</option>
    </select></td>
    <td><select aria-label={t("eInvoicing.reasonCode")} value={code} disabled={disabled} onChange={(event) => setCode(event.target.value)}>
      <option value="">—</option>{options.map((reason) => <option key={reason.code} value={reason.code}>{reason.code}</option>)}
    </select></td>
    <td><input aria-label={t("eInvoicing.reasonText")} value={text} disabled={disabled} maxLength={300} onChange={(event) => setText(event.target.value)} /></td>
    <td>{!disabled && <Button variant="ghost" disabled={!code || !text.trim()} onClick={() => void onSave(row, category, code, text)}>{t("common.save")}</Button>}</td>
  </tr>;
}
