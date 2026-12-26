import { useActionDialog } from "../ActionDialog";
import { localizedReferenceName, translate as t } from "../i18n";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows, requestIfAllowed, requestValue } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { endpointPermissionPolicies } from "../endpoint-permissions";
import type { Account, Address, ListResponse, Supplier } from "../types";
import { Button, EmptyState, Icon, Pagination, Spinner, PageHeader } from "../ui";
import { SupplierForm } from "./SupplierForm";
import { SupplierDetails } from "./SupplierDetails";
import { AddressForm } from "./AddressForm";
import type { Notice } from "./suppliers-page-shared";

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
