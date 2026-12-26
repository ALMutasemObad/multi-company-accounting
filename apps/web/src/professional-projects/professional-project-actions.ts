import type { FormEvent } from "react";
import { api, idempotencyKey } from "../api";
import type {
  ProfessionalProject,
  ProfessionalProjectMember,
  ProfessionalProjectStatus,
} from "../types";
import type { Notice } from "./professional-projects-shared";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalProjectActionDeps = Pick<ProfessionalProjectsData,
  "askAction" | "detail" | "refreshAll" | "setCreateOpen" | "setSelectedId" | "setWorking" | "t">
  & { notify: Notice };

export function createProfessionalProjectActions(deps: ProfessionalProjectActionDeps) {
  const {
    askAction, detail, notify, refreshAll, setCreateOpen, setSelectedId, setWorking, t,
  } = deps;

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      const result = await api<{ project: ProfessionalProject }>("/professional-projects", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-project", crypto.randomUUID()),
        body: JSON.stringify({
          customerId: String(data.get("customerId") ?? ""),
          nameAr: String(data.get("nameAr") ?? "").trim(),
          nameEn: String(data.get("nameEn") ?? "").trim() || null,
          kind: String(data.get("kind") ?? ""),
          billingModel: String(data.get("billingModel") ?? ""),
          startDate: String(data.get("startDate") ?? ""),
          targetEndDate: String(data.get("targetEndDate") ?? "") || null,
          description: String(data.get("description") ?? "").trim() || null,
          // ADR-081: a cleared conflict check opens a legal matter only.
          conflictCheckId: data.get("kind") === "LEGAL_MATTER" ? String(data.get("conflictCheckId") ?? "") || null : null,
          // ADR-089: born behind the ethical wall, never visible company-wide.
          ...(data.get("restricted") === "on" ? { accessMode: "RESTRICTED" } : {}),
        }),
      });
      setCreateOpen(false);
      setSelectedId(result.project.id);
      notify(t("professional.createSuccess"));
      await refreshAll();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.createError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function assignMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      await api(`/professional-projects/${detail.project.id}/members`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-member", crypto.randomUUID()),
        body: JSON.stringify({
          projectVersion: detail.project.version,
          userId: String(data.get("userId") ?? ""),
          role: String(data.get("role") ?? "PROFESSIONAL"),
        }),
      });
      notify(t("professional.memberAssigned"));
      await refreshAll();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.memberError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function unassign(member: ProfessionalProjectMember) {
    if (!detail) return;
    const answer = await askAction({
      title: t("peopleAdminAction.unassign.title", { value1: member.user.displayName }),
      message: t("peopleAdminAction.unassign.message"),
      confirmLabel: t("peopleAdminAction.unassign.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-projects/${detail.project.id}/members/${member.user.id}/unassign`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-unassign", crypto.randomUUID()),
        body: JSON.stringify({ projectVersion: detail.project.version, memberVersion: member.version, reason }),
      });
      notify(t("professional.memberUnassigned"));
      await refreshAll();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.memberError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function transition(next: ProfessionalProjectStatus) {
    if (!detail) return;
    const answer = await askAction({
      title: t("peopleAdminAction.projectStatus.title"),
      message: t("peopleAdminAction.projectStatus.message"),
      confirmLabel: t("peopleAdminAction.projectStatus.confirm"),
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-projects/${detail.project.id}/transition`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-transition", crypto.randomUUID()),
        body: JSON.stringify({ version: detail.project.version, status: next, reason }),
      });
      notify(t("professional.transitionSuccess"));
      await refreshAll();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.transitionError"), "error");
    } finally {
      setWorking(false);
    }
  }

  return { createProject, assignMember, unassign, transition };
}

export type ProfessionalProjectActions = ReturnType<typeof createProfessionalProjectActions>;
