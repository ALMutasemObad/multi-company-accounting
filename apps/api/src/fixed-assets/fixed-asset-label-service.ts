import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { BarcodeLabelRendererPort } from "../printing/barcode-label-ports.js";
import type { BarcodeLabelSettingsPort } from "../printing/barcode-label-settings.js";
import { CompactLabelTooWideError } from "../printing/compact-barcode-label-pdf.js";
import { renderFixedAssetLabelsPdf } from "../printing/fixed-asset-label-pdf.js";
import { assetListWhere, type FixedAssetListFilter } from "./fixed-asset-service.js";

// ADR-039: asset labels. A label carries the asset's own code as CODE 128, so
// the count screen (ADR-038) reads the same code that the register shows.

/** One print run stays small enough for a thermal printer queue and one request. */
export const MAX_FIXED_ASSET_LABELS = 300;

export type FixedAssetLabelErrorReason = "NO_LABELS" | "TOO_MANY_LABELS" | "LABEL_TOO_WIDE" | "RENDER_FAILED";

export class FixedAssetLabelError extends Error {
  constructor(public readonly reason: FixedAssetLabelErrorReason) {
    super(reason);
  }
}

export type FixedAssetLabelRequest = FixedAssetListFilter & {
  /** When given, only these cards (still inside the filter and branch scope). */
  assetIds?: bigint[] | undefined;
};

/** Where the asset sits, as one short line: the location, else the branch. */
export function labelDetail(asset: { location: string | null; branch: { nameAr: string } }) {
  return asset.location?.trim() || asset.branch.nameAr || null;
}

export class FixedAssetLabelService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly renderer: BarcodeLabelRendererPort,
    private readonly settings: BarcodeLabelSettingsPort,
  ) {}

  async download(context: ActorContext, input: FixedAssetLabelRequest) {
    const assets = await this.prisma.$transaction(async (tx) => {
      const where: Prisma.FixedAssetWhereInput = {
        ...assetListWhere(context.companyId, await userBranchScope(tx, context.companyId, context.userId), input),
        // A voided or disposed card is not on any shelf any more; it never gets a new label.
        AND: [
          { status: { notIn: ["VOIDED", "DISPOSED"] } },
          ...(input.assetIds === undefined ? [] : [{ id: { in: input.assetIds } }]),
        ],
      };
      return tx.fixedAsset.findMany({
        where,
        select: {
          id: true,
          code: true,
          nameAr: true,
          location: true,
          branch: { select: { nameAr: true } },
        },
        orderBy: { code: "asc" },
        take: MAX_FIXED_ASSET_LABELS + 1,
      });
    });
    if (!assets.length) throw new FixedAssetLabelError("NO_LABELS");
    if (assets.length > MAX_FIXED_ASSET_LABELS) throw new FixedAssetLabelError("TOO_MANY_LABELS");

    const settings = await this.settings.get(context.companyId);
    let buffer: Buffer;
    try {
      buffer = await renderFixedAssetLabelsPdf({
        labelSize: settings.labelSize,
        labels: assets.map((asset) => ({
          svg: this.renderer.renderSvg({
            symbology: "CODE_128",
            value: asset.code,
            profile: settings.labelSize === "75x50" ? "compact-75x50" : "compact-50x25",
            showText: true,
          }),
          name: asset.nameAr,
          detail: labelDetail(asset),
        })),
      });
    } catch (error) {
      if (error instanceof CompactLabelTooWideError) throw new FixedAssetLabelError("LABEL_TOO_WIDE");
      throw new FixedAssetLabelError("RENDER_FAILED");
    }

    await this.prisma.$transaction((tx) => appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action: "FIXED_ASSET_LABELS_PRINTED",
        entityType: "FIXED_ASSET",
        entityId: assets[0]!.id.toString(),
        details: {
          count: assets.length,
          labelSize: settings.labelSize,
          assetIds: assets.map((asset) => asset.id.toString()),
        },
      },
    }));

    const digest = createHash("sha256")
      .update(JSON.stringify({
        assets: assets.map((asset) => [asset.code, asset.nameAr, labelDetail(asset)]),
        labelSize: settings.labelSize,
      }))
      .digest("hex")
      .slice(0, 12);
    return {
      buffer,
      count: assets.length,
      // The digest keeps a changed card or label size from reusing an older
      // download's name without putting asset text in the filename.
      filename: `fixed-asset-labels-${assets.length}-${settings.labelSize}-${digest}.pdf`,
    };
  }
}
