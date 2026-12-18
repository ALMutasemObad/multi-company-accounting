import { Router, type ErrorRequestHandler, type Request } from "express";
import { ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { calculateCosting } from "./calculation-engine.js";
import { CostingCalculationError } from "./calculation-errors.js";
import type {
  CalculatedLine,
  CostingCalculationInput,
  CostingLineInput,
} from "./calculation-types.js";

type PreviewRequest = ReturnType<typeof bodies.previewCosting.parse>;
type PreviewLine = PreviewRequest["lines"][number];

function sid(req: Request) {
  return Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

function withoutUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as T;
}

function engineLine(line: PreviewLine, childLines: CostingLineInput[]): CostingLineInput {
  const { clientLineId, parentClientLineId: _parentClientLineId, ...rest } = line;
  return {
    ...withoutUndefined(rest),
    id: clientLineId,
    ...(childLines.length > 0 ? { childLines } : {}),
  } as CostingLineInput;
}

/**
 * Converts the flat, non-recursive OpenAPI line list into the engine's BOM
 * tree. Registration in app/server and branch/reference resolution belong to
 * the next batch; this router exists now so route parity stays exact.
 */
export function costingPreviewRequestToEngine(request: PreviewRequest): CostingCalculationInput {
  const byId = new Map<string, PreviewLine>();
  for (const line of request.lines) {
    if (byId.has(line.clientLineId)) {
      throw new CostingCalculationError("COSTING_DUPLICATE_LINE_ID", "lines", {
        lineId: line.clientLineId,
      });
    }
    byId.set(line.clientLineId, line);
  }

  const children = new Map<string, PreviewLine[]>();
  const roots: PreviewLine[] = [];
  for (const line of request.lines) {
    const parentId = line.parentClientLineId ?? null;
    if (parentId === null) {
      roots.push(line);
      continue;
    }
    if (!byId.has(parentId)) {
      throw new CostingCalculationError("COSTING_INVALID_INPUT", "lines", {
        lineId: line.clientLineId,
        parentClientLineId: parentId,
      });
    }
    children.set(parentId, [...(children.get(parentId) ?? []), line]);
  }

  let visited = 0;
  const build = (line: PreviewLine, ancestors: ReadonlySet<string>): CostingLineInput => {
    if (ancestors.has(line.clientLineId)) {
      throw new CostingCalculationError("COSTING_BOM_CYCLE", "lines", {
        lineId: line.clientLineId,
      });
    }
    visited += 1;
    const nextAncestors = new Set(ancestors).add(line.clientLineId);
    return engineLine(
      line,
      (children.get(line.clientLineId) ?? []).map((child) => build(child, nextAncestors)),
    );
  };
  const lines = roots.map((line) => build(line, new Set()));
  if (visited !== request.lines.length) {
    throw new CostingCalculationError("COSTING_BOM_CYCLE", "lines");
  }

  return {
    calculationVersion: request.calculationVersion,
    objectKind: request.objectKind,
    currencyCode: request.currencyCode,
    outputQuantity: request.outputQuantity,
    outputUnitLabel: request.outputUnitLabel,
    lines,
    ...(request.pricing ? { pricing: withoutUndefined(request.pricing) } : {}),
    ...(request.breakEven ? { breakEven: withoutUndefined(request.breakEven) } : {}),
    ...(request.sensitivity
      ? {
          sensitivity: request.sensitivity.map((scenario) => ({
            id: scenario.id,
            label: scenario.label,
            ...(scenario.adjustments
              ? {
                  adjustments: scenario.adjustments.map((adjustment) => {
                    const { clientLineId, ...rest } = adjustment;
                    return { ...withoutUndefined(rest), lineId: clientLineId };
                  }),
                }
              : {}),
            ...(scenario.outputQuantity !== undefined
              ? { outputQuantity: scenario.outputQuantity }
              : {}),
            ...(scenario.pricingRate !== undefined
              ? { pricingRate: scenario.pricingRate }
              : {}),
          })),
        }
      : {}),
  };
}

export function flattenCalculatedLines(lines: readonly CalculatedLine[]) {
  const flattened: Array<Record<string, unknown>> = [];
  const visit = (line: CalculatedLine, parentClientLineId: string | null, depth: number) => {
    const { id, children, ...rest } = line;
    flattened.push({ clientLineId: id, parentClientLineId, depth, ...rest });
    for (const child of children) visit(child, id, depth + 1);
  };
  for (const line of lines) visit(line, null, 0);
  return flattened;
}

export function createCostingRouter(auth: AuthService) {
  const router = Router();

  router.post("/costing/preview", async (req, res) => {
    await auth.authorize({
      sid: sid(req),
      csrfToken: req.header("X-CSRF-Token") ?? undefined,
      permission: "costing.calculate",
      requireCsrf: true,
    });
    const request = bodies.previewCosting.parse(req.body);
    const result = calculateCosting(costingPreviewRequestToEngine(request));
    res.json({
      ...result,
      currencyCode: request.currencyCode,
      lines: flattenCalculatedLines(result.lines),
    });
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
        messageAr: "تعذر حساب التكلفة بسبب قاعدة حسابية غير مستوفاة",
        fieldErrors: { [error.path]: [error.code] },
      });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
