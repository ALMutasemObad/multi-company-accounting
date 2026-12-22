import type { Prisma } from "@prisma/client";
import {
  ApprovalSubjectError,
  type ApprovalSubjectFailureReason,
  type ApprovalSubjectPort,
  type ApprovalSubjectReference,
} from "../approvals/approval-subject-port.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { HrLeaveRequestService } from "./hr-leave-request-service.js";
import { HrError, type HrFailureReason } from "./hr-service.js";

const reasons: Partial<Record<HrFailureReason, ApprovalSubjectFailureReason>> = {
  LEAVE_REQUEST_NOT_FOUND: "SUBJECT_NOT_FOUND",
  VERSION_CONFLICT: "SUBJECT_VERSION_CONFLICT",
  LEAVE_REQUEST_INVALID_STATE: "SUBJECT_INVALID_STATE",
  LEAVE_REQUEST_CHANGED: "SUBJECT_CHANGED",
  LEAVE_SELF_DECISION: "MAKER_CHECKER_VIOLATION",
  LEAVE_OVERLAP: "LEAVE_OVERLAP",
  LEAVE_BALANCE_INSUFFICIENT: "LEAVE_BALANCE_INSUFFICIENT",
};

export class HrLeaveApprovalAdapter implements ApprovalSubjectPort {
  constructor(private readonly requests: HrLeaveRequestService) {}

  request(tx: Prisma.TransactionClient, context: ActorContext, input: { subjectId: string; expectedVersion: number }) {
    return this.translate(() => this.requests.requestApprovalInTransaction(tx, context, input.subjectId, input.expectedVersion));
  }

  approve(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference) {
    return this.translate(() => this.requests.approveInTransaction(tx, context, input));
  }

  reject(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference & { reason: string }) {
    return this.translate(() => this.requests.rejectInTransaction(tx, context, input));
  }

  cancel(tx: Prisma.TransactionClient, context: ActorContext, input: ApprovalSubjectReference) {
    return this.translate(() => this.requests.withdrawInTransaction(tx, context, input));
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof HrError)) throw error;
      throw new ApprovalSubjectError(reasons[error.reason] ?? "SUBJECT_NOT_READY");
    }
  }
}
