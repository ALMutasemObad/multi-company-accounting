import { useCallback, useEffect, useState } from "react";
import { documentCommandDialog, useActionDialog } from "../ActionDialog";
import { formatCalendarDate } from "../date-display";
import { useActiveBranches } from "../BranchesPanel";
import { companyCalendarDate } from "../company-calendar-date";
import { DocumentBranchTag } from "../DocumentBranchTag";
import { activeIntlLocale, translate as t } from "../i18n";
import { api, downloadPdf, idempotencyKey } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows, firstRequestFailure, requestIfAllowed, requestValue } from "../authorization";
import { Can, useAuthorization } from "../authorization-context";
import { RecurringJournalsPanel } from "../RecurringJournalsPanel";
import { endpointPermissionPolicies } from "../endpoint-permissions";
import { formatMoney, journalTotals, statusLabel } from "../domain";
import type {
  Account,
  CostCenter,
  Currency,
  Customer,
  FiscalPeriod,
  ListResponse,
  ManualJournal,
  Supplier,
} from "../types";
import { Button, FilterField, ListEmptyState, PageHeader, Pagination, SearchFilter, Spinner } from "../ui";
import { JournalDetails } from "./JournalDetails";
import { JournalForm } from "./JournalForm";
import { emptyReferences } from "./manual-journals-shared";
import type { Notice, References } from "./manual-journals-shared";

