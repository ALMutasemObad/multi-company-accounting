import type { FormEvent } from "react";
import { branchLabel, useActiveBranches } from "../BranchesPanel";
import { localizedReferenceName, useI18n } from "../i18n";
import type { Employee, HrEmploymentType, HrStructureReference } from "../types";
import { Button, Modal } from "../ui";
import { today } from "./human-resources-helpers";

export function StatusFilter({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  return <button type="button" className={selected ? "active" : ""} aria-pressed={selected} onClick={onClick}>{label}</button>;
}

export function StructurePanel({ title, description, addLabel, items, working, canManage, onCreate, onDeactivate }: {
  title: string;
  description: string;
  addLabel: string;
  items: HrStructureReference[];
  working: boolean;
  canManage: boolean;
  onCreate: (event: FormEvent<HTMLFormElement>) => void;
  onDeactivate: (item: HrStructureReference) => void;
}) {
  const { t } = useI18n();
  return <article className="panel hr-structure-panel"><header><div><h2>{title}</h2><p>{description}</p></div></header>
    {canManage && <form className="compact-form hr-structure-form" onSubmit={onCreate}>
      <label><span>{t("hr.nameAr")}</span><input name="nameAr" maxLength={160} required /></label>
      <label><span>{t("hr.nameEn")}</span><input name="nameEn" maxLength={160} dir="ltr" /></label>
      <label><span>{t("hr.referenceDescription")}</span><input name="description" maxLength={500} /></label>
      <Button type="submit" icon="plus" disabled={working}>{addLabel}</Button>
    </form>}
    <div className="data-table-wrap hr-card-region" role="region" tabIndex={0} aria-label={title}><ul className="hr-reference-list">
        {items.map((item) => <li key={item.id}><div><strong>{localizedReferenceName(item)}</strong><span dir="ltr">{item.code}</span></div><div><span className={`status-chip ${item.isActive ? "active" : "inactive"}`}>{item.isActive ? t("hr.active") : t("hr.inactive")}</span>{item.isActive && canManage && <Button variant="ghost" disabled={working} onClick={() => onDeactivate(item)}>{t("hr.deactivate")}</Button>}</div></li>)}
      </ul></div>
  </article>;
}

export function EmployeeModal({ title, description, employee, employees, departments, positions, working, onClose, onSubmit }: {
  title: string;
  description: string;
  employee?: Employee;
  employees: Employee[];
  departments: HrStructureReference[];
  positions: HrStructureReference[];
  working: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { t } = useI18n();
  const branches = useActiveBranches();
  return <Modal title={title} description={description} onClose={onClose} wide><form className="modal-form form-grid" onSubmit={onSubmit}>
    <label><span>{t("hr.nameAr")}</span><input name="nameAr" maxLength={160} defaultValue={employee?.nameAr ?? ""} required /></label>
    <label><span>{t("hr.nameEn")}</span><input name="nameEn" maxLength={160} dir="ltr" defaultValue={employee?.nameEn ?? ""} /></label>
    <label><span>{t("hr.department")}</span><select name="departmentId" defaultValue={employee?.department?.id ?? ""}><option value="">{t("hr.notAssigned")}</option>{departments.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}</select></label>
    <label><span>{t("hr.position")}</span><select name="positionId" defaultValue={employee?.position?.id ?? ""}><option value="">{t("hr.notAssigned")}</option>{positions.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}</select></label>
    <label><span>{t("hr.manager")}</span><select name="managerEmployeeId" defaultValue={employee?.manager?.id ?? ""}><option value="">{t("hr.notAssigned")}</option>{employees.map((item) => <option key={item.id} value={item.id}>{item.employeeNumber} — {localizedReferenceName(item)}</option>)}</select></label>
    <label><span>{t("hr.typeLabel")}</span><select name="employmentType" defaultValue={employee?.employmentType ?? "FULL_TIME"}>{(["FULL_TIME", "PART_TIME", "CONTRACTOR", "INTERN"] as HrEmploymentType[]).map((value) => <option key={value} value={value}>{t(`hr.employmentType.${value}`)}</option>)}</select></label>
    <label><span>{t("hr.hireDate")}</span><input name="hireDate" type="date" defaultValue={employee?.hireDate ?? today()} required /></label>
    <label className={branches.length > 1 ? undefined : "form-span-2"}><span>{t("hr.workLocation")}</span><input name="workLocation" maxLength={160} defaultValue={employee?.workLocation ?? ""} /></label>
    {branches.length > 1 && <label><span>{t("hr.branch")}</span><select name="branchId" defaultValue={employee?.branch && !employee.branch.isHeadOffice ? employee.branch.id : ""}>
      <option value="">{branchLabel(branches.find((branch) => branch.isHeadOffice) ?? branches[0]!)}</option>
      {employee?.branch && !employee.branch.isHeadOffice && !branches.some((branch) => branch.id === employee.branch!.id) && <option value={employee.branch.id}>{branchLabel(employee.branch)}</option>}
      {branches.filter((branch) => !branch.isHeadOffice).map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>)}
    </select></label>}
    <div className="modal-actions form-span-2"><Button variant="secondary" type="button" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={working}>{employee ? t("hr.save") : t("hr.newEmployee")}</Button></div>
  </form></Modal>;
}
