import { type FormEvent, useEffect, useState } from "react";
import { api } from "./api";
import type { ConflictCheck } from "./ConflictChecksPanel";
import { useI18n } from "./i18n";
import { Button, Modal } from "./ui";

export type OpportunityStage = "DISCOVERY" | "PROPOSAL" | "NEGOTIATION" | "WON" | "LOST";
export type OpportunityOutcome = {
  stage: OpportunityStage;
  customerId?: string | null;
  project?: { id: string; code: string } | null;
};
type Body = Record<string, unknown>;

/** ADR-082: which closing actions a user sees on one opportunity card. */
export function opportunityActions(opportunity: OpportunityOutcome, permissions: ReadonlySet<string>) {
  const open = opportunity.stage !== "WON" && opportunity.stage !== "LOST";
  const hasCustomer = Boolean(opportunity.customerId);
  const hasProject = Boolean(opportunity.project);
  return {
    win: open && hasCustomer && permissions.has("crm.manage"),
    needsCustomer: open && !hasCustomer && permissions.has("crm.manage"),
    lose: open && permissions.has("crm.manage"),
    reopen: !open && !hasProject && permissions.has("crm.reopen"),
    openProject: opportunity.stage === "WON" && !hasProject && hasCustomer
      && permissions.has("crm.convert") && permissions.has("professional_projects.manage"),
  };
}

/** The new project's request: the won opportunity's customer, and a conflict check only for a legal matter (ADR-081). */
export function openProjectBody(opportunity: { id: string; customerId: string }, data: FormData): Body {
  const kind = String(data.get("kind") ?? "");
  return {
    customerId: opportunity.customerId,
    nameAr: String(data.get("nameAr") ?? "").trim(),
    kind,
    billingModel: String(data.get("billingModel") ?? ""),
    startDate: String(data.get("startDate") ?? ""),
    targetEndDate: String(data.get("targetEndDate") ?? "") || null,
    conflictCheckId: kind === "LEGAL_MATTER" ? String(data.get("conflictCheckId") ?? "") || null : null,
    opportunityId: opportunity.id,
  };
}

/** Cleared, fresh and unused checks of the opportunity's customer only. */
export function checksForCustomer(checks: ConflictCheck[], customerId: string) {
  return checks.filter((check) => check.customer?.id === customerId);
}

export function LoseForm({ version, busy, onClose, onSubmit }: { version: number; busy: boolean; onClose: () => void; onSubmit: (body: Body) => void }) {
  const { t } = useI18n();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    onSubmit({ version, reason: String(new FormData(event.currentTarget).get("reason") ?? "").trim() });
  };
  return <Modal title={t("crm.loseTitle")} description={t("crm.loseDescription")} onClose={onClose}><form onSubmit={submit}><fieldset className="crm-form" disabled={busy}>
    <label className="full"><span>{t("crm.lostReason")}</span><textarea name="reason" required maxLength={500} autoFocus /></label>
    <div className="modal-actions full"><Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" variant="danger" disabled={busy}>{t("crm.markLost")}</Button></div>
  </fieldset></form></Modal>;
}

export function ReopenForm({ version, busy, onClose, onSubmit }: { version: number; busy: boolean; onClose: () => void; onSubmit: (body: Body) => void }) {
  const { t } = useI18n();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    onSubmit({ version, reason: String(data.get("reason") ?? "").trim(), probabilityBps: Math.round(Number(data.get("probability")) * 100) });
  };
  return <Modal title={t("crm.reopenTitle")} description={t("crm.reopenDescription")} onClose={onClose}><form onSubmit={submit}><fieldset className="crm-form" disabled={busy}>
    <label className="full"><span>{t("crm.reopenReason")}</span><textarea name="reason" required maxLength={500} autoFocus /></label>
    <label><span>{t("crm.probabilityBps")}</span><input name="probability" type="number" min="0" max="100" defaultValue="50" required /></label>
    <div className="modal-actions full"><Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={busy}>{t("crm.reopen")}</Button></div>
  </fieldset></form></Modal>;
}

export function OpenProjectForm({ opportunity, canSeeChecks, busy, onClose, onSubmit }: {
  opportunity: { id: string; title: string; customerId: string };
  canSeeChecks: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Body) => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState("LEGAL_MATTER");
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [checks, setChecks] = useState<ConflictCheck[]>([]);
  useEffect(() => {
    if (!canSeeChecks) return;
    let active = true;
    api<{ data: ConflictCheck[] }>("/professional-conflict-checks?page=1&pageSize=100&available=true")
      .then((page) => { if (active) setChecks(checksForCustomer(page.data, opportunity.customerId)); })
      .catch(() => { if (active) setChecks([]); });
    return () => { active = false; };
  }, [canSeeChecks, opportunity.customerId]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    onSubmit(openProjectBody(opportunity, new FormData(event.currentTarget)));
  };
  return <Modal title={t("crm.openProjectTitle")} description={t("crm.openProjectDescription")} onClose={onClose}><form onSubmit={submit}><fieldset className="crm-form" disabled={busy}>
    <label className="full"><span>{t("professional.nameAr")}</span><input name="nameAr" defaultValue={opportunity.title} required maxLength={200} autoFocus /></label>
    <label><span>{t("professional.kindLabel")}</span><select name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>{(["LEGAL_MATTER", "CONSULTING_ENGAGEMENT", "PROFESSIONAL_PROJECT"] as const).map((value) => <option key={value} value={value}>{t(`professional.kind.${value}`)}</option>)}</select></label>
    <label><span>{t("professional.billingModel")}</span><select name="billingModel" defaultValue="TIME_AND_MATERIALS">{(["TIME_AND_MATERIALS", "FIXED_FEE", "NON_BILLABLE"] as const).map((model) => <option key={model} value={model}>{t(`professional.billing.${model}`)}</option>)}</select></label>
    <label><span>{t("professional.startDate")}</span><input name="startDate" type="date" defaultValue={today} required /></label>
    <label><span>{t("professional.targetEndDate")}</span><input name="targetEndDate" type="date" /></label>
    {kind === "LEGAL_MATTER" && canSeeChecks && <label className="full"><span>{t("conflictChecks.forMatter")}</span><select name="conflictCheckId" defaultValue="">
      <option value="">{t("conflictChecks.noCheck")}</option>
      {checks.map((check) => <option key={check.id} value={check.id}>{check.code} · {check.subject}</option>)}
    </select><small>{t("crm.openProjectChecksHint")}</small></label>}
    <div className="modal-actions full"><Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={busy}>{t("crm.openProject")}</Button></div>
  </fieldset></form></Modal>;
}
