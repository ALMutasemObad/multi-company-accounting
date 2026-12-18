import type { Prisma } from "@prisma/client";
import {
  ApprovalSubjectError,
  type ApprovalSubjectPort,
  type ApprovalSubjectReference,
} from "../../approvals/approval-subject-port.js";
import type { ActorContext } from "../../platform/actor-context.js";
import {
  InventoryMovementError,
  type InventoryMovementService,
} from "../inventory-movement-service.js";

/** ADR-042: count variances above the company threshold go through the ADR-005 engine. */
export class StockCountApprovalAdapter implements ApprovalSubjectPort {
  constructor(private readonly inventory: InventoryMovementService) {}

  request(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: { subjectId: string; expectedVersion: number },
  ) {
    return this.translate(() => this.inventory.requestCountApprovalInTransaction(
      tx,
      context,
      StockCountApprovalAdapter.sessionId(input.subjectId),
      input.expectedVersion,
    ));
  }

  async approve(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: ApprovalSubjectReference,
  ) {
    await this.translate(() => this.inventory.approveCountInTransaction(tx, context, input));
  }

  async reject(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: ApprovalSubjectReference & { reason: string },
  ) {
    await this.translate(() => this.inventory.rejectCountInTransaction(tx, context, input));
  }

  private static sessionId(subjectId: string) {
    if (!/^[1-9]\d{0,18}$/.test(subjectId)) throw new ApprovalSubjectError("SUBJECT_NOT_FOUND");
    return BigInt(subjectId);
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof InventoryMovementError)) throw error;
      if (error.reason === "NOT_FOUND") throw new ApprovalSubjectError("SUBJECT_NOT_FOUND");
      if (error.reason === "VERSION_CONFLICT") throw new ApprovalSubjectError("SUBJECT_VERSION_CONFLICT");
      if (error.reason === "INVALID_STATE") throw new ApprovalSubjectError("SUBJECT_INVALID_STATE");
      if (error.reason === "NO_VARIANCE_APPROVAL_NEEDED") throw new ApprovalSubjectError("SUBJECT_NOT_READY");
      if (error.reason === "VARIANCE_CHANGED_SINCE_APPROVAL") throw new ApprovalSubjectError("SUBJECT_CHANGED");
      throw error;
    }
  }
}
