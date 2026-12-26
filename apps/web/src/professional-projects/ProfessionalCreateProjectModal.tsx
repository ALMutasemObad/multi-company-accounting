import { localizedReferenceName } from "../i18n";
import { Button, Modal } from "../ui";
import { ClearedChecksLoader, today } from "./professional-projects-shared";
import type { ProfessionalProjectActions } from "./professional-project-actions";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalCreateProjectModalProps = Pick<ProfessionalProjectsData,
  "canRestrictAtOpen" | "canSeeConflictChecks" | "clearedChecks" | "createKind" | "createOpen" |
  "customers" | "setClearedChecks" | "setCreateOpen" | "setCreateKind" | "t" | "working">
  & Pick<ProfessionalProjectActions, "createProject">;

export function ProfessionalCreateProjectModal(props: ProfessionalCreateProjectModalProps) {
  const {
    canRestrictAtOpen, canSeeConflictChecks, clearedChecks, createKind, createOpen, customers,
    setClearedChecks, setCreateOpen, setCreateKind, t, working, createProject,
  } = props;
  return <>
    {createOpen && canSeeConflictChecks && <ClearedChecksLoader onLoaded={setClearedChecks} />}
    {createOpen && <Modal title={t("professional.createTitle")} description={t("professional.createDescription")} onClose={() => setCreateOpen(false)} wide>
      <form className="modal-form form-grid" onSubmit={createProject}>
        <label><span>{t("professional.customer")}</span><select name="customerId" required><option value="" />{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.code} — {localizedReferenceName(customer)}</option>)}</select></label>
        <label><span>{t("professional.nameAr")}</span><input name="nameAr" maxLength={200} required /></label>
        <label><span>{t("professional.nameEn")}</span><input name="nameEn" maxLength={200} dir="ltr" /></label>
        <label><span>{t("professional.kindLabel")}</span><select name="kind" value={createKind} onChange={(event) => setCreateKind(event.target.value)}>{(["LEGAL_MATTER", "CONSULTING_ENGAGEMENT", "PROFESSIONAL_PROJECT"] as const).map((kind) => <option key={kind} value={kind}>{t(`professional.kind.${kind}`)}</option>)}</select></label>
        <label><span>{t("professional.billingModel")}</span><select name="billingModel" defaultValue="TIME_AND_MATERIALS">{(["TIME_AND_MATERIALS", "FIXED_FEE", "NON_BILLABLE"] as const).map((model) => <option key={model} value={model}>{t(`professional.billing.${model}`)}</option>)}</select></label>
        <label><span>{t("professional.startDate")}</span><input name="startDate" type="date" defaultValue={today()} required /></label>
        <label><span>{t("professional.targetEndDate")}</span><input name="targetEndDate" type="date" /></label>
        {canSeeConflictChecks && <label className="full-span"><span>{t("conflictChecks.forMatter")}</span><select name="conflictCheckId" defaultValue="">
          <option value="">{t("conflictChecks.noCheck")}</option>
          {clearedChecks.map((check) => <option key={check.id} value={check.id}>{check.code} — {check.subject}{check.customer ? ` (${check.customer.code})` : ""}</option>)}
        </select><small>{t("conflictChecks.forMatterHint")}</small></label>}
        {canRestrictAtOpen && <label className="check-field full-span"><input key={createKind} name="restricted" type="checkbox" defaultChecked={createKind === "LEGAL_MATTER"} /><span>{t("professional.restrictedAtOpen")}<small>{t("professional.restrictedAtOpenHint")}</small></span></label>}
        <label className="full-span"><span>{t("professional.projectDescription")}</span><textarea name="description" rows={3} maxLength={1000} /></label>
        <div className="modal-actions full-span"><Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>{t("common.cancel")}</Button><Button type="submit" disabled={working}>{working ? t("common.saving") : t("professional.create")}</Button></div>
      </form>
    </Modal>}
  </>;
}
