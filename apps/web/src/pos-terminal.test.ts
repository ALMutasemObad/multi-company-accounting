import { describe, expect, it } from "vitest";
import { selectedPosTerminal, type PosTerminal } from "./PosTerminalPicker";

const reference = (id: string) => ({ id, code: `C-${id}`, nameAr: id, nameEn: null });
const terminal = (id: string, warehouse: string, drawer: string): PosTerminal => ({ ...reference(id), branch: reference("1"),
  warehouse: reference(warehouse), cashBankAccount: reference(drawer), isActive: true, version: 1 });
const field = (id: string | null) => ({ id, source: "choice" as const, status: "loading" as const });

describe("POS terminal choice (ADR-107)", () => {
  const terminals = [terminal("1", "10", "20"), terminal("2", "10", "21")];

  it("names the terminal only when both its warehouse and drawer are chosen", () => {
    const chosen = (warehouse: string | null, drawer: string | null) =>
      selectedPosTerminal(terminals, { warehouseId: field(warehouse), cashBankAccountId: field(drawer) })?.id;
    expect(chosen("10", "21")).toBe("2");
    expect(chosen("11", "21")).toBeUndefined();
    expect(chosen(null, null)).toBeUndefined();
  });
});
