import { Router, type ErrorRequestHandler, type Request } from "express";
import { ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { commitFixedAssetImportRequestSchema, previewFixedAssetImportRequestSchema } from "../generated/openapi-request-guards.js";
import { FixedAssetImportError, type FixedAssetImportService } from "./fixed-asset-import-service.js";

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-040: preview, then commit the same file, for the opening asset register.
export function createFixedAssetImportRouter(auth: AuthService, service: FixedAssetImportService) {
  const router = Router();
  const authorize = (request: Request) => auth.authorize({
    sid: sid(request),
    csrfToken: request.header("X-CSRF-Token") ?? undefined,
    permission: "fixed_assets.manage",
    requireCsrf: true,
  });
  router.post("/fixed-assets/opening-import/preview", async (request, response) => {
    const context = await authorize(request);
    const input = previewFixedAssetImportRequestSchema.parse(request.body);
    response.json(await service.preview(context, input));
  });
  router.post("/fixed-assets/opening-import/commit", async (request, response) => {
    const context = await authorize(request);
    const { previewHash, ...input } = commitFixedAssetImportRequestSchema.parse(request.body);
    response.json(await service.commit(context, input, previewHash));
  });
  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof FixedAssetImportError) {
      const status = error.reason === "FILE_TOO_LARGE" ? 413
        : ["PREVIEW_MISMATCH", "CONCURRENT_IMPORT_CONFLICT"].includes(error.reason) ? 409 : 422;
      response.status(status).json({
        status,
        code: status === 409 ? "CONFLICT" : "BUSINESS_RULE_VIOLATION",
        reason: error.reason,
        ...(error.errors.length ? { errors: error.errors } : {}),
      });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
