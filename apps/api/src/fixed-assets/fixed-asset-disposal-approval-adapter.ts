import type { Prisma } from "@prisma/client";
import {
  ApprovalSubjectError,
  type ApprovalSubjectPort,
  type ApprovalSubjectReference,
} from "../approvals/approval-subject-port.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { FixedAssetDisposalService } from "./fixed-asset-disposal-service.js";
import { FixedAssetError } from "./fixed-asset-service.js";

/** ADR-047: every fixed-asset disposal is approved through the ADR-005 engine. */
export class FixedAssetDisposalApprovalAdapter implements ApprovalSubjectPort {
  constructor(private readonly disposals: FixedAssetDisposalService) {}

  request(tx: Prisma.TransactionClient, context: ActorContext, input: { subjectId: string; expectedVersion: number }) {
    return this.translate(() => this.disposals.requestApprovalInTransaction(
      tx,
      context,
      FixedAssetDisposalApprovalAdapter.disposalId(input.subjectId),
      input.expectedVersion,
    ));
  }

  async approve(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference) {
    FixedAssetDisposalApprovalAdapter.disposalId(input.subjectId);
    await this.translate(() => this.disposals.approveInTransaction(tx, context, input));
  }

  async reject(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference & { reason: string }) {
    FixedAssetDisposalApprovalAdapter.disposalId(input.subjectId);
    await this.translate(() => this.disposals.rejectInTransaction(tx, context, input));
  }

  private static disposalId(subjectId: string) {
    if (!/^[1-9]\d{0,18}$/u.test(subjectId)) throw new ApprovalSubjectError("SUBJECT_NOT_FOUND");
    return BigInt(subjectId);
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof FixedAssetError)) throw error;
      if (error.reason === "NOT_FOUND" || error.reason === "BRANCH_ACCESS_DENIED") throw new ApprovalSubjectError("SUBJECT_NOT_FOUND");
      if (error.reason === "VERSION_CONFLICT") throw new ApprovalSubjectError("SUBJECT_VERSION_CONFLICT");
      if (error.reason === "INVALID_STATE") throw new ApprovalSubjectError("SUBJECT_INVALID_STATE");
      if (error.reason === "DISPOSAL_CHANGED") throw new ApprovalSubjectError("SUBJECT_CHANGED");
      throw error;
    }
  }
}
