import { useState } from "react";
import { GeneralProjectsPage } from "../GeneralProjectsPage";
import { ProfessionalProjectsPage } from "../ProfessionalProjectsPage";
import type { ProjectKind } from "../app-navigation";
import { useAuthorization } from "../authorization-context";
import { useI18n } from "../i18n";
import { Button, PageHeader } from "../ui";
import { useOnChange } from "../use-on-change";
import { ProjectListSection } from "./ProjectListSection";

type Notice = (message: string, tone?: "success" | "error") => void;
/** What is open inside the workspace. Without a project: the create form, or the conflict checks. */
type OpenProject = { kind: ProjectKind; projectId: string | null; creating: boolean };

/** ADR-182: one list for internal and client projects. `kinds` holds only what the
 * company owns and the user may read, so the other type is neither shown nor requested. */
export function ProjectsPage({ notify, kinds, kind, onKindChange }: {
  notify: Notice;
  kinds: readonly ProjectKind[];
  kind?: ProjectKind;
  onKindChange: (kind: ProjectKind | undefined) => void;
}) {
  const { t } = useI18n();
  const { permissionSet } = useAuthorization();
  const [open, setOpen] = useState<OpenProject | null>(null);
  useOnChange(kind, () => setOpen(null));
  const create = (value: ProjectKind) => setOpen({ kind: value, projectId: null, creating: true });

  if (open && kinds.includes(open.kind)) return <>
    <div className="row-actions"><Button variant="ghost" onClick={() => setOpen(null)}>{t("projects.back")}</Button></div>
    {open.kind === "internal"
      ? <GeneralProjectsPage notify={notify} projectId={open.projectId} />
      : <ProfessionalProjectsPage notify={notify} projectId={open.projectId} creating={open.creating} />}
  </>;

  const canCreateInternal = kinds.includes("internal") && permissionSet.has("general_projects.manage");
  const canCreateClient = kinds.includes("client") && permissionSet.has("professional_projects.manage");
  // ADR-081: a conflict check comes before the matter, so it must open without a project.
  const canSeeConflictChecks = kinds.includes("client") && permissionSet.has("professional_conflict_checks.view");
  return <section className="workspace-page">
    <PageHeader kicker={t("nav.group.projects")} title={t("nav.projects")} description={t("projects.description")} actions={<>
      {canSeeConflictChecks && <Button variant="secondary" onClick={() => setOpen({ kind: "client", projectId: null, creating: false })}>{t("conflictChecks.title")}</Button>}
      {canCreateInternal && <Button icon="plus" onClick={() => create("internal")}>{t("projects.newInternal")}</Button>}
      {canCreateClient && <Button icon="plus" onClick={() => create("client")}>{t("projects.newClient")}</Button>}
    </>} />
    <ProjectListSection kinds={kinds} kind={kind} onKindChange={onKindChange}
      onOpen={(row) => setOpen({ kind: row.kind, projectId: row.id, creating: false })} />
  </section>;
}
