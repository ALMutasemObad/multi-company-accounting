import { expect, test, type Page } from "@playwright/test";
import type { PlatformModuleCode } from "../../apps/web/src/types.js";
import { mockWave4Api } from "./wave4-api-mock.js";

const internal = { module: "GENERAL_PROJECTS", permissions: ["general_projects.view", "general_projects.manage"] } as const;
const client = { module: "PROFESSIONAL_PROJECTS", permissions: ["professional_projects.view", "professional_projects.manage"] } as const;

async function openWorkspace(page: Page, modules: readonly PlatformModuleCode[], permissions: readonly string[]) {
  const requested: string[] = [];
  await mockWave4Api(page, { modules, permissions, handler: ({ path }) => { requested.push(path); return false; } });
  await page.goto("/#projects");
  await expect(page.getByRole("heading", { name: "Project management" })).toBeVisible();
  await expect(page.getByText("No projects match this view.")).toBeVisible();
  return requested;
}

const newProject = (page: Page) => page.getByRole("button", { name: "New project", exact: true });
const question = (page: Page) => page.getByRole("dialog", { name: "What kind of project?" });
const internalForm = (page: Page) => page.locator("section.card").filter({ has: page.getByRole("heading", { name: "New project" }) });
const clientForm = (page: Page) => page.getByRole("dialog", { name: "Create client project" });

test("new project asks for the type when both can be created", async ({ page }) => {
  await openWorkspace(page, [internal.module, client.module], [...internal.permissions, ...client.permissions]);

  await newProject(page).click();
  await question(page).getByRole("button", { name: "Internal project" }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(internalForm(page)).toBeVisible();

  await page.getByRole("button", { name: "Back to projects" }).click();
  await newProject(page).click();
  await question(page).getByRole("button", { name: "Client project" }).click();
  await expect(clientForm(page)).toBeVisible();
});

test("new project opens the internal form at once when it is the only type", async ({ page }) => {
  const requested = await openWorkspace(page, [internal.module], internal.permissions);
  await newProject(page).click();
  await expect(internalForm(page)).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  expect(requested.filter((path) => path.startsWith("/professional-"))).toEqual([]);
});

test("new project opens the client form at once when it is the only type", async ({ page }) => {
  const requested = await openWorkspace(page, [client.module], client.permissions);
  await newProject(page).click();
  await expect(clientForm(page)).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  expect(requested.filter((path) => path.startsWith("/general-projects"))).toEqual([]);
});

test("with both modules, a user who may create one type is not asked", async ({ page }) => {
  await openWorkspace(page, [internal.module, client.module], [...internal.permissions, "professional_projects.view"]);
  await newProject(page).click();
  await expect(internalForm(page)).toBeVisible();
  await expect(question(page)).toHaveCount(0);
});

const manager = (displayName: string) => ({ isActive: true, role: "MANAGER", employee: { nameAr: displayName, nameEn: displayName } });
const phase = { data: [], meta: { page: 1, pageSize: 10, total: 0, totalPages: 0 } };

test("going back from a project keeps the search, status and page, and reads each manager once", async ({ page }) => {
  const projects = Array.from({ length: 25 }, (_, index) => ({
    id: `p${index}`, code: `GP-${index}`, nameAr: `Depot ${index}`, nameEn: `Depot ${index}`, status: "ACTIVE", version: 1,
    description: null, customer: null, plannedStartDate: null, targetEndDate: null, createdAt: new Date(Date.UTC(2026, 0, 31 - index)).toISOString(),
  }));
  const details: string[] = [];
  const lists: string[] = [];
  await mockWave4Api(page, {
    modules: [internal.module, client.module], permissions: [...internal.permissions, ...client.permissions],
    handler: async ({ path, method, url }, respond) => {
      if (method !== "GET" || !path.startsWith("/general-projects")) return false;
      if (path === "/general-projects") {
        lists.push(url.search);
        const at = Number(url.searchParams.get("page")); const size = Number(url.searchParams.get("pageSize"));
        await respond.json({ data: projects.slice((at - 1) * size, at * size), meta: { page: at, pageSize: size, total: 25, totalPages: Math.ceil(25 / size) } });
        return true;
      }
      const project = projects.find((entry) => path === `/general-projects/${entry.id}`);
      if (!project) { await respond.json(phase); return true; }
      details.push(project.id);
      await respond.json({ project, members: [manager(`Lead ${project.id}`)], isFollowing: false });
      return true;
    },
  });
  await page.goto("/#projects");
  const search = page.getByLabel("Search by name or code");
  const status = page.getByRole("combobox", { name: "Status" });
  await search.fill("Depot");
  await status.selectOption("ACTIVE");
  await expect.poll(() => lists.at(-1)).toContain("search=Depot&status=ACTIVE");
  const first = page.locator(".data-table tbody tr").first();
  const row = page.locator(".data-table tbody tr").filter({ hasText: "GP-12" });
  await expect(first).toContainText("Lead p0");
  details.length = 0;
  await page.getByRole("button", { name: "Next" }).click();
  await expect(row).toContainText("Lead p12");
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(first).toContainText("Lead p0");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(row).toContainText("Lead p12");
  // The second page was visited twice and the first one again: each new project was asked for once.
  expect([...details].sort()).toEqual(Array.from({ length: 10 }, (_, index) => `p${index + 10}`));

  await row.getByRole("button").click();
  await expect(page.getByRole("heading", { name: /GP-12/u })).toBeVisible();
  details.length = 0;
  await page.getByRole("button", { name: "Back to projects" }).click();

  await expect(row).toContainText("Lead p12");
  await expect(search).toHaveValue("Depot");
  await expect(status).toHaveValue("ACTIVE");
  await expect(page.locator(".page-number")).toContainText("2");
  expect(lists.at(-1)).toContain("search=Depot&status=ACTIVE");
  // Only the project that was open may have a new manager.
  expect(details).toEqual(["p12"]);
});
