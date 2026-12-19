import { describe, expect, it } from "vitest";
import { activeGroupForLine, canWriteBankReconciliation, groupDraftTotals, groupedBookMovementKeys, isZeroDecimal, reconciliationCsv, reconciliationLineState, sumDecimals, unresolvedLineCount } from "./bank-reconciliation";

describe("bank reconciliation UI helpers", () => {
  it("maps every write operation to its independent server capability", () => {
    const base = { enabled: true, stage: "CLOSE" as const, canImport: false, canSuggest: false, canReview: false, canClose: false };

    expect(canWriteBankReconciliation({ ...base, canImport: true }, "IMPORT")).toBe(true);
    expect(canWriteBankReconciliation({ ...base, canSuggest: true }, "SUGGEST")).toBe(true);
    expect(canWriteBankReconciliation({ ...base, canReview: true }, "REVIEW")).toBe(true);
    expect(canWriteBankReconciliation({ ...base, canClose: true }, "CLOSE")).toBe(true);
    expect((["IMPORT", "SUGGEST", "REVIEW", "CLOSE"] as const).map((action) => canWriteBankReconciliation(base, action))).toEqual([false, false, false, false]);
  });

  it("distinguishes unresolved, proposed, approved and classified lines", () => {
    const line = { classification: null } as never;
    expect(reconciliationLineState(line, null)).toBe("UNMATCHED");
    expect(reconciliationLineState(line, { status: "PROPOSED" } as never)).toBe("PROPOSED");
    expect(reconciliationLineState(line, { status: "APPROVED" } as never)).toBe("APPROVED");
    expect(reconciliationLineState({ classification: "BANK_FEE" } as never, null)).toBe("CLASSIFIED");
  });

  it("recognizes canonical zero values without floating point conversion", () => {
    expect(isZeroDecimal("0.0000")).toBe(true);
    expect(isZeroDecimal("-0.00")).toBe(true);
    expect(isZeroDecimal("0.0001")).toBe(false);
  });

  it("exports UTF-8 CSV while neutralizing spreadsheet formulas", () => {
    const csv = reconciliationCsv(["Reference", "Amount"], [["=HYPERLINK(1)", "-25.0000"]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("\"'=HYPERLINK(1)\"");
    expect(csv).toContain("\"-25.0000\"");
  });

  it("treats lines held by an approved group as grouped and resolved (ADR-077)", () => {
    const group = { id: "7", status: "APPROVED", bankStatementLineIds: ["1"], bookMovements: [{ key: "a" }, { key: "b" }] } as never;
    const released = { id: "8", status: "RELEASED", bankStatementLineIds: ["2"], bookMovements: [{ key: "c" }] } as never;
    expect(activeGroupForLine([group, released], "1")).toBe(group);
    expect(activeGroupForLine([group, released], "2")).toBeNull();
    expect(reconciliationLineState({ classification: null } as never, null, group)).toBe("GROUPED");
    expect(reconciliationLineState({ classification: null } as never, { status: "APPROVED" } as never, group)).toBe("APPROVED");
    expect([...groupedBookMovementKeys([group, released])]).toEqual(["a", "b"]);
    const session = { lines: [{ id: "1", classification: null }, { id: "2", classification: null }], matches: [], groups: [group, released] } as never;
    expect(unresolvedLineCount(session)).toBe(1);
  });

  it("sums group amounts exactly and enforces the size rule", () => {
    expect(sumDecimals(["0.1000", "0.2000"])).toBe("0.3000");
    expect(sumDecimals(["-40.0000", "-60.0000"])).toBe("-100.0000");
    expect(groupDraftTotals(["300.0000"], ["100.0000", "200.0000"])).toEqual({ lines: "300.0000", movements: "300.0000", difference: "0.0000", sizeOk: true, balanced: true });
    expect(groupDraftTotals(["300.0000"], ["100.0000", "199.9999"]).difference).toBe("0.0001");
    expect(groupDraftTotals(["100.0000"], ["100.0000"]).sizeOk).toBe(false);
    expect(groupDraftTotals([], ["1.0000", "-1.0000"]).sizeOk).toBe(false);
  });
});
