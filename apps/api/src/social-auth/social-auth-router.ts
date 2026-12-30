import express, { Router, type ErrorRequestHandler, type Request } from 'express';
import { z, ZodError } from 'zod';
import { completeSocialOnboardingRequestSchema, startSocialAuthRequestSchema, unlinkCurrentSocialAccountRequestSchema } from '../generated/openapi-request-guards.js';
import { logEvent } from '../operations/logger.js';
import { SocialAuthError, type SocialAuthService } from './social-auth-service.js';
import type { SocialProvider } from './social-auth-policy.js';

const providerSchema = z.enum(['google', 'apple']);
// Providers add their own parameters to the callback (Google sends scope, authuser,
// prompt and sometimes hd and iss). Only the fields below are read and the rest is
// dropped. iss stays strictly checked here and again by openid-client against the
// issuer, so a malformed or repeated iss still ends the attempt.
const callbackSchema = z.object({ code: z.string().min(1).max(4096).optional(), state: z.string().min(1).max(1024).optional(), error: z.string().max(200).optional(), user: z.string().max(4096).optional(), iss: z.string().url().max(500).optional() });
const cookies = (header?: string) => Object.fromEntries((header ?? '').split(';').map((part) => part.trim().split('=', 2)).filter(([key, value]) => key && value));
const metadata = (request: Request) => ({ ipAddress: request.ip?.slice(0, 64), userAgent: request.get('user-agent')?.slice(0, 500) });
const providerOf = (value: string): SocialProvider => value === 'google' ? 'GOOGLE' : 'APPLE';
// Only known codes go to the log: never the provider's message, tokens, claims
// or any other value a caller or a library could put there.
const oauthErrors = new Set(['access_denied', 'invalid_request', 'invalid_grant', 'invalid_client', 'invalid_scope', 'unauthorized_client', 'unsupported_grant_type', 'unsupported_response_type', 'server_error', 'temporarily_unavailable', 'interaction_required', 'login_required', 'consent_required', 'account_selection_required', 'user_cancelled_authorize']);
const networkCodes = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ECONNABORTED']);
const knownCode = (value: unknown) => typeof value === 'string' && (networkCodes.has(value) || /^(?:OAUTH_[A-Z_]{1,60}|(?:UND_)?ERR_[A-Z0-9_]{1,60}|P\d{4})$/u.test(value));
const knownName = (value: unknown) => typeof value === 'string' && /^(?:[A-Z][A-Za-z]{0,40})?Error$/u.test(value);
const providerError = (value: unknown) => typeof value === 'string' && oauthErrors.has(value) ? value : 'OTHER';
const failureReason = (cause: unknown) => {
  if (cause instanceof SocialAuthError) return cause.code;
  if (!cause || typeof cause !== 'object') return 'UNKNOWN';
  const { code, error, name, cause: inner } = cause as { code?: unknown; error?: unknown; name?: unknown; cause?: { code?: unknown } };
  return [knownCode(code) ? code : null, typeof error === 'string' ? providerError(error) : null, knownName(name) ? name : null, knownCode(inner?.code) ? inner?.code : null]
    .filter((part): part is string => typeof part === 'string').join(':') || 'UNKNOWN';
};

