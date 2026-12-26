import { localizedReferenceName } from "../i18n";
import type { ProfessionalProjectStageStatus, ProfessionalProjectTaskStatus } from "../types";
import { Button, EmptyState, Modal, Spinner } from "../ui";
import type { ProfessionalPlanActions } from "./professional-plan-actions";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalPlanSectionProps = Pick<ProfessionalProjectsData,
  "detail" | "formatDuration" | "personName" | "plan" | "planningTasks" | "planningUnavailable" |
  "planLoading" | "selectedPlanStageId" | "setEditingStage" | "setEditingTask" |
  "setSelectedPlanStageId" | "t" | "taskById" | "taskName" | "working">
  & Pick<ProfessionalPlanActions, "createDependency" | "createStage" | "createTask" | "removeDependency" | "transitionStage" | "transitionTask" | "updateTimeBudget">;

export function ProfessionalPlanSection(props: ProfessionalPlanSectionProps) {
  const {
    detail, formatDuration, personName, plan, planningTasks, planningUnavailable, planLoading,
    selectedPlanStageId, setEditingStage, setEditingTask, setSelectedPlanStageId, t, taskById, taskName,
    working, createDependency, createStage, createTask, removeDependency, transitionStage, transitionTask,
    updateTimeBudget,
  } = props;
  return <>
    {detail && !planningUnavailable && <article className="panel professional-plan-panel">
      <header><div><h2>{t("professional.planTitle")}</h2><p>{t("professional.planDescription")}</p></div></header>
      {planLoading ? <Spinner label={t("professional.planLoading")} /> : plan && <>
        <div className="professional-plan-summary" aria-label={t("professional.planSummary")}>
          <div><span>{t("professional.timeBudget")}</span><strong>{plan.summary.timeBudgetMinutes === null ? t("professional.notSet") : formatDuration(plan.summary.timeBudgetMinutes)}</strong></div>
          <div><span>{t("professional.estimatedTime")}</span><strong>{formatDuration(plan.summary.estimatedMinutes)}</strong></div>
          <div><span>{t("professional.actualTime")}</span><strong>{formatDuration(plan.summary.actualMinutes)}</strong><small>{t("professional.approvedTimeValue", { duration: formatDuration(plan.summary.approvedMinutes) })}</small></div>
          <div className={plan.summary.overBudgetMinutes > 0 ? "over-budget" : ""}><span>{plan.summary.overBudgetMinutes > 0 ? t("professional.overBudget") : t("professional.remainingBudget")}</span><strong>{formatDuration(plan.summary.overBudgetMinutes > 0 ? plan.summary.overBudgetMinutes : plan.summary.remainingBudgetMinutes ?? 0)}</strong><small>{t("professional.unallocatedTimeValue", { duration: formatDuration(plan.summary.unallocatedActualMinutes) })}</small></div>
        </div>

        <div className="professional-plan-forms">
          <section>
            <h3>{t("professional.timeBudget")}</h3>
            <form key={`budget-${plan.planningVersion}`} className="professional-plan-form compact" onSubmit={updateTimeBudget}>
              <label><span>{t("professional.budgetMinutes")}</span><input name="timeBudgetMinutes" type="number" min={1} defaultValue={plan.summary.timeBudgetMinutes ?? ""} placeholder={t("professional.notSet")} /></label>
              <Button type="submit" disabled={working}>{t("professional.saveBudget")}</Button>
            </form>
          </section>
          <section>
            <h3>{t("professional.newStage")}</h3>
            <form className="professional-plan-form" onSubmit={createStage}>
              <label><span>{t("professional.nameAr")}</span><input name="nameAr" maxLength={200} required /></label>
              <label><span>{t("professional.nameEn")}</span><input name="nameEn" maxLength={200} dir="ltr" /></label>
              <label><span>{t("professional.plannedStart")}</span><input name="plannedStartDate" type="date" /></label>
              <label><span>{t("professional.targetEndDate")}</span><input name="targetEndDate" type="date" /></label>
              <label className="full-span"><span>{t("professional.stageDescription")}</span><input name="description" maxLength={1000} /></label>
              <Button type="submit" icon="plus" disabled={working}>{t("professional.createStage")}</Button>
            </form>
          </section>
          <section>
            <h3>{t("professional.newTask")}</h3>
            {plan.stages.length === 0 ? <p className="muted">{t("professional.stageRequired")}</p> : <form className="professional-plan-form" onSubmit={createTask}>
              <label><span>{t("professional.stage")}</span><select name="stageId" value={selectedPlanStageId} onChange={(event) => setSelectedPlanStageId(event.target.value)} required>{plan.stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.sequence}. {localizedReferenceName(stage)}</option>)}</select></label>
              <label><span>{t("professional.taskTitleAr")}</span><input name="titleAr" maxLength={200} required /></label>
              <label><span>{t("professional.taskTitleEn")}</span><input name="titleEn" maxLength={200} dir="ltr" /></label>
              <label><span>{t("professional.assignee")}</span><select name="assigneeUserId" required defaultValue=""><option value="" />{detail.members.filter((member) => member.isActive).map((member) => <option key={member.user.id} value={member.user.id}>{member.user.displayName}</option>)}</select></label>
              <label><span>{t("professional.estimatedMinutes")}</span><input name="estimatedMinutes" type="number" min={1} defaultValue={60} required /></label>
              <label><span>{t("professional.plannedStart")}</span><input name="plannedStartDate" type="date" /></label>
              <label><span>{t("professional.dueDate")}</span><input name="dueDate" type="date" /></label>
              <label className="full-span"><span>{t("professional.taskDescription")}</span><input name="description" maxLength={1000} /></label>
              <Button type="submit" icon="plus" disabled={working}>{t("professional.createTask")}</Button>
            </form>}
          </section>
          <section>
            <h3>{t("professional.dependencies")}</h3>
            {planningTasks.length < 2 ? <p className="muted">{t("professional.dependenciesNeedTasks")}</p> : <form className="professional-plan-form compact" onSubmit={createDependency}>
              <label><span>{t("professional.predecessorTask")}</span><select name="predecessorTaskId" required defaultValue=""><option value="" />{planningTasks.map((task) => <option key={task.id} value={task.id}>{taskName(task)}</option>)}</select></label>
              <label><span>{t("professional.successorTask")}</span><select name="successorTaskId" required defaultValue=""><option value="" />{planningTasks.map((task) => <option key={task.id} value={task.id}>{taskName(task)}</option>)}</select></label>
              <Button type="submit" icon="plus" disabled={working}>{t("professional.addDependency")}</Button>
            </form>}
            {plan.dependencies.length > 0 && <ul className="professional-dependencies">{plan.dependencies.map((dependency) => <li key={dependency.id} className={dependency.isActive ? "" : "inactive"}><span>{taskById(dependency.predecessorTaskId) ? taskName(taskById(dependency.predecessorTaskId)!) : dependency.predecessorTaskId} → {taskById(dependency.successorTaskId) ? taskName(taskById(dependency.successorTaskId)!) : dependency.successorTaskId}</span>{dependency.isActive ? <Button variant="ghost" disabled={working} onClick={() => void removeDependency(dependency.id, dependency.version)}>{t("professional.removeDependency")}</Button> : <small>{t("professional.removed")}</small>}</li>)}</ul>}
          </section>
        </div>

        {plan.stages.length === 0 ? <EmptyState title={t("professional.noStages")} description={t("professional.noStagesDescription")} /> : <div className="data-table-wrap flat professional-plan-table-wrap" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
          <table className="data-table professional-plan-table"><thead><tr><th>{t("professional.workItem")}</th><th>{t("professional.assignee")}</th><th>{t("professional.plannedDates")}</th><th>{t("professional.estimatedTime")}</th><th>{t("professional.actualApproved")}</th><th>{t("professional.statusLabel")}</th><th>{t("professional.actions")}</th></tr></thead>
            {plan.stages.map((stage) => <tbody key={stage.id}>
              <tr className="professional-stage-row"><td><strong>{stage.sequence}. {localizedReferenceName(stage)}</strong><small>{stage.description}</small></td><td>—</td><td>{stage.plannedStartDate ?? "—"}<small>{stage.targetEndDate ? t("professional.toDate", { date: stage.targetEndDate }) : ""}</small></td><td>{formatDuration(stage.summary.estimatedMinutes)}</td><td>{formatDuration(stage.summary.actualMinutes)}<small>{t("professional.approvedTimeValue", { duration: formatDuration(stage.summary.approvedMinutes) })}</small></td><td><span className={`status-chip ${stage.status.toLowerCase()}`}>{t(`professional.stageStatus.${stage.status}`)}</span></td><td><div className="inline-actions">{!(["COMPLETED", "CANCELLED"] as ProfessionalProjectStageStatus[]).includes(stage.status) && <Button variant="ghost" icon="edit" disabled={working} onClick={() => setEditingStage(stage)}>{t("professional.edit")}</Button>}{stage.status === "PLANNED" && <Button variant="ghost" disabled={working} onClick={() => void transitionStage(stage, "IN_PROGRESS")}>{t("professional.start")}</Button>}{stage.status === "IN_PROGRESS" && <Button variant="ghost" disabled={working} onClick={() => void transitionStage(stage, "COMPLETED")}>{t("professional.complete")}</Button>}{!(["COMPLETED", "CANCELLED"] as ProfessionalProjectStageStatus[]).includes(stage.status) && <Button variant="ghost" disabled={working} onClick={() => void transitionStage(stage, "CANCELLED")}>{t("professional.cancel")}</Button>}</div></td></tr>
              {stage.tasks.map((task) => <tr key={task.id} className="professional-task-row"><td><span>{stage.sequence}.{task.sequence} {taskName(task)}</span><small>{task.description}</small></td><td>{personName(task.assigneeUserId)}</td><td>{task.plannedStartDate ?? "—"}<small>{task.dueDate ? t("professional.toDate", { date: task.dueDate }) : ""}</small></td><td>{formatDuration(task.estimatedMinutes)}</td><td>{formatDuration(task.actualMinutes)}<small>{t("professional.approvedTimeValue", { duration: formatDuration(task.approvedMinutes) })}</small></td><td><span className={`status-chip ${task.status.toLowerCase()}`}>{t(`professional.taskStatus.${task.status}`)}</span></td><td><div className="inline-actions">{!(["COMPLETED", "CANCELLED"] as ProfessionalProjectTaskStatus[]).includes(task.status) && <Button variant="ghost" icon="edit" disabled={working} onClick={() => setEditingTask(task)}>{t("professional.edit")}</Button>}{task.status === "TODO" && <Button variant="ghost" disabled={working} onClick={() => void transitionTask(task, "IN_PROGRESS")}>{t("professional.start")}</Button>}{task.status === "IN_PROGRESS" && <Button variant="ghost" disabled={working} onClick={() => void transitionTask(task, "COMPLETED")}>{t("professional.complete")}</Button>}{!(["COMPLETED", "CANCELLED"] as ProfessionalProjectTaskStatus[]).includes(task.status) && <Button variant="ghost" disabled={working} onClick={() => void transitionTask(task, "CANCELLED")}>{t("professional.cancel")}</Button>}</div></td></tr>)}
            </tbody>)}
          </table>
        </div>}
      </>}
    </article>}
  </>;
}

