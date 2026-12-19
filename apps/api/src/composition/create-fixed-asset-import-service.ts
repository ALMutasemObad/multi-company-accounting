import type { PrismaClient } from "@prisma/client";
import { FixedAssetImportService } from "../fixed-assets/fixed-asset-import-service.js";

// ADR-040: the opening asset register import reads and writes only the register.
export function createFixedAssetImportService(prisma: PrismaClient) {
  return new FixedAssetImportService(prisma);
}
