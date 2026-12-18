import type { Notification, PrismaClient } from "@prisma/client";

export type NotificationActor = { userId: bigint; companyId: bigint };

export class NotificationError extends Error {
  constructor(public readonly reason: "NOT_FOUND") {
    super(reason);
  }
}

type NotificationRow = Notification & { approvalRequest: { publicId: string } | null };

function serialize(row: NotificationRow) {
  return {
    id: row.id.toString(),
    kind: row.kind,
    subjectType: row.subjectType,
    approvalRequestId: row.approvalRequest?.publicId ?? null,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export class NotificationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(actor: NotificationActor, input: { page: number; pageSize: number; unreadOnly: boolean }) {
    const own = { companyId: actor.companyId, recipientUserId: actor.userId };
    const where = input.unreadOnly ? { ...own, readAt: null } : own;
    const [rows, total, unreadCount] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        include: { approvalRequest: { select: { publicId: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { ...own, readAt: null } }),
    ]);
    return {
      data: rows.map(serialize),
      unreadCount,
      meta: {
        page: input.page,
        pageSize: input.pageSize,
        total,
        totalPages: Math.ceil(total / input.pageSize),
      },
    };
  }

  async markRead(actor: NotificationActor, id: bigint) {
    const own = { id, companyId: actor.companyId, recipientUserId: actor.userId };
    // Marking read twice is harmless: only unread rows change, so retries need no key.
    await this.prisma.notification.updateMany({ where: { ...own, readAt: null }, data: { readAt: this.now() } });
    const row = await this.prisma.notification.findFirst({
      where: own,
      include: { approvalRequest: { select: { publicId: true } } },
    });
    if (!row) throw new NotificationError("NOT_FOUND");
    return { notification: serialize(row) };
  }

  async markAllRead(actor: NotificationActor) {
    const result = await this.prisma.notification.updateMany({
      where: { companyId: actor.companyId, recipientUserId: actor.userId, readAt: null },
      data: { readAt: this.now() },
    });
    return { updated: result.count };
  }
}
