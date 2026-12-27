import { localizedReferenceName, translate as t } from "../i18n";
import { actionPermissionPolicies } from "../action-permissions";
import { Can } from "../authorization-context";
import type { Account, Address, Customer } from "../types";
import { Button, Icon, Modal } from "../ui";

export function CustomerDetails({
  customer,
  accounts,
  onClose,
  onEdit,
  onDeactivate,
  onAddAddress,
  onEditAddress,
  onDeleteAddress,
}: {
  customer: Customer;
  accounts: Account[];
  onClose: () => void;
  onEdit: () => void;
  onDeactivate: () => void;
  onAddAddress: () => void;
  onEditAddress: (address: Address) => void;
  onDeleteAddress: (address: Address) => void;
}) {
  const account = accounts.find((item) => item.id === customer.receivableAccountId);
  return (
    <Modal title={localizedReferenceName(customer)} description={t("pages.customers.059", { value1: customer.code })} onClose={onClose} wide>
      <div className="detail-actions">
        <Can policy={actionPermissionPolicies.customers.manage}><Button variant="secondary" icon="edit" onClick={onEdit}>{t("pages.accounts.048")}</Button></Can>
        {customer.isActive && <Can policy={actionPermissionPolicies.customers.manage}>
          <Button variant="danger" icon="ban" onClick={onDeactivate}>{t("pages.accounts.049")}</Button>
        </Can>}
      </div>
      <dl className="detail-grid">
        <div><dt>{t("pages.customers.062")}</dt><dd>{account ? `${account.code} — ${localizedReferenceName(account)}` : "—"}</dd></div>
        <div><dt>{t("pages.accounts.043")}</dt><dd>{customer.isActive ? t("pages.accounts.028") : t("pages.customers.034")}</dd></div>
        <div><dt>{t("pages.customers.063")}</dt><dd>{customer.phone || t("pages.customers.064")}</dd></div>
        <div><dt>{t("pages.customers.065")}</dt><dd>{customer.email || t("pages.customers.064")}</dd></div>
        <div><dt>{t("pages.customers.030")}</dt><dd>{customer.taxNumberMasked || t("pages.customers.064")}</dd></div>
      </dl>
      <div className="subsection-heading">
        <div><h3>{t("pages.customers.066")}</h3><p>{customer.addresses.length}{t("pages.customers.067")}</p></div>
        <Can policy={actionPermissionPolicies.customers.manage}><Button variant="secondary" icon="plus" onClick={onAddAddress}>{t("pages.customers.068")}</Button></Can>
      </div>
      {customer.addresses.length === 0 ? (
        <div className="compact-empty">{t("pages.customers.069")}</div>
      ) : (
        <div className="address-list">
          {customer.addresses.map((address) => (
            <article key={address.id} className="address-card">
              <Icon name="location" />
              <div>
                <strong>{addressTypeLabel(address.addressType)}</strong>
                {address.isPrimary && <span className="primary-tag">{t("pages.customers.070")}</span>}
                <p>{[address.line1, address.line2, address.city, address.region, address.postalCode, address.countryCode].filter(Boolean).join(t("pages.customers.071"))}</p>
              </div>
              <div className="row-actions">
                <Can policy={actionPermissionPolicies.customers.manage}><button aria-label={t("pages.customers.072")} onClick={() => onEditAddress(address)}><Icon name="edit" size={17} /></button></Can>
                <Can policy={actionPermissionPolicies.customers.manage}><button aria-label={t("pages.customers.073")} className="danger-text" onClick={() => onDeleteAddress(address)}><Icon name="trash" size={17} /></button></Can>
              </div>
            </article>
          ))}
        </div>
      )}
    </Modal>
  );
}

const addressTypeLabel = (value: Address["addressType"]) =>
  ({ LEGAL: t("pages.customers.077"), BILLING: t("pages.customers.076"), PAYMENT: t("pages.customers.085"), OTHER: t("pages.customers.086") })[value];
