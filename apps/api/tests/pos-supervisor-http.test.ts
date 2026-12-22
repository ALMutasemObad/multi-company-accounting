import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp, type AppServices } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import type { AuthStore, StoredSession } from "../src/auth/auth-store.js";
import { CompanyCapabilityService } from "../src/platform-subscriptions/company-capability-service.js";
import { hashToken } from "../src/auth/session-tokens.js";

const headers = { "X-POS-Expected-User-Id": "1", "X-POS-Expected-Company-Id": "2" };

function fixture(granted: string[]) {
  const session: StoredSession = { id: 3n, state: "AUTHENTICATED", userId: 1n, selectedCompanyId: 2n,
    csrfHash: hashToken("csrf-a"), expiresAt: new Date(Date.now() + 60_000), revokedAt: null };
  const auth = new AuthService({
    findSession: vi.fn(async () => ({ ...session })),
    hasPermission: vi.fn(async ({ code }: { code: string }) => granted.includes(code)),
  } as unknown as AuthStore, { verify: async () => false }, { preAuthTtlMinutes: 10, sessionTtlHours: 12,
    companyCapabilities: new CompanyCapabilityService({ findCompanyEntitlements: async (companyId) => ({
      companyId, subscriptionId: 5n, status: "ACTIVE", version: 1,
      plan: { code: "TEST", versionNumber: 1, displayName: "Fixture" }, moduleCodes: ["POS"],
    }) }),
  });
  const supervisorClose = vi.fn();
  const update = vi.fn(async () => ({ requireOpenShift: true, version: 1 }));
  const reference = { id: "4", code: "X-1", nameAr: "مرجع", nameEn: null };
  const createTerminal = vi.fn(async () => ({ ...reference, branch: reference, warehouse: reference, cashBankAccount: reference, isActive: true, version: 1 }));
  const app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false,
    PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12 } as Parameters<typeof createApp>[0], {
    auth, pos: {}, posShifts: { supervisorClose }, posSettings: { update, get: vi.fn() }, posTerminals: { create: createTerminal },
  } as unknown as AppServices);
  const send = (method: "post" | "put", path: string, body: object) => request(app)[method](`/api/v1${path}`)
    .set("Cookie", "sid=session-a").set(headers).set("X-CSRF-Token", "csrf-a").set("Idempotency-Key", "supervisor-key-1").send(body);
  return { send, supervisorClose, update, createTerminal };
}

describe("POS supervisor permission (ADR-105)", () => {
  it("refuses a cashier who only holds pos.shifts", async () => {
    const { send, supervisorClose, update } = fixture(["pos.view", "pos.checkout", "pos.shifts"]);
    await send("post", "/pos/shifts/5/supervisor-close", { countedCash: "1.0000", closingNote: "ملاحظة" }).expect(403);
    await send("put", "/pos/settings", { requireOpenShift: false, version: 1 }).expect(403);
    expect(supervisorClose).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("accepts pos.shifts.manage and rejects unknown settings", async () => {
    const { send, update } = fixture(["pos.shifts.manage"]);
    await send("put", "/pos/settings", { requireOpenShift: true, version: 0, companyId: "9" }).expect(400);
    await send("put", "/pos/settings", { requireOpenShift: true, version: 0 }).expect(200);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("POS terminal permission (ADR-107)", () => {
  const body = { nameAr: "كاشير المدخل", warehouseId: "4", cashBankAccountId: "5" };

  it("refuses a shift supervisor without pos.terminals.manage", async () => {
    const { send, createTerminal } = fixture(["pos.view", "pos.checkout", "pos.shifts", "pos.shifts.manage"]);
    await send("post", "/pos/terminals", body).expect(403);
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it("never takes the branch or code from the client", async () => {
    const { send, createTerminal } = fixture(["pos.terminals.manage"]);
    await send("post", "/pos/terminals", { ...body, branchId: "9" }).expect(400);
    await send("post", "/pos/terminals", { ...body, code: "POS-1" }).expect(400);
    await send("post", "/pos/terminals", body).expect(201);
    expect(createTerminal).toHaveBeenCalledWith(expect.objectContaining({ companyId: 2n, userId: 1n }),
      { nameAr: "كاشير المدخل", nameEn: null, warehouseId: 4n, cashBankAccountId: 5n }, "supervisor-key-1");
  });
});
