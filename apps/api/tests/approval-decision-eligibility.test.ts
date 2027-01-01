import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { AuthError } from "../src/auth/auth-service.js";
import { createApprovalRouter } from "../src/approvals/approval-router.js";
import { ApprovalError, ApprovalService } from "../src/approvals/approval-service.js";
import type {
  ApprovalSubjectPort,
  SupportedApprovalSubjectType,
} from "../src/approvals/approval-subject-port.js";
import { ApprovalDecisionEligibility } from "../src/approvals/approval-decision-eligibility.js";

// ADR-052 slice 1: decision eligibility in the approval engine. A subject
// without canDecide stays on approvals.decide alone; a subject with it (the
// leave adapter, once the per-company setting lands) admits an active
// company member the subject vouches for. Eligibility is checked inside the
// decision transaction, after the approval request row is locked.

const publicId = "cc8808e8-c9fd-4c31-92aa-f1a13db6d51a";
const context = { companyId: 7n, userId: 2n };

function harness(options: {
  subjectType: SupportedApprovalSubjectType;
  /** Company holding the approvals.decide role; null when nobody holds it. */
  decideCompanyId?: bigint | null;
  /** Company where the actor is an active member; null when nowhere. */
  memberCompanyId?: bigint | null;
  canDecide?: boolean | undefined;
  requestedById?: bigint;
  /** Permissions the subscription covers; all of them unless given. */
  subscribed?: string[];
  /** Permissions the actor's role holds in decideCompanyId. */
  permissions?: string[];
  request?: null | { status?: string; version?: number };
}) {
  const order: string[] = [];
  const auditDetails: Array<Record<string, unknown>> = [];
  const permissionWheres: Array<Record<string, unknown>> = [];
  const membershipWheres: Array<Record<string, unknown>> = [];
  const row = {
    id: 11n,
    publicId,
    companyId: context.companyId,
    subjectType: options.subjectType,
    subjectId: "subject-1",
    subjectVersion: 3,
    subjectSnapshotHashSha256: new Uint8Array(32),
    status: "PENDING",
    makerCheckerRequired: true,
    requestedById: options.requestedById ?? 9n,
    version: 0,
    createdAt: new Date("2026-12-30T00:00:00.000Z"),
    updatedAt: new Date("2026-12-30T00:00:00.000Z"),
    ...options.request,
  };
  const port: ApprovalSubjectPort = {
    request: vi.fn(async () => { throw new Error("unused"); }),
    approve: vi.fn(async () => { order.push("port.approve"); }),
    reject: vi.fn(async () => { order.push("port.reject"); }),
    ...(options.canDecide === undefined ? {} : {
      canDecide: vi.fn(async () => { order.push("port.canDecide"); return options.canDecide!; }),
    }),
  };
  const tx = {
    $queryRaw: vi.fn(async (sql: { text: string }) => { expect(sql.text).toContain("FOR UPDATE"); order.push("approval-request-lock"); return []; }),
    idempotencyRecord: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: 1n })),
      update: vi.fn(async () => ({})),
    },
    approvalRequest: {
      findFirst: vi.fn(async () => (options.request === null ? null : row)),
      updateMany: vi.fn(async () => { order.push("approval-request-update"); return { count: 1 }; }),
      findFirstOrThrow: vi.fn(async () => ({
        ...row,
        status: "APPROVED",
        version: 1,
        requestedBy: { id: row.requestedById, displayName: "Maker" },
        decisions: [],
      })),
    },
    userCompanyRole: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        permissionWheres.push(where);
        const { role } = where as { role: { permissions: { some: { permission: { code: string } } } } };
        const held = options.permissions ?? ["approvals.decide", "payroll.view"];
        return where.companyId === (options.decideCompanyId ?? null) && held.includes(role.permissions.some.permission.code) ? { roleId: 5n } : null;
      }),
    },
    userCompany: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        membershipWheres.push(where);
        return where.companyId === (options.memberCompanyId ?? null) ? { userId: context.userId } : null;
      }),
    },
    approvalDecision: { create: vi.fn(async () => ({})) },
    auditLog: {
      create: vi.fn(async ({ data }: { data: { details: Record<string, unknown> } }) => {
        auditDetails.push(data.details);
        return {};
      }),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const service = new ApprovalService(prisma as never, { [options.subjectType]: port } as never, new ApprovalDecisionEligibility({
    resolve: async (_companyId, permissions) => ({
      moduleCodes: [], permissions: permissions.filter((code) => options.subscribed?.includes(code) ?? true),
    }),
  }));
  return { service, port, order, auditDetails, permissionWheres, membershipWheres };
}

const approve = (service: ApprovalService) =>
  service.approve(context, publicId, { version: 0, idempotencyKey: "eligibility-key-1" });

