import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  IntercompanyLedgerBalanceQueryPort,
  IntercompanyPartySelector,
} from "../organizations/intercompany-ports.js";

const ZERO = new Prisma.Decimal(0);
const POSTED = { in: ["POSTED" as const, "REVERSED" as const] };

/**
 * ADR-120: a party's balance is the same sum the customer and supplier
 * statements show (ledger by customer or supplier), so the figures agree.
 */
export class OrganizationIntercompanyBalanceAdapter implements IntercompanyLedgerBalanceQueryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async partyBalances(parties: readonly IntercompanyPartySelector[], asOf: Date) {
    if (parties.length === 0) return [];
    const journalEntry = { entryDate: { lte: asOf }, accountingDocument: { status: POSTED } };
    const customerKeys = parties.filter((party) => party.customerId != null);
    const supplierKeys = parties.filter((party) => party.supplierId != null);
    const [customers, suppliers] = await Promise.all([
      customerKeys.length ? this.prisma.journalLine.groupBy({
        by: ["companyId", "customerId"],
        where: {
          companyId: { in: [...new Set(customerKeys.map(({ companyId }) => companyId))] },
          OR: customerKeys.map(({ companyId, customerId }) => ({ companyId, customerId })),
          journalEntry,
        },
        _sum: { baseDebitAmount: true, baseCreditAmount: true },
      }) : Promise.resolve([]),
      supplierKeys.length ? this.prisma.journalLine.groupBy({
        by: ["companyId", "supplierId"],
        where: {
          companyId: { in: [...new Set(supplierKeys.map(({ companyId }) => companyId))] },
          OR: supplierKeys.map(({ companyId, supplierId }) => ({ companyId, supplierId })),
          journalEntry,
        },
        _sum: { baseDebitAmount: true, baseCreditAmount: true },
      }) : Promise.resolve([]),
    ]);
    const receivable = new Map(customers.map((row) => [`${row.companyId}:${row.customerId}`,
      (row._sum.baseDebitAmount ?? ZERO).sub(row._sum.baseCreditAmount ?? ZERO)]));
    const payable = new Map(suppliers.map((row) => [`${row.companyId}:${row.supplierId}`,
      (row._sum.baseCreditAmount ?? ZERO).sub(row._sum.baseDebitAmount ?? ZERO)]));
    return parties.map(({ companyId, customerId, supplierId }) => ({
      companyId,
      receivableBase: (customerId == null ? ZERO : receivable.get(`${companyId}:${customerId}`) ?? ZERO).toFixed(4),
      payableBase: (supplierId == null ? ZERO : payable.get(`${companyId}:${supplierId}`) ?? ZERO).toFixed(4),
    }));
  }
}
