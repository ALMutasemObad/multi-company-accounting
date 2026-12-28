import type { PrismaClient } from "@prisma/client";
import { OrganizationConsolidationRateAdapter } from "../companies/organization-consolidation-rate-adapter.js";
import { OrganizationOwnerTenantAdapter } from "../companies/organization-owner-tenant-adapter.js";
import { ConsolidationService } from "../organizations/consolidation-service.js";
import { OrganizationOwnerMetricAuthorizationAdapter } from "../platform-subscriptions/organization-owner-metric-authorization-adapter.js";
import { OrganizationConsolidationLedgerAdapter } from "../reports/organization-consolidation-ledger-adapter.js";

export function createConsolidationService(prisma: PrismaClient) {
  return new ConsolidationService(prisma, {
    tenant: new OrganizationOwnerTenantAdapter(prisma),
    permissions: new OrganizationOwnerMetricAuthorizationAdapter(prisma),
    ledger: new OrganizationConsolidationLedgerAdapter(prisma),
    rates: new OrganizationConsolidationRateAdapter(prisma),
  });
}
