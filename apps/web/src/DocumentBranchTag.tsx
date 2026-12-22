import { branchLabel } from "./BranchesPanel";
import type { BranchSummary } from "./types";

/**
 * ADR-035 phase 3b-3: the branch a document is filed under, shown under its
 * number in a list. Nothing is shown in a company with a single branch.
 */
export function DocumentBranchTag({ branchId, branches }: { branchId: string | null | undefined; branches: readonly BranchSummary[] }) {
  if (branches.length < 2 || !branchId) return null;
  const branch = branches.find((item) => item.id === branchId);
  return branch ? <small className="document-branch-tag">{branchLabel(branch)}</small> : null;
}
