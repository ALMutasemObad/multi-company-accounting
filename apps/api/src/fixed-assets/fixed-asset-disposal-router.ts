import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { FixedAssetDisposalService } from "./fixed-asset-disposal-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const disposalQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  fixedAssetId: id.optional(),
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

// ADR-047: disposal and sale of fixed assets. Approval goes through /approval-requests.
export function createFixedAssetDisposalRouter(auth: AuthService, service: FixedAssetDisposalService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });
  const idem = (request: Request) => z.string().min(8).max(200).parse(request.header("Idempotency-Key"));

  router.get("/fixed-asset-disposals", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    const query = disposalQuery.parse(request.query);
    const result = await service.list(context, query);
    response.json({
      data: result.data.map(FixedAssetDisposalService.json),
      meta: { page: query.page, pageSize: query.pageSize, total: result.total, totalPages: Math.ceil(result.total / query.pageSize) },
    });
  });

  router.post("/fixed-asset-disposals", async (request, response) => {
    const context = await authorize(request, "fixed_assets.dispose", true);
    const body = bodies.createFixedAssetDisposal.parse(request.body);
    response.status(201).json(FixedAssetDisposalService.json(await service.create(context, body)));
  });

  router.get("/fixed-asset-disposals/:disposalId", async (request, response) => {
    const context = await authorize(request, "fixed_assets.view", false);
    response.json(FixedAssetDisposalService.json(await service.get(context, id.parse(request.params.disposalId))));
  });

  router.post("/fixed-asset-disposals/:disposalId/post", async (request, response) => {
    const context = await authorize(request, "fixed_assets.dispose", true);
    const body = bodies.postFixedAssetDisposal.parse(request.body);
    response.json(FixedAssetDisposalService.commandJson(
      await service.post(context, id.parse(request.params.disposalId), body.version, idem(request)),
    ));
  });

  router.post("/fixed-asset-disposals/:disposalId/cancel", async (request, response) => {
    const context = await authorize(request, "fixed_assets.dispose", true);
    const body = bodies.cancelFixedAssetDisposal.parse(request.body);
    response.json(FixedAssetDisposalService.commandJson(
      await service.cancel(context, id.parse(request.params.disposalId), body),
    ));
  });

  router.post("/fixed-asset-disposals/:disposalId/reverse", async (request, response) => {
    const context = await authorize(request, "fixed_assets.dispose", true);
    response.json(FixedAssetDisposalService.commandJson(
      await service.reverse(context, id.parse(request.params.disposalId), bodies.reverseFixedAssetDisposal.parse(request.body), idem(request)),
    ));
  });

  router.use(fixedAssetErrors);
  return router;
}
