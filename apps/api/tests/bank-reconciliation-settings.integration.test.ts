import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { BankStatementParser } from "../src/treasury/reconciliation/bank-statement-parser.js";
import { PrismaReconciliationLedgerQueryAdapter } from "../src/treasury/reconciliation/adapters/prisma-reconciliation-ledger-query-adapter.js";
import { BankReconciliationService } from "../src/treasury/reconciliation/reconciliation-service.js";
import { BankReconciliationSettingsService } from "../src/treasury/reconciliation/reconciliation-settings-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-122: bank reconciliation turned on per company as a company setting, off by default.
const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe.runIf(enabled)("bank reconciliation company setting with MariaDB", () => {
  let companyId: bigint;

  const baseConfig: AppConfig = {
    NODE_ENV: "test",
    PORT: 3000,
    WEB_ORIGIN: "http://localhost:5173",
    SESSION_COOKIE_SECURE: false,
    PRE_AUTH_TTL_MINUTES: 10,
    SESSION_TTL_HOURS: 12,
    DATABASE_URL: databaseUrl,
  };

  async function signIn(config: AppConfig) {
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp(config, {
      auth,
      bankReconciliation: new BankReconciliationService(
        prisma!,
        new BankStatementParser(),
        new PrismaReconciliationLedgerQueryAdapter(),
      ),
      bankReconciliationSettings: new BankReconciliationSettingsService(prisma!),
    });
    const agent = request.agent(app);
    let csrf = (await agent.get("/api/v1/auth/csrf")).body.csrfToken as string;
    csrf = (
      await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf).send({ email: "admin@mcap.local", password }).expect(200)
    ).body.csrfToken;
    const companies = await agent.get("/api/v1/auth/companies").expect(200);
    const selected = companies.body.data[0].id as string;
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", csrf).send({ companyId: selected }).expect(204);
    return { agent, csrf, companyId: BigInt(selected) };
  }

  async function cleanup() {
    if (!companyId) return;
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "BANK_RECONCILIATION_SETTING" } });
    await prisma!.bankReconciliationCompanySetting.deleteMany({ where: { companyId } });
  }

  let agent: ReturnType<typeof request.agent>;
  let csrf = "";

  beforeAll(async () => {
    const session = await signIn(baseConfig);
    agent = session.agent;
    csrf = session.csrf;
    companyId = session.companyId;
    await cleanup();
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.$disconnect();
  }, 30_000);

  it("starts OFF for an existing company and keeps every reconciliation route closed", async () => {
    const settings = await agent.get("/api/v1/bank-reconciliation/settings").expect(200);
    expect(settings.body).toEqual({
      stage: "OFF",
      version: 0,
      updatedAt: null,
      environmentStage: "OFF",
      effectiveStage: "OFF",
    });
    const capabilities = await agent.get("/api/v1/bank-reconciliation/capabilities").expect(200);
    expect(capabilities.body).toMatchObject({ enabled: false, stage: "OFF", canImport: false, canClose: false });
    const imports = await agent.get("/api/v1/bank-statement-imports").expect(403);
    expect(imports.body.reason).toBe("FEATURE_NOT_AVAILABLE");
  });

  it("requires CSRF and a valid stage to change the setting", async () => {
    await agent.put("/api/v1/bank-reconciliation/settings").send({ stage: "SHADOW", expectedVersion: 0 }).expect(403);
    await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "EVERYTHING", expectedVersion: 0 })
      .expect(400);
    expect(await prisma!.bankReconciliationCompanySetting.count({ where: { companyId } })).toBe(0);
  });

  it("turns the company on at a stage, audits the change and opens matching routes", async () => {
    const saved = await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "SHADOW", expectedVersion: 0 })
      .expect(200);
    expect(saved.body).toMatchObject({ stage: "SHADOW", version: 1, environmentStage: "OFF", effectiveStage: "SHADOW" });
    expect(typeof saved.body.updatedAt).toBe("string");

    const capabilities = await agent.get("/api/v1/bank-reconciliation/capabilities").expect(200);
    expect(capabilities.body).toMatchObject({ enabled: true, stage: "SHADOW", canReview: false, canClose: false });
    await agent.get("/api/v1/bank-statement-imports").expect(200);

    const stale = await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "CLOSE", expectedVersion: 0 })
      .expect(409);
    expect(stale.body.reason).toBe("VERSION_CONFLICT");

    const close = await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "CLOSE", expectedVersion: 1 })
      .expect(200);
    expect(close.body).toMatchObject({ stage: "CLOSE", version: 2, effectiveStage: "CLOSE" });
    expect((await agent.get("/api/v1/bank-reconciliation/capabilities").expect(200)).body.stage).toBe("CLOSE");

    // Saving the same stage again writes nothing and keeps the version.
    const unchanged = await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "CLOSE", expectedVersion: 2 })
      .expect(200);
    expect(unchanged.body.version).toBe(2);

    const audits = await prisma!.auditLog.findMany({
      where: { companyId, entityType: "BANK_RECONCILIATION_SETTING" },
      orderBy: { id: "asc" },
    });
    expect(audits.map((audit) => [audit.action, audit.details])).toEqual([
      ["BANK_RECONCILIATION_SETTING_UPDATED", { previousStage: "OFF", stage: "SHADOW" }],
      ["BANK_RECONCILIATION_SETTING_UPDATED", { previousStage: "SHADOW", stage: "CLOSE" }],
    ]);
  });

  it("uses the higher of the environment stage and the company stage", async () => {
    await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "SHADOW", expectedVersion: 2 })
      .expect(200);
    const environment = await signIn({
      ...baseConfig,
      BANK_RECONCILIATION_ENABLED: true,
      BANK_RECONCILIATION_COMPANY_IDS: companyId.toString(),
      BANK_RECONCILIATION_ROLLOUT_STAGE: "REVIEW",
    });
    const settings = await environment.agent.get("/api/v1/bank-reconciliation/settings").expect(200);
    expect(settings.body).toMatchObject({ stage: "SHADOW", environmentStage: "REVIEW", effectiveStage: "REVIEW" });
    const capabilities = await environment.agent.get("/api/v1/bank-reconciliation/capabilities").expect(200);
    expect(capabilities.body).toMatchObject({ enabled: true, stage: "REVIEW", canClose: false });
  }, 30_000);

  it("turns the company off again", async () => {
    const off = await agent
      .put("/api/v1/bank-reconciliation/settings")
      .set("X-CSRF-Token", csrf)
      .send({ stage: "OFF", expectedVersion: 3 })
      .expect(200);
    expect(off.body).toMatchObject({ stage: "OFF", version: 4, effectiveStage: "OFF" });
    expect((await agent.get("/api/v1/bank-reconciliation/capabilities").expect(200)).body.enabled).toBe(false);
    await agent.get("/api/v1/bank-statement-imports").expect(403);
  });
});
