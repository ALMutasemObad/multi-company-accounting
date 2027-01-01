import { GeneralProjectsPage } from "../GeneralProjectsPage";
import { ProfessionalProjectsPage } from "../ProfessionalProjectsPage";
import type { ProjectKind } from "../app-navigation";
import { useI18n } from "../i18n";

type Notice = (message: string, tone?: "success" | "error") => void;

/** ADR-182: one entry for internal and client projects. `kinds` holds only what the
 * company owns and the user may read, so the other type is neither shown nor requested. */
export function ProjectsPage({ notify, kinds, kind, onKindChange }: {
  notify: Notice;
  kinds: readonly ProjectKind[];
  kind?: ProjectKind;
  onKindChange: (kind: ProjectKind) => void;
}) {
  const { t } = useI18n();
  const selected = kind && kinds.includes(kind) ? kind : kinds[0];
  return <>
    {kinds.length > 1 && <div className="section-tabs" role="tablist" aria-label={t("projects.type")}>
      {kinds.map((value) => <button key={value} type="button" role="tab" aria-selected={selected === value}
        className={selected === value ? "active" : ""} onClick={() => onKindChange(value)}>{t(`projects.type.${value}`)}</button>)}
    </div>}
    {selected === "internal" && <GeneralProjectsPage notify={notify} />}
    {selected === "client" && <ProfessionalProjectsPage notify={notify} />}
  </>;
}
