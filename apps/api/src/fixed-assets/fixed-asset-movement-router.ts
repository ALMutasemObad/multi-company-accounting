import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";
import { FixedAssetMovementService } from "./fixed-asset-movement-service.js";

export type { FixedAssetMovementService };

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const paging = z.object({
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

// ADR-064: an asset's movement history and the move endpoint that writes it.
export function createFixedAssetMovementRouter(auth: AuthService, service: FixedAssetMovementService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/fixed-assets/:assetId/movements", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = paging.parse(request.query);
    const assetId = id.parse(request.params.assetId);
    const result = await service.list(context, assetId, query);
    response.json({
      data: result.data.map((row) => FixedAssetMovementService.json(row)),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.post("/fixed-assets/:assetId/movements", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    const result = await service.move(
      context,
      id.parse(request.params.assetId),
      bodies.moveFixedAsset.parse(request.body),
    );
    response.status(201).json(FixedAssetMovementService.json(result));
  });

  router.use(fixedAssetErrors);
  return router;
}
