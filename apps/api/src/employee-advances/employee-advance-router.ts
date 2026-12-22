import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { EmployeeAdvanceError, type EmployeeAdvanceService } from "./employee-advance-service.js";

const publicId = z.string().uuid();
const idempotencyKey = (request: Request) => z.string().min(16).max(100).parse(request.header("Idempotency-Key"));
const search = z.string().trim().max(100).optional().transform((value) => value || undefined);
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "PAID", "SETTLED", "CANCELLED"]).optional(),
  search,
});
const exportQuery = z.object({
  status: z.enum(["DRAFT", "PAID", "SETTLED", "CANCELLED"]).optional(),
  search,
});

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value)).sid;
}

/** ADR-093 routes. Paying, settling and reversing post journals and need their own permission. */
export function createEmployeeAdvanceRouter(auth: AuthService, advances: EmployeeAdvanceService) {
  const router = Router();
  const authorize = (request: Request, permission: string, requireCsrf: boolean) => auth.authorize({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    permission,
    requireCsrf,
  });
  const id = (request: Request) => publicId.parse(request.params.advanceId);

  router.get("/employee-advances", async (request, response) => {
    const context = await authorize(request, "employee_advances.view", false);
    response.json(await advances.list(context, listQuery.parse(request.query)));
  });
  router.get("/employee-advances/export/:format", async (request, response) => {
    const context = await authorize(request, "employee_advances.view", false);
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const exported = await advances.exportList(context, exportQuery.parse(request.query), format);
    response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8"
      : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    response.send(exported.content);
  });
  router.get("/employee-advances/balances", async (request, response) => {
    const context = await authorize(request, "employee_advances.view", false);
    response.json(await advances.balances(context));
  });
  router.get("/employee-advances/options", async (request, response) => {
    const context = await authorize(request, "employee_advances.view", false);
    response.json(await advances.options(context, search.parse(request.query.search)));
  });
  router.post("/employee-advances", async (request, response) => {
    const context = await authorize(request, "employee_advances.manage", true);
    response.status(201).json(await advances.create(context, {
      ...bodies.createEmployeeAdvance.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/employee-advances/:advanceId/cancel", async (request, response) => {
    const context = await authorize(request, "employee_advances.manage", true);
    response.json(await advances.cancel(context, id(request), {
      ...bodies.cancelEmployeeAdvance.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/employee-advances/:advanceId/pay", async (request, response) => {
    const context = await authorize(request, "employee_advances.post", true);
    response.json(await advances.pay(context, id(request), {
      ...bodies.payEmployeeAdvance.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/employee-advances/:advanceId/reverse", async (request, response) => {
    const context = await authorize(request, "employee_advances.post", true);
    response.json(await advances.reverse(context, id(request), {
      ...bodies.reverseEmployeeAdvance.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/employee-advances/:advanceId/settlements", async (request, response) => {
    const context = await authorize(request, "employee_advances.post", true);
    response.json(await advances.settle(context, id(request), {
      ...bodies.settleEmployeeAdvance.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });
  router.post("/employee-advances/:advanceId/settlements/:settlementId/reverse", async (request, response) => {
    const context = await authorize(request, "employee_advances.post", true);
    response.json(await advances.reverseSettlement(context, id(request), publicId.parse(request.params.settlementId), {
      ...bodies.reverseEmployeeAdvanceSettlement.parse(request.body), idempotencyKey: idempotencyKey(request) }));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof EmployeeAdvanceError) {
      const status = ["ADVANCE_NOT_FOUND", "SETTLEMENT_NOT_FOUND", "ADVANCE_EMPLOYEE_NOT_FOUND"].includes(error.reason)
        ? 404
        : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS", "SETTLEMENTS_EXIST",
          "POSTING_ACCOUNTING_DEFAULT_MAPPING_CHANGED"].includes(error.reason) ? 409 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