export function createSocialAuthRouter(service: SocialAuthService, secureSessionCookie: boolean) {
  const router = Router();
  const sidCookie = (sid: string, expires: Date) => `sid=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secureSessionCookie ? '; Secure' : ''}`;
  const bindingName = (provider: string) => `social_${provider}_binding`;
  const bindingCookie = (provider: string, value: string, expires: Date) => `${bindingName(provider)}=${encodeURIComponent(value)}; Path=/api/v1/auth/social/${provider}/callback; HttpOnly; SameSite=None; Secure; Expires=${expires.toUTCString()}`;
  const clearBinding = (provider: string) => `${bindingName(provider)}=; Path=/api/v1/auth/social/${provider}/callback; HttpOnly; SameSite=None; Secure; Max-Age=0`;
  const onboardingPath = '/api/v1/auth/social/onboarding';
  const onboardingCookie = (name: string, value: string, expires: Date) => `${name}=${encodeURIComponent(value)}; Path=${onboardingPath}; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secureSessionCookie ? '; Secure' : ''}`;
  const clearOnboardingCookie = (name: string) => `${name}=; Path=${onboardingPath}; HttpOnly; SameSite=Lax; Max-Age=0${secureSessionCookie ? '; Secure' : ''}`;
  const clearOnboardingCookies = () => [clearOnboardingCookie('social_onboarding'), clearOnboardingCookie('social_onboarding_binding')];

  router.get('/providers', (_request, response) => response.json(service.capabilities()));
  router.get('/accounts', async (request, response) => {
    const result = await service.accounts({ sid: cookies(request.headers.cookie).sid });
    response.json({
      ...result,
      data: result.data.map((entry) => ({
        ...entry,
        linkedAt: entry.linkedAt?.toISOString() ?? null,
      })),
    });
  });
  router.delete('/accounts/:provider', async (request, response) => {
    const providerSlug = providerSchema.parse(request.params.provider);
    const body = unlinkCurrentSocialAccountRequestSchema.parse(request.body);
    await service.unlink({
      provider: providerOf(providerSlug),
      ...(cookies(request.headers.cookie).sid ? { sid: cookies(request.headers.cookie).sid } : {}),
      ...(request.header('X-CSRF-Token') ? { csrfToken: request.header('X-CSRF-Token')! } : {}),
      consent: body.consent,
      metadata: metadata(request),
    });
    response.status(204).end();
  });
  router.post('/:provider/start', async (request, response) => {
    const providerSlug = providerSchema.parse(request.params.provider);
    const body = startSocialAuthRequestSchema.parse(request.body);
    const sid = cookies(request.headers.cookie).sid;
    const csrfToken = request.header('X-CSRF-Token');
    const result = await service.start({ provider: providerOf(providerSlug), purpose: body.purpose, consent: body.consent, ...(body.returnPath ? { returnPath: body.returnPath } : {}), ...(sid ? { sid } : {}), ...(csrfToken ? { csrfToken } : {}) });
    response.setHeader('Set-Cookie', bindingCookie(providerSlug, result.browserBinding, result.expiresAt));
    response.json({ authorizationUrl: result.authorizationUrl, expiresAt: result.expiresAt.toISOString() });
  });

  const finish = async (providerSlug: 'google' | 'apple', request: Request, response: express.Response) => {
    const body = callbackSchema.parse(providerSlug === 'apple' ? request.body : request.query);
    const resultMarker = body.error ? 'cancelled' : 'error';
    const browserBinding = cookies(request.headers.cookie)[bindingName(providerSlug)];
    if (body.error || !body.state || !body.code) {
      const returnPath = await service.cancelAuthorization({
        provider: providerOf(providerSlug),
        ...(body.state ? { state: body.state } : {}),
        ...(browserBinding ? { browserBinding } : {}),
      });
      // Info level: anyone can call this URL without a code, so it must not flood error alerts.
      if (body.error) logEvent('info', 'social_callback_cancelled', { requestId: response.locals.requestId, provider: providerSlug, reason: providerError(body.error) });
      else logEvent('info', 'social_callback_incomplete', { requestId: response.locals.requestId, provider: providerSlug });
      response.setHeader('Set-Cookie', clearBinding(providerSlug));
      const separator = returnPath.includes('?') ? '&' : '?';
      response.redirect(303, `${returnPath}${separator}social=${resultMarker}`);
      return;
    }
    const callback = providerSlug === 'apple'
      ? new Request('https://callback.invalid/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: body.code, state: body.state, ...(body.iss ? { iss: body.iss } : {}) }) })
      : new URL(`https://callback.invalid/?${new URLSearchParams({ code: body.code, state: body.state, ...(body.iss ? { iss: body.iss } : {}) }).toString()}`);
    const result = await service.callback({ provider: providerOf(providerSlug), state: body.state, ...(browserBinding ? { browserBinding } : {}), callback, ...(body.user ? { appleUser: body.user } : {}), metadata: metadata(request) });
    const headers = [clearBinding(providerSlug)];
    if (result.kind === 'signed_in' || result.kind === 'linked' || result.kind === 'mfa_required') headers.push(sidCookie(result.sid, result.expiresAt));
    if (result.kind === 'onboarding_required') {
      headers.push(onboardingCookie('social_onboarding', result.continuation, result.expiresAt));
      headers.push(onboardingCookie('social_onboarding_binding', result.browserBinding, result.expiresAt));
    }
    response.setHeader('Set-Cookie', headers);
    const status = result.kind === 'signed_in' ? 'success' : result.kind === 'linked' ? 'linked' : result.kind;
    const separator = result.returnPath.includes('?') ? '&' : '?';
    const location = `${result.returnPath}${separator}social=${status}`;
    logEvent('info', 'social_callback_completed', { requestId: response.locals.requestId, provider: providerSlug, result: status });
    response.redirect(303, location);
  };
  const safeFinish = async (provider: 'google' | 'apple', request: Request, response: express.Response) => {
    try { await finish(provider, request, response); }
    catch (cause) {
      // A made-up or replayed state, or a malformed query, is the caller's doing
      // and anyone can send one: keep error level for provider, network and
      // database failures so alerts stay meaningful.
      const reason = failureReason(cause);
      const callerCaused = cause instanceof ZodError || (cause instanceof SocialAuthError && (cause.code === 'TRANSACTION_INVALID' || cause.code === 'INVALID_REQUEST'));
      logEvent(callerCaused ? 'info' : 'error', callerCaused ? 'social_callback_rejected' : 'social_callback_failed', { requestId: response.locals.requestId, provider, reason });
      response.setHeader('Set-Cookie', clearBinding(provider));
      const raw = provider === 'apple' ? request.body : request.query;
      const state = typeof raw?.state === 'string' ? raw.state : undefined;
      const browserBinding = cookies(request.headers.cookie)[bindingName(provider)];
      // Any callback attempt with valid correlation is terminal. Burning the
      // authorization transaction here prevents a failed provider exchange or
      // malformed callback from leaving a replayable state behind.
      const returnPath = await service.cancelAuthorization({
        provider: providerOf(provider),
        ...(state ? { state } : {}),
        ...(browserBinding ? { browserBinding } : {}),
      }).catch(() => '/login');
      const separator = returnPath.includes('?') ? '&' : '?';
      response.redirect(303, `${returnPath}${separator}social=error`);
    }
  };
  router.get('/google/callback', (request, response) => safeFinish('google', request, response));
  router.post('/apple/callback', express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 8 }), (request, response) => safeFinish('apple', request, response));

  router.get('/onboarding/options', async (request, response) => {
    const cookieValues = cookies(request.headers.cookie);
    const result = await service.onboardingOptions({
      sid: cookieValues.sid,
      continuation: cookieValues.social_onboarding,
      browserBinding: cookieValues.social_onboarding_binding,
    });
    response.json(result);
  });

  router.post('/onboarding', async (request, response) => {
    const body = completeSocialOnboardingRequestSchema.parse(request.body);
    const cookieValues = cookies(request.headers.cookie);
    const csrfToken = request.header('X-CSRF-Token');
    const result = await service.completeOnboarding({
      ...(cookieValues.sid ? { sid: cookieValues.sid } : {}),
      ...(csrfToken ? { csrfToken } : {}),
      ...(cookieValues.social_onboarding ? { continuation: cookieValues.social_onboarding } : {}),
      ...(cookieValues.social_onboarding_binding ? { browserBinding: cookieValues.social_onboarding_binding } : {}),
      form: body,
      metadata: metadata(request),
    });
    response.setHeader('Set-Cookie', [sidCookie(result.sid, result.expiresAt), ...clearOnboardingCookies()]);
    response.status(201).json({
      status: 'COMPLETED',
      user: result.user,
      companyId: result.companyId,
      csrfToken: result.csrfToken,
    });
  });

  router.delete('/onboarding', async (request, response) => {
    const cookieValues = cookies(request.headers.cookie);
    const csrfToken = request.header('X-CSRF-Token');
    await service.cancelOnboarding({
      ...(cookieValues.sid ? { sid: cookieValues.sid } : {}),
      ...(csrfToken ? { csrfToken } : {}),
      ...(cookieValues.social_onboarding ? { continuation: cookieValues.social_onboarding } : {}),
      ...(cookieValues.social_onboarding_binding ? { browserBinding: cookieValues.social_onboarding_binding } : {}),
    });
    response.setHeader('Set-Cookie', clearOnboardingCookies());
    response.status(204).end();
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (!(error instanceof SocialAuthError)) { next(error); return; }
    const status = error.code === 'PROVIDER_DISABLED' ? 404
      : error.code === 'AUTHENTICATION_REQUIRED' ? 401
      : error.code === 'INVALID_CSRF' ? 403
      : error.code === 'ONBOARDING_INVALID' ? 410
      : error.code === 'IDENTITY_NOT_LINKED' ? 404
      : error.code === 'IDENTITY_CONFLICT' || error.code === 'ACCOUNT_PROOF_REQUIRED' || error.code === 'LAST_SIGN_IN_METHOD' ? 409
      : error.code === 'PROVISIONING_FAILED' ? 503
      : error.code === 'INVALID_REQUEST' ? 400
      : 403;
    if (error.code === 'ONBOARDING_INVALID' || error.code === 'ACCOUNT_PROOF_REQUIRED') {
      response.setHeader('Set-Cookie', clearOnboardingCookies());
    }
    response.status(status).json({ type: 'about:blank', title: 'Social authentication failed', status, code: error.code });
  };
  router.use(errors);
  return router;
}
