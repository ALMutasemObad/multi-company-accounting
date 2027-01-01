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
const clientForm = (page: Page) => page.getByRole("dialog", { name: "Create professional project" });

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
