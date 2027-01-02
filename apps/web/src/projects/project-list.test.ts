import { describe, expect, it, vi } from "vitest";
import type { api } from "../api";
import { loadProjectList, loadProjectManagers, mergeProjectRows, type ProjectListCursors, type ProjectListQuery, type ProjectManagers, type ProjectRow } from "./project-list";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const row = (kind: ProjectRow["kind"], id: string, minute: number): ProjectRow => ({
  kind, id, code: id, nameAr: id, nameEn: null, status: "ACTIVE", startDate: null, endDate: null, createdAt: at(minute),
});
const query: ProjectListQuery = { page: 1, search: "", status: "", scope: "ALL" };
/** Newest first, like the API: internal on even minutes, client on odd ones. */
const data = {
  "/general-projects": Array.from({ length: 130 }, (_, index) => ({ ...row("internal", `I${index}`, 2 * (129 - index)), plannedStartDate: "2026-01-02", targetEndDate: null })),
  "/professional-projects": Array.from({ length: 5 }, (_, index) => ({ ...row("client", `C${index}`, 2 * (129 - index) + 1), startDate: "2026-01-03", targetEndDate: "2026-02-01" })),
};
const server = (broken: string[] = []) => vi.fn(async (path: string) => {
  const url = new URL(path, "http://test");
  if (broken.includes(url.pathname)) throw new Error(`down ${url.pathname}`);
  const page = Number(url.searchParams.get("page")); const pageSize = Number(url.searchParams.get("pageSize"));
  expect(pageSize).toBeLessThanOrEqual(100);
  const all = data[url.pathname as keyof typeof data];
  return { data: all.slice((page - 1) * pageSize, page * pageSize), meta: { page, pageSize, total: all.length, totalPages: Math.ceil(all.length / pageSize) } };
});
const load = (request: ReturnType<typeof server>, kinds: ProjectRow["kind"][], overrides: Partial<ProjectListQuery> = {}, cursors: ProjectListCursors = new Map()) =>
  loadProjectList(kinds, { ...query, ...overrides }, cursors, undefined, request as unknown as typeof api);

describe("merged project list", () => {
  it("orders both types newest first and keeps the given order on equal times", () => {
    const merged = mergeProjectRows([[row("internal", "a", 9), row("internal", "b", 3)], [row("client", "c", 9), row("client", "d", 5)]]);
    expect(merged.map((entry) => entry.id)).toEqual(["a", "c", "d", "b"]);
  });

  it("pages the merged list without gaps or repeats, at the same cost however deep", async () => {
    const request = server();
    const cursors: ProjectListCursors = new Map();
    const first = await load(request, ["internal", "client"]);
    expect(first.rows.map((entry) => entry.id)).toEqual(["C0", "I0", "C1", "I1", "C2", "I2", "C3", "I3", "C4", "I4"]);
    expect(first).toMatchObject({ total: 135, totalPages: 14, failed: [], error: null });
    const seen = new Set<string>();
    for (let page = 1; page <= first.totalPages; page += 1) {
      request.mockClear();
      for (const entry of (await load(request, ["internal", "client"], { page }, cursors)).rows) seen.add(entry.id);
      expect(request.mock.calls.length).toBeLessThanOrEqual(4);
    }
    expect(seen.size).toBe(135);
    // Going back finds the same page, and a page asked for without its start is still the right one.
    const ids = async (known?: ProjectListCursors) => (await load(request, ["internal", "client"], { page: 3 }, known)).rows.map((entry) => entry.id);
    expect(await ids(cursors)).toEqual(Array.from({ length: 10 }, (_, index) => `I${index + 15}`));
    expect(await ids()).toEqual(await ids(cursors));
  });

  it("does not reuse the page starts of another filter", async () => {
    const request = server();
    const cursors: ProjectListCursors = new Map();
    await load(request, ["internal", "client"], {}, cursors);
    await load(request, ["internal", "client"], { status: "ACTIVE", search: "x" }, cursors);
    expect(cursors.size).toBe(2);
  });

  it("does not skip the rows of a type that failed on an earlier page", async () => {
    const cursors: ProjectListCursors = new Map();
    await load(server(["/general-projects"]), ["internal", "client"], {}, cursors);
    const next = await load(server(), ["internal", "client"], { page: 2 }, cursors);
    expect(next.rows[0]!.id).toBe("I0");
  });

  it("maps each type's own dates", async () => {
    const { rows } = await load(server(), ["internal", "client"]);
    expect(rows[0]).toMatchObject({ kind: "client", startDate: "2026-01-03", endDate: "2026-02-01" });
    expect(rows[1]).toMatchObject({ kind: "internal", startDate: "2026-01-02", endDate: null });
  });

  it("requests only the readable type, with its filters, and lets the server page it", async () => {
    const request = server();
    const result = await load(request, ["internal"], { page: 2, search: " a ", status: "ACTIVE", scope: "MINE" });
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/general-projects?page=2&pageSize=10&search=a&status=ACTIVE&scope=MINE"]);
    expect(result.rows[0]!.id).toBe("I10");
  });

  it("does not ask client projects for a status they never have", async () => {
    const request = server();
    await load(request, ["internal", "client"], { status: "DRAFT" });
    expect(request.mock.calls.every(([path]) => path.startsWith("/general-projects?"))).toBe(true);
  });

  it("keeps one type listed when the other fails, and reports which one", async () => {
    const result = await load(server(["/general-projects"]), ["internal", "client"]);
    expect(result.rows.map((entry) => entry.id)).toEqual(["C0", "C1", "C2", "C3", "C4"]);
    expect(result).toMatchObject({ total: 5, failed: ["internal"], error: null });
    const both = await load(server(["/general-projects", "/professional-projects"]), ["internal", "client"]);
    expect(both.rows).toEqual([]);
    expect(both.error).toBeInstanceOf(Error);
  });

  it("reads the active manager and skips a project it cannot open", async () => {
    const request = vi.fn(async (path: string) => {
      if (path === "/general-projects/i") return { members: [
        { isActive: false, role: "MANAGER", employee: { nameAr: "سابق", nameEn: null } },
        { isActive: true, role: "MANAGER", employee: { nameAr: "مدير", nameEn: null } },
      ] };
      if (path === "/professional-projects/c") return { members: [{ isActive: true, role: "MANAGER", user: { displayName: "Lead" } }] };
      throw new Error("forbidden");
    });
    const managers: ProjectManagers = new Map();
    const rows = [row("internal", "i", 1), row("client", "c", 1), row("client", "x", 1)];
    await loadProjectManagers(rows, managers, undefined, request as unknown as typeof api);
    expect([...managers]).toEqual([["internal:i", { nameAr: "مدير", nameEn: null }], ["client:c", { nameAr: "Lead", nameEn: null }]]);
  });

  it("asks for each project's manager once, also when it has none", async () => {
    const request = vi.fn(async (_path: string) => ({ members: [] }));
    const managers: ProjectManagers = new Map();
    const read = (rows: ProjectRow[]) => loadProjectManagers(rows, managers, undefined, request as unknown as typeof api);
    await read([row("internal", "a", 1), row("client", "a", 1)]);
    await read([row("internal", "a", 1), row("client", "a", 1), row("internal", "b", 1)]);
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/general-projects/a", "/professional-projects/a", "/general-projects/b"]);
  });
});
