import { describe, expect, it } from "vitest";
import { branchAccessDraftUnsaved } from "./BranchesPanel";

describe("branchAccessDraftUnsaved", () => {
  const restricted = { allBranches: false, branchIds: ["b1", "b2"] };
  const unrestricted = { allBranches: true, branchIds: [] as string[] };

  it("is clean while the draft matches the saved row, in any order", () => {
    expect(branchAccessDraftUnsaved(restricted, false, ["b2", "b1"])).toBe(false);
    expect(branchAccessDraftUnsaved(unrestricted, true, [])).toBe(false);
  });

  it("marks selection changes and clears on revert", () => {
    expect(branchAccessDraftUnsaved(restricted, false, ["b1"])).toBe(true);
    expect(branchAccessDraftUnsaved(restricted, false, ["b1", "b2", "b3"])).toBe(true);
    expect(branchAccessDraftUnsaved(restricted, false, ["b1", "b2"])).toBe(false);
  });

  it("marks switching between all-branches and a restricted list", () => {
    expect(branchAccessDraftUnsaved(restricted, true, ["b1", "b2"])).toBe(true);
    expect(branchAccessDraftUnsaved(unrestricted, false, [])).toBe(true);
  });
});
