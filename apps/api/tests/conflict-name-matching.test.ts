import { describe, expect, it } from "vitest";
import { matchConflictNames, normalizeConflictName } from "../src/projects/conflict-name-matching.js";
import { ConflictCheckError, ProfessionalConflictCheckService } from "../src/projects/professional-conflict-check-service.js";

describe("conflict check name matching (ADR-081)", () => {
  it("folds Arabic spelling variants, diacritics, tatweel, digits and punctuation", () => {
    expect(normalizeConflictName("  شَرِكَةُ  الأمـــل، للتجارة ")).toBe("شركه الامل للتجاره");
    expect(normalizeConflictName("مؤسسة إبراهيم الٱولى")).toBe(normalizeConflictName("مؤسسه ابراهيم الاولى".replace("ى", "ي")));
    expect(normalizeConflictName("ACME Ltd. (Riyadh) ٢٠٢٤")).toBe("acme ltd riyadh 2024");
  });

  it("matches equal names exactly and whole-word containment both ways", () => {
    const a = normalizeConflictName("شركة الأمل للتجارة");
    expect(matchConflictNames(a, normalizeConflictName("شركه الامل للتجاره"))).toBe("EXACT");
    expect(matchConflictNames(normalizeConflictName("الأمل للتجارة"), a)).toBe("CONTAINS");
    expect(matchConflictNames(a, normalizeConflictName("الأمل للتجارة"))).toBe("CONTAINS");
  });

  it("does not match partial words, very short names or generic words alone", () => {
    expect(matchConflictNames(normalizeConflictName("الأمل"), normalizeConflictName("الأملاك العقارية"))).toBeNull();
    expect(matchConflictNames("علي", normalizeConflictName("علي محمد"))).toBeNull();
    expect(matchConflictNames(normalizeConflictName("شركة"), normalizeConflictName("شركة النور"))).toBeNull();
    expect(matchConflictNames(normalizeConflictName("company ltd"), normalizeConflictName("noor company ltd"))).toBeNull();
    expect(matchConflictNames("", "اي شي")).toBeNull();
  });

  it("ignores a generic word on its own even with hamza variants", () => {
    expect(matchConflictNames(normalizeConflictName("مؤسسة"), normalizeConflictName("مؤسسة النور"))).toBeNull();
  });

  it("stores one row per name, drops repeated aliases and needs a client party", () => {
    const rows = ProfessionalConflictCheckService.names([
      { role: "CLIENT", name: "شركة الأمل", aliases: ["الأمل", "شركه الامل"] },
      { role: "ADVERSE", name: "مؤسسة النور" },
    ]);
    expect(rows.map((row) => [row.partyNumber, row.role, row.isAlias, row.normalizedName])).toEqual([
      [1, "CLIENT", false, "شركه الامل"],
      [1, "CLIENT", true, "الامل"],
      [2, "ADVERSE", false, "موسسه النور"],
    ]);
    expect(() => ProfessionalConflictCheckService.names([{ role: "ADVERSE", name: "مؤسسة النور" }])).toThrow(ConflictCheckError);
    expect(() => ProfessionalConflictCheckService.names([{ role: "CLIENT", name: "،،" }])).toThrow(ConflictCheckError);
  });
});
