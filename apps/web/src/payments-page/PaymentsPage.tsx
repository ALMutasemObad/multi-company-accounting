import { useCallback, useEffect, useState } from "react";
import { documentCommandDialog, useActionDialog } from "../ActionDialog";
import { formatCalendarDate } from "../date-display";
import { useActiveBranches } from "../BranchesPanel";
import { DocumentBranchTag } from "../DocumentBranchTag";
import { translate as t } from "../i18n";
import { api, downloadPdf, idempotencyKey } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows, firstRequestFailure, requestIfAllowed, requestValue } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { companyCalendarDate } from "../company-calendar-date";
import { endpointPermissionPolicies } from "../endpoint-permissions";
import { formatMoney, statusLabel } from "../domain";
import type {
  Account,
  CashBankAccount,
  Currency,
  FiscalPeriod,
  ListResponse,
  Payment,
  PaymentMethod,
  PurchaseInvoice,
  Supplier,
} from "../types";
import { Button, FilterField, ListEmptyState, PageHeader, Pagination, SearchFilter, Spinner } from "../ui";
import { PaymentDetails } from "./PaymentDetails";
import { PaymentForm } from "./PaymentForm";
import { emptyReferences } from "./payments-page-shared";
import type { Notice, References } from "./payments-page-shared";

