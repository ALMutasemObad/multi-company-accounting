import type { PrismaClient } from "@prisma/client";
import { PrismaAuditAppendAdapter } from "../audit/prisma-audit-append-adapter.js";
import { OrganizationOwnerTenantAdapter } from "../companies/organization-owner-tenant-adapter.js";
import { ConsolidationOwnershipService } from "../organizations/consolidation-ownership-service.js";

export function createConsolidationOwnershipService(prisma: PrismaClient) {
  return new ConsolidationOwnershipService(prisma, {
    tenant: new OrganizationOwnerTenantAdapter(prisma),
    audit: new PrismaAuditAppendAdapter(),
  });
}
