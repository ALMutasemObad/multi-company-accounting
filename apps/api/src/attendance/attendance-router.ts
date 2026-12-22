import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { attendanceMonthXlsx } from "./attendance-month-xlsx.js";
import { AttendanceError, type AttendanceService } from "./attendance-service.js";

const idempotencyKey = (request: Request) => z.string().min(16).max(100).parse(request.header("Idempotency-Key"));
const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(100).optional().transform((value) => value || undefined),
};
const dayQuery = z.object({ ...page, date: z.iso.date().optional() });
const monthQuery = z.object({ ...page, month: z.string().regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/).optional() });
const monthReportQuery = monthQuery.omit({ page: true, pageSize: true });

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value)).sid;
}

/** ADR-051 routes. Attendance has no route that reaches payroll or the ledger. */
export function createAttendanceRouter(auth: AuthService, attendance: AttendanceService) {
  const router = Router();
  const authorize = (request: Request, permission: string, requireCsrf: boolean) => auth.authorize({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    permission,
    requireCsrf,
  });

  router.get("/attendance/day", async (request, response) => {
    const context = await authorize(request, "attendance.view", false);
    response.json(await attendance.day(context, dayQuery.parse(request.query)));
  });
  router.post("/attendance/day", async (request, response) => {
    const context = await authorize(request, "attendance.manage", true);
    response.json(await attendance.saveDay(context, {
      ...bodies.saveAttendanceDay.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.get("/attendance/month", async (request, response) => {
    const context = await authorize(request, "attendance.view", false);
    response.json(await attendance.month(context, monthQuery.parse(request.query)));
  });

  router.post("/attendance/month/close", async (request, response) => {
    const context = await authorize(request, "attendance.close", true);
    response.json(await attendance.closeMonth(context, {
      ...bodies.closeAttendanceMonth.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/attendance/month/reopen", async (request, response) => {
    const context = await authorize(request, "attendance.close", true);
    response.json(await attendance.reopenMonth(context, {
      ...bodies.reopenAttendanceMonth.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });

  router.get("/attendance/month.xlsx", async (request, response) => {
    const context = await authorize(request, "attendance.view", false);
    const month = await attendance.monthReport(context, monthReportQuery.parse(request.query));
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("Content-Disposition", `attachment; filename=attendance-${month.month}.xlsx`);
    response.send(attendanceMonthXlsx(month));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof AttendanceError) {
      const status = error.reason === "ATTENDANCE_EMPLOYEE_NOT_FOUND" ? 404
        : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason) ? 409 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
