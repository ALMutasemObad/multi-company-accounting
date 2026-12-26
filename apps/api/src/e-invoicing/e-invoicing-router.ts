import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import {
  saveEInvoiceBuyerProfileRequestSchema,
  saveEInvoiceTaxCategoryRequestSchema,
  saveEInvoicingSettingsRequestSchema,
} from "../generated/openapi-request-guards.js";
import { EInvoicingError } from "./e-invoicing-ports.js";
import type { EInvoicingService } from "./e-invoicing-service.js";

const id = z.string().regex(/^[1-9][0-9]{0,19}$/u).transform(BigInt);
const page = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const sid = (request: Request) => Object.fromEntries(
  (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim().split("=", 2))
    .filter(([key, value]) => key && value),
).sid;

/** ADR-150: e-invoicing settings and issued e-invoices. */
export function createEInvoicingRouter(auth: AuthService, service: EInvoicingService) {
  const router = Router();
  const read = (request: Request) => auth.authorize({ sid: sid(request), permission: "e_invoicing.view", requireCsrf: false });
  const manage = (request: Request) => auth.authorize({
    sid: sid(request),
    permission: "e_invoicing.manage",
    csrfToken: request.headers["x-csrf-token"] as string | undefined,
    requireCsrf: true,
  });

  router.get("/e-invoicing/settings", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.json(await service.getSettings(await read(request)));
  });

  router.put("/e-invoicing/settings", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await manage(request);
    response.json(await service.saveSettings(context, saveEInvoicingSettingsRequestSchema.parse(request.body)));
  });

  router.get("/e-invoicing/tax-categories", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.json(await service.listTaxCategories(await read(request)));
  });

  router.put("/e-invoicing/tax-categories/:taxRateId", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await manage(request);
    response.json(await service.saveTaxCategory(context, id.parse(request.params.taxRateId), saveEInvoiceTaxCategoryRequestSchema.parse(request.body)));
  });

  router.get("/e-invoicing/buyer-profiles/:customerId", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await read(request);
    response.json(await service.getBuyerProfile(context, id.parse(request.params.customerId)));
  });

  router.put("/e-invoicing/buyer-profiles/:customerId", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await manage(request);
    response.json(await service.saveBuyerProfile(context, id.parse(request.params.customerId), saveEInvoiceBuyerProfileRequestSchema.parse(request.body)));
  });

  router.get("/e-invoicing/documents", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await read(request);
    response.json(await service.listDocuments(context, page.parse(request.query)));
  });

  router.get("/sales-invoices/:id/e-invoice", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await read(request);
    response.json(await service.forSalesInvoice(context, id.parse(request.params.id)));
  });

  router.get("/sales-invoices/:id/e-invoice.xml", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await read(request);
    const result = await service.xmlForSalesInvoice(context, id.parse(request.params.id));
    response.setHeader("Content-Type", "application/xml; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    response.send(result.xml);
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof EInvoicingError) {
      const status = error.reason === "NOT_FOUND" ? 404 : error.reason === "VERSION_CONFLICT" ? 409 : 422;
      response.status(status).json({ status, code: status === 404 ? "NOT_FOUND" : status === 409 ? "CONFLICT" : "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
