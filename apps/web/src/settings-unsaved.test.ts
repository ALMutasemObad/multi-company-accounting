import { describe, expect, it } from "vitest";
import { draftDiffers, sameIdSet } from "./settings-unsaved";

describe("draftDiffers (company settings unsaved marker)", () => {
  const saved = { name: "شركة", timezone: "Asia/Riyadh", makerChecker: true };

  it("is clean while the draft matches the saved baseline", () => {
    expect(draftDiffers(saved, { ...saved })).toBe(false);
  });

  it("marks an edit and clears again when the edit is reverted by hand", () => {
    expect(draftDiffers(saved, { ...saved, name: "شركة أخرى" })).toBe(true);
    expect(draftDiffers(saved, { ...saved, makerChecker: false })).toBe(true);
    // Reverting to the baseline values is indistinguishable from saving.
    expect(draftDiffers(saved, { name: "شركة", timezone: "Asia/Riyadh", makerChecker: true })).toBe(false);
  });

  it("stays clean before the baseline has loaded", () => {
    expect(draftDiffers(null, { name: "شركة" })).toBe(false);
  });
});

describe("sameIdSet (currency / branch selection)", () => {
  it("ignores selection order", () => {
    expect(sameIdSet(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameIdSet([], [])).toBe(true);
  });

  it("detects added or removed ids", () => {
    expect(sameIdSet(["a"], ["a", "b"])).toBe(false);
    expect(sameIdSet(["a", "b"], ["a"])).toBe(false);
    expect(sameIdSet(["a"], ["b"])).toBe(false);
  });
});
