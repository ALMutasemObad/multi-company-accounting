import { formatCalendarDate } from "../date-display";
import { localizedReferenceName, translate as t } from "../i18n";
import { actionPermissionPolicies } from "../action-permissions";
import { Can } from "../authorization-context";
import { formatMoney, statusLabel } from "../domain";
import type { Payment } from "../types";
import { Button, Modal } from "../ui";
import type { References } from "./payments-page-shared";

export function PaymentDetails({
  payment,
  references,
  onClose,
  onEdit,
  onCommand,
  onPrint,
}: {
  payment: Payment;
  references: References;
  onClose: () => void;
  onEdit: () => void;
  onCommand: (operation: "post" | "cancel" | "reverse") => void;
  onPrint: () => void;
}) {
  const permissions = actionPermissionPolicies.payments;
  const supplier = references.suppliers.find((item) => item.id === payment.supplierId);
  const cash = references.cashBanks.find((item) => item.id === payment.cashBankAccountId);
  const method = references.methods.find((item) => item.id === payment.paymentMethodId);
  const currency = references.currencies.find((item) => item.id === payment.currencyId);
  return (
    <Modal title={payment.document.documentNumber} description={payment.document.description} onClose={onClose} wide>
      <div className="detail-actions">
        {(payment.document.status === "POSTED" || payment.document.status === "REVERSED") && (
          <Can policy={permissions.print}><Button variant="secondary" icon="print" onClick={onPrint}>{t("pages.payments.087")}</Button></Can>
        )}
        {payment.document.status === "DRAFT" && (
          <>
            <Can policy={permissions.update}><Button variant="secondary" icon="edit" onClick={onEdit}>{t("pages.accounts.048")}</Button></Can>
            <Can policy={permissions.post}><Button icon="check" onClick={() => onCommand("post")}>{t("pages.manual-journals.004")}</Button></Can>
            <Can policy={permissions.cancel}><Button variant="danger" icon="ban" onClick={() => onCommand("cancel")}>{t("pages.accounts.065")}</Button></Can>
          </>
        )}
        {payment.document.status === "POSTED" && (
          <Can policy={permissions.reverse}><Button variant="danger" icon="reverse" onClick={() => onCommand("reverse")}>{t("pages.payments.089")}</Button></Can>
        )}
      </div>
      <div className="document-summary">
        <div><span>{t("pages.accounts.043")}</span><strong className={`status-chip ${payment.document.status.toLowerCase()}`}>{statusLabel(payment.document.status)}</strong></div>
        <div><span>{t("pages.dashboard.037")}</span><strong>{formatCalendarDate(payment.document.documentDate)}</strong></div>
        <div><span>{t("pages.dashboard.039")}</span><strong>{formatMoney(payment.amount)} {currency?.code}</strong></div>
      </div>
      <dl className="detail-grid">
        <div><dt>{t("pages.dashboard.036")}</dt><dd>{localizedReferenceName(supplier) || payment.counterpartyNameSnapshot}</dd></div>
        <div><dt>{t("pages.payments.090")}</dt><dd>{cash ? `${cash.code} — ${localizedReferenceName(cash)}` : payment.cashBankAccountId}</dd></div>
        <div><dt>{t("pages.payments.091")}</dt><dd>{localizedReferenceName(method) || payment.paymentMethodId}</dd></div>
        <div><dt>{t("pages.payments.092")}</dt><dd>{payment.referenceNumber || t("pages.customers.064")}</dd></div>
        <div><dt>{t("pages.manual-journals.067")}</dt><dd dir="ltr">{payment.exchangeRate}</dd></div>
        <div><dt>{t("pages.payments.095")}</dt><dd>{formatMoney(payment.baseAmount)}</dd></div>
        {Number(payment.realizedFxBaseAmount) !== 0 && <div><dt>{t("settlement.fx.realized")}</dt><dd>{Number(payment.realizedFxBaseAmount) > 0 ? t("settlement.fx.gain") : t("settlement.fx.loss")} — {formatMoney(Math.abs(Number(payment.realizedFxBaseAmount)))}</dd></div>}
        {payment.notes && <div className="full"><dt>{t("pages.payments.074")}</dt><dd>{payment.notes}</dd></div>}
      </dl>
      <div className="subsection-heading"><div><h3>{t("pages.payments.096")}</h3><p>{payment.allocations.length}{t("pages.payments.097")}</p></div></div>
      {payment.allocations.length === 0 ? (
        <div className="compact-empty">{t("pages.payments.098")}</div>
      ) : (
        <div className="allocation-detail-list">
          {payment.allocations.map((allocation) => (
            <div key={allocation.id ?? allocation.payableItemId}>
              <span>{references.purchaseInvoices.find((invoice) => invoice.payableItemId === allocation.payableItemId)?.document.documentNumber ?? t("pages.payments.099", { value1: allocation.payableItemId })}{allocation.carryingBaseAmount && allocation.settlementBaseAmount && <small>{t("settlement.fx.carryingBase")}: {formatMoney(allocation.carryingBaseAmount)} · {t("settlement.fx.settlementBase")}: {formatMoney(allocation.settlementBaseAmount)}</small>}</span>
              <strong>{formatMoney(allocation.allocatedAmount)}{allocation.realizedFxBaseAmount && Number(allocation.realizedFxBaseAmount) !== 0 && <small>{Number(allocation.realizedFxBaseAmount) > 0 ? t("settlement.fx.gain") : t("settlement.fx.loss")} {formatMoney(Math.abs(Number(allocation.realizedFxBaseAmount)))}</small>}</strong>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
