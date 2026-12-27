import { Button, PageHeader } from "../ui";
import { ProfessionalAccessSection } from "./ProfessionalAccessSection";
import { ProfessionalCommercialSection } from "./ProfessionalCommercialSection";
import { ProfessionalCreateProjectModal } from "./ProfessionalCreateProjectModal";
import { ProfessionalPlanModals, ProfessionalPlanSection } from "./ProfessionalPlanSection";
import { ProfessionalProjectListSection } from "./ProfessionalProjectListSection";
import { ProfessionalTimesheetSection, ProfessionalTimeSection } from "./ProfessionalTimeSection";
import { createProfessionalAccessActions } from "./professional-access-actions";
import { createProfessionalCommercialActions } from "./professional-commercial-actions";
import { createProfessionalPlanActions } from "./professional-plan-actions";
import { createProfessionalProjectActions } from "./professional-project-actions";
import type { Notice } from "./professional-projects-shared";
import { createProfessionalTimeActions } from "./professional-time-actions";
import { useProfessionalProjectsData } from "./use-professional-projects-data";

export function ProfessionalProjectsPage({ notify }: { notify: Notice }) {
  const {
    access, accessUnavailable, actionDialog, askAction, billingCurrencies, billingRuns, canRestrictAtOpen,
    canSeeConflictChecks, clearedChecks, contracts, costCenterId, costCenterLabel, createKind, createOpen,
    customers, detail, editingStage, editingTask, error, formatDuration, loadAccess, loadCommercial,
    loadDetail, loadPlan, loadProjects, loadRates, loadTime, loadTimesheets, loading, people, periods,
    personName, plan, planLoading, planningTasks, planningUnavailable, projectMeta, projectPage, projects,
    rates, refreshAll, revenueAccountId, revenueAccountLabel, selectedCompany, selectedContract,
    selectedContractId, selectedId, selectedPlanStageId, setClearedChecks, setCostCenterId,
    setCostCenterLabel, setCreateKind, setCreateOpen, setEditingStage, setEditingTask, setProjectPage,
    setRevenueAccountId, setRevenueAccountLabel, setSelectedContractId, setSelectedId,
    setSelectedPlanStageId, setStatus, setTaxRateId, setTaxRateLabel, setTimePage, setTimesheetPage,
    setWorking, status, t, taskById, taskName, taxRateId, taxRateLabel, timeEntries, timeMeta, timePage,
    timeSummary, timesheetMeta, timesheetPage, timesheets, working,
  } = useProfessionalProjectsData(notify);
  const accessActions = createProfessionalAccessActions({
    access, askAction, loadAccess, loadDetail, loadProjects, notify, setWorking, t,
  });
  const planActions = createProfessionalPlanActions({
    askAction, editingStage, editingTask, loadPlan, notify, plan, setEditingStage, setEditingTask,
    setSelectedPlanStageId, setWorking, t,
  });
  const projectActions = createProfessionalProjectActions({
    askAction, detail, notify, refreshAll, setCreateOpen, setSelectedId, setWorking, t,
  });
  const timeActions = createProfessionalTimeActions({
    askAction, detail, loadTime, loadTimesheets, notify, refreshAll, setWorking, t,
  });
  const commercialActions = createProfessionalCommercialActions({
    askAction, contracts, costCenterId, detail, loadCommercial, loadRates, loadTime, notify,
    revenueAccountId, selectedCompany, selectedContractId, setSelectedContractId, setWorking, t, taxRateId,
  });

  return <section className="workspace-page professional-workspace">
    <PageHeader
      kicker={t("professional.kicker")}
      title={t("professional.title")}
      description={t("professional.description")}
      actions={<Button icon="plus" onClick={() => setCreateOpen(true)}>{t("professional.newProject")}</Button>}
    />
    <ProfessionalProjectListSection
      canSeeConflictChecks={canSeeConflictChecks}
      customers={customers}
      detail={detail}
      error={error}
      formatDuration={formatDuration}
      loadProjects={loadProjects}
      loading={loading}
      notify={notify}
      people={people}
      projectMeta={projectMeta}
      projectPage={projectPage}
      projects={projects}
      selectedId={selectedId}
      setCreateOpen={setCreateOpen}
      setProjectPage={setProjectPage}
      setSelectedId={setSelectedId}
      setStatus={setStatus}
      setTimePage={setTimePage}
      status={status}
      t={t}
      working={working}
      assignMember={projectActions.assignMember}
      transition={projectActions.transition}
      unassign={projectActions.unassign}
    />
    <ProfessionalAccessSection
      access={access}
      accessUnavailable={accessUnavailable}
      detail={detail}
      people={people}
      t={t}
      working={working}
      grantProjectAccess={accessActions.grantProjectAccess}
      revokeProjectAccess={accessActions.revokeProjectAccess}
      updateAccessMode={accessActions.updateAccessMode}
    />
    <ProfessionalPlanSection
      detail={detail}
      formatDuration={formatDuration}
      personName={personName}
      plan={plan}
      planningTasks={planningTasks}
      planningUnavailable={planningUnavailable}
      planLoading={planLoading}
      selectedPlanStageId={selectedPlanStageId}
      setEditingStage={setEditingStage}
      setEditingTask={setEditingTask}
      setSelectedPlanStageId={setSelectedPlanStageId}
      t={t}
      taskById={taskById}
      taskName={taskName}
      working={working}
      createDependency={planActions.createDependency}
      createStage={planActions.createStage}
      createTask={planActions.createTask}
      removeDependency={planActions.removeDependency}
      transitionStage={planActions.transitionStage}
      transitionTask={planActions.transitionTask}
      updateTimeBudget={planActions.updateTimeBudget}
    />
    <ProfessionalTimeSection
      detail={detail}
      formatDuration={formatDuration}
      planningTasks={planningTasks}
      setTimePage={setTimePage}
      t={t}
      taskName={taskName}
      timeEntries={timeEntries}
      timeMeta={timeMeta}
      timePage={timePage}
      timeSummary={timeSummary}
      working={working}
      deleteTime={timeActions.deleteTime}
      logTime={timeActions.logTime}
    />
    <ProfessionalCommercialSection
      billingCurrencies={billingCurrencies}
      billingRuns={billingRuns}
      contracts={contracts}
      costCenterId={costCenterId}
      costCenterLabel={costCenterLabel}
      detail={detail}
      formatDuration={formatDuration}
      periods={periods}
      personName={personName}
      rates={rates}
      revenueAccountId={revenueAccountId}
      revenueAccountLabel={revenueAccountLabel}
      selectedContract={selectedContract}
      selectedContractId={selectedContractId}
      setCostCenterId={setCostCenterId}
      setCostCenterLabel={setCostCenterLabel}
      setRevenueAccountId={setRevenueAccountId}
      setRevenueAccountLabel={setRevenueAccountLabel}
      setSelectedContractId={setSelectedContractId}
      setTaxRateId={setTaxRateId}
      setTaxRateLabel={setTaxRateLabel}
      t={t}
      taxRateId={taxRateId}
      taxRateLabel={taxRateLabel}
      working={working}
      createBillingRun={commercialActions.createBillingRun}
      createContract={commercialActions.createContract}
      createRate={commercialActions.createRate}
      endContract={commercialActions.endContract}
      endRate={commercialActions.endRate}
    />
    <ProfessionalTimesheetSection
      formatDuration={formatDuration}
      setTimesheetPage={setTimesheetPage}
      t={t}
      timesheetMeta={timesheetMeta}
      timesheetPage={timesheetPage}
      timesheets={timesheets}
      working={working}
      createTimesheet={timeActions.createTimesheet}
      submitTimesheet={timeActions.submitTimesheet}
    />
    <ProfessionalPlanModals
      detail={detail}
      editingStage={editingStage}
      editingTask={editingTask}
      setEditingStage={setEditingStage}
      setEditingTask={setEditingTask}
      t={t}
      working={working}
      updateStage={planActions.updateStage}
      updateTask={planActions.updateTask}
    />
    <ProfessionalCreateProjectModal
      canRestrictAtOpen={canRestrictAtOpen}
      canSeeConflictChecks={canSeeConflictChecks}
      clearedChecks={clearedChecks}
      createKind={createKind}
      createOpen={createOpen}
      customers={customers}
      setClearedChecks={setClearedChecks}
      setCreateOpen={setCreateOpen}
      setCreateKind={setCreateKind}
      t={t}
      working={working}
      createProject={projectActions.createProject}
    />
    {actionDialog}
  </section>;
}
