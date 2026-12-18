import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { CashTransferError, CashTransferService } from "./cash-transfer-service.js";

// ADR-070: internal transfers between the company's own cash and bank accounts.
const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(BigInt);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "POSTED", "CANCELLED", "REVERSED"]).optional(),
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
  cashBankAccountId: id.optional(),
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

export function createCashTransferRouter(auth: AuthService, service: CashTransferService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });
  const idem = (req: Request) => z.string().min(8).max(200).parse(req.header("Idempotency-Key"));

  router.get("/cash-transfers", async (req, res) => {
    const context = await authorize(req, "cash_transfers.view", false);
    const q = query.parse(req.query);
    const result = await service.list(context, q);
    res.json({
      data: result.data.map(CashTransferService.json),
      meta: {
        page: q.page,
        pageSize: q.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / q.pageSize),
      },
    });
  });
  router.post("/cash-transfers", async (req, res) => {
    const context = await authorize(req, "cash_transfers.manage", true);
    res
      .status(201)
      .json(CashTransferService.json(await service.create(context, bodies.createCashTransfer.parse(req.body))));
  });
  router.get("/cash-transfers/:cashTransferId", async (req, res) => {
    const context = await authorize(req, "cash_transfers.view", false);
    res.json(CashTransferService.json(await service.get(context, id.parse(req.params.cashTransferId))));
  });
  router.patch("/cash-transfers/:cashTransferId", async (req, res) => {
    const context = await authorize(req, "cash_transfers.manage", true);
    res.json(
      CashTransferService.json(
        await service.update(
          context,
          id.parse(req.params.cashTransferId),
          bodies.updateCashTransfer.parse(req.body),
        ),
      ),
    );
  });
  router.post("/cash-transfers/:cashTransferId/post", async (req, res) => {
    const context = await authorize(req, "cash_transfers.post", true);
    const body = bodies.postCashTransfer.parse(req.body);
    res.json(
      CashTransferService.commandJson(
        await service.post(context, id.parse(req.params.cashTransferId), body.version, idem(req)),
      ),
    );
  });
  router.post("/cash-transfers/:cashTransferId/cancel", async (req, res) => {
    const context = await authorize(req, "cash_transfers.manage", true);
    const body = bodies.cancelCashTransfer.parse(req.body);
    res.json(
      CashTransferService.commandJson(
        await service.cancel(context, id.parse(req.params.cashTransferId), body.version, body.reason),
      ),
    );
  });
  router.post("/cash-transfers/:cashTransferId/reverse", async (req, res) => {
    const context = await authorize(req, "cash_transfers.post", true);
    res.json(
      CashTransferService.commandJson(
        await service.reverse(
          context,
          id.parse(req.params.cashTransferId),
          bodies.reverseCashTransfer.parse(req.body),
          idem(req),
        ),
      ),
    );
  });

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof CashTransferError) {
      const status =
        error.reason === "NOT_FOUND"
          ? 404
          : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS", "ALREADY_REVERSED"].includes(
                error.reason,
              )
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
