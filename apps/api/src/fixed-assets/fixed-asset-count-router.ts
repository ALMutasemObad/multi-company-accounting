import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { FixedAssetCountService } from "./fixed-asset-count-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const countQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["OPEN", "COMPLETED", "CANCELLED"]).optional(),
  branchId: id.optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-038: field counts of fixed-asset cards.
export function createFixedAssetCountRouter(auth: AuthService, service: FixedAssetCountService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/fixed-asset-counts", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = countQuery.parse(request.query);
    const result = await service.list(context, query);
    response.json({
      data: result.data.map((row) => FixedAssetCountService.countJson(row.count, row.summary)),
      meta: { page: query.page, pageSize: query.pageSize, total: result.total, totalPages: Math.ceil(result.total / query.pageSize) },
    });
  });

  router.post("/fixed-asset-counts", async (request, response) => {
    const context = await authorize(request, "fixed_asset_counts.manage", true);
    response.status(201).json(FixedAssetCountService.detailJson(
      await service.open(context, bodies.openFixedAssetCount.parse(request.body)),
    ));
  });

  router.get("/fixed-asset-counts/:countId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    response.json(FixedAssetCountService.detailJson(await service.get(context, id.parse(request.params.countId))));
  });

  router.post("/fixed-asset-counts/:countId/scans", async (request, response) => {
    const context = await authorize(request, "fixed_asset_counts.enter", true);
    response.json(FixedAssetCountService.lineJson(
      await service.scan(context, id.parse(request.params.countId), bodies.scanFixedAssetCount.parse(request.body)),
    ));
  });

  router.post("/fixed-asset-counts/:countId/unregistered", async (request, response) => {
    const context = await authorize(request, "fixed_asset_counts.enter", true);
    response.status(201).json(FixedAssetCountService.lineJson(
      await service.unregistered(context, id.parse(request.params.countId), bodies.recordUnregisteredFixedAsset.parse(request.body)),
    ));
  });

  router.post("/fixed-asset-counts/:countId/lines/:lineId/reset", async (request, response) => {
    const context = await authorize(request, "fixed_asset_counts.enter", true);
    const line = await service.resetLine(context, id.parse(request.params.countId), id.parse(request.params.lineId));
    if (line) response.json(FixedAssetCountService.lineJson(line));
    else response.status(204).end();
  });

  router.post("/fixed-asset-counts/:countId/complete", async (request, response) => {
    const context = await authorize(request, "fixed_asset_counts.manage", true);
    const result = await service.complete(context, id.parse(request.params.countId), bodies.completeFixedAssetCount.parse(request.body));
    response.json({ ...FixedAssetCountService.detailJson(result), moved: result.moved, skipped: result.skipped });
  });

  router.post("/fixed-asset-counts/:countId/cancel", async (request, response) => {
    const context = await authorize(request, "fixed_asset_counts.manage", true);
    response.json(FixedAssetCountService.detailJson(
      await service.cancel(context, id.parse(request.params.countId), bodies.cancelFixedAssetCount.parse(request.body)),
    ));
  });

  router.use(fixedAssetErrors);
  return router;
}