type ProfessionalPlanModalsProps = Pick<ProfessionalProjectsData,
  "detail" | "editingStage" | "editingTask" | "setEditingStage" | "setEditingTask" | "t" | "working">
  & Pick<ProfessionalPlanActions, "updateStage" | "updateTask">;

export function ProfessionalPlanModals(props: ProfessionalPlanModalsProps) {
  const {
    detail, editingStage, editingTask, setEditingStage, setEditingTask, t, working, updateStage, updateTask,
  } = props;
  return <>
    {editingStage && <Modal title={t("professional.editStageTitle")} description={t("professional.editStageDescription")} onClose={() => setEditingStage(null)} wide>
      <form key={editingStage.id + "-" + editingStage.version} className="modal-form form-grid" onSubmit={updateStage}>
        <label><span>{t("professional.nameAr")}</span><input name="nameAr" maxLength={200} defaultValue={editingStage.nameAr} required /></label>
        <label><span>{t("professional.nameEn")}</span><input name="nameEn" maxLength={200} dir="ltr" defaultValue={editingStage.nameEn ?? ""} /></label>
        <label><span>{t("professional.plannedStart")}</span><input name="plannedStartDate" type="date" defaultValue={editingStage.plannedStartDate ?? ""} /></label>
        <label><span>{t("professional.targetEndDate")}</span><input name="targetEndDate" type="date" defaultValue={editingStage.targetEndDate ?? ""} /></label>
        <label className="full-span"><span>{t("professional.stageDescription")}</span><textarea name="description" rows={3} maxLength={1000} defaultValue={editingStage.description ?? ""} /></label>
        <div className="modal-actions full-span"><Button type="button" variant="secondary" onClick={() => setEditingStage(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={working}>{working ? t("common.saving") : t("professional.saveChanges")}</Button></div>
      </form>
    </Modal>}

    {editingTask && detail && <Modal title={t("professional.editTaskTitle")} description={t("professional.editTaskDescription")} onClose={() => setEditingTask(null)} wide>
      <form key={editingTask.id + "-" + editingTask.version} className="modal-form form-grid" onSubmit={updateTask}>
        <label><span>{t("professional.taskTitleAr")}</span><input name="titleAr" maxLength={200} defaultValue={editingTask.titleAr} required /></label>
        <label><span>{t("professional.taskTitleEn")}</span><input name="titleEn" maxLength={200} dir="ltr" defaultValue={editingTask.titleEn ?? ""} /></label>
        <label><span>{t("professional.assignee")}</span><select name="assigneeUserId" required defaultValue={editingTask.assigneeUserId}>{detail.members.filter((member) => member.isActive).map((member) => <option key={member.user.id} value={member.user.id}>{member.user.displayName}</option>)}</select></label>
        <label><span>{t("professional.estimatedMinutes")}</span><input name="estimatedMinutes" type="number" min={1} defaultValue={editingTask.estimatedMinutes} required /></label>
        <label><span>{t("professional.plannedStart")}</span><input name="plannedStartDate" type="date" defaultValue={editingTask.plannedStartDate ?? ""} /></label>
        <label><span>{t("professional.dueDate")}</span><input name="dueDate" type="date" defaultValue={editingTask.dueDate ?? ""} /></label>
        <label className="full-span"><span>{t("professional.taskDescription")}</span><textarea name="description" rows={3} maxLength={1000} defaultValue={editingTask.description ?? ""} /></label>
        <div className="modal-actions full-span"><Button type="button" variant="secondary" onClick={() => setEditingTask(null)}>{t("common.cancel")}</Button><Button type="submit" disabled={working}>{working ? t("common.saving") : t("professional.saveChanges")}</Button></div>
      </form>
    </Modal>}
  </>;
}
