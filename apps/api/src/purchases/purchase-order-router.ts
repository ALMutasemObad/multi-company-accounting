import { Prisma } from "@prisma/client";
import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { PurchaseInvoiceError } from "./purchase-invoice-ports.js";
import { PurchaseOrderBacklogError } from "./purchase-order-backlog.js";
import { PurchaseOrderError, type PurchaseOrderService } from "./purchase-order-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/).transform(BigInt);
const backlogQuery = z.object({
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  supplierId: id.optional(),
  branchId: id.optional(),
});
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "APPROVED", "CLOSED", "CANCELLED"]).optional(),
  supplierId: id.optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((value) => value.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}

// ADR-033: purchase orders. Drafting an invoice also needs the invoice permission.
export function createPurchaseOrderRouter(auth: AuthService, service: PurchaseOrderService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) => auth.authorize({ sid: sid(request), csrfToken: request.header("X-CSRF-Token") ?? undefined, permission, requireCsrf: csrf });
  const orderId = (request: Request) => id.parse(request.params.orderId);

  router.get("/purchase-orders", async (request, response) => {
    const context = await authorize(request, "purchase_orders.view", false);
    const parsed = query.parse(request.query);
    const result = await service.list(context, parsed);
    response.json({ data: result.data, meta: { page: parsed.page, pageSize: parsed.pageSize, total: result.total, totalPages: Math.ceil(result.total / parsed.pageSize) } });
  });

  router.post("/purchase-orders", async (request, response) => {
    const context = await authorize(request, "purchase_orders.manage", true);
    response.status(201).json(await service.create(context, bodies.createPurchaseOrder.parse(request.body)));
  });

  // ADR-084: the open purchase-order backlog, on the view permission.
  router.get("/reports/purchase-order-backlog", async (request, response) => {
    const context = await authorize(request, "purchase_orders.view", false);
    response.json(await service.backlog(context, backlogQuery.parse(request.query)));
  });

  router.get("/reports/purchase-order-backlog/export/:format", async (request, response) => {
    const context = await authorize(request, "purchase_orders.view", false);
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const exported = await service.exportBacklog(context, backlogQuery.parse(request.query), format);
    response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    response.send(exported.content);
  });

  router.get("/purchase-orders/:orderId", async (request, response) => {
    const context = await authorize(request, "purchase_orders.view", false);
    response.json(await service.get(context, orderId(request)));
  });

  router.patch("/purchase-orders/:orderId", async (request, response) => {
    const context = await authorize(request, "purchase_orders.manage", true);
    const { version, ...input } = bodies.updatePurchaseOrder.parse(request.body);
    response.json(await service.update(context, orderId(request), version, input));
  });

  router.post("/purchase-orders/:orderId/approve", async (request, response) => {
    const context = await authorize(request, "purchase_orders.manage", true);
    response.json(await service.approve(context, orderId(request), bodies.approvePurchaseOrder.parse(request.body).version));
  });

  router.post("/purchase-orders/:orderId/close", async (request, response) => {
    const context = await authorize(request, "purchase_orders.manage", true);
    response.json(await service.close(context, orderId(request), bodies.closePurchaseOrder.parse(request.body).version));
  });

  router.post("/purchase-orders/:orderId/cancel", async (request, response) => {
    const context = await authorize(request, "purchase_orders.manage", true);
    const body = bodies.cancelPurchaseOrder.parse(request.body);
    response.json(await service.cancel(context, orderId(request), body.version, body.reason));
  });

  router.post("/purchase-orders/:orderId/invoices", async (request, response) => {
    const context = await authorize(request, "purchase_invoices.create", true);
    await authorize(request, "purchase_orders.view", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await service.createInvoice(context, orderId(request), bodies.createPurchaseOrderInvoice.parse(request.body), key));
  });

  // ADR-034: goods receipts against an approved order.
  router.post("/purchase-orders/:orderId/receipts", async (request, response) => {
    const context = await authorize(request, "purchase_orders.receive", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await service.createReceipt(context, orderId(request), bodies.createPurchaseReceipt.parse(request.body), key));
  });

  router.post("/purchase-orders/:orderId/receipts/:receiptId/cancel", async (request, response) => {
    const context = await authorize(request, "purchase_orders.receive", true);
    const body = bodies.cancelPurchaseReceipt.parse(request.body);
    response.json(await service.cancelReceipt(context, orderId(request), id.parse(request.params.receiptId), body.version, body.reason));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof PurchaseOrderBacklogError) {
      const status = error.reason === "BRANCH_ACCESS_DENIED" ? 403 : 404;
      response.status(status).json({ status, code: status === 403 ? "FORBIDDEN" : error.reason, ...(status === 403 ? { reason: error.reason } : {}) });
      return;
    }
    if (error instanceof PurchaseOrderError || error instanceof PurchaseInvoiceError) {
      const status = ["NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(error.reason) ? 404 : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason) ? 409 : 422;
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
