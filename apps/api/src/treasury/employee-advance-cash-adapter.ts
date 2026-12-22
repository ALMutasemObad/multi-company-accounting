import type { Prisma } from "@prisma/client";
import { assertBranchAccess, BranchReferenceError, resolveDocumentBranch } from "../branches/branch-reference.js";
import type { EmployeeAdvanceCashPort } from "../employee-advances/employee-advance-reference-ports.js";
import type { ActorContext } from "../platform/actor-context.js";

/** ADR-093: a cash or bank account that may pay an advance or receive its return. */
export class EmployeeAdvanceCashAdapter implements EmployeeAdvanceCashPort {
  async resolve(tx: Prisma.TransactionClient, context: ActorContext, cashBankAccountId: bigint) {
    // Cheque holding accounts carry uncleared cheques, not spendable money (ADR-071).
    const cash = await tx.cashBankAccount.findFirst({
      where: { id: cashBankAccountId, companyId: context.companyId, isActive: true, holdsCheques: false },
      select: { id: true, ledgerAccountId: true, branchId: true },
    });
    if (!cash) return null;
    if (cash.branchId !== null) {
      try {
        await assertBranchAccess(tx, context.companyId, context.userId, cash.branchId);
      } catch (error) {
        if (error instanceof BranchReferenceError) return null;
        throw error;
      }
    }
    const branchId = await resolveDocumentBranch(tx, context, { cashBankAccountIds: [cash.id] });
    return { id: cash.id, ledgerAccountId: cash.ledgerAccountId, branchId };
  }
}
