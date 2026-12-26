import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { requestLogger } from "../src/operations/logger.js";
import { IntercompanyError } from "../src/organizations/intercompany-ports.js";
import { createIntercompanyRouter } from "../src/organizations/intercompany-router.js";
import type { IntercompanyService } from "../src/organizations/intercompany-service.js";

function fixture(overrides: Record<string, unknown> = {}) {
  const auth = { authenticate: vi.fn(async () => ({ userId: 7n })) };
  const service = {
    overview: vi.fn(async () => ({ asOf: "2026-12-26", canManage: true, companies: [], links: [], pairs: [] })),
    options: vi.fn(async () => ({ companyId: "2", canLinkCustomers: true, canLinkSuppliers: true, customers: [], suppliers: [] })),
    setCounterparty: vi.fn(async () => ({ link: null })),
    ...overrides,
  };
  const app = express();
  app.use(express.json());
  app.use(requestLogger(false));
  app.use(createIntercompanyRouter(auth as unknown as AuthService, service as unknown as IntercompanyService));
  return { app, auth, service };
}

describe("ADR-120 intercompany HTTP boundary", () => {
  it("reads the overview for a valid date without CSRF and refuses impossible dates", async () => {
    const { app, auth, service } = fixture();
    const ok = await request(app).get("/organizations/1/intercompany?asOf=2026-12-26").set("Cookie", "sid=s");
    expect(ok.status).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(auth.authenticate).toHaveBeenCalledWith({ sid: "s", csrfToken: undefined, requireCsrf: false });
    expect(service.overview).toHaveBeenCalledWith(7n, 1n, "2026-12-26");
    const bad = await request(app).get("/organizations/1/intercompany?asOf=2026-02-30").set("Cookie", "sid=s");
    expect(bad.status).toBe(400);
  });

  it("requires CSRF for writes, parses ids through the generated guard and maps refusals", async () => {
    const setCounterparty = vi.fn(async () => { throw new IntercompanyError("INTERCOMPANY_PARTY_IN_USE"); });
    const { app, auth } = fixture({ setCounterparty });
    const response = await request(app).put("/organizations/1/intercompany/counterparties")
      .set("Cookie", "sid=s").set("X-CSRF-Token", "t")
      .send({ companyId: "2", counterpartyCompanyId: "3", customerId: "10", supplierId: null });
    expect(auth.authenticate).toHaveBeenCalledWith({ sid: "s", csrfToken: "t", requireCsrf: true });
    expect(setCounterparty).toHaveBeenCalledWith(7n, 1n, { companyId: 2n, counterpartyCompanyId: 3n, customerId: 10n, supplierId: null });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "BUSINESS_RULE_VIOLATION", reason: "INTERCOMPANY_PARTY_IN_USE" });

    const extra = await request(app).put("/organizations/1/intercompany/counterparties")
      .set("Cookie", "sid=s").set("X-CSRF-Token", "t")
      .send({ companyId: "2", counterpartyCompanyId: "3", customerId: null, supplierId: null, amount: "1" });
    expect(extra.status).toBe(400);
  });

  it("maps a missing permission to 403", async () => {
    const options = vi.fn(async () => { throw new IntercompanyError("INTERCOMPANY_PERMISSION_REQUIRED"); });
    const { app } = fixture({ options });
    const response = await request(app).get("/organizations/1/intercompany/options?companyId=2").set("Cookie", "sid=s");
    expect(response.status).toBe(403);
    expect(options).toHaveBeenCalledWith(7n, 1n, 2n);
  });
});
