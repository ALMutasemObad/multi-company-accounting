import type { Prisma } from "@prisma/client";
import type { ProfessionalOpportunityClaimRefusal, ProfessionalOpportunityPort } from "../projects/project-reference-ports.js";

/**
 * ADR-082: CRM's side of opening a project from a won opportunity. Runs inside
 * the project's transaction, after the project row exists: locks the
 * opportunity, checks it is won for the same customer and not used, and links
 * the project to it. The lock order is the project's code sequence, then this
 * opportunity row, then any conflict check (ADR-081).
 */
export class ProfessionalOpportunityAdapter implements ProfessionalOpportunityPort {
  async claimWonOpportunity(
    tx: Prisma.TransactionClient,
    input: { companyId: bigint; opportunityId: string; customerId: bigint; projectId: bigint; userId: bigint },
  ): Promise<ProfessionalOpportunityClaimRefusal | null> {
    const rows = await tx.$queryRaw<Array<{ id: bigint; stage: string; customerId: bigint | null; projectId: bigint | null }>>`
      SELECT id, stage, customer_id AS customerId, project_id AS projectId
      FROM crm_opportunities
      WHERE public_id = ${input.opportunityId} AND company_id = ${input.companyId}
      FOR UPDATE
    `;
    const opportunity = rows[0];
    if (!opportunity) return "OPPORTUNITY_NOT_FOUND";
    if (opportunity.stage !== "WON") return "OPPORTUNITY_NOT_WON";
    if (opportunity.projectId !== null) return "OPPORTUNITY_ALREADY_OPENED";
    if (opportunity.customerId !== input.customerId) return "OPPORTUNITY_CUSTOMER_MISMATCH";
    const linked = await tx.crmOpportunity.updateMany({
      where: { id: opportunity.id, companyId: input.companyId, stage: "WON", projectId: null },
      data: { projectId: input.projectId, version: { increment: 1 }, updatedById: input.userId },
    });
    return linked.count === 1 ? null : "OPPORTUNITY_ALREADY_OPENED";
  }
}
