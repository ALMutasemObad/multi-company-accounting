import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { requestLogger } from "../src/operations/logger.js";
import { createConsolidationOwnershipRouter } from "../src/organizations/consolidation-ownership-router.js";
import type { ConsolidationOwnershipService } from "../src/organizations/consolidation-ownership-service.js";
import { ConsolidationError } from "../src/organizations/consolidation-ports.js";

function fixture(set = vi.fn(async () => ({ companyId: "5", ownershipPercent: "60.0000", version: 1, updatedAt: "2057-01-01T00:00:00.000Z" }))) {
  const auth = { authenticate: vi.fn(async () => ({ userId: 7n })) };
  const list = vi.fn(async () => ({ canManage: true, companies: [] }));
  const app = express();
  app.use(express.json());
  app.use(requestLogger(false));
  app.use(createConsolidationOwnershipRouter(auth as unknown as AuthService, { list, set } as unknown as ConsolidationOwnershipService));
  return { app, auth, list, set };
}

describe("ADR-124 ownership HTTP boundary", () => {
  it("reads without CSRF and writes with CSRF and a validated body", async () => {
    const { app, auth, list, set } = fixture();
    const read = await request(app).get("/organizations/1/ownership").set("Cookie", "sid=s");
    expect(read.status).toBe(200);
    expect(read.headers["cache-control"]).toBe("no-store");
    expect(list).toHaveBeenCalledWith(7n, 1n);
    expect(auth.authenticate).toHaveBeenLastCalledWith({ sid: "s", csrfToken: undefined, requireCsrf: false });
    const write = await request(app).put("/organizations/1/ownership").set("Cookie", "sid=s").set("X-CSRF-Token", "t")
      .send({ companyId: "5", ownershipPercent: "60.5", version: 2 });
    expect(write.status).toBe(200);
    expect(auth.authenticate).toHaveBeenLastCalledWith({ sid: "s", csrfToken: "t", requireCsrf: true });
    expect(set).toHaveBeenCalledWith(7n, 1n, { companyId: 5n, ownershipPercent: "60.5", version: 2 });
    for (const ownershipPercent of ["101", "60.12345", "-5", "abc"]) {
      expect((await request(app).put("/organizations/1/ownership").send({ companyId: "5", ownershipPercent })).status).toBe(400);
    }
  });

  it("maps refusals", async () => {
    const refuse = (reason: ConstructorParameters<typeof ConsolidationError>[0]) => fixture(vi.fn(async () => { throw new ConsolidationError(reason); }));
    const send = (app: express.Express) => request(app).put("/organizations/1/ownership").send({ companyId: "5", ownershipPercent: "60" });
    const conflict = await send(refuse("VERSION_CONFLICT").app);
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ code: "VERSION_CONFLICT", reason: "VERSION_CONFLICT" });
    expect((await send(refuse("ORGANIZATION_ACCESS_DENIED").app)).status).toBe(403);
    expect((await send(refuse("ORGANIZATION_NOT_FOUND").app)).status).toBe(404);
    const invalid = await send(refuse("OWNERSHIP_INVALID_PERCENT").app);
    expect(invalid.status).toBe(422);
    expect(invalid.body.reason).toBe("OWNERSHIP_INVALID_PERCENT");
  });
});
