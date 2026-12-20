import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { ConflictCheckError, type ProfessionalConflictCheckService } from "./professional-conflict-check-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["PENDING", "CLEARED", "DECLINED"]).optional(),
  customerId: id.optional(),
  search: z.string().trim().min(1).max(200).optional(),
  available: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((part) => part.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}

// ADR-081 (F2): conflict-of-interest checks before a legal matter is opened.
export function createProfessionalConflictCheckRouter(auth: AuthService, checks: ProfessionalConflictCheckService) {
  const router = Router();
  const authorize = (request: Request, permission: string, requireCsrf: boolean) => auth.authorize({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    permission,
    requireCsrf,
  });
  const checkId = (request: Request) => id.parse(request.params.conflictCheckId);

  router.get("/professional-conflict-checks", async (request, response) => {
    const context = await authorize(request, "professional_conflict_checks.view", false);
    response.json(await checks.list(context, query.parse(request.query)));
  });
  router.post("/professional-conflict-checks", async (request, response) => {
    const context = await authorize(request, "professional_conflict_checks.manage", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await checks.create(context, bodies.createProfessionalConflictCheck.parse(request.body), key));
  });
  router.get("/professional-conflict-checks/:conflictCheckId", async (request, response) => {
    const context = await authorize(request, "professional_conflict_checks.view", false);
    response.json(await checks.get(context, checkId(request)));
  });
  router.post("/professional-conflict-checks/:conflictCheckId/search", async (request, response) => {
    const context = await authorize(request, "professional_conflict_checks.manage", true);
    response.json(await checks.search(context, checkId(request), bodies.searchProfessionalConflictCheck.parse(request.body).version));
  });
  router.post("/professional-conflict-checks/:conflictCheckId/decide", async (request, response) => {
    const context = await authorize(request, "professional_conflict_checks.decide", true);
    response.json(await checks.decide(context, checkId(request), bodies.decideProfessionalConflictCheck.parse(request.body)));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof ConflictCheckError) {
      const status = ["NOT_FOUND", "CUSTOMER_NOT_FOUND"].includes(error.reason) ? 404
        : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason) ? 409 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
