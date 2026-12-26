import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { IntercompanyError } from "./intercompany-ports.js";
import type { IntercompanyService } from "./intercompany-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value));

function sid(request: Request) {
  const entries = (request.headers.cookie ?? "").split(";")
    .map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value);
  return Object.fromEntries(entries).sid;
}

/** ADR-120: intercompany links and balances in the group owner workspace. */
export function createIntercompanyRouter(auth: AuthService, service: IntercompanyService) {
  const router = Router();
  router.use("/organizations/:organizationId/intercompany", (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", Pragma: "no-cache", Expires: "0" });
    next();
  });
  const authenticate = (request: Request, requireCsrf: boolean) => auth.authenticate({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    requireCsrf,
  });

  router.get("/organizations/:organizationId/intercompany", async (request, response) => {
    const actor = await authenticate(request, false);
    response.json(await service.overview(actor.userId, id.parse(request.params.organizationId), date.parse(request.query.asOf)));
  });

  router.get("/organizations/:organizationId/intercompany/options", async (request, response) => {
    const actor = await authenticate(request, false);
    response.json(await service.options(actor.userId, id.parse(request.params.organizationId), id.parse(request.query.companyId)));
  });

  router.put("/organizations/:organizationId/intercompany/counterparties", async (request, response) => {
    const actor = await authenticate(request, true);
    response.json(await service.setCounterparty(
      actor.userId,
      id.parse(request.params.organizationId),
      bodies.setIntercompanyCounterparty.parse(request.body),
    ));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ type: "about:blank", title: "Validation failed", status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof IntercompanyError) {
      const status = error.reason === "ORGANIZATION_ACCESS_DENIED" || error.reason === "INTERCOMPANY_PERMISSION_REQUIRED"
        ? 403
        : error.reason === "ORGANIZATION_NOT_FOUND"
          ? 404
          : error.reason === "VERSION_CONFLICT" || error.reason === "INTERCOMPANY_PARTY_IN_USE"
            ? 409
            : 422;
      response.status(status).json({
        type: "about:blank",
        title: "Intercompany operation failed",
        status,
        code: error.reason === "VERSION_CONFLICT" ? "VERSION_CONFLICT" : "BUSINESS_RULE_VIOLATION",
        reason: error.reason,
        requestId: response.locals.requestId,
      });
      return;
    }
    next(error);
  };
  router.use("/organizations/:organizationId/intercompany", errors);
  return router;
}
