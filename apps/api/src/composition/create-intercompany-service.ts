import type { PrismaClient } from "@prisma/client";
import { PrismaAuditAppendAdapter } from "../audit/prisma-audit-append-adapter.js";
import { OrganizationOwnerTenantAdapter } from "../companies/organization-owner-tenant-adapter.js";
import { IntercompanyService } from "../organizations/intercompany-service.js";
import { OrganizationOwnerMetricAuthorizationAdapter } from "../platform-subscriptions/organization-owner-metric-authorization-adapter.js";
import { OrganizationIntercompanyBalanceAdapter } from "../reports/organization-intercompany-balance-adapter.js";

export function createIntercompanyService(prisma: PrismaClient) {
  return new IntercompanyService(prisma, {
    tenant: new OrganizationOwnerTenantAdapter(prisma),
    permissions: new OrganizationOwnerMetricAuthorizationAdapter(prisma),
    balances: new OrganizationIntercompanyBalanceAdapter(prisma),
    audit: new PrismaAuditAppendAdapter(),
  });
}
