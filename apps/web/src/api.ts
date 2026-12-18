import { messageForError } from "./domain";
import { storageKey } from "./branding";
import { expireSession, invalidateSessionRequests, isSessionExpiry, sessionRequestSignal, withinSessionRequest } from "./session-safety/session";
import { assertRequestActive, RequestError, withinRequest, type RequestPolicy } from "./request-scope";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly reason?: string,
    public readonly requestId?: string,
  ) {
    super(message);
  }
}

const safeRequestId = /^[A-Za-z0-9._-]{8,128}$/;

function requestIdFromError(response: Response, body: unknown): string | undefined {
  const header = response.headers.get("X-Request-ID");
  if (header && safeRequestId.test(header)) return header;
  const candidate = body && typeof body === "object" && "requestId" in body
    ? (body as { requestId?: unknown }).requestId : undefined;
  return typeof candidate === "string" && safeRequestId.test(candidate) ? candidate : undefined;
}

let csrfToken = "";
let authenticatedCsrfExpiresAtMs: number | null = null;
const authenticatedCsrfExpiryKey = storageKey("csrf-authenticated-expires-at");
const AUTHENTICATED_CSRF_REFRESH_SKEW_MS = 60_000;
try {
  csrfToken = globalThis.sessionStorage?.getItem(storageKey("csrf")) ?? "";
  const storedExpiry = globalThis.sessionStorage?.getItem(authenticatedCsrfExpiryKey);
  const parsedExpiry = storedExpiry === null || storedExpiry === undefined ? Number.NaN : Number(storedExpiry);
  authenticatedCsrfExpiresAtMs = csrfToken && Number.isFinite(parsedExpiry) ? parsedExpiry : null;
} catch { /* In-memory CSRF still works when storage is disabled. */ }

function clearAuthenticatedCsrfExpiry() {
  authenticatedCsrfExpiresAtMs = null;
  try { globalThis.sessionStorage?.removeItem(authenticatedCsrfExpiryKey); } catch { /* Already cleared in memory. */ }
}

export function setCsrfToken(value: string) {
  csrfToken = value;
  clearAuthenticatedCsrfExpiry();
  try { globalThis.sessionStorage?.setItem(storageKey("csrf"), value); } catch { /* Keep the in-memory token. */ }
}

function setAuthenticatedCsrfToken(value: string, expiresAt: string) {
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) throw new RequestError("response");
  csrfToken = value;
  authenticatedCsrfExpiresAtMs = expiresAtMs;
  try {
    globalThis.sessionStorage?.setItem(storageKey("csrf"), value);
    globalThis.sessionStorage?.setItem(authenticatedCsrfExpiryKey, String(expiresAtMs));
  } catch { /* Keep the in-memory token and expiry. */ }
}

export function clearCsrfToken() {
  csrfToken = "";
  clearAuthenticatedCsrfExpiry();
  try { globalThis.sessionStorage?.removeItem(storageKey("csrf")); } catch { /* Already cleared in memory. */ }
}

type ApiOptions = RequestInit & { idempotencyKey?: string; timeoutMs?: number };
type ApiDispatch = { csrfTokenSnapshot?: string; skipAuthenticatedCsrfRefresh?: boolean };

export function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  return requestApi(path, options);
}

async function requestApi<T>(
  path: string,
  options: ApiOptions,
  dispatch: ApiDispatch = {},
): Promise<T> {
  const { timeoutMs, idempotencyKey: _key, ...request } = options;
  return withinSessionRequest(async (signal) => {
    const method = options.method?.toUpperCase() ?? "GET";
    if (method !== "GET" && method !== "HEAD" && !dispatch.skipAuthenticatedCsrfRefresh) await ensureAuthenticatedCsrf({ signal });
    const headers = new Headers(options.headers);
    if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const requestCsrfToken = dispatch.csrfTokenSnapshot ?? csrfToken;
    if (method !== "GET" && method !== "HEAD" && requestCsrfToken)
      headers.set("X-CSRF-Token", requestCsrfToken);
    if (options.idempotencyKey)
      headers.set("Idempotency-Key", options.idempotencyKey);
    let response: Response;
    try {
      response = await fetch(`/api/v1${path}`, { ...request, headers, signal, credentials: "include" });
    } catch (cause) {
      assertRequestActive(signal);
      if (cause instanceof TypeError) throw new RequestError("network");
      throw cause;
    }
    assertRequestActive(signal);
    if (response.status === 204) return undefined as T;
    const body = await response.json().catch(() => {
      assertRequestActive(signal);
      if (response.ok) throw new RequestError("response");
      return {};
    });
    assertRequestActive(signal);
    if (!response.ok) {
      if (isSessionExpiry(path, response.status, body?.code, body?.reason)) {
        clearCsrfToken();
        expireSession();
      }
      throw new ApiError(messageForError(body?.code, body?.reason), response.status, body?.code, body?.reason,
        requestIdFromError(response, body));
    }
    return body as T;
  }, { signal: options.signal, timeoutMs });
}

