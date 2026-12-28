import { Prisma, type PrismaClient } from "@prisma/client";
import type { AuditAppendPort } from "../platform/audit-append-port.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { ConsolidationError } from "./consolidation-ports.js";
import type { OrganizationCompanyDirectoryItem, OrganizationTenantQueryPort } from "./organization-owner-ports.js";

type OwnershipDependencies = {
  tenant: OrganizationTenantQueryPort;
  audit: AuditAppendPort;
};

export type OwnershipInput = { companyId: bigint; ownershipPercent: string; version?: number | undefined };

const HUNDRED = new Prisma.Decimal(100);
const percent = (value: Prisma.Decimal) => value.toDecimalPlaces(4).toFixed(4);

/**
 * ADR-124: the share of each group company the group holds, used for non-controlling interest in
 * the consolidated statements. Set by an OWNER or ADMIN of the group, like ADR-120 links.
 */
export class ConsolidationOwnershipService {
  private readonly transactions: TransactionExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly dependencies: OwnershipDependencies,
  ) {
    this.transactions = new TransactionExecutor(prisma);
  }

  /** Every active group company the actor is assigned to, with its ownership (100% when never set). */
  async list(userId: bigint, organizationId: bigint) {
    const { role } = await this.membership(userId, organizationId);
    const companies = (await this.accessibleCompanies(userId, organizationId)).filter(({ isActive }) => isActive);
    const rows = companies.length ? await this.prisma.organizationCompanyOwnership.findMany({
      where: { companyId: { in: companies.map(({ id }) => id) }, organizationId },
      select: { companyId: true, ownershipPercent: true, version: true, updatedAt: true },
    }) : [];
    const byCompany = new Map(rows.map((row) => [row.companyId.toString(), row]));
    return {
      canManage: role === "OWNER" || role === "ADMIN",
      companies: companies.map((company) => {
        const row = byCompany.get(company.id.toString());
        return {
          companyId: company.id.toString(),
          code: company.code,
          name: company.name,
          baseCurrencyCode: company.baseCurrencyCode,
          ownershipPercent: percent(row ? new Prisma.Decimal(row.ownershipPercent) : HUNDRED),
          version: row?.version ?? null,
          updatedAt: row?.updatedAt.toISOString() ?? null,
        };
      }),
    };
  }

  async set(userId: bigint, organizationId: bigint, input: OwnershipInput) {
    const value = new Prisma.Decimal(input.ownershipPercent);
    if (value.lte(0) || value.gt(HUNDRED) || value.decimalPlaces() > 4) throw new ConsolidationError("OWNERSHIP_INVALID_PERCENT");
    const { role } = await this.membership(userId, organizationId);
    if (role !== "OWNER" && role !== "ADMIN") throw new ConsolidationError("ORGANIZATION_ACCESS_DENIED");
    const company = (await this.accessibleCompanies(userId, organizationId)).find(({ id }) => id === input.companyId);
    if (!company?.isActive) throw new ConsolidationError("OWNERSHIP_COMPANY_NOT_AVAILABLE");
    const companyId = company.id;
    return this.transactions.execute({ operation: "SET_ORGANIZATION_OWNERSHIP" }, async (tx) => {
      const existing = await tx.organizationCompanyOwnership.findFirst({
        where: { companyId, organizationId },
        select: { id: true, ownershipPercent: true, version: true },
      });
      if (existing ? input.version !== existing.version : input.version !== undefined) throw new ConsolidationError("VERSION_CONFLICT");
      const saved = existing
        ? await tx.organizationCompanyOwnership.update({
          where: { id: existing.id, companyId },
          data: { ownershipPercent: value, updatedById: userId, version: { increment: 1 } },
          select: { id: true, ownershipPercent: true, version: true, updatedAt: true },
        })
        : await tx.organizationCompanyOwnership.create({
          data: { organizationId, companyId, ownershipPercent: value, updatedById: userId },
          select: { id: true, ownershipPercent: true, version: true, updatedAt: true },
        });
      await this.dependencies.audit.append(tx, {
        organizationId, actorUserId: userId, action: "ORGANIZATION_OWNERSHIP_SET",
        entityType: "ORGANIZATION_COMPANY_OWNERSHIP", entityId: saved.id.toString(),
        details: {
          companyId: companyId.toString(),
          ownershipPercent: percent(value),
          previousPercent: percent(existing ? new Prisma.Decimal(existing.ownershipPercent) : HUNDRED),
        },
      });
      return {
        companyId: companyId.toString(),
        ownershipPercent: percent(new Prisma.Decimal(saved.ownershipPercent)),
        version: saved.version,
        updatedAt: saved.updatedAt.toISOString(),
      };
    });
  }

  private async membership(userId: bigint, organizationId: bigint) {
    const membership = await this.prisma.organizationMembership.findFirst({
      where: { organizationId, userId, isActive: true, user: { isActive: true } },
      select: { role: true },
    });
    if (!membership) throw new ConsolidationError("ORGANIZATION_ACCESS_DENIED");
    const [organization] = await this.dependencies.tenant.organizationsByIds([organizationId]);
    if (!organization) throw new ConsolidationError("ORGANIZATION_NOT_FOUND");
    return membership;
  }

  /** Group companies the user is actively assigned to; membership alone shows none. */
  private async accessibleCompanies(userId: bigint, organizationId: bigint): Promise<OrganizationCompanyDirectoryItem[]> {
    const groupCompanyIds = await this.dependencies.tenant.organizationCompanyIds(organizationId);
    const assignments = await this.prisma.userCompany.findMany({
      where: { userId, companyId: { in: groupCompanyIds }, isActive: true, user: { isActive: true } },
      select: { companyId: true },
      orderBy: { companyId: "asc" },
    });
    return this.dependencies.tenant.companiesForOrganization(organizationId, assignments.map(({ companyId }) => companyId));
  }
}
