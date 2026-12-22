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
  const service = { day: vi.fn().mockResolvedValue({}), month: vi.fn().mockResolvedValue({}), saveDay: vi.fn().mockResolvedValue({ date: "2026-11-01", saved: 1 }) };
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

  it.each([["ATTENDANCE_EMPLOYEE_NOT_FOUND", 404], ["VERSION_CONFLICT", 409], ["ATTENDANCE_OWN_RECORD", 422]] as const)("maps %s to %d", async (reason, status) => {
    const { service, save } = testApp();
    service.saveDay.mockRejectedValue(new AttendanceError(reason));
    const response = await save({ date: "2026-11-01", entries: [entry] });
    expect([response.status, response.body.reason]).toEqual([status, reason]);
  });
});
