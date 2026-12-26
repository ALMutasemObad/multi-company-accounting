import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "../../api";
import { branchLabel, useActiveBranches } from "../../BranchesPanel";
import { useDepreciationCopy } from "../FixedAssetDepreciationSection";
import { useMovementsCopy } from "../FixedAssetMovementsSection";
import type { FixedAsset, FixedAssetCategory, FixedAssetDepreciationSummary, FixedAssetStatus } from "../../types";
import { Button, Modal } from "../../ui";
import { activeStatuses, fixedAssetPayload, referenceLabel } from "./fixed-assets-panel-shared";
import type { Copy } from "./fixed-assets-panel-shared";

export function AssetForm({ copy, asset, categories, branches, onClose, onSaved }: {
  copy: Copy; asset: FixedAsset | null; categories: FixedAssetCategory[]; branches: ReturnType<typeof useActiveBranches>; onClose: () => void; onSaved: () => void;
}) {
  const [values, setValues] = useState({
    categoryId: asset?.category.id ?? categories.find((category) => category.isActive)?.id ?? "",
    branchId: asset?.branch.id ?? "",
    nameAr: asset?.nameAr ?? "", nameEn: asset?.nameEn ?? "", description: asset?.description ?? "", serialNumber: asset?.serialNumber ?? "",
    acquisitionDate: asset?.acquisitionDate ?? "", acquisitionCost: asset?.acquisitionCost ?? "", location: asset?.location ?? "", custodianName: asset?.custodianName ?? "",
    depreciationStartDate: asset?.depreciationStartDate ?? "", usefulLifeMonths: asset?.usefulLifeMonths?.toString() ?? "",
    residualValue: asset?.residualValue ?? "", openingAccumulatedDepreciation: asset?.openingAccumulatedDepreciation ?? "",
    warrantyEndDate: asset?.warrantyEndDate ?? "", insurerName: asset?.insurerName ?? "",
    insurancePolicyNumber: asset?.insurancePolicyNumber ?? "", insuranceEndDate: asset?.insuranceEndDate ?? "",
  });
  const depreciationCopy = useDepreciationCopy();
  const movementsCopy = useMovementsCopy();
  const [summary, setSummary] = useState<FixedAssetDepreciationSummary | null>(null);
  useEffect(() => {
    if (!asset) return;
    let active = true;
    api<FixedAssetDepreciationSummary>(`/fixed-assets/${asset.id}/depreciation`)
      .then((value) => { if (active) setSummary(value); })
      .catch(() => { if (active) setSummary(null); });
    return () => { active = false; };
  }, [asset]);
  const [status, setStatus] = useState<Exclude<FixedAssetStatus, "VOIDED">>(asset && asset.status !== "VOIDED" ? asset.status : "IN_USE");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const body = fixedAssetPayload(values);
      // ADR-064: branch, location and custodian move only through a recorded movement.
      const { branchId: _branchId, location: _location, custodianName: _custodianName, ...updateBody } = body;
      await api(asset ? `/fixed-assets/${asset.id}` : "/fixed-assets", {
        method: asset ? "PATCH" : "POST",
        body: JSON.stringify(asset ? { ...updateBody, version: asset.version, status } : body),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.reason === "INVALID_DEPRECIATION_VALUES" ? depreciationCopy.INVALID_DEPRECIATION_VALUES
        : cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  const choosable = categories.filter((category) => category.isActive || category.id === values.categoryId);
  return <Modal title={asset ? copy.editAssetTitle : copy.createAsset} description={copy.assetFormDescription} onClose={onClose}>
    <form className="document-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-grid">
        <label><span>{copy.category}</span><select value={values.categoryId} onChange={set("categoryId")} required>{choosable.map((category) => <option key={category.id} value={category.id}>{referenceLabel(category, copy)}</option>)}</select></label>
        {branches.length > 0 && <label><span>{copy.branch}</span><select value={values.branchId} onChange={set("branchId")} disabled={Boolean(asset)}>{!asset && <option value="">{branchLabel(branches.find((branch) => branch.isHeadOffice) ?? branches[0]!)}</option>}{asset && !branches.some((branch) => branch.id === asset.branch.id) && <option value={asset.branch.id}>{branchLabel({ ...asset.branch, isHeadOffice: false })}</option>}{branches.filter((branch) => asset || !branch.isHeadOffice).map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}</select></label>}
        <label><span>{copy.nameAr}</span><input value={values.nameAr} onChange={set("nameAr")} maxLength={200} required /></label>
        <label><span>{copy.nameEn}</span><input dir="ltr" value={values.nameEn} onChange={set("nameEn")} maxLength={200} /></label>
        <label><span>{copy.serialNumber}</span><input dir="ltr" value={values.serialNumber} onChange={set("serialNumber")} maxLength={120} /></label>
        <label><span>{copy.acquisitionDate}</span><input type="date" dir="ltr" value={values.acquisitionDate} onChange={set("acquisitionDate")} required /></label>
        <label><span>{copy.acquisitionCost}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.acquisitionCost} onChange={set("acquisitionCost")} required /></label>
        {asset && <label><span>{copy.status}</span><select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>{activeStatuses.map((value) => <option key={value} value={value}>{copy[value]}</option>)}</select></label>}
        <label><span>{copy.location}</span><input value={values.location} onChange={set("location")} maxLength={200} readOnly={Boolean(asset)} /></label>
        <label><span>{copy.custodian}</span><input value={values.custodianName} onChange={set("custodianName")} maxLength={160} readOnly={Boolean(asset)} /></label>
        {asset && <div className="inline-notice neutral full">{movementsCopy.editHint}</div>}
        <label className="full"><span>{copy.descriptionField}</span><textarea value={values.description} onChange={set("description")} maxLength={500} rows={2} /></label>
      </div>
      <fieldset className="form-grid">
        <legend>{depreciationCopy.sectionTitle}</legend>
        <label><span>{depreciationCopy.depreciationStartDate}</span><input type="date" dir="ltr" value={values.depreciationStartDate} onChange={set("depreciationStartDate")} placeholder={depreciationCopy.depreciationStartHint} /><small>{depreciationCopy.depreciationStartHint}</small></label>
        <label><span>{depreciationCopy.usefulLifeOverride}</span><input dir="ltr" inputMode="numeric" pattern="[1-9][0-9]{0,3}" value={values.usefulLifeMonths} onChange={set("usefulLifeMonths")} /><small>{depreciationCopy.usefulLifeHint}</small></label>
        <label><span>{depreciationCopy.residualValue}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.residualValue} onChange={set("residualValue")} /></label>
        <label><span>{depreciationCopy.openingAccumulated}</span><input dir="ltr" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={values.openingAccumulatedDepreciation} onChange={set("openingAccumulatedDepreciation")} /><small>{depreciationCopy.openingAccumulatedHint}</small></label>
        {summary && <p className="full">{depreciationCopy.accumulatedDepreciation}: <span dir="ltr">{summary.accumulatedDepreciation}</span> · {depreciationCopy.netBookValue}: <span dir="ltr">{summary.netBookValue}</span></p>}
      </fieldset>
      <fieldset className="form-grid">
        <legend>{copy.coverSection}</legend>
        <label><span>{copy.warrantyEndDate}</span><input type="date" dir="ltr" value={values.warrantyEndDate} onChange={set("warrantyEndDate")} /></label>
        <label><span>{copy.insurerName}</span><input value={values.insurerName} onChange={set("insurerName")} maxLength={160} /></label>
        <label><span>{copy.insurancePolicyNumber}</span><input dir="ltr" value={values.insurancePolicyNumber} onChange={set("insurancePolicyNumber")} maxLength={80} /></label>
        <label><span>{copy.insuranceEndDate}</span><input type="date" dir="ltr" value={values.insuranceEndDate} onChange={set("insuranceEndDate")} /></label>
      </fieldset>
      <div className="form-actions"><Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button><Button type="submit" disabled={saving}>{saving ? copy.saving : copy.save}</Button></div>
    </form>
  </Modal>;
}
