import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { CollectionReminderError, type CollectionReminderService } from "./collection-reminder-service.js";

// ADR-140: automatic collection reminders, opt-outs, preview and manual send.
const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(BigInt);
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  customerId: id.optional(),
  status: z.enum(["QUEUED", "SENT", "SIMULATED", "SKIPPED", "FAILED"]).optional(),
});

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim().split("=", 2))
      .filter(([k, v]) => k && v),
  ).sid;
}

export function createCollectionReminderRouter(auth: AuthService, service: CollectionReminderService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });
  const idem = (req: Request) => z.string().min(8).max(200).parse(req.header("Idempotency-Key"));

  router.get("/collections/reminder-policy", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    res.json(await service.policy(context));
  });
  router.put("/collections/reminder-policy", async (req, res) => {
    const context = await authorize(req, "collections.reminders.manage", true);
    const body = bodies.saveCollectionReminderPolicy.parse(req.body);
    res.json(await service.savePolicy(context, body));
  });
  router.get("/collections/reminders", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    const q = listQuery.parse(req.query);
    const result = await service.list(context, q);
    res.json({
      data: result.data,
      meta: { page: q.page, pageSize: q.pageSize, total: result.total, totalPages: Math.ceil(result.total / q.pageSize) },
    });
  });
  router.get("/collections/reminder-opt-outs", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    res.json(await service.optOuts(context));
  });
  router.post("/customers/:customerId/collection-reminder-opt-out", async (req, res) => {
    const context = await authorize(req, "collections.reminders.manage", true);
    const body = bodies.optOutCustomerCollectionReminders.parse(req.body);
    res.status(201).json(await service.optOut(context, id.parse(req.params.customerId), body.reason));
  });
  router.delete("/customers/:customerId/collection-reminder-opt-out", async (req, res) => {
    const context = await authorize(req, "collections.reminders.manage", true);
    await service.optIn(context, id.parse(req.params.customerId));
    res.status(204).end();
  });
  router.get("/customers/:customerId/collection-reminders/preview", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    res.json(await service.preview(context, id.parse(req.params.customerId)));
  });
  router.post("/customers/:customerId/collection-reminders", async (req, res) => {
    const context = await authorize(req, "collections.reminders.manage", true);
    res.status(201).json(await service.sendNow(context, id.parse(req.params.customerId), idem(req)));
  });

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof CollectionReminderError) {
      const status = error.reason === "CUSTOMER_NOT_FOUND" || error.reason === "CUSTOMER_NOT_OPTED_OUT"
        ? 404
        : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS", "ALREADY_REMINDED_TODAY", "CUSTOMER_ALREADY_OPTED_OUT"].includes(error.reason)
          ? 409
          : 422;
      res.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason, ...(error.details ? { details: error.details } : {}) });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
