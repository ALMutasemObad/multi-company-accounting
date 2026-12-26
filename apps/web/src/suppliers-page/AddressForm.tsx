import { translate as t } from "../i18n";
import { FormEvent, useState } from "react";
import { api } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import type { Address } from "../types";
import { Button, Modal } from "../ui";
import { CountrySelect } from "../reference-selects";

export function AddressForm({
  supplierId,
  address,
  onClose,
  onSaved,
}: {
  supplierId: string;
  address: Address | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { permissionSet } = useAuthorization();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allows(permissionSet, actionPermissionPolicies.suppliers.manage)) return;
    setSaving(true);
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const payload = {
      addressType: value("addressType"),
      line1: value("line1"),
      line2: value("line2") || null,
      city: value("city") || null,
      region: value("region") || null,
      postalCode: value("postalCode") || null,
      countryCode: value("countryCode").toUpperCase() || null,
      isPrimary: data.get("isPrimary") === "on",
    };
    try {
      await api(
        `/suppliers/${supplierId}/addresses${address ? `/${address.id}` : ""}`,
        { method: address ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.customers.074"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title={address ? t("pages.customers.072") : t("pages.customers.068")} onClose={onClose}>
      <form className="form-grid" onSubmit={submit}>
        {error && <div className="form-error full" role="alert">{error}</div>}
        <label>
          <span>{t("pages.customers.075")}</span>
          <select name="addressType" defaultValue={address?.addressType ?? "PAYMENT"}>
            <option value="PAYMENT">{t("pages.customers.085")}</option>
            <option value="LEGAL">{t("pages.customers.077")}</option>
            <option value="OTHER">{t("pages.customers.078")}</option>
          </select>
        </label>
        <label><span>{t("pages.customers.079")}</span><input name="line1" defaultValue={address?.line1} maxLength={200} required /></label>
        <label className="full"><span>{t("pages.customers.080")}</span><input name="line2" defaultValue={address?.line2 ?? ""} maxLength={200} /></label>
        <label><span>{t("pages.customers.054")}</span><input name="city" defaultValue={address?.city ?? ""} maxLength={100} /></label>
        <label><span>{t("pages.customers.081")}</span><input name="region" defaultValue={address?.region ?? ""} maxLength={100} /></label>
        <label><span>{t("pages.customers.082")}</span><input name="postalCode" dir="ltr" defaultValue={address?.postalCode ?? ""} maxLength={20} /></label>
        <label><span>{t("pages.customers.055")}</span><CountrySelect name="countryCode" defaultValue={address?.countryCode ?? ""} ariaLabel={t("pages.customers.055")} /></label>
        <label className="checkbox-field full"><input type="checkbox" name="isPrimary" defaultChecked={address?.isPrimary} /><span>{t("pages.customers.083")}</span></label>
        <div className="modal-actions full">
          <Button type="button" variant="secondary" onClick={onClose}>{t("pages.accounts.065")}</Button>
          <Button type="submit" disabled={saving}>{saving ? t("pages.accounts.066") : t("pages.customers.084")}</Button>
        </div>
      </form>
    </Modal>
  );
}
