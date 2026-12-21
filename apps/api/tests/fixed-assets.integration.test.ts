import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PrismaAccountingAccountQueryAdapter } from "../src/accounts/prisma-account-query-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { BranchService } from "../src/branches/branch-service.js";
import { createDatabase } from "../src/database.js";
import { FixedAssetAccountUsageQueryAdapter } from "../src/fixed-assets/fixed-asset-account-usage-query-adapter.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { FixedAssetMovementService } from "../src/fixed-assets/fixed-asset-movement-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

// ADR-037: the light fixed-asset register, end to end against the database.
describe.runIf(enabled)("Fixed-asset register", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let userId: bigint;
  let foreignCompanyId: bigint | undefined;
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const branchIds: bigint[] = [];
  const account = async (code: string) => (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();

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
      fixedAssets: new FixedAssetService(prisma!, new PrismaAccountReferenceLockAdapter(), new PrismaAccountingAccountQueryAdapter()),
      fixedAssetMovements: new FixedAssetMovementService(prisma!),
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
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_CATEGORY", entityId: { in: categoryIds.map(String) } },
          { companyId, entityType: "BRANCH", entityId: { in: branchIds.map(String) } },
          ...(foreignCompanyId ? [{ companyId: foreignCompanyId }] : []),
        ],
      },
    });
    if (assetIds.length) await prisma.fixedAssetMovement.deleteMany({ where: { fixedAssetId: { in: assetIds }, companyId } });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds }, companyId } });
    if (foreignCompanyId) {
      await prisma.fixedAsset.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.branch.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.masterDataCodeSequence.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.company.delete({ where: { id: foreignCompanyId } });
    }
    await prisma.$disconnect();
  });

  async function createCategory(nameAr: string) {
    const response = await agent.post("/api/v1/fixed-asset-categories")
      .set("X-CSRF-Token", csrf)
      .send({
        nameAr,
        assetAccountId: await account("1210"),
        accumulatedDepreciationAccountId: await account("1291"),
        depreciationExpenseAccountId: await account("5410"),
        usefulLifeMonths: 48,
      })
      .expect(201);
    categoryIds.push(BigInt(response.body.id));
    return response.body as { id: string; code: string; version: number };
  }

  async function createAsset(body: Record<string, unknown>) {
    const response = await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send(body);
    if (response.status === 201) assetIds.push(BigInt(response.body.id));
    return response;
  }

  it("creates a category mapped to its ledger accounts and refuses a wrong-class account", async () => {
    const category = await createCategory("أجهزة حاسب");
    expect(category).toMatchObject({
      code: expect.stringMatching(/^FAC-[0-9]{4,}$/u),
      assetAccount: { code: "1210" },
      accumulatedDepreciationAccount: { code: "1291" },
      depreciationExpenseAccount: { code: "5410" },
    });
    const wrong = await agent.post("/api/v1/fixed-asset-categories")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr: "خاطئة", assetAccountId: await account("5410") })
      .expect(422);
    expect(wrong.body.reason).toBe("INVALID_ACCOUNT");
    const parent = await agent.post("/api/v1/fixed-asset-categories")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr: "حساب أب", assetAccountId: await account("1200") })
      .expect(422);
    expect(parent.body.reason).toBe("INVALID_ACCOUNT");
  });

  it("registers an asset in the head office, keeps serials unique and audits the card", async () => {
    const category = await createCategory("أثاث");
    const headOffice = await prisma!.branch.findFirstOrThrow({ where: { companyId, isHeadOffice: true } });
    const serial = `SN-${Date.now()}`;
    const created = await createAsset({
      categoryId: category.id,
      nameAr: "مكتب خشبي",
      serialNumber: serial,
      acquisitionDate: "2026-01-15",
      acquisitionCost: "1250.5000",
      location: "الدور الثاني",
      custodianName: "أحمد",
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      code: expect.stringMatching(/^FA-[0-9]{6,}$/u),
      branch: { id: headOffice.id.toString() },
      category: { id: category.id },
      acquisitionDate: "2026-01-15",
      acquisitionCost: "1250.5000",
      status: "IN_USE",
    });
    expect(await prisma!.auditLog.count({ where: { companyId, action: "FIXED_ASSET_CREATED", entityId: created.body.id } })).toBe(1);

    const duplicate = await createAsset({
      categoryId: category.id,
      nameAr: "مكتب مكرر",
      serialNumber: serial,
      acquisitionDate: "2026-01-15",
      acquisitionCost: "1250.5000",
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.reason).toBe("DUPLICATE_SERIAL");

    const found = await agent.get("/api/v1/fixed-assets").query({ search: serial }).expect(200);
    expect(found.body.data.map((row: { id: string }) => row.id)).toEqual([created.body.id]);
  });

  it("moves an asset only through a recorded movement, and voids a mistaken card (ADR-064)", async () => {
    const category = await createCategory("معدات");
    const branch = (await agent.post("/api/v1/branches").set("X-CSRF-Token", csrf).send({ nameAr: "فرع الأصول" }).expect(201)).body;
    branchIds.push(BigInt(branch.id));
    const asset = (await createAsset({
      categoryId: category.id,
      nameAr: "طابعة",
      acquisitionDate: "2025-06-01",
      acquisitionCost: "800.0000",
      custodianName: "خالد",
    })).body;

    // The card edit no longer moves: place fields are refused by the contract.
    await agent.patch(`/api/v1/fixed-assets/${asset.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: asset.version, branchId: branch.id, custodianName: "منى" })
      .expect(400);

    const movement = await agent.post(`/api/v1/fixed-assets/${asset.id}/movements`)
      .set("X-CSRF-Token", csrf)
      .send({ version: asset.version, effectiveDate: "2025-06-02", toBranchId: branch.id, toCustodianName: "منى", reason: "نقل إلى فرع الأصول" })
      .expect(201);
    expect(movement.body).toMatchObject({
      toBranch: { id: branch.id }, fromCustodianName: "خالد", toCustodianName: "منى",
      assetVersion: asset.version + 1,
    });
    const moved = await agent.patch(`/api/v1/fixed-assets/${asset.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: movement.body.assetVersion, status: "IN_STORAGE" })
      .expect(200);
    expect(moved.body).toMatchObject({ branch: { id: branch.id }, custodianName: "منى", status: "IN_STORAGE", version: asset.version + 2 });
    const trail = await prisma!.auditLog.findFirstOrThrow({ where: { companyId, action: "FIXED_ASSET_MOVED", entityId: asset.id } });
    expect(trail.details).toMatchObject({ toCustodianName: "منى", fromCustodianName: "خالد" });

    const stale = await agent.patch(`/api/v1/fixed-assets/${asset.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: asset.version, nameAr: "طابعة قديمة" })
      .expect(409);
    expect(stale.body.reason).toBe("VERSION_CONFLICT");

    const voided = await agent.post(`/api/v1/fixed-assets/${asset.id}/void`)
      .set("X-CSRF-Token", csrf)
      .send({ version: moved.body.version, reason: "أُدخلت مرتين" })
      .expect(200);
    expect(voided.body).toMatchObject({ status: "VOIDED", voidReason: "أُدخلت مرتين" });
    const locked = await agent.patch(`/api/v1/fixed-assets/${asset.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: voided.body.version, nameAr: "طابعة ملغاة" })
      .expect(422);
    expect(locked.body.reason).toBe("ASSET_VOIDED");
  });

  it("keeps the asset account of a category that holds assets and counts it as account usage", async () => {
    const category = await createCategory("مركبات");
    await createAsset({ categoryId: category.id, nameAr: "سيارة", acquisitionDate: "2024-02-01", acquisitionCost: "95000.0000" });
    const refused = await agent.patch(`/api/v1/fixed-asset-categories/${category.id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: category.version, assetAccountId: await account("1230") })
      .expect(422);
    expect(refused.body.reason).toBe("CATEGORY_IN_USE");

    const usage = await new FixedAssetAccountUsageQueryAdapter().queryAccountUsage(prisma!, companyId, BigInt(await account("1210")));
    expect(usage[0]!.count).toBeGreaterThan(0);
  });

  it("keeps the register isolated by company", async () => {
    const company = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    const foreign = await prisma!.company.create({
      data: {
        organizationId: company.organizationId,
        baseCurrencyId: company.baseCurrencyId,
        code: `FA-ISO-${Date.now()}`,
        name: "شركة أصول أجنبية",
        timezone: "Asia/Riyadh",
      },
    });
    foreignCompanyId = foreign.id;
    const foreignBranch = await new BranchService(prisma!).create({ userId, companyId: foreign.id }, { nameAr: "فرع أجنبي" });
    const category = await createCategory("أجهزة شبكات");

    const refused = await createAsset({
      categoryId: category.id,
      branchId: foreignBranch.id.toString(),
      nameAr: "موجّه",
      acquisitionDate: "2026-02-01",
      acquisitionCost: "300.0000",
    });
    expect(refused.status).toBe(422);
    expect(refused.body.reason).toBe("BRANCH_NOT_FOUND");
    await agent.get(`/api/v1/fixed-asset-categories/999999999`).expect(404);
  });
});
