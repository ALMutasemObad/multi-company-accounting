import {
  Prisma,
  type ApprovalDecision,
  type ApprovalRequest,
  type PrismaClient,
  type User,
} from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import type {
  ApprovalSubjectPort,
  ApprovalSubjectPorts,
  ApprovalSubjectReference,
  SupportedApprovalSubjectType,
} from "./approval-subject-port.js";
import { approvalWorkflow } from "./approval-workflow.js";
import type { OutboxAppender } from "../outbox/outbox.js";
import {
  APPROVAL_REQUEST_AGGREGATE,
  APPROVAL_REQUEST_CREATED,
  APPROVAL_REQUEST_DECIDED,
} from "../notifications/notification-events.js";

export type ApprovalFailureReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "MAKER_CHECKER_VIOLATION"
  | "REJECTION_REASON_REQUIRED"
  | "NOT_REQUESTER"
  | "DECISION_NOT_ALLOWED"
  | "CANCEL_NOT_SUPPORTED"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class ApprovalError extends Error {
  constructor(public readonly reason: ApprovalFailureReason) {
    super(reason);
  }
}

type Person = Pick<User, "id" | "displayName">;

export type ApprovalRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export type ApprovalRequestCounts = {
  counts: Record<ApprovalRequestStatus, number>;
  total: number;
};

const APPROVAL_STATUSES: ApprovalRequestStatus[] = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"];

// ADR-134: the list and the counts share one scope builder so the badge can
// never see a wider or narrower set than the tab it labels.
function approvalScopeWhere(context: ActorContext, input: {
  subjectType?: SupportedApprovalSubjectType | undefined;
  subjectId?: string | undefined;
}) {
  return {
    companyId: context.companyId,
    ...(input.subjectType ? { subjectType: input.subjectType } : {}),
    ...(input.subjectId ? { subjectId: input.subjectId } : {}),
  };
}
type DecisionView = ApprovalDecision & { actor: Person };
type ApprovalRequestView = ApprovalRequest & {
  requestedBy: Person;
  decisions: DecisionView[];
};

const hashHex = (value: Uint8Array) => Buffer.from(value).toString("hex");
const activeSubjectKey = (subjectType: SupportedApprovalSubjectType, subjectId: string) => `${subjectType}:${subjectId}`;

function serializeApproval(request: ApprovalRequestView) {
  const decision = request.decisions[0];
  return {
    id: request.publicId,
    subjectType: request.subjectType,
    subjectId: request.subjectId,
    subjectVersion: request.subjectVersion,
    subjectSnapshotHashSha256: hashHex(request.subjectSnapshotHashSha256),
    status: request.status,
    makerCheckerRequired: request.makerCheckerRequired,
    requestedBy: {
      id: request.requestedBy.id.toString(),
      displayName: request.requestedBy.displayName,
    },
    decision: decision ? {
      type: decision.decision,
      actor: { id: decision.actor.id.toString(), displayName: decision.actor.displayName },
      reason: decision.reason,
      decidedAt: decision.decidedAt.toISOString(),
    } : null,
    version: request.version,
    createdAt: request.createdAt.toISOString(),
    updatedAt: request.updatedAt.toISOString(),
  };
}

