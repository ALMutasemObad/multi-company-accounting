import { documentCommandDialog, useActionDialog } from "../ActionDialog";
import { formatCalendarDate } from "../date-display";
import { useActiveBranches } from "../BranchesPanel";
import { DocumentBranchTag } from "../DocumentBranchTag";
import { translate as t } from "../i18n";
import { useCallback, useEffect, useState } from "react";
import { api, downloadPdf, idempotencyKey } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import {
  allows,
  firstRequestFailure,
  requestIfAllowed,
  requestValue,
} from "../authorization";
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
  Receipt,
  PaymentMethod,
  Customer,
  SalesInvoice,
} from "../types";
import {
  Button,
  FilterField,
  ListEmptyState,
  SearchFilter,
  Pagination,
  Spinner,
  PageHeader,
} from "../ui";
import { ReceiptDetails } from "./ReceiptDetails";
import { ReceiptForm } from "./ReceiptForm";
import {
  emptyReferences,
  type Notice,
  type References,
} from "./receipts-page-shared";

export function ReceiptsPage({ notify }: { notify: Notice }) {
  const branches = useActiveBranches();
  const { permissionSet, selectedCompany } = useAuthorization();
  const permissions = actionPermissionPolicies.receipts;
  const [items, setItems] = useState<Receipt[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Receipt | null>(null);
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
      const result = await api<ListResponse<Receipt>>(`/receipts?${query}`);
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.receipts.001"));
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
        requestIfAllowed(permissionSet, endpointPermissionPolicies.customers, () =>
          api<ListResponse<Customer>>("/customers?page=1&pageSize=100&active=true")),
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
        requestIfAllowed(permissionSet, endpointPermissionPolicies.salesInvoices, () =>
          api<ListResponse<SalesInvoice>>("/sales-invoices?page=1&pageSize=100&documentType=SALES_INVOICE&status=POSTED&outstandingOnly=true")),
      ]);
      const customers = requestValue(results[0]);
      const accounts = requestValue(results[1]);
      const periods = requestValue(results[2]);
      const cashBanks = requestValue(results[3]);
      const methods = requestValue(results[4]);
      const currencies = requestValue(results[5]);
      const openInvoices = requestValue(results[6]);
      setReferences({
        customers: customers?.data.filter((item) => item.isActive) ?? [],
        accounts: accounts?.data.filter((item) => item.isActive && item.allowsPosting) ?? [],
        periods: periods?.data.filter((item) => item.status !== "CLOSED") ?? [],
        cashBanks: cashBanks?.data.filter((item) => item.isActive) ?? [],
        methods: methods?.data ?? [],
        currencies: currencies?.data ?? [],
        openInvoices: openInvoices?.data ?? [],
      });
      const cause = firstRequestFailure(results);
      if (cause) notify(cause instanceof Error ? cause.message : t("pages.manual-journals.002"), "error");
    })();
  }, [notify, permissionSet]);

  async function openDetails(id: string) {
    try {
      setSelected(await api<Receipt>(`/receipts/${id}`));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.payments.003"), "error");
    }
  }

  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  async function command(
    operation: "post" | "cancel" | "reverse",
    receipt: Receipt,
  ) {
    if (!allows(permissionSet, permissions[operation])) return;
    const labels = { post: t("pages.manual-journals.004"), cancel: t("pages.accounts.065"), reverse: t("pages.manual-journals.006") };
    const answer = await askAction(documentCommandDialog(t, operation, receipt.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const { reason, date: reversalDate } = answer;
    try {
      await api(`/receipts/${receipt.id}/${operation}`, {
        method: "POST",
        idempotencyKey:
          operation === "cancel"
            ? undefined
            : idempotencyKey(operation, receipt.id),
        body: JSON.stringify({
          version: receipt.document.version,
          ...(reason ? { reason: reason.trim() } : {}),
          ...(reversalDate ? { reversalDate } : {}),
        }),
      });
      notify(t("pages.payments.011", { value1: labels[operation] }));
      setSelected(null);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("pages.fiscal.008"), "error");
      await openDetails(receipt.id);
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
      <PageHeader kicker={t("pages.receipts.013")} title={t("pages.receipts.014")} description={t("pages.payments.015")} actions={<Can policy={permissions.create}><Button icon="plus" onClick={() => setForm("create")}>{t("pages.receipts.016")}</Button></Can>} />

      <div className="toolbar receipt-filters">
        <SearchFilter label={t("pages.receipts.017")} placeholder={t("pages.payments.018")} value={search} onChange={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} />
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
        <Spinner label={t("pages.receipts.029")} />
      ) : items.length === 0 ? (
        <ListEmptyState
          filtered={filtersActive}
          title={t("pages.receipts.030")}
          description={allows(permissionSet, permissions.create) ? t("pages.receipts.031") : t("listToolbar.emptyDescription")}
          createActionLabel={allows(permissionSet, permissions.create) ? t("pages.receipts.016") : undefined}
          onClearFilters={clearFilters}
          icon="receipts"
        />
      ) : (
        <>
          <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
            <table className="data-table receipts-table">
              <thead><tr><th>{t("pages.payments.033")}</th><th>{t("pages.dashboard.037")}</th><th>{t("pages.dashboard.036")}</th><th>{t("pages.manual-journals.032")}</th><th>{t("pages.dashboard.039")}</th><th>{t("pages.accounts.043")}</th><th><span className="sr-only">{t("pages.customers.032")}</span></th></tr></thead>
              <tbody>
                {items.map((receipt) => (
                  <tr key={receipt.id}>
                    <td><button className="text-link strong" dir="ltr" onClick={() => void openDetails(receipt.id)}>{receipt.document.documentNumber}</button><DocumentBranchTag branchId={receipt.document.branchId} branches={branches} /></td>
                    <td>{formatCalendarDate(receipt.document.documentDate)}</td>
                    <td>{receipt.counterpartyNameSnapshot}</td>
                    <td className="description-cell">{receipt.document.description}</td>
                    <td className="money-cell">{formatMoney(receipt.amount)}</td>
                    <td><span className={`status-chip ${receipt.document.status.toLowerCase()}`}>{statusLabel(receipt.document.status)}</span></td>
                    <td><Button variant="ghost" onClick={() => void openDetails(receipt.id)}>{t("pages.payments.040")}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination {...meta} page={page} onChange={setPage} />
        </>
      )}

      {form && allows(permissionSet, form === "edit" ? permissions.update : permissions.create) && (
        <ReceiptForm
          receipt={form === "edit" ? selected : null}
          references={references}
          onClose={() => setForm(null)}
          onSaved={async (receipt) => {
            setForm(null);
            setSelected(receipt);
            notify(form === "create" ? t("pages.receipts.041") : t("pages.payments.042"));
            await load();
          }}
        />
      )}
      {selected && !form && (
        <ReceiptDetails
          receipt={selected}
          references={references}
          onClose={() => setSelected(null)}
          onEdit={() => { if (allows(permissionSet, permissions.update)) setForm("edit"); }}
          onCommand={(operation) => void command(operation, selected)}
          onPrint={() => { if (allows(permissionSet, permissions.print)) void downloadPdf(`/receipts/${selected.id}/pdf`).catch((cause) => notify(cause instanceof Error ? cause.message : t("pages.receipts.043"), "error")); }}
        />
      )}
      {actionDialog}
    </section>
  );
}
