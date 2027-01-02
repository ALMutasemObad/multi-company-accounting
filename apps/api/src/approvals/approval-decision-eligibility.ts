import { Prisma, type ApprovalRequest } from "@prisma/client";
import { hasActivePermission } from "../auth/active-permission.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { CompanyCapabilityPort } from "../platform-subscriptions/company-capability-service.js";
import type { ApprovalSubjectPort } from "./approval-subject-port.js";

/** In which capacity an actor may decide; recorded with the decision (ADR-052). */
export type DecisionBasis = "APPROVALS_DECIDE" | "MANAGER";

const DECIDE = "approvals.decide";
// A payroll decision answers with payroll details, so it also needs the right to see them.
const PAYROLL_VIEW = "payroll.view";

/**
 * ADR-052: who may decide an approval request. Hiding the button is not protection; this check,
 * inside the decision transaction, is. It never tells an actor without `approvals.decide` whether
 * the request exists or what state it is in.
 */
export class ApprovalDecisionEligibility {
  constructor(private readonly capabilities: Pick<CompanyCapabilityPort, "resolve">) {}

  /** What the company's subscription covers. Read before the transaction, as the permission routes do. */
  async entitled(companyId: bigint): Promise<ReadonlySet<string>> {
    return new Set((await this.capabilities.resolve(companyId, [DECIDE, PAYROLL_VIEW])).permissions);
  }

  async basis(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    entitled: ReadonlySet<string>,
    request: ApprovalRequest | null,
    port: ApprovalSubjectPort | undefined,
  ): Promise<DecisionBasis | "REQUEST_NOT_FOUND" | null> {
    const holds = async (code: string) => entitled.has(code)
      && hasActivePermission(tx, { userId: context.userId, companyId: context.companyId, code });
    if (await holds(DECIDE)) {
      if (!request) return "REQUEST_NOT_FOUND";
      return request.subjectType !== "PAYROLL_RUN" || await holds(PAYROLL_VIEW) ? "APPROVALS_DECIDE" : null;
    }
    // The approvals module must be in the subscription whichever way the actor qualifies.
    if (!entitled.has(DECIDE) || !request || !port?.canDecide) return null;
    const member = await tx.userCompany.findFirst({
      where: { userId: context.userId, companyId: context.companyId, isActive: true, user: { isActive: true }, company: { isActive: true } },
      select: { userId: true },
    });
    if (!member) return null;
    // Approved lock order: idempotency record, approval request, then the subject's own locks.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM approval_requests WHERE id=${request.id} AND company_id=${context.companyId} FOR UPDATE`);
    return await port.canDecide(tx, context, {
      subjectId: request.subjectId,
      subjectVersion: request.subjectVersion,
      subjectSnapshotHashSha256: request.subjectSnapshotHashSha256,
    }) ? "MANAGER" : null;
  }
}
