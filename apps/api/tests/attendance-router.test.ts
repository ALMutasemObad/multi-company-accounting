import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createAttendanceRouter } from "../src/attendance/attendance-router.js";
import { AttendanceError } from "../src/attendance/attendance-service.js";

const id = "017c71ec-e778-4273-9d45-5214dd33faaa";
const context = { companyId: 11n, userId: 29n };
const entry = { employeeId: id, version: null, status: "PRESENT", checkIn: "08:00", checkOut: null };

function testApp() {
  const authorize = vi.fn().mockResolvedValue(context);
  const service = { day: vi.fn().mockResolvedValue({}), month: vi.fn().mockResolvedValue({}), monthReport: vi.fn().mockResolvedValue({ month: "2026-11", through: "2026-11-10", data: [] }), closeMonth: vi.fn().mockResolvedValue({ month: "2026-10", closed: true }), reopenMonth: vi.fn().mockResolvedValue({ month: "2026-10", closed: false }), saveDay: vi.fn().mockResolvedValue({ date: "2026-11-01", saved: 1 }) };
  const app = express();
  app.use(express.json());
  app.use(createAttendanceRouter({ authorize } as never, service as never));
  const save = (body: object) => request(app).post("/attendance/day").set("Idempotency-Key", "attendance-key-0001").send(body);
  return { app, authorize, service, save };
}

describe("attendance routes (ADR-051)", () => {
  it("saves a day with the manage permission, CSRF and an idempotency key", async () => {
    const { app, authorize, save } = testApp();
    const body = { date: "2026-11-01", entries: [entry] };
    await request(app).post("/attendance/day").send(body).expect(400);
    await save(body).expect(200);
    expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ permission: "attendance.manage", requireCsrf: true }));
  });

  it.each([
    ["no rows", { date: "2026-11-01", entries: [] }],
    ["a bad time", { date: "2026-11-01", entries: [{ ...entry, checkIn: "24:00" }] }],
    ["an unknown status", { date: "2026-11-01", entries: [{ ...entry, status: "SICK" }] }],
    ["a missing version", { date: "2026-11-01", entries: [{ employeeId: id, status: "PRESENT" }] }],
  ])("refuses %s", async (_label, body) => {
    const { service, save } = testApp();
    await save(body).expect(400);
    expect(service.saveDay).not.toHaveBeenCalled();
  });

  it("reads with the view permission and validates the period", async () => {
    const { app, authorize, service } = testApp();
    await request(app).get("/attendance/day").expect(200);
    await request(app).get("/attendance/month?month=2026-11&search=%20Ali%20").expect(200);
    await request(app).get("/attendance/month?month=2026-13").expect(400);
    await request(app).get("/attendance/day?date=2026-02-30").expect(400);
    expect(service.month).toHaveBeenCalledExactlyOnceWith(context, { page: 1, pageSize: 25, month: "2026-11", search: "Ali" });
    expect(new Set(authorize.mock.calls.map(([input]) => input.permission))).toEqual(new Set(["attendance.view"]));
  });

  it("downloads the month as an Excel file and refuses one that would be cut", async () => {
    const { app, service } = testApp();
    const response = await request(app).get("/attendance/month.xlsx?month=2026-11").expect(200);
    expect(response.headers["content-disposition"]).toBe("attachment; filename=attendance-2026-11.xlsx");
    expect(service.monthReport).toHaveBeenCalledWith(context, { month: "2026-11", search: undefined });
    service.monthReport.mockRejectedValue(new AttendanceError("ATTENDANCE_REPORT_TOO_LARGE"));
    await request(app).get("/attendance/month.xlsx").expect(422);
  });

  it("closes and reopens a month with its own permission, and reopens only with a reason (ADR-110)", async () => {
    const { app, authorize, service } = testApp();
    const post = (action: string, body: object) => request(app).post(`/attendance/month/${action}`).set("Idempotency-Key", "attendance-key-0002").send(body);
    await request(app).post("/attendance/month/close").send({ month: "2026-10" }).expect(400);
    await post("close", { month: "2026-10" }).expect(200);
    await post("reopen", { month: "2026-10" }).expect(400);
    await post("reopen", { month: "2026-10", reason: "تصحيح يوم" }).expect(200);
    expect(service.closeMonth).toHaveBeenCalledExactlyOnceWith(context, { month: "2026-10", idempotencyKey: "attendance-key-0002" });
    expect(service.reopenMonth).toHaveBeenCalledExactlyOnceWith(context, { month: "2026-10", reason: "تصحيح يوم", idempotencyKey: "attendance-key-0002" });
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "attendance.close", requireCsrf: true }));
  });

  it.each([["ATTENDANCE_EMPLOYEE_NOT_FOUND", 404], ["VERSION_CONFLICT", 409], ["ATTENDANCE_OWN_RECORD", 422]] as const)("maps %s to %d", async (reason, status) => {
    const { service, save } = testApp();
    service.saveDay.mockRejectedValue(new AttendanceError(reason));
    const response = await save({ date: "2026-11-01", entries: [entry] });
    expect([response.status, response.body.reason]).toEqual([status, reason]);
  });
});
