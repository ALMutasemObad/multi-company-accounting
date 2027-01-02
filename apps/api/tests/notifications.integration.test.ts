import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApprovalService } from "../src/approvals/approval-service.js";
import type { ApprovalSubjectPort } from "../src/approvals/approval-subject-port.js";
import { createDatabase } from "../src/database.js";
import { ApprovalNotificationHandler } from "../src/notifications/approval-notification-handler.js";
import { NotificationError, NotificationService } from "../src/notifications/notification-service.js";
import { PrismaOutboxAppender, PermanentOutboxError, type OutboxEnvelope } from "../src/outbox/outbox.js";
import { subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("approval notifications with MariaDB (ADR-072)", () => {
  const emails = ["it-ntf.maker@mcap.local", "it-ntf.decider@mcap.local", "it-ntf.outsider@mcap.local"];
  const roleCode = "IT_NTF_DECIDER";
  let companyId: bigint;
  let adminId: bigint;
  let makerId: bigint;
  let deciderId: bigint;
  let outsiderId: bigint;
  let approvals: ApprovalService;
  const handler = () => new ApprovalNotificationHandler(prisma!);
  const notifications = () => new NotificationService(prisma!);
  const requestIds: bigint[] = [];
  const keys: string[] = [];
  const key = () => {
    const value = `it-ntf-${randomUUID()}`;
    keys.push(value);
    return value;
  };
  const signal = new AbortController().signal;

  const fakePort: ApprovalSubjectPort = {
    request: async (_tx, _context, input) => ({
      subjectId: input.subjectId,
      subjectVersion: input.expectedVersion,
      subjectSnapshotHashSha256: new Uint8Array(32).fill(7),
    }),
    approve: async () => undefined,
    reject: async () => undefined,
  };

  async function deliver(publicId: string, eventType: string) {
    const event = await prisma!.outboxEvent.findFirstOrThrow({
      where: { companyId, aggregateType: "ApprovalRequest", aggregateId: publicId, eventType },
    });
    await prisma!.outboxEvent.deleteMany({ where: { companyId, id: event.id } });
    const envelope: OutboxEnvelope = {
      id: event.id,
      eventId: event.eventId,
      eventType: event.eventType,
      schemaVersion: event.schemaVersion,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      companyId: event.companyId,
      payload: event.payload,
      occurredAt: event.occurredAt,
      attemptCount: 0,
      maxAttempts: 8,
    };
    await handler().handle(envelope, signal);
    return envelope;
  }

  async function removeUsers() {
    const users = await prisma!.user.findMany({ where: { emailNormalized: { in: emails } }, select: { id: true } });
    const ids = users.map(({ id }) => id);
    if (ids.length) {
      await prisma!.notification.deleteMany({ where: { recipientUserId: { in: ids } } });
      await prisma!.idempotencyRecord.deleteMany({ where: { companyId, userId: { in: ids } } });
      await prisma!.userCompanyRole.deleteMany({ where: { userId: { in: ids } } });
      await prisma!.userCompany.deleteMany({ where: { userId: { in: ids } } });
      await prisma!.user.deleteMany({ where: { id: { in: ids } } });
    }
    const role = await prisma!.role.findFirst({ where: { companyId, code: roleCode } });
    if (role) {
      await prisma!.rolePermission.deleteMany({ where: { roleId: role.id } });
      await prisma!.role.deleteMany({ where: { companyId, id: role.id } });
    }
  }

  async function removeRequests() {
    const hashes = keys.map((value) => createHash("sha256").update(value).digest());
    if (hashes.length) await prisma!.idempotencyRecord.deleteMany({ where: { companyId, keyHash: { in: hashes } } });
    if (!requestIds.length) return;
    const requests = await prisma!.approvalRequest.findMany({ where: { companyId, id: { in: requestIds } }, select: { publicId: true } });
    const publicIds = requests.map(({ publicId }) => publicId);
    await prisma!.notification.deleteMany({ where: { companyId, approvalRequestId: { in: requestIds } } });
    await prisma!.outboxEvent.deleteMany({ where: { companyId, aggregateType: "ApprovalRequest", aggregateId: { in: publicIds } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "APPROVAL_REQUEST", entityId: { in: publicIds } } });
    await prisma!.approvalDecision.deleteMany({ where: { companyId, approvalRequestId: { in: requestIds } } });
    await prisma!.approvalRequest.deleteMany({ where: { companyId, id: { in: requestIds } } });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    adminId = admin.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    await removeUsers();
    const create = async (email: string, name: string) => {
      const user = await prisma!.user.create({ data: { emailNormalized: email, displayName: name, passwordHash: admin.passwordHash } });
      await prisma!.userCompany.create({ data: { userId: user.id, companyId } });
      return user.id;
    };
    makerId = await create(emails[0]!, "IT-NTF Maker");
    deciderId = await create(emails[1]!, "IT-NTF Decider");
    outsiderId = await create(emails[2]!, "IT-NTF Outsider");
    const decide = await prisma!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    const role = await prisma!.role.create({ data: { companyId, code: roleCode, nameAr: "IT-NTF معتمد" } });
    await prisma!.rolePermission.create({ data: { roleId: role.id, permissionId: decide.id } });
    await prisma!.userCompanyRole.create({ data: { userId: deciderId, companyId, roleId: role.id } });
    approvals = new ApprovalService(prisma!, {
      FINANCIAL_CLOSE_RUN: fakePort,
      PROFESSIONAL_TIMESHEET: fakePort,
      EMPLOYEE_EXPENSE_CLAIM: fakePort,
      PAYROLL_RUN: fakePort,
    }, subscribedApprovalEligibility(), new PrismaOutboxAppender(8));
  });

  afterAll(async () => {
    if (!prisma) return;
    await removeRequests();
    await removeUsers();
    await prisma.$disconnect();
  });

  async function requestApproval(subjectType: "EMPLOYEE_EXPENSE_CLAIM" | "PAYROLL_RUN") {
    const created = await approvals.request({ companyId, userId: makerId }, {
      subjectType,
      subjectId: randomUUID(),
      subjectVersion: 1,
      idempotencyKey: key(),
    });
    const row = await prisma!.approvalRequest.findFirstOrThrow({ where: { companyId, publicId: created.approvalRequest.id } });
    requestIds.push(row.id);
    return created.approvalRequest;
  }

  const recipientsOf = async (approvalRequestId: bigint, kind: "APPROVAL_REQUESTED" | "APPROVAL_APPROVED" | "APPROVAL_REJECTED") =>
    (await prisma!.notification.findMany({ where: { companyId, approvalRequestId, kind }, select: { recipientUserId: true } }))
      .map(({ recipientUserId }) => recipientUserId);

  it("notifies approvers, never the requester, and replays without duplicates", async () => {
    const request = await requestApproval("EMPLOYEE_EXPENSE_CLAIM");
    const event = await deliver(request.id, "ApprovalRequestCreated");
    expect(event.payload).toEqual({ approvalPublicId: request.id });
    const id = requestIds.at(-1)!;
    const recipients = await recipientsOf(id, "APPROVAL_REQUESTED");
    expect(recipients).toContain(deciderId);
    expect(recipients).toContain(adminId);
    expect(recipients).not.toContain(makerId);
    expect(recipients).not.toContain(outsiderId);

    await handler().handle(event, signal);
    expect(await recipientsOf(id, "APPROVAL_REQUESTED")).toHaveLength(recipients.length);

    await approvals.approve({ companyId, userId: deciderId }, request.id, { version: request.version, idempotencyKey: key() });
    const decided = await deliver(request.id, "ApprovalRequestDecided");
    expect(decided.payload).toEqual({ approvalPublicId: request.id, decision: "APPROVE" });
    expect(await recipientsOf(id, "APPROVAL_APPROVED")).toEqual([makerId]);
  });

  it("keeps payroll requests to approvers who can also see payroll, and hides the rejection reason", async () => {
    const request = await requestApproval("PAYROLL_RUN");
    await deliver(request.id, "ApprovalRequestCreated");
    const id = requestIds.at(-1)!;
    expect(await recipientsOf(id, "APPROVAL_REQUESTED")).not.toContain(deciderId);

    await approvals.reject({ companyId, userId: adminId }, request.id, {
      version: request.version,
      reason: "Salary of the owner is too high this month",
      idempotencyKey: key(),
    });
    const decided = await deliver(request.id, "ApprovalRequestDecided");
    expect(JSON.stringify(decided.payload)).not.toContain("Salary");
    expect(await recipientsOf(id, "APPROVAL_REJECTED")).toEqual([makerId]);
  });

  it("lists, marks read and marks all read only for the signed-in recipient", async () => {
    const service = notifications();
    const maker = { companyId, userId: makerId };
    const listed = await service.list(maker, { page: 1, pageSize: 20, unreadOnly: true });
    expect(listed.unreadCount).toBe(2);
    expect(listed.data.map((row) => row.kind).sort()).toEqual(["APPROVAL_APPROVED", "APPROVAL_REJECTED"]);
    expect(listed.data[0]).not.toHaveProperty("reason");

    const first = listed.data[0]!;
    await expect(service.markRead({ companyId, userId: outsiderId }, BigInt(first.id))).rejects.toBeInstanceOf(NotificationError);
    const read = await service.markRead(maker, BigInt(first.id));
    expect(read.notification.readAt).not.toBeNull();
    const again = await service.markRead(maker, BigInt(first.id));
    expect(again.notification.readAt).toBe(read.notification.readAt);
    expect((await service.list(maker, { page: 1, pageSize: 20, unreadOnly: false })).unreadCount).toBe(1);

    expect(await service.markAllRead(maker)).toEqual({ updated: 1 });
    expect((await service.list(maker, { page: 1, pageSize: 20, unreadOnly: true })).data).toHaveLength(0);

    const otherCompany = await prisma!.company.findFirst({ where: { id: { not: companyId } }, select: { id: true } });
    if (otherCompany) {
      expect((await service.list({ companyId: otherCompany.id, userId: makerId }, { page: 1, pageSize: 20, unreadOnly: false })).data).toHaveLength(0);
    }
  });

  it("rejects events it does not understand as permanent failures", async () => {
    const bad: OutboxEnvelope = {
      id: 1n, eventId: randomUUID(), eventType: "ApprovalRequestCreated", schemaVersion: 1,
      aggregateType: "ApprovalRequest", aggregateId: "x", companyId, payload: { approvalPublicId: "not-a-uuid" },
      occurredAt: new Date(), attemptCount: 0, maxAttempts: 8,
    };
    await expect(handler().handle(bad, signal)).rejects.toBeInstanceOf(PermanentOutboxError);
    await expect(handler().handle({ ...bad, schemaVersion: 2 }, signal)).rejects.toBeInstanceOf(PermanentOutboxError);
    await expect(handler().handle({ ...bad, payload: { approvalPublicId: randomUUID() } }, signal)).rejects.toBeInstanceOf(PermanentOutboxError);
  });
});
