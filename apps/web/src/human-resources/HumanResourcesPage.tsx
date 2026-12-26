import { localizedReferenceName } from "../i18n";
import { branchLabel } from "../BranchesPanel";
import { HrLeavePanel } from "./HrLeavePanel";
import type { HrContractType, HrEmploymentStatus } from "../types";
import { Button, EmptyState, Modal, PageHeader, Pagination, Spinner } from "../ui";
import { dateLabel, today, type Notice } from "./human-resources-helpers";
import { useHumanResourcesPage } from "./use-human-resources-page";
import { EmployeeModal, StatusFilter, StructurePanel } from "./human-resources-panels";
import "../human-resources-experience.css";

export function HumanResourcesPage({ notify }: { notify: Notice }) {
  const {
    actionDialog, activeDepartments, activePositions, availableManagers, canManageContracts,
    canManageEmployees, canManageLeave, canManageStructure, canViewContracts, canViewEmployees,
    canViewLeave, canViewStructure, contractOpen, contracts, createContract, createEmployee,
    createEmployeeOpen, createStructure, deactivateStructure, departmentId, departments,
    detailError, detailLoading, editEmployee, editEmployeeOpen, employees, endContract,
    error, filtered, formatNumber, handleTabKeyDown, hrCopy, intlLocale, loadEmployees,
    loadSelected, loadStructure, loading, managerOptions, meta, page, positions, searchInput,
    selectEmployeeId, selected, selectedId, selectedIdRef, selectedIsCurrent, setContractOpen,
    setCreateEmployeeOpen, setDepartmentId, setEditEmployeeOpen, setPage, setSearchInput,
    setStatus, setTab, status, structureError, structureLoading, submitSearch, t, tab,
    transition, visibleTabs, working,
  } = useHumanResourcesPage(notify);

  return <section className="workspace-page hr-workspace hr-experience">
    <PageHeader
      kicker={t("hr.kicker")}
      title={hrCopy["hr.experienceTitle"]}
      description={hrCopy["hr.experienceDescription"]}
      actions={canManageEmployees ? <Button icon="plus" onClick={() => setCreateEmployeeOpen(true)}>{t("hr.newEmployee")}</Button> : undefined}
    />

    <div className="section-tabs hr-tabs" role="tablist" aria-label={t("view.humanResources")} aria-orientation="horizontal">
      {visibleTabs.map((item) => <button type="button" id={`hr-${item.id}-tab`} key={item.id} role="tab" aria-selected={tab === item.id} aria-controls={`hr-${item.id}-panel`} tabIndex={tab === item.id ? 0 : -1} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)} onKeyDown={(event) => handleTabKeyDown(event, item.id)}>{item.label}</button>)}
    </div>

    {tab === "employees" && canViewEmployees && <div id="hr-employees-panel" role="tabpanel" aria-labelledby="hr-employees-tab" className="hr-tab-panel">
      <div className="hr-status-bar" aria-busy={loading} aria-label={t("hr.statusFilter")}>
        <div className="hr-status-filters">
          <StatusFilter label={t("hr.status.ALL")} selected={!status} onClick={() => { selectEmployeeId(""); setStatus(""); setPage(1); }} />
          <StatusFilter label={t("hr.status.ACTIVE")} selected={status === "ACTIVE"} onClick={() => { selectEmployeeId(""); setStatus("ACTIVE"); setPage(1); }} />
          <StatusFilter label={t("hr.status.ON_LEAVE")} selected={status === "ON_LEAVE"} onClick={() => { selectEmployeeId(""); setStatus("ON_LEAVE"); setPage(1); }} />
          <StatusFilter label={t("hr.status.TERMINATED")} selected={status === "TERMINATED"} onClick={() => { selectEmployeeId(""); setStatus("TERMINATED"); setPage(1); }} />
        </div>
        <span className={`hr-current-total${error ? " error" : ""}`} role="status">{loading ? t("hr.loading") : error || t("common.results", { total: formatNumber(meta.total) })}</span>
      </div>

      <form className={`panel hr-filter-bar${canViewStructure ? "" : " without-department"}`} role="search" onSubmit={submitSearch}>
        <label className="hr-search-field"><span>{t("common.search")}</span><input name="employeeSearch" type="search" placeholder={hrCopy["hr.searchPlaceholder"]} value={searchInput} onChange={(event) => setSearchInput(event.target.value)} autoComplete="off" /></label>
        <label><span>{t("hr.statusFilter")}</span><select value={status} onChange={(event) => { selectEmployeeId(""); setStatus(event.target.value as HrEmploymentStatus | ""); setPage(1); }}>
          <option value="">{t("hr.status.ALL")}</option>
          {(["ACTIVE", "ON_LEAVE", "TERMINATED"] as HrEmploymentStatus[]).map((value) => <option key={value} value={value}>{t(`hr.status.${value}`)}</option>)}
        </select></label>
        {canViewStructure && <label><span>{t("hr.department")}</span><select value={departmentId} onChange={(event) => { selectEmployeeId(""); setDepartmentId(event.target.value); setPage(1); }}>
          <option value="">{hrCopy["hr.allDepartments"]}</option>
          {departments.map((item) => <option key={item.id} value={item.id}>{item.code} — {localizedReferenceName(item)}</option>)}
        </select></label>}
        <Button type="submit" disabled={loading}>{t("common.search")}</Button>
      </form>

      {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void loadEmployees()}>{t("common.retry")}</Button></div>
        : loading ? <Spinner label={t("hr.loading")} />
        : employees.length === 0 && !filtered ? <EmptyState title={t("hr.emptyTitle")} description={t("hr.emptyDescription")} action={canManageEmployees ? <Button icon="plus" onClick={() => setCreateEmployeeOpen(true)}>{t("hr.newEmployee")}</Button> : undefined} />
        : <div className="hr-layout">
          <article className="panel hr-employee-list">
            <header><div><h2>{t("hr.employees")}</h2><p>{hrCopy["hr.rosterDescription"]}</p></div></header>
            <div className="data-table-wrap hr-list-region" role="region" tabIndex={0} aria-label={t("hr.employees")}>
              {employees.length === 0 ? <div className="hr-no-results" role="status"><strong>{hrCopy["hr.filteredEmptyTitle"]}</strong><p>{hrCopy["hr.filteredEmptyDescription"]}</p></div> : <ul className="hr-person-list">
                {employees.map((employee) => <li key={employee.id}>
                  <button type="button" className="hr-person-card" aria-pressed={selectedId === employee.id} onClick={() => selectEmployeeId(employee.id)}>
                    <span className="hr-person-heading"><strong>{localizedReferenceName(employee)}</strong><span dir="ltr">{employee.employeeNumber}</span></span>
                    <span className="hr-person-assignment">{employee.department ? localizedReferenceName(employee.department) : t("hr.notAssigned")} · {employee.position ? localizedReferenceName(employee.position) : t("hr.notAssigned")}</span>
                    <span className="hr-person-state"><span className={`status-chip ${employee.status.toLowerCase()}`}>{t(`hr.status.${employee.status}`)}</span><span>{employee.hasActiveContract ? t("hr.activeContract") : t("hr.noActiveContract")}</span></span>
                  </button>
                </li>)}
              </ul>}
            </div>
            <Pagination {...meta} page={page} onChange={(nextPage) => { selectEmployeeId(""); setPage(nextPage); }} />
          </article>

          <div className="hr-person-workspace">
            {detailError ? <div className="error-panel" role="alert"><p>{detailError}</p><Button variant="secondary" onClick={() => void loadSelected(selectedIdRef.current)}>{t("common.retry")}</Button></div>
              : detailLoading ? <Spinner label={t("hr.loading")} />
              : selectedIsCurrent && selected && <>
                <article className="panel hr-detail" aria-label={localizedReferenceName(selected)}>
                  <header><div><h2>{localizedReferenceName(selected)}</h2><p dir="ltr">{selected.employeeNumber}</p></div><span className={`status-chip ${selected.status.toLowerCase()}`}>{t(`hr.status.${selected.status}`)}</span></header>
                  <div className="hr-identity-strip"><span><strong>{selected.department ? localizedReferenceName(selected.department) : t("hr.notAssigned")}</strong><small>{t("hr.department")}</small></span><span><strong>{selected.position ? localizedReferenceName(selected.position) : t("hr.notAssigned")}</strong><small>{t("hr.position")}</small></span></div>
                  <dl className="detail-list">
                    <div><dt>{t("hr.typeLabel")}</dt><dd>{t(`hr.employmentType.${selected.employmentType}`)}</dd></div>
                    <div><dt>{t("hr.hireDate")}</dt><dd>{dateLabel(selected.hireDate, intlLocale)}</dd></div>
                    <div><dt>{t("hr.manager")}</dt><dd>{selected.manager ? localizedReferenceName(selected.manager) : t("hr.notAssigned")}</dd></div>
                    <div><dt>{t("hr.workLocation")}</dt><dd>{selected.workLocation ?? t("hr.notAssigned")}</dd></div>
                    {selected.branch && <div><dt>{t("hr.branch")}</dt><dd>{branchLabel(selected.branch)}</dd></div>}
                    <div><dt>{t("hr.linkedUser")}</dt><dd>{selected.linkedUser?.displayName ?? t("hr.notLinked")}</dd></div>
                  </dl>
                  {selected.status !== "TERMINATED" && canManageEmployees && <div className="row-actions hr-actions"><Button variant="secondary" onClick={() => setEditEmployeeOpen(true)} disabled={working}>{t("hr.editEmployee")}</Button>
                    {selected.status === "ACTIVE" ? <Button variant="secondary" disabled={working} onClick={() => void transition("ON_LEAVE")}>{t("hr.onLeave")}</Button> : <Button disabled={working} onClick={() => void transition("ACTIVE")}>{t("hr.activate")}</Button>}
                    <Button variant="danger" disabled={working} onClick={() => void transition("TERMINATED")}>{t("hr.terminate")}</Button>
                  </div>}
                </article>

                {canViewContracts && <article className="panel hr-contracts"><header><div><h2>{t("hr.contracts")}</h2><p>{t("hr.contractsDescription")}</p></div>
                  {canManageContracts && selected.status !== "TERMINATED" && !selected.hasActiveContract && <Button icon="plus" onClick={() => setContractOpen(true)}>{t("hr.newContract")}</Button>}</header>
                  {contracts.length === 0 ? <p className="muted">{t("hr.noContracts")}</p> : <div className="data-table-wrap hr-card-region" role="region" tabIndex={0} aria-label={t("hr.contracts")}><ul className="hr-contract-list">
                      {contracts.map((contract) => <li key={contract.id}>
                        <div><strong>{localizedReferenceName({ nameAr: contract.titleAr, nameEn: contract.titleEn })}</strong><span>{t(`hr.contractType.${contract.contractType}`)}</span></div>
                        <dl><div><dt>{t("hr.startDate")}</dt><dd>{dateLabel(contract.startDate, intlLocale)}</dd></div><div><dt>{t("hr.endDate")}</dt><dd>{contract.endDate ? dateLabel(contract.endDate, intlLocale) : "—"}</dd></div></dl>
                        <div className="hr-contract-state"><span className={`status-chip ${contract.status.toLowerCase()}`}>{t(`hr.contractStatus.${contract.status}`)}</span>{contract.status === "ACTIVE" && canManageContracts && <Button variant="ghost" disabled={working} onClick={() => void endContract(contract)}>{t("hr.endContract")}</Button>}</div>
                      </li>)}
                    </ul></div>}
                </article>}
              </>}
          </div>
        </div>}
    </div>}

    {tab === "structure" && canViewStructure && <div id="hr-structure-panel" role="tabpanel" aria-labelledby="hr-structure-tab" className="hr-tab-panel">
      {structureError ? <div className="error-panel" role="alert"><p>{structureError}</p><Button variant="secondary" onClick={() => void loadStructure()}>{t("common.retry")}</Button></div> : structureLoading ? <Spinner label={t("hr.loading")} /> : <>
        <div className="hr-structure-summary" aria-live="polite"><div><span>{t("hr.departments")}</span><strong>{formatNumber(activeDepartments.length)}</strong><small>{t("hr.active")}</small></div><div><span>{t("hr.positions")}</span><strong>{formatNumber(activePositions.length)}</strong><small>{t("hr.active")}</small></div></div>
        <div className="hr-structure-grid">
          <StructurePanel title={t("hr.departments")} description={hrCopy["hr.structurePracticalDescription"]} addLabel={t("hr.addDepartment")} items={departments} working={working} canManage={canManageStructure} onCreate={(event) => void createStructure("departments", event)} onDeactivate={(item) => void deactivateStructure("departments", item)} />
          <StructurePanel title={t("hr.positions")} description={hrCopy["hr.structurePracticalDescription"]} addLabel={t("hr.addPosition")} items={positions} working={working} canManage={canManageStructure} onCreate={(event) => void createStructure("positions", event)} onDeactivate={(item) => void deactivateStructure("positions", item)} />
        </div>
      </>}
    </div>}

    {tab === "leave" && canViewLeave && <div id="hr-leave-panel" role="tabpanel" aria-labelledby="hr-leave-tab" className="hr-tab-panel">
      <HrLeavePanel notify={notify} canManage={canManageLeave} canViewEmployees={canViewEmployees} />
    </div>}

    {!canViewEmployees && !canViewStructure && !canViewLeave && <div className="error-panel" role="alert"><p>{t("hr.loadError")}</p></div>}

    {createEmployeeOpen && canManageEmployees && <EmployeeModal title={t("hr.createTitle")} description={t("hr.createDescription")} employees={availableManagers} departments={activeDepartments} positions={activePositions} working={working} onClose={() => setCreateEmployeeOpen(false)} onSubmit={createEmployee} />}
    {editEmployeeOpen && selectedIsCurrent && selected && canManageEmployees && <EmployeeModal key={selected.id} title={t("hr.editEmployee")} description={t("hr.editDescription")} employee={selected} employees={managerOptions} departments={activeDepartments} positions={activePositions} working={working} onClose={() => setEditEmployeeOpen(false)} onSubmit={editEmployee} />}
    {contractOpen && selectedIsCurrent && canManageContracts && <Modal title={t("hr.newContract")} description={t("hr.contractsDescription")} onClose={() => setContractOpen(false)} wide><form className="modal-form form-grid" onSubmit={createContract}>
      <label><span>{t("hr.contractTitle")}</span><input name="titleAr" maxLength={200} required /></label>
      <label><span>{t("hr.nameEn")}</span><input name="titleEn" maxLength={200} dir="ltr" /></label>
      <label><span>{t("hr.contractType")}</span><select name="contractType" defaultValue="PERMANENT">{(["PERMANENT", "FIXED_TERM", "CONSULTANT", "INTERNSHIP"] as HrContractType[]).map((value) => <option key={value} value={value}>{t(`hr.contractType.${value}`)}</option>)}</select></label>
      <label><span>{t("hr.startDate")}</span><input name="startDate" type="date" defaultValue={today()} required /></label>
      <label><span>{t("hr.endDate")}</span><input name="endDate" type="date" /></label>
      <label className="form-span-2"><span>{t("hr.notes")}</span><textarea name="notes" maxLength={1000} /></label>
      <div className="modal-actions form-span-2"><Button variant="secondary" type="button" onClick={() => setContractOpen(false)}>{t("common.cancel")}</Button><Button type="submit" disabled={working}>{t("hr.newContract")}</Button></div>
    </form></Modal>}
    {actionDialog}
  </section>;
}
