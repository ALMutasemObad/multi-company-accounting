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

/** Rows whose own branch suggests the branch of a new source document. */
export type DocumentBranchHints = {
  warehouseIds?: ReadonlyArray<bigint | null | undefined>;
  cashBankAccountIds?: ReadonlyArray<bigint | null | undefined>;
};

const present = (values: ReadonlyArray<bigint | null | undefined> | undefined) =>
  [...new Set((values ?? []).filter((value): value is bigint => value != null))];

/**
 * ADR-035 phase 3a: the branch a source document (invoice, voucher, journal,
 * movement) is filed under. In order:
 *  1. the one branch of the warehouses and cash accounts it uses, when they agree;
 *  2. the branch picked in the session's branch switcher;
 *  3. the head office, or the user's first branch when the head office is outside their scope.
 * A document whose rows span branches falls back to 2–3 (inter-branch
 * splitting is phase 4). ADR-035 phase 3b-3: a user limited to some branches
 * may not use a warehouse or cash account of another branch (shared cash
 * accounts, with no branch, stay open to everyone).
 */
export async function resolveDocumentBranch(
  tx: Prisma.TransactionClient,
  context: { companyId: bigint; userId: bigint; sessionId?: bigint | undefined },
  hints: DocumentBranchHints = {},
): Promise<bigint> {
  const { companyId } = context;
  const scope = await userBranchScope(tx, companyId, context.userId);
  const found = new Set<bigint>();
  const warehouseIds = present(hints.warehouseIds);
  if (warehouseIds.length > 0) {
    const rows = await tx.warehouse.findMany({ where: { id: { in: warehouseIds }, companyId }, select: { branchId: true } });
    for (const row of rows) if (row.branchId != null) found.add(row.branchId);
  }
  const cashBankAccountIds = present(hints.cashBankAccountIds);
  if (cashBankAccountIds.length > 0) {
    const rows = await tx.cashBankAccount.findMany({ where: { id: { in: cashBankAccountIds }, companyId }, select: { branchId: true } });
    for (const row of rows) if (row.branchId != null) found.add(row.branchId);
  }
  if (scope !== null && [...found].some((branchId) => !scope.includes(branchId))) {
    throw new BranchReferenceError("BRANCH_ACCESS_DENIED");
  }
  if (found.size === 1) {
    const [only] = [...found];
    if (only !== undefined && await branchesBelongToCompany(tx, companyId, [only], true)) return only;
  }
  if (context.sessionId != null) {
    const selection = await tx.sessionBranchSelection.findFirst({
      where: { sessionId: context.sessionId, companyId },
      select: { branch: { select: { id: true, isActive: true } } },
    });
    if (selection?.branch.isActive && (scope === null || scope.includes(selection.branch.id))) return selection.branch.id;
  }
  const headOffice = await ensureHeadOfficeBranch(tx, companyId);
  if (scope === null || scope.includes(headOffice)) return headOffice;
  const first = await tx.branch.findFirst({
    where: { id: { in: scope }, companyId, isActive: true },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  return first?.id ?? headOffice;
}

/**
 * ADR-035 phase 3b: an AccountingDocument filter that keeps a restricted user
 * to documents of their branches; empty for users with every branch. Source
 * contexts merge it into their list and load queries, so a document of
 * another branch reads as not found.
 */
export async function documentBranchScope(
  tx: Prisma.TransactionClient,
  context: { companyId: bigint; userId: bigint },
): Promise<{ branchId?: { in: bigint[] } }> {
  const scope = await userBranchScope(tx, context.companyId, context.userId);
  return scope === null ? {} : { branchId: { in: scope } };
}

/**
 * ADR-035 phase 3b: an InventoryMovement filter that keeps a restricted user
 * to movements touching a warehouse of their branches (movements need not
 * have an accounting document, so the warehouse decides).
 */
export async function inventoryMovementBranchScope(
  tx: Prisma.TransactionClient,
  context: { companyId: bigint; userId: bigint },
): Promise<Prisma.InventoryMovementWhereInput> {
  const scope = await userBranchScope(tx, context.companyId, context.userId);
  if (scope === null) return {};
  const inScope = { is: { branchId: { in: scope } } };
  return { lines: { some: { OR: [{ fromWarehouse: inScope }, { toWarehouse: inScope }] } } };
}

/**
 * ADR-035 phase 3b-2 (owner decision 2026-12-18): every branch numbers its
 * documents in its own sequence, in every company. A sequence row is keyed by
 * the document type plus the branch id, and its prefix starts with a short
 * branch token (BR-000002 → "BR2-"), so numbers never collide across branches.
 */
export async function branchDocumentSequence(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  branchId: bigint | null | undefined,
  documentType: string,
  basePrefix: string,
): Promise<{ documentType: string; prefix: string; branchId: bigint }> {
  const id = branchId ?? await ensureHeadOfficeBranch(tx, companyId);
  const branch = await tx.branch.findFirst({ where: { id, companyId }, select: { id: true, code: true } });
  if (!branch) throw new BranchReferenceError("BRANCH_NOT_FOUND");
  const digits = /(\d+)$/u.exec(branch.code ?? "")?.[1];
  const token = `BR${digits ? BigInt(digits).toString() : branch.id.toString()}`;
  return { documentType: `${documentType}@${branch.id}`, prefix: `${token}-${basePrefix}`, branchId: branch.id };
}
