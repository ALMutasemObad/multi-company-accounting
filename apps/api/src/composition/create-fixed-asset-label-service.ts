import type { PrismaClient } from "@prisma/client";
import { FixedAssetLabelService } from "../fixed-assets/fixed-asset-label-service.js";
import { BwipJsBarcodeLabelRenderer } from "../printing/bwip-js-barcode-label-renderer.js";
import { PrismaBarcodeLabelSettingsAdapter } from "../printing/prisma-barcode-label-settings-adapter.js";

// ADR-039: asset labels reuse the company's thermal label size and the shared
// 203-DPI renderer, so one printer setup serves items and assets alike.
export function createFixedAssetLabelService(prisma: PrismaClient) {
  return new FixedAssetLabelService(
    prisma,
    new BwipJsBarcodeLabelRenderer(),
    new PrismaBarcodeLabelSettingsAdapter(prisma),
  );
}
