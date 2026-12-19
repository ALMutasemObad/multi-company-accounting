import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import { AuthError, type AuthService } from "../auth/auth-service.js";
import { NotificationError, type NotificationService } from "./notification-service.js";

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  unreadOnly: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
});
const notificationId = z.string().regex(/^[1-9][0-9]{0,19}$/u).transform((value) => BigInt(value));

function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((part) => part.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}

// ADR-072: a notification belongs to its recipient. Reading or marking your own
// notifications needs a signed-in session with a selected company and no permission.
export function createNotificationRouter(auth: AuthService, notifications: NotificationService) {
  const router = Router();
  const actor = async (request: Request, requireCsrf: boolean) => {
    const session = await auth.authenticate({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      requireCsrf,
    });
    if (!session.companyId) throw new AuthError("FORBIDDEN");
    return { userId: session.userId, companyId: session.companyId };
  };

  router.get("/notifications", async (request, response) => {
    const context = await actor(request, false);
    response.json(await notifications.list(context, querySchema.parse(request.query)));
  });
  router.post("/notifications/read-all", async (request, response) => {
    const context = await actor(request, true);
    response.json(await notifications.markAllRead(context));
  });
  router.post("/notifications/:notificationId/read", async (request, response) => {
    const context = await actor(request, true);
    response.json(await notifications.markRead(context, notificationId.parse(request.params.notificationId)));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof NotificationError) {
      response.status(404).json({ status: 404, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
