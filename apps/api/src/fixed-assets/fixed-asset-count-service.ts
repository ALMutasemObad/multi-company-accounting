import { Prisma, type FixedAssetCountResult, type FixedAssetCountStatus, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { assetBranch, branchAccess, changesBetween, FixedAssetError } from "./fixed-asset-service.js";

// ADR-038: a field count of the fixed-asset cards of one branch. Opening a
// count snapshots the cards in scope; each scan by asset code or serial marks
// a card found, found elsewhere or out of scope; completion marks what was not
// seen as missing and, when asked, moves found cards to where they were seen.
// A count never writes the ledger and never retires an asset: a missing asset
// stays on the register for a disposal decision.
//
// Lock order: branch row (open only), count row, then asset rows by id.

export type FixedAssetCountOpenInput = {
  branchId?: bigint | null | undefined;
  categoryId?: bigint | null | undefined;
  location?: string | null | undefined;
  notes?: string | null | undefined;
};

export type FixedAssetCountScanInput = {
  code: string;
  observedLocation?: string | null | undefined;
  observedCustodian?: string | null | undefined;
  note?: string | null | undefined;
};

export type FixedAssetCountUnregisteredInput = {
  description: string;
  serialNumber?: string | null | undefined;
  observedLocation?: string | null | undefined;
  note?: string | null | undefined;
};

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const countInclude = { branch: reference, category: reference } satisfies Prisma.FixedAssetCountInclude;
const lineInclude = {
  asset: { select: { id: true, code: true, nameAr: true, nameEn: true, serialNumber: true, status: true } },
} satisfies Prisma.FixedAssetCountLineInclude;

type CountRow = Prisma.FixedAssetCountGetPayload<{ include: typeof countInclude }>;
type LineRow = Prisma.FixedAssetCountLineGetPayload<{ include: typeof lineInclude }>;
type Summary = Record<"expected" | "pending" | "found" | "foundElsewhere" | "missing" | "unregistered" | "outOfScope", number>;

const optionalText = (value: string | null | undefined) => (value ?? "").trim() || null;

/** Locations and custodians are compared as people type them: case, spacing and edges ignored. */
export function sameText(left: string | null, right: string | null) {
  const normal = (value: string | null) => (value ?? "").trim().replace(/\s+/gu, " ").toLocaleLowerCase();
  return normal(left) === normal(right);
}

/**
 * ADR-038: a card counted in its own branch, and where nothing observed
 * contradicts the register, is found; anything else means it was seen
 * somewhere the register does not say.
 */
export function scanResult(input: {
  inScope: boolean;
  expectedLocation: string | null;
  expectedCustodian: string | null;
  observedLocation: string | null;
  observedCustodian: string | null;
}): Extract<FixedAssetCountResult, "FOUND" | "FOUND_ELSEWHERE"> {
  if (!input.inScope) return "FOUND_ELSEWHERE";
  if (input.observedLocation !== null && !sameText(input.observedLocation, input.expectedLocation)) return "FOUND_ELSEWHERE";
  if (input.observedCustodian !== null && !sameText(input.observedCustodian, input.expectedCustodian)) return "FOUND_ELSEWHERE";
  return "FOUND";
}

export function countSummary(lines: ReadonlyArray<{ result: FixedAssetCountResult; inScope: boolean; assetId: bigint | null }>): Summary {
  const summary: Summary = { expected: 0, pending: 0, found: 0, foundElsewhere: 0, missing: 0, unregistered: 0, outOfScope: 0 };
  for (const line of lines) {
    if (line.inScope && line.assetId !== null) summary.expected += 1;
    if (!line.inScope) summary.outOfScope += 1;
    if (line.result === "PENDING") summary.pending += 1;
    if (line.result === "FOUND") summary.found += 1;
    if (line.result === "FOUND_ELSEWHERE") summary.foundElsewhere += 1;
    if (line.result === "MISSING") summary.missing += 1;
    if (line.result === "UNREGISTERED") summary.unregistered += 1;
  }
  return summary;
}

export class FixedAssetCountService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  list(
    context: ActorContext,
    input: { page: number; pageSize: number; status?: FixedAssetCountStatus | undefined; branchId?: bigint | undefined },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const scope = await userBranchScope(tx, context.companyId, context.userId);
      const branches = input.branchId === undefined
        ? scope
        : scope === null || scope.includes(input.branchId) ? [input.branchId] : [];
      const where: Prisma.FixedAssetCountWhereInput = {
        companyId: context.companyId,
        ...(branches === null ? {} : { branchId: { in: branches } }),
        ...(input.status === undefined ? {} : { status: input.status }),
      };
      const rows = await tx.fixedAssetCount.findMany({
        where,
        include: countInclude,
        orderBy: { id: "desc" },
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      });
      const lines = rows.length
        ? await tx.fixedAssetCountLine.findMany({
            where: { companyId: context.companyId, countId: { in: rows.map((row) => row.id) } },
            select: { countId: true, result: true, inScope: true, assetId: true },
          })
        : [];
      return {
        data: rows.map((row) => ({ count: row, summary: countSummary(lines.filter((line) => line.countId === row.id)) })),
        total: await tx.fixedAssetCount.count({ where }),
      };
    });
  }

  get(context: ActorContext, id: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.fixedAssetCount.findFirst({ where: { id, companyId: context.companyId }, include: countInclude });
      if (!count) throw new FixedAssetError("NOT_FOUND");
      await branchAccess(tx, context, count.branchId);
      return { count, lines: await this.lines(tx, context.companyId, id) };
    });
  }

  async open(context: ActorContext, input: FixedAssetCountOpenInput) {
    const location = optionalText(input.location);
    try {
      return await this.transactions.execute(
        { operation: "OPEN_FIXED_ASSET_COUNT", companyId: context.companyId },
        async (tx) => {
          const branchId = await assetBranch(tx, context, input.branchId);
          // One open count per branch, so two counts never move the same card.
          await tx.$queryRaw`SELECT id FROM branches WHERE id = ${branchId} AND company_id = ${context.companyId} FOR UPDATE`;
          const already = await tx.fixedAssetCount.findFirst({
            where: { companyId: context.companyId, branchId, status: "OPEN" },
            select: { id: true },
          });
          if (already) throw new FixedAssetError("COUNT_ALREADY_OPEN");
          if (input.categoryId) {
            const category = await tx.fixedAssetCategory.findFirst({
              where: { id: input.categoryId, companyId: context.companyId },
              select: { id: true },
            });
            if (!category) throw new FixedAssetError("CATEGORY_NOT_FOUND");
          }

          const assets = await tx.fixedAsset.findMany({
            where: {
              companyId: context.companyId,
              branchId,
              // ADR-047: a disposed asset is no longer on any shelf to count.
              status: { notIn: ["VOIDED", "DISPOSED"] },
              ...(input.categoryId ? { categoryId: input.categoryId } : {}),
              ...(location ? { location } : {}),
            },
            select: { id: true, branchId: true, location: true, custodianName: true },
            orderBy: { id: "asc" },
          });
          const code = await reserveMasterDataCode(tx, context.companyId, "FIXED_ASSET_COUNT");
          const count = await tx.fixedAssetCount.create({
            data: {
              companyId: context.companyId,
              branchId,
              categoryId: input.categoryId ?? null,
              code,
              locationFilter: location,
              notes: optionalText(input.notes),
              openedById: context.userId,
            },
            include: countInclude,
          });
          for (let start = 0; start < assets.length; start += 500) {
            await tx.fixedAssetCountLine.createMany({
              data: assets.slice(start, start + 500).map((asset) => ({
                companyId: context.companyId,
                countId: count.id,
                assetId: asset.id,
                expectedBranchId: asset.branchId,
                expectedLocation: asset.location,
                expectedCustodian: asset.custodianName,
              })),
            });
          }
          await this.audit(tx, context, "FIXED_ASSET_COUNT_OPENED", count.id, {
            branchId: branchId.toString(),
            expected: assets.length,
            ...(input.categoryId ? { categoryId: input.categoryId.toString() } : {}),
            ...(location ? { location } : {}),
          });
          return { count, lines: await this.lines(tx, context.companyId, count.id) };
        },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new FixedAssetError("CODE_EXISTS");
      }
      throw error;
    }
  }

  /** Records a card seen in the field, by its asset code or manufacturer serial. Scanning again replaces the earlier result. */
  scan(context: ActorContext, countId: bigint, input: FixedAssetCountScanInput) {
    return this.transactions.execute(
      { operation: "SCAN_FIXED_ASSET_COUNT", companyId: context.companyId },
      async (tx) => {
        const count = await this.lockedOpenCount(tx, context, countId);
        const scanned = input.code.trim();
        const asset = await tx.fixedAsset.findFirst({
          where: { companyId: context.companyId, OR: [{ code: scanned }, { serialNumber: scanned }] },
          select: { id: true, branchId: true, location: true, custodianName: true, status: true },
        });
        if (!asset) throw new FixedAssetError("ASSET_NOT_FOUND");
        if (asset.status === "VOIDED") throw new FixedAssetError("ASSET_VOIDED");
        if (asset.status === "DISPOSED") throw new FixedAssetError("ASSET_DISPOSED");

        const observedLocation = optionalText(input.observedLocation);
        const observedCustodian = optionalText(input.observedCustodian);
        const existing = await tx.fixedAssetCountLine.findFirst({
          where: { companyId: context.companyId, countId, assetId: asset.id },
        });
        const inScope = existing?.inScope ?? false;
        const expectedLocation = existing ? existing.expectedLocation : asset.location;
        const expectedCustodian = existing ? existing.expectedCustodian : asset.custodianName;
        const result = scanResult({ inScope, expectedLocation, expectedCustodian, observedLocation, observedCustodian });
        const facts = {
          result,
          // A card from outside the count's scope was seen where this count is held.
          observedLocation: observedLocation ?? (inScope ? null : count.locationFilter),
          observedCustodian,
          note: optionalText(input.note),
          scannedById: context.userId,
          scannedAt: new Date(),
        };
        const line = existing
          ? await tx.fixedAssetCountLine.update({ where: { id: existing.id, companyId: context.companyId }, data: facts, include: lineInclude })
          : await tx.fixedAssetCountLine.create({
              data: {
                companyId: context.companyId,
                countId,
                assetId: asset.id,
                inScope: false,
                expectedBranchId: asset.branchId,
                expectedLocation,
                expectedCustodian,
                ...facts,
              },
              include: lineInclude,
            });
        return line;
      },
    );
  }

  /** Records something found in the field that has no asset card. */
  unregistered(context: ActorContext, countId: bigint, input: FixedAssetCountUnregisteredInput) {
    return this.transactions.execute(
      { operation: "RECORD_UNREGISTERED_FIXED_ASSET", companyId: context.companyId },
      async (tx) => {
        await this.lockedOpenCount(tx, context, countId);
        const serial = optionalText(input.serialNumber);
        if (serial) {
          const registered = await tx.fixedAsset.findFirst({
            where: { companyId: context.companyId, serialNumber: serial },
            select: { id: true },
          });
          // A known serial is scanned, not recorded as a find without a card.
          if (registered) throw new FixedAssetError("SERIAL_REGISTERED");
        }
        return tx.fixedAssetCountLine.create({
          data: {
            companyId: context.companyId,
            countId,
            inScope: true,
            result: "UNREGISTERED",
            unregisteredDescription: input.description.trim(),
            unregisteredSerial: serial,
            observedLocation: optionalText(input.observedLocation),
            note: optionalText(input.note),
            scannedById: context.userId,
            scannedAt: new Date(),
          },
          include: lineInclude,
        });
      },
    );
  }

  /** Undoes a scan made by mistake: an expected card goes back to pending, any other line is removed. */
  resetLine(context: ActorContext, countId: bigint, lineId: bigint) {
    return this.transactions.execute(
      { operation: "RESET_FIXED_ASSET_COUNT_LINE", companyId: context.companyId },
      async (tx) => {
        await this.lockedOpenCount(tx, context, countId);
        const line = await tx.fixedAssetCountLine.findFirst({ where: { id: lineId, companyId: context.companyId, countId } });
        if (!line) throw new FixedAssetError("LINE_NOT_FOUND");
        if (!line.inScope || line.result === "UNREGISTERED") {
          await tx.fixedAssetCountLine.delete({ where: { id: line.id, companyId: context.companyId } });
          return null;
        }
        return tx.fixedAssetCountLine.update({
          where: { id: line.id, companyId: context.companyId },
          data: { result: "PENDING", observedLocation: null, observedCustodian: null, note: null, scannedById: null, scannedAt: null },
          include: lineInclude,
        });
      },
    );
  }

  /**
   * Closes the count. Cards not seen become missing. With applyMoves, each card
   * found elsewhere moves to this count's branch and to the location and
   * custodian observed, one audited card update and one ADR-064 movement row
   * each, in this transaction; a card in a branch the user may not change is
   * left where it is, reported, and gets no movement row.
   */
  complete(context: ActorContext, countId: bigint, input: { version: number; applyMoves: boolean }) {
    return this.transactions.execute(
      { operation: "COMPLETE_FIXED_ASSET_COUNT", companyId: context.companyId },
      async (tx) => {
        const count = await this.lockedOpenCount(tx, context, countId, input.version);
        await tx.fixedAssetCountLine.updateMany({
          where: { companyId: context.companyId, countId, result: "PENDING" },
          data: { result: "MISSING" },
        });

        const moved: string[] = [];
        const skipped: string[] = [];
        const completedAt = new Date();
        if (input.applyMoves) {
          const elsewhere = await tx.fixedAssetCountLine.findMany({
            where: { companyId: context.companyId, countId, result: "FOUND_ELSEWHERE", assetId: { not: null } },
            orderBy: { assetId: "asc" },
          });
          for (const line of elsewhere) {
            const assetId = line.assetId!;
            await tx.$queryRaw`SELECT id FROM fixed_assets WHERE id = ${assetId} AND company_id = ${context.companyId} FOR UPDATE`;
            const asset = await tx.fixedAsset.findFirstOrThrow({ where: { id: assetId, companyId: context.companyId } });
            if (asset.status === "VOIDED" || asset.status === "DISPOSED") { skipped.push(asset.code); continue; }
            try {
              await branchAccess(tx, context, asset.branchId);
            } catch (error) {
              if (error instanceof FixedAssetError && error.reason === "BRANCH_ACCESS_DENIED") { skipped.push(asset.code); continue; }
              throw error;
            }
            const next = {
              branchId: count.branchId,
              location: line.observedLocation ?? asset.location,
              custodianName: line.observedCustodian ?? asset.custodianName,
            };
            const before = { branchId: asset.branchId.toString(), location: asset.location, custodianName: asset.custodianName };
            const after = { branchId: next.branchId.toString(), location: next.location, custodianName: next.custodianName };
            const changes = changesBetween(before, after);
            if (!Object.keys(changes).length) continue;
            await tx.fixedAsset.update({
              where: { id: asset.id, companyId: context.companyId },
              data: { ...next, version: { increment: 1 } },
            });
            // ADR-064: a count move is a move, so it lands in the movement
            // history too, effective on the completion date.
            await tx.fixedAssetMovement.create({
              data: {
                companyId: context.companyId,
                fixedAssetId: asset.id,
                effectiveDate: new Date(`${completedAt.toISOString().slice(0, 10)}T00:00:00.000Z`),
                fromBranchId: asset.branchId,
                toBranchId: next.branchId,
                fromLocation: asset.location,
                toLocation: next.location,
                fromCustodianName: asset.custodianName,
                toCustodianName: next.custodianName,
                reason: `جرد الأصول الثابتة ${count.code}`,
                assetVersion: asset.version + 1,
                actorUserId: context.userId,
              },
            });
            await appendAudit(tx, {
              data: {
                companyId: context.companyId,
                actorUserId: context.userId,
                action: "FIXED_ASSET_UPDATED",
                entityType: "FIXED_ASSET",
                entityId: asset.id.toString(),
                details: { fromVersion: asset.version, toVersion: asset.version + 1, changes, countId: countId.toString(), countCode: count.code },
              },
            });
            moved.push(asset.code);
          }
        }

        const changed = await tx.fixedAssetCount.updateMany({
          where: { id: countId, companyId: context.companyId, version: input.version, status: "OPEN" },
          data: { status: "COMPLETED", applyMoves: input.applyMoves, completedById: context.userId, completedAt, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        const lines = await this.lines(tx, context.companyId, countId);
        await this.audit(tx, context, "FIXED_ASSET_COUNT_COMPLETED", countId, {
          summary: countSummary(lines),
          applyMoves: input.applyMoves,
          moved,
          skipped,
        });
        const value = await tx.fixedAssetCount.findFirstOrThrow({ where: { id: countId, companyId: context.companyId }, include: countInclude });
        return { count: value, lines, moved, skipped };
      },
    );
  }

  cancel(context: ActorContext, countId: bigint, input: { version: number; reason: string }) {
    return this.transactions.execute(
      { operation: "CANCEL_FIXED_ASSET_COUNT", companyId: context.companyId },
      async (tx) => {
        await this.lockedOpenCount(tx, context, countId, input.version);
        const changed = await tx.fixedAssetCount.updateMany({
          where: { id: countId, companyId: context.companyId, version: input.version, status: "OPEN" },
          data: {
            status: "CANCELLED",
            cancelReason: input.reason.trim(),
            completedById: context.userId,
            completedAt: new Date(),
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        await this.audit(tx, context, "FIXED_ASSET_COUNT_CANCELLED", countId, { reason: input.reason.trim() });
        const value = await tx.fixedAssetCount.findFirstOrThrow({ where: { id: countId, companyId: context.companyId }, include: countInclude });
        return { count: value, lines: await this.lines(tx, context.companyId, countId) };
      },
    );
  }

  static countJson(value: CountRow, summary: Summary) {
    const ref = (row: { id: bigint; code: string; nameAr: string; nameEn: string | null }) => ({
      id: row.id.toString(), code: row.code, nameAr: row.nameAr, nameEn: row.nameEn,
    });
    return {
      id: value.id.toString(),
      code: value.code,
      branch: ref(value.branch),
      category: value.category ? ref(value.category) : null,
      locationFilter: value.locationFilter,
      notes: value.notes,
      status: value.status,
      applyMoves: value.applyMoves,
      cancelReason: value.cancelReason,
      openedAt: value.createdAt.toISOString(),
      completedAt: value.completedAt?.toISOString() ?? null,
      version: value.version,
      summary,
    };
  }

  static lineJson(value: LineRow) {
    return {
      id: value.id.toString(),
      asset: value.asset
        ? {
            id: value.asset.id.toString(),
            code: value.asset.code,
            nameAr: value.asset.nameAr,
            nameEn: value.asset.nameEn,
            serialNumber: value.asset.serialNumber,
            status: value.asset.status,
          }
        : null,
      inScope: value.inScope,
      expectedLocation: value.expectedLocation,
      expectedCustodian: value.expectedCustodian,
      result: value.result,
      observedLocation: value.observedLocation,
      observedCustodian: value.observedCustodian,
      unregisteredDescription: value.unregisteredDescription,
      unregisteredSerial: value.unregisteredSerial,
      note: value.note,
      scannedAt: value.scannedAt?.toISOString() ?? null,
    };
  }

  static detailJson(value: { count: CountRow; lines: LineRow[] }) {
    return {
      ...FixedAssetCountService.countJson(value.count, countSummary(value.lines)),
      lines: value.lines.map(FixedAssetCountService.lineJson),
    };
  }

  // ------------------------------------------------------------------- helpers

  private lines(tx: Prisma.TransactionClient, companyId: bigint, countId: bigint) {
    return tx.fixedAssetCountLine.findMany({
      where: { companyId, countId },
      include: lineInclude,
      orderBy: [{ inScope: "desc" }, { id: "asc" }],
    });
  }

  private async lockedOpenCount(tx: Prisma.TransactionClient, context: ActorContext, id: bigint, version?: number) {
    await tx.$queryRaw`
      SELECT id FROM fixed_asset_counts
      WHERE id = ${id} AND company_id = ${context.companyId}
      FOR UPDATE
    `;
    const count = await tx.fixedAssetCount.findFirst({ where: { id, companyId: context.companyId } });
    if (!count) throw new FixedAssetError("NOT_FOUND");
    await branchAccess(tx, context, count.branchId);
    if (count.status !== "OPEN") throw new FixedAssetError("COUNT_NOT_OPEN");
    if (version !== undefined && count.version !== version) throw new FixedAssetError("VERSION_CONFLICT");
    return count;
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "FIXED_ASSET_COUNT",
        entityId: id.toString(),
        details,
      },
    });
  }
}
