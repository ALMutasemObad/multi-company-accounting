import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createEmployeeAdvanceRouter } from "../src/employee-advances/employee-advance-router.js";
import { EmployeeAdvanceError } from "../src/employee-advances/employee-advance-service.js";

const id = "017c71ec-e778-4273-9d45-5214dd33faaa";
const context = { companyId: 11n, userId: 29n };

function testApp() {
  const authorize = vi.fn().mockResolvedValue(context);
  const result = { id, version: 1 };
  const service = Object.fromEntries(["list", "balances", "options", "create", "cancel", "pay", "reverse", "settle", "reverseSettlement"]
    .map((name) => [name, vi.fn().mockResolvedValue(result)]));
  service.exportList = vi.fn().mockResolvedValue({ content: Buffer.from("csv"), filename: "employee-advances.csv", rowCount: 1 });
  const app = express();
  app.use(express.json());
  app.use(createEmployeeAdvanceRouter({ authorize } as never, service as never));
  return { app, authorize, service };
}

describe("employee advance routes (ADR-093)", () => {
  it.each([
    ["", "manage", { employeeId: id, kind: "ADVANCE", amount: "10.00", purpose: "Advance" }, 201],
    [`/${id}/cancel`, "manage", { version: 0, reason: "Mistake" }, 200],
    [`/${id}/pay`, "post", { version: 0, paidOn: "2026-12-01", cashBankAccountId: "5" }, 200],
    [`/${id}/reverse`, "post", { version: 1, reversalDate: "2026-12-02", reason: "Mistake" }, 200],
    [`/${id}/settlements`, "post", { version: 1, kind: "EXPENSE", amount: "1.50", settledOn: "2026-12-02", description: "Fuel" }, 200],
    [`/${id}/settlements/${id}/reverse`, "post", { version: 2, reversalDate: "2026-12-03" }, 200],
  ] as const)("POST /employee-advances%s needs employee_advances.%s with CSRF and an idempotency key", async (path, permission, body, status) => {
    const { app, authorize } = testApp();
    const send = () => request(app).post(`/employee-advances${path}`).set("X-CSRF-Token", "csrf").send(body);
    await send().expect(400);
    await send().set("Idempotency-Key", "advance-key-000001").expect(status);
    expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ permission: `employee_advances.${permission}`, requireCsrf: true }));
  });

  it("reads with the view permission and passes validated filters", async () => {
    const { app, authorize, service } = testApp();
    await request(app).get("/employee-advances?status=SETTLED&search=%20Ali%20").expect(200);
    await request(app).get("/employee-advances/balances").expect(200);
    await request(app).get("/employee-advances/options?search=").expect(200);
    await request(app).get("/employee-advances?status=OPEN").expect(400);
    expect(service.list).toHaveBeenCalledExactlyOnceWith(context, { page: 1, pageSize: 25, status: "SETTLED", search: "Ali" });
    expect(service.options).toHaveBeenCalledWith(context, undefined);
    expect(new Set(authorize.mock.calls.map(([input]) => input.permission))).toEqual(new Set(["employee_advances.view"]));
  });

  it("exports with the view permission and the screen filters", async () => {
    const { app, authorize, service } = testApp();
    const response = await request(app).get("/employee-advances/export/csv?status=PAID&search=%20Ali%20").expect(200);
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="employee-advances.csv"');
    expect(service.exportList).toHaveBeenCalledExactlyOnceWith(context, { status: "PAID", search: "Ali" }, "csv");
    await request(app).get("/employee-advances/export/docx").expect(400);
    await request(app).get("/employee-advances/export/pdf?status=OPEN").expect(400);
    expect(new Set(authorize.mock.calls.map(([input]) => input.permission))).toEqual(new Set(["employee_advances.view"]));
  });

  it.each([["ADVANCE_NOT_FOUND", 404], ["VERSION_CONFLICT", 409], ["SETTLEMENT_EXCEEDS_BALANCE", 422]] as const)("maps %s to %d", async (reason, status) => {
    const { app, service } = testApp();
    service.cancel!.mockRejectedValue(new EmployeeAdvanceError(reason));
    const response = await request(app).post(`/employee-advances/${id}/cancel`).set("Idempotency-Key", "advance-key-000001").send({ version: 0, reason: "Mistake" });
    expect([response.status, response.body.reason]).toEqual([status, reason]);
  });
});
