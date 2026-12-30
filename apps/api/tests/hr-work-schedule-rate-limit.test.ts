import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { AuthService } from "../src/auth/auth-service.js";
import type { AppConfig } from "../src/config.js";
import { OperationalMetrics } from "../src/operations/metrics.js";

const config: AppConfig = {
  NODE_ENV: "test", PORT: 3134, WEB_ORIGIN: "http://localhost:4184",
  SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12,
};

// The work-schedule routes (ADR-053) sit behind the app-wide /api/v1 rate
// limiters mounted in app.ts before any router; CodeQL cannot see them from
// hr-router.ts, so this proves the limit reaches these routes.
describe("work-schedule routes are rate-limited by the app-wide limiter", () => {
  it("answers 429 once a session passes the general limit", async () => {
    const authorize = vi.fn().mockResolvedValue({ companyId: 1n, userId: 7n, sessionId: 1n });
    const list = vi.fn().mockResolvedValue({ data: [] });
    const app = createApp({ ...config, RATE_LIMIT_MAX: 1, RATE_LIMIT_NETWORK_MULTIPLIER: 3 }, {
      auth: { authorize } as unknown as AuthService,
      hr: {} as never, hrLeave: {} as never, hrLeaveRequests: {} as never, hrLeaveYears: {} as never, hrHolidays: {} as never,
      hrWorkSchedules: { list } as never,
      metrics: new OperationalMetrics(),
    });
    const agent = request(app);
    await agent.get("/api/v1/hr/work-schedules").set("Cookie", "sid=one").expect(200);
    const limited = await agent.get("/api/v1/hr/work-schedules").set("Cookie", "sid=one");
    expect(limited.status).toBe(429);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
