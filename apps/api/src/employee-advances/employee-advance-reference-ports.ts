import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

/** ADR-093: facts Employee Advances reads from the contexts that own them. */
export type EmployeeAdvanceEmployee = {
  id: bigint;
  publicId: string;
  employeeNumber: string;
  nameAr: string;
  status: "ACTIVE" | "ON_LEAVE" | "TERMINATED";
};

export interface EmployeeAdvanceEmployeePort {
  search(tx: Prisma.TransactionClient, companyId: bigint, search?: string): Promise<EmployeeAdvanceEmployee[]>;
  lock(tx: Prisma.TransactionClient, companyId: bigint, publicId: string): Promise<EmployeeAdvanceEmployee | null>;
  byIds(tx: Prisma.TransactionClient, companyId: bigint, ids: bigint[]): Promise<EmployeeAdvanceEmployee[]>;
}

export interface EmployeeAdvanceCostCenterPort {
  listActiveInCompany(companyId: bigint): Promise<Array<{ id: bigint; code: string; nameAr: string; nameEn: string | null }>>;
}

export interface EmployeeAdvanceCurrencyPort {
  findBaseCurrency(tx: Prisma.TransactionClient, companyId: bigint): Promise<{ code: string; decimals: number } | null>;
}

export type EmployeeAdvanceCashAccount = { id: bigint; ledgerAccountId: bigint; branchId: bigint };
export interface EmployeeAdvanceCashPort {
  /** The active cash or bank account with the branch its document is filed under, or null when the actor may not use it. */
  resolve(tx: Prisma.TransactionClient, context: ActorContext, cashBankAccountId: bigint): Promise<EmployeeAdvanceCashAccount | null>;
}
