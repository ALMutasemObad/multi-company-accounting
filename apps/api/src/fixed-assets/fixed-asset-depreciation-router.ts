import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { FixedAssetDepreciationService } from "./fixed-asset-depreciation-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u);
const runQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["DRAFT", "POSTED", "CANCELLED", "REVERSED"]).optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-046: monthly fixed-asset depreciation runs.
export function createFixedAssetDepreciationRouter(auth: AuthService, service: FixedAssetDepreciationService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });
  const idem = (request: Request) => z.string().min(8).max(200).parse(request.header("Idempotency-Key"));

  router.get("/fixed-asset-depreciation-runs", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = runQuery.parse(request.query);
    const result = await service.list(context, query);
    response.json({
      data: result.data.map(FixedAssetDepreciationService.json),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.get("/fixed-asset-depreciation-runs/preview", async (request, response) => {
    const context = await authorize(request, "fixed_assets.depreciate", false);
    const query = z.object({ month }).parse(request.query);
    response.json(FixedAssetDepreciationService.previewJson(await service.preview(context, query.month)));
  });

  router.post("/fixed-asset-depreciation-runs", async (request, response) => {
    const context = await authorize(request, "fixed_assets.depreciate", true);
    const body = bodies.createFixedAssetDepreciationRun.parse(request.body);
    response.status(201).json(FixedAssetDepreciationService.detailJson(await service.create(context, body)));
  });

  router.get("/fixed-asset-depreciation-runs/:runId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    response.json(FixedAssetDepreciationService.detailJson(await service.get(context, id.parse(request.params.runId))));
  });

  router.post("/fixed-asset-depreciation-runs/:runId/post", async (request, response) => {
    const context = await authorize(request, "fixed_assets.depreciate", true);
    const body = bodies.postFixedAssetDepreciationRun.parse(request.body);
    response.json(FixedAssetDepreciationService.commandJson(
      await service.post(context, id.parse(request.params.runId), body.version, idem(request)),
    ));
  });

  router.post("/fixed-asset-depreciation-runs/:runId/cancel", async (request, response) => {
    const context = await authorize(request, "fixed_assets.depreciate", true);
    const body = bodies.cancelFixedAssetDepreciationRun.parse(request.body);
    response.json(FixedAssetDepreciationService.commandJson(
      await service.cancel(context, id.parse(request.params.runId), body),
    ));
  });

  router.post("/fixed-asset-depreciation-runs/:runId/reverse", async (request, response) => {
    const context = await authorize(request, "fixed_assets.depreciate", true);
    response.json(FixedAssetDepreciationService.commandJson(
      await service.reverse(
        context,
        id.parse(request.params.runId),
        bodies.reverseFixedAssetDepreciationRun.parse(request.body),
        idem(request),
      ),
    ));
  });

  router.get("/fixed-assets/:assetId/depreciation", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    response.json(await service.assetSummary(context, id.parse(request.params.assetId)));
  });

  router.use(fixedAssetErrors);
  return router;
}
