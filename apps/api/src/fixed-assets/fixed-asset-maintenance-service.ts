import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { branchAccess, FixedAssetError, toDate } from "./fixed-asset-service.js";

// ADR-065: the maintenance log of a fixed-asset card. Opening a record sets
// the card UNDER_MAINTENANCE and remembers its previous status; returning or
// cancelling restores it. The cost is information only: no journal and no
// payable is written.

export type FixedAssetMaintenanceOpenInput = {
  version: number;
  sentDate: string;
  expectedReturnDate?: string | null | undefined;
  vendorName: string;
  description: string;
  cost?: string | null | undefined;
};

export type FixedAssetMaintenanceReturnInput = {
  version: number;
  returnedDate: string;
  cost?: string | null | undefined;
};

export type FixedAssetMaintenanceCancelInput = { version: number; reason: string };

const isRealDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = toDate(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

/** Today anywhere in the world, as for acquisition dates (14 hours ahead of UTC). */
const latestDay = (now: Date) =>
  new Date(now.getTime() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);

export function maintenanceSentDateIsAllowed(sentDate: string, acquisitionDate: string, now = new Date()) {
  return isRealDate(sentDate) && sentDate >= acquisitionDate && sentDate <= latestDay(now);
}

export function maintenanceExpectedReturnIsAllowed(expectedReturnDate: string, sentDate: string) {
  return isRealDate(expectedReturnDate) && expectedReturnDate >= sentDate;
}

export function maintenanceReturnedDateIsAllowed(returnedDate: string, sentDate: string, now = new Date()) {
  return isRealDate(returnedDate) && returnedDate >= sentDate && returnedDate <= latestDay(now);
}

const recordInclude = {
  openedBy: { select: { id: true, displayName: true } },
  closedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.FixedAssetMaintenanceRecordInclude;

type RecordRow = Prisma.FixedAssetMaintenanceRecordGetPayload<{ include: typeof recordInclude }>;

const isUniqueConflict = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class FixedAssetMaintenanceService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  list(context: ActorContext, assetId: bigint, input: { page: number; pageSize: number }) {
    return this.prisma.$transaction(async (tx) => {
      const asset = await tx.fixedAsset.findFirst({
        where: { id: assetId, companyId: context.companyId },
        select: { branchId: true },
      });
      if (!asset) throw new FixedAssetError("NOT_FOUND");
      await branchAccess(tx, context, asset.branchId);
      const where = { companyId: context.companyId, fixedAssetId: assetId };
      return {
        data: await tx.fixedAssetMaintenanceRecord.findMany({
          where,
          include: recordInclude,
          orderBy: [{ sentDate: "desc" }, { id: "desc" }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        total: await tx.fixedAssetMaintenanceRecord.count({ where }),
      };
    });
  }

  async open(context: ActorContext, assetId: bigint, input: FixedAssetMaintenanceOpenInput) {
    try {
      return await this.transactions.execute(
        { operation: "OPEN_FIXED_ASSET_MAINTENANCE", companyId: context.companyId },
        async (tx) => {
          const current = await this.lockedCard(tx, context, assetId, input.version);
          const acquisitionDate = current.acquisitionDate.toISOString().slice(0, 10);
          if (!maintenanceSentDateIsAllowed(input.sentDate, acquisitionDate)) {
            throw new FixedAssetError("INVALID_MAINTENANCE_DATE");
          }
          if (input.expectedReturnDate != null
            && !maintenanceExpectedReturnIsAllowed(input.expectedReturnDate, input.sentDate)) {
            throw new FixedAssetError("INVALID_MAINTENANCE_DATE");
          }
          const alreadyOpen = await tx.fixedAssetMaintenanceRecord.findFirst({
            where: { companyId: context.companyId, activeFixedAssetId: assetId },
            select: { id: true },
          });
          if (alreadyOpen) throw new FixedAssetError("MAINTENANCE_ALREADY_OPEN");

          const changed = await tx.fixedAsset.updateMany({
            where: {
              id: assetId,
              companyId: context.companyId,
              version: input.version,
              status: { notIn: ["VOIDED", "DISPOSED"] },
            },
            data: { status: "UNDER_MAINTENANCE", version: { increment: 1 } },
          });
          if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
          const record = await tx.fixedAssetMaintenanceRecord.create({
            data: {
              companyId: context.companyId,
              fixedAssetId: assetId,
              activeFixedAssetId: assetId,
              sentDate: toDate(input.sentDate),
              expectedReturnDate: input.expectedReturnDate ? toDate(input.expectedReturnDate) : null,
              vendorName: input.vendorName.trim(),
              description: input.description.trim(),
              cost: input.cost == null ? null : new Prisma.Decimal(input.cost),
              previousStatus: current.status,
              assetVersion: input.version + 1,
              openedById: context.userId,
            },
            include: recordInclude,
          });
          await this.audit(tx, context, "FIXED_ASSET_MAINTENANCE_OPENED", assetId, {
            recordId: record.id.toString(),
            sentDate: input.sentDate,
            vendorName: record.vendorName,
            previousStatus: current.status,
            cost: record.cost?.toFixed(4) ?? null,
          });
          return record;
        },
      );
    } catch (error) {
      // The unique active-asset key is the database-level one-open guard.
      if (isUniqueConflict(error)) throw new FixedAssetError("MAINTENANCE_ALREADY_OPEN");
      throw error;
    }
  }

  returnFromMaintenance(
    context: ActorContext,
    assetId: bigint,
    recordId: bigint,
    input: FixedAssetMaintenanceReturnInput,
  ) {
    return this.close(context, assetId, recordId, input.version, async (tx, record) => {
      const sentDate = record.sentDate.toISOString().slice(0, 10);
      if (!maintenanceReturnedDateIsAllowed(input.returnedDate, sentDate)) {
        throw new FixedAssetError("INVALID_MAINTENANCE_DATE");
      }
      return {
        status: "RETURNED" as const,
        returnedDate: toDate(input.returnedDate),
        ...(input.cost === undefined
          ? {}
          : { cost: input.cost === null ? null : new Prisma.Decimal(input.cost) }),
        action: "FIXED_ASSET_MAINTENANCE_RETURNED",
        details: { returnedDate: input.returnedDate },
      };
    });
  }

  cancel(context: ActorContext, assetId: bigint, recordId: bigint, input: FixedAssetMaintenanceCancelInput) {
    return this.close(context, assetId, recordId, input.version, async () => ({
      status: "CANCELLED" as const,
      cancelReason: input.reason.trim(),
      action: "FIXED_ASSET_MAINTENANCE_CANCELLED",
      details: { reason: input.reason.trim() },
    }));
  }

  private close(
    context: ActorContext,
    assetId: bigint,
    recordId: bigint,
    version: number,
    plan: (
      tx: Prisma.TransactionClient,
      record: RecordRow,
    ) => Promise<{
      status: "RETURNED" | "CANCELLED";
      returnedDate?: Date;
      cancelReason?: string;
      cost?: Prisma.Decimal | null;
      action: string;
      details: Record<string, string>;
    }>,
  ) {
    return this.transactions.execute(
      { operation: "CLOSE_FIXED_ASSET_MAINTENANCE", companyId: context.companyId },
      async (tx) => {
        await this.lockedCard(tx, context, assetId, version);
        const record = await tx.fixedAssetMaintenanceRecord.findFirst({
          where: { id: recordId, companyId: context.companyId, fixedAssetId: assetId },
          include: recordInclude,
        });
        if (!record) throw new FixedAssetError("NOT_FOUND");
        if (record.status !== "OPEN") throw new FixedAssetError("MAINTENANCE_NOT_OPEN");
        const closing = await plan(tx, record);

        const changed = await tx.fixedAsset.updateMany({
          where: { id: assetId, companyId: context.companyId, version },
          data: { status: record.previousStatus, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        const closed = await tx.fixedAssetMaintenanceRecord.update({
          where: { id_companyId: { id: recordId, companyId: context.companyId } },
          data: {
            status: closing.status,
            activeFixedAssetId: null,
            ...(closing.returnedDate ? { returnedDate: closing.returnedDate } : {}),
            ...(closing.cancelReason ? { cancelReason: closing.cancelReason } : {}),
            ...(closing.cost === undefined ? {} : { cost: closing.cost }),
            assetVersion: version + 1,
            closedById: context.userId,
            version: { increment: 1 },
          },
          include: recordInclude,
        });
        await this.audit(tx, context, closing.action, assetId, {
          recordId: recordId.toString(),
          restoredStatus: record.previousStatus,
          ...closing.details,
        });
        return closed;
      },
    );
  }

  /** Locks the card and checks branch access, live status and version. */
  private async lockedCard(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    assetId: bigint,
    version: number,
  ) {
    await tx.$queryRaw`
      SELECT id FROM fixed_assets
      WHERE id = ${assetId} AND company_id = ${context.companyId}
      FOR UPDATE
    `;
    const current = await tx.fixedAsset.findFirst({
      where: { id: assetId, companyId: context.companyId },
    });
    if (!current) throw new FixedAssetError("NOT_FOUND");
    await branchAccess(tx, context, current.branchId);
    if (current.status === "VOIDED") throw new FixedAssetError("ASSET_VOIDED");
    if (current.status === "DISPOSED") throw new FixedAssetError("ASSET_DISPOSED");
    if (current.version !== version) throw new FixedAssetError("VERSION_CONFLICT");
    return current;
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    assetId: bigint,
    details: Prisma.InputJsonValue,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "FIXED_ASSET",
        entityId: assetId.toString(),
        details,
      },
    });
  }

  static json(value: RecordRow) {
    const actor = (row: RecordRow["openedBy"] | null) =>
      row ? { id: row.id.toString(), name: row.displayName } : null;
    const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
    return {
      id: value.id.toString(),
      fixedAssetId: value.fixedAssetId.toString(),
      sentDate: day(value.sentDate)!,
      expectedReturnDate: day(value.expectedReturnDate),
      returnedDate: day(value.returnedDate),
      vendorName: value.vendorName,
      description: value.description,
      cost: value.cost?.toFixed(4) ?? null,
      status: value.status,
      previousStatus: value.previousStatus,
      cancelReason: value.cancelReason,
      openedBy: actor(value.openedBy)!,
      closedBy: actor(value.closedBy),
      assetVersion: value.assetVersion,
      version: value.version,
      createdAt: value.createdAt.toISOString(),
    };
  }
}
