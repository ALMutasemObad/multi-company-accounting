import { type FormEvent, useEffect, useState } from "react";
import { api } from "../../api";
import { localizedReferenceName } from "../../i18n";
import type { Account, FixedAssetCategory, FixedAssetReference, ListResponse } from "../../types";
import { Button, EmptyState, Modal } from "../../ui";
import { referenceLabel } from "./fixed-assets-panel-shared";
import type { Copy, Notice } from "./fixed-assets-panel-shared";

export function CategoriesSection({ copy, canManage, categories, notify, onChanged }: { copy: Copy; canManage: boolean; categories: FixedAssetCategory[]; notify: Notice; onChanged: () => void }) {
  const [form, setForm] = useState<FixedAssetCategory | "new" | null>(null);
  return <>
    {canManage && <div className="toolbar"><Button icon="plus" onClick={() => setForm("new")}>{copy.createCategory}</Button></div>}
    {!categories.length ? <EmptyState title={copy.emptyCategories} description={copy.needCategory} /> : <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.categoriesView}>
      <table className="data-table">
        <thead><tr><th>{copy.code}</th><th>{copy.name}</th><th>{copy.assetAccount}</th><th>{copy.accumulatedAccount}</th><th>{copy.expenseAccount}</th><th>{copy.usefulLife}</th><th>{copy.status}</th><th>{copy.actions}</th></tr></thead>
        <tbody>{categories.map((category) => <tr key={category.id}>
          <td><strong dir="ltr">{category.code}</strong></td>
          <td><strong>{localizedReferenceName(category)}</strong></td>
          <td>{referenceLabel(category.assetAccount, copy)}</td>
          <td>{referenceLabel(category.accumulatedDepreciationAccount, copy)}</td>
          <td>{referenceLabel(category.depreciationExpenseAccount, copy)}</td>
          <td dir="ltr">{category.usefulLifeMonths ?? "—"}</td>
          <td><span className={`status-chip ${category.isActive ? "active" : "inactive"}`}>{category.isActive ? copy.active : copy.inactive}</span></td>
          <td>{canManage && <Button variant="ghost" icon="edit" onClick={() => setForm(category)}>{copy.edit}</Button>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {form && canManage && <CategoryForm copy={copy} category={form === "new" ? null : form} onClose={() => setForm(null)}
      onSaved={() => { const created = form === "new"; setForm(null); notify(created ? copy.categoryCreated : copy.categoryUpdated); onChanged(); }} />}
  </>;
}

function CategoryForm({ copy, category, onClose, onSaved }: { copy: Copy; category: FixedAssetCategory | null; onClose: () => void; onSaved: () => void }) {
  const [assetAccounts, setAssetAccounts] = useState<Account[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<Account[]>([]);
  const [values, setValues] = useState({
    nameAr: category?.nameAr ?? "", nameEn: category?.nameEn ?? "",
    assetAccountId: category?.assetAccount.id ?? "",
    accumulatedDepreciationAccountId: category?.accumulatedDepreciationAccount?.id ?? "",
    depreciationExpenseAccountId: category?.depreciationExpenseAccount?.id ?? "",
    usefulLifeMonths: category?.usefulLifeMonths?.toString() ?? "",
  });
  const [isActive, setIsActive] = useState(category?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  useEffect(() => {
    let active = true;
    const accounts = (classes: string) => api<ListResponse<Account>>(`/accounts?page=1&pageSize=100&active=true&allowsPosting=true&accountClasses=${classes}`);
    Promise.all([accounts("ASSET"), accounts("EXPENSE")])
      .then(([assets, expenses]) => { if (active) { setAssetAccounts(assets.data); setExpenseAccounts(expenses.data); } })
      .catch(() => { if (active) setError(copy.loadError); });
    return () => { active = false; };
  }, [copy.loadError]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const optional = (value: string) => value || null;
    const body = {
      nameAr: values.nameAr.trim(),
      nameEn: values.nameEn.trim() || null,
      assetAccountId: values.assetAccountId,
      accumulatedDepreciationAccountId: optional(values.accumulatedDepreciationAccountId),
      depreciationExpenseAccountId: optional(values.depreciationExpenseAccountId),
      usefulLifeMonths: values.usefulLifeMonths ? Number(values.usefulLifeMonths) : null,
    };
    try {
      await api(category ? `/fixed-asset-categories/${category.id}` : "/fixed-asset-categories", {
        method: category ? "PATCH" : "POST",
        body: JSON.stringify(category ? { ...body, version: category.version, isActive } : body),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  const accountOptions = (accounts: Account[], current: FixedAssetReference | null | undefined) => {
    const listed = accounts.some((account) => account.id === current?.id);
    return <>{current && !listed && <option value={current.id}>{referenceLabel(current, copy)}</option>}{accounts.map((account) => <option key={account.id} value={account.id}>{account.code} — {localizedReferenceName(account)}</option>)}</>;
  };
  return <Modal title={category ? copy.editCategoryTitle : copy.createCategory} description={copy.categoryFormDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        {category ? <label><span>{copy.code}</span><input dir="ltr" value={category.code} readOnly /></label> : null}
        <label><span>{copy.nameAr}</span><input value={values.nameAr} onChange={set("nameAr")} maxLength={160} required /></label>
        <label><span>{copy.nameEn}</span><input dir="ltr" value={values.nameEn} onChange={set("nameEn")} maxLength={160} /></label>
        <label><span>{copy.assetAccount}</span><select value={values.assetAccountId} onChange={set("assetAccountId")} required><option value="" disabled>—</option>{accountOptions(assetAccounts, category?.assetAccount)}</select></label>
        <label><span>{copy.accumulatedAccount}</span><select value={values.accumulatedDepreciationAccountId} onChange={set("accumulatedDepreciationAccountId")}><option value="">{copy.noAccount}</option>{accountOptions(assetAccounts, category?.accumulatedDepreciationAccount)}</select></label>
        <label><span>{copy.expenseAccount}</span><select value={values.depreciationExpenseAccountId} onChange={set("depreciationExpenseAccountId")}><option value="">{copy.noAccount}</option>{accountOptions(expenseAccounts, category?.depreciationExpenseAccount)}</select></label>
        <label><span>{copy.usefulLife}</span><input type="number" dir="ltr" min={1} max={1200} value={values.usefulLifeMonths} onChange={set("usefulLifeMonths")} /></label>
        {category && <label className="check-field"><input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} /><span>{copy.categoryActive}</span></label>}
        <div className="inline-notice neutral full">{copy.accountsHint} {category ? copy.categoryLocked : ""}</div>
      </div>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}
