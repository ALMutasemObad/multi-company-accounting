import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { ConsolidationError } from "./consolidation-ports.js";
import type { ConsolidationOwnershipService } from "./consolidation-ownership-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);

function sid(request: Request) {
  const entries = (request.headers.cookie ?? "").split(";")
    .map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value);
  return Object.fromEntries(entries).sid;
}

/** ADR-124: the group's ownership percentage of each company, in the group owner workspace. */
export function createConsolidationOwnershipRouter(auth: AuthService, service: ConsolidationOwnershipService) {
  const router = Router();
  const base = "/organizations/:organizationId/ownership";
  router.use(base, (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", Pragma: "no-cache", Expires: "0" });
    next();
  });
  const authenticate = (request: Request, requireCsrf: boolean) => auth.authenticate({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    requireCsrf,
  });

  router.get(base, async (request, response) => {
    const actor = await authenticate(request, false);
    response.json(await service.list(actor.userId, id.parse(request.params.organizationId)));
  });

  router.put(base, async (request, response) => {
    const actor = await authenticate(request, true);
    const body = bodies.setOrganizationOwnership.parse(request.body);
    response.json(await service.set(actor.userId, id.parse(request.params.organizationId), {
      companyId: BigInt(body.companyId),
      ownershipPercent: body.ownershipPercent,
      version: body.version,
    }));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ type: "about:blank", title: "Validation failed", status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof ConsolidationError) {
      const status = error.reason === "ORGANIZATION_ACCESS_DENIED" ? 403
        : error.reason === "ORGANIZATION_NOT_FOUND" ? 404
          : error.reason === "VERSION_CONFLICT" ? 409 : 422;
      response.status(status).json({
        type: "about:blank",
        title: "Ownership could not be saved",
        status,
        code: error.reason === "VERSION_CONFLICT" ? "VERSION_CONFLICT" : "BUSINESS_RULE_VIOLATION",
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
