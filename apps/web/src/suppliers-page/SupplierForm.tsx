import { localizedReferenceName, translate as t } from "../i18n";
import { FormEvent, useState } from "react";
import { api, ApiError } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import type { Account, Supplier } from "../types";
import { Button, Modal } from "../ui";
import { CountrySelect } from "../reference-selects";

export function SupplierForm({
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
      // ADR-023 ADM-4: a new supplier left on the default gets the company default account.
      ...(value("payableAccountId") ? { payableAccountId: value("payableAccountId") } : {}),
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
          <select name="payableAccountId" defaultValue={supplier?.payableAccountId ?? ""} required={Boolean(supplier)}>
            <option value="">{supplier ? t("pages.customers.044") : t("pages.suppliers.defaultPayableAccount")}</option>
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
