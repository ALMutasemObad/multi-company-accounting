import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 131 (#312): admin users and roles through the real UI with a mocked
 * API whose state lives only in this test. The mock user, role, and
 * permission rows carry the User, Role, and Permission contract fields
 * (openapi.yaml).
 * Existing coverage: employee-first-user-provisioning creates a user from an
 * employee, and tests/visual/admin-permission-boundaries covers which tabs
 * and actions each permission reveals; no spec edited a user, assigned
 * roles, managed a role, or disabled either.
 */
const permissions = [
  "users.view",
  "users.create",
  "users.update",
  "users.disable",
  "roles.view",
  "roles.manage",
];

const permissionRows = [
  { id: "11", code: "customers.view", module: "SALES", descriptionAr: "عرض العملاء" },
  { id: "12", code: "customers.manage", module: "SALES", descriptionAr: "إدارة العملاء" },
  { id: "13", code: "reports.sales.view", module: "REPORTS", descriptionAr: "عرض تقارير المبيعات" },
];

test("edits a user, creates and edits a role, assigns it, then disables a spare role and the user", async ({ page }) => {
  let userNameEn = "E2E-AD User";
  let userStatus: "ACTIVE" | "DISABLED" = "ACTIVE";
  let assignedRoleIds: string[] = [];
  const roles: Array<{
    id: string; code: string; nameAr: string; nameEn: string | null;
    isSystemRole: boolean; isActive: boolean; permissions: string[];
    permissionIds: string[]; assignedUsers: number;
  }> = [{
    id: "1",
    code: "E2E-AD-ADMIN",
    nameAr: "مدير النظام",
    nameEn: "E2E-AD System admin",
    isSystemRole: true,
    isActive: true,
    permissions: ["users.view"],
    permissionIds: ["11"],
    assignedUsers: 1,
  }];
  let nextRoleId = 131;
  const bodies: Record<string, Record<string, unknown>> = {};
  const mutations: string[] = [];

  const user = () => ({
    id: "131",
    email: "ad@example.test",
    nameAr: "مستخدم الاختبار",
    nameEn: userNameEn,
    status: userStatus,
    lastLoginAt: null,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
    employee: null,
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/users" && method === "GET") {
        await respond.json({ data: [user()], meta: listMeta(1) });
        return true;
      }
      if (path === "/users/131" && method === "PATCH") {
        bodies.updateUser = body;
        userNameEn = String(body.nameEn ?? userNameEn);
        await respond.json(user());
        return true;
      }
      if (path === "/users/131/disable" && method === "POST") {
        bodies.disableUser = body;
        userStatus = "DISABLED";
        await respond.json(user());
        return true;
      }
      if (path === "/users/131/roles" && method === "GET") {
        await respond.json({
          data: assignedRoleIds.map((roleId) => ({
            roleId,
            roleCode: roles.find((role) => role.id === roleId)?.code ?? roleId,
            isActive: true,
            assignedAt: "2026-12-02T08:00:00.000Z",
          })),
        });
        return true;
      }
      if (path === "/users/131/roles" && method === "PUT") {
        bodies.assignRoles = body;
        assignedRoleIds = [...(body.roleIds as string[])];
        for (const role of roles) {
          role.assignedUsers = assignedRoleIds.includes(role.id) ? 1 : role.id === "1" ? 1 : 0;
        }
        await respond.json({ data: [] });
        return true;
      }
      if (path === "/roles" && method === "GET") {
        await respond.json({ data: roles });
        return true;
      }
      if (path === "/roles" && method === "POST") {
        const role = {
          id: String(nextRoleId++),
          code: `E2E-AD-ROLE-${nextRoleId}`,
          nameAr: String(body.nameAr),
          nameEn: (body.nameEn as string | null) ?? null,
          isSystemRole: false,
          isActive: true,
          permissions: permissionRows
            .filter((row) => (body.permissionIds as string[]).includes(row.id))
            .map((row) => row.code),
          permissionIds: [...(body.permissionIds as string[])],
          assignedUsers: 0,
        };
        roles.push(role);
        bodies[`createRole${role.id}`] = body;
        await respond.json(role, 201);
        return true;
      }
      const rolePatch = path.match(/^\/roles\/(\d+)$/u);
      if (rolePatch && method === "PATCH") {
        const role = roles.find((item) => item.id === rolePatch[1]);
        if (role) {
          role.nameAr = String(body.nameAr ?? role.nameAr);
          role.nameEn = (body.nameEn as string | null) ?? null;
          role.permissionIds = [...(body.permissionIds as string[])];
          role.permissions = permissionRows
            .filter((row) => role.permissionIds.includes(row.id))
            .map((row) => row.code);
        }
        bodies.updateRole = body;
        await respond.json(role);
        return true;
      }
      const roleDeactivate = path.match(/^\/roles\/(\d+)\/deactivate$/u);
      if (roleDeactivate && method === "POST") {
        const role = roles.find((item) => item.id === roleDeactivate[1]);
        if (role) role.isActive = false;
        bodies.deactivateRole = body;
        await respond.json(role);
        return true;
      }
      if (path === "/permissions") { await respond.json({ data: permissionRows }); return true; }
      return false;
    },
  });

  await page.goto("/#admin");
  await expect(page.getByRole("heading", { name: "Users, roles and permissions" })).toBeVisible();
  const userRow = page.locator("tbody tr").filter({ hasText: "ad@example.test" });
  await expect(userRow).toContainText("E2E-AD User");
  await expect(userRow).toContainText("Active");
  await expect(userRow).toContainText("Never signed in");

  // Edit the unlinked user; only the names are sent.
  await userRow.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Edit user" })).toBeVisible();
  await dialog.getByLabel("English name").fill("E2E-AD Renamed");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(userRow).toContainText("E2E-AD Renamed");
  expect(bodies.updateUser).toEqual({ nameAr: "مستخدم الاختبار", nameEn: "E2E-AD Renamed" });

  // Roles tab: the system role is protected, a new role takes permissions.
  await page.getByRole("button", { name: "Roles and permissions", exact: true }).click();
  const systemRow = page.locator("tbody tr").filter({ hasText: "E2E-AD System admin" });
  await expect(systemRow).toBeVisible();
  await expect(systemRow.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await expect(systemRow.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "New role", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "New role" })).toBeVisible();
  await dialog.getByLabel("Arabic name").fill("دور الاختبار");
  await dialog.getByLabel("English name").fill("E2E-AD Sales role");
  await dialog.locator("label.check-field").filter({ hasText: "customers.view" })
    .locator('input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const roleRow = page.locator("tbody tr").filter({ hasText: "E2E-AD Sales role" });
  await expect(roleRow).toContainText("Active");
  expect(bodies.createRole131).toEqual({
    nameAr: "دور الاختبار",
    nameEn: "E2E-AD Sales role",
    permissionIds: ["11"],
  });

  // Editing the role adds a second permission; the code stays read-only.
  await roleRow.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Edit role" })).toBeVisible();
  await dialog.locator("label.check-field").filter({ hasText: "customers.manage" })
    .locator('input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(bodies.updateRole).toEqual({
    nameAr: "دور الاختبار",
    nameEn: "E2E-AD Sales role",
    permissionIds: ["11", "12"],
  });

  // Assign the role to the user from the Users tab.
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await userRow.getByRole("button", { name: "Roles", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Roles E2E-AD Renamed" })).toBeVisible();
  await dialog.locator("label.check-field").filter({ hasText: "E2E-AD Sales role" })
    .locator('input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "Save assignment", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(bodies.assignRoles).toEqual({ roleIds: ["131"] });

  // A spare role can be disabled with a reason and then offers no actions.
  await page.getByRole("button", { name: "Roles and permissions", exact: true }).click();
  await page.getByRole("button", { name: "New role", exact: true }).click();
  await dialog.getByLabel("Arabic name").fill("دور مؤقت");
  await dialog.getByLabel("English name").fill("E2E-AD Spare role");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const spareRow = page.locator("tbody tr").filter({ hasText: "E2E-AD Spare role" });
  await spareRow.getByRole("button", { name: "Disable", exact: true }).click();
  const roleQuestion = page.getByRole("dialog", { name: "Disable E2E-AD Spare role" });
  await expect(roleQuestion).toBeVisible();
  await roleQuestion.getByLabel("Reason").fill("E2E-AD spare role retired");
  await roleQuestion.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(spareRow).toContainText("Disabled");
  await expect(spareRow.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  expect(bodies.deactivateRole).toEqual({ reason: "E2E-AD spare role retired" });

  // Disabling the user asks for a reason and removes the Disable action.
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await userRow.getByRole("button", { name: "Disable", exact: true }).click();
  const userQuestion = page.getByRole("dialog", { name: "Disable E2E-AD Renamed" });
  await expect(userQuestion).toBeVisible();
  await userQuestion.getByLabel("Reason").fill("E2E-AD user retired");
  await userQuestion.getByRole("button", { name: "Disable user", exact: true }).click();
  await expect(userRow).toContainText("Disabled");
  await expect(userRow.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0);
  expect(bodies.disableUser).toEqual({ reason: "E2E-AD user retired" });

  expect(mutations).toEqual([
    "PATCH /users/131",
    "POST /roles",
    "PATCH /roles/131",
    "PUT /users/131/roles",
    "POST /roles",
    "POST /roles/132/deactivate",
    "POST /users/131/disable",
  ]);
});
