import { formatCalendarDate } from "../date-display";
import { localizedReferenceName, translate as t } from "../i18n";
import { actionPermissionPolicies } from "../action-permissions";
import { Can } from "../authorization-context";
import { formatMoney, journalTotals, statusLabel } from "../domain";
import type { ManualJournal } from "../types";
import { Button, Modal } from "../ui";
import type { References } from "./manual-journals-shared";

export function JournalDetails({
  journal,
  references,
  onClose,
  onEdit,
  onCommand,
  onPrint,
}: {
  journal: ManualJournal;
  references: References;
  onClose: () => void;
  onEdit: () => void;
  onCommand: (op: "post" | "cancel" | "reverse") => void;
  onPrint: () => void;
}) {
  const account = (id: string) => references.accounts.find((x) => x.id === id);
  const totals = journalTotals(journal.entries);
  const printAction =
    journal.document.status === "POSTED" ||
    journal.document.status === "REVERSED" ? (
      <Can policy={actionPermissionPolicies.manualJournals.print}><Button variant="secondary" icon="print" onClick={onPrint}>{t("pages.manual-journals.078")}</Button></Can>
    ) : null;
  return (
    <Modal
      title={t("pages.manual-journals.079", { value1: journal.document.documentNumber })}
      description={journal.document.description}
      onClose={onClose}
      wide
    >
      <div className="detail-actions">
        {printAction}
        {journal.document.status === "DRAFT" && (
          <>
            <Can policy={actionPermissionPolicies.manualJournals.update}><Button variant="secondary" icon="edit" onClick={onEdit}>{t("pages.manual-journals.080")}</Button></Can>
            <Can policy={actionPermissionPolicies.manualJournals.post}><Button icon="check" onClick={() => onCommand("post")}>{t("pages.manual-journals.081")}</Button></Can>
            <Can policy={actionPermissionPolicies.manualJournals.cancel}><Button
              variant="danger"
              icon="ban"
              onClick={() => onCommand("cancel")}
            >{t("pages.manual-journals.075")}</Button></Can>
          </>
        )}
        {journal.document.status === "POSTED" && (
          <Can policy={actionPermissionPolicies.manualJournals.reverse}><Button
            variant="danger"
            icon="reverse"
            onClick={() => onCommand("reverse")}
          >{t("pages.manual-journals.082")}</Button></Can>
        )}
      </div>
      <dl className="detail-grid">
        <div>
          <dt>{t("pages.accounts.043")}</dt>
          <dd>
            <span
              className={`status-chip ${journal.document.status.toLowerCase()}`}
            >
              {statusLabel(journal.document.status)}
            </span>
          </dd>
        </div>
        <div>
          <dt>{t("pages.manual-journals.050")}</dt>
          <dd>
            {formatCalendarDate(journal.document.documentDate)}
          </dd>
        </div>
        <div>
          <dt>{t("pages.manual-journals.083")}</dt>
          <dd>{formatMoney(totals.debit)}</dd>
        </div>
        <div>
          <dt>{t("pages.manual-journals.084")}</dt>
          <dd>{formatMoney(totals.credit)}</dd>
        </div>
      </dl>
      {journal.entries.map((item) => (
        <section
          className="journal-detail-entry"
          key={item.id ?? item.entryNumber}
        >
          <h3>
            {item.entryNumber}. {item.description}
          </h3>
          <div className="data-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t("pages.accounts.039")}</th>
                  <th>{t("pages.manual-journals.032")}</th>
                  <th>{t("pages.manual-journals.060")}</th>
                  <th>{t("pages.manual-journals.061")}</th>
                </tr>
              </thead>
              <tbody>
                {item.lines.map((row) => (
                  <tr key={row.id ?? row.lineNumber}>
                    <td>{row.lineNumber}</td>
                    <td>
                      {account(row.accountId)?.code} —{" "}
                      {localizedReferenceName(account(row.accountId)) || row.accountId}
                    </td>
                    <td>{row.description || "—"}</td>
                    <td className="money-cell">
                      {Number(row.baseDebitAmount ?? row.debitAmount)
                        ? formatMoney(row.baseDebitAmount ?? row.debitAmount)
                        : "—"}
                    </td>
                    <td className="money-cell">
                      {Number(row.baseCreditAmount ?? row.creditAmount)
                        ? formatMoney(row.baseCreditAmount ?? row.creditAmount)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </Modal>
  );
}
