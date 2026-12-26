import { Prisma, type PrismaClient } from "@prisma/client";
import type { AuditAppendPort } from "../platform/audit-append-port.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import {
  IntercompanyError,
  type IntercompanyLedgerBalanceQueryPort,
} from "./intercompany-ports.js";
import type {
  OrganizationCompanyDirectoryItem,
  OrganizationCompanyPermissionQueryPort,
  OrganizationTenantQueryPort,
} from "./organization-owner-ports.js";

/** ADR-120: reading a company's side of the intercompany view needs its ledger permission. */
export const INTERCOMPANY_VIEW_PERMISSION = "reports.ledger.view";
const CUSTOMER_MANAGE = "customers.manage";
const SUPPLIER_MANAGE = "suppliers.manage";
const OPTION_LIMIT = 500;

type IntercompanyDependencies = {
  tenant: OrganizationTenantQueryPort;
  permissions: OrganizationCompanyPermissionQueryPort;
  balances: IntercompanyLedgerBalanceQueryPort;
  audit: AuditAppendPort;
};

export type IntercompanyCounterpartyInput = {
  companyId: bigint;
  counterpartyCompanyId: bigint;
  customerId: bigint | null;
  supplierId: bigint | null;
  version?: number | undefined;
};

export type IntercompanyPairStatus = "MATCHED" | "MISMATCHED" | "CURRENCY_DIFFERS" | "ONE_SIDED" | "HIDDEN";

type Party = { id: bigint; code: string; nameAr: string; nameEn: string | null };

const partyJson = (party: Party | null) => party
  ? { id: party.id.toString(), code: party.code, nameAr: party.nameAr, nameEn: party.nameEn }
  : null;
