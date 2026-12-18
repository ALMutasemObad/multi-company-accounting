import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { CostingCalculationError } from "./calculation-errors.js";
import {
  CostingCardError,
  CostingCardService,
  type CostingPreviewRequest,
} from "./costing-card-service.js";

// ADR-061: the costing calculator. A preview saves nothing; cost cards keep
// the request and recompute the result. Nothing here posts to the ledger.
const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(BigInt);
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
  search: z.string().trim().min(1).max(200).optional(),
});

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim().split("=", 2))
      .filter(([k, v]) => k && v),
  ).sid;
}

const calculation = (value: unknown) => value as CostingPreviewRequest;

export function createCostingRouter(auth: AuthService, service: CostingCardService) {
  const router = Router();
  const authorize = (req: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.post("/costing/preview", async (req, res) => {
    await authorize(req, "costing.calculate", true);
    res.json(service.preview(calculation(bodies.previewCosting.parse(req.body))));
  });
  router.get("/costing/cards", async (req, res) => {
    const context = await authorize(req, "costing.view", false);
    const q = query.parse(req.query);
    const result = await service.list(context, q);
    res.json({
      data: result.data.map(CostingCardService.json),
      meta: {
        page: q.page,
        pageSize: q.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / q.pageSize),
      },
    });
  });
  router.post("/costing/cards", async (req, res) => {
    const context = await authorize(req, "costing.manage", true);
    const body = bodies.createCostingCard.parse(req.body);
    const card = await service.create(context, {
      name: body.name,
      notes: body.notes ?? null,
      calculation: calculation(body.calculation),
    });
    res.status(201).json(CostingCardService.detailJson(card));
  });
  router.get("/costing/cards/:costingCardId", async (req, res) => {
    const context = await authorize(req, "costing.view", false);
    res.json(CostingCardService.detailJson(await service.get(context, id.parse(req.params.costingCardId))));
  });
  router.patch("/costing/cards/:costingCardId", async (req, res) => {
    const context = await authorize(req, "costing.manage", true);
    const body = bodies.updateCostingCard.parse(req.body);
    const card = await service.update(context, id.parse(req.params.costingCardId), {
      version: body.version,
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(body.calculation !== undefined ? { calculation: calculation(body.calculation) } : {}),
    });
    res.json(CostingCardService.detailJson(card));
  });
  router.post("/costing/cards/:costingCardId/archive", async (req, res) => {
    const context = await authorize(req, "costing.manage", true);
    const body = bodies.archiveCostingCard.parse(req.body);
    res.json(
      CostingCardService.json(
        await service.setArchived(context, id.parse(req.params.costingCardId), body.version, true),
      ),
    );
  });
  router.post("/costing/cards/:costingCardId/restore", async (req, res) => {
    const context = await authorize(req, "costing.manage", true);
    const body = bodies.restoreCostingCard.parse(req.body);
    res.json(
      CostingCardService.json(
        await service.setArchived(context, id.parse(req.params.costingCardId), body.version, false),
      ),
    );
  });

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof CostingCalculationError) {
      res.status(422).json({
        status: 422,
        code: "BUSINESS_RULE_VIOLATION",
        reason: error.code,
        fieldErrors: { [error.path]: [error.code] },
        details: error.context,
      });
      return;
    }
    if (error instanceof CostingCardError) {
      const status = error.reason === "NOT_FOUND" ? 404 : error.reason === "VERSION_CONFLICT" ? 409 : 422;
      res.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
