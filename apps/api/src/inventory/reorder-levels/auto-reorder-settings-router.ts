import { Router, type ErrorRequestHandler, type Request } from "express";
import { ZodError } from "zod";
import type { AuthService } from "../../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../../generated/openapi-request-guards.js";
import { AutoReorderSettingsError, type AutoReorderSettingsService } from "./auto-reorder-settings-service.js";

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-123: the company's opt-in to automatic reorder. Turning it on lets the system
// create draft purchase requests, so changing it needs the purchase request permission too.
export function createAutoReorderSettingsRouter(auth: AuthService, service: AutoReorderSettingsService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/inventory-auto-reorder-settings", async (request, response) => {
    const context = await authorize(request, "inventory_catalog.view", false);
    response.json(await service.get(context));
  });

  router.put("/inventory-auto-reorder-settings", async (request, response) => {
    const context = await authorize(request, "inventory_catalog.manage", true);
    await authorize(request, "purchase_requests.manage", true);
    response.json(await service.update(context, bodies.updateInventoryAutoReorderSettings.parse(request.body)));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof AutoReorderSettingsError) {
      response.status(409).json({ status: 409, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
