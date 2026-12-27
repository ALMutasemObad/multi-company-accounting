import type { FormEvent } from "react";
import { api, idempotencyKey } from "../api";
import type { ProfessionalProjectAccessGrant } from "../types";
import type { Notice } from "./professional-projects-shared";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalAccessActionDeps = Pick<ProfessionalProjectsData,
  "access" | "askAction" | "loadAccess" | "loadDetail" | "loadProjects" | "setWorking" | "t">
  & { notify: Notice };

export function createProfessionalAccessActions(deps: ProfessionalAccessActionDeps) {
  const {
    access, askAction, loadAccess, loadDetail, loadProjects, notify, setWorking, t,
  } = deps;

  async function updateAccessMode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!access) return;
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      await api(`/professional-projects/${access.projectId}/access`, {
        method: "PATCH",
        body: JSON.stringify({
          accessVersion: access.accessVersion,
          accessMode: String(data.get("accessMode")),
          reason: String(data.get("reason") ?? ""),
        }),
      });
      notify(t("professional.accessUpdated"));
      await Promise.all([loadAccess(), loadDetail(), loadProjects()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.accessError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function grantProjectAccess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!access) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      await api(`/professional-projects/${access.projectId}/access-grants`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-access-grant", crypto.randomUUID()),
        body: JSON.stringify({
          accessVersion: access.accessVersion,
          userId: String(data.get("userId")),
          reason: String(data.get("reason") ?? ""),
        }),
      });
      form.reset();
      notify(t("professional.accessGranted"));
      await loadAccess();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.accessError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function revokeProjectAccess(grant: ProfessionalProjectAccessGrant) {
    if (!access) return;
    const answer = await askAction({
      title: t("peopleAdminAction.revokeAccess.title"),
      message: t("peopleAdminAction.revokeAccess.message"),
      confirmLabel: t("peopleAdminAction.revokeAccess.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-projects/${access.projectId}/access-grants/${grant.id}/revoke`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-access-revoke", crypto.randomUUID()),
        body: JSON.stringify({ accessVersion: access.accessVersion, grantVersion: grant.version, reason }),
      });
      notify(t("professional.accessRevoked"));
      await Promise.all([loadAccess(), loadProjects(), loadDetail()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.accessError"), "error");
    } finally {
      setWorking(false);
    }
  }

  return { updateAccessMode, grantProjectAccess, revokeProjectAccess };
}

export type ProfessionalAccessActions = ReturnType<typeof createProfessionalAccessActions>;
