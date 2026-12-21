import { describe, expect, it } from "vitest";
import { emptyForm, formToRequest, lineFields, newLine, requestToForm } from "./costing-form";

const label = (kind: string) => kind;

describe("costing pool allocation form", () => {
  it("builds a POOL_ALLOCATION request line with driver fields", () => {
    const form = emptyForm("unit");
    form.lines = [{
      ...newLine("POOL_ALLOCATION"), label: "كهرباء المصنع",
      poolAmount: "6000", totalDriverQuantity: "1000", driverQuantityPerOutput: "2", denominatorKind: "NORMAL",
    }];
    const request = formToRequest(form, label)!;
    expect(request.lines[0]).toEqual(expect.objectContaining({
      kind: "POOL_ALLOCATION", traceability: "INDIRECT", behavior: "FIXED", layer: "PRODUCTION", function: "OPERATIONS",
      pool: { poolAmount: "6000", totalDriverQuantity: "1000", driverQuantityPerOutput: "2", denominatorKind: "NORMAL" },
    }));
    expect(lineFields("POOL_ALLOCATION").pool).toBe(true);
  });

  it("refuses a pool line with a missing driver number", () => {
    const form = emptyForm("unit");
    form.lines = [{ ...newLine("POOL_ALLOCATION"), poolAmount: "6000", totalDriverQuantity: "", driverQuantityPerOutput: "2" }];
    expect(formToRequest(form, label)).toBeNull();
  });

  it("reopens a saved pool line as the same form values", () => {
    const form = emptyForm("unit");
    form.lines = [{
      ...newLine("POOL_ALLOCATION"), layer: "FULL",
      poolAmount: "3000", totalDriverQuantity: "500", driverQuantityPerOutput: "1.5", denominatorKind: "ACTUAL",
    }];
    const back = requestToForm(formToRequest(form, label)!);
    expect(back.lines[0]).toEqual(expect.objectContaining({
      kind: "POOL_ALLOCATION", layer: "FULL", poolAmount: "3000",
      totalDriverQuantity: "500", driverQuantityPerOutput: "1.5", denominatorKind: "ACTUAL",
    }));
  });
});
