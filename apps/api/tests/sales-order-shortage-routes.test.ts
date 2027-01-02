import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { AuthError, type AuthService } from "../src/auth/auth-service.js";
import type { AppConfig } from "../src/config.js";
import { OperationalMetrics } from "../src/operations/metrics.js";

const config: AppConfig = {
  NODE_ENV: "test", PORT: 3136, WEB_ORIGIN: "http://localhost:4186",
  SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12,
};
const actor = { companyId: 1n, userId: 7n, sessionId: 1n };
const reason = "التوريد يصل غدًا من المورد";

function build(authorize: (input: { permission: string }) => Promise<typeof actor>, limits: Partial<AppConfig> = {}) {
  const service = { confirm: vi.fn().mockRejectedValue(new AuthError("FORBIDDEN")), settings: vi.fn().mockRejectedValue(new AuthError("FORBIDDEN")), updateSettings: vi.fn().mockRejectedValue(new AuthError("FORBIDDEN")) };
  const spy = vi.fn(authorize);
  const app = createApp({ ...config, ...limits }, {
    auth: { authorize: spy } as unknown as AuthService,
    salesInvoices: {} as never, salesOrders: service as never, metrics: new OperationalMetrics(),
  });
  return { app, service, asked: () => spy.mock.calls.map(([input]) => input.permission) };
}

// ADR-181: who may override a shortage is decided before the order is touched.
describe("sales order shortage routes (ADR-181)", () => {
  it("does not ask for the override right when no reason is sent", async () => {
    const { app, service, asked } = build(async () => actor);
    await request(app).post("/api/v1/sales-orders/5/confirm").send({ version: 1 });
    expect(asked()).toEqual(["sales_orders.manage"]);
    expect(service.confirm).toHaveBeenCalledWith(actor, 5n, 1, undefined);
  });

  it("passes the trimmed reason on when both rights are held", async () => {
    const { app, service, asked } = build(async () => actor);
    await request(app).post("/api/v1/sales-orders/5/confirm").send({ version: 1, shortageOverrideReason: `  ${reason}  ` });
    expect(asked()).toEqual(["sales_orders.manage", "sales_orders.override_shortage"]);
    expect(service.confirm).toHaveBeenCalledWith(actor, 5n, 1, reason);
  });

  it("refuses an override without the right, or held in another session or company", async () => {
    const denied = build(async ({ permission }) => {
      if (permission === "sales_orders.override_shortage") throw new AuthError("FORBIDDEN");
      return actor;
    });
    await request(denied.app).post("/api/v1/sales-orders/5/confirm").send({ version: 1, shortageOverrideReason: reason }).expect(403);
    expect(denied.service.confirm).not.toHaveBeenCalled();
    for (const other of [{ companyId: 2n }, { userId: 8n }, { sessionId: 2n }]) {
      const switched = build(async ({ permission }) => permission === "sales_orders.override_shortage" ? { ...actor, ...other } : actor);
      await request(switched.app).post("/api/v1/sales-orders/5/confirm").send({ version: 1, shortageOverrideReason: reason }).expect(403);
      expect(switched.service.confirm).not.toHaveBeenCalled();
    }
  });

  it("rejects a reason that is too short or too long", async () => {
    const { app, service } = build(async () => actor);
    for (const shortageOverrideReason of ["قصير", "   قصير      ", "س".repeat(501)]) {
      await request(app).post("/api/v1/sales-orders/5/confirm").send({ version: 1, shortageOverrideReason }).expect(400);
    }
    expect(service.confirm).not.toHaveBeenCalled();
  });

  it("reads the setting with the view right and changes it with settings.manage", async () => {
    const { app, asked } = build(async () => actor);
    await request(app).get("/api/v1/sales-order-settings");
    await request(app).put("/api/v1/sales-order-settings").send({ blockConfirmOnShortage: true, version: 0 });
    expect(asked()).toEqual(["sales_orders.view", "settings.manage"]);
  });

  // CodeQL cannot see the app-wide limiters from the router; this proves they reach these routes.
  it.each([
    ["get", "/api/v1/sales-order-settings", undefined],
    ["put", "/api/v1/sales-order-settings", { blockConfirmOnShortage: true, version: 0 }],
    ["post", "/api/v1/sales-orders/5/confirm", { version: 1, shortageOverrideReason: reason }],
  ] as const)("answers 429 on %s %s past the general limit", async (method, path, body) => {
    const { app } = build(async () => actor, { RATE_LIMIT_MAX: 1, RATE_LIMIT_NETWORK_MULTIPLIER: 3 });
    const call = () => request(app)[method](path).set("Cookie", "sid=one").send(body);
    expect((await call()).status).not.toBe(429);
    expect((await call()).status).toBe(429);
  });
});
