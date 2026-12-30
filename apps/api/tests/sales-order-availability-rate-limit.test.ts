import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { AuthService } from "../src/auth/auth-service.js";
import type { AppConfig } from "../src/config.js";
import { OperationalMetrics } from "../src/operations/metrics.js";

const config: AppConfig = {
  NODE_ENV: "test", PORT: 3135, WEB_ORIGIN: "http://localhost:4185",
  SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12,
};

// ADR-180: the availability route sits behind the app-wide /api/v1 rate
// limiters mounted in app.ts before any router; CodeQL cannot see them from
// sales-order-router.ts, so this proves the limit reaches the route.
describe("sales-order availability is rate-limited by the app-wide limiter", () => {
  it("answers 429 once a session passes the general limit", async () => {
    const authorize = vi.fn().mockResolvedValue({ companyId: 1n, userId: 7n, sessionId: 1n });
    const availability = vi.fn().mockResolvedValue({ orderId: "1", orderStatus: "DRAFT", warehouseId: null, hasShortage: false, lines: [] });
    const app = createApp({ ...config, RATE_LIMIT_MAX: 1, RATE_LIMIT_NETWORK_MULTIPLIER: 3 }, {
      auth: { authorize } as unknown as AuthService,
      salesInvoices: {} as never,
      salesOrders: { availability } as never,
      metrics: new OperationalMetrics(),
    });
    await request(app).get("/api/v1/sales-orders/1/availability").set("Cookie", "sid=one").expect(200);
    const limited = await request(app).get("/api/v1/sales-orders/1/availability").set("Cookie", "sid=one");
    expect(limited.status).toBe(429);
    expect(availability).toHaveBeenCalledTimes(1);
  });
});
