import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { FixedAssetAcquisitionService } from "./fixed-asset-acquisition-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";
import { FixedAssetService } from "./fixed-asset-service.js";

const lineQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().min(1).optional(),
  open: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-048: cards from posted purchase invoice lines. Mounted before the
// register router, so these fixed paths win over /fixed-assets/:assetId.
export function createFixedAssetAcquisitionRouter(auth: AuthService, service: FixedAssetAcquisitionService) {
  const router = Router();
  const authorize = (request: Request, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission: "fixed_assets.manage",
      requireCsrf: csrf,
    });

  router.get("/fixed-assets/purchase-lines", async (request, response) => {
    const context = await authorize(request, false);
    const query = lineQuery.parse(request.query);
    const result = await service.listPurchaseLines(context, query);
    response.json({
      data: result.data,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.post("/fixed-assets/from-purchase-line", async (request, response) => {
    const context = await authorize(request, true);
    const body = bodies.createFixedAssetsFromPurchaseLine.parse(request.body);
    const assets = await service.createFromPurchaseLine(context, {
      ...body,
      purchaseInvoiceLineId: BigInt(body.purchaseInvoiceLineId),
      categoryId: BigInt(body.categoryId),
    });
    response.status(201).json({ data: assets.map(FixedAssetService.json) });
  });

  router.use(fixedAssetErrors);
  return router;
}