let beginLoginRequest: Promise<void> | null = null;
let beginLoginSignal: AbortSignal | null = null;

export function beginLogin(options: RequestPolicy = {}) {
  const contextSignal = sessionRequestSignal(options.signal);
  const request = () => api<{ csrfToken: string }>("/auth/csrf", options)
    .then((result) => {
      assertRequestActive(options.signal);
      assertRequestActive(contextSignal);
      if (!result?.csrfToken) throw new RequestError("response");
      setCsrfToken(result.csrfToken);
    });
  // Scoped callers own cancellation; they must never share an aborted promise/token write.
  if (options.signal || options.timeoutMs !== undefined) return request();
  if (beginLoginRequest && !beginLoginSignal?.aborted) return beginLoginRequest;
  beginLoginSignal = contextSignal;
  const pending = request().finally(() => {
    if (beginLoginRequest === pending) beginLoginRequest = null;
  });
  beginLoginRequest = pending;
  return beginLoginRequest;
}

export async function refreshAuthenticatedCsrf(options: RequestPolicy = {}) {
  const contextSignal = sessionRequestSignal(options.signal);
  const result = await api<{ csrfToken: string; expiresAt: string }>("/auth/csrf?mode=authenticated", options);
  assertRequestActive(options.signal);
  assertRequestActive(contextSignal);
  if (!result?.csrfToken || !result.expiresAt) throw new RequestError("response");
  setAuthenticatedCsrfToken(result.csrfToken, result.expiresAt);
}

let authenticatedCsrfRefreshRequest: Promise<void> | null = null;

async function ensureAuthenticatedCsrf(options: RequestPolicy = {}) {
  if (authenticatedCsrfExpiresAtMs === null || authenticatedCsrfExpiresAtMs > Date.now() + AUTHENTICATED_CSRF_REFRESH_SKEW_MS) return;
  if (!authenticatedCsrfRefreshRequest) {
    const pending = refreshAuthenticatedCsrf(options).finally(() => {
      if (authenticatedCsrfRefreshRequest === pending) authenticatedCsrfRefreshRequest = null;
    });
    authenticatedCsrfRefreshRequest = pending;
  }
  await authenticatedCsrfRefreshRequest;
  assertRequestActive(options.signal);
}

export async function login(email: string, password: string, options: RequestPolicy = {}) {
  invalidateSessionRequests();
  return withinRequest(async (signal) => {
    await beginLogin({ signal });
    const result = await api<{
      user: { id: string; displayName: string };
      csrfToken: string;
    }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
      signal,
    });
    assertRequestActive(signal);
    if (!result?.csrfToken || !result.user) throw new RequestError("response");
    setCsrfToken(result.csrfToken);
    return result.user;
  }, { ...options, signal: sessionRequestSignal(options.signal) });
}

/** ADR-073: second step of a login that answered MFA_REQUIRED; keeps the same pre-auth CSRF token. */
export async function loginSecondFactor(code: string, options: RequestPolicy = {}) {
  invalidateSessionRequests();
  return withinRequest(async (signal) => {
    const result = await api<{
      user: { id: string; displayName: string };
      csrfToken: string;
    }>("/auth/login/mfa", {
      method: "POST",
      body: JSON.stringify({ code }),
      signal,
    });
    assertRequestActive(signal);
    if (!result?.csrfToken || !result.user) throw new RequestError("response");
    setCsrfToken(result.csrfToken);
    return result.user;
  }, { ...options, signal: sessionRequestSignal(options.signal) });
}

export type MfaStatus = { available: boolean; enabled: boolean; pendingSetup: boolean; recoveryCodesRemaining: number };
export const mfaStatus = (options: RequestPolicy = {}) => api<MfaStatus>("/auth/mfa", options);
export const startTotpSetup = () => api<{ secret: string; otpauthUri: string }>("/auth/mfa/totp/setup", { method: "POST" });
export const confirmTotpSetup = (code: string) => api<{ recoveryCodes: string[] }>("/auth/mfa/totp/confirm", { method: "POST", body: JSON.stringify({ code }) });
export const regenerateRecoveryCodes = (code: string) => api<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes", { method: "POST", body: JSON.stringify({ code }) });
export const disableTotp = (code: string) => api<void>("/auth/mfa/totp/disable", { method: "POST", body: JSON.stringify({ code }) });

export type SocialAuthProviders = { google: boolean; apple: boolean };
export const socialAuthProviders = (options: RequestPolicy = {}) => api<SocialAuthProviders>('/auth/social/providers', options);
export type SocialAccount = {
  provider: 'GOOGLE' | 'APPLE';
  status: 'LINKED' | 'NOT_LINKED';
  linkedAt: string | null;
};
export type SocialAccounts = { data: SocialAccount[]; recentAuthenticationRequired: boolean };
export const socialAccounts = (options: RequestPolicy = {}) => api<SocialAccounts>('/auth/social/accounts', options);

