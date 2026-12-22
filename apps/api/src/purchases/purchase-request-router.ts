import { Prisma } from "@prisma/client";
import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { PurchaseOrderError } from "./purchase-order-service.js";
import { PurchaseRequestError, type PurchaseRequestService } from "./purchase-request-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/).transform(BigInt);
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "AWAITING_APPROVAL", "APPROVED", "ORDERED", "CANCELLED"]).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((value) => value.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}

// ADR-092: purchase requests. Approval goes through /approval-requests; ordering needs the order permission.
export function createPurchaseRequestRouter(auth: AuthService, service: PurchaseRequestService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) => auth.authorize({ sid: sid(request), csrfToken: request.header("X-CSRF-Token") ?? undefined, permission, requireCsrf: csrf });
  const requestId = (request: Request) => id.parse(request.params.requestId);

  router.get("/purchase-requests", async (request, response) => {
    const context = await authorize(request, "purchase_requests.view", false);
    const parsed = query.parse(request.query);
    const result = await service.list(context, parsed);
    response.json({ data: result.data, meta: { page: parsed.page, pageSize: parsed.pageSize, total: result.total, totalPages: Math.ceil(result.total / parsed.pageSize) } });
  });

  router.post("/purchase-requests", async (request, response) => {
    const context = await authorize(request, "purchase_requests.manage", true);
    response.status(201).json(await service.create(context, bodies.createPurchaseRequest.parse(request.body)));
  });

  // ADR-106: reads reorder levels and balances, so it needs the report's own permission too.
  router.post("/purchase-requests/from-reorder-report", async (request, response) => {
    const context = await authorize(request, "purchase_requests.manage", true);
    await authorize(request, "inventory_catalog.view", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await service.createFromReorderReport(context, bodies.createPurchaseRequestFromReorderReport.parse(request.body), key));
  });

  router.get("/purchase-requests/:requestId", async (request, response) => {
    const context = await authorize(request, "purchase_requests.view", false);
    response.json(await service.get(context, requestId(request)));
  });

  router.patch("/purchase-requests/:requestId", async (request, response) => {
    const context = await authorize(request, "purchase_requests.manage", true);
    const { version, ...input } = bodies.updatePurchaseRequest.parse(request.body);
    response.json(await service.update(context, requestId(request), version, input));
  });

  router.post("/purchase-requests/:requestId/cancel", async (request, response) => {
    const context = await authorize(request, "purchase_requests.manage", true);
    const body = bodies.cancelPurchaseRequest.parse(request.body);
    response.json(await service.cancel(context, requestId(request), body.version, body.reason));
  });

  router.post("/purchase-requests/:requestId/purchase-order", async (request, response) => {
    const context = await authorize(request, "purchase_orders.manage", true);
    await authorize(request, "purchase_requests.view", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await service.createOrder(context, requestId(request), bodies.createPurchaseRequestOrder.parse(request.body), key));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof PurchaseRequestError || error instanceof PurchaseOrderError) {
      const status = error.reason === "NOT_FOUND" ? 404 : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason) ? 409 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      response.status(409).json({ status: 409, code: "CONFLICT", reason: "DUPLICATE_VALUE" });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
