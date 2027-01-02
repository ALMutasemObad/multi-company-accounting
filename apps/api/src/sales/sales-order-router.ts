import { Prisma } from "@prisma/client";
import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import { AuthError, type AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { SalesInvoiceError } from "./sales-invoice-ports.js";
import { SalesOrderAvailabilityError, withoutStockFigures } from "./sales-order-availability.js";
import { SalesOrderSettingsError } from "./sales-order-settings.js";
import { SalesOrderBacklogError } from "./sales-order-backlog.js";
import { SalesOrderError, type SalesOrderService } from "./sales-order-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/).transform(BigInt);
const backlogQuery = z.object({
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  customerId: id.optional(),
  branchId: id.optional(),
});
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "SENT", "CONFIRMED", "CLOSED", "CANCELLED"]).optional(),
  customerId: id.optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((value) => value.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}

// ADR-075: quotations and sales orders. Drafting an invoice also needs the invoice permission.
export function createSalesOrderRouter(auth: AuthService, service: SalesOrderService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) => auth.authorize({ sid: sid(request), csrfToken: request.header("X-CSRF-Token") ?? undefined, permission, requireCsrf: csrf });
  const orderId = (request: Request) => id.parse(request.params.orderId);

  router.get("/sales-orders", async (request, response) => {
    const context = await authorize(request, "sales_orders.view", false);
    const parsed = query.parse(request.query);
    const result = await service.list(context, parsed);
    response.json({ data: result.data, meta: { page: parsed.page, pageSize: parsed.pageSize, total: result.total, totalPages: Math.ceil(result.total / parsed.pageSize) } });
  });

  router.post("/sales-orders", async (request, response) => {
    const context = await authorize(request, "sales_orders.manage", true);
    response.status(201).json(await service.create(context, bodies.createSalesOrder.parse(request.body)));
  });

  // ADR-181: the company's opt-in to refusing a confirmation that is short of stock.
  router.get("/sales-order-settings", async (request, response) => {
    const context = await authorize(request, "sales_orders.view", false);
    response.json(await service.settings(context));
  });

  router.put("/sales-order-settings", async (request, response) => {
    const context = await authorize(request, "settings.manage", true);
    response.json(await service.updateSettings(context, bodies.updateSalesOrderSettings.parse(request.body)));
  });

  // ADR-083: the open sales-order backlog, on the view permission.
  router.get("/reports/sales-order-backlog", async (request, response) => {
    const context = await authorize(request, "sales_orders.view", false);
    response.json(await service.backlog(context, backlogQuery.parse(request.query)));
  });

  router.get("/reports/sales-order-backlog/export/:format", async (request, response) => {
    const context = await authorize(request, "sales_orders.view", false);
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const exported = await service.exportBacklog(context, backlogQuery.parse(request.query), format);
    response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    response.send(exported.content);
  });

  router.get("/sales-orders/:orderId/availability", async (request, response) => {
    const context = await authorize(request, "sales_orders.view", false);
    const result = await service.availability(context, orderId(request));
    // Stock figures need the inventory read right; without it only the shortage shows.
    const seesStock = await authorize(request, "inventory_movements.view", false).then(() => true, (error: unknown) => {
      if (error instanceof AuthError && error.reason === "FORBIDDEN") return false;
      throw error;
    });
    response.json(seesStock ? result : withoutStockFigures(result));
  });

  router.get("/sales-orders/:orderId", async (request, response) => {
    const context = await authorize(request, "sales_orders.view", false);
    response.json(await service.get(context, orderId(request)));
  });

  router.patch("/sales-orders/:orderId", async (request, response) => {
    const context = await authorize(request, "sales_orders.manage", true);
    const { version, ...input } = bodies.updateSalesOrder.parse(request.body);
    response.json(await service.update(context, orderId(request), version, input));
  });

  router.post("/sales-orders/:orderId/send", async (request, response) => {
    const context = await authorize(request, "sales_orders.manage", true);
    response.json(await service.markSent(context, orderId(request), bodies.markSalesQuotationSent.parse(request.body).version));
  });

  router.post("/sales-orders/:orderId/confirm", async (request, response) => {
    const context = await authorize(request, "sales_orders.manage", true);
    const body = bodies.confirmSalesOrder.parse(request.body);
    // ADR-181: an override needs its own right, held by the same session in the same company.
    if (body.shortageOverrideReason !== undefined) {
      const override = await authorize(request, "sales_orders.override_shortage", true);
      if (override.sessionId !== context.sessionId || override.userId !== context.userId || override.companyId !== context.companyId) throw new AuthError("FORBIDDEN");
    }
    response.json(await service.confirm(context, orderId(request), body.version, body.shortageOverrideReason));
  });

  router.post("/sales-orders/:orderId/close", async (request, response) => {
    const context = await authorize(request, "sales_orders.manage", true);
    response.json(await service.close(context, orderId(request), bodies.closeSalesOrder.parse(request.body).version));
  });

  router.post("/sales-orders/:orderId/cancel", async (request, response) => {
    const context = await authorize(request, "sales_orders.manage", true);
    const body = bodies.cancelSalesOrder.parse(request.body);
    response.json(await service.cancel(context, orderId(request), body.version, body.reason));
  });

  router.post("/sales-orders/:orderId/invoices", async (request, response) => {
    const context = await authorize(request, "sales_invoices.create", true);
    await authorize(request, "sales_orders.view", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await service.createInvoice(context, orderId(request), bodies.createSalesOrderInvoice.parse(request.body), key));
  });

  // ADR-080: delivery notes against a confirmed order.
  router.post("/sales-orders/:orderId/deliveries", async (request, response) => {
    const context = await authorize(request, "sales_orders.deliver", true);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    response.status(201).json(await service.createDelivery(context, orderId(request), bodies.createSalesDelivery.parse(request.body), key));
  });

  router.post("/sales-orders/:orderId/deliveries/:deliveryId/cancel", async (request, response) => {
    const context = await authorize(request, "sales_orders.deliver", true);
    const body = bodies.cancelSalesDelivery.parse(request.body);
    response.json(await service.cancelDelivery(context, orderId(request), id.parse(request.params.deliveryId), body.version, body.reason));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof SalesOrderAvailabilityError) {
      const status = error.reason === "BRANCH_ACCESS_DENIED" ? 403 : 404;
      response.status(status).json({ status, code: status === 403 ? "FORBIDDEN" : error.reason, ...(status === 403 ? { reason: error.reason } : {}) });
      return;
    }
    if (error instanceof SalesOrderSettingsError) {
      response.status(409).json({ status: 409, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    if (error instanceof SalesOrderBacklogError) {
      const status = error.reason === "BRANCH_ACCESS_DENIED" ? 403 : 404;
      response.status(status).json({ status, code: status === 403 ? "FORBIDDEN" : error.reason, ...(status === 403 ? { reason: error.reason } : {}) });
      return;
    }
    if (error instanceof SalesOrderError || error instanceof SalesInvoiceError) {
      const status = ["NOT_FOUND", "DELIVERY_NOT_FOUND"].includes(error.reason) ? 404 : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason) ? 409 : 422;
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
