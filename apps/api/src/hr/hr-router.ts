import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { HrError, type HrService } from "./hr-service.js";
import { leaveBalancesXlsx } from "./hr-leave-balance-report.js";
import type { HrCompanyHolidayService } from "./hr-company-holiday-service.js";
import type { HrLeaveRequestService } from "./hr-leave-request-service.js";
import type { HrLeaveService } from "./hr-leave-service.js";
import type { HrLeaveYearClosing } from "./hr-leave-year-closing.js";
import type { HrWorkScheduleService } from "./hr-work-schedule-service.js";
import {
  HrEndOfServiceEstimateError,
  type HrEndOfServiceEstimateService,
} from "./hr-end-of-service-estimate-service.js";

const publicId = z.string().uuid();
const booleanQuery = z.enum(["true", "false"]).transform((value) => value === "true");
const idempotencyKey = (request: Request) => z.string().min(16).max(100).parse(request.header("Idempotency-Key"));
const structureQuery = z.object({
  active: booleanQuery.optional(),
  search: z.string().trim().min(1).max(160).optional(),
});
const balanceQuery = z.object({
  employeeId: publicId.optional(),
  leaveTypeId: publicId.optional(),
  leaveYear: z.coerce.number().int().min(2000).max(2100).optional(),
});
const balanceReportQuery = z.object({ leaveYear: z.coerce.number().int().min(2000).max(2100) });
const holidayQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
const yearClosingQuery = z.object({
  leaveYear: z.coerce.number().int().min(2000).max(2099),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const leaveRequestQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"]).optional(),
  employeeId: publicId.optional(),
});
const endOfServiceEstimateQuery = z.object({
  reason: z.enum([
    "RESIGNATION", "ARTICLE_87", "CONTRACT_EXPIRY", "EMPLOYER_TERMINATION",
    "RETIREMENT", "DEATH", "DISABILITY", "DISMISSAL_FOR_CAUSE",
  ]),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v)
    .optional(),
});
const employeeQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().min(1).max(160).optional(),
  status: z.enum(["ACTIVE", "ON_LEAVE", "TERMINATED"]).optional(),
  departmentId: publicId.optional(),
});

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((part) => part.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}

