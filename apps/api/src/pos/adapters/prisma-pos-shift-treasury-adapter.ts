import { Prisma } from "@prisma/client";
import type { PosShiftTotals, PosShiftTreasuryReadPort } from "../shift-service.js";

/** ADR-032: read-only view of Treasury facts for shift totals; POS never writes cash. */
export class PrismaPosShiftTreasuryAdapter implements PosShiftTreasuryReadPort {
  async cashAccount(tx: Prisma.TransactionClient, companyId: bigint, cashBankAccountId: bigint) {
    return tx.cashBankAccount.findFirst({
      where: { id: cashBankAccountId, companyId },
      select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true, accountType: true, ledgerAccountId: true, branchId: true },
    });
  }

  async totals(tx: Prisma.TransactionClient, companyId: bigint, shiftId: bigint): Promise<PosShiftTotals> {
    const [sales] = await tx.$queryRaw<Array<{ count: bigint; total: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT COUNT(*) AS count, SUM(r.base_amount) AS total
      FROM pos_sales s
      JOIN receipts r ON r.id = s.receipt_id AND r.company_id = s.company_id
      JOIN accounting_documents d ON d.id = r.accounting_document_id AND d.company_id = r.company_id
      WHERE s.shift_id = ${shiftId} AND s.company_id = ${companyId} AND d.status = 'POSTED'`);
    const [refunds] = await tx.$queryRaw<Array<{ count: bigint; total: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT COUNT(*) AS count, SUM(f.amount) AS total
      FROM pos_returns p
      JOIN customer_refunds f ON f.id = p.customer_refund_id AND f.company_id = p.company_id
      JOIN accounting_documents d ON d.id = f.accounting_document_id AND d.company_id = f.company_id
      WHERE p.shift_id = ${shiftId} AND p.company_id = ${companyId} AND d.status = 'POSTED'`);
    return {
      salesCount: Number(sales?.count ?? 0n),
      salesTotal: new Prisma.Decimal(sales?.total ?? 0),
      returnsCount: Number(refunds?.count ?? 0n),
      refundsTotal: new Prisma.Decimal(refunds?.total ?? 0),
    };
  }
}
