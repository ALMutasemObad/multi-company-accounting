import type { Prisma } from "@prisma/client";
import {
  ApprovalSubjectError,
  type ApprovalSubjectPort,
  type ApprovalSubjectReference,
} from "../approvals/approval-subject-port.js";
import type { ActorContext } from "../platform/actor-context.js";
import { PurchaseRequestError, type PurchaseRequestService } from "./purchase-request-service.js";

/** ADR-092: lets the shared approval engine (ADR-005) move a purchase request. */
export class PurchaseRequestApprovalAdapter implements ApprovalSubjectPort {
  constructor(private readonly requests: PurchaseRequestService) {}

  request(tx: Prisma.TransactionClient, context: ActorContext, input: { subjectId: string; expectedVersion: number }) {
    return this.translate(() => this.requests.requestApprovalInTransaction(tx, context, input.subjectId, input.expectedVersion));
  }

  async approve(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference) {
    await this.translate(() => this.requests.approveInTransaction(tx, context, input));
  }

  async reject(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference & { reason: string }) {
    await this.translate(() => this.requests.rejectInTransaction(tx, context, input));
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof PurchaseRequestError)) throw error;
      if (error.reason === "NOT_FOUND") throw new ApprovalSubjectError("SUBJECT_NOT_FOUND");
      if (error.reason === "VERSION_CONFLICT") throw new ApprovalSubjectError("SUBJECT_VERSION_CONFLICT");
      if (error.reason === "INVALID_STATE") throw new ApprovalSubjectError("SUBJECT_INVALID_STATE");
      if (error.reason === "REQUEST_EMPTY") throw new ApprovalSubjectError("SUBJECT_NOT_READY");
      if (error.reason === "REQUEST_CHANGED") throw new ApprovalSubjectError("SUBJECT_CHANGED");
      throw error;
    }
  }
}
