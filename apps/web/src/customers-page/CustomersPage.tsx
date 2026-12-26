import { useActionDialog } from "../ActionDialog";
import { localizedReferenceName, translate as t } from "../i18n";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows, requestIfAllowed, requestValue } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { endpointPermissionPolicies } from "../endpoint-permissions";
import type { Account, Address, ListResponse, Customer } from "../types";
import { Button, EmptyState, Icon, Pagination, Spinner, PageHeader } from "../ui";
import { CustomerForm } from "./CustomerForm";
import { CustomerDetails } from "./CustomerDetails";
import { AddressForm } from "./AddressForm";
import type { Notice } from "./customers-page-shared";

export function CustomersPage({ notify }: { notify: Notice }) {
  const { permissionSet } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const managePolicy = actionPermissionPolicies.customers.manage;
  const canManage = allows(permissionSet, managePolicy);
  const [items, setItems] = useState<Customer[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [active, setActive] = useState("true");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<"create" | "edit" | null>(null);
  const [selected, setSelected] = useState<Customer | null>(null);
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
      const result = await api<ListResponse<Customer>>(`/customers?${query}`);
      setItems(result.data);
      setMeta(result.meta);
      if (selected) {
        const current = result.data.find((item) => item.id === selected.id);
        if (current) setSelected(current);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.customers.001"));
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
      setSelected(await api<Customer>(`/customers/${id}`));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.customers.002"), "error");
    }
  }

  async function deactivate() {
    if (!canManage || !selected) return;
    const answer = await askAction({ title: t("tradeAction.deactivate.title", { value1: localizedReferenceName(selected) }), message: t("tradeAction.deactivate.message"), confirmLabel: t("tradeAction.deactivate.confirm"), danger: true, reason: { label: t("actionDialog.reason") } });
    if (!answer) return;
    const reason = answer.reason;
    try {
      await api(`/customers/${selected.id}/deactivate`, {
        method: "POST",
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setSelected(null);
      notify(t("pages.customers.005"));
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.customers.006"), "error");
    }
  }

  async function removeAddress(address: Address) {
    if (!canManage || !selected) return;
    const answer = await askAction({ title: t("tradeAction.addressDelete.title", { value1: address.line1 }), message: t("tradeAction.addressDelete.message"), confirmLabel: t("tradeAction.addressDelete.confirm"), danger: true });
    if (!answer) return;
    try {
      await api<void>(
        `/customers/${selected.id}/addresses/${address.id}`,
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
      <PageHeader kicker={t("pages.customers.010")} title={t("pages.customers.011")} description={t("pages.customers.012")} actions={<Can policy={managePolicy}><Button icon="plus" onClick={() => setForm("create")}>{t("pages.customers.013")}</Button></Can>} />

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
            aria-label={t("pages.customers.014")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("pages.customers.015")}
          />
          <button type="submit">{t("pages.accounts.026")}</button>
        </form>
        <select
          aria-label={t("pages.customers.017")}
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
        <Spinner label={t("pages.customers.022")} />
      ) : items.length === 0 ? (
        <EmptyState
          title={t("pages.customers.023")}
          description={
            submittedSearch
              ? t("pages.customers.024")
              : t("pages.customers.025")
          }
          action={
            !submittedSearch && (
              <Can policy={managePolicy}><Button icon="plus" onClick={() => setForm("create")}>{t("pages.customers.026")}</Button></Can>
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
                  <th>{t("pages.customers.028")}</th>
                  <th>{t("pages.customers.029")}</th>
                  <th>{t("pages.customers.030")}</th>
                  <th>{t("pages.accounts.043")}</th>
                  <th><span className="sr-only">{t("pages.customers.032")}</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((customer) => (
                  <tr key={customer.id}>
                    <td><span className="code-pill">{customer.code}</span></td>
                    <td>
                      <button
                        className="text-link strong"
                        onClick={() => void openDetails(customer.id)}
                      >
                        {localizedReferenceName(customer)}
                      </button>
                      {customer.nameEn && <small>{customer.nameEn}</small>}
                    </td>
                    <td>
                      <span>{customer.phone || "—"}</span>
                      {customer.email && <small>{customer.email}</small>}
                    </td>
                    <td>{customer.taxNumberMasked || "—"}</td>
                    <td>
                      <span className={`status-chip ${customer.isActive ? "active" : "inactive"}`}>
                        {customer.isActive ? t("pages.accounts.028") : t("pages.customers.034")}
                      </span>
                    </td>
                    <td>
                      <Button variant="ghost" onClick={() => void openDetails(customer.id)}>{t("pages.customers.035")}</Button>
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
        <CustomerForm
          customer={form === "edit" ? selected : null}
          accounts={accounts}
          onClose={() => setForm(null)}
          onSaved={async (customer) => {
            setForm(null);
            setSelected(customer);
            notify(form === "create" ? t("pages.customers.036") : t("pages.customers.037"));
            await load();
          }}
        />
      )}

      {selected && !form && (
        <CustomerDetails
          customer={selected}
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
          customerId={selected.id}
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
