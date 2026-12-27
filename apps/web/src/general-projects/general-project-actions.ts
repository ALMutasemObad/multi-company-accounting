import type { FormEvent } from "react";
import {
  projectIdempotencyKey,
  type Member, type Notice, type Phase, type PhaseStatus, type Project, type Status,
  type Task, type TaskAssignment, type TaskDependency, type TaskStatus,
} from "./general-projects-shared";
import type { GeneralProjectsData } from "./use-general-projects-data";

type GeneralProjectActionDeps = Pick<GeneralProjectsData, "api" | "execute" | "load" |
  "setWorking" | "t" | "canManage" | "canProgress" | "canFollow" | "canComment" |
  "canReadCustomers" | "detail" | "phases" | "tasks" | "taskAssignments" | "dependencies" |
  "selectedPhaseId" | "selectedTaskId" | "reason" | "newName" | "setNewName" | "newCustomerId" |
  "setNewCustomerId" | "newManagerId" | "memberId" | "memberRole" | "editName" | "editDescription" |
  "editCustomerId" | "newPhaseTitle" | "setNewPhaseTitle" | "phaseDraft" | "newTaskTitle" |
  "setNewTaskTitle" | "taskDraft" | "taskMemberId" | "taskMemberRole" | "predecessorTaskId" |
  "setPredecessorTaskId" | "commentBody" | "setCommentBody" | "commentTargetTaskId" |
  "setCommentTargetTaskId" | "setSelectedId"> & { notify: Notice };

