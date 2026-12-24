import { useActionDialog } from "./ActionDialog";
import {
  localizedReferenceName,
  translate as t } from "./i18n";
import { FormEvent,
  useCallback,
  useEffect,
  useState } from "react";
import { api,
  ApiError } from "./api";
import { actionPermissionPolicies } from "./action-permissions";
import { allows,
  requestIfAllowed,
  requestValue } from "./authorization";
import { Can, useAuthorization } from "./authorization-context";
import { endpointPermissionPolicies } from "./endpoint-permissions";
import type { Account,
  Address,
  ListResponse,
  Supplier } from "./types";
import {
  Button,
  EmptyState,
  Icon,
  Modal,
  Pagination,
  Spinner,
  PageHeader,
} from "./ui";
import { CountrySelect } from "./reference-selects";

type Notice = (message: string, tone?: "success" | "error") => void;

export function SuppliersPage({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const managePolicy = actionPermissionPolicies.suppliers.manage;
  const canManage = allows(permissionSet, managePolicy);
  const [items, setItems] = useState<Supplier[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [active, setActive] = useState("true");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<"create" | "edit" | null>(null);
  const [selected, setSelected] = useState<Supplier | null>(null);
  const [addressForm, setAddressForm] = useState<Address | "new" | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({
        page: String(page),
        pageSize: "10",
        ...(submittedSearch ? { search: submittedSearch } : {}),
        ...(active ? { active } : {}),
      });
      const result = await api<ListResponse<Supplier>>(`/suppliers?${query}`);
      setItems(result.data);
      setMeta(result.meta);
      if (selected) {
        const current = result.data.find((item) => item.id === selected.id);
        if (current) setSelected(current);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.suppliers.001"));
    } finally {
      setLoading(false);
    }
  }, [active, page, selected?.id, submittedSearch]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void requestIfAllowed(
      permissionSet,
      endpointPermissionPolicies.accounts,
      () => api<ListResponse<Account>>("/accounts?page=1&pageSize=100&active=true"),
    )
      .then((outcome) => {
        const result = requestValue(outcome);
        setAccounts(
          result?.data.filter((account) => account.allowsPosting && account.isActive) ?? [],
        );
      });
  }, [permissionSet]);

  async function openDetails(id: string) {
    try {
      setSelected(await api<Supplier>(`/suppliers/${id}`));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.suppliers.002"), "error");
    }
  }

  async function deactivate() {
    if (!canManage || !selected) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(selected) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/suppliers/${selected.id}/deactivate`, {
        method: "POST",
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setSelected(null);
      notify(t("pages.suppliers.005"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.suppliers.006"), "error");
    }
  }

  async function removeAddress(address: Address) {
    if (!canManage || !selected) return;
    const answer = await askAction({ title: t("tradeAction.addressDelete.title", { value1: address.line1 }), message: t("tradeAction.addressDelete.message"), confirmLabel: t("tradeAction.addressDelete.confirm"), danger: true });
    if (!answer) return;
    try {
      await api<void>(
        `/suppliers/${selected.id}/addresses/${address.id}`,
        { method: "DELETE" },
      );
      await openDetails(selected.id);
      notify(t("pages.customers.008"));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.customers.009"), "error");
    }
  }

  return (
    <section className="workspace-page">
      <PageHeader kicker={t("pages.customers.010")} title={t("pages.manual-journals.065")} description={t("pages.suppliers.012")} actions={<Can policy={managePolicy}><Button icon="plus" onClick={() => setForm("create")}>{t("pages.suppliers.013")}</Button></Can>} />

      <div className="toolbar">
        <form
          className="search-box"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setSubmittedSearch(search.trim());
          }}
        >
          <Icon name="search" size={18} />
          <input
            aria-label={t("pages.suppliers.014")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("pages.customers.015")}
          />
          <button type="submit">{t("pages.accounts.026")}</button>
        </form>
        <select
          aria-label={t("pages.suppliers.017")}
          value={active}
          onChange={(event) => {
            setPage(1);
            setActive(event.target.value);
          }}
        >
          <option value="true">{t("pages.customers.018")}</option>
          <option value="false">{t("pages.customers.019")}</option>
          <option value="">{t("pages.customers.020")}</option>
        </select>
      </div>

      {error ? (
        <div className="error-panel" role="alert">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => void load()}>{t("pages.customers.021")}</Button>
        </div>
      ) : loading ? (
        <Spinner label={t("pages.suppliers.022")} />
      ) : items.length === 0 ? (
        <EmptyState
          title={t("pages.suppliers.023")}
          description={
            submittedSearch
              ? t("pages.customers.024")
              : canManage ? t("pages.suppliers.025") : t("referencePicker.empty")
          }
          action={
            !submittedSearch && (
              <Can policy={managePolicy}><Button icon="plus" onClick={() => setForm("create")}>{t("pages.suppliers.026")}</Button></Can>
            )
          }
        />
      ) : (
        <>
          <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("pages.accounts.059")}</th>
                  <th>{t("pages.suppliers.028")}</th>
                  <th>{t("pages.customers.029")}</th>
                  <th>{t("pages.customers.030")}</th>
                  <th>{t("pages.accounts.043")}</th>
                  <th><span className="sr-only">{t("pages.customers.032")}</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((supplier) => (
                  <tr key={supplier.id}>
                    <td><span className="code-pill">{supplier.code}</span></td>
                    <td>
                      <button
                        className="text-link strong"
                        onClick={() => void openDetails(supplier.id)}
                      >
                        {localizedReferenceName(supplier)}
                      </button>
                      {supplier.nameEn && <small>{supplier.nameEn}</small>}
                    </td>
                    <td>
                      <span>{supplier.phone || "—"}</span>
                      {supplier.email && <small>{supplier.email}</small>}
                    </td>
                    <td>{supplier.taxNumberMasked || "—"}</td>
                    <td>
                      <span className={`status-chip ${supplier.isActive ? "active" : "inactive"}`}>
                        {supplier.isActive ? t("pages.accounts.028") : t("pages.customers.034")}
                      </span>
                    </td>
                    <td>
                      <Button variant="ghost" onClick={() => void openDetails(supplier.id)}>{t("pages.customers.035")}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination {...meta} page={page} onChange={setPage} />
        </>
      )}

      {form && canManage && (
        <SupplierForm
          supplier={form === "edit" ? selected : null}
          accounts={accounts}
          onClose={() => setForm(null)}
          onSaved={async (supplier) => {
            setForm(null);
            setSelected(supplier);
            notify(form === "create" ? t("pages.suppliers.036") : t("pages.suppliers.037"));
            await load();
          }}
        />
      )}

      {selected && !form && (
        <SupplierDetails
          supplier={selected}
          accounts={accounts}
          onClose={() => setSelected(null)}
          onEdit={() => { if (canManage) setForm("edit"); }}
          onDeactivate={() => void deactivate()}
          onAddAddress={() => { if (canManage) setAddressForm("new"); }}
          onEditAddress={(address) => { if (canManage) setAddressForm(address); }}
          onDeleteAddress={(address) => void removeAddress(address)}
        />
      )}

      {addressForm && selected && canManage && (
        <AddressForm
          supplierId={selected.id}
          address={addressForm === "new" ? null : addressForm}
          onClose={() => setAddressForm(null)}
          onSaved={async () => {
            setAddressForm(null);
            await openDetails(selected.id);
            notify(t("pages.customers.038"));
          }}
        />
      )}
      {actionDialog}
    </section>
  );
}

function SupplierForm({
  supplier,
  accounts,
  onClose,
  onSaved,
}: {
  supplier: Supplier | null;
  accounts: Account[];
  onClose: () => void;
  onSaved: (supplier: Supplier) => void;
}) {
  const { permissionSet } = useAuthorization();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allows(permissionSet, actionPermissionPolicies.suppliers.manage)) return;
    setSaving(true);
    setError("");
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const payload = {
      payableAccountId: value("payableAccountId"),
      nameAr: value("nameAr"),
      nameEn: value("nameEn") || null,
      phone: value("phone") || null,
      email: value("email") || null,
      ...(value("taxNumber") ? { taxNumber: value("taxNumber") } : {}),
      ...(!supplier && value("addressLine1")
        ? {
            addresses: [
              {
                addressType: "PAYMENT",
                line1: value("addressLine1"),
                city: value("city") || null,
                countryCode: value("countryCode").toUpperCase() || null,
                isPrimary: true,
              },
            ],
          }
        : {}),
    };
    try {
      const result = await api<Supplier>(
        supplier ? `/suppliers/${supplier.id}` : "/suppliers",
        {
          method: supplier ? "PATCH" : "POST",
          body: JSON.stringify(payload),
        },
      );
      onSaved(result);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t("pages.suppliers.039"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      title={supplier ? t("pages.suppliers.040") : t("pages.suppliers.041")}
      description={t("pages.customers.042")}
      onClose={onClose}
      wide
    >
      <form className="form-grid" onSubmit={submit}>
        {error && <div className="form-error full" role="alert">{error}</div>}
        <label>
          <span>{t("pages.suppliers.043")}</span>
          <select name="payableAccountId" defaultValue={supplier?.payableAccountId} required>
            <option value="">{t("pages.customers.044")}</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.code} — {localizedReferenceName(account)}
              </option>
            ))}
          </select>
        </label>
        {supplier ? (
          <label>
            <span>{t("pages.suppliers.045")}</span>
            <input dir="ltr" value={supplier.code} readOnly />
          </label>
        ) : (
          <div className="inline-notice neutral full">{t("pages.suppliers.070")}</div>
        )}
        <label>
          <span>{t("pages.customers.046")}</span>
          <input name="nameAr" defaultValue={supplier?.nameAr} maxLength={200} required />
        </label>
        <label>
          <span>{t("pages.accounts.055")}</span>
          <input name="nameEn" dir="ltr" defaultValue={supplier?.nameEn ?? ""} maxLength={200} />
        </label>
        <label>
          <span>{t("pages.customers.048")}</span>
          <input name="phone" inputMode="tel" dir="ltr" defaultValue={supplier?.phone ?? ""} maxLength={40} />
        </label>
        <label>
          <span>{t("pages.admin.034")}</span>
          <input name="email" type="email" dir="ltr" defaultValue={supplier?.email ?? ""} maxLength={320} />
        </label>
        <label className="full">
          <span>{t("pages.customers.050")}{supplier && t("pages.customers.051")}</span>
          <input name="taxNumber" dir="ltr" maxLength={64} placeholder={supplier?.taxNumberMasked ?? ""} />
        </label>
        {!supplier && (
          <fieldset className="full nested-fields">
            <legend>{t("pages.suppliers.052")}</legend>
            <label>
              <span>{t("pages.customers.053")}</span>
              <input name="addressLine1" maxLength={200} />
            </label>
            <label>
              <span>{t("pages.customers.054")}</span>
              <input name="city" maxLength={100} />
            </label>
            <label>
              <span>{t("pages.customers.055")}</span>
              <CountrySelect name="countryCode" ariaLabel={t("pages.customers.055")} />
            </label>
          </fieldset>
        )}
        <div className="modal-actions full">
          <Button type="button" variant="secondary" onClick={onClose}>{t("pages.accounts.065")}</Button>
          <Button type="submit" disabled={saving}>
            {saving ? t("pages.accounts.066") : t("pages.suppliers.058")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function SupplierDetails({
  supplier,
  accounts,
  onClose,
  onEdit,
  onDeactivate,
  onAddAddress,
  onEditAddress,
  onDeleteAddress,
}: {
  supplier: Supplier;
  accounts: Account[];
  onClose: () => void;
  onEdit: () => void;
  onDeactivate: () => void;
  onAddAddress: () => void;
  onEditAddress: (address: Address) => void;
  onDeleteAddress: (address: Address) => void;
}) {
  const account = accounts.find((item) => item.id === supplier.payableAccountId);
  return (
    <Modal title={localizedReferenceName(supplier)} description={t("pages.suppliers.059", { value1: supplier.code })} onClose={onClose} wide>
      <div className="detail-actions">
        <Can policy={actionPermissionPolicies.suppliers.manage}><Button variant="secondary" icon="edit" onClick={onEdit}>{t("pages.accounts.048")}</Button></Can>
        {supplier.isActive && <Can policy={actionPermissionPolicies.suppliers.manage}>
          <Button variant="danger" icon="ban" onClick={onDeactivate}>{t("pages.accounts.049")}</Button>
        </Can>}
      </div>
      <dl className="detail-grid">
        <div><dt>{t("pages.suppliers.062")}</dt><dd>{account ? `${account.code} — ${localizedReferenceName(account)}` : supplier.payableAccountId}</dd></div>
        <div><dt>{t("pages.accounts.043")}</dt><dd>{supplier.isActive ? t("pages.accounts.028") : t("pages.customers.034")}</dd></div>
        <div><dt>{t("pages.customers.063")}</dt><dd>{supplier.phone || t("pages.customers.064")}</dd></div>
        <div><dt>{t("pages.customers.065")}</dt><dd>{supplier.email || t("pages.customers.064")}</dd></div>
        <div><dt>{t("pages.customers.030")}</dt><dd>{supplier.taxNumberMasked || t("pages.customers.064")}</dd></div>
      </dl>
      <div className="subsection-heading">
        <div><h3>{t("pages.customers.066")}</h3><p>{supplier.addresses.length}{t("pages.customers.067")}</p></div>
        <Can policy={actionPermissionPolicies.suppliers.manage}><Button variant="secondary" icon="plus" onClick={onAddAddress}>{t("pages.customers.068")}</Button></Can>
      </div>
      {supplier.addresses.length === 0 ? (
        <div className="compact-empty">{t("pages.suppliers.069")}</div>
      ) : (
        <div className="address-list">
          {supplier.addresses.map((address) => (
            <article key={address.id} className="address-card">
              <Icon name="location" />
              <div>
                <strong>{addressTypeLabel(address.addressType)}</strong>
                {address.isPrimary && <span className="primary-tag">{t("pages.customers.070")}</span>}
                <p>{[address.line1, address.line2, address.city, address.region, address.postalCode, address.countryCode].filter(Boolean).join(t("pages.customers.071"))}</p>
              </div>
              <div className="row-actions">
                <Can policy={actionPermissionPolicies.suppliers.manage}><button aria-label={t("pages.customers.072")} onClick={() => onEditAddress(address)}><Icon name="edit" size={17} /></button></Can>
                <Can policy={actionPermissionPolicies.suppliers.manage}><button aria-label={t("pages.customers.073")} className="danger-text" onClick={() => onDeleteAddress(address)}><Icon name="trash" size={17} /></button></Can>
              </div>
            </article>
          ))}
        </div>
      )}
    </Modal>
  );
}

function AddressForm({
  supplierId,
  address,
  onClose,
  onSaved,
}: {
  supplierId: string;
  address: Address | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { permissionSet } = useAuthorization();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allows(permissionSet, actionPermissionPolicies.suppliers.manage)) return;
    setSaving(true);
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const payload = {
      addressType: value("addressType"),
      line1: value("line1"),
      line2: value("line2") || null,
      city: value("city") || null,
      region: value("region") || null,
      postalCode: value("postalCode") || null,
      countryCode: value("countryCode").toUpperCase() || null,
      isPrimary: data.get("isPrimary") === "on",
    };
    try {
      await api(
        `/suppliers/${supplierId}/addresses${address ? `/${address.id}` : ""}`,
        { method: address ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.customers.074"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title={address ? t("pages.customers.072") : t("pages.customers.068")} onClose={onClose}>
      <form className="form-grid" onSubmit={submit}>
        {error && <div className="form-error full" role="alert">{error}</div>}
        <label>
          <span>{t("pages.customers.075")}</span>
          <select name="addressType" defaultValue={address?.addressType ?? "PAYMENT"}>
            <option value="PAYMENT">{t("pages.customers.085")}</option>
            <option value="LEGAL">{t("pages.customers.077")}</option>
            <option value="OTHER">{t("pages.customers.078")}</option>
          </select>
        </label>
        <label><span>{t("pages.customers.079")}</span><input name="line1" defaultValue={address?.line1} maxLength={200} required /></label>
        <label className="full"><span>{t("pages.customers.080")}</span><input name="line2" defaultValue={address?.line2 ?? ""} maxLength={200} /></label>
        <label><span>{t("pages.customers.054")}</span><input name="city" defaultValue={address?.city ?? ""} maxLength={100} /></label>
        <label><span>{t("pages.customers.081")}</span><input name="region" defaultValue={address?.region ?? ""} maxLength={100} /></label>
        <label><span>{t("pages.customers.082")}</span><input name="postalCode" dir="ltr" defaultValue={address?.postalCode ?? ""} maxLength={20} /></label>
        <label><span>{t("pages.customers.055")}</span><CountrySelect name="countryCode" defaultValue={address?.countryCode ?? ""} ariaLabel={t("pages.customers.055")} /></label>
        <label className="checkbox-field full"><input type="checkbox" name="isPrimary" defaultChecked={address?.isPrimary} /><span>{t("pages.customers.083")}</span></label>
        <div className="modal-actions full">
          <Button type="button" variant="secondary" onClick={onClose}>{t("pages.accounts.065")}</Button>
          <Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("pages.customers.084")}</Button>
        </div>
      </form>
    </Modal>
  );
}

const addressTypeLabel = (value: Address["addressType"]) =>
  ({ LEGAL: t("pages.customers.077"), BILLING: t("pages.customers.076"), PAYMENT: t("pages.customers.085"), OTHER: t("pages.customers.086") })[value];
