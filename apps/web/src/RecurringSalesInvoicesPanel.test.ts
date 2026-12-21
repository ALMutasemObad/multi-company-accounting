import { describe, expect, it } from "vitest";
import { recurringLineAmount, recurringSalesInvoiceBody, recurringSalesLinesProblem, type DraftLine } from "./RecurringSalesInvoicesPanel";

const line = (patch: Partial<DraftLine> = {}): DraftLine => ({ description: "زيارة صيانة", quantity: "2", unitPrice: "500", discountAmount: "", revenueAccountId: "7", taxRateId: "", ...patch });

describe("recurring sales invoice lines", () => {
  it("prices a line before tax at four places", () => {
    expect(recurringLineAmount(line({ discountAmount: "100" }))).toBe(9_000_000n);
    expect(recurringLineAmount(line({ quantity: "0.3333", unitPrice: "3" }))).toBe(10_000n * 1n - 1n);
    expect(recurringLineAmount(line({ discountAmount: "1000.0001" }))).toBeNull();
    expect(recurringLineAmount(line({ quantity: "0" }))).toBeNull();
    expect(recurringLineAmount(line({ unitPrice: "1.23456" }))).toBeNull();
  });

  it("names what the server would refuse", () => {
    expect(recurringSalesLinesProblem([line()])).toBeNull();
    expect(recurringSalesLinesProblem([])).toBe("incomplete");
    expect(recurringSalesLinesProblem([line({ revenueAccountId: "" })])).toBe("incomplete");
    expect(recurringSalesLinesProblem([line({ description: "  " })])).toBe("incomplete");
    expect(recurringSalesLinesProblem([line(), line({ quantity: "-1" })])).toBe("amount");
  });

  it("sends amounts at four places and leaves empty fields out as null", () => {
    const body = recurringSalesInvoiceBody({ name: " عقد ", customerId: "5", description: " صيانة ", notes: " ", dueDays: "15", frequency: "MONTHLY", startDate: "2049-01-31", endDate: "" }, [line({ quantity: "1.5" })]);
    expect(body).toMatchObject({ name: "عقد", description: "صيانة", notes: null, dueDays: 15, endDate: null });
    expect(body.lines[0]).toEqual({ description: "زيارة صيانة", quantity: "1.5000", unitPrice: "500.0000", discountAmount: "0.0000", revenueAccountId: "7", taxRateId: null });
  });
});
