import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { ChequeError, ChequeService } from "./cheque-service.js";

// ADR-071: the post-dated cheque register.
const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(BigInt);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  direction: z.enum(["INCOMING", "OUTGOING"]).optional(),
  status: z.enum(["PENDING", "DEPOSITED", "CLEARED", "RETURNED"]).optional(),
  dueFrom: isoDate.optional(),
  dueTo: isoDate.optional(),
  search: z.string().trim().min(1).optional(),
});

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim().split("=", 2))
      .filter(([k, v]) => k && v),
  ).sid;
}

export function createChequeRouter(auth: AuthService, service: ChequeService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });
  const idem = (req: Request) => z.string().min(8).max(200).parse(req.header("Idempotency-Key"));
  const chequeId = (req: Request) => id.parse(req.params.chequeId);

  router.get("/cheques", async (req, res) => {
    const context = await authorize(req, "cheques.view", false);
    const q = query.parse(req.query);
    const result = await service.list(context, q);
    res.json({
      data: result.data.map(ChequeService.json),
      meta: {
        page: q.page,
        pageSize: q.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / q.pageSize),
      },
    });
  });
  router.post("/cheques", async (req, res) => {
    const context = await authorize(req, "cheques.manage", true);
    res.status(201).json(ChequeService.json(await service.register(context, bodies.registerCheque.parse(req.body))));
  });
  router.get("/cheques/export/:format", async (req, res) => {
    const context = await authorize(req, "cheques.view", false);
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(req.params.format);
    const { page: _page, pageSize: _pageSize, ...filters } = query.parse(req.query);
    const exported = await service.exportRegister(context, filters, format);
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
  router.get("/cheques/:chequeId", async (req, res) => {
    const context = await authorize(req, "cheques.view", false);
    res.json(ChequeService.json(await service.get(context, chequeId(req))));
  });
  router.patch("/cheques/:chequeId", async (req, res) => {
    const context = await authorize(req, "cheques.manage", true);
    res.json(ChequeService.json(await service.update(context, chequeId(req), bodies.updateCheque.parse(req.body))));
  });
  router.post("/cheques/:chequeId/deposit", async (req, res) => {
    const context = await authorize(req, "cheques.manage", true);
    res.json(ChequeService.json(await service.deposit(context, chequeId(req), bodies.depositCheque.parse(req.body))));
  });
  router.post("/cheques/:chequeId/clear", async (req, res) => {
    const context = await authorize(req, "cheques.post", true);
    res.json(await service.clear(context, chequeId(req), bodies.clearCheque.parse(req.body), idem(req)));
  });
  router.post("/cheques/:chequeId/return", async (req, res) => {
    const context = await authorize(req, "cheques.manage", true);
    res.json(ChequeService.json(await service.markReturned(context, chequeId(req), bodies.returnCheque.parse(req.body))));
  });

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof ChequeError) {
      const status =
        error.reason === "NOT_FOUND"
          ? 404
          : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS", "ALREADY_REGISTERED"].includes(error.reason)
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
