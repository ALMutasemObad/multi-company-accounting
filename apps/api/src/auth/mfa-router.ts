import { Router, type ErrorRequestHandler, type Request } from 'express';
import {
  confirmTotpSetupRequestSchema,
  disableTotpRequestSchema,
  regenerateMfaRecoveryCodesRequestSchema,
} from '../generated/openapi-request-guards.js';
import type { AuthService } from './auth-service.js';
import { MfaError, type MfaErrorCode, type MfaService } from './mfa-service.js';

function cookies(header: string | undefined) {
  return Object.fromEntries((header ?? '').split(';').map((part) => part.trim().split('=', 2)).filter(([key, value]) => key && value));
}
const metadata = (request: Request) => ({ ipAddress: request.ip?.slice(0, 64), userAgent: request.get('user-agent')?.slice(0, 500) });

const problemStatus: Record<MfaErrorCode, number> = {
  MFA_UNAVAILABLE: 503,
  MFA_ALREADY_ENABLED: 409,
  MFA_NOT_ENABLED: 409,
  MFA_SETUP_NOT_STARTED: 409,
  INVALID_MFA_CODE: 422,
};

const messagesAr: Record<MfaErrorCode, string> = {
  MFA_UNAVAILABLE: 'التحقق بخطوتين غير مهيأ على هذا الخادم بعد.',
  MFA_ALREADY_ENABLED: 'التحقق بخطوتين مفعّل مسبقًا لهذا الحساب.',
  MFA_NOT_ENABLED: 'التحقق بخطوتين غير مفعّل لهذا الحساب.',
  MFA_SETUP_NOT_STARTED: 'ابدأ إعداد تطبيق المصادقة أولًا.',
  INVALID_MFA_CODE: 'الرمز غير صحيح أو مستخدم من قبل.',
};

/** ADR-073: the signed-in user's own second-factor settings (no company context needed). */
export function createMfaRouter(auth: AuthService, mfa: MfaService) {
  const router = Router();
  const actor = (request: Request, requireCsrf: boolean) => auth.authenticate({
    sid: cookies(request.headers.cookie).sid,
    csrfToken: request.header('X-CSRF-Token') ?? undefined,
    requireCsrf,
  });

  router.get('/', async (request, response) => {
    const { userId } = await actor(request, false);
    response.json(await mfa.status(userId));
  });

  router.post('/totp/setup', async (request, response) => {
    const { userId } = await actor(request, true);
    response.setHeader('Cache-Control', 'no-store');
    response.json(await mfa.startSetup(userId));
  });

  router.post('/totp/confirm', async (request, response) => {
    const { userId } = await actor(request, true);
    const body = confirmTotpSetupRequestSchema.parse(request.body);
    response.setHeader('Cache-Control', 'no-store');
    response.json(await mfa.confirmSetup({ userId, code: body.code, metadata: metadata(request) }));
  });

  router.post('/recovery-codes', async (request, response) => {
    const { userId } = await actor(request, true);
    const body = regenerateMfaRecoveryCodesRequestSchema.parse(request.body);
    response.setHeader('Cache-Control', 'no-store');
    response.json(await mfa.regenerateRecoveryCodes({ userId, code: body.code, metadata: metadata(request) }));
  });

  router.post('/totp/disable', async (request, response) => {
    const { userId } = await actor(request, true);
    const body = disableTotpRequestSchema.parse(request.body);
    await mfa.disable({ userId, code: body.code, metadata: metadata(request) });
    response.status(204).end();
  });

  const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof MfaError) {
      const status = problemStatus[error.code];
      response.status(status).json({ type: 'about:blank', title: 'Second factor', status, code: error.code, messageAr: messagesAr[error.code], requestId: response.locals.requestId });
      return;
    }
    next(error);
  };
  router.use(errorHandler);
  return router;
}
