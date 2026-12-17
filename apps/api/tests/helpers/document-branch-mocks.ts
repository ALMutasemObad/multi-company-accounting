import { vi } from "vitest";

/**
 * ADR-035 phase 3a: the reads resolveDocumentBranch makes on a mocked
 * transaction. No hints and no branch scope resolve to head office 1.
 */
export function documentBranchMocks() {
  return {
    userBranchAccess: { findMany: vi.fn().mockResolvedValue([]) },
    sessionBranchSelection: { findFirst: vi.fn().mockResolvedValue(null) },
    branch: { findFirst: vi.fn().mockResolvedValue({ id: 1n }), count: vi.fn().mockResolvedValue(1) },
    warehouse: { findMany: vi.fn().mockResolvedValue([]) },
    cashBankAccount: { findMany: vi.fn().mockResolvedValue([]) },
  };
}