export function createHrRouter(auth: AuthService, hr: HrService, leave: HrLeaveService, leaveRequests: HrLeaveRequestService, leaveYears: HrLeaveYearClosing, holidays: HrCompanyHolidayService, workSchedules: HrWorkScheduleService, endOfServiceEstimate?: HrEndOfServiceEstimateService) {
  const router = Router();
  const authorize = (request: Request, permission: string, requireCsrf: boolean) => auth.authorize({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    permission,
    requireCsrf,
  });

  router.get("/hr/departments", async (request, response) => {
    const context = await authorize(request, "hr.structure.view", false);
    response.json(await hr.listDepartments(context, structureQuery.parse(request.query)));
  });
  router.post("/hr/departments", async (request, response) => {
    const context = await authorize(request, "hr.structure.manage", true);
    response.status(201).json(await hr.createDepartment(context, { ...bodies.createHrDepartment.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.patch("/hr/departments/:departmentId", async (request, response) => {
    const context = await authorize(request, "hr.structure.manage", true);
    response.json(await hr.updateDepartment(context, publicId.parse(request.params.departmentId), bodies.updateHrDepartment.parse(request.body)));
  });
  router.get("/hr/positions", async (request, response) => {
    const context = await authorize(request, "hr.structure.view", false);
    response.json(await hr.listPositions(context, structureQuery.parse(request.query)));
  });
  router.post("/hr/positions", async (request, response) => {
    const context = await authorize(request, "hr.structure.manage", true);
    response.status(201).json(await hr.createPosition(context, { ...bodies.createHrPosition.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.patch("/hr/positions/:positionId", async (request, response) => {
    const context = await authorize(request, "hr.structure.manage", true);
    response.json(await hr.updatePosition(context, publicId.parse(request.params.positionId), bodies.updateHrPosition.parse(request.body)));
  });
  router.get("/hr/work-schedules", async (request, response) => {
    const context = await authorize(request, "hr.structure.view", false);
    response.json(await workSchedules.list(context, structureQuery.parse(request.query)));
  });
  router.post("/hr/work-schedules", async (request, response) => {
    const context = await authorize(request, "hr.structure.manage", true);
    response.status(201).json(await workSchedules.create(context, { ...bodies.createHrWorkSchedule.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.patch("/hr/work-schedules/:workScheduleId", async (request, response) => {
    const context = await authorize(request, "hr.structure.manage", true);
    response.json(await workSchedules.update(context, publicId.parse(request.params.workScheduleId), bodies.updateHrWorkSchedule.parse(request.body)));
  });
  router.get("/hr/employees", async (request, response) => {
    const context = await authorize(request, "hr.employees.view", false);
    response.json(await hr.listEmployees(context, employeeQuery.parse(request.query)));
  });
  router.post("/hr/employees", async (request, response) => {
    const context = await authorize(request, "hr.employees.manage", true);
    const body = bodies.createEmployee.parse(request.body);
    response.status(201).json(await hr.createEmployee(context, {
      ...body,
      idempotencyKey: idempotencyKey(request),
    }));
  });
  router.get("/hr/employees/:employeeId", async (request, response) => {
    const context = await authorize(request, "hr.employees.view", false);
    response.json(await hr.getEmployee(context, publicId.parse(request.params.employeeId)));
  });
  router.patch("/hr/employees/:employeeId", async (request, response) => {
    const context = await authorize(request, "hr.employees.manage", true);
    const body = bodies.updateEmployee.parse(request.body);
    response.json(await hr.updateEmployee(context, publicId.parse(request.params.employeeId), {
      ...body,
    }));
  });
  router.post("/hr/employees/:employeeId/transition", async (request, response) => {
    const context = await authorize(request, "hr.employees.manage", true);
    response.json(await hr.transitionEmployee(context, publicId.parse(request.params.employeeId), {
      ...bodies.transitionEmployee.parse(request.body),
      idempotencyKey: idempotencyKey(request),
    }));
  });
  router.get("/hr/employees/:employeeId/end-of-service-estimate", async (request, response) => {
    const context = await authorize(request, "hr.employees.view", false);
    if (!endOfServiceEstimate) {
      response.status(503).json({ status: 503, code: "SERVICE_UNAVAILABLE", reason: "END_OF_SERVICE_ESTIMATE_NOT_CONFIGURED" });
      return;
    }
    response.json(await endOfServiceEstimate.estimate(
      context, publicId.parse(request.params.employeeId),
      endOfServiceEstimateQuery.parse(request.query),
    ));
  });
  router.get("/hr/employees/:employeeId/contracts", async (request, response) => {
    const context = await authorize(request, "hr.contracts.view", false);
    response.json(await hr.listContracts(context, publicId.parse(request.params.employeeId)));
  });
  router.post("/hr/employees/:employeeId/contracts", async (request, response) => {
    const context = await authorize(request, "hr.contracts.manage", true);
    response.status(201).json(await hr.createContract(context, publicId.parse(request.params.employeeId), {
      ...bodies.createEmploymentContract.parse(request.body),
      idempotencyKey: idempotencyKey(request),
    }));
  });
  router.post("/hr/employees/:employeeId/contracts/:contractId/end", async (request, response) => {
    const context = await authorize(request, "hr.contracts.manage", true);
    response.json(await hr.endContract(
      context,
      publicId.parse(request.params.employeeId),
      publicId.parse(request.params.contractId),
      { ...bodies.endEmploymentContract.parse(request.body), idempotencyKey: idempotencyKey(request) },
    ));
  });

  router.get("/hr/leave/types", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await leave.listLeaveTypes(context, structureQuery.parse(request.query)));
  });
  router.post("/hr/leave/types", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.status(201).json(await leave.createLeaveType(context, { ...bodies.createHrLeaveType.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.patch("/hr/leave/types/:leaveTypeId", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leave.updateLeaveType(context, publicId.parse(request.params.leaveTypeId), bodies.updateHrLeaveType.parse(request.body)));
  });
  router.get("/hr/leave/settings", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await leave.getLeaveSettings(context));
  });
  router.patch("/hr/leave/settings", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leave.updateLeaveSettings(context, bodies.updateHrLeaveSettings.parse(request.body)));
  });
  router.get("/hr/leave/balances", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await leave.listBalances(context, balanceQuery.parse(request.query)));
  });
  router.get("/hr/leave/balances.xlsx", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    const { leaveYear } = balanceReportQuery.parse(request.query);
    const rows = await leave.balanceReport(context, leaveYear);
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("Content-Disposition", `attachment; filename=leave-balances-${leaveYear}.xlsx`);
    response.send(leaveBalancesXlsx(rows, leaveYear));
  });
  router.get("/hr/leave/balances/:balanceId/movements", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await leave.listMovements(context, publicId.parse(request.params.balanceId)));
  });
  router.post("/hr/leave/balances/:balanceId/adjustments", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leave.adjustBalance(context, publicId.parse(request.params.balanceId), {
      ...bodies.adjustHrLeaveBalance.parse(request.body),
      idempotencyKey: idempotencyKey(request),
    }));
  });
  router.post("/hr/leave/grants", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leave.grantLeave(context, { ...bodies.grantHrLeave.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });

  router.get("/hr/leave/holidays", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await holidays.list(context, holidayQuery.parse(request.query).year));
  });
  router.post("/hr/leave/holidays", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.status(201).json(await holidays.create(context, { ...bodies.createHrCompanyHolidays.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.delete("/hr/leave/holidays/:holidayId", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    await holidays.remove(context, publicId.parse(request.params.holidayId));
    response.status(204).end();
  });
  router.get("/hr/leave/year-closings", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", false);
    response.json(await leaveYears.preview(context, yearClosingQuery.parse(request.query)));
  });
  router.post("/hr/leave/year-closings", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leaveYears.close(context, { ...bodies.closeHrLeaveYear.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.get("/hr/leave/my", async (request, response) => {
    const context = await authorize(request, "hr.leave.request", false);
    response.json(await leaveRequests.mine(context));
  });
  router.get("/hr/leave/requests", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await leaveRequests.list(context, leaveRequestQuery.parse(request.query)));
  });
  router.post("/hr/leave/requests", async (request, response) => {
    const body = bodies.createHrLeaveRequest.parse(request.body);
    // Asking for someone else is an HR act; asking for oneself is self-service.
    const context = await authorize(request, body.employeeId ? "hr.leave.manage" : "hr.leave.request", true);
    response.status(201).json(await leaveRequests.create(context, { ...body, idempotencyKey: idempotencyKey(request) }));
  });
  router.get("/hr/leave/requests/:requestId", async (request, response) => {
    const context = await authorize(request, "hr.leave.view", false);
    response.json(await leaveRequests.get(context, publicId.parse(request.params.requestId)));
  });
  router.patch("/hr/leave/requests/:requestId", async (request, response) => {
    const context = await authorize(request, "hr.leave.request", true);
    response.json(await leaveRequests.update(context, publicId.parse(request.params.requestId), {
      ...bodies.updateHrLeaveRequest.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/hr/leave/requests/:requestId/discard", async (request, response) => {
    const context = await authorize(request, "hr.leave.request", true);
    response.json(await leaveRequests.discard(context, publicId.parse(request.params.requestId), {
      ...bodies.discardHrLeaveRequest.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/hr/leave/requests/:requestId/cancel", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leaveRequests.cancelApproved(context, publicId.parse(request.params.requestId), {
      ...bodies.cancelHrLeaveRequest.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/hr/leave/requests/:requestId/return", async (request, response) => {
    const context = await authorize(request, "hr.leave.manage", true);
    response.json(await leaveRequests.recordReturn(context, publicId.parse(request.params.requestId), {
      ...bodies.returnFromHrLeave.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof HrEndOfServiceEstimateError) {
      const status = error.reason === "OWNER_REQUIRED" ? 403
        : error.reason === "NOT_FOUND" ? 404 : 422;
      response.status(status).json({ status, code: status === 403 ? "FORBIDDEN" : "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    if (error instanceof HrError) {
      const status = ["NOT_FOUND", "REFERENCE_NOT_FOUND", "USER_NOT_FOUND", "MANAGER_NOT_FOUND", "LEAVE_REQUEST_NOT_FOUND"].includes(error.reason)
        ? 404
        : ["VERSION_CONFLICT", "USER_ALREADY_LINKED", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason)
          ? 409
          : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
