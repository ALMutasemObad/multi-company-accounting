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
    idempotencyRecord: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: 1n })),
      update: vi.fn(async () => ({})),
    },
    approvalRequest: {
      findFirst: vi.fn(async () => row),
      updateMany: vi.fn(async () => { order.push("approval-request-lock"); return { count: 1 }; }),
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
        return where.companyId === (options.decideCompanyId ?? null) ? { roleId: 5n } : null;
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
    approvalRequest: { findFirst: vi.fn(async () => ({ subjectType: options.subjectType })) },
  };
  const service = new ApprovalService(prisma as never, { [options.subjectType]: port } as never);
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
    expect(order).toEqual(["approval-request-lock", "port.canDecide", "port.approve"]);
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
  function app(subjectType: SupportedApprovalSubjectType, decideHolder: boolean) {
    const authorize = vi.fn(async ({ permission }: { permission: string }) => {
      if (permission === "approvals.decide" && !decideHolder) throw new AuthError("FORBIDDEN");
      return { sessionId: 1n, companyId: context.companyId, userId: context.userId };
    });
    const authenticate = vi.fn(async () => ({
      sessionId: 1n,
      companyId: context.companyId,
      userId: context.userId,
    }));
    const approvals = {
      get: vi.fn(async () => ({ approvalRequest: { subjectType } })),
      approve: vi.fn(async () => ({ approvalRequest: { status: "APPROVED" } })),
      reject: vi.fn(async () => ({ approvalRequest: { status: "REJECTED" } })),
    };
    const server = express();
    server.use(express.json());
    server.use(createApprovalRouter({ authorize, authenticate } as never, approvals as never));
    server.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error instanceof AuthError ? 403 : 500).json({});
    });
    return { server, approvals, authorize };
  }

  const decide = (server: express.Express, action: "approve" | "reject") =>
    request(server)
      .post(`/approval-requests/${publicId}/${action}`)
      .set("Cookie", "sid=test-session")
      .set("X-CSRF-Token", "csrf")
      .set("Idempotency-Key", "route-eligibility-key")
      .send(action === "approve" ? { version: 0 } : { version: 0, reason: "سبب رفض طويل بما يكفي" });

  it("lets an authenticated member reach the service for a leave request", async () => {
    const { server, approvals } = app("LEAVE_REQUEST", false);
    await decide(server, "approve").expect(200);
    expect(approvals.approve).toHaveBeenCalledOnce();
    await decide(server, "reject").expect(200);
    expect(approvals.reject).toHaveBeenCalledOnce();
  });

  it("keeps every other subject at 403 without approvals.decide", async () => {
    const { server, approvals } = app("PURCHASE_REQUEST", false);
    await decide(server, "approve").expect(403);
    expect(approvals.approve).not.toHaveBeenCalled();
  });

  it("still requires payroll.view for a payroll decision", async () => {
    const { server, authorize } = app("PAYROLL_RUN", true);
    await decide(server, "approve").expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "payroll.view" }));
  });
});