export async function startSocialAccountLink(provider: 'google' | 'apple', options: RequestPolicy = {}) {
  return api<{ authorizationUrl: string; expiresAt: string }>(`/auth/social/${provider}/start`, {
    ...options,
    method: 'POST',
    body: JSON.stringify({ purpose: 'LINK', consent: true, returnPath: '/?account=security' }),
  });
}

export const unlinkSocialAccount = (provider: 'google' | 'apple', options: RequestPolicy = {}) =>
  api<void>(`/auth/social/accounts/${provider}`, {
    ...options,
    method: 'DELETE',
    body: JSON.stringify({ consent: true }),
  });
export async function startSocialSignIn(provider: 'google' | 'apple', options: RequestPolicy = {}) {
  await beginLogin(options);
  return api<{ authorizationUrl: string; expiresAt: string }>(`/auth/social/${provider}/start`, {
    ...options,
    method: 'POST',
    body: JSON.stringify({ purpose: 'SIGN_IN', consent: false, returnPath: '/login' }),
  });
}

export type SocialOnboardingOptions = {
  currencies: Array<{ code: string; nameAr: string; decimals: number }>;
  locales: string[];
  timezones: string[];
  chartTemplates: Array<{ code: string; nameAr: string; nameEn: string }>;
};

export const socialOnboardingOptions = (options: RequestPolicy = {}) =>
  api<SocialOnboardingOptions>('/auth/social/onboarding/options', options);

export async function completeSocialOnboarding(input: {
  displayName: string;
  organizationName: string;
  companyName: string;
  timezone: string;
  baseCurrencyCode: string;
  locale: string;
  chartTemplateCode: string;
  consent: true;
}, options: RequestPolicy = {}) {
  const result = await api<{
    status: 'COMPLETED';
    user: { id: string; displayName: string };
    companyId: string;
    csrfToken: string;
  }>('/auth/social/onboarding', {
    ...options,
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (result.status !== 'COMPLETED' || !result.csrfToken) throw new RequestError('response');
  setCsrfToken(result.csrfToken);
  return result;
}

export const cancelSocialOnboarding = (options: RequestPolicy = {}) =>
  api<void>('/auth/social/onboarding', { ...options, method: 'DELETE' });

export async function logout() {
  invalidateSessionRequests();
  const logoutSignal = sessionRequestSignal();
  await ensureAuthenticatedCsrf({ signal: logoutSignal });
  assertRequestActive(logoutSignal);
  const csrfTokenSnapshot = csrfToken;
  const pending = requestApi<void>("/auth/logout", { method: "POST", signal: logoutSignal }, {
    csrfTokenSnapshot,
    skipAuthenticatedCsrfRefresh: true,
  });
  clearCsrfToken();
  await pending;
}

export const idempotencyKey = (operation: string, id: string) =>
  `${operation}-${id}-${crypto.randomUUID()}`;

export type DownloadOptions = RequestPolicy & {
  headers?: HeadersInit;
  beforeSave?: (response: Response, signal: AbortSignal) => void | Promise<void>;
};

async function requestFile(path: string, signal: AbortSignal, headers?: HeadersInit) {
  const response = await fetch(`/api/v1${path}`, { credentials: "include", ...(headers === undefined ? {} : { headers }), cache: "no-store", signal });
  assertRequestActive(signal);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    assertRequestActive(signal);
    if (isSessionExpiry(path, response.status, body?.code, body?.reason)) {
      clearCsrfToken();
      expireSession();
    }
    throw new ApiError(messageForError(body.code, body.reason), response.status, body.code, body.reason,
      requestIdFromError(response, body));
  }
  const blob = await response.blob();
  assertRequestActive(signal);
  return { response, blob };
}

export async function fetchFileBlob(path: string, options: RequestPolicy = {}): Promise<Blob> {
  return withinSessionRequest(async (signal) => (await requestFile(path, signal)).blob, options);
}

export async function downloadFile(path: string, fallbackFilename: string, options: DownloadOptions = {}) {
  return withinSessionRequest(async (signal) => {
    const { response, blob } = await requestFile(path, signal, options.headers);
    // A scoped caller checks response identity and its current view before any browser save.
    await options.beforeSave?.(response, signal);
    assertRequestActive(signal);
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? fallbackFilename;
    let url: string | undefined;
    let anchor: HTMLAnchorElement | undefined;
    let saved = false;
    try {
      url = URL.createObjectURL(blob);
      anchor = document.createElement("a");
      anchor.href = url; anchor.download = filename; document.body.appendChild(anchor);
      assertRequestActive(signal);
      anchor.click();
      saved = true;
    } finally {
      try { anchor?.remove(); } finally {
        if (url !== undefined) {
          const allocatedUrl = url;
          if (saved) window.setTimeout(() => URL.revokeObjectURL(allocatedUrl), 1000);
          else URL.revokeObjectURL(allocatedUrl);
        }
      }
    }
  }, options);
}

export const downloadPdf = (path: string, options: DownloadOptions = {}) => downloadFile(path, "accounting-document.pdf", options);
