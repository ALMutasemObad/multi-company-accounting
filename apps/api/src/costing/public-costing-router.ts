import { Router, type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { CostingCalculationError } from "./calculation-errors.js";
import { previewCosting, type CostingPreviewRequest } from "./costing-card-service.js";

/**
 * ADR-170: the public costing calculator. It runs the pure engine on what the
 * visitor typed and nothing else: no session, no company, and no database read
 * or write besides the shared rate-limit counter. It never reads the cookie header, so a signed-in visitor's session is
 * not used either. The rate limit is mounted in app.ts in front of this router.
 */
export const PUBLIC_COSTING_PREVIEW_PATH = "/public/costing/preview";
/** Previews per network address per rate-limit window (one minute by default). */
export const PUBLIC_COSTING_RATE_LIMIT_MAX = 60;

export function createPublicCostingRouter() {
  const router = Router();
  router.post(PUBLIC_COSTING_PREVIEW_PATH, (req, res) => {
    const request = bodies.previewPublicCosting.parse(req.body) as unknown as CostingPreviewRequest;
    res.json(previewCosting(request));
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
    next(error);
  };
  router.use(errors);
  return router;
}
