import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { requestLogger } from "../src/operations/logger.js";
import { ConsolidationError } from "../src/organizations/consolidation-ports.js";
import { createConsolidationRouter } from "../src/organizations/consolidation-router.js";
import type { ConsolidationService } from "../src/organizations/consolidation-service.js";

function fixture(statement = vi.fn(async () => ({ statement: "FINANCIAL_POSITION" }))) {
  const auth = { authenticate: vi.fn(async () => ({ userId: 7n })) };
  const app = express();
  app.use(requestLogger(false));
  app.use(createConsolidationRouter(auth as unknown as AuthService, { statement } as unknown as ConsolidationService));
  return { app, auth, statement };
}

describe("ADR-121 consolidated statements HTTP boundary", () => {
  it("passes validated dates and currency to the service without CSRF", async () => {
    const { app, auth, statement } = fixture();
    const position = await request(app).get("/organizations/1/consolidated-statements/financial-position?asOf=2026-12-31&currencyCode=SAR").set("Cookie", "sid=s");
    expect(position.status).toBe(200);
    expect(position.headers["cache-control"]).toBe("no-store");
    expect(auth.authenticate).toHaveBeenCalledWith({ sid: "s", csrfToken: undefined, requireCsrf: false });
    expect(statement).toHaveBeenCalledWith(7n, 1n, { statement: "FINANCIAL_POSITION", asOf: "2026-12-31", currencyCode: "SAR" });
    const income = await request(app).get("/organizations/1/consolidated-statements/income-statement?dateFrom=2026-01-01&dateTo=2026-12-31").set("Cookie", "sid=s");
    expect(income.status).toBe(200);
    expect(statement).toHaveBeenLastCalledWith(7n, 1n, { statement: "INCOME_STATEMENT", dateFrom: "2026-01-01", dateTo: "2026-12-31", currencyCode: undefined });
    expect((await request(app).get("/organizations/1/consolidated-statements/financial-position?asOf=2026-13-01")).status).toBe(400);
    expect((await request(app).get("/organizations/1/consolidated-statements/financial-position?asOf=2026-12-31&currencyCode=sar")).status).toBe(400);
  });

  it("maps refusals", async () => {
    const { app } = fixture(vi.fn(async () => { throw new ConsolidationError("CONSOLIDATION_CURRENCY_NOT_AVAILABLE"); }));
    const response = await request(app).get("/organizations/1/consolidated-statements/financial-position?asOf=2026-12-31");
    expect(response.status).toBe(422);
    expect(response.body.reason).toBe("CONSOLIDATION_CURRENCY_NOT_AVAILABLE");
    const denied = fixture(vi.fn(async () => { throw new ConsolidationError("ORGANIZATION_ACCESS_DENIED"); }));
    expect((await request(denied.app).get("/organizations/1/consolidated-statements/income-statement?dateFrom=2026-01-01&dateTo=2026-01-31")).status).toBe(403);
  });
});
