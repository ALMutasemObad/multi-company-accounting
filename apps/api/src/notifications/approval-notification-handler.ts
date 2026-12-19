import type { NotificationKind, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { PermanentOutboxError, type OutboxEnvelope } from "../outbox/outbox.js";
import {
  APPROVAL_REQUEST_AGGREGATE,
  APPROVAL_REQUEST_CREATED,
  APPROVAL_REQUEST_DECIDED,
} from "./notification-events.js";

// ADR-072: the payload carries identifiers only. Amounts, salaries and
// rejection reasons never travel through the outbox or into a notification.
const createdPayload = z.object({ approvalPublicId: z.string().uuid() }).strict();
const decidedPayload = z.object({
  approvalPublicId: z.string().uuid(),
  decision: z.enum(["APPROVE", "REJECT"]),
}).strict();

const DECIDE_PERMISSION = "approvals.decide";
// Payroll approvals also need payroll.view to open (see approval-router).
const EXTRA_PERMISSION_BY_SUBJECT: Record<string, string | undefined> = {
  PAYROLL_RUN: "payroll.view",
};

export class ApprovalNotificationHandler {
  constructor(private readonly prisma: PrismaClient) {}

  readonly handle = async (event: OutboxEnvelope, signal: AbortSignal) => {
    if (event.aggregateType !== APPROVAL_REQUEST_AGGREGATE || event.schemaVersion !== 1 || event.companyId === null) {
      throw new PermanentOutboxError("APPROVAL_NOTIFICATION_CONTRACT_UNSUPPORTED");
    }
    if (signal.aborted) throw signal.reason;
    if (event.eventType === APPROVAL_REQUEST_CREATED) {
      const parsed = createdPayload.safeParse(event.payload);
      if (!parsed.success) throw new PermanentOutboxError("APPROVAL_NOTIFICATION_PAYLOAD_INVALID");
      await this.notifyApprovers(event.companyId, parsed.data.approvalPublicId);
      return;
    }
    if (event.eventType === APPROVAL_REQUEST_DECIDED) {
      const parsed = decidedPayload.safeParse(event.payload);
      if (!parsed.success) throw new PermanentOutboxError("APPROVAL_NOTIFICATION_PAYLOAD_INVALID");
      await this.notifyRequester(event.companyId, parsed.data.approvalPublicId, parsed.data.decision);
      return;
    }
    throw new PermanentOutboxError("APPROVAL_NOTIFICATION_CONTRACT_UNSUPPORTED");
  };

  private async findRequest(companyId: bigint, publicId: string) {
    const request = await this.prisma.approvalRequest.findFirst({
      where: { publicId, companyId },
      select: { id: true, publicId: true, subjectType: true, requestedById: true },
    });
    if (!request) throw new PermanentOutboxError("APPROVAL_NOTIFICATION_SUBJECT_MISSING");
    return request;
  }

  private async notifyApprovers(companyId: bigint, publicId: string) {
    const request = await this.findRequest(companyId, publicId);
    const required = [DECIDE_PERMISSION, EXTRA_PERMISSION_BY_SUBJECT[request.subjectType]]
      .filter((code): code is string => Boolean(code));
    const candidates = await this.prisma.userCompany.findMany({
      where: {
        companyId,
        isActive: true,
        user: { isActive: true },
        company: { isActive: true },
        userId: { not: request.requestedById },
        AND: required.map((code) => ({
          roles: { some: { role: { isActive: true, permissions: { some: { permission: { code } } } } } },
        })),
      },
      select: { userId: true },
      orderBy: { userId: "asc" },
    });
    await this.write(companyId, request, "APPROVAL_REQUESTED", candidates.map((row) => row.userId));
  }

  private async notifyRequester(companyId: bigint, publicId: string, decision: "APPROVE" | "REJECT") {
    const request = await this.findRequest(companyId, publicId);
    const member = await this.prisma.userCompany.findFirst({
      where: { companyId, userId: request.requestedById, isActive: true, user: { isActive: true } },
      select: { userId: true },
    });
    const kind: NotificationKind = decision === "APPROVE" ? "APPROVAL_APPROVED" : "APPROVAL_REJECTED";
    await this.write(companyId, request, kind, member ? [member.userId] : []);
  }

  private async write(
    companyId: bigint,
    request: { id: bigint; publicId: string; subjectType: string },
    kind: NotificationKind,
    recipients: bigint[],
  ) {
    if (!recipients.length) return;
    // eventKey + the unique (recipient, eventKey) index make outbox redelivery a no-op.
    await this.prisma.notification.createMany({
      data: recipients.map((recipientUserId) => ({
        companyId,
        recipientUserId,
        kind,
        eventKey: `${kind}:${request.publicId}`,
        approvalRequestId: request.id,
        subjectType: request.subjectType,
      })),
      skipDuplicates: true,
    });
  }
}
