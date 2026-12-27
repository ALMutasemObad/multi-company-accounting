import type { FormEvent } from "react";
import { api, idempotencyKey } from "../api";
import type { ProfessionalTimeEntry, ProfessionalTimesheet } from "../types";
import type { Notice } from "./professional-projects-shared";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalTimeActionDeps = Pick<ProfessionalProjectsData,
  "askAction" | "detail" | "loadTime" | "loadTimesheets" | "refreshAll" | "setWorking" | "t">
  & { notify: Notice };

export function createProfessionalTimeActions(deps: ProfessionalTimeActionDeps) {
  const {
    askAction, detail, loadTime, loadTimesheets, notify, refreshAll, setWorking, t,
  } = deps;

  async function createTimesheet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      await api("/professional-timesheets", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-timesheet", crypto.randomUUID()),
        body: JSON.stringify({ periodStart: String(data.get("periodStart") ?? "") }),
      });
      notify(t("professional.timesheetCreated"));
      await loadTimesheets();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.timesheetError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function submitTimesheet(timesheet: ProfessionalTimesheet) {
    const answer = await askAction({
      title: t("peopleAdminAction.submitTimesheet.title"),
      message: t("professional.timesheetSubmitConfirm"),
      confirmLabel: t("peopleAdminAction.submitTimesheet.confirm"),
    });
    if (!answer) return;
    setWorking(true);
    try {
      await api("/approval-requests", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-timesheet-submit", crypto.randomUUID()),
        body: JSON.stringify({
          subjectType: "PROFESSIONAL_TIMESHEET",
          subjectId: timesheet.id,
          subjectVersion: timesheet.version,
        }),
      });
      notify(t("professional.timesheetSubmitted"));
      await Promise.all([loadTimesheets(), loadTime()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.timesheetError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function logTime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      await api("/professional-time-entries", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-time", crypto.randomUUID()),
        body: JSON.stringify({
          projectId: detail.project.id,
          taskId: String(data.get("taskId") ?? "") || null,
          workDate: String(data.get("workDate") ?? ""),
          minutes: Number(data.get("minutes")),
          isBillable: data.get("isBillable") === "on",
          description: String(data.get("description") ?? "").trim(),
        }),
      });
      form.reset();
      notify(t("professional.timeCreated"));
      await refreshAll();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.timeError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function deleteTime(entry: ProfessionalTimeEntry) {
    const answer = await askAction({
      title: t("peopleAdminAction.deleteTime.title"),
      message: t("peopleAdminAction.deleteTime.message"),
      confirmLabel: t("peopleAdminAction.deleteTime.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-time-entries/${entry.id}`, {
        method: "DELETE",
        body: JSON.stringify({ version: entry.version, reason }),
      });
      notify(t("professional.timeDeleted"));
      await refreshAll();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.timeError"), "error");
    } finally {
      setWorking(false);
    }
  }

  return { createTimesheet, submitTimesheet, logTime, deleteTime };
}

export type ProfessionalTimeActions = ReturnType<typeof createProfessionalTimeActions>;