describe("ADR-052 decision eligibility", () => {
  it.each([
    "FINANCIAL_CLOSE_RUN",
    "PAYROLL_RUN",
    "PROFESSIONAL_TIMESHEET",
    "EMPLOYEE_EXPENSE_CLAIM",
    "STOCK_COUNT_SESSION",
    "FIXED_ASSET_DISPOSAL",
    "PURCHASE_REQUEST",
  ] as const)("keeps %s on approvals.decide alone", async (subjectType) => {
    const denied = harness({ subjectType, memberCompanyId: context.companyId });
    await expect(approve(denied.service)).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
    expect(denied.port.approve).not.toHaveBeenCalled();

    const allowed = harness({ subjectType, decideCompanyId: context.companyId });
    await approve(allowed.service);
    expect(allowed.port.approve).toHaveBeenCalledOnce();
    expect(allowed.auditDetails[0]).toMatchObject({ eligibilityBasis: "APPROVALS_DECIDE" });
  });

  it("admits a member the subject vouches for, after the approval lock", async () => {
    const { service, port, order, auditDetails } = harness({
      subjectType: "LEAVE_REQUEST",
      memberCompanyId: context.companyId,
      canDecide: true,
    });
    await approve(service);
    expect(order).toEqual(["approval-request-lock", "port.canDecide", "approval-request-update", "port.approve"]);
    expect(port.canDecide).toHaveBeenCalledWith(
      expect.anything(),
      context,
      expect.objectContaining({ subjectId: "subject-1", subjectVersion: 3 }),
    );
    expect(auditDetails[0]).toMatchObject({ eligibilityBasis: "MANAGER" });
  });

  it("rejects through the same eligibility check", async () => {
    const { service, port, auditDetails } = harness({
      subjectType: "LEAVE_REQUEST",
      memberCompanyId: context.companyId,
      canDecide: true,
    });
    await service.reject(context, publicId, {
      version: 0,
      reason: "الفريق ناقص في هذه الفترة",
      idempotencyKey: "eligibility-key-2",
    });
    expect(port.reject).toHaveBeenCalledOnce();
    expect(auditDetails[0]).toMatchObject({ eligibilityBasis: "MANAGER" });
  });

  it("denies when canDecide refuses, and when membership is inactive", async () => {
    const refused = harness({
      subjectType: "LEAVE_REQUEST",
      memberCompanyId: context.companyId,
      canDecide: false,
    });
    await expect(approve(refused.service)).rejects.toBeInstanceOf(ApprovalError);
    expect(refused.port.approve).not.toHaveBeenCalled();

    const inactive = harness({
      subjectType: "LEAVE_REQUEST",
      memberCompanyId: null,
      canDecide: true,
    });
    await expect(approve(inactive.service)).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
    expect(inactive.port.canDecide).not.toHaveBeenCalled();
  });

  it("does not count a role or membership from another company", async () => {
    const otherCompany = harness({
      subjectType: "LEAVE_REQUEST",
      decideCompanyId: 8n,
      memberCompanyId: 8n,
      canDecide: true,
    });
    await expect(approve(otherCompany.service)).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
    expect(otherCompany.permissionWheres[0]).toMatchObject({ companyId: context.companyId, userId: context.userId });
    expect(otherCompany.membershipWheres[0]).toMatchObject({ companyId: context.companyId, userId: context.userId });
  });

  it("never lets the maker decide, even when the subject vouches for them", async () => {
    const maker = harness({
      subjectType: "LEAVE_REQUEST",
      memberCompanyId: context.companyId,
      canDecide: true,
      requestedById: context.userId,
    });
    await expect(approve(maker.service)).rejects.toMatchObject({ reason: "MAKER_CHECKER_VIOLATION" });
    expect(maker.port.approve).not.toHaveBeenCalled();
  });

  it.each(["approve", "reject"] as const)("refuses to %s in a company whose subscription has no approvals", async (action) => {
    for (const actor of [{ decideCompanyId: context.companyId }, { memberCompanyId: context.companyId }]) {
      const { service, port, permissionWheres } = harness({ subjectType: "LEAVE_REQUEST", canDecide: true, subscribed: ["payroll.view"], ...actor });
      await expect(action === "approve" ? approve(service) : service.reject(context, publicId, {
        version: 0, reason: "الفريق ناقص في هذه الفترة", idempotencyKey: "eligibility-key-3",
      })).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
      expect(port.canDecide).not.toHaveBeenCalled();
      expect(port[action]).not.toHaveBeenCalled();
      expect(permissionWheres).toEqual([]);
    }
  });

  it("tells an ineligible actor nothing about the request", async () => {
    for (const request of [null, { version: 9 }, { status: "APPROVED" }, {}]) {
      for (const subject of [{ subjectType: "LEAVE_REQUEST", canDecide: false }, { subjectType: "PURCHASE_REQUEST" }, { subjectType: "PAYROLL_RUN" }] as const) {
        const { service } = harness({ ...subject, memberCompanyId: context.companyId, requestedById: context.userId, request });
        await expect(approve(service)).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
        await expect(service.reject(context, publicId, { version: 0, reason: "x", idempotencyKey: "eligibility-key-4" })).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
      }
    }
    const eligible = (request: null | { version?: number; status?: string }) => approve(harness({ subjectType: "PURCHASE_REQUEST", decideCompanyId: context.companyId, request }).service);
    await expect(eligible(null)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(eligible({ version: 9 })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await expect(eligible({ status: "APPROVED" })).rejects.toMatchObject({ reason: "INVALID_STATE" });
  });

  it("needs payroll.view as well for a payroll run, in the role and in the subscription", async () => {
    const payroll = { subjectType: "PAYROLL_RUN", decideCompanyId: context.companyId } as const;
    for (const missing of [{ permissions: ["approvals.decide"] }, { subscribed: ["approvals.decide"] }]) {
      const { service, port } = harness({ ...payroll, ...missing });
      await expect(approve(service)).rejects.toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
      expect(port.approve).not.toHaveBeenCalled();
    }
  });

  it("keeps payroll rejection notes out of the shared record", async () => {
    const { service, port, auditDetails } = harness({ subjectType: "PAYROLL_RUN", decideCompanyId: context.companyId });
    await service.reject(context, publicId, { version: 0, reason: "راتب فلان خاطئ", idempotencyKey: "eligibility-key-5" });
    expect(port.reject).toHaveBeenCalledWith(expect.anything(), context, expect.objectContaining({ reason: "Payroll returned for correction." }));
    expect(auditDetails[0]).toMatchObject({ reason: "Payroll returned for correction." });
  });

  it("does not consult canDecide for an approvals.decide holder", async () => {
    const holder = harness({
      subjectType: "LEAVE_REQUEST",
      decideCompanyId: context.companyId,
      canDecide: false,
    });
    await approve(holder.service);
    expect(holder.port.canDecide).not.toHaveBeenCalled();
    expect(holder.auditDetails[0]).toMatchObject({ eligibilityBasis: "APPROVALS_DECIDE" });
  });
});

describe("ADR-052 decision routes", () => {
  function app(options: { companyId?: bigint | null; refusal?: Error } = {}) {
    const session = { sessionId: 1n, userId: context.userId, companyId: options.companyId === undefined ? context.companyId : options.companyId };
    const authorize = vi.fn();
    const authenticate = vi.fn(async () => session);
    const decide = vi.fn(async () => { if (options.refusal) throw options.refusal; return { approvalRequest: { status: "APPROVED" } }; });
    const approvals = { get: vi.fn(), approve: decide, reject: decide };
    const server = express();
    server.use(express.json());
    server.use(createApprovalRouter({ authorize, authenticate } as never, approvals as never));
    server.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error instanceof AuthError ? 403 : 500).json({});
    });
    return { server, approvals, authorize, authenticate, decide };
  }

  const send = (server: express.Express, action: "approve" | "reject") =>
    request(server)
      .post(`/approval-requests/${publicId}/${action}`)
      .set("Cookie", "sid=test-session")
      .set("X-CSRF-Token", "csrf")
      .set("Idempotency-Key", "route-eligibility-key")
      .send(action === "approve" ? { version: 0 } : { version: 0, reason: "سبب رفض طويل بما يكفي" });

  it.each(["approve", "reject"] as const)("leaves who may %s to the service, for a signed-in user with CSRF", async (action) => {
    const { server, approvals, authorize, authenticate, decide } = app();
    await send(server, action).expect(200);
    expect(authenticate).toHaveBeenCalledWith({ sid: "test-session", csrfToken: "csrf", requireCsrf: true });
    expect(decide).toHaveBeenCalledWith({ sessionId: 1n, ...context }, publicId, expect.objectContaining({ version: 0 }));
    expect(authorize).not.toHaveBeenCalled();
    expect(approvals.get).not.toHaveBeenCalled();
  });

  it.each(["approve", "reject"] as const)("answers 403 when the service refuses to %s", async (action) => {
    const { server } = app({ refusal: new ApprovalError("DECISION_NOT_ALLOWED") });
    const response = await send(server, action).expect(403);
    expect(response.body).toMatchObject({ reason: "DECISION_NOT_ALLOWED" });
  });

  it("refuses a session that has not chosen a company", async () => {
    const { server, decide } = app({ companyId: null });
    await send(server, "approve").expect(403);
    expect(decide).not.toHaveBeenCalled();
  });
});
