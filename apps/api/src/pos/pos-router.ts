import { Prisma } from "@prisma/client";
import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { ReceiptError } from "../receipts/receipt-service.js";
import { SalesInvoiceError } from "../sales/sales-invoice-ports.js";
import { PosError, PosService } from "./pos-service.js";
import type { PosRecoveryService } from "./recovery-service.js";
import type { PosShiftService } from "./shift-service.js";
import type { PosSettingsService } from "./pos-settings-service.js";
import type { PosTerminalService } from "./pos-terminal-service.js";
import type { PosShiftSummaryService } from "./pos-shift-summary-service.js";
import { IdempotentCommandRejection } from "../platform/idempotent-command-executor.js";
import { readPosCheckoutRejection } from "./checkout-rejection.js";
import { bindPosRequestContext, readWithPosContext } from "../platform/pos-request-context.js";

const page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

export function createPosRouter(auth: AuthService, service: PosService, recovery?: PosRecoveryService, shifts?: PosShiftService, settings?: PosSettingsService,
  terminals?: PosTerminalService, shiftSummary?: PosShiftSummaryService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/pos/sales", async (request, response) => {
    response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), async context => {
      const parsed = page.parse(request.query);
      const result = await service.list(context, parsed);
      return { data: result.data.map(PosService.saleJson), meta: {
        ...parsed, total: result.total, totalPages: Math.ceil(result.total / parsed.pageSize),
      } };
    }, true));
  });

  router.get("/pos/sales/:saleId", async (request, response) => {
    response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), async context => {
      const saleId = z.string().regex(/^[1-9][0-9]*$/).transform(BigInt).parse(request.params.saleId);
      return PosService.detailJson(await service.get(context, saleId));
    }, true));
  });

  router.post("/pos/sales/:saleId/returns", async (request, response) => {
    const binding = bindPosRequestContext(request, () => authorize(request, "pos.returns", true), true);
    const context = await binding.authorize();
    const saleId = z.string().regex(/^[1-9][0-9]*$/).transform(BigInt).parse(request.params.saleId);
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    const result = await service.returnSale(context, saleId, bodies.completePosReturn.parse(request.body), key);
    await binding.authorize();
    response.status(201).json(binding.response(result));
  });

  if (shifts) {
    const shiftId = (request: Request) => z.string().regex(/^[1-9][0-9]*$/).transform(BigInt).parse(request.params.shiftId);
    const shiftQuery = page.extend({ status: z.enum(["OPEN", "CLOSED"]).optional(),
      cashBankAccountId: z.string().regex(/^[1-9][0-9]*$/).transform(BigInt).optional() });

    router.get("/pos/shifts", async (request, response) => {
      response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), async context => {
        const parsed = shiftQuery.parse(request.query);
        const result = await shifts.list(context, parsed);
        return { data: result.data, meta: {
          page: parsed.page, pageSize: parsed.pageSize, total: result.total, totalPages: Math.ceil(result.total / parsed.pageSize),
        } };
      }, true));
    });

    router.get("/pos/shifts/:shiftId", async (request, response) => {
      response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), async context =>
        shifts.get(context, shiftId(request)), true));
    });

    router.post("/pos/shifts", async (request, response) => {
      const binding = bindPosRequestContext(request, () => authorize(request, "pos.shifts", true), true);
      const context = await binding.authorize();
      const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
      const body = bodies.openPosShift.parse(request.body);
      const result = await shifts.open(context, { cashBankAccountId: BigInt(body.cashBankAccountId), openingFloat: body.openingFloat }, key);
      await binding.authorize();
      response.status(201).json(binding.response(result));
    });

    router.post("/pos/shifts/:shiftId/close", async (request, response) => {
      const binding = bindPosRequestContext(request, () => authorize(request, "pos.shifts", true), true);
      const context = await binding.authorize();
      const id = shiftId(request);
      const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
      const result = await shifts.close(context, id, bodies.closePosShift.parse(request.body), key);
      await binding.authorize();
      response.json(binding.response(result));
    });

    router.post("/pos/shifts/:shiftId/supervisor-close", async (request, response) => {
      const binding = bindPosRequestContext(request, () => authorize(request, "pos.shifts.manage", true), true);
      const context = await binding.authorize();
      const id = shiftId(request);
      const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
      const result = await shifts.supervisorClose(context, id, bodies.supervisorClosePosShift.parse(request.body), key);
      await binding.authorize();
      response.json(binding.response(result));
    });
  }

  if (shiftSummary) {
    const period = z.object({ from: z.iso.date(), to: z.iso.date() });
    router.get("/pos/shift-summary", async (request, response) => {
      response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), async context =>
        shiftSummary.summary(context, period.parse(request.query)), true));
    });
  }

  if (settings) {
    router.get("/pos/settings", async (request, response) => {
      response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), context => settings.get(context), true));
    });

    router.put("/pos/settings", async (request, response) => {
      const binding = bindPosRequestContext(request, () => authorize(request, "pos.shifts.manage", true), true);
      const context = await binding.authorize();
      const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
      const result = await settings.update(context, bodies.updatePosSettings.parse(request.body), key);
      await binding.authorize();
      response.json(binding.response(result));
    });
  }

  if (terminals) {
    const terminalId = (request: Request) => z.string().regex(/^[1-9][0-9]*$/).transform(BigInt).parse(request.params.terminalId);
    const activeOnly = z.object({ active: z.enum(["true"]).optional() });
    const input = (body: { nameAr: string; nameEn?: string | null | undefined; warehouseId: bigint; cashBankAccountId: bigint }) => ({
      nameAr: body.nameAr, nameEn: body.nameEn ?? null, warehouseId: body.warehouseId, cashBankAccountId: body.cashBankAccountId,
    });

    router.get("/pos/terminals", async (request, response) => {
      response.json(await readWithPosContext(request, () => authorize(request, "pos.view", false), async context =>
        ({ data: await terminals.list(context, activeOnly.parse(request.query).active === "true") }), true));
    });

    router.post("/pos/terminals", async (request, response) => {
      const binding = bindPosRequestContext(request, () => authorize(request, "pos.terminals.manage", true), true);
      const context = await binding.authorize();
      const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
      const result = await terminals.create(context, input(bodies.createPosTerminal.parse(request.body)), key);
      await binding.authorize();
      response.status(201).json(binding.response(result));
    });

    router.put("/pos/terminals/:terminalId", async (request, response) => {
      const binding = bindPosRequestContext(request, () => authorize(request, "pos.terminals.manage", true), true);
      const context = await binding.authorize();
      const id = terminalId(request);
      const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
      const body = bodies.updatePosTerminal.parse(request.body);
      const result = await terminals.update(context, id, { ...input(body), isActive: body.isActive, version: body.version }, key);
      await binding.authorize();
      response.json(binding.response(result));
    });
  }

  router.post("/pos/checkouts", async (request, response) => {
    const binding = bindPosRequestContext(request, () => authorize(request, "pos.checkout", true), true);
    const context = await binding.authorize();
    const key = z.string().min(8).max(200).parse(request.header("Idempotency-Key"));
    const result = await service.checkout(
      context,
      bodies.completePosCheckout.parse(request.body),
      key,
    );
    await binding.authorize();
    response.status(201).json(binding.response(result));
  });

  router.post("/pos/checkouts/recovery", async (request, response) => {
    // Reauthorize the live session on both sides of lookup, including CSRF and POS entitlement.
    if (!recovery) throw new Error("POS recovery service is not configured");
    const binding = bindPosRequestContext(request, () => authorize(request, "pos.checkout", true), true);
    const { attemptKey } = bodies.recoverPosCheckout.parse(request.body);
    response.json(binding.response(await recovery.recover(binding.authorize, attemptKey)));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof IdempotentCommandRejection && error.responseStatus === 422) {
      const rejection = readPosCheckoutRejection(error.responseBody);
      if (rejection) {
        // A hint to read recovery, not a client-side permission to clear the marker.
        response.status(422).json({ status: 422, ...rejection });
        return;
      }
    }
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof PosError || error instanceof SalesInvoiceError || error instanceof ReceiptError) {
      const reason = error.reason;
      const status = reason === "NOT_FOUND"
        ? 404
        : ["VERSION_CONFLICT", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS", "SHIFT_ALREADY_OPEN", "TERMINAL_DRAWER_TAKEN", "TERMINAL_SHIFT_OPEN"].includes(reason)
          ? 409
          : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason });
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const target = JSON.stringify(error.meta ?? {});
      const reason = target.includes("pos_open_shifts") ? "SHIFT_ALREADY_OPEN"
        : target.includes("pos_terminals") ? "TERMINAL_DRAWER_TAKEN" : "DUPLICATE_VALUE";
      response.status(409).json({ status: 409, code: reason === "DUPLICATE_VALUE" ? "CONFLICT" : "BUSINESS_RULE_VIOLATION", reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