const money = (value: Prisma.Decimal) => value.toFixed(4);
const pairKey = (a: bigint, b: bigint) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export class IntercompanyService {
  private readonly transactions: TransactionExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly dependencies: IntercompanyDependencies,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.transactions = new TransactionExecutor(prisma);
  }

  /** Each visible company's links, its ledger balance with each linked company, and whether both sides agree. */
  async overview(userId: bigint, organizationId: bigint, asOf: string) {
    const { role } = await this.membership(userId, organizationId);
    const companies = (await this.accessibleCompanies(userId, organizationId)).filter(({ isActive }) => isActive);
    const companyIds = companies.map(({ id }) => id);
    const viewable = new Set((await this.dependencies.permissions.permittedCompanies(
      userId, companyIds, INTERCOMPANY_VIEW_PERMISSION, this.now(),
    )).map(String));
    const viewableIds = companyIds.filter((id) => viewable.has(id.toString()));
    const links = viewableIds.length ? await this.prisma.intercompanyCounterparty.findMany({
      where: { organizationId, companyId: { in: viewableIds }, counterpartyCompanyId: { in: companyIds } },
      select: {
        id: true, companyId: true, counterpartyCompanyId: true, version: true, updatedAt: true,
        customer: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        supplier: { select: { id: true, code: true, nameAr: true, nameEn: true } },
      },
      orderBy: [{ companyId: "asc" }, { counterpartyCompanyId: "asc" }],
    }) : [];
    const balances = await this.dependencies.balances.partyBalances(links.map((link) => ({
      companyId: link.companyId,
      customerId: link.customer?.id ?? null,
      supplierId: link.supplier?.id ?? null,
    })), new Date(`${asOf}T00:00:00.000Z`));
    const byCompany = new Map(companies.map((company) => [company.id.toString(), company]));
    const linkRows = links.map((link, index) => {
      const balance = balances[index]!;
      const receivable = new Prisma.Decimal(balance.receivableBase);
      const payable = new Prisma.Decimal(balance.payableBase);
      return {
        id: link.id.toString(),
        companyId: link.companyId.toString(),
        counterpartyCompanyId: link.counterpartyCompanyId.toString(),
        currencyCode: byCompany.get(link.companyId.toString())!.baseCurrencyCode,
        customer: partyJson(link.customer),
        supplier: partyJson(link.supplier),
        receivable: money(receivable),
        payable: money(payable),
        net: money(receivable.sub(payable)),
        version: link.version,
        updatedAt: link.updatedAt.toISOString(),
      };
    });
    const linkByDirection = new Map(linkRows.map((row) => [`${row.companyId}>${row.counterpartyCompanyId}`, row]));
    const pairs = new Map<string, { a: bigint; b: bigint }>();
    for (const link of links) {
      const [a, b] = link.companyId < link.counterpartyCompanyId
        ? [link.companyId, link.counterpartyCompanyId]
        : [link.counterpartyCompanyId, link.companyId];
      pairs.set(pairKey(a, b), { a, b });
    }
    const side = (from: bigint, to: bigint) => {
      if (!viewable.has(from.toString())) return { visible: false as const, net: null };
      const row = linkByDirection.get(`${from}>${to}`);
      return { visible: true as const, net: row ? new Prisma.Decimal(row.net) : null };
    };
    const pairRows = [...pairs.values()].sort((x, y) => (x.a === y.a ? Number(x.b - y.b) : Number(x.a - y.a))).map(({ a, b }) => {
      const left = side(a, b);
      const right = side(b, a);
      const leftCurrency = byCompany.get(a.toString())!.baseCurrencyCode;
      const rightCurrency = byCompany.get(b.toString())!.baseCurrencyCode;
      let status: IntercompanyPairStatus;
      let difference: Prisma.Decimal | null = null;
      if (!left.visible || !right.visible) status = "HIDDEN";
      else if (left.net == null || right.net == null) status = "ONE_SIDED";
      else if (leftCurrency !== rightCurrency) status = "CURRENCY_DIFFERS";
      else {
        // A's net claim on B and B's net claim on A cancel out when both books agree.
        difference = left.net.add(right.net);
        status = difference.isZero() ? "MATCHED" : "MISMATCHED";
      }
      return {
        companyId: a.toString(),
        counterpartyCompanyId: b.toString(),
        companyNet: left.net == null ? null : money(left.net),
        counterpartyNet: right.net == null ? null : money(right.net),
        difference: difference == null ? null : money(difference),
        status,
      };
    });
    return {
      asOf,
      canManage: role === "OWNER" || role === "ADMIN",
      companies: companies.map((company) => ({
        id: company.id.toString(),
        code: company.code,
        name: company.name,
        baseCurrencyCode: company.baseCurrencyCode,
        canViewLedger: viewable.has(company.id.toString()),
      })),
      links: linkRows,
      pairs: pairRows,
    };
  }

  /** Active customers and suppliers of one company that the actor may link. */
  async options(userId: bigint, organizationId: bigint, companyId: bigint) {
    await this.manager(userId, organizationId);
    await this.groupCompany(userId, organizationId, companyId);
    const [customerAllowed, supplierAllowed] = await this.managePermissions(userId, companyId);
    if (!customerAllowed && !supplierAllowed) throw new IntercompanyError("INTERCOMPANY_PERMISSION_REQUIRED");
    const select = { id: true, code: true, nameAr: true, nameEn: true } as const;
    const [customers, suppliers] = await Promise.all([
      customerAllowed
        ? this.prisma.customer.findMany({ where: { companyId, isActive: true }, select, orderBy: { code: "asc" }, take: OPTION_LIMIT })
        : Promise.resolve([]),
      supplierAllowed
        ? this.prisma.supplier.findMany({ where: { companyId, isActive: true }, select, orderBy: { code: "asc" }, take: OPTION_LIMIT })
        : Promise.resolve([]),
    ]);
    return {
      companyId: companyId.toString(),
      canLinkCustomers: customerAllowed,
      canLinkSuppliers: supplierAllowed,
      customers: customers.map(partyJson),
      suppliers: suppliers.map(partyJson),
    };
  }

  /** Sets, changes or (with both parties empty) removes one company's link to another group company. */
  async setCounterparty(userId: bigint, organizationId: bigint, input: IntercompanyCounterpartyInput) {
    const { companyId, counterpartyCompanyId, customerId, supplierId } = input;
    if (companyId === counterpartyCompanyId) throw new IntercompanyError("INTERCOMPANY_SAME_COMPANY");
    await this.manager(userId, organizationId);
    await this.groupCompany(userId, organizationId, companyId);
    await this.groupCompany(userId, organizationId, counterpartyCompanyId);
    const [customerAllowed, supplierAllowed] = await this.managePermissions(userId, companyId);
    try {
      return await this.transactions.execute({ operation: "SET_INTERCOMPANY_COUNTERPARTY" }, async (tx) => {
        const existing = await tx.intercompanyCounterparty.findFirst({
          where: { companyId, counterpartyCompanyId },
          select: { id: true, customerId: true, supplierId: true, version: true },
        });
        if (existing && input.version !== existing.version) throw new IntercompanyError("VERSION_CONFLICT");
        if (!existing && input.version !== undefined) throw new IntercompanyError("VERSION_CONFLICT");
        const customerChanges = customerId !== (existing?.customerId ?? null);
        const supplierChanges = supplierId !== (existing?.supplierId ?? null);
        if ((customerChanges && !customerAllowed) || (supplierChanges && !supplierAllowed)) {
          throw new IntercompanyError("INTERCOMPANY_PERMISSION_REQUIRED");
        }
        if (customerId != null && customerChanges && !(await tx.customer.findFirst({
          where: { id: customerId, companyId, isActive: true }, select: { id: true },
        }))) throw new IntercompanyError("INTERCOMPANY_PARTY_NOT_FOUND");
        if (supplierId != null && supplierChanges && !(await tx.supplier.findFirst({
          where: { id: supplierId, companyId, isActive: true }, select: { id: true },
        }))) throw new IntercompanyError("INTERCOMPANY_PARTY_NOT_FOUND");
        const details = {
          companyId: companyId.toString(),
          counterpartyCompanyId: counterpartyCompanyId.toString(),
          customerId: customerId?.toString() ?? null,
          supplierId: supplierId?.toString() ?? null,
        };
        if (customerId == null && supplierId == null) {
          if (!existing) return { link: null };
          await tx.intercompanyCounterparty.delete({ where: { id: existing.id } });
          await this.dependencies.audit.append(tx, {
            organizationId, actorUserId: userId, action: "INTERCOMPANY_COUNTERPARTY_REMOVED",
            entityType: "INTERCOMPANY_COUNTERPARTY", entityId: existing.id.toString(), details,
          });
          return { link: null };
        }
        const saved = existing
          ? await tx.intercompanyCounterparty.update({
            where: { id: existing.id },
            data: { customerId, supplierId, version: { increment: 1 } },
            select: { id: true, version: true },
          })
          : await tx.intercompanyCounterparty.create({
            data: { organizationId, companyId, counterpartyCompanyId, customerId, supplierId },
            select: { id: true, version: true },
          });
        await this.dependencies.audit.append(tx, {
          organizationId, actorUserId: userId, action: "INTERCOMPANY_COUNTERPARTY_SET",
          entityType: "INTERCOMPANY_COUNTERPARTY", entityId: saved.id.toString(), details,
        });
        return { link: { id: saved.id.toString(), ...details, version: saved.version } };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new IntercompanyError("INTERCOMPANY_PARTY_IN_USE");
      }
      throw error;
    }
  }

  private async membership(userId: bigint, organizationId: bigint) {
    const membership = await this.prisma.organizationMembership.findFirst({
      where: { organizationId, userId, isActive: true, user: { isActive: true } },
      select: { role: true },
    });
    if (!membership) throw new IntercompanyError("ORGANIZATION_ACCESS_DENIED");
    const [organization] = await this.dependencies.tenant.organizationsByIds([organizationId]);
    if (!organization) throw new IntercompanyError("ORGANIZATION_NOT_FOUND");
    return membership;
  }

  private async manager(userId: bigint, organizationId: bigint) {
    const { role } = await this.membership(userId, organizationId);
    if (role !== "OWNER" && role !== "ADMIN") throw new IntercompanyError("ORGANIZATION_ACCESS_DENIED");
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

  private async groupCompany(userId: bigint, organizationId: bigint, companyId: bigint) {
    const company = (await this.accessibleCompanies(userId, organizationId)).find(({ id }) => id === companyId);
    if (!company?.isActive) throw new IntercompanyError("INTERCOMPANY_COMPANY_NOT_AVAILABLE");
    return company;
  }

  private async managePermissions(userId: bigint, companyId: bigint) {
    const at = this.now();
    const [customers, suppliers] = await Promise.all([
      this.dependencies.permissions.permittedCompanies(userId, [companyId], CUSTOMER_MANAGE, at),
      this.dependencies.permissions.permittedCompanies(userId, [companyId], SUPPLIER_MANAGE, at),
    ]);
    return [customers.length === 1, suppliers.length === 1] as const;
  }
}
