import { useAuthorization } from "../authorization-context";
import { Button, EmptyState, PageHeader, Pagination, Spinner, TableRegion } from "../ui";
import type { Notice, Priority, Role, Status, TaskAssignment } from "./general-projects-shared";
import { createGeneralProjectActions } from "./general-project-actions";
import { useGeneralProjectsData } from "./use-general-projects-data";

export function GeneralProjectsPage({ notify }: { notify: Notice }) {
  const { selectedCompany, user, permissionSet } = useAuthorization();
  return <GeneralProjectsWorkspace key={JSON.stringify([user.id, selectedCompany?.id, [...permissionSet].sort()])} notify={notify} />;
}

function GeneralProjectsWorkspace({ notify }: { notify: Notice }) {
  const data = useGeneralProjectsData(notify);
  const { t, formatDateTime, canManage, canProgress, canFollow, canComment, canReadCustomers,
    conflict, refreshConflict, working, projects, meta, setPage, search, setSearch, status,
    setStatus, scope, setScope, selectedId, setSelectedId, detail, phases, setPhasePage,
    newPhaseTitle, setNewPhaseTitle, selectedPhaseId, setSelectedPhaseId, phaseDraft, setPhaseDraft,
    tasks, setTaskPage, newTaskTitle, setNewTaskTitle, selectedTaskId, setSelectedTaskId, taskDraft,
    setTaskDraft, dependencies, setDependencyPage, taskOptions, taskOptionSearch,
    setTaskOptionSearch, predecessorTaskId, setPredecessorTaskId, comments, setCommentPage,
    commentBody, setCommentBody, commentTargetTaskId, setCommentTargetTaskId, taskAssignments,
    setAssignmentPage, taskMemberId, setTaskMemberId, taskMemberRole, setTaskMemberRole,
    customerSearch, setCustomerSearch, employeeSearch, setEmployeeSearch, employeeOptions,
    customerOptions, selectEmployee, selectCustomer, newName, setNewName, newCustomerId,
    setNewCustomerId, newManagerId, setNewManagerId, editName, setEditName, editDescription,
    setEditDescription, editCustomerId, setEditCustomerId, memberId, setMemberId, memberRole,
    setMemberRole, reason, setReason, loading, error, } = data;
  const {
    create, assign, update, unassign, transition, transitions, phaseTransitions,
    createPhase, updatePhase, changePhase, createTask, updateTask, assignTaskMember,
    unassignTaskMember, taskTransitions, changeTask, addDependency, removeDependency,
    changeFollowing, addComment,
  } = createGeneralProjectActions({ ...data, notify });

  return <div className="page-content">
    <PageHeader kicker={t("nav.generalProjects")} title={t("generalProjects.title")} description={t("generalProjects.description")} />
    {conflict && <div role="alert">{conflict}<Button disabled={working} onClick={() => void refreshConflict()}>{t("common.retry")}</Button></div>}
    {canManage && <section className="card">
      <h2>{t("generalProjects.new")}</h2>
      <form onSubmit={create} className="form-grid">
        <label>{t("generalProjects.name")}<input required maxLength={200} value={newName} onChange={event => setNewName(event.target.value)} /></label>
        {canReadCustomers && <label>{t("common.search")} — {t("generalProjects.customer")}<input type="search" maxLength={200} value={customerSearch} onChange={event => setCustomerSearch(event.target.value)} /></label>}
        <label>{t("generalProjects.customer")}<select disabled={!canReadCustomers} value={newCustomerId} onChange={event => selectCustomer(event.target.value, setNewCustomerId)}><option value="">—</option>{customerOptions.map(customer => <option key={customer.id} value={customer.id}>{customer.code} · {customer.nameAr}</option>)}</select></label>
        <label>{t("common.search")} — {t("generalProjects.manager")}<input type="search" maxLength={200} value={employeeSearch} onChange={event => setEmployeeSearch(event.target.value)} /></label>
        <label>{t("generalProjects.manager")}<select required value={newManagerId} onChange={event => selectEmployee(event.target.value, setNewManagerId)}><option value="">—</option>{employeeOptions.map(employee => <option key={employee.id} value={employee.id}>{employee.employeeNumber} · {employee.nameAr}</option>)}</select></label>
        <Button type="submit" disabled={working || !newManagerId}>{t("generalProjects.create")}</Button>
      </form>
    </section>}
    <section className="card">
      <div className="form-grid">
        <input aria-label={t("common.search")} value={search} onChange={event => { setPage(1); setSearch(event.target.value); }} />
        <select aria-label={t("generalProjects.title")} value={status} onChange={event => { setPage(1); setStatus(event.target.value as Status | ""); }}>
          <option value="">—</option>{(["DRAFT", "ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"] as const).map(value => <option key={value} value={value}>{t(`generalProjects.status.${value}`)}</option>)}
        </select>
        <select aria-label={t("generalProjects.scope")} value={scope}
          onChange={event => { setPage(1); setScope(event.target.value as typeof scope); }}>
          {(["ALL", "MINE", "FOLLOWING"] as const).map(value => <option key={value} value={value}>
            {t(`generalProjects.scope.${value}`)}</option>)}
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
      {loading ? <Spinner /> : projects.length === 0 ? <EmptyState title={t("generalProjects.empty")} description={t("generalProjects.description")} /> : <TableRegion>
        <table className="data-table"><thead><tr><th>{t("generalProjects.name")}</th><th>{t("generalProjects.customer")}</th><th>{t("generalProjects.role")}</th></tr></thead><tbody>
          {projects.map(project => <tr key={project.id}><td><Button variant="ghost" onClick={() => setSelectedId(project.id)}>{project.code} · {project.nameAr}</Button></td><td>{project.customer?.nameAr ?? "—"}</td><td>{t(`generalProjects.status.${project.status}`)}</td></tr>)}
        </tbody></table>
      </TableRegion>}
      <Pagination page={meta.page} totalPages={meta.totalPages} total={meta.total} onChange={setPage} />
    </section>
    {detail && detail.project.id === selectedId && <section className="card">
      <h2>{detail.project.code} · {detail.project.nameAr}</h2>
      <p>{t(`generalProjects.status.${detail.project.status}`)} · {detail.project.description ?? ""}</p>
      {canFollow && <Button variant="secondary" disabled={working || !detail.isFollowing &&
        (detail.project.status === "COMPLETED" || detail.project.status === "CANCELLED")}
        onClick={changeFollowing}>{detail.isFollowing ? t("generalProjects.unfollow") : t("generalProjects.follow")}</Button>}
      {canManage && transitions[detail.project.status].length > 0 && <form onSubmit={update} className="form-grid">
        <label>{t("generalProjects.name")}<input required maxLength={200} value={editName} onChange={event => setEditName(event.target.value)} /></label>
        <label>{t("generalProjects.description")}<textarea maxLength={1000} value={editDescription} onChange={event => setEditDescription(event.target.value)} /></label>
        {canReadCustomers && <label>{t("common.search")} — {t("generalProjects.customer")}<input type="search" maxLength={200} value={customerSearch} onChange={event => setCustomerSearch(event.target.value)} /></label>}
        <label>{t("generalProjects.customer")}<select disabled={!canReadCustomers} value={editCustomerId} onChange={event => selectCustomer(event.target.value, setEditCustomerId)}><option value="">—</option>{detail.project.customer && !customerOptions.some(customer => customer.id === detail.project.customer!.id) && <option value={detail.project.customer.id}>{detail.project.customer.code} · {detail.project.customer.nameAr}</option>}{customerOptions.map(customer => <option key={customer.id} value={customer.id}>{customer.code} · {customer.nameAr}</option>)}</select></label>
        <Button type="submit" disabled={working || !editName.trim()}>{t("common.save")}</Button>
      </form>}
      {canManage && transitions[detail.project.status].length > 0 && <div>
        <label>{t("generalProjects.reason")}<input value={reason} maxLength={500} onChange={event => setReason(event.target.value)} /></label>
        {transitions[detail.project.status].map(next => <Button key={next} variant="secondary" disabled={working} onClick={() => transition(next)}>{t(`generalProjects.status.${next}`)}</Button>)}
      </div>}
      <h3>{t("generalProjects.member")}</h3>
      {detail.members.map(member => <div key={member.id}>
        {member.employee.employeeNumber} · {member.employee.nameAr} · {t(`generalProjects.role.${member.role}`)}{!member.isActive && " · —"}
        {canManage && member.isActive && transitions[detail.project.status].length > 0 && <Button variant="ghost" disabled={working || reason.trim().length < 10} onClick={() => unassign(member)}>{t("generalProjects.unassign")}</Button>}
      </div>)}
      {canManage && transitions[detail.project.status].length > 0 && <form onSubmit={assign} className="form-grid">
        <label>{t("common.search")} — {t("generalProjects.member")}<input type="search" maxLength={200} value={employeeSearch} onChange={event => setEmployeeSearch(event.target.value)} /></label>
        <label>{t("generalProjects.member")}<select value={memberId} onChange={event => selectEmployee(event.target.value, setMemberId)}><option value="">—</option>{employeeOptions.map(employee => <option key={employee.id} value={employee.id}>{employee.employeeNumber} · {employee.nameAr}</option>)}</select></label>
        <label>{t("generalProjects.role")}<select value={memberRole} onChange={event => setMemberRole(event.target.value as Role)}><option value="MANAGER">{t("generalProjects.role.MANAGER")}</option><option value="CONTRIBUTOR">{t("generalProjects.role.CONTRIBUTOR")}</option></select></label>
        <Button type="submit" disabled={working || !memberId}>{t("generalProjects.assign")}</Button>
      </form>}
      <h3>{t("generalProjects.comments")}</h3>
      {comments?.projectId === selectedId && comments.data.length === 0 &&
        <p>{t("generalProjects.noComments")}</p>}
      {comments?.projectId === selectedId && comments.data.map(comment => <div key={comment.id}>
        <p>{comment.authorName}{comment.taskTitle ? ` · ${comment.taskTitle}` : ""}
          {` · ${formatDateTime(comment.createdAt)}`}</p>
        <p>{comment.body}</p>
      </div>)}
      {comments?.projectId === selectedId && <Pagination page={comments.meta.page}
        totalPages={comments.meta.totalPages} total={comments.meta.total} onChange={setCommentPage} />}
      {canComment && detail.project.status !== "COMPLETED" && detail.project.status !== "CANCELLED" &&
        <form onSubmit={addComment} className="form-grid">
          <label>{t("generalProjects.commentTarget")}
            <select value={commentTargetTaskId} onChange={event => setCommentTargetTaskId(event.target.value)}>
              <option value="">{t("generalProjects.projectTarget")}</option>
              {selectedTaskId && tasks?.data.find(task => task.id === selectedTaskId &&
                task.status !== "COMPLETED" && task.status !== "CANCELLED") &&
                <option value={selectedTaskId}>{tasks.data.find(task => task.id === selectedTaskId)?.title}</option>}
            </select></label>
          <label>{t("generalProjects.commentBody")}<textarea maxLength={2000} required value={commentBody}
            onChange={event => setCommentBody(event.target.value)} /></label>
          <Button type="submit" disabled={working || !commentBody.trim()}>{t("generalProjects.addComment")}</Button>
        </form>}
      <h3>{t("generalProjects.phases")}</h3>
      {phases?.projectId === selectedId && phases.data.length === 0 && <p>{t("generalProjects.noPhases")}</p>}
      {phases?.projectId === selectedId && phases.data.map(phase => <div key={phase.id}>
        <Button variant="ghost" onClick={() => setSelectedPhaseId(phase.id)}>
          {phase.sequence}. {phase.title} · {t(`generalProjects.phaseStatus.${phase.status}`)}
        </Button>
        {canManage && detail.project.status === "ACTIVE" && phaseTransitions[phase.status].map(next =>
          <Button key={next} variant="secondary" disabled={working || (next === "CANCELLED" && reason.trim().length < 10)}
            onClick={() => changePhase(phase, next)}>{t(`generalProjects.phaseStatus.${next}`)}</Button>)}
      </div>)}
      {phases?.projectId === selectedId && <Pagination page={phases.meta.page} totalPages={phases.meta.totalPages} total={phases.meta.total} onChange={setPhasePage} />}
      {canManage && phases?.projectId === selectedId && detail.project.status !== "COMPLETED" && detail.project.status !== "CANCELLED" &&
        <form onSubmit={createPhase} className="form-grid">
          <label>{t("generalProjects.phaseTitle")}<input required maxLength={200} value={newPhaseTitle}
            onChange={event => setNewPhaseTitle(event.target.value)} /></label>
          <Button type="submit" disabled={working || !newPhaseTitle.trim()}>{t("generalProjects.addPhase")}</Button>
        </form>}
      {selectedPhaseId && phases?.projectId === selectedId && phases.data.some(phase => phase.id === selectedPhaseId) && <div>
        {canManage && detail.project.status !== "COMPLETED" && detail.project.status !== "CANCELLED" &&
          phases.data.some(phase => phase.id === selectedPhaseId && phase.status !== "COMPLETED" && phase.status !== "CANCELLED") &&
          <form onSubmit={updatePhase} className="form-grid">
            <h3>{t("generalProjects.editPhase")}</h3>
            <label>{t("generalProjects.phaseTitle")}<input required maxLength={200} value={phaseDraft.title}
              onChange={event => setPhaseDraft(current => ({ ...current, title: event.target.value }))} /></label>
            <label>{t("generalProjects.phaseDescription")}<textarea maxLength={1000} value={phaseDraft.description}
              onChange={event => setPhaseDraft(current => ({ ...current, description: event.target.value }))} /></label>
            <label>{t("generalProjects.plannedStart")}<input type="date" value={phaseDraft.plannedStartDate}
              onChange={event => setPhaseDraft(current => ({ ...current, plannedStartDate: event.target.value }))} /></label>
            <label>{t("generalProjects.targetEnd")}<input type="date" value={phaseDraft.targetEndDate}
              onChange={event => setPhaseDraft(current => ({ ...current, targetEndDate: event.target.value }))} /></label>
            <Button type="submit" disabled={working || !phaseDraft.title.trim()}>{t("common.save")}</Button>
          </form>}
        <h3>{t("generalProjects.tasks")}</h3>
        {!canManage && canProgress && selectedTaskId && <label>{t("generalProjects.reason")}
          <input value={reason} maxLength={500} onChange={event => setReason(event.target.value)} /></label>}
        {tasks?.projectId === selectedId && tasks.phaseId === selectedPhaseId && tasks.data.length === 0 &&
          <p>{t("generalProjects.noTasks")}</p>}
        {tasks?.projectId === selectedId && tasks.phaseId === selectedPhaseId && tasks.data.map(task =>
          <div key={task.id}>
            <Button variant="ghost" onClick={() => setSelectedTaskId(task.id)}>
              {task.sequence}. {task.title} · {t(`generalProjects.taskStatus.${task.status}`)}
              {task.dependencyBlocked && ` · ${t("generalProjects.dependencyBlocked")}`}
            </Button>
            {(canManage || canProgress && task.canProgress) && task.id === selectedTaskId && detail.project.status === "ACTIVE" &&
              taskTransitions[task.status].filter(next => canManage || next !== "CANCELLED").map(next => {
              const needsReason = next === "BLOCKED" || next === "CANCELLED" || task.status === "BLOCKED" && next === "TODO";
              const phaseReady = phases.data.find(phase => phase.id === selectedPhaseId)?.status === "IN_PROGRESS";
              return <Button key={next} variant="secondary"
                disabled={working || needsReason && reason.trim().length < 10 ||
                  next === "IN_PROGRESS" && (!phaseReady || task.dependencyBlocked)}
                onClick={() => changeTask(task, next)}>{t(`generalProjects.taskStatus.${next}`)}</Button>;
            })}
          </div>)}
        {tasks?.projectId === selectedId && tasks.phaseId === selectedPhaseId &&
          <Pagination page={tasks.meta.page} totalPages={tasks.meta.totalPages} total={tasks.meta.total} onChange={setTaskPage} />}
        {canManage && detail.project.status !== "COMPLETED" && detail.project.status !== "CANCELLED" &&
          phases.data.find(phase => phase.id === selectedPhaseId)?.status !== "COMPLETED" &&
          phases.data.find(phase => phase.id === selectedPhaseId)?.status !== "CANCELLED" &&
          <form onSubmit={createTask} className="form-grid">
            <label>{t("generalProjects.taskTitle")}<input required maxLength={200} value={newTaskTitle}
              onChange={event => setNewTaskTitle(event.target.value)} /></label>
            <Button type="submit" disabled={working || !newTaskTitle.trim()}>{t("generalProjects.addTask")}</Button>
          </form>}
      </div>}
      {selectedTaskId && tasks?.projectId === selectedId && tasks.data.some(task => task.id === selectedTaskId) && <div>
        {canManage && detail.project.status !== "COMPLETED" && detail.project.status !== "CANCELLED" &&
          tasks.data.some(task => task.id === selectedTaskId && task.status !== "COMPLETED" && task.status !== "CANCELLED") &&
          phases?.data.some(phase => phase.id === selectedPhaseId && phase.status !== "COMPLETED" && phase.status !== "CANCELLED") &&
          <form onSubmit={updateTask} className="form-grid">
            <h3>{t("generalProjects.editTask")}</h3>
            <label>{t("generalProjects.taskTitle")}<input required maxLength={200} value={taskDraft.title}
              onChange={event => setTaskDraft(current => ({ ...current, title: event.target.value }))} /></label>
            <label>{t("generalProjects.taskDescription")}<textarea maxLength={1000} value={taskDraft.description}
              onChange={event => setTaskDraft(current => ({ ...current, description: event.target.value }))} /></label>
            <label>{t("generalProjects.priority")}<select value={taskDraft.priority}
              onChange={event => setTaskDraft(current => ({ ...current, priority: event.target.value as Priority }))}>
              {(["LOW", "NORMAL", "HIGH", "URGENT"] as const).map(value =>
                <option key={value} value={value}>{t(`generalProjects.priority.${value}`)}</option>)}
            </select></label>
            <label>{t("generalProjects.plannedStart")}<input type="date" value={taskDraft.plannedStartDate}
              onChange={event => setTaskDraft(current => ({ ...current, plannedStartDate: event.target.value }))} /></label>
            <label>{t("generalProjects.dueDate")}<input type="date" value={taskDraft.dueDate}
              onChange={event => setTaskDraft(current => ({ ...current, dueDate: event.target.value }))} /></label>
            <Button type="submit" disabled={working || !taskDraft.title.trim()}>{t("common.save")}</Button>
          </form>}
        <h3>{t("generalProjects.dependencies")}</h3>
        {dependencies?.projectId === selectedId && dependencies.data.filter(link =>
          link.successorTaskId === selectedTaskId || link.predecessorTaskId === selectedTaskId).map(link =>
          <div key={link.id}>{link.predecessorTitle} → {link.successorTitle}
            {!link.isActive && ` · ${t("generalProjects.dependencyRemoved")}`}
            {canManage && link.isActive && <Button variant="ghost" disabled={working || reason.trim().length < 10}
              onClick={() => removeDependency(link)}>{t("generalProjects.removeDependency")}</Button>}
          </div>)}
        {dependencies?.projectId === selectedId && <Pagination page={dependencies.meta.page}
          totalPages={dependencies.meta.totalPages} total={dependencies.meta.total} onChange={setDependencyPage} />}
        {canManage && dependencies?.projectId === selectedId && detail.project.status !== "COMPLETED" &&
          detail.project.status !== "CANCELLED" && tasks.data.find(task => task.id === selectedTaskId)?.status !== "COMPLETED" &&
          tasks.data.find(task => task.id === selectedTaskId)?.status !== "CANCELLED" &&
          <form onSubmit={addDependency} className="form-grid">
            <label>{t("common.search")} — {t("generalProjects.predecessor")}
              <input type="search" maxLength={200} value={taskOptionSearch}
                onChange={event => { setTaskOptionSearch(event.target.value); setPredecessorTaskId(""); }} /></label>
            <label>{t("generalProjects.predecessor")}
              <select value={predecessorTaskId} onChange={event => setPredecessorTaskId(event.target.value)}>
                <option value="">—</option>{taskOptions.filter(option => option.id !== selectedTaskId &&
                  option.status !== "COMPLETED" && option.status !== "CANCELLED")
                  .map(option => <option key={option.id} value={option.id}>
                    {option.phaseSequence}.{option.sequence} · {option.phaseTitle} · {option.title}</option>)}
              </select></label>
            <Button type="submit" disabled={working || !predecessorTaskId || predecessorTaskId === selectedTaskId}>
              {t("generalProjects.addDependency")}</Button>
          </form>}
        <h3>{t("generalProjects.taskAssignments")}</h3>
        {taskAssignments?.projectId === selectedId && taskAssignments.taskId === selectedTaskId && taskAssignments.data.map(assignment =>
          <div key={assignment.id}>{detail.members.find(member => member.id === assignment.memberId)?.employee.nameAr ?? assignment.memberId}
            {" · "}{t(`generalProjects.taskRole.${assignment.role}`)}{assignment.isActive ? "" : " · —"}
            {canManage && assignment.isActive && tasks.data.find(task => task.id === selectedTaskId)?.status !== "COMPLETED" &&
              tasks.data.find(task => task.id === selectedTaskId)?.status !== "CANCELLED" &&
              <Button variant="ghost" disabled={working || reason.trim().length < 10}
                onClick={() => unassignTaskMember(assignment)}>{t("generalProjects.unassign")}</Button>}
          </div>)}
        {taskAssignments?.projectId === selectedId && taskAssignments.taskId === selectedTaskId &&
          <Pagination page={taskAssignments.meta.page} totalPages={taskAssignments.meta.totalPages}
            total={taskAssignments.meta.total} onChange={setAssignmentPage} />}
        {canManage && detail.project.status !== "COMPLETED" && detail.project.status !== "CANCELLED" &&
          tasks.data.find(task => task.id === selectedTaskId)?.status !== "COMPLETED" &&
          tasks.data.find(task => task.id === selectedTaskId)?.status !== "CANCELLED" &&
          <form onSubmit={assignTaskMember} className="form-grid">
            <label>{t("generalProjects.member")}<select value={taskMemberId} onChange={event => setTaskMemberId(event.target.value)}>
              <option value="">—</option>{detail.members.filter(member => member.isActive && member.employee.status === "ACTIVE")
                .map(member => <option key={member.id} value={member.id}>{member.employee.employeeNumber} · {member.employee.nameAr}</option>)}
            </select></label>
            <label>{t("generalProjects.role")}<select value={taskMemberRole}
              onChange={event => setTaskMemberRole(event.target.value as TaskAssignment["role"])}>
              <option value="RESPONSIBLE">{t("generalProjects.taskRole.RESPONSIBLE")}</option>
              <option value="CONTRIBUTOR">{t("generalProjects.taskRole.CONTRIBUTOR")}</option>
            </select></label>
            <Button type="submit" disabled={working || !taskMemberId}>{t("generalProjects.assignToTask")}</Button>
          </form>}
      </div>}
    </section>}
  </div>;
}