export function PaymentsPage({ notify }: { notify: Notice }) {
  const branches = useActiveBranches();
  const { permissionSet, selectedCompany } = useAuthorization();
  const permissions = actionPermissionPolicies.payments;
  const [items, setItems] = useState<Payment[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Payment | null>(null);
  const [form, setForm] = useState<"create" | "edit" | null>(null);
  const [references, setReferences] = useState<References>(emptyReferences);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({
        page: String(page),
        pageSize: "10",
        ...(status ? { status } : {}),
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
        ...(submittedSearch ? { search: submittedSearch } : {}),
      });
      const result = await api<ListResponse<Payment>>(`/payments?${query}`);
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.payments.001"));
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, page, status, submittedSearch]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      const results = await Promise.all([
        requestIfAllowed(permissionSet, endpointPermissionPolicies.suppliers, () =>
          api<ListResponse<Supplier>>("/suppliers?page=1&pageSize=100&active=true")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.accounts, () =>
          api<ListResponse<Account>>("/accounts?page=1&pageSize=100&active=true")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.fiscalPeriods, () =>
          api<ListResponse<FiscalPeriod>>("/fiscal-periods?page=1&pageSize=100")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.cashBankAccounts, () =>
          api<ListResponse<CashBankAccount>>("/cash-bank-accounts?page=1&pageSize=100")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.paymentMethods, () =>
          api<{ data: PaymentMethod[] }>("/payment-methods")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.currencies, () =>
          api<{ data: Currency[] }>("/currencies")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.purchaseInvoices, () =>
          api<ListResponse<PurchaseInvoice>>("/purchase-invoices?page=1&pageSize=100&documentType=PURCHASE_INVOICE&status=POSTED&outstandingOnly=true")),
      ]);
      const suppliers = requestValue(results[0]);
      const accounts = requestValue(results[1]);
      const periods = requestValue(results[2]);
      const cashBanks = requestValue(results[3]);
      const methods = requestValue(results[4]);
      const currencies = requestValue(results[5]);
      const purchaseInvoices = requestValue(results[6]);
      setReferences({
        suppliers: suppliers?.data.filter((item) => item.isActive) ?? [],
        accounts: accounts?.data.filter((item) => item.isActive && item.allowsPosting) ?? [],
        periods: periods?.data.filter((item) => item.status !== "CLOSED") ?? [],
        cashBanks: cashBanks?.data.filter((item) => item.isActive) ?? [],
        methods: methods?.data ?? [],
        currencies: currencies?.data ?? [],
        purchaseInvoices: purchaseInvoices?.data ?? [],
      });
      const cause = firstRequestFailure(results);
      if (cause) notify(cause instanceof Error ? cause.message : t("pages.manual-journals.002"), "error");
    })();
  }, [notify, permissionSet]);

  async function openDetails(id: string) {
    try {
      setSelected(await api<Payment>(`/payments/${id}`));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.payments.003"), "error");
    }
  }

  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  async function command(
    operation: "post" | "cancel" | "reverse",
    payment: Payment,
  ) {
    if (!allows(permissionSet, permissions[operation])) return;
    const labels = { post: t("pages.manual-journals.004"), cancel: t("pages.accounts.065"), reverse: t("pages.manual-journals.006") };
    const answer = await askAction(documentCommandDialog(t, operation, payment.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const { reason, date: reversalDate } = answer;
    try {
      await api(`/payments/${payment.id}/${operation}`, {
        method: "POST",
        idempotencyKey:
          operation === "cancel"
            ? undefined
            : idempotencyKey(operation, payment.id),
        body: JSON.stringify({
          version: payment.document.version,
          ...(reason ? { reason: reason.trim() } : {}),
          ...(reversalDate ? { reversalDate } : {}),
        }),
      });
      notify(t("pages.payments.011", { value1: labels[operation] }));
      setSelected(null);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.fiscal.008"), "error");
      await openDetails(payment.id);
    }
  }

  const filtersActive = Boolean(submittedSearch || status || dateFrom || dateTo);
  function clearFilters() {
    setPage(1);
    setSearch("");
    setSubmittedSearch("");
    setStatus("");
    setDateFrom("");
    setDateTo("");
  }

  return (
    <section className="workspace-page">
      <PageHeader kicker={t("pages.payments.013")} title={t("pages.payments.014")} description={t("pages.payments.015")} actions={<Can policy={permissions.create}><Button icon="plus" onClick={() => setForm("create")}>{t("pages.payments.016")}</Button></Can>} />

      <div className="toolbar payment-filters">
        <SearchFilter label={t("pages.payments.017")} placeholder={t("pages.payments.018")} value={search} onChange={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} />
        <FilterField label={t("pages.payments.020")}>
          <select aria-label={t("pages.payments.020")} value={status} onChange={(event) => { setPage(1); setStatus(event.target.value); }}>
            <option value="">{t("pages.accounts.027")}</option>
            <option value="DRAFT">{t("pages.dashboard.044")}</option>
            <option value="POSTED">{t("pages.dashboard.045")}</option>
            <option value="CANCELLED">{t("pages.dashboard.046")}</option>
            <option value="REVERSED">{t("pages.dashboard.047")}</option>
          </select>
        </FilterField>
        <FilterField label={t("listToolbar.dateFrom")}>
          <input aria-label={t("listToolbar.dateFrom")} type="date" value={dateFrom} onChange={(event) => { setPage(1); setDateFrom(event.target.value); }} />
        </FilterField>
        <FilterField label={t("listToolbar.dateTo")}>
          <input aria-label={t("listToolbar.dateTo")} type="date" value={dateTo} onChange={(event) => { setPage(1); setDateTo(event.target.value); }} />
        </FilterField>
      </div>

      {error ? (
        <div className="error-panel" role="alert">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => void load()}>{t("pages.accounts.030")}</Button>
        </div>
      ) : loading ? (
        <Spinner label={t("pages.payments.029")} />
      ) : items.length === 0 ? (
        <ListEmptyState
          filtered={filtersActive}
          title={t("pages.payments.030")}
          description={allows(permissionSet, permissions.create) ? t("pages.payments.031") : t("listToolbar.emptyDescription")}
          createActionLabel={allows(permissionSet, permissions.create) ? t("pages.payments.016") : undefined}
          onClearFilters={clearFilters}
          icon="payments"
        />
      ) : (
        <>
          <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
            <table className="data-table payments-table">
              <thead><tr><th>{t("pages.payments.033")}</th><th>{t("pages.dashboard.037")}</th><th>{t("pages.dashboard.036")}</th><th>{t("pages.manual-journals.032")}</th><th>{t("pages.dashboard.039")}</th><th>{t("pages.accounts.043")}</th><th><span className="sr-only">{t("pages.customers.032")}</span></th></tr></thead>
              <tbody>
                {items.map((payment) => (
                  <tr key={payment.id}>
                    <td><button className="text-link strong" dir="ltr" onClick={() => void openDetails(payment.id)}>{payment.document.documentNumber}</button><DocumentBranchTag branchId={payment.document.branchId} branches={branches} /></td>
                    <td>{formatCalendarDate(payment.document.documentDate)}</td>
                    <td>{payment.counterpartyNameSnapshot}</td>
                    <td className="description-cell">{payment.document.description}</td>
                    <td className="money-cell">{formatMoney(payment.amount)}</td>
                    <td><span className={`status-chip ${payment.document.status.toLowerCase()}`}>{statusLabel(payment.document.status)}</span></td>
                    <td><Button variant="ghost" onClick={() => void openDetails(payment.id)}>{t("pages.payments.040")}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination {...meta} page={page} onChange={setPage} />
        </>
      )}

      {form && allows(permissionSet, form === "edit" ? permissions.update : permissions.create) && (
        <PaymentForm
          payment={form === "edit" ? selected : null}
          references={references}
          onClose={() => setForm(null)}
          onSaved={async (payment) => {
            setForm(null);
            setSelected(payment);
            notify(form === "create" ? t("pages.payments.041") : t("pages.payments.042"));
            await load();
          }}
        />
      )}
      {selected && !form && (
        <PaymentDetails
          payment={selected}
          references={references}
          onClose={() => setSelected(null)}
          onEdit={() => { if (allows(permissionSet, permissions.update)) setForm("edit"); }}
          onCommand={(operation) => void command(operation, selected)}
          onPrint={() => { if (allows(permissionSet, permissions.print)) void downloadPdf(`/payments/${selected.id}/pdf`).catch((cause) => notify(cause instanceof Error ? cause.message : t("pages.payments.043"), "error")); }}
        />
      )}
      {actionDialog}
    </section>
  );
}
