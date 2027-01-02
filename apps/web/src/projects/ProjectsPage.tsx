import { useState } from "react";
import { GeneralProjectsPage } from "../GeneralProjectsPage";
import { ProfessionalProjectsPage } from "../ProfessionalProjectsPage";
import type { ProjectKind } from "../app-navigation";
import { useAuthorization } from "../authorization-context";
import { useI18n } from "../i18n";
import { Button, Modal, PageHeader } from "../ui";
import { useOnChange } from "../use-on-change";
import { ProjectListSection } from "./ProjectListSection";
import { initialProjectListView, projectRowKey, type ProjectListCursors, type ProjectManagers, type ProjectRow } from "./project-list";

type Notice = (message: string, tone?: "success" | "error") => void;
const managePermissions: Record<ProjectKind, string> = {
  internal: "general_projects.manage",
  client: "professional_projects.manage",
};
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
  const [asking, setAsking] = useState(false);
  // Kept here, not in the list, so that going back from a project finds the list as it was left.
  const [view, setView] = useState(initialProjectListView);
  const [cursors] = useState<ProjectListCursors>(() => new Map());
  const [managers] = useState<ProjectManagers>(() => new Map());
  useOnChange(kind, () => setOpen(null));
  const listedKey = (kind ? [kind] : kinds).join();
  useOnChange(listedKey, () => setView((current) => ({
    ...current, page: 1, scope: "ALL", status: listedKey === "client" && current.status === "DRAFT" ? "" : current.status,
  })));
  const openProject = (row: ProjectRow) => {
    // Its manager may change while it is open.
    managers.delete(projectRowKey(row));
    setOpen({ kind: row.kind, projectId: row.id, creating: false });
  };
  const create = (value: ProjectKind) => { setAsking(false); setOpen({ kind: value, projectId: null, creating: true }); };

  if (open && kinds.includes(open.kind)) return <>
    <div className="row-actions"><Button variant="ghost" onClick={() => setOpen(null)}>{t("projects.back")}</Button></div>
    {open.kind === "internal"
      ? <GeneralProjectsPage notify={notify} projectId={open.projectId} />
      : <ProfessionalProjectsPage notify={notify} projectId={open.projectId} creating={open.creating} />}
  </>;

  const creatable = kinds.filter((value) => permissionSet.has(managePermissions[value]));
  // One possible type needs no question.
  const startNew = () => { if (creatable.length === 1) create(creatable[0]!); else setAsking(true); };
  // ADR-081: a conflict check comes before the matter, so it must open without a project.
  const canSeeConflictChecks = kinds.includes("client") && permissionSet.has("professional_conflict_checks.view");
  return <section className="workspace-page">
    <PageHeader kicker={t("nav.group.projects")} title={t("nav.projects")} description={t("projects.description")} actions={<>
      {canSeeConflictChecks && <Button variant="secondary" onClick={() => setOpen({ kind: "client", projectId: null, creating: false })}>{t("conflictChecks.title")}</Button>}
      {creatable.length > 0 && <Button icon="plus" onClick={startNew}>{t("projects.new")}</Button>}
    </>} />
    <ProjectListSection kinds={kinds} kind={kind} onKindChange={onKindChange}
      onOpen={openProject} view={view} setView={setView} cursors={cursors} managers={managers} />
    {asking && <Modal title={t("projects.newQuestion")} description={t("projects.newQuestionHint")} onClose={() => setAsking(false)}>
      <div className="project-kind-options">{creatable.map((value) => <button key={value} type="button" onClick={() => create(value)}>
        <strong>{t(`projects.new.${value}`)}</strong><small>{t(`projects.new.${value}Hint`)}</small>
      </button>)}</div>
    </Modal>}
  </section>;
}
