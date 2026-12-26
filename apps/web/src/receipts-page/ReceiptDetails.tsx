import { formatCalendarDate } from "../date-display";
import { localizedReferenceName, translate as t } from "../i18n";
import { actionPermissionPolicies } from "../action-permissions";
import { Can } from "../authorization-context";
import { formatMoney, statusLabel } from "../domain";
import type { Receipt } from "../types";
import { Button, Modal } from "../ui";
import type { References } from "./receipts-page-shared";

export function ReceiptDetails({
  receipt,
  references,
  onClose,
  onEdit,
  onCommand,
  onPrint,
}: {
  receipt: Receipt;
  references: References;
  onClose: () => void;
  onEdit: () => void;
  onCommand: (operation: "post" | "cancel" | "reverse") => void;
  onPrint: () => void;
}) {
  const permissions = actionPermissionPolicies.receipts;
  const customer = references.customers.find((item) => item.id === receipt.customerId);
  const cash = references.cashBanks.find((item) => item.id === receipt.cashBankAccountId);
  const method = references.methods.find((item) => item.id === receipt.paymentMethodId);
  const currency = references.currencies.find((item) => item.id === receipt.currencyId);
  return (
    <Modal title={receipt.document.documentNumber} description={receipt.document.description} onClose={onClose} wide>
      <div className="detail-actions">
        {(receipt.document.status === "POSTED" || receipt.document.status === "REVERSED") && (
          <Can policy={permissions.print}><Button variant="secondary" icon="print" onClick={onPrint}>{t("pages.payments.087")}</Button></Can>
        )}
        {receipt.document.status === "DRAFT" && (
          <>
            <Can policy={permissions.update}><Button variant="secondary" icon="edit" onClick={onEdit}>{t("pages.accounts.048")}</Button></Can>
            <Can policy={permissions.post}><Button icon="check" onClick={() => onCommand("post")}>{t("pages.manual-journals.004")}</Button></Can>
            <Can policy={permissions.cancel}><Button variant="danger" icon="ban" onClick={() => onCommand("cancel")}>{t("pages.accounts.065")}</Button></Can>
          </>
        )}
        {receipt.document.status === "POSTED" && (
          <Can policy={permissions.reverse}><Button variant="danger" icon="reverse" onClick={() => onCommand("reverse")}>{t("pages.payments.089")}</Button></Can>
        )}
      </div>
      <div className="document-summary">
        <div><span>{t("pages.accounts.043")}</span><strong className={`status-chip ${receipt.document.status.toLowerCase()}`}>{statusLabel(receipt.document.status)}</strong></div>
        <div><span>{t("pages.dashboard.037")}</span><strong>{formatCalendarDate(receipt.document.documentDate)}</strong></div>
        <div><span>{t("pages.dashboard.039")}</span><strong>{formatMoney(receipt.amount)} {currency?.code}</strong></div>
      </div>
      <dl className="detail-grid">
        <div><dt>{t("pages.dashboard.036")}</dt><dd>{localizedReferenceName(customer) || receipt.counterpartyNameSnapshot}</dd></div>
        <div><dt>{t("pages.payments.090")}</dt><dd>{cash ? `${cash.code} — ${localizedReferenceName(cash)}` : receipt.cashBankAccountId}</dd></div>
        <div><dt>{t("pages.payments.091")}</dt><dd>{localizedReferenceName(method) || receipt.paymentMethodId}</dd></div>
        <div><dt>{t("pages.payments.092")}</dt><dd>{receipt.referenceNumber || t("pages.customers.064")}</dd></div>
        <div><dt>{t("pages.manual-journals.067")}</dt><dd dir="ltr">{receipt.exchangeRate}</dd></div>
        <div><dt>{t("pages.payments.095")}</dt><dd>{formatMoney(receipt.baseAmount)}</dd></div>
        {Number(receipt.realizedFxBaseAmount) !== 0 && <div><dt>{t("settlement.fx.realized")}</dt><dd>{Number(receipt.realizedFxBaseAmount) > 0 ? t("settlement.fx.gain") : t("settlement.fx.loss")} — {formatMoney(Math.abs(Number(receipt.realizedFxBaseAmount)))}</dd></div>}
        {receipt.notes && <div className="full"><dt>{t("pages.payments.074")}</dt><dd>{receipt.notes}</dd></div>}
      </dl>
      <div className="subsection-heading"><div><h3>{t("pages.payments.096")}</h3><p>{receipt.allocations.length}{t("pages.payments.097")}</p></div></div>
      {receipt.allocations.length === 0 ? (
        <div className="compact-empty">{t("pages.payments.098")}</div>
      ) : (
        <div className="allocation-detail-list">
          {receipt.allocations.map((allocation) => (
            <div key={allocation.id ?? allocation.receivableItemId}>
              <span><strong dir="ltr">{allocation.invoiceNumber ?? t("errors.NOT_FOUND")}</strong>{allocation.customerName ? ` — ${allocation.customerName}` : ""}{allocation.dueDate ? ` — ${formatCalendarDate(allocation.dueDate)}` : ""}{allocation.carryingBaseAmount && allocation.settlementBaseAmount && <small>{t("settlement.fx.carryingBase")}: {formatMoney(allocation.carryingBaseAmount)} · {t("settlement.fx.settlementBase")}: {formatMoney(allocation.settlementBaseAmount)}</small>}</span>
              <strong>{formatMoney(allocation.allocatedAmount)}{allocation.realizedFxBaseAmount && Number(allocation.realizedFxBaseAmount) !== 0 && <small>{Number(allocation.realizedFxBaseAmount) > 0 ? t("settlement.fx.gain") : t("settlement.fx.loss")} {formatMoney(Math.abs(Number(allocation.realizedFxBaseAmount)))}</small>}</strong>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
