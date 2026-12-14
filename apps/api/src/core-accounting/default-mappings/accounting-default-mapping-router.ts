import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../../generated/openapi-request-guards.js";
import {
  AccountingDefaultMappingCommandError,
  type AccountingDefaultMappingService,
} from "./accounting-default-mapping-service.js";

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value)).sid;
}

export function createAccountingDefaultMappingRouter(auth: AuthService, service: AccountingDefaultMappingService) {
  const router = Router();
  const authorize = (request: Request, permission: string, requireCsrf: boolean) => auth.authorize({
    sid: sid(request), csrfToken: request.header("X-CSRF-Token") ?? undefined, permission, requireCsrf,
  });
  router.get("/accounting/default-mappings", async (request, response) => {
    response.json(await service.list(await authorize(request, "accounts.view", false)));
  });
  router.put("/accounting/default-mappings/:key", async (request, response) => {
    const context = await authorize(request, "accounting_defaults.manage", true);
    const key = z.string().regex(/^[A-Z_]{3,64}$/).parse(request.params.key);
    const body = bodies.setAccountingDefaultMapping.parse(request.body);
    response.json(await service.replace(context, key, { accountId: body.accountId, expectedVersion: body.expectedVersion ?? null }));
  });
  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) { response.status(400).json({ status: 400, code: "VALIDATION_ERROR" }); return; }
    if (error instanceof AccountingDefaultMappingCommandError) {
      const status = error.reason === "UNKNOWN_KEY" ? 404 : error.reason === "VERSION_CONFLICT" ? 409 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
