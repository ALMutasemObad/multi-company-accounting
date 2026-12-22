import { Prisma } from "@prisma/client";
import { SourceAccrualError, type SourceAccrualPort } from "../../core-accounting/source-accruals/source-accrual-port.js";
import { PosError } from "../pos-service.js";
import type { PosShiftVariancePostingPort } from "../shift-service.js";

/**
 * ADR-091: posts a shift's cash over/short through Core Accounting's source
 * posting port (PostingEngine). POS names the cash ledger account it already
 * holds; Core Accounting resolves POS_CASH_OVER_SHORT.
 */
export class SourceAccrualPosVarianceAdapter implements PosShiftVariancePostingPort {
  constructor(private readonly accruals: SourceAccrualPort) {}

  async post(tx: Prisma.TransactionClient, input: Parameters<PosShiftVariancePostingPort["post"]>[1]) {
    const amount = input.variance.abs().toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4);
    const shortage = input.variance.isNegative();
    try {
      const document = await this.accruals.post(tx, {
        companyId: input.companyId,
        actorUserId: input.actorUserId,
        documentType: "POS_CASH_VARIANCE",
        documentDate: input.documentDate,
        description: input.description,
        branchId: input.branchId,
        lines: shortage
          ? [
            { key: "POS_CASH_OVER_SHORT", side: "DEBIT", amount },
            { accountId: input.cashLedgerAccountId, side: "CREDIT", amount },
          ]
          : [
            { accountId: input.cashLedgerAccountId, side: "DEBIT", amount },
            { key: "POS_CASH_OVER_SHORT", side: "CREDIT", amount },
          ],
      });
      return { documentId: document.documentId };
    } catch (error) {
      if (error instanceof SourceAccrualError) throw new PosError(`SHIFT_VARIANCE_${error.reason}`);
      throw error;
    }
  }
}
