import { useEffect, useState } from "react";
import type { ProjectKind } from "../app-navigation";
import { formatCalendarDate } from "../date-display";
import { localizedReferenceName, useI18n } from "../i18n";
import { Button, EmptyState, Pagination, Spinner, TableRegion } from "../ui";
import { useOnChange } from "../use-on-change";
import { loadProjectList, loadProjectManagers, projectRowKey, type ProjectListResult, type ProjectRow, type ProjectScope, type ProjectStatus } from "./project-list";

const statuses: readonly ProjectStatus[] = ["DRAFT", "ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"];
const scopes: readonly ProjectScope[] = ["ALL", "MINE", "FOLLOWING"];

export function ProjectListSection({ kinds, kind, onKindChange, onOpen }: {
  kinds: readonly ProjectKind[];
  kind?: ProjectKind;
  onKindChange: (kind: ProjectKind | undefined) => void;
  onOpen: (row: ProjectRow) => void;
}) {
  const { t } = useI18n();
  const listed = kind ? [kind] : kinds;
  const listedKey = listed.join();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [status, setStatus] = useState<ProjectStatus | "">("");
  const [scope, setScope] = useState<ProjectScope>("ALL");
  const [result, setResult] = useState<ProjectListResult | null>(null);
  const [managers, setManagers] = useState<ReadonlyMap<string, string>>(new Map());
  const [attempt, setAttempt] = useState(0);
  const internalOnly = listedKey === "internal";
  const availableStatuses = listedKey === "client" ? statuses.filter((value) => value !== "DRAFT") : statuses;

  useOnChange(listedKey, () => {
    setPage(1); setScope("ALL"); setResult(null);
    if (listedKey === "client" && status === "DRAFT") setStatus("");
  });

  useEffect(() => {
    if (search === appliedSearch) return;
    const timer = setTimeout(() => { setPage(1); setAppliedSearch(search); }, 250);
    return () => clearTimeout(timer);
  }, [search, appliedSearch]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void loadProjectList(listedKey.split(",") as ProjectKind[], { page, search: appliedSearch, status, scope }, signal).then(async (loaded) => {
      if (signal.aborted) return;
      setResult(loaded);
      const names = await loadProjectManagers(loaded.rows, signal);
      if (!signal.aborted) setManagers(names);
    });
    return () => controller.abort();
  }, [listedKey, page, appliedSearch, status, scope, attempt]);

  const retry = <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>{t("common.retry")}</Button>;
  return <>
    <div className="toolbar projects-toolbar">
      {kinds.length > 1 && <label><span>{t("projects.type")}</span><select value={kind ?? ""} onChange={(event) => onKindChange((event.target.value || undefined) as ProjectKind | undefined)}>
        <option value="">{t("projects.type.ALL")}</option>
        {kinds.map((value) => <option key={value} value={value}>{t(`projects.type.${value}`)}</option>)}
      </select></label>}
      <label><span>{t("projects.search")}</span><input type="search" maxLength={200} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <label><span>{t("projects.status")}</span><select value={status} onChange={(event) => { setPage(1); setStatus(event.target.value as ProjectStatus | ""); }}>
        <option value="">{t("projects.status.ALL")}</option>
        {availableStatuses.map((value) => <option key={value} value={value}>{t(`generalProjects.status.${value}`)}</option>)}
      </select></label>
      {internalOnly && <label><span>{t("generalProjects.scope")}</span><select value={scope} onChange={(event) => { setPage(1); setScope(event.target.value as ProjectScope); }}>
        {scopes.map((value) => <option key={value} value={value}>{t(`generalProjects.scope.${value}`)}</option>)}
      </select></label>}
    </div>
    {!result ? <Spinner label={t("projects.loading")} />
      : result.error ? <div className="error-panel" role="alert"><p>{result.error instanceof Error ? result.error.message : t("projects.loadError")}</p>{retry}</div>
      : <>
        {result.failed.map((value) => <div key={value} className="error-panel" role="alert"><p>{t(`projects.partial.${value}`)}</p>{retry}</div>)}
        {result.rows.length === 0 ? <EmptyState title={t("projects.emptyTitle")} description={t("projects.emptyDescription")} />
          : <article className="panel"><TableRegion className="flat">
            <table className="data-table"><thead><tr><th>{t("projects.name")}</th><th>{t("projects.type")}</th><th>{t("projects.status")}</th><th>{t("projects.startDate")}</th><th>{t("projects.endDate")}</th><th>{t("projects.manager")}</th></tr></thead>
              <tbody>{result.rows.map((row) => <tr key={projectRowKey(row)}>
                <td><button className="project-select" type="button" onClick={() => onOpen(row)}><strong>{localizedReferenceName(row)}</strong><small>{row.code}</small></button></td>
                <td>{t(`projects.type.${row.kind}`)}</td>
                <td><span className={`status-chip ${row.status.toLowerCase()}`}>{t(`generalProjects.status.${row.status}`)}</span></td>
                <td>{formatCalendarDate(row.startDate)}</td>
                <td>{formatCalendarDate(row.endDate)}</td>
                <td>{managers.get(projectRowKey(row)) ?? "—"}</td>
              </tr>)}</tbody>
            </table>
          </TableRegion></article>}
        <Pagination page={result.page} totalPages={result.totalPages} total={result.total} onChange={setPage} />
      </>}
  </>;
}
