import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { FixedAssetLabelError, MAX_FIXED_ASSET_LABELS, type FixedAssetLabelService } from "./fixed-asset-label-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const labelQuery = z.object({
  assetIds: z.string()
    .regex(/^[1-9][0-9]*(,[1-9][0-9]*)*$/u)
    .transform((value) => [...new Set(value.split(","))].map(BigInt))
    .refine((value) => value.length <= MAX_FIXED_ASSET_LABELS)
    .optional(),
  branchId: id.optional(),
  categoryId: id.optional(),
  status: z.enum(["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"]).optional(),
  search: z.string().trim().min(1).max(160).optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-039: asset labels as one PDF, a label per page.
export function createFixedAssetLabelRouter(auth: AuthService, labels: FixedAssetLabelService) {
  const router = Router();

  router.get("/fixed-asset-labels.pdf", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const context = await auth.authorize({ sid: sid(request), permission: "fixed_assets.print", requireCsrf: false });
    const result = await labels.download(context, labelQuery.parse(request.query));
    response.setHeader("Content-Type", "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    response.send(result.buffer);
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof FixedAssetLabelError && error.reason !== "RENDER_FAILED") {
      response.status(422).json({ status: 422, code: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
