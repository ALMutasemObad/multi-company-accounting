import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { BranchError, BranchService } from "./branch-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().min(1).optional(),
  active: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-035: company branches.
export function createBranchRouter(auth: AuthService, service: BranchService) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/branches", async (request, response) => {
    const context = await authorize(request, "branches.view", false);
    const query = page.parse(request.query);
    const result = await service.list(context, query);
    response.json({
      data: result.data.map(BranchService.json),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.post("/branches", async (request, response) => {
    const context = await authorize(request, "branches.manage", true);
    response.status(201).json(BranchService.json(
      await service.create(context, bodies.createBranch.parse(request.body)),
    ));
  });

  router.get("/branches/:branchId", async (request, response) => {
    const context = await authorize(request, "branches.view", false);
    response.json(BranchService.json(
      await service.get(context, id.parse(request.params.branchId)),
    ));
  });

  router.patch("/branches/:branchId", async (request, response) => {
    const context = await authorize(request, "branches.manage", true);
    response.json(BranchService.json(
      await service.update(
        context,
        id.parse(request.params.branchId),
        bodies.updateBranch.parse(request.body),
      ),
    ));
  });

  router.post("/branches/:branchId/deactivate", async (request, response) => {
    const context = await authorize(request, "branches.manage", true);
    response.json(BranchService.json(
      await service.deactivate(
        context,
        id.parse(request.params.branchId),
        bodies.deactivateBranch.parse(request.body),
      ),
    ));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof BranchError) {
      const status = error.reason === "NOT_FOUND"
        ? 404
        : ["CODE_EXISTS", "VERSION_CONFLICT"].includes(error.reason)
          ? 409
          : 422;
      response.status(status).json({
        status,
        code: "BUSINESS_RULE_VIOLATION",
        reason: error.reason,
      });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
