import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { SalesInvoiceError } from "./sales-invoice-ports.js";
import { RecurringSalesInvoiceError, type RecurringSalesInvoiceService } from "./recurring-sales-invoice-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/).transform(BigInt);
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["ACTIVE", "PAUSED", "ENDED"]).optional(),
  dueOnly: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
  customerId: id.optional(),
});

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim().split("=", 2))
      .filter(([k, v]) => k && v),
  ).sid;
}

type TemplateBody = {
  name: string;
  customerId: bigint;
  description: string;
  notes?: string | null | undefined;
  dueDays: number;
  frequency: "MONTHLY" | "QUARTERLY" | "YEARLY";
  startDate: string;
  endDate?: string | null | undefined;
  lines: Array<{
    description: string;
    quantity: string;
    unitPrice: string;
    discountAmount?: string | undefined;
    revenueAccountId: bigint;
    costCenterId?: bigint | null | undefined;
    taxRateId?: bigint | null | undefined;
  }>;
};

const toInput = (body: TemplateBody) => ({
  name: body.name,
  customerId: body.customerId,
  description: body.description,
  notes: body.notes ?? null,
  dueDays: body.dueDays,
  frequency: body.frequency,
  startDate: body.startDate,
  endDate: body.endDate ?? null,
  lines: body.lines,
});

const conflicts = ["VERSION_CONFLICT", "DUPLICATE_NAME", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"];

export function createRecurringSalesInvoiceRouter(auth: AuthService, service: RecurringSalesInvoiceService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({ sid: sid(req), csrfToken: req.header("X-CSRF-Token") ?? undefined, permission, requireCsrf: csrf });
  const idem = (req: Request) => z.string().min(8).max(200).parse(req.header("Idempotency-Key"));

  router.get("/recurring-sales-invoices", async (req, res) => {
    const context = await authorize(req, "recurring_sales_invoices.view", false);
    const q = query.parse(req.query);
    const result = await service.list(context, q);
    res.json({ data: result.data, meta: { page: q.page, pageSize: q.pageSize, total: result.total, totalPages: Math.ceil(result.total / q.pageSize) } });
  });
  router.post("/recurring-sales-invoices", async (req, res) => {
    const context = await authorize(req, "recurring_sales_invoices.manage", true);
    res.status(201).json(await service.create(context, toInput(bodies.createRecurringSalesInvoice.parse(req.body))));
  });
  router.get("/recurring-sales-invoices/:templateId", async (req, res) => {
    const context = await authorize(req, "recurring_sales_invoices.view", false);
    res.json(await service.get(context, id.parse(req.params.templateId)));
  });
  router.put("/recurring-sales-invoices/:templateId", async (req, res) => {
    const context = await authorize(req, "recurring_sales_invoices.manage", true);
    const body = bodies.updateRecurringSalesInvoice.parse(req.body);
    res.json(await service.update(context, id.parse(req.params.templateId), body.version, toInput(body)));
  });
  const statusBodies = { pause: bodies.pauseRecurringSalesInvoice, resume: bodies.resumeRecurringSalesInvoice, end: bodies.endRecurringSalesInvoice };
  for (const action of ["pause", "resume", "end"] as const) {
    router.post(`/recurring-sales-invoices/:templateId/${action}`, async (req, res) => {
      const context = await authorize(req, "recurring_sales_invoices.manage", true);
      const body = statusBodies[action].parse(req.body);
      res.json(await service[action](context, id.parse(req.params.templateId), body.version));
    });
  }
  router.post("/recurring-sales-invoices/:templateId/generate", async (req, res) => {
    const context = await authorize(req, "recurring_sales_invoices.manage", true);
    // The draft is a sales invoice, so the actor also needs the right to create one.
    await authorize(req, "sales_invoices.create", true);
    res.status(201).json(await service.generate(context, id.parse(req.params.templateId), idem(req)));
  });

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof RecurringSalesInvoiceError || error instanceof SalesInvoiceError) {
      const status = error.reason === "NOT_FOUND" ? 404 : conflicts.includes(error.reason) ? 409 : 422;
      res.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
