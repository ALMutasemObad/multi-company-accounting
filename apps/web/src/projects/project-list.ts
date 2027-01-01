import { api as requestApi } from "../api";
import type { ProjectKind } from "../app-navigation";
import type { Detail as InternalDetail, List as InternalList, Project as InternalProject, Status } from "../general-projects/general-projects-shared";
import type { ProjectDetail as ClientDetail } from "../professional-projects/professional-projects-shared";
import type { ListResponse, ProfessionalProject } from "../types";

/** Client projects have no draft status; the API rejects it for them. */
export type ProjectStatus = Status;
export type ProjectScope = "ALL" | "MINE" | "FOLLOWING";
export type ProjectRow = {
  kind: ProjectKind;
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  status: ProjectStatus;
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
};
export type ProjectListQuery = {
  page: number;
  search: string;
  status: ProjectStatus | "";
  /** Internal projects only; ignored while both types are listed. */
  scope: ProjectScope;
};
/** What the list shows, kept by the workspace so that it survives opening a project. */
export type ProjectListView = ProjectListQuery & {
  /** What the search box holds; `search` follows it after a pause. */
  searchText: string;
};
export const initialProjectListView: ProjectListView = { page: 1, search: "", searchText: "", status: "", scope: "ALL" };
export type ProjectListResult = {
  rows: ProjectRow[];
  page: number;
  total: number;
  totalPages: number;
  failed: ProjectKind[];
  /** Set when no type could be loaded. */
  error: unknown;
};

export const projectPageSize = 10;
const endpoints: Record<ProjectKind, string> = { internal: "/general-projects", client: "/professional-projects" };
type Request = typeof requestApi;
type SourcePage = { rows: ProjectRow[]; total: number };

const internalRow = (project: InternalProject & { createdAt: string }): ProjectRow => ({
  kind: "internal", id: project.id, code: project.code, nameAr: project.nameAr, nameEn: project.nameEn,
  status: project.status, startDate: project.plannedStartDate, endDate: project.targetEndDate, createdAt: project.createdAt,
});
const clientRow = (project: ProfessionalProject): ProjectRow => ({
  kind: "client", id: project.id, code: project.code, nameAr: project.nameAr, nameEn: project.nameEn,
  status: project.status, startDate: project.startDate, endDate: project.targetEndDate, createdAt: project.createdAt,
});