export function createGeneralProjectActions(deps: GeneralProjectActionDeps) {
  const { api, execute, load, setWorking, t, canManage, canProgress, canFollow, canComment,
    canReadCustomers, detail, phases, tasks, taskAssignments, dependencies, selectedPhaseId,
    selectedTaskId, reason, newName, setNewName, newCustomerId, setNewCustomerId, newManagerId,
    memberId, memberRole, editName, editDescription, editCustomerId, newPhaseTitle,
    setNewPhaseTitle, phaseDraft, newTaskTitle, setNewTaskTitle, taskDraft, taskMemberId,
    taskMemberRole, predecessorTaskId, setPredecessorTaskId, commentBody, setCommentBody,
    commentTargetTaskId, setCommentTargetTaskId, setSelectedId, notify, } = deps;

  const create = (event: FormEvent) => {
    event.preventDefault();
    if (!newName.trim() || !newManagerId) return;
    void (async () => {
      setWorking(true);
      try {
        const result = await api<{ project: Project }>("/general-projects", { method: "POST", idempotencyKey: projectIdempotencyKey("create", newManagerId),
          body: JSON.stringify({ nameAr: newName.trim(), managerEmployeeId: newManagerId,
            ...(canReadCustomers && newCustomerId ? { customerId: newCustomerId } : {}) }) });
        setNewName(""); setNewCustomerId("");
        await load();
        setSelectedId(result.project.id);
        notify(t("generalProjects.saved"));
      } catch (cause) { notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error"); }
      finally { setWorking(false); }
    })();
  };
  const assign = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !memberId) return;
    void execute(() => api(`/general-projects/${detail.project.id}/members`, { method: "POST", idempotencyKey: projectIdempotencyKey("assign", detail.project.id),
      body: JSON.stringify({ version: detail.project.version, employeeId: memberId, role: memberRole }) }), t("generalProjects.memberSaved"));
  };
  const update = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !editName.trim()) return;
    void execute(() => api(`/general-projects/${detail.project.id}`, { method: "PATCH", idempotencyKey: projectIdempotencyKey("update", detail.project.id),
      body: JSON.stringify({ version: detail.project.version, nameAr: editName.trim(), description: editDescription.trim() || null,
        ...(canReadCustomers && editCustomerId !== (detail.project.customer?.id ?? "") ? { customerId: editCustomerId || null } : {}) }) }), t("generalProjects.saved"));
  };
  const unassign = (member: Member) => {
    if (!detail || reason.trim().length < 10) return;
    void execute(() => api(`/general-projects/${detail.project.id}/members/${member.id}/unassign`, { method: "POST", idempotencyKey: projectIdempotencyKey("unassign", member.id),
      body: JSON.stringify({ version: detail.project.version, reason: reason.trim() }) }), t("generalProjects.memberSaved"));
  };
  const transition = (next: Status) => {
    if (!detail) return;
    if ((next === "CANCELLED" || next === "ON_HOLD" || detail.project.status === "ON_HOLD") && reason.trim().length < 10) return;
    void execute(() => api(`/general-projects/${detail.project.id}/transition`, { method: "POST", idempotencyKey: projectIdempotencyKey("transition", detail.project.id),
      body: JSON.stringify({ version: detail.project.version, status: next, ...(reason.trim() ? { reason: reason.trim() } : {}) }) }), t("generalProjects.updated"));
  };
  const transitions: Record<Status, Status[]> = { DRAFT: ["ACTIVE", "CANCELLED"], ACTIVE: ["ON_HOLD", "COMPLETED", "CANCELLED"],
    ON_HOLD: ["ACTIVE", "CANCELLED"], COMPLETED: [], CANCELLED: [] };
  const phaseTransitions: Record<PhaseStatus, PhaseStatus[]> = { PLANNED: ["IN_PROGRESS", "CANCELLED"],
    IN_PROGRESS: ["COMPLETED", "CANCELLED"], COMPLETED: [], CANCELLED: [] };
  const createPhase = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !phases || phases.projectId !== detail.project.id || !newPhaseTitle.trim()) return;
    void execute(async () => {
      await api(`/general-projects/${detail.project.id}/phases`, { method: "POST",
        idempotencyKey: projectIdempotencyKey("phase-create", detail.project.id),
        body: JSON.stringify({ expectedPlanVersion: phases.planVersion, title: newPhaseTitle.trim() }) });
      setNewPhaseTitle("");
    }, t("generalProjects.phaseSaved"));
  };
  const updatePhase = (event: FormEvent) => {
    event.preventDefault();
    const phase = phases?.data.find(row => row.id === selectedPhaseId);
    if (!detail || !phases || phases.projectId !== detail.project.id || !phase || !phaseDraft.title.trim()) return;
    void execute(() => api(`/general-projects/${detail.project.id}/phases/${phase.id}`, { method: "PATCH",
      idempotencyKey: projectIdempotencyKey("phase-update", phase.id),
      body: JSON.stringify({ expectedPlanVersion: phases.planVersion, expectedVersion: phase.version,
        title: phaseDraft.title.trim(), description: phaseDraft.description.trim() || null,
        plannedStartDate: phaseDraft.plannedStartDate || null, targetEndDate: phaseDraft.targetEndDate || null }) }),
    t("generalProjects.phaseSaved"));
  };
  const changePhase = (phase: Phase, to: PhaseStatus) => {
    if (!detail || !phases || phases.projectId !== detail.project.id || (to === "CANCELLED" && reason.trim().length < 10)) return;
    void execute(() => api(`/general-projects/${detail.project.id}/phases/${phase.id}/transition`, { method: "POST",
      idempotencyKey: projectIdempotencyKey("phase-transition", phase.id),
      body: JSON.stringify({ expectedPlanVersion: phases.planVersion, expectedVersion: phase.version, to,
        ...(to === "CANCELLED" ? { reason: reason.trim() } : {}) }) }), t("generalProjects.phaseSaved"));
  };
  const createTask = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !phases || phases.projectId !== detail.project.id || !selectedPhaseId || !newTaskTitle.trim()) return;
    void execute(async () => {
      await api(`/general-projects/${detail.project.id}/phases/${selectedPhaseId}/tasks`, { method: "POST",
        idempotencyKey: projectIdempotencyKey("task-create", selectedPhaseId),
        body: JSON.stringify({ expectedPlanVersion: phases.planVersion, title: newTaskTitle.trim() }) });
      setNewTaskTitle("");
    }, t("generalProjects.taskSaved"));
  };
  const updateTask = (event: FormEvent) => {
    event.preventDefault();
    const task = tasks?.data.find(row => row.id === selectedTaskId);
    if (!detail || !tasks || tasks.projectId !== detail.project.id || !task || !taskDraft.title.trim()) return;
    void execute(() => api(`/general-projects/${detail.project.id}/tasks/${task.id}`, { method: "PATCH",
      idempotencyKey: projectIdempotencyKey("task-update", task.id),
      body: JSON.stringify({ expectedPlanVersion: tasks.planVersion, expectedVersion: task.version,
        title: taskDraft.title.trim(), description: taskDraft.description.trim() || null,
        priority: taskDraft.priority, plannedStartDate: taskDraft.plannedStartDate || null,
        dueDate: taskDraft.dueDate || null }) }), t("generalProjects.taskSaved"));
  };
  const assignTaskMember = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !tasks || tasks.projectId !== detail.project.id || !selectedTaskId || !taskMemberId) return;
    void execute(() => api(`/general-projects/${detail.project.id}/tasks/${selectedTaskId}/assignments`, { method: "POST",
      idempotencyKey: projectIdempotencyKey("task-assign", selectedTaskId),
      body: JSON.stringify({ expectedPlanVersion: tasks.planVersion, memberId: taskMemberId, role: taskMemberRole }) }),
    t("generalProjects.taskSaved"));
  };
  const unassignTaskMember = (assignment: TaskAssignment) => {
    if (!detail || !taskAssignments || taskAssignments.projectId !== detail.project.id ||
      taskAssignments.taskId !== selectedTaskId || reason.trim().length < 10) return;
    void execute(() => api(`/general-projects/${detail.project.id}/tasks/${selectedTaskId}/assignments/${assignment.id}/unassign`, {
      method: "POST", idempotencyKey: projectIdempotencyKey("task-unassign", assignment.id),
      body: JSON.stringify({ expectedPlanVersion: taskAssignments.planVersion,
        expectedVersion: assignment.version, reason: reason.trim() }) }), t("generalProjects.taskSaved"));
  };
  const taskTransitions: Record<TaskStatus, TaskStatus[]> = { TODO: ["IN_PROGRESS", "BLOCKED", "CANCELLED"],
    IN_PROGRESS: ["BLOCKED", "COMPLETED", "CANCELLED"], BLOCKED: ["TODO", "CANCELLED"], COMPLETED: [], CANCELLED: [] };
  const changeTask = (task: Task, to: TaskStatus) => {
    if (!detail || !tasks || tasks.projectId !== detail.project.id) return;
    if (!canManage && !(canProgress && task.canProgress && to !== "CANCELLED")) return;
    const needsReason = to === "BLOCKED" || to === "CANCELLED" || (task.status === "BLOCKED" && to === "TODO");
    if (needsReason && reason.trim().length < 10) return;
    const action = canManage ? "transition" : "progress";
    void execute(() => api(`/general-projects/${detail.project.id}/tasks/${task.id}/${action}`, { method: "POST",
      idempotencyKey: projectIdempotencyKey("task-transition", task.id),
      body: JSON.stringify({ expectedPlanVersion: tasks.planVersion, expectedVersion: task.version, to,
        ...(needsReason ? { reason: reason.trim() } : {}) }) }), t("generalProjects.taskSaved"));
  };
  const addDependency = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !dependencies || dependencies.projectId !== detail.project.id ||
      !selectedTaskId || !predecessorTaskId || predecessorTaskId === selectedTaskId) return;
    void execute(async () => {
      await api(`/general-projects/${detail.project.id}/task-dependencies`, { method: "POST",
        idempotencyKey: projectIdempotencyKey("dependency-add", selectedTaskId),
        body: JSON.stringify({ expectedPlanVersion: dependencies.planVersion,
          predecessorTaskId, successorTaskId: selectedTaskId }) });
      setPredecessorTaskId("");
    }, t("generalProjects.dependencySaved"));
  };
  const removeDependency = (dependency: TaskDependency) => {
    if (!detail || !dependencies || dependencies.projectId !== detail.project.id || reason.trim().length < 10) return;
    void execute(() => api(`/general-projects/${detail.project.id}/task-dependencies/${dependency.id}/remove`, {
      method: "POST", idempotencyKey: projectIdempotencyKey("dependency-remove", dependency.id),
      body: JSON.stringify({ expectedPlanVersion: dependencies.planVersion,
        expectedVersion: dependency.version, reason: reason.trim() }) }), t("generalProjects.dependencySaved"));
  };
  const changeFollowing = () => {
    if (!detail || !canFollow || (!detail.isFollowing &&
      (detail.project.status === "COMPLETED" || detail.project.status === "CANCELLED"))) return;
    const action = detail.isFollowing ? "unfollow" : "follow";
    void execute(() => api(`/general-projects/${detail.project.id}/${action}`, { method: "POST",
      idempotencyKey: projectIdempotencyKey(action, detail.project.id) }),
    t("generalProjects.followSaved"));
  };
  const addComment = (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !canComment || !commentBody.trim()) return;
    void execute(async () => {
      await api(`/general-projects/${detail.project.id}/comments`, { method: "POST",
        idempotencyKey: projectIdempotencyKey("comment", detail.project.id),
        body: JSON.stringify({ body: commentBody.trim(),
          ...(commentTargetTaskId ? { taskId: commentTargetTaskId } : {}) }) });
      setCommentBody(""); setCommentTargetTaskId("");
    }, t("generalProjects.commentSaved"));
  };

  return {
    create, assign, update, unassign, transition, transitions, phaseTransitions,
    createPhase, updatePhase, changePhase, createTask, updateTask, assignTaskMember,
    unassignTaskMember, taskTransitions, changeTask, addDependency, removeDependency,
    changeFollowing, addComment,
  };
}
