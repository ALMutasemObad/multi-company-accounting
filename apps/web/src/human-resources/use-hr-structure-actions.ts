import type { FormEvent } from "react";
import { api, idempotencyKey } from "../api";
import { localizedReferenceName, type useI18n } from "../i18n";
import type { HrStructureReference } from "../types";
import type { Notice } from "./human-resources-helpers";

type AskAction = (input: {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  reason: { label: string };
}) => Promise<{ reason: string } | null>;

export function useHrStructureActions(input: {
  askAction: AskAction;
  canManageStructure: boolean;
  loadStructure: () => Promise<void>;
  notify: Notice;
  setWorking: (working: boolean) => void;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const { askAction, canManageStructure, loadStructure, notify, setWorking, t } = input;
  async function createStructure(kind: "departments" | "positions", event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManageStructure) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      await api(`/hr/${kind}`, {
        method: "POST",
        idempotencyKey: idempotencyKey(`hr-${kind}`, crypto.randomUUID()),
        body: JSON.stringify({
          nameAr: String(data.get("nameAr") ?? "").trim(),
          nameEn: String(data.get("nameEn") ?? "").trim() || null,
          description: String(data.get("description") ?? "").trim() || null,
        }),
      });
      form.reset();
      notify(t("hr.structureCreated"));
      await loadStructure();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.structureError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function deactivateStructure(kind: "departments" | "positions", reference: HrStructureReference) {
    if (!canManageStructure) return;
    const answer = await askAction({
      title: t("peopleAdminAction.deactivate.title", { value1: localizedReferenceName(reference) }),
      message: t("peopleAdminAction.deactivate.message"),
      confirmLabel: t("peopleAdminAction.deactivate.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/hr/${kind}/${reference.id}`, {
        method: "PATCH",
        body: JSON.stringify({ version: reference.version, isActive: false, reason }),
      });
      notify(t("hr.structureUpdated"));
      await loadStructure();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.structureError"), "error");
    } finally {
      setWorking(false);
    }
  }
  return { createStructure, deactivateStructure };
}
