import type { FormEvent } from "react";
import { api, idempotencyKey } from "../api";
import type {
  ProfessionalProjectStage,
  ProfessionalProjectStageStatus,
  ProfessionalProjectTask,
  ProfessionalProjectTaskStatus,
} from "../types";
import type { Notice } from "./professional-projects-shared";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalPlanActionDeps = Pick<ProfessionalProjectsData,
  "askAction" | "editingStage" | "editingTask" | "loadPlan" | "plan" | "setEditingStage" |
  "setEditingTask" | "setSelectedPlanStageId" | "setWorking" | "t">
  & { notify: Notice };

export function createProfessionalPlanActions(deps: ProfessionalPlanActionDeps) {
  const {
    askAction, editingStage, editingTask, loadPlan, notify, plan, setEditingStage, setEditingTask,
    setSelectedPlanStageId, setWorking, t,
  } = deps;

  async function updateTimeBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan) return;
    const data = new FormData(event.currentTarget);
    const rawBudget = String(data.get("timeBudgetMinutes") ?? "").trim();
    setWorking(true);
    try {
      await api(`/professional-projects/${plan.projectId}/time-budget`, {
        method: "PATCH",
        body: JSON.stringify({ planningVersion: plan.planningVersion, timeBudgetMinutes: rawBudget ? Number(rawBudget) : null }),
      });
      notify(t("professional.timeBudgetSaved"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function createStage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const optional = (name: string) => String(data.get(name) ?? "").trim() || null;
    setWorking(true);
    try {
      await api(`/professional-projects/${plan.projectId}/stages`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-stage", crypto.randomUUID()),
        body: JSON.stringify({
          planningVersion: plan.planningVersion,
          nameAr: String(data.get("nameAr") ?? ""),
          nameEn: optional("nameEn"),
          description: optional("description"),
          plannedStartDate: optional("plannedStartDate"),
          targetEndDate: optional("targetEndDate"),
        }),
      });
      form.reset();
      notify(t("professional.stageCreated"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const stageId = String(data.get("stageId") ?? "");
    const optional = (name: string) => String(data.get(name) ?? "").trim() || null;
    setWorking(true);
    try {
      await api(`/professional-project-stages/${stageId}/tasks`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-task", crypto.randomUUID()),
        body: JSON.stringify({
          planningVersion: plan.planningVersion,
          titleAr: String(data.get("titleAr") ?? ""),
          titleEn: optional("titleEn"),
          description: optional("description"),
          assigneeUserId: String(data.get("assigneeUserId") ?? ""),
          estimatedMinutes: Number(data.get("estimatedMinutes")),
          plannedStartDate: optional("plannedStartDate"),
          dueDate: optional("dueDate"),
        }),
      });
      form.reset();
      setSelectedPlanStageId(stageId);
      notify(t("professional.taskCreated"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function updateStage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan || !editingStage) return;
    const data = new FormData(event.currentTarget);
    const optional = (name: string) => String(data.get(name) ?? "").trim() || null;
    setWorking(true);
    try {
      await api("/professional-project-stages/" + editingStage.id, {
        method: "PATCH",
        body: JSON.stringify({
          planningVersion: plan.planningVersion,
          version: editingStage.version,
          nameAr: String(data.get("nameAr") ?? ""),
          nameEn: optional("nameEn"),
          description: optional("description"),
          plannedStartDate: optional("plannedStartDate"),
          targetEndDate: optional("targetEndDate"),
        }),
      });
      setEditingStage(null);
      notify(t("professional.stageUpdated"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function updateTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan || !editingTask) return;
    const data = new FormData(event.currentTarget);
    const optional = (name: string) => String(data.get(name) ?? "").trim() || null;
    setWorking(true);
    try {
      await api("/professional-project-tasks/" + editingTask.id, {
        method: "PATCH",
        body: JSON.stringify({
          planningVersion: plan.planningVersion,
          version: editingTask.version,
          titleAr: String(data.get("titleAr") ?? ""),
          titleEn: optional("titleEn"),
          description: optional("description"),
          assigneeUserId: String(data.get("assigneeUserId") ?? ""),
          estimatedMinutes: Number(data.get("estimatedMinutes")),
          plannedStartDate: optional("plannedStartDate"),
          dueDate: optional("dueDate"),
        }),
      });
      setEditingTask(null);
      notify(t("professional.taskUpdated"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function createDependency(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      await api("/professional-project-task-dependencies", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-dependency", crypto.randomUUID()),
        body: JSON.stringify({
          planningVersion: plan.planningVersion,
          predecessorTaskId: String(data.get("predecessorTaskId") ?? ""),
          successorTaskId: String(data.get("successorTaskId") ?? ""),
        }),
      });
      form.reset();
      notify(t("professional.dependencyCreated"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function removeDependency(dependencyId: string, version: number) {
    if (!plan) return;
    const answer = await askAction({
      title: t("peopleAdminAction.planChange.title"),
      message: t("peopleAdminAction.planChange.message"),
      confirmLabel: t("peopleAdminAction.planChange.confirm"),
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-project-task-dependencies/${dependencyId}/remove`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-dependency-remove", crypto.randomUUID()),
        body: JSON.stringify({ planningVersion: plan.planningVersion, version, reason }),
      });
      notify(t("professional.dependencyRemoved"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function transitionStage(stage: ProfessionalProjectStage, status: ProfessionalProjectStageStatus) {
    if (!plan) return;
    const answer = await askAction({
      title: t("peopleAdminAction.planChange.title"),
      message: t("peopleAdminAction.planChange.message"),
      confirmLabel: t("peopleAdminAction.planChange.confirm"),
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-project-stages/${stage.id}/transition`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-stage-transition", crypto.randomUUID()),
        body: JSON.stringify({ planningVersion: plan.planningVersion, version: stage.version, status, reason }),
      });
      notify(t("professional.stageTransitioned"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function transitionTask(task: ProfessionalProjectTask, status: ProfessionalProjectTaskStatus) {
    if (!plan) return;
    const answer = await askAction({
      title: t("peopleAdminAction.planChange.title"),
      message: t("peopleAdminAction.planChange.message"),
      confirmLabel: t("peopleAdminAction.planChange.confirm"),
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-project-tasks/${task.id}/transition`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-task-transition", crypto.randomUUID()),
        body: JSON.stringify({ planningVersion: plan.planningVersion, version: task.version, status, reason }),
      });
      notify(t("professional.taskTransitioned"));
      await loadPlan();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.planError"), "error");
    } finally {
      setWorking(false);
    }
  }

  return { updateTimeBudget, createStage, createTask, updateStage, updateTask, createDependency, removeDependency, transitionStage, transitionTask };
}

export type ProfessionalPlanActions = ReturnType<typeof createProfessionalPlanActions>;
