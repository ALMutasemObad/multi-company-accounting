import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { CollectionFollowUpError, CollectionFollowUpService } from "./collection-follow-up-service.js";

// ADR-078: collection follow-ups and the overdue-customer overview.
const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(BigInt);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  includeVoided: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim().split("=", 2))
      .filter(([k, v]) => k && v),
  ).sid;
}

export function createCollectionFollowUpRouter(auth: AuthService, service: CollectionFollowUpService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });
  const idem = (req: Request) => z.string().min(8).max(200).parse(req.header("Idempotency-Key"));

  router.get("/collections/overview", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    const { asOf } = z.object({ asOf: isoDate }).parse(req.query);
    res.json(await service.overview(context, { asOf }));
  });
  router.get("/collections/overview/export/:format", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(req.params.format);
    const { asOf } = z.object({ asOf: isoDate }).parse(req.query);
    const exported = await service.exportOverview(context, { asOf }, format);
    res.setHeader(
      "Content-Type",
      format === "csv"
        ? "text/csv; charset=utf-8"
        : format === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "application/pdf",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    res.send(exported.content);
  });
  router.get("/customers/:customerId/collection-follow-ups", async (req, res) => {
    const context = await authorize(req, "collections.view", false);
    const q = listQuery.parse(req.query);
    const result = await service.list(context, id.parse(req.params.customerId), q);
    res.json({
      data: result.data.map(CollectionFollowUpService.json),
      meta: { page: q.page, pageSize: q.pageSize, total: result.total, totalPages: Math.ceil(result.total / q.pageSize) },
    });
  });
  router.post("/customers/:customerId/collection-follow-ups", async (req, res) => {
    const context = await authorize(req, "collections.manage", true);
    const customerId = id.parse(req.params.customerId);
    const body = bodies.recordCustomerCollectionFollowUp.parse(req.body);
    res.status(201).json(await service.record(context, customerId, body, idem(req)));
  });
  router.post("/collection-follow-ups/:followUpId/void", async (req, res) => {
    const context = await authorize(req, "collections.manage", true);
    const body = bodies.voidCollectionFollowUp.parse(req.body);
    res.json(await service.void(context, id.parse(req.params.followUpId), body, idem(req)));
  });

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof CollectionFollowUpError) {
      const status = ["NOT_FOUND", "CUSTOMER_NOT_FOUND", "INVOICE_NOT_FOUND"].includes(error.reason)
        ? 404
        : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS", "ALREADY_VOIDED"].includes(error.reason)
          ? 409
          : 422;
      res.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
