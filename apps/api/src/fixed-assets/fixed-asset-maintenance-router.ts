import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";
import { FixedAssetMaintenanceService } from "./fixed-asset-maintenance-service.js";

export type { FixedAssetMaintenanceService };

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

// ADR-065: an asset's maintenance log; opening, returning and cancelling.
export function createFixedAssetMaintenanceRouter(auth: AuthService, service: FixedAssetMaintenanceService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/fixed-assets/:assetId/maintenance", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = paging.parse(request.query);
    const result = await service.list(context, id.parse(request.params.assetId), query);
    response.json({
      data: result.data.map((row) => FixedAssetMaintenanceService.json(row)),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.post("/fixed-assets/:assetId/maintenance", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    const record = await service.open(
      context,
      id.parse(request.params.assetId),
      bodies.openFixedAssetMaintenance.parse(request.body),
    );
    response.status(201).json(FixedAssetMaintenanceService.json(record));
  });

  router.post("/fixed-assets/:assetId/maintenance/:recordId/return", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    const record = await service.returnFromMaintenance(
      context,
      id.parse(request.params.assetId),
      id.parse(request.params.recordId),
      bodies.returnFixedAssetMaintenance.parse(request.body),
    );
    response.json(FixedAssetMaintenanceService.json(record));
  });

  router.post("/fixed-assets/:assetId/maintenance/:recordId/cancel", async (request, response) => {
    const context = await authorize(request, "fixed_assets.manage", true);
    const record = await service.cancel(
      context,
      id.parse(request.params.assetId),
      id.parse(request.params.recordId),
      bodies.cancelFixedAssetMaintenance.parse(request.body),
    );
    response.json(FixedAssetMaintenanceService.json(record));
  });

  router.use(fixedAssetErrors);
  return router;
}