/** Newest first, as both endpoints already order their own rows. Equal times keep the order given. */
export function mergeProjectRows(sources: readonly (readonly ProjectRow[])[]): ProjectRow[] {
  return sources.flat().sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

async function readPage(request: Request, kind: ProjectKind, query: ProjectListQuery, page: number, pageSize: number, withScope: boolean, signal?: AbortSignal): Promise<SourcePage> {
  const parameters = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (query.search.trim()) parameters.set("search", query.search.trim());
  if (query.status) parameters.set("status", query.status);
  if (kind === "internal") {
    if (withScope) parameters.set("scope", query.scope);
    const result = await request<{ data: (InternalProject & { createdAt: string })[]; meta: InternalList["meta"] }>(`${endpoints.internal}?${parameters}`, { signal });
    return { rows: result.data.map(internalRow), total: result.meta.total };
  }
  const result = await request<ListResponse<ProfessionalProject>>(`${endpoints.client}?${parameters}`, { signal });
  return { rows: result.data.map(clientRow), total: result.meta.total };
}

/** The next rows of one type from any offset. The API pages from fixed bounds, so an offset between
 * two bounds needs both pages; the cost never grows with the page number. */
async function readFrom(request: Request, kind: ProjectKind, query: ProjectListQuery, offset: number, signal?: AbortSignal): Promise<SourcePage> {
  const skipped = offset % projectPageSize;
  const firstPage = Math.floor(offset / projectPageSize) + 1;
  const pages = await Promise.all((skipped ? [firstPage, firstPage + 1] : [firstPage]).map((page) =>
    readPage(request, kind, query, page, projectPageSize, false, signal)));
  return { rows: pages.flatMap((source) => source.rows).slice(skipped, skipped + projectPageSize), total: pages[0]!.total };
}

/** How many rows of each type the merged pages before one page have shown. */
type Cursor = Record<ProjectKind, number>;
/** Where each visited page of the merged list starts, kept per filter. */
export type ProjectListCursors = Map<string, Cursor>;
const cursorKey = (query: ProjectListQuery, page: number) => JSON.stringify([query.search.trim(), query.status, page]);

async function loadMergedPage(kinds: readonly ProjectKind[], query: ProjectListQuery, cursors: ProjectListCursors, signal: AbortSignal | undefined, request: Request) {
  // The pager moves one page at a time, so the start is known unless the filter changed between two clicks.
  if (query.page > 1 && !cursors.has(cursorKey(query, query.page))) {
    await loadMergedPage(kinds, { ...query, page: query.page - 1 }, cursors, signal, request);
  }
  const start = cursors.get(cursorKey(query, query.page)) ?? { internal: 0, client: 0 };
  const settled = await Promise.allSettled(kinds.map((kind) => readFrom(request, kind, query, start[kind], signal)));
  const rows = mergeProjectRows(settled.map((result) => result.status === "fulfilled" ? result.value.rows : [])).slice(0, projectPageSize);
  // A type that failed has shown nothing here, so its rows are still to come.
  const shown = (kind: ProjectKind) => rows.filter((row) => row.kind === kind).length;
  if (!signal?.aborted) cursors.set(cursorKey(query, query.page + 1), { internal: start.internal + shown("internal"), client: start.client + shown("client") });
  return { settled, rows };
}

/** Reads only the given types. One failing type leaves the other listed and is reported in `failed`. */
export async function loadProjectList(kinds: readonly ProjectKind[], query: ProjectListQuery, cursors: ProjectListCursors, signal?: AbortSignal, request: Request = requestApi): Promise<ProjectListResult> {
  const readable = query.status === "DRAFT" ? kinds.filter((kind) => kind === "internal") : [...kinds];
  const { settled, rows } = kinds.length === 1
    ? await loadSinglePage(readable, query, signal, request)
    : await loadMergedPage(readable, query, cursors, signal, request);
  const loaded = settled.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const rejected = settled.find((result) => result.status === "rejected");
  const total = loaded.reduce((sum, source) => sum + source.total, 0);
  return {
    rows,
    page: query.page,
    total,
    totalPages: Math.ceil(total / projectPageSize),
    failed: readable.filter((_, index) => settled[index]!.status === "rejected"),
    error: rejected && !loaded.length ? rejected.reason : null,
  };
}

/** One type alone is paged by the server, with its scope. */
async function loadSinglePage(kinds: readonly ProjectKind[], query: ProjectListQuery, signal: AbortSignal | undefined, request: Request) {
  const settled = await Promise.allSettled(kinds.map((kind) => readPage(request, kind, query, query.page, projectPageSize, true, signal)));
  return { settled, rows: settled.flatMap((result) => result.status === "fulfilled" ? result.value.rows : []) };
}

export const projectRowKey = (row: Pick<ProjectRow, "kind" | "id">) => `${row.kind}:${row.id}`;

/** Names in both languages, so a language change needs no request; null when the project has no manager. */
export type ProjectManagers = Map<string, { nameAr: string; nameEn: string | null } | null>;

/** The list endpoints carry no manager, so it is read from each project once and kept in `managers`.
 * A project whose detail cannot be read is left out, shows a dash, and is asked for again next time. */
export async function loadProjectManagers(rows: readonly ProjectRow[], managers: ProjectManagers, signal?: AbortSignal, request: Request = requestApi): Promise<void> {
  await Promise.allSettled(rows.filter((row) => !managers.has(projectRowKey(row))).map(async (row) => {
    if (row.kind === "internal") {
      const { members } = await request<InternalDetail>(`${endpoints.internal}/${row.id}`, { signal });
      const employee = members.find((member) => member.isActive && member.role === "MANAGER")?.employee;
      managers.set(projectRowKey(row), employee ? { nameAr: employee.nameAr, nameEn: employee.nameEn } : null);
      return;
    }
    const { members } = await request<ClientDetail>(`${endpoints.client}/${row.id}`, { signal });
    const name = members.find((member) => member.isActive && member.role === "MANAGER")?.user.displayName;
    managers.set(projectRowKey(row), name ? { nameAr: name, nameEn: null } : null);
  }));
}
