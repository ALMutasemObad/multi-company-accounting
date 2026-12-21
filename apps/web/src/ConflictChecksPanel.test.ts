import { describe, expect, it } from "vitest";
import { parseAliases, partyLabel } from "./ConflictChecksPanel";

describe("conflict check panel helpers (ADR-081)", () => {
  it("splits other names on new lines and commas, Arabic comma included, without blanks or repeats", () => {
    expect(parseAliases("الأمل\nشركة الأمل، الأمل ,  ,Al Amal")).toEqual(["الأمل", "شركة الأمل", "Al Amal"]);
    expect(parseAliases("   ")).toEqual([]);
  });

  it("names a match by its party's main name, not an alias", () => {
    const check = { parties: [
      { partyNumber: 1, role: "CLIENT" as const, name: "شركة الأمل", isAlias: false },
      { partyNumber: 1, role: "CLIENT" as const, name: "الأمل", isAlias: true },
    ] };
    expect(partyLabel(check, 1)).toBe("شركة الأمل");
    expect(partyLabel(check, 4)).toBe("4");
  });
});
