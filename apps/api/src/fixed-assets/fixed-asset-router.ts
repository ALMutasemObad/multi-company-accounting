import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { FixedAssetError, FixedAssetService } from "./fixed-asset-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const paging = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().min(1).optional(),
};
const categoryQuery = z.object({
  ...paging,
  active: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});
const assetQuery = z.object({
  ...paging,
  branchId: id.optional(),
  categoryId: id.optional(),
  status: z.enum(["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE", "VOIDED", "DISPOSED"]).optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

const meta = (query: { page: number; pageSize: number }, total: number) => ({
  page: query.page,
  pageSize: query.pageSize,
  total,
  totalPages: Math.ceil(total / query.pageSize),
});

// ADR-037: the light fixed-asset register.
export function createFixedAssetRouter(auth: AuthService, service: FixedAssetService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/fixed-asset-categories", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = categoryQuery.parse(request.query);
    const result = await service.listCategories(context, query);
    response.json({ data: result.data.map(FixedAssetService.categoryJson), meta: meta(query, result.total) });
  });

  router.post("/fixed-asset-categories", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    response.status(201).json(FixedAssetService.categoryJson(
      await service.createCategory(context, bodies.createFixedAssetCategory.parse(request.body)),
    ));
  });

  router.get("/fixed-asset-categories/:categoryId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    response.json(FixedAssetService.categoryJson(
      await service.getCategory(context, id.parse(request.params.categoryId)),
    ));
  });

  router.patch("/fixed-asset-categories/:categoryId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    response.json(FixedAssetService.categoryJson(
      await service.updateCategory(
        context,
        id.parse(request.params.categoryId),
        bodies.updateFixedAssetCategory.parse(request.body),
      ),
    ));
  });

  router.get("/fixed-assets", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = assetQuery.parse(request.query);
    const result = await service.list(context, query);
    response.json({ data: result.data.map(FixedAssetService.json), meta: meta(query, result.total) });
  });

  router.post("/fixed-assets", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    response.status(201).json(FixedAssetService.json(
      await service.create(context, bodies.createFixedAsset.parse(request.body)),
    ));
  });

  router.get("/fixed-assets/:assetId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    response.json(FixedAssetService.json(await service.get(context, id.parse(request.params.assetId))));
  });

  router.patch("/fixed-assets/:assetId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    response.json(FixedAssetService.json(
      await service.update(context, id.parse(request.params.assetId), bodies.updateFixedAsset.parse(request.body)),
    ));
  });

  router.post("/fixed-assets/:assetId/void", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    response.json(FixedAssetService.json(
      await service.void(context, id.parse(request.params.assetId), bodies.voidFixedAsset.parse(request.body)),
    ));
  });

  router.use(fixedAssetErrors);
  return router;
}

// Shared by the register (ADR-037) and count (ADR-038) routes.
export const fixedAssetErrors: ErrorRequestHandler = (error, _request, response, next) => {
  if (error instanceof ZodError) {
    response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
    return;
  }
  if (error instanceof FixedAssetError) {
    const status = error.reason === "NOT_FOUND" || error.reason === "LINE_NOT_FOUND" || error.reason === "PURCHASE_LINE_NOT_FOUND"
      ? 404
      : error.reason === "BRANCH_ACCESS_DENIED"
        ? 403
        : [
            "CODE_EXISTS",
            "VERSION_CONFLICT",
            "DUPLICATE_SERIAL",
            "COUNT_ALREADY_OPEN",
            // ADR-046
            "DEPRECIATION_MONTH_ACTIVE",
            "IDEMPOTENCY_MISMATCH",
            "IDEMPOTENCY_IN_PROGRESS",
            // ADR-047
            "DISPOSAL_ACTIVE",
            // ADR-048
            "LINE_ALREADY_CAPITALIZED",
            // ADR-065
            "MAINTENANCE_ALREADY_OPEN",
            "MAINTENANCE_NOT_OPEN",
            "MAINTENANCE_OPEN",
          ].includes(error.reason)
          ? 409
          : 422;
    response.status(status).json({
      status,
      code: status === 403 ? "FORBIDDEN" : status === 404 ? "NOT_FOUND" : "BUSINESS_RULE_VIOLATION",
      reason: error.reason,
    });
    return;
  }
  next(error);
};
