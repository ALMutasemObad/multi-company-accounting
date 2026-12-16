import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { BranchService } from "../src/branches/branch-service.js";
import { createDatabase } from "../src/database.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

// ADR-035 phase 1: branches, the head office, and warehouses linked to them.
describe.runIf(enabled)("Company branches", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let userId: bigint;
  let foreignCompanyId: bigint | undefined;
  const branchIds: bigint[] = [];
  const warehouseIds: bigint[] = [];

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
    }, { auth, branches: new BranchService(prisma!), inventory: new InventoryService(prisma!) });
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
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "BRANCH", entityId: { in: branchIds.map(String) } },
          { companyId, entityType: "WAREHOUSE", entityId: { in: warehouseIds.map(String) } },
          ...(foreignCompanyId ? [{ companyId: foreignCompanyId }] : []),
        ],
      },
    });
    if (warehouseIds.length) await prisma.warehouse.deleteMany({ where: { id: { in: warehouseIds }, companyId } });
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds }, companyId } });
    if (foreignCompanyId) {
      await prisma.branch.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.masterDataCodeSequence.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.company.delete({ where: { id: foreignCompanyId } });
    }
    await prisma.$disconnect();
  });

  async function createBranch(nameAr: string) {
    const response = await agent.post("/api/v1/branches")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr })
      .expect(201);
    branchIds.push(BigInt(response.body.id));
    return response.body as { id: string; code: string; version: number; isHeadOffice: boolean };
  }

  it("lists exactly one head office first for every company", async () => {
    const list = await agent.get("/api/v1/branches").expect(200);
    const headOffices = list.body.data.filter((branch: { isHeadOffice: boolean }) => branch.isHeadOffice);
    expect(headOffices).toHaveLength(1);
    expect(list.body.data[0].isHeadOffice).toBe(true);
    expect(await prisma!.branch.count({ where: { companyId, isHeadOffice: true } })).toBe(1);
  });

  it("creates server-coded branches, audits them and rejects client codes", async () => {
    const created = await createBranch("فرع جدة");
    expect(created).toMatchObject({ code: expect.stringMatching(/^BR-[0-9]{6,}$/u), isHeadOffice: false, version: 0 });
    await agent.post("/api/v1/branches").set("X-CSRF-Token", csrf).send({ code: "MANUAL", nameAr: "مرفوض" }).expect(400);
    expect(await prisma!.auditLog.count({ where: { companyId, action: "BRANCH_CREATED", entityId: created.id } })).toBe(1);
  });

  it("puts new warehouses in the head office unless a branch is given", async () => {
    const headOffice = await prisma!.branch.findFirstOrThrow({ where: { companyId, isHeadOffice: true } });
    const branch = await createBranch("فرع الدمام");
    const defaulted = await agent.post("/api/v1/warehouses").set("X-CSRF-Token", csrf).send({ nameAr: "مستودع افتراضي" }).expect(201);
    warehouseIds.push(BigInt(defaulted.body.id));
    expect(defaulted.body.branchId).toBe(headOffice.id.toString());
    const placed = await agent.post("/api/v1/warehouses").set("X-CSRF-Token", csrf).send({ nameAr: "مستودع الدمام", branchId: branch.id }).expect(201);
    warehouseIds.push(BigInt(placed.body.id));
    expect(placed.body.branchId).toBe(branch.id);

    const moved = await agent.patch(`/api/v1/warehouses/${defaulted.body.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: defaulted.body.version, branchId: branch.id })
      .expect(200);
    expect(moved.body.branchId).toBe(branch.id);
  });

  it("refuses to deactivate the head office or a branch that still has an active warehouse", async () => {
    const headOffice = await prisma!.branch.findFirstOrThrow({ where: { companyId, isHeadOffice: true } });
    const refusedHead = await agent.post(`/api/v1/branches/${headOffice.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: headOffice.version, reason: "اختبار" })
      .expect(422);
    expect(refusedHead.body.reason).toBe("HEAD_OFFICE_REQUIRED");

    const branch = await createBranch("فرع مؤقت");
    const warehouse = await agent.post("/api/v1/warehouses").set("X-CSRF-Token", csrf).send({ nameAr: "مستودع مؤقت", branchId: branch.id }).expect(201);
    warehouseIds.push(BigInt(warehouse.body.id));
    const inUse = await agent.post(`/api/v1/branches/${branch.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: branch.version, reason: "إغلاق الفرع" })
      .expect(422);
    expect(inUse.body.reason).toBe("BRANCH_IN_USE");

    await agent.post(`/api/v1/warehouses/${warehouse.body.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: warehouse.body.version, reason: "إغلاق الفرع" })
      .expect(200);
    const closed = await agent.post(`/api/v1/branches/${branch.id}/deactivate`)
      .set("X-CSRF-Token", csrf)
      .send({ version: branch.version, reason: "إغلاق الفرع" })
      .expect(200);
    expect(closed.body.isActive).toBe(false);

    const refused = await agent.post("/api/v1/warehouses").set("X-CSRF-Token", csrf).send({ nameAr: "مستودع لفرع مغلق", branchId: branch.id }).expect(422);
    expect(refused.body.reason).toBe("BRANCH_INACTIVE");
  });

  it("rejects stale versions", async () => {
    const branch = await createBranch("فرع النسخة");
    await agent.patch(`/api/v1/branches/${branch.id}`).set("X-CSRF-Token", csrf).send({ version: branch.version, nameAr: "فرع النسخة 2" }).expect(200);
    const stale = await agent.patch(`/api/v1/branches/${branch.id}`).set("X-CSRF-Token", csrf).send({ version: branch.version, nameAr: "قديم" }).expect(409);
    expect(stale.body.reason).toBe("VERSION_CONFLICT");
  });

  it("keeps branches isolated by company", async () => {
    const company = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    const foreign = await prisma!.company.create({
      data: {
        organizationId: company.organizationId,
        baseCurrencyId: company.baseCurrencyId,
        code: `BR-ISO-${Date.now()}`,
        name: "شركة فروع أجنبية",
        timezone: "Asia/Riyadh",
      },
    });
    foreignCompanyId = foreign.id;
    const foreignBranch = await new BranchService(prisma!).create({ userId, companyId: foreign.id }, { nameAr: "فرع أجنبي" });
    // Same generated code space per company: both companies can hold BR-000002.
    expect(await prisma!.branch.count({ where: { companyId: foreign.id } })).toBe(2);

    await agent.get(`/api/v1/branches/${foreignBranch.id}`).expect(404);
    const refused = await agent.post("/api/v1/warehouses")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr: "مستودع لفرع أجنبي", branchId: foreignBranch.id.toString() })
      .expect(422);
    expect(refused.body.reason).toBe("BRANCH_NOT_FOUND");
  });
});
