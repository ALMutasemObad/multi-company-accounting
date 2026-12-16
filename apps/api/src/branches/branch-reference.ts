import type { Prisma } from "@prisma/client";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";

// ADR-035: the read/provisioning port other contexts use for branches.
// Inventory and Treasury link their own rows to a branch through it; they
// never write the branches table.

export class BranchReferenceError extends Error {
  constructor(public readonly reason: "BRANCH_NOT_FOUND" | "BRANCH_INACTIVE" | "BRANCH_ACCESS_DENIED") {
    super(reason);
  }
}

export const headOfficeNames = { nameAr: "الفرع الرئيسي", nameEn: "Head office" } as const;

/**
 * Returns the company's head office branch, creating it when the company was
 * provisioned before it had one. Safe to call inside any company transaction.
 */
export async function ensureHeadOfficeBranch(tx: Prisma.TransactionClient, companyId: bigint) {
  const existing = await tx.branch.findFirst({
    where: { companyId, isHeadOffice: true },
    select: { id: true },
  });
  if (existing) return existing.id;
  // Reserving the code locks the company's BRANCH sequence row, so concurrent
  // callers queue here. A locking read then sees a head office the other
  // caller committed meanwhile, which a plain snapshot read would miss.
  const code = await reserveMasterDataCode(tx, companyId, "BRANCH");
  const raced = await tx.$queryRaw<Array<{ id: bigint }>>`
    SELECT id FROM branches
    WHERE company_id = ${companyId} AND is_head_office = true
    FOR UPDATE
  `;
  if (raced[0]) return raced[0].id;
  const created = await tx.branch.create({
    data: {
      companyId,
      code,
      nameAr: headOfficeNames.nameAr,
      nameEn: headOfficeNames.nameEn,
      isHeadOffice: true,
      headOfficeKey: true,
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Resolves the branch a new warehouse or cash account belongs to: the given
 * branch when it is active in the same company, otherwise the head office.
 */
export async function resolveActiveBranch(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  branchId: bigint | null | undefined,
) {
  if (branchId === undefined || branchId === null) return ensureHeadOfficeBranch(tx, companyId);
  const branch = await tx.branch.findFirst({
    where: { id: branchId, companyId },
    select: { id: true, isActive: true },
  });
  if (!branch) throw new BranchReferenceError("BRANCH_NOT_FOUND");
  if (!branch.isActive) throw new BranchReferenceError("BRANCH_INACTIVE");
  return branch.id;
}

/** Validates an optional branch link; null means "shared by every branch". */
export async function resolveOptionalBranch(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  branchId: bigint | null | undefined,
) {
  if (branchId === undefined || branchId === null) return null;
  return resolveActiveBranch(tx, companyId, branchId);
}

/**
 * ADR-035 phase 1b: the branches a user may work in. null means every branch
 * of the company (the user has no access rows); otherwise the listed ids.
 */
export async function userBranchScope(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  userId: bigint,
): Promise<bigint[] | null> {
  const rows = await tx.userBranchAccess.findMany({
    where: { companyId, userId },
    select: { branchId: true },
  });
  return rows.length === 0 ? null : rows.map((row) => row.branchId);
}

/**
 * Refuses a row linked to a branch the user may not work in. A null branch
 * (shared cash account) needs access to every branch.
 */
export async function assertBranchAccess(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  userId: bigint,
  branchId: bigint | null,
) {
  const scope = await userBranchScope(tx, companyId, userId);
  if (scope === null) return;
  if (branchId === null || !scope.includes(branchId)) {
    throw new BranchReferenceError("BRANCH_ACCESS_DENIED");
  }
}

/**
 * ADR-035 phase 2: true when every id is a branch of the company (and active,
 * when asked). The posting engine checks journal-line branches through this.
 */
export async function branchesBelongToCompany(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  branchIds: bigint[],
  activeOnly: boolean,
) {
  if (branchIds.length === 0) return true;
  const found = await tx.branch.count({
    where: { id: { in: branchIds }, companyId, ...(activeOnly ? { isActive: true } : {}) },
  });
  return found === branchIds.length;
}
