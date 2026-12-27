import { ConflictChecksPanel } from "../ConflictChecksPanel";
import { localizedReferenceName } from "../i18n";
import type { ProfessionalProjectMemberRole, ProfessionalProjectStatus } from "../types";
import { Button, EmptyState, Pagination, Spinner } from "../ui";
import { noop, type Notice } from "./professional-projects-shared";
import type { ProfessionalProjectActions } from "./professional-project-actions";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalProjectListSectionProps = Pick<ProfessionalProjectsData,
  "canSeeConflictChecks" | "customers" | "detail" | "error" | "formatDuration" | "loadProjects" |
  "loading" | "people" | "projectMeta" | "projectPage" | "projects" | "selectedId" | "setCreateOpen" |
  "setProjectPage" | "setSelectedId" | "setStatus" | "setTimePage" | "status" | "t" | "working">
  & { notify: Notice }
  & Pick<ProfessionalProjectActions, "assignMember" | "transition" | "unassign">;

export function ProfessionalProjectListSection(props: ProfessionalProjectListSectionProps) {
  const {
    canSeeConflictChecks, customers, detail, error, formatDuration, loadProjects, loading, notify, people,
    projectMeta, projectPage, projects, selectedId, setCreateOpen, setProjectPage, setSelectedId, setStatus,
    setTimePage, status, t, working, assignMember, transition, unassign,
  } = props;
  return <>
    <div className="toolbar professional-toolbar">
      <label><span>{t("professional.statusFilter")}</span><select value={status} onChange={(event) => { setStatus(event.target.value as ProfessionalProjectStatus | ""); setProjectPage(1); }}>
        <option value="">{t("professional.status.ALL")}</option>
        {(["ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"] as const).map((value) => <option key={value} value={value}>{t(`professional.status.${value}`)}</option>)}
      </select></label>
    </div>
    {canSeeConflictChecks && <ConflictChecksPanel customers={customers} notify={notify} onChanged={noop} />}
    {error ? <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void loadProjects()}>{t("common.retry")}</Button></div>
      : loading ? <Spinner label={t("professional.loading")} />
      : projects.length === 0 ? <EmptyState title={t("professional.emptyTitle")} description={t("professional.emptyDescription")} action={<Button icon="plus" onClick={() => setCreateOpen(true)}>{t("professional.newProject")}</Button>} />
      : <div className="professional-layout">
        <article className="panel professional-project-list">
          <header><div><h2>{t("professional.projects")}</h2><p>{t("professional.projectsDescription")}</p></div></header>
          <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
            <table className="data-table"><thead><tr><th>{t("professional.project")}</th><th>{t("professional.customer")}</th><th>{t("professional.kindLabel")}</th><th>{t("professional.statusLabel")}</th><th>{t("professional.time")}</th></tr></thead>
              <tbody>{projects.map((project) => <tr key={project.id} className={selectedId === project.id ? "selected-row" : ""}>
                <td><button className="professional-project-select" type="button" onClick={() => { setSelectedId(project.id); setTimePage(1); }}><strong>{project.code}</strong><small>{localizedReferenceName(project)}</small></button></td>
                <td>{project.customer.code}<small>{localizedReferenceName(project.customer)}</small></td>
                <td>{t(`professional.kind.${project.kind}`)}</td>
                <td><span className={`status-chip ${project.status.toLowerCase()}`}>{t(`professional.status.${project.status}`)}</span></td>
                <td>{formatDuration(project.trackedMinutes)}<small>{t("professional.billableSummary", { duration: formatDuration(project.billableMinutes) })}</small></td>
              </tr>)}</tbody>
            </table>
          </div>
          <Pagination {...projectMeta} page={projectPage} onChange={setProjectPage} />
        </article>
        {detail && <aside className="panel professional-detail">
          <header><div><h2>{localizedReferenceName(detail.project)}</h2><p>{detail.project.code}</p></div><span className={`status-chip ${detail.project.status.toLowerCase()}`}>{t(`professional.status.${detail.project.status}`)}</span></header>
          <dl className="detail-list"><div><dt>{t("professional.billingModel")}</dt><dd>{t(`professional.billing.${detail.project.billingModel}`)}</dd></div><div><dt>{t("professional.accessMode")}</dt><dd>{t(`professional.accessMode.${detail.project.accessMode}`)}</dd></div><div><dt>{t("professional.startDate")}</dt><dd>{detail.project.startDate}</dd></div><div><dt>{t("professional.members")}</dt><dd>{detail.project.memberCount}</dd></div></dl>
          <div className="row-actions professional-transitions">
            {detail.project.status === "ACTIVE" && <><Button variant="secondary" disabled={working} onClick={() => void transition("ON_HOLD")}>{t("professional.hold")}</Button><Button disabled={working} onClick={() => void transition("COMPLETED")}>{t("professional.complete")}</Button><Button variant="danger" disabled={working} onClick={() => void transition("CANCELLED")}>{t("professional.cancelProject")}</Button></>}
            {detail.project.status === "ON_HOLD" && <><Button disabled={working} onClick={() => void transition("ACTIVE")}>{t("professional.activate")}</Button><Button variant="danger" disabled={working} onClick={() => void transition("CANCELLED")}>{t("professional.cancelProject")}</Button></>}
          </div>
          <h3>{t("professional.team")}</h3>
          <ul className="professional-members">{detail.members.map((member) => <li key={member.user.id}><div><strong>{member.user.displayName}</strong><span>{t(`professional.role.${member.role}`)}</span></div>{member.isActive ? <Button variant="ghost" disabled={working} onClick={() => void unassign(member)}>{t("professional.unassign")}</Button> : <span className="muted">{t("professional.unassigned")}</span>}</li>)}</ul>
          {(["ACTIVE", "ON_HOLD"] as ProfessionalProjectStatus[]).includes(detail.project.status) && <form className="compact-form professional-member-form" onSubmit={assignMember}>
            <label><span>{t("professional.person")}</span><select name="userId" required><option value="" />{people.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>
            <label><span>{t("professional.roleLabel")}</span><select name="role" defaultValue="PROFESSIONAL">{(["MANAGER", "PROFESSIONAL", "REVIEWER"] as ProfessionalProjectMemberRole[]).map((role) => <option key={role} value={role}>{t(`professional.role.${role}`)}</option>)}</select></label>
            <Button type="submit" icon="plus" disabled={working}>{t("professional.assign")}</Button>
          </form>}
        </aside>}
      </div>}
  </>;
}
