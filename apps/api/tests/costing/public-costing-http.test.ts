import { readFile } from "node:fs/promises";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { AuthService } from "../../src/auth/auth-service.js";
import type { AuthStore } from "../../src/auth/auth-store.js";
import { CompanyCapabilityService } from "../../src/platform-subscriptions/company-capability-service.js";
import { CostingCardService, previewCosting, type CostingPreviewRequest } from "../../src/costing/costing-card-service.js";
import { PUBLIC_COSTING_RATE_LIMIT_MAX } from "../../src/costing/public-costing-router.js";
import { openApiResponseBodySchemas } from "../../src/generated/openapi-request-guards.js";

// ADR-170: the public costing calculator runs without a session, reads no
// company data, saves nothing and is rate limited per network address.
const body: CostingPreviewRequest = {
  calculationVersion: "costing-v1",
  objectKind: "PRODUCT",
  currencyCode: "SAR",
  outputQuantity: "100",
  outputUnitLabel: "وحدة",
  lines: [
    { clientLineId: "wood", label: "Wood", kind: "COMPONENT", traceability: "DIRECT", behavior: "VARIABLE", layer: "DIRECT", function: "MATERIAL", quantityPerOutput: "2", unitCost: "5", scrapRate: "0.05" },
    { clientLineId: "labor", label: "Labor", kind: "LABOR", traceability: "DIRECT", behavior: "VARIABLE", layer: "DIRECT", function: "LABOR", quantityPerOutput: "0.5", unitCost: "40" },
    { clientLineId: "setup", label: "Setup", kind: "BATCH_FIXED", traceability: "DIRECT", behavior: "FIXED", layer: "DIRECT", function: "OTHER", batchAmount: "1000" },
  ],
  pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.3", taxRate: "0.15" },
  breakEven: {},
  sensitivity: [{ id: "wood-up", label: "Wood +10%", adjustments: [{ clientLineId: "wood", unitCostMultiplier: "1.1" }] }],
};

function fixture() {
  const findSession = vi.fn(async () => null);
  const hasPermission = vi.fn(async () => true);
  const auth = new AuthService({ findSession, hasPermission } as unknown as AuthStore, { verify: async () => false }, {
    preAuthTtlMinutes: 10, sessionTtlHours: 12,
    companyCapabilities: new CompanyCapabilityService({ findCompanyEntitlements: async () => { throw new Error("entitlements read"); } }),
  });
  const prisma = new Proxy({}, { get: (_target, property) => { throw new Error(`database touched: ${String(property)}`); } });
  const costing = new CostingCardService(prisma as never);
  const list = vi.spyOn(costing, "list");
  const app = createApp({ NODE_ENV: "test", PORT: 3170, WEB_ORIGIN: "http://127.0.0.1:4270", SESSION_COOKIE_SECURE: false,
    PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12 }, { auth, costing });
  return { app, findSession, hasPermission, list };
}

const post = (app: ReturnType<typeof fixture>["app"], payload: unknown = body) =>
  request(app).post("/api/v1/public/costing/preview").set("Content-Type", "application/json").send(payload as object);

describe("public costing calculator (ADR-170)", () => {
  it("calculates without a session or CSRF token, matching the signed-in preview and the contract", async () => {
    const { app, findSession, hasPermission } = fixture();
    const response = await post(app);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(JSON.parse(JSON.stringify(previewCosting(body))));
    const contract = openApiResponseBodySchemas.previewPublicCosting[200].safeParse(response.body);
    expect(contract.success ? [] : contract.error.issues).toEqual([]);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(findSession).not.toHaveBeenCalled();
    expect(hasPermission).not.toHaveBeenCalled();
  });

  it("ignores a session cookie: it never looks the session up and returns no company or user data", async () => {
    const { app, findSession } = fixture();
    const response = await post(app).set("Cookie", "sid=some-signed-in-session");
    expect(response.status).toBe(200);
    expect(findSession).not.toHaveBeenCalled();
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toMatch(/companyId|userId|company|createdBy|"id":"[0-9]+"/u);
  });

  it("rejects bad input as 400 and engine rule failures as 422, without reading anything", async () => {
    const { app } = fixture();
    expect((await post(app, { ...body, lines: "nope" })).status).toBe(400);
    const rejected = await post(app, { ...body, outputQuantity: "0" });
    expect([400, 422]).toContain(rejected.status);
  });

  it("opens no other costing route: cards still need a session, other verbs and paths are not found", async () => {
    const { app, list } = fixture();
    expect((await request(app).get("/api/v1/costing/cards")).status).toBe(401);
    expect((await request(app).post("/api/v1/costing/preview").send(body)).status).toBe(401);
    expect(list).not.toHaveBeenCalled();
    expect((await request(app).get("/api/v1/public/costing/preview")).status).toBe(404);
    expect((await request(app).get("/api/v1/public/costing/cards")).status).toBe(404);
    expect((await request(app).post("/api/v1/public/costing/cards").send({ name: "x", calculation: body })).status).toBe(404);
  });

  it("is rate limited per network address", async () => {
    const { app } = fixture();
    for (let index = 0; index < PUBLIC_COSTING_RATE_LIMIT_MAX; index += 1) {
      expect((await post(app)).status).toBe(200);
    }
    const limited = await post(app);
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("keeps the router free of session, cookie and database access", async () => {
    const source = await readFile(new URL("../../src/costing/public-costing-router.ts", import.meta.url), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, "");
    expect(code).not.toMatch(/AuthService|authorize|cookie|PrismaClient|prisma|CostingCardService/u);
  });
});
