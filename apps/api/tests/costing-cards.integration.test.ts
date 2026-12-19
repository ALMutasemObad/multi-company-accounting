import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { CostingCardService } from "../src/costing/costing-card-service.js";
import { createDatabase } from "../src/database.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-061: the costing calculator's preview and saved cost cards.
const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const NAME = "IT-COSTING-CARD";

const calculation = (unitCost = "10") => ({
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "100",
  outputUnitLabel: "وحدة",
  lines: [
    {
      clientLineId: "material",
      label: "مادة",
      kind: "COMPONENT",
      traceability: "DIRECT",
      behavior: "VARIABLE",
      layer: "DIRECT",
      function: "MATERIAL",
      quantityPerOutput: "1",
      unitCost,
    },
    {
      clientLineId: "setup",
      label: "تجهيز",
      kind: "BATCH_FIXED",
      traceability: "DIRECT",
      behavior: "FIXED",
      layer: "DIRECT",
      function: "OTHER",
      batchAmount: "1000",
    },
    {
      clientLineId: "overhead",
      label: "غير مباشرة",
      kind: "PERCENT_OF_DIRECT",
      traceability: "INDIRECT",
      behavior: "VARIABLE",
      layer: "FULL",
      function: "OPERATIONS",
      percentageOfDirectRate: "0.20",
    },
  ],
  pricing: { method: "MARKUP_ON_COST", rate: "0.5" },
  breakEven: { netPricePerUnit: "36" },
});

describe.runIf(enabled)("costing calculator with MariaDB", () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
    await prisma!.costingCard.deleteMany({ where: { companyId, name: { startsWith: NAME } } });
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp(
      {
        NODE_ENV: "test",
        PORT: 3000,
        WEB_ORIGIN: "http://localhost:5173",
        SESSION_COOKIE_SECURE: false,
        PRE_AUTH_TTL_MINUTES: 10,
        SESSION_TTL_HOURS: 12,
        DATABASE_URL: databaseUrl,
      },
      { auth, costing: new CostingCardService(prisma!) },
    );
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf")).body.csrfToken;
    csrf = (
      await agent
        .post("/api/v1/auth/login")
        .set("X-CSRF-Token", csrf)
        .send({ email: "admin@mcap.local", password })
        .expect(200)
    ).body.csrfToken;
    const companies = await agent.get("/api/v1/auth/companies").expect(200);
    await agent
      .put("/api/v1/auth/context")
      .set("X-CSRF-Token", csrf)
      .send({ companyId: companies.body.data[0].id })
      .expect(204);
  });

  afterAll(async () => {
    if (companyId) await prisma!.costingCard.deleteMany({ where: { companyId, name: { startsWith: NAME } } });
    await prisma?.$disconnect();
  });

  it("previews without saving and reports break-even", async () => {
    const before = await prisma!.costingCard.count({ where: { companyId } });
    const preview = await agent
      .post("/api/v1/costing/preview")
      .set("X-CSRF-Token", csrf)
      .send(calculation())
      .expect(200);
    expect(preview.body.persisted).toBe(false);
    expect(preview.body.layers.fullPerOutput).toBe("24.0000");
    expect(preview.body.pricing.priceExTaxPerOutput).toBe("36.0000");
    expect(preview.body.breakEven.breakEvenUnits).toBe("50.000000");
    expect(await prisma!.costingCard.count({ where: { companyId } })).toBe(before);
  });

  it("rejects an invalid calculation with the engine's code", async () => {
    const bad = calculation();
    const lines: Array<Record<string, string>> = [...bad.lines];
    lines[0] = { ...lines[0]!, scrapRate: "1" };
    const response = await agent.post("/api/v1/costing/preview").set("X-CSRF-Token", csrf).send({ ...bad, lines }).expect(422);
    expect(response.body.reason).toBe("COSTING_SCRAP_RATE_OUT_OF_RANGE");
  });

  it("saves, recomputes, updates with a version check and archives a card", async () => {
    const created = await agent
      .post("/api/v1/costing/cards")
      .set("X-CSRF-Token", csrf)
      .send({ name: `${NAME} chair`, calculation: calculation() })
      .expect(201);
    expect(created.body.fullCostPerOutput).toBe("24.0000");
    expect(created.body.result.layers.fullPerOutput).toBe("24.0000");
    expect(created.body.calculation.lines).toHaveLength(3);
    const cardId = created.body.id as string;

    const listed = await agent.get("/api/v1/costing/cards").query({ search: NAME }).expect(200);
    expect(listed.body.data.map((card: { id: string }) => card.id)).toContain(cardId);

    const updated = await agent
      .patch(`/api/v1/costing/cards/${cardId}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 0, calculation: calculation("20") })
      .expect(200);
    expect(updated.body.version).toBe(1);
    expect(updated.body.fullCostPerOutput).toBe("36.0000");

    await agent
      .patch(`/api/v1/costing/cards/${cardId}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 0, name: "stale" })
      .expect(409);

    const archived = await agent
      .post(`/api/v1/costing/cards/${cardId}/archive`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 1 })
      .expect(200);
    expect(archived.body.status).toBe("ARCHIVED");
    await agent
      .patch(`/api/v1/costing/cards/${cardId}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 2, name: "x" })
      .expect(422);
    const restored = await agent
      .post(`/api/v1/costing/cards/${cardId}/restore`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 2 })
      .expect(200);
    expect(restored.body.status).toBe("ACTIVE");

    const audit = await prisma!.auditLog.count({ where: { companyId, entityType: "COSTING_CARD", entityId: cardId } });
    expect(audit).toBe(4);
  });

  it("keeps cards inside the company", async () => {
    await agent.get("/api/v1/costing/cards/999999999").expect(404);
  });
});
