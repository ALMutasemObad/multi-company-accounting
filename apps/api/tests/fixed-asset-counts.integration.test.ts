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
import { FixedAssetCountService } from "../src/fixed-assets/fixed-asset-count-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

type Line = { id: string; asset: { id: string; code: string } | null; inScope: boolean; result: string; observedLocation: string | null };

// ADR-038: a field count of fixed-asset cards, end to end against the database.
describe.runIf(enabled)("Fixed-asset counts", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  const categoryIds: bigint[] = [];
  const assetIds: bigint[] = [];
  const branchIds: bigint[] = [];
  const countIds: bigint[] = [];
  const account = async (code: string) => (await prisma!.account.findFirstOrThrow({ where: { companyId, code } })).id.toString();

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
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
      fixedAssetCounts: new FixedAssetCountService(prisma!),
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
          { companyId, entityType: "FIXED_ASSET_COUNT", entityId: { in: countIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET", entityId: { in: assetIds.map(String) } },
          { companyId, entityType: "FIXED_ASSET_CATEGORY", entityId: { in: categoryIds.map(String) } },
          { companyId, entityType: "BRANCH", entityId: { in: branchIds.map(String) } },
        ],
      },
    });
    if (countIds.length) {
      await prisma.fixedAssetCountLine.deleteMany({ where: { companyId, countId: { in: countIds } } });
      await prisma.fixedAssetCount.deleteMany({ where: { companyId, id: { in: countIds } } });
    }
    // Task 30: a count that applied its moves leaves ADR-064 movement rows.
    if (assetIds.length) await prisma.fixedAssetMovement.deleteMany({ where: { fixedAssetId: { in: assetIds }, companyId } });
    if (assetIds.length) await prisma.fixedAsset.deleteMany({ where: { id: { in: assetIds }, companyId } });
    if (categoryIds.length) await prisma.fixedAssetCategory.deleteMany({ where: { id: { in: categoryIds }, companyId } });
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds }, companyId } });
    await prisma.$disconnect();
  });

  async function branch(nameAr: string) {
    const created = (await agent.post("/api/v1/branches").set("X-CSRF-Token", csrf).send({ nameAr }).expect(201)).body;
    branchIds.push(BigInt(created.id));
    return created as { id: string };
  }

  async function asset(body: Record<string, unknown>) {
    const response = await agent.post("/api/v1/fixed-assets").set("X-CSRF-Token", csrf).send({
      acquisitionDate: "2026-01-10",
      acquisitionCost: "1000.0000",
      ...body,
    }).expect(201);
    assetIds.push(BigInt(response.body.id));
    return response.body as { id: string; code: string; version: number; serialNumber: string | null };
  }

  async function open(body: Record<string, unknown>) {
    const response = await agent.post("/api/v1/fixed-asset-counts").set("X-CSRF-Token", csrf).send(body);
    if (response.status === 201) countIds.push(BigInt(response.body.id));
    return response;
  }

  it("counts a branch: found, found elsewhere, missing and unregistered, then moves what was found elsewhere", async () => {
    const category = (await agent.post("/api/v1/fixed-asset-categories")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr: "أجهزة الجرد", assetAccountId: await account("1210") })
      .expect(201)).body;
    categoryIds.push(BigInt(category.id));
    const counted = await branch("فرع جرد الأصول");
    const other = await branch("فرع آخر");
    const stamp = Date.now();
    const seen = await asset({ categoryId: category.id, branchId: counted.id, nameAr: "حاسب", location: "مكتب 1", custodianName: "سعد" });
    const lost = await asset({ categoryId: category.id, branchId: counted.id, nameAr: "شاشة", location: "مكتب 1" });
    const stray = await asset({ categoryId: category.id, branchId: other.id, nameAr: "طابعة", serialNumber: `CNT-${stamp}`, location: "مخزن" });

    const opened = await open({ branchId: counted.id, notes: "جرد نهاية السنة" });
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({
      code: expect.stringMatching(/^FAK-[0-9]{6,}$/u),
      branch: { id: counted.id },
      status: "OPEN",
      summary: { expected: 2, pending: 2 },
    });
    const countId = opened.body.id as string;
    expect((await open({ branchId: counted.id })).body.reason).toBe("COUNT_ALREADY_OPEN");

    const found = await agent.post(`/api/v1/fixed-asset-counts/${countId}/scans`)
      .set("X-CSRF-Token", csrf)
      .send({ code: seen.code, observedLocation: " مكتب  1 " })
      .expect(200);
    expect(found.body).toMatchObject({ asset: { id: seen.id }, result: "FOUND", inScope: true });

    const elsewhere = await agent.post(`/api/v1/fixed-asset-counts/${countId}/scans`)
      .set("X-CSRF-Token", csrf)
      .send({ code: stray.serialNumber, observedLocation: "مكتب 3" })
      .expect(200);
    expect(elsewhere.body).toMatchObject({ asset: { id: stray.id }, result: "FOUND_ELSEWHERE", inScope: false });

    const unknown = await agent.post(`/api/v1/fixed-asset-counts/${countId}/scans`)
      .set("X-CSRF-Token", csrf)
      .send({ code: `NOPE-${stamp}` })
      .expect(422);
    expect(unknown.body.reason).toBe("ASSET_NOT_FOUND");

    await agent.post(`/api/v1/fixed-asset-counts/${countId}/unregistered`)
      .set("X-CSRF-Token", csrf)
      .send({ description: "كرسي بلا بطاقة", observedLocation: "مكتب 1" })
      .expect(201);
    const known = await agent.post(`/api/v1/fixed-asset-counts/${countId}/unregistered`)
      .set("X-CSRF-Token", csrf)
      .send({ description: "طابعة", serialNumber: stray.serialNumber })
      .expect(422);
    expect(known.body.reason).toBe("SERIAL_REGISTERED");

    const before = (await agent.get(`/api/v1/fixed-asset-counts/${countId}`).expect(200)).body;
    const completed = await agent.post(`/api/v1/fixed-asset-counts/${countId}/complete`)
      .set("X-CSRF-Token", csrf)
      .send({ version: before.version, applyMoves: true })
      .expect(200);
    expect(completed.body).toMatchObject({
      status: "COMPLETED",
      applyMoves: true,
      summary: { expected: 2, pending: 0, found: 1, foundElsewhere: 1, missing: 1, unregistered: 1, outOfScope: 1 },
      moved: [stray.code],
      skipped: [],
    });
    const lines = completed.body.lines as Line[];
    expect(lines.find((line) => line.asset?.id === lost.id)?.result).toBe("MISSING");

    const movedCard = await prisma!.fixedAsset.findUniqueOrThrow({ where: { id: BigInt(stray.id) } });
    expect(movedCard).toMatchObject({ branchId: BigInt(counted.id), location: "مكتب 3", version: stray.version + 1 });
    const trail = await prisma!.auditLog.findFirstOrThrow({ where: { companyId, action: "FIXED_ASSET_UPDATED", entityId: stray.id } });
    expect(trail.details).toMatchObject({ countId, changes: { location: { from: "مخزن", to: "مكتب 3" } } });
    const lostCard = await prisma!.fixedAsset.findUniqueOrThrow({ where: { id: BigInt(lost.id) } });
    expect(lostCard).toMatchObject({ status: "IN_USE", version: lost.version });

    const closed = await agent.post(`/api/v1/fixed-asset-counts/${countId}/scans`)
      .set("X-CSRF-Token", csrf)
      .send({ code: seen.code })
      .expect(422);
    expect(closed.body.reason).toBe("COUNT_NOT_OPEN");
    expect(await prisma!.auditLog.count({ where: { companyId, entityType: "FIXED_ASSET_COUNT", entityId: countId } })).toBe(2);
  });

  it("resets a mistaken scan and cancels a count with a reason", async () => {
    const counted = await branch("فرع جرد ملغى");
    const category = (await agent.post("/api/v1/fixed-asset-categories")
      .set("X-CSRF-Token", csrf)
      .send({ nameAr: "أثاث الجرد", assetAccountId: await account("1210") })
      .expect(201)).body;
    categoryIds.push(BigInt(category.id));
    const card = await asset({ categoryId: category.id, branchId: counted.id, nameAr: "مكتب" });
    const opened = (await open({ branchId: counted.id, categoryId: category.id })).body;
    const scanned = (await agent.post(`/api/v1/fixed-asset-counts/${opened.id}/scans`)
      .set("X-CSRF-Token", csrf)
      .send({ code: card.code })
      .expect(200)).body;
    const reset = await agent.post(`/api/v1/fixed-asset-counts/${opened.id}/lines/${scanned.id}/reset`)
      .set("X-CSRF-Token", csrf)
      .send({})
      .expect(200);
    expect(reset.body.result).toBe("PENDING");

    const stale = await agent.post(`/api/v1/fixed-asset-counts/${opened.id}/cancel`)
      .set("X-CSRF-Token", csrf)
      .send({ version: opened.version + 5, reason: "خطأ" })
      .expect(409);
    expect(stale.body.reason).toBe("VERSION_CONFLICT");
    const cancelled = await agent.post(`/api/v1/fixed-asset-counts/${opened.id}/cancel`)
      .set("X-CSRF-Token", csrf)
      .send({ version: opened.version, reason: "فُتح على الفرع الخطأ" })
      .expect(200);
    expect(cancelled.body).toMatchObject({ status: "CANCELLED", cancelReason: "فُتح على الفرع الخطأ" });

    const listed = await agent.get("/api/v1/fixed-asset-counts").query({ branchId: counted.id }).expect(200);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toEqual([opened.id]);
    await agent.get("/api/v1/fixed-asset-counts/999999999").expect(404);
  });
});
