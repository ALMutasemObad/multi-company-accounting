import type { Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import {
  assetBranch,
  branchAccess,
  FixedAssetError,
  nullableTrimmed,
  toDate,
} from "./fixed-asset-service.js";

// ADR-064: the movement history of a fixed-asset card. A move changes the
// card's branch, location or custodian and writes the movement row in one
// transaction; the card edit endpoint no longer moves. No journal is written:
// a branch-level ledger transfer is left for a later slice.

export type FixedAssetMoveInput = {
  version: number;
  effectiveDate: string;
  toBranchId?: bigint | undefined;
  toLocation?: string | null | undefined;
  toCustodianName?: string | null | undefined;
  reason: string;
};

type CardPlace = { branchId: bigint; location: string | null; custodianName: string | null };

/** The place a move leaves the card in; an absent field keeps its current value. */
export function movementTarget(current: CardPlace, input: FixedAssetMoveInput): CardPlace {
  return {
    branchId: input.toBranchId ?? current.branchId,
    location: input.toLocation === undefined ? current.location : nullableTrimmed(input.toLocation) ?? null,
    custodianName: input.toCustodianName === undefined
      ? current.custodianName
      : nullableTrimmed(input.toCustodianName) ?? null,
  };
}

export function movementChangesPlace(current: CardPlace, target: CardPlace) {
  return target.branchId !== current.branchId
    || target.location !== current.location
    || target.custodianName !== current.custodianName;
}

/**
 * A move may be recorded after it happened, so a past effective date is fine,
 * but not before the asset was acquired and not in the future. Fourteen hours
 * ahead of UTC covers every company time zone, as for acquisition dates.
 */
export function movementDateIsAllowed(effectiveDate: string, acquisitionDate: string, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(effectiveDate)) return false;
  const parsed = toDate(effectiveDate);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== effectiveDate) return false;
  const latest = new Date(now.getTime() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return effectiveDate >= acquisitionDate && effectiveDate <= latest;
}

const movementInclude = {
  fromBranch: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  toBranch: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  actor: { select: { id: true, displayName: true } },
} satisfies Prisma.FixedAssetMovementInclude;

type MovementRow = Prisma.FixedAssetMovementGetPayload<{ include: typeof movementInclude }>;

export class FixedAssetMovementService {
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
        data: await tx.fixedAssetMovement.findMany({
          where,
          include: movementInclude,
          orderBy: [{ effectiveDate: "desc" }, { id: "desc" }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        total: await tx.fixedAssetMovement.count({ where }),
      };
    });
  }

  move(context: ActorContext, assetId: bigint, input: FixedAssetMoveInput) {
    return this.transactions.execute(
      { operation: "MOVE_FIXED_ASSET", companyId: context.companyId },
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM fixed_assets
          WHERE id = ${assetId} AND company_id = ${context.companyId}
          FOR UPDATE
        `;
        const current = await tx.fixedAsset.findFirst({
          where: { id: assetId, companyId: context.companyId },
        });
        if (!current) throw new FixedAssetError("NOT_FOUND");
        // Access to the branch the asset leaves, then to the branch it enters.
        await branchAccess(tx, context, current.branchId);
        if (current.status === "VOIDED") throw new FixedAssetError("ASSET_VOIDED");
        if (current.status === "DISPOSED") throw new FixedAssetError("ASSET_DISPOSED");
        if (current.version !== input.version) throw new FixedAssetError("VERSION_CONFLICT");
        const acquisitionDate = current.acquisitionDate.toISOString().slice(0, 10);
        if (!movementDateIsAllowed(input.effectiveDate, acquisitionDate)) {
          throw new FixedAssetError("INVALID_MOVEMENT_DATE");
        }
        const target = movementTarget(current, input);
        if (target.branchId !== current.branchId) {
          target.branchId = await assetBranch(tx, context, target.branchId);
        }
        if (!movementChangesPlace(current, target)) throw new FixedAssetError("INVALID_MOVEMENT");

        const changed = await tx.fixedAsset.updateMany({
          where: {
            id: assetId,
            companyId: context.companyId,
            version: input.version,
            status: { notIn: ["VOIDED", "DISPOSED"] },
          },
          data: {
            branchId: target.branchId,
            location: target.location,
            custodianName: target.custodianName,
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        const movement = await tx.fixedAssetMovement.create({
          data: {
            companyId: context.companyId,
            fixedAssetId: assetId,
            effectiveDate: toDate(input.effectiveDate),
            fromBranchId: current.branchId,
            toBranchId: target.branchId,
            fromLocation: current.location,
            toLocation: target.location,
            fromCustodianName: current.custodianName,
            toCustodianName: target.custodianName,
            reason: input.reason.trim(),
            assetVersion: input.version + 1,
            actorUserId: context.userId,
          },
          include: movementInclude,
        });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "FIXED_ASSET_MOVED",
            entityType: "FIXED_ASSET",
            entityId: assetId.toString(),
            details: {
              movementId: movement.id.toString(),
              effectiveDate: input.effectiveDate,
              fromBranchId: current.branchId.toString(),
              toBranchId: target.branchId.toString(),
              fromLocation: current.location,
              toLocation: target.location,
              fromCustodianName: current.custodianName,
              toCustodianName: target.custodianName,
              reason: input.reason.trim(),
              fromVersion: input.version,
              toVersion: input.version + 1,
            },
          },
        });
        return movement;
      },
    );
  }

  static json(value: MovementRow) {
    const reference = (row: MovementRow["fromBranch"]) => ({
      id: row.id.toString(),
      code: row.code,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
    });
    return {
      id: value.id.toString(),
      fixedAssetId: value.fixedAssetId.toString(),
      effectiveDate: value.effectiveDate.toISOString().slice(0, 10),
      fromBranch: reference(value.fromBranch),
      toBranch: reference(value.toBranch),
      fromLocation: value.fromLocation,
      toLocation: value.toLocation,
      fromCustodianName: value.fromCustodianName,
      toCustodianName: value.toCustodianName,
      reason: value.reason,
      actor: { id: value.actor.id.toString(), name: value.actor.displayName },
      assetVersion: value.assetVersion,
      createdAt: value.createdAt.toISOString(),
    };
  }
}
