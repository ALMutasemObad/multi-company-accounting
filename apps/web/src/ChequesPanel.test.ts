import { describe, expect, it } from "vitest";
import { chequeActions, chequeDaysToDue, chequesExportPath } from "./ChequesPanel";

describe("cheque register helpers (ADR-071)", () => {
  it("offers deposit only for pending incoming cheques", () => {
    expect(chequeActions({ direction: "INCOMING", status: "PENDING" })).toEqual(["deposit", "clear", "return"]);
    expect(chequeActions({ direction: "OUTGOING", status: "PENDING" })).toEqual(["clear", "return"]);
    expect(chequeActions({ direction: "INCOMING", status: "DEPOSITED" })).toEqual(["clear", "return"]);
  });

  it("offers nothing once a cheque cleared or came back", () => {
    expect(chequeActions({ direction: "INCOMING", status: "CLEARED" })).toEqual([]);
    expect(chequeActions({ direction: "OUTGOING", status: "RETURNED" })).toEqual([]);
  });

  it("counts whole days to the due date, negative when overdue", () => {
    expect(chequeDaysToDue("2067-05-10", "2067-05-01")).toBe(9);
    expect(chequeDaysToDue("2067-05-01", "2067-05-01")).toBe(0);
    expect(chequeDaysToDue("2067-02-27", "2067-03-01")).toBe(-2);
  });
});

describe("cheque register export", () => {
  it("builds the export path with the screen filters only", () => {
    expect(chequesExportPath({ status: "PENDING", direction: "INCOMING" }, "csv")).toBe("/cheques/export/csv?status=PENDING&direction=INCOMING");
    expect(chequesExportPath({ status: "", direction: "" }, "pdf")).toBe("/cheques/export/pdf");
  });
});