export function ManualJournalsPage({ notify }: { notify: Notice }) {
  const branches = useActiveBranches();
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const permissions = actionPermissionPolicies.manualJournals;
  const [items, setItems] = useState<ManualJournal[]>([]);
  const [meta, setMeta] = useState({
    page: 1,
    pageSize: 10,
    total: 0,
    totalPages: 0,
  });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<ManualJournal | null>(null);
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
      const result = await api<ListResponse<ManualJournal>>(
        `/manual-journals?${query}`,
      );
      setItems(result.data);
      setMeta(result.meta);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t("pages.manual-journals.001"),
      );
    } finally {
      setLoading(false);
    }
  }, [page, status, dateFrom, dateTo, submittedSearch]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void (async () => {
      const results = await Promise.all([
        requestIfAllowed(permissionSet, endpointPermissionPolicies.accounts, () =>
          api<ListResponse<Account>>("/accounts?page=1&pageSize=100&active=true")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.fiscalPeriods, () =>
          api<ListResponse<FiscalPeriod>>("/fiscal-periods?page=1&pageSize=100")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.costCenters, () =>
          api<ListResponse<CostCenter>>("/cost-centers?page=1&pageSize=100&active=true")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.currencies, () =>
          api<{ data: Currency[] }>("/currencies")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.customers, () =>
          api<ListResponse<Customer>>("/customers?page=1&pageSize=100&active=true")),
        requestIfAllowed(permissionSet, endpointPermissionPolicies.suppliers, () =>
          api<ListResponse<Supplier>>("/suppliers?page=1&pageSize=100&active=true")),
      ]);
      const accounts = requestValue(results[0]);
      const periods = requestValue(results[1]);
      const centers = requestValue(results[2]);
      const currencies = requestValue(results[3]);
      const customers = requestValue(results[4]);
      const suppliers = requestValue(results[5]);
      setReferences({
        accounts: accounts?.data.filter((item) => item.isActive && item.allowsPosting) ?? [],
        periods: periods?.data.filter((item) => item.status !== "CLOSED") ?? [],
        costCenters: centers?.data.filter((item) => item.isActive) ?? [],
        currencies: currencies?.data ?? [],
        customers: customers?.data ?? [],
        suppliers: suppliers?.data ?? [],
      });
      const cause = firstRequestFailure(results);
      if (cause) notify(
        cause instanceof Error ? cause.message : t("pages.manual-journals.002"),
        "error",
      );
    })();
  }, [notify, permissionSet]);
  async function details(id: string) {
    try {
      setSelected(await api<ManualJournal>(`/manual-journals/${id}`));
    } catch (cause) {
      notify(
        cause instanceof Error ? cause.message : t("pages.manual-journals.003"),
        "error",
      );
    }
  }
  async function command(
    operation: "post" | "cancel" | "reverse",
    journal: ManualJournal,
  ) {
    if (!allows(permissionSet, permissions[operation])) return;
    const label = { post: t("pages.manual-journals.004"), cancel: t("pages.accounts.065"), reverse: t("pages.manual-journals.006") }[operation];
    const answer = await askAction(documentCommandDialog(t, operation, journal.document.documentNumber, companyCalendarDate(selectedCompany?.timezone)));
    if (!answer) return;
    const { reason, date: reversalDate } = answer;
    try {
      await api(`/manual-journals/${journal.document.id}/${operation}`, {
        method: "POST",
        idempotencyKey:
          operation === "cancel"
            ? undefined
            : idempotencyKey(operation, journal.document.id),
        body: JSON.stringify({
          version: journal.document.version,
          ...(reason ? { reason: reason.trim() } : {}),
          ...(reversalDate ? { reversalDate } : {}),
        }),
      });
      notify(t("pages.manual-journals.010", { value1: label }));
      setSelected(null);
      await load();
    } catch (cause) {
      notify(
        cause instanceof Error ? cause.message : t("pages.fiscal.008"),
        "error",
      );
      await details(journal.document.id);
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
      <PageHeader kicker={t("pages.manual-journals.012")} title={t("pages.manual-journals.013")} description={t("pages.manual-journals.014")} actions={<Can policy={permissions.create}><Button icon="plus" onClick={() => { if (allows(permissionSet, permissions.create)) setForm("create"); }}>{t("pages.manual-journals.015")}</Button></Can>} />
      {permissionSet.has("recurring_journals.view") && <RecurringJournalsPanel accounts={references.accounts} notify={notify} onDrafted={() => void load()} />}
      <div className="toolbar journal-filters">
        <SearchFilter label={t("listToolbar.searchJournals")} placeholder={t("pages.manual-journals.016")} value={search} onChange={setSearch} onSubmit={() => { setPage(1); setSubmittedSearch(search.trim()); }} />
        <FilterField label={t("listToolbar.journalStatus")}>
          <select aria-label={t("listToolbar.journalStatus")} value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
            <option value="">{t("pages.accounts.027")}</option>
            <option value="DRAFT">{t("pages.dashboard.044")}</option>
            <option value="POSTED">{t("pages.dashboard.045")}</option>
            <option value="CANCELLED">{t("pages.dashboard.046")}</option>
            <option value="REVERSED">{t("pages.dashboard.047")}</option>
          </select>
        </FilterField>
        <FilterField label={t("listToolbar.dateFrom")}>
          <input aria-label={t("listToolbar.dateFrom")} type="date" value={dateFrom} onChange={(e) => { setPage(1); setDateFrom(e.target.value); }} />
        </FilterField>
        <FilterField label={t("listToolbar.dateTo")}>
          <input aria-label={t("listToolbar.dateTo")} type="date" value={dateTo} onChange={(e) => { setPage(1); setDateTo(e.target.value); }} />
        </FilterField>
      </div>
      {error ? (
        <div className="error-panel" role="alert">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => void load()}>{t("pages.customers.021")}</Button>
        </div>
      ) : loading ? (
        <Spinner label={t("pages.manual-journals.026")} />
      ) : !items.length ? (
        <ListEmptyState
          filtered={filtersActive}
          title={t("pages.manual-journals.027")}
          description={allows(permissionSet, permissions.create) ? t("pages.manual-journals.028") : t("listToolbar.emptyDescription")}
          createActionLabel={allows(permissionSet, permissions.create) ? t("pages.manual-journals.015") : undefined}
          onClearFilters={clearFilters}
          icon="journal"
        />
      ) : (
        <>
          <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("pages.manual-journals.030")}</th>
                  <th>{t("pages.dashboard.037")}</th>
                  <th>{t("pages.manual-journals.032")}</th>
                  <th>{t("pages.manual-journals.033")}</th>
                  <th>{t("pages.manual-journals.034")}</th>
                  <th>{t("pages.accounts.043")}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const totals = journalTotals(item.entries);
                  return (
                    <tr key={item.document.id}>
                      <td>
                        <button
                          className="text-link strong"
                          dir="ltr"
                          onClick={() => void details(item.document.id)}
                        >
                          {item.document.documentNumber}
                        </button>
                        <DocumentBranchTag branchId={item.document.branchId} branches={branches} />
                      </td>
                      <td>
                        {formatCalendarDate(item.document.documentDate)}
                      </td>
                      <td className="description-cell">
                        {item.document.description}
                      </td>
                      <td>{item.entries.length.toLocaleString(activeIntlLocale())}</td>
                      <td className="money-cell">
                        {formatMoney(totals.debit)}
                      </td>
                      <td>
                        <span
                          className={`status-chip ${item.document.status.toLowerCase()}`}
                        >
                          {statusLabel(item.document.status)}
                        </span>
                      </td>
                      <td>
                        <Button
                          variant="ghost"
                          onClick={() => void details(item.document.id)}
                        >{t("pages.customers.035")}</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination {...meta} page={page} onChange={setPage} />
        </>
      )}
      {form && allows(permissionSet, form === "edit" ? permissions.update : permissions.create) && (
        <JournalForm
          journal={form === "edit" ? selected : null}
          references={references}
          policy={form === "edit" ? permissions.update : permissions.create}
          companyTimeZone={selectedCompany?.timezone}
          onClose={() => setForm(null)}
          onSaved={async (journal) => {
            setForm(null);
            setSelected(journal);
            notify(
              form === "create"
                ? t("pages.manual-journals.037")
                : t("pages.manual-journals.038"),
            );
            await load();
          }}
        />
      )}
      {selected && !form && (
        <JournalDetails
          journal={selected}
          references={references}
          onClose={() => setSelected(null)}
          onEdit={() => { if (allows(permissionSet, permissions.update)) setForm("edit"); }}
          onCommand={(op) => void command(op, selected)}
          onPrint={() => {
            if (!allows(permissionSet, permissions.print)) return;
            void downloadPdf(
              `/manual-journals/${selected.document.id}/pdf`,
            ).catch((cause) =>
              notify(
                cause instanceof Error
                  ? cause.message
                  : t("pages.manual-journals.039"),
                "error",
              ),
            );
          }}
        />
      )}
      {actionDialog}
    </section>
  );
}
