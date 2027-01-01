import { api as requestApi } from "../api";
import type { ProjectKind } from "../app-navigation";
import type { Detail as InternalDetail, List as InternalList, Project as InternalProject, Status } from "../general-projects/general-projects-shared";
import { localizedReferenceName } from "../i18n";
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
const maximumApiPageSize = 100;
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

/** The first `count` rows of one type: enough to place any page of the merged list. */
async function readLeading(request: Request, kind: ProjectKind, query: ProjectListQuery, count: number, signal?: AbortSignal): Promise<SourcePage> {
  const pageSize = Math.min(count, maximumApiPageSize);
  const first = await readPage(request, kind, query, 1, pageSize, false, signal);
  const pages = Math.ceil(Math.min(count, first.total) / pageSize);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
    readPage(request, kind, query, index + 2, pageSize, false, signal)));
  return { rows: [first, ...rest].flatMap((source) => source.rows), total: first.total };
}

/** Reads only the given types. One failing type leaves the other listed and is reported in `failed`. */
export async function loadProjectList(kinds: readonly ProjectKind[], query: ProjectListQuery, signal?: AbortSignal, request: Request = requestApi): Promise<ProjectListResult> {
  const readable = query.status === "DRAFT" ? kinds.filter((kind) => kind === "internal") : [...kinds];
  const single = kinds.length === 1;
  const settled = await Promise.allSettled(readable.map((kind) => single
    ? readPage(request, kind, query, query.page, projectPageSize, true, signal)
    : readLeading(request, kind, query, query.page * projectPageSize, signal)));
  const loaded = settled.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const rejected = settled.find((result) => result.status === "rejected");
  const merged = mergeProjectRows(loaded.map((source) => source.rows));
  const offset = (query.page - 1) * projectPageSize;
  const total = loaded.reduce((sum, source) => sum + source.total, 0);
  return {
    rows: single ? merged : merged.slice(offset, offset + projectPageSize),
    page: query.page,
    total,
    totalPages: Math.ceil(total / projectPageSize),
    failed: readable.filter((_, index) => settled[index]!.status === "rejected"),
    error: rejected && !loaded.length ? rejected.reason : null,
  };
}

export const projectRowKey = (row: Pick<ProjectRow, "kind" | "id">) => `${row.kind}:${row.id}`;

/** The list endpoints carry no manager, so the visible page reads it from each project.
 * A project whose detail cannot be read is left out and shows a dash. */
export async function loadProjectManagers(rows: readonly ProjectRow[], signal?: AbortSignal, request: Request = requestApi): Promise<Map<string, string>> {
  const settled = await Promise.allSettled(rows.map(async (row) => {
    if (row.kind === "internal") {
      const { members } = await request<InternalDetail>(`${endpoints.internal}/${row.id}`, { signal });
      return localizedReferenceName(members.find((member) => member.isActive && member.role === "MANAGER")?.employee);
    }
    const { members } = await request<ClientDetail>(`${endpoints.client}/${row.id}`, { signal });
    return members.find((member) => member.isActive && member.role === "MANAGER")?.user.displayName ?? "";
  }));
  return new Map(settled.flatMap((result, index) => result.status === "fulfilled" && result.value
    ? [[projectRowKey(rows[index]!), result.value] as const] : []));
}
