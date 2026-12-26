import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { ConsolidationError } from "./consolidation-ports.js";
import type { ConsolidationService } from "./consolidation-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value));
const currencyCode = z.string().regex(/^[A-Z]{3}$/u).optional();

function sid(request: Request) {
  const entries = (request.headers.cookie ?? "").split(";")
    .map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value);
  return Object.fromEntries(entries).sid;
}

/** ADR-121: consolidated statements in the group owner workspace. */
export function createConsolidationRouter(auth: AuthService, service: ConsolidationService) {
  const router = Router();
  const base = "/organizations/:organizationId/consolidated-statements";
  router.use(base, (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", Pragma: "no-cache", Expires: "0" });
    next();
  });
  const authenticate = (request: Request) => auth.authenticate({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    requireCsrf: false,
  });

  router.get(`${base}/financial-position`, async (request, response) => {
    const actor = await authenticate(request);
    response.json(await service.statement(actor.userId, id.parse(request.params.organizationId), {
      statement: "FINANCIAL_POSITION",
      asOf: date.parse(request.query.asOf),
      currencyCode: currencyCode.parse(request.query.currencyCode),
    }));
  });

  router.get(`${base}/income-statement`, async (request, response) => {
    const actor = await authenticate(request);
    response.json(await service.statement(actor.userId, id.parse(request.params.organizationId), {
      statement: "INCOME_STATEMENT",
      dateFrom: date.parse(request.query.dateFrom),
      dateTo: date.parse(request.query.dateTo),
      currencyCode: currencyCode.parse(request.query.currencyCode),
    }));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ type: "about:blank", title: "Validation failed", status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof ConsolidationError) {
      const status = error.reason === "ORGANIZATION_ACCESS_DENIED" ? 403 : error.reason === "ORGANIZATION_NOT_FOUND" ? 404 : 422;
      response.status(status).json({
        type: "about:blank",
        title: "Consolidated statement could not be prepared",
        status,
        code: "BUSINESS_RULE_VIOLATION",
        reason: error.reason,
        requestId: response.locals.requestId,
      });
      return;
    }
    next(error);
  };
  router.use(base, errors);
  return router;
}
