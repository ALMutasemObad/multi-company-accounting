import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { BranchAccessService } from "../src/branches/branch-access-service.js";
import { BranchService } from "../src/branches/branch-service.js";
import { createDatabase } from "../src/database.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

// ADR-035 phase 1b: user branch access, the session's branch, and the guard.
describe.runIf(enabled)("Branch access and session branch context", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let userId: bigint;
  let headOfficeId: bigint;
  const branchIds: bigint[] = [];
  const warehouseIds: bigint[] = [];
  const otherUserIds: bigint[] = [];

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    userId = user.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp({
      NODE_ENV: "test",
      PORT: 3000,
      WEB_ORIGIN: "http://localhost:5173",
      SESSION_COOKIE_SECURE: false,
      PRE_AUTH_TTL_MINUTES: 10,
      SESSION_TTL_HOURS: 12,
      DATABASE_URL: databaseUrl,
    }, {
      auth,
      branches: new BranchService(prisma!),
      branchAccess: new BranchAccessService(prisma!),
      inventory: new InventoryService(prisma!),
    });
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf").expect(200)).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login")
      .set("X-CSRF-Token", csrf)
      .send({ email: "admin@mcap.local", password })
      .expect(200)).body.csrfToken;
    await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context")
      .set("X-CSRF-Token", csrf)
      .send({ companyId: companyId.toString() })
      .expect(204);
    headOfficeId = BigInt((await agent.get("/api/v1/branches").expect(200)).body.data[0].id);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.userBranchAccess.deleteMany({ where: { companyId, userId: { in: [userId, ...otherUserIds] } } });
    await prisma.sessionBranchSelection.deleteMany({ where: { companyId } });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "BRANCH", entityId: { in: branchIds.map(String) } },
          { companyId, entityType: "WAREHOUSE", entityId: { in: warehouseIds.map(String) } },
          { companyId, entityType: "USER_BRANCH_ACCESS", entityId: { in: [userId, ...otherUserIds].map(String) } },
        ],
      },
    });
    if (warehouseIds.length) await prisma.warehouse.deleteMany({ where: { id: { in: warehouseIds }, companyId } });
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds }, companyId } });
    if (otherUserIds.length) {
      await prisma.userCompany.deleteMany({ where: { userId: { in: otherUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: otherUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function createBranch(nameAr: string) {
    const response = await agent.post("/api/v1/branches").set("X-CSRF-Token", csrf).send({ nameAr }).expect(201);
    branchIds.push(BigInt(response.body.id));
    return response.body as { id: string; version: number };
  }

  it("starts with every branch and no selection, and picks and clears a branch", async () => {
    const branch = await createBranch("فرع اختيار الجلسة");
    const context = await agent.get("/api/v1/branch-context").expect(200);
    expect(context.body.allBranches).toBe(true);
    expect(context.body.selectedBranchId).toBeNull();
    expect(context.body.branches.map((value: { id: string }) => value.id)).toContain(branch.id);

    await agent.post("/api/v1/branch-context").send({ branchId: branch.id }).expect(403);
    const picked = await agent.post("/api/v1/branch-context").set("X-CSRF-Token", csrf).send({ branchId: branch.id }).expect(200);
    expect(picked.body.selectedBranchId).toBe(branch.id);
    expect((await agent.get("/api/v1/branch-context").expect(200)).body.selectedBranchId).toBe(branch.id);

    const cleared = await agent.post("/api/v1/branch-context").set("X-CSRF-Token", csrf).send({ branchId: null }).expect(200);
    expect(cleared.body.selectedBranchId).toBeNull();
    await agent.post("/api/v1/branch-context").set("X-CSRF-Token", csrf).send({ branchId: "999999999" }).expect(404);
  });

  it("drops a selection once its branch is deactivated", async () => {
    const branch = await createBranch("فرع يُعطل");
    await agent.post("/api/v1/branch-context").set("X-CSRF-Token", csrf).send({ branchId: branch.id }).expect(200);
    await agent.post(`/api/v1/branches/${branch.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: branch.version, reason: "اختبار السياق" })
      .expect(200);
    expect((await agent.get("/api/v1/branch-context").expect(200)).body.selectedBranchId).toBeNull();
    await agent.post("/api/v1/branch-context").set("X-CSRF-Token", csrf).send({ branchId: branch.id }).expect(422);
  });

  it("limits a user to their branches and enforces it on branches and warehouses", async () => {
    const allowed = await createBranch("فرع مسموح");
    const listed = await agent.get("/api/v1/branch-access/users").expect(200);
    expect(listed.body.data.find((row: { userId: string }) => row.userId === userId.toString()))
      .toMatchObject({ allBranches: true, branchIds: [] });

    await agent.put(`/api/v1/branch-access/users/${userId}`)
      .set("X-CSRF-Token", csrf)
      .send({ allBranches: false, branchIds: [] })
      .expect(422);
    const limited = await agent.put(`/api/v1/branch-access/users/${userId}`)
      .set("X-CSRF-Token", csrf)
      .send({ allBranches: false, branchIds: [allowed.id] })
      .expect(200);
    expect(limited.body).toMatchObject({ allBranches: false, branchIds: [allowed.id] });
    expect(await prisma!.auditLog.count({
      where: { companyId, action: "USER_BRANCH_ACCESS_CHANGED", entityId: userId.toString() },
    })).toBe(1);

    const context = await agent.get("/api/v1/branch-context").expect(200);
    expect(context.body).toMatchObject({ allBranches: false, branches: [{ id: allowed.id }] });
    await agent.post("/api/v1/branch-context").set("X-CSRF-Token", csrf).send({ branchId: headOfficeId.toString() }).expect(403);

    // The head office is the default warehouse branch, and it is out of reach.
    const refused = await agent.post("/api/v1/warehouses").set("X-CSRF-Token", csrf).send({ nameAr: "مستودع مرفوض" }).expect(422);
    expect(refused.body.reason).toBe("BRANCH_ACCESS_DENIED");
    const placed = await agent.post("/api/v1/warehouses")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr: "مستودع الفرع المسموح", branchId: allowed.id })
      .expect(201);
    warehouseIds.push(BigInt(placed.body.id));
    const moved = await agent.patch(`/api/v1/warehouses/${placed.body.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: placed.body.version, branchId: headOfficeId.toString() })
      .expect(422);
    expect(moved.body.reason).toBe("BRANCH_ACCESS_DENIED");

    await agent.post("/api/v1/branches").set("X-CSRF-Token", csrf).send({ nameAr: "فرع لا يحق" }).expect(403);
    await agent.patch(`/api/v1/branches/${headOfficeId}`).set("X-CSRF-Token", csrf).send({ version: 0, nameAr: "x" }).expect(403);
    await agent.put(`/api/v1/branch-access/users/${userId}`)
      .set("X-CSRF-Token", csrf)
      .send({ allBranches: true })
      .expect(403);

    // Restore through the table: a limited user cannot widen their own access.
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    expect((await agent.get("/api/v1/branch-context").expect(200)).body.allBranches).toBe(true);
  });

  it("keeps the last active branch of a limited user from being deactivated", async () => {
    const only = await createBranch("الفرع الوحيد لمستخدم");
    const cashier = await prisma!.user.create({
      data: { emailNormalized: `branch-cashier-${Date.now()}@mcap.local`, displayName: "كاشير فرع" },
    });
    otherUserIds.push(cashier.id);
    await prisma!.userCompany.create({ data: { userId: cashier.id, companyId } });
    await agent.put(`/api/v1/branch-access/users/${cashier.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ allBranches: false, branchIds: [only.id] })
      .expect(200);
    const refused = await agent.post(`/api/v1/branches/${only.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: only.version, reason: "آخر فرع لمستخدم" })
      .expect(422);
    expect(refused.body.reason).toBe("BRANCH_IN_USE");

    await agent.put(`/api/v1/branch-access/users/${cashier.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ allBranches: true })
      .expect(200);
    const deactivated = await agent.post(`/api/v1/branches/${only.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: only.version, reason: "لا مستخدمين مقيدين" })
      .expect(200);
    expect(deactivated.body.isActive).toBe(false);
  });
});
