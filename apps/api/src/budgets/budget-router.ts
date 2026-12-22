import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { BudgetError, BudgetService } from "./budget-service.js";

// ADR-074: annual budgets and budget-versus-actual.
const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(BigInt);
const listQuery = z.object({
  fiscalYearId: id.optional(),
  status: z.enum(["DRAFT", "APPROVED"]).optional(),
});
const varianceQuery = z.object({ throughPeriod: z.coerce.number().int().min(1).max(99).optional() });

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim().split("=", 2))
      .filter(([k, v]) => k && v),
  ).sid;
}

export function createBudgetRouter(auth: AuthService, service: BudgetService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/budgets", async (req, res) => {
    const context = await authorize(req, "budgets.view", false);
    const rows = await service.list(context, listQuery.parse(req.query));
    res.json({ data: rows.map(BudgetService.json) });
  });
  router.post("/budgets", async (req, res) => {
    const context = await authorize(req, "budgets.manage", true);
    const body = bodies.createBudget.parse(req.body);
    const budget = await service.create(context, {
      fiscalYearId: body.fiscalYearId,
      branchId: body.branchId,
      name: body.name,
      notes: body.notes,
    });
    res.status(201).json(BudgetService.json(budget));
  });
  router.get("/budgets/:budgetId", async (req, res) => {
    const context = await authorize(req, "budgets.view", false);
    res.json(BudgetService.detailJson(await service.get(context, id.parse(req.params.budgetId))));
  });
  router.patch("/budgets/:budgetId", async (req, res) => {
    const context = await authorize(req, "budgets.manage", true);
    const body = bodies.updateBudget.parse(req.body);
    const budget = await service.update(context, id.parse(req.params.budgetId), {
      version: body.version,
      name: body.name,
      notes: body.notes,
      branchId: body.branchId,
    });
    res.json(BudgetService.json(budget));
  });
  router.delete("/budgets/:budgetId", async (req, res) => {
    const context = await authorize(req, "budgets.manage", true);
    const body = bodies.deleteBudget.parse(req.body);
    await service.remove(context, id.parse(req.params.budgetId), body.version);
    res.status(204).end();
  });
  router.put("/budgets/:budgetId/lines", async (req, res) => {
    const context = await authorize(req, "budgets.manage", true);
    const body = bodies.replaceBudgetLines.parse(req.body);
    const budget = await service.replaceLines(
      context,
      id.parse(req.params.budgetId),
      body.version,
      body.lines,
    );
    res.json(BudgetService.json(budget));
  });
  router.post("/budgets/:budgetId/approve", async (req, res) => {
    const context = await authorize(req, "budgets.approve", true);
    const body = bodies.approveBudget.parse(req.body);
    res.json(BudgetService.json(await service.approve(context, id.parse(req.params.budgetId), body.version)));
  });
  router.post("/budgets/:budgetId/reopen", async (req, res) => {
    const context = await authorize(req, "budgets.approve", true);
    const body = bodies.reopenBudget.parse(req.body);
    res.json(
      BudgetService.json(await service.reopen(context, id.parse(req.params.budgetId), body.version, body.reason)),
    );
  });
  // ADR-085: copy an approved budget to another fiscal year as a draft.
  router.post("/budgets/:budgetId/copy", async (req, res) => {
    const context = await authorize(req, "budgets.manage", true);
    const key = z.string().min(16).max(100).parse(req.header("Idempotency-Key"));
    const body = bodies.copyBudget.parse(req.body);
    res.status(201).json(await service.copy(context, id.parse(req.params.budgetId), body, key));
  });
  router.get("/budgets/:budgetId/variance", async (req, res) => {
    const context = await authorize(req, "budgets.view", false);
    const q = varianceQuery.parse(req.query);
    res.json(await service.variance(context, id.parse(req.params.budgetId), q.throughPeriod));
  });
  router.get("/budgets/:budgetId/variance/export/:format", async (req, res) => {
    const context = await authorize(req, "budgets.view", false);
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(req.params.format);
    const q = varianceQuery.parse(req.query);
    const exported = await service.exportVariance(context, id.parse(req.params.budgetId), q.throughPeriod, format);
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

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof BudgetError) {
      const status =
        error.reason === "NOT_FOUND"
          ? 404
          : error.reason === "BRANCH_ACCESS_DENIED"
            ? 403
            : ["VERSION_CONFLICT", "DUPLICATE_NAME", "IDEMPOTENCY_MISMATCH", "IDEMPOTENCY_IN_PROGRESS"].includes(error.reason)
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