export class ApprovalService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly ports: ApprovalSubjectPorts,
    // ADR-072: optional so callers without notifications keep working.
    private readonly outbox?: OutboxAppender,
  ) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(context: ActorContext, input: {
    page: number;
    pageSize: number;
    status?: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | undefined;
    subjectType?: SupportedApprovalSubjectType | undefined;
    subjectId?: string | undefined;
  }) {
    const where = {
      ...approvalScopeWhere(context, input),
      ...(input.status ? { status: input.status } : {}),
    };
    return this.prisma.$transaction(async (tx) => {
      const [rows, total] = await Promise.all([
        tx.approvalRequest.findMany({
          where,
          include: this.include(),
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        tx.approvalRequest.count({ where }),
      ]);
      return {
        data: rows.map(serializeApproval),
        meta: {
          page: input.page,
          pageSize: input.pageSize,
          total,
          totalPages: Math.ceil(total / input.pageSize),
        },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  // ADR-134: one groupBy over the list scope, zero-filled for every status.
  async counts(context: ActorContext, input: {
    subjectType?: SupportedApprovalSubjectType | undefined;
    subjectId?: string | undefined;
  }): Promise<ApprovalRequestCounts> {
    const grouped = await this.prisma.approvalRequest.groupBy({
      by: ["status"],
      where: approvalScopeWhere(context, input),
      _count: { _all: true },
    });
    const counts = Object.fromEntries(
      APPROVAL_STATUSES.map((status) => [status, 0]),
    ) as Record<ApprovalRequestStatus, number>;
    for (const row of grouped) counts[row.status as ApprovalRequestStatus] = row._count._all;
    return { counts, total: APPROVAL_STATUSES.reduce((sum, status) => sum + counts[status], 0) };
  }

  async get(context: ActorContext, publicId: string) {
    const request = await this.prisma.approvalRequest.findFirst({
      where: { publicId, companyId: context.companyId },
      include: this.include(),
    });
    if (!request) throw new ApprovalError("NOT_FOUND");
    return { approvalRequest: serializeApproval(request) };
  }

  async request(
    context: ActorContext,
    input: {
      subjectType: SupportedApprovalSubjectType;
      subjectId: string;
      subjectVersion: number;
      idempotencyKey: string;
    },
  ) {
    return this.executeCommand(context, "REQUEST_APPROVAL", input.idempotencyKey, {
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      subjectVersion: input.subjectVersion,
    }, async (tx) => {
      const port = this.ports[input.subjectType];
      if (!port) throw new ApprovalError("INVALID_STATE");
      const subject = await port.request(tx, context, {
        subjectId: input.subjectId,
        expectedVersion: input.subjectVersion,
      });
      const request = await tx.approvalRequest.create({
        data: {
          companyId: context.companyId,
          subjectType: input.subjectType,
          subjectId: subject.subjectId,
          subjectVersion: subject.subjectVersion,
          subjectSnapshotHashSha256: Buffer.from(subject.subjectSnapshotHashSha256),
          requestedById: context.userId,
          makerCheckerRequired: true,
          activeSubjectKey: activeSubjectKey(input.subjectType, subject.subjectId),
        },
      });
      await this.audit(tx, context, "APPROVAL_REQUEST_CREATED", request.publicId, {
        subjectType: input.subjectType,
        subjectId: subject.subjectId,
        makerCheckerRequired: true,
      });
      await this.outbox?.append(tx, {
        eventType: APPROVAL_REQUEST_CREATED,
        schemaVersion: 1,
        aggregateType: APPROVAL_REQUEST_AGGREGATE,
        aggregateId: request.publicId,
        companyId: context.companyId,
        payload: { approvalPublicId: request.publicId },
      });
      return this.loadResponse(tx, context.companyId, request.id);
    });
  }

  approve(
    context: ActorContext,
    publicId: string,
    input: { version: number; idempotencyKey: string },
  ) {
    return this.decide(context, publicId, {
      ...input,
      decision: "APPROVE",
      reason: null,
    });
  }

  async reject(
    context: ActorContext,
    publicId: string,
    input: { version: number; reason: string; idempotencyKey: string },
  ) {
    const subject = await this.prisma.approvalRequest.findFirst({ where: { publicId, companyId: context.companyId }, select: { subjectType: true } });
    if (!subject) throw new ApprovalError("NOT_FOUND");
    // Payroll rejection notes must not put an owner's salary details into the shared inbox or audit.
    const reason = subject.subjectType === "PAYROLL_RUN" ? "Payroll returned for correction." : input.reason.trim();
    if (reason.length < 10) throw new ApprovalError("REJECTION_REASON_REQUIRED");
    return this.decide(context, publicId, {
      version: input.version,
      idempotencyKey: input.idempotencyKey,
      decision: "REJECT",
      reason,
    });
  }

  /**
   * ADR-005 amendment: the maker withdraws a pending request. It is not a decision, so no
   * decision row is written, and it is found by subject because a maker may lack the inbox.
   */
  cancel(
    context: ActorContext,
    input: { subjectType: SupportedApprovalSubjectType; subjectId: string; subjectVersion: number; idempotencyKey: string },
  ) {
    const { idempotencyKey, ...subjectInput } = input;
    return this.executeCommand(context, "CANCEL_APPROVAL", idempotencyKey, subjectInput, async (tx) => {
      const request = await tx.approvalRequest.findFirst({
        where: { companyId: context.companyId, activeSubjectKey: activeSubjectKey(input.subjectType, input.subjectId) },
      });
      if (!request) throw new ApprovalError("NOT_FOUND");
      if (request.requestedById !== context.userId) throw new ApprovalError("NOT_REQUESTER");
      if (request.status !== "PENDING") throw new ApprovalError("INVALID_STATE");
      if (request.subjectVersion !== input.subjectVersion) throw new ApprovalError("VERSION_CONFLICT");
      const port = this.ports[input.subjectType];
      if (!port?.cancel) throw new ApprovalError("CANCEL_NOT_SUPPORTED");
      const changed = await tx.approvalRequest.updateMany({
        where: { id: request.id, companyId: context.companyId, status: "PENDING", version: request.version },
        data: { status: approvalWorkflow.transition(request.status, "CANCEL"), activeSubjectKey: null, version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new ApprovalError("VERSION_CONFLICT");
      await port.cancel(tx, context, {
        subjectId: request.subjectId,
        subjectVersion: request.subjectVersion,
        subjectSnapshotHashSha256: request.subjectSnapshotHashSha256,
      });
      await this.audit(tx, context, "APPROVAL_REQUEST_CANCELLED", request.publicId, {
        subjectType: request.subjectType,
        subjectId: request.subjectId,
      });
      return this.loadResponse(tx, context.companyId, request.id);
    });
  }

  private decide(
    context: ActorContext,
    publicId: string,
    input: {
      version: number;
      idempotencyKey: string;
      decision: "APPROVE" | "REJECT";
      reason: string | null;
    },
  ) {
    return this.executeCommand(context, `${input.decision}_APPROVAL`, input.idempotencyKey, {
      publicId,
      version: input.version,
      decision: input.decision,
      reason: input.reason,
    }, async (tx) => {
      const request = await tx.approvalRequest.findFirst({
        where: { publicId, companyId: context.companyId },
      });
      if (!request) throw new ApprovalError("NOT_FOUND");
      if (request.version !== input.version) throw new ApprovalError("VERSION_CONFLICT");
      if (request.status !== "PENDING") throw new ApprovalError("INVALID_STATE");
      if (request.makerCheckerRequired && request.requestedById === context.userId) {
        throw new ApprovalError("MAKER_CHECKER_VIOLATION");
      }

      const next = approvalWorkflow.transition(request.status, input.decision);
      const changed = await tx.approvalRequest.updateMany({
        where: {
          id: request.id,
          companyId: context.companyId,
          status: "PENDING",
          version: input.version,
        },
        data: {
          status: next,
          activeSubjectKey: null,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new ApprovalError("VERSION_CONFLICT");

      const port = this.ports[request.subjectType];
      if (!port) throw new ApprovalError("INVALID_STATE");
      const subject = {
        subjectId: request.subjectId,
        subjectVersion: request.subjectVersion,
        subjectSnapshotHashSha256: request.subjectSnapshotHashSha256,
      };
      // ADR-052: eligibility is verified here, inside the decision
      // transaction and after the approval request row above is locked, so
      // subject reads in canDecide follow the approved lock order
      // (idempotency record, approval request, then subject locks in
      // approve/reject). Either approvals.decide or the subject's own
      // canDecide admits the actor; a subject without canDecide stays on
      // approvals.decide alone. Throwing rolls the status change back.
      const eligibilityBasis = await this.decisionEligibility(tx, context, port, subject);
      if (!eligibilityBasis) throw new ApprovalError("DECISION_NOT_ALLOWED");
      if (input.decision === "APPROVE") await port.approve(tx, context, subject);
      else await port.reject(tx, context, { ...subject, reason: input.reason! });

      await tx.approvalDecision.create({
        data: {
          companyId: context.companyId,
          approvalRequestId: request.id,
          decision: input.decision,
          actorUserId: context.userId,
          reason: input.reason,
        },
      });
      await this.audit(tx, context, `APPROVAL_REQUEST_${next}`, request.publicId, {
        subjectType: request.subjectType,
        subjectId: request.subjectId,
        decision: input.decision,
        // ADR-052: record in which capacity the actor decided.
        eligibilityBasis,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      await this.outbox?.append(tx, {
        eventType: APPROVAL_REQUEST_DECIDED,
        schemaVersion: 1,
        aggregateType: APPROVAL_REQUEST_AGGREGATE,
        aggregateId: request.publicId,
        companyId: context.companyId,
        payload: { approvalPublicId: request.publicId, decision: input.decision },
      });
      return this.loadResponse(tx, context.companyId, request.id);
    });
  }

  /**
   * ADR-052 slice 1: `approvals.decide` in this company, or the subject's
   * optional canDecide for an active company member. The permission query
   * mirrors AuthService's hasPermission (active assignment, user, company
   * and role) and names companyId, so a role in another company never
   * counts. canDecide is only consulted when the permission is absent, so
   * existing deciders take exactly the path they took before.
   */
  private async decisionEligibility(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    port: ApprovalSubjectPort,
    subject: ApprovalSubjectReference,
  ): Promise<"APPROVALS_DECIDE" | "MANAGER" | null> {
    const assignment = await tx.userCompanyRole.findFirst({
      where: {
        userId: context.userId,
        companyId: context.companyId,
        assignment: { isActive: true, user: { isActive: true }, company: { isActive: true } },
        role: { isActive: true, permissions: { some: { permission: { code: "approvals.decide" } } } },
      },
      select: { roleId: true },
    });
    if (assignment) return "APPROVALS_DECIDE";
    if (!port.canDecide) return null;
    const membership = await tx.userCompany.findFirst({
      where: {
        userId: context.userId,
        companyId: context.companyId,
        isActive: true,
        user: { isActive: true },
        company: { isActive: true },
      },
      select: { userId: true },
    });
    if (!membership) return null;
    return (await port.canDecide(tx, context, subject)) ? "MANAGER" : null;
  }

  private executeCommand<T>(
    context: ActorContext,
    operation: string,
    key: string,
    fingerprint: Record<string, unknown>,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.commands.execute({
      context,
      operation,
      key,
      fingerprint: JSON.stringify(fingerprint),
      errors: {
        mismatch: () => new ApprovalError("IDEMPOTENCY_MISMATCH"),
        inProgress: () => new ApprovalError("IDEMPOTENCY_IN_PROGRESS"),
      },
    }, work);
  }

  private async loadResponse(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const request = await tx.approvalRequest.findFirstOrThrow({
      where: { id, companyId },
      include: this.include(),
    });
    return { approvalRequest: serializeApproval(request) };
  }

  private include() {
    return {
      requestedBy: { select: { id: true, displayName: true } },
      decisions: {
        include: { actor: { select: { id: true, displayName: true } } },
        orderBy: { id: "asc" as const },
      },
    };
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    entityId: string,
    details: Prisma.InputJsonObject,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "APPROVAL_REQUEST",
        entityId,
        details,
      },
    });
  }
}
