import type { Prisma } from "@prisma/client";
import type { EInvoicingReferencePort } from "./e-invoicing-ports.js";

/** ADR-150: read-only lookups of companies, currencies, customers and tax rates. */
export class PrismaEInvoicingReferenceAdapter implements EInvoicingReferencePort {
  async company(client: Prisma.TransactionClient, companyId: bigint) {
    const company = await client.company.findUnique({
      where: { id: companyId },
      select: { timezone: true, baseCurrency: { select: { code: true } } },
    });
    return company ? { timezone: company.timezone, baseCurrencyCode: company.baseCurrency.code } : null;
  }

  async currencyCode(client: Prisma.TransactionClient, currencyId: bigint) {
    const currency = await client.currency.findUnique({ where: { id: currencyId }, select: { code: true } });
    return currency?.code ?? null;
  }

  customer(client: Prisma.TransactionClient, companyId: bigint, customerId: bigint) {
    return client.customer.findFirst({ where: { id: customerId, companyId }, select: { id: true, code: true, nameAr: true } });
  }

  taxRates(client: Prisma.TransactionClient, companyId: bigint) {
    return client.taxRate.findMany({
      where: { companyId },
      orderBy: [{ isActive: "desc" }, { code: "asc" }],
      select: { id: true, code: true, nameAr: true, rate: true, isActive: true },
    });
  }
}
