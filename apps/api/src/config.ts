import { z } from 'zod';
import path from 'node:path';
import os from 'node:os';
import { databaseUrlWithPoolOptions } from './database-pool-options.js';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');
const retiredDatabaseBrand = new RegExp(["j", "[aeiou]", "wa{1,2}r"].join(""), "iu");

function hasRetiredDatabaseBrand(databaseUrl: string) {
  try {
    return retiredDatabaseBrand.test(decodeURIComponent(new URL(databaseUrl).pathname));
  } catch {
    return false;
  }
}

const unsignedBigIntCsv = z.string().trim()
  .regex(/^(?:[1-9][0-9]*(?:\s*,\s*[1-9][0-9]*)*)?$/u)
  .refine(
    (value) => {
      try {
        return !value || value.split(',').every((item) => BigInt(item.trim()) <= 18_446_744_073_709_551_615n);
      } catch {
        return false;
      }
    },
    'Every platform operator user ID must fit an unsigned BIGINT',
  );

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_POOL_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_POOL_MIN_IDLE: z.coerce.number().int().min(1).max(100).default(1),
  DATABASE_POOL_ACQUIRE_TIMEOUT_MS: z.coerce.number().int().min(250).max(120_000).default(10_000),
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(1_000),
  DATABASE_POOL_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(86_400).default(1_800),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  SERVE_WEB_ASSETS: booleanString.default(false),
  MEDIA_ROOT: z.string().trim().min(1).refine(path.isAbsolute, 'MEDIA_ROOT must be an absolute path').optional(),
  PRODUCT_IMAGE_MAX_UPLOAD_BYTES: z.coerce.number().int().min(64 * 1_024).max(20 * 1_024 * 1_024).default(5 * 1_024 * 1_024),
  PRODUCT_IMAGE_MAX_INPUT_PIXELS: z.coerce.number().int().min(1_000_000).max(100_000_000).default(40_000_000),
  SESSION_COOKIE_SECURE: booleanString.default(false),
  PRE_AUTH_TTL_MINUTES: z.coerce.number().int().min(1).max(30).default(10),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  SOCIAL_AUTH_TRANSACTION_SECRET: z.string().min(32).max(500).optional(),
  // ADR-073: key material for sealing authenticator-app secrets. Without it in
  // production, two-step sign-in cannot be set up and enrolled users fail closed.
  MFA_TOTP_ENCRYPTION_KEY: z.string().min(32).max(500).optional(),
  MFA_TOTP_ISSUER: z.string().trim().min(1).max(60).default('MCAP Finance'),
  SOCIAL_AUTH_TRANSACTION_TTL_MINUTES: z.coerce.number().int().min(2).max(15).default(10),
  SOCIAL_ONBOARDING_CONTINUATION_TTL_MINUTES: z.coerce.number().int().min(2).max(15).default(10),
  GOOGLE_OIDC_ENABLED: booleanString.default(false),
  GOOGLE_OIDC_CLIENT_ID: z.string().trim().min(1).max(500).optional(),
  GOOGLE_OIDC_CLIENT_SECRET: z.string().min(1).max(2000).optional(),
  GOOGLE_OIDC_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_OIDC_AUTHORIZATION_ENDPOINT: z.string().url().default('https://accounts.google.com/o/oauth2/v2/auth'),
  GOOGLE_OIDC_TOKEN_ENDPOINT: z.string().url().default('https://oauth2.googleapis.com/token'),
  GOOGLE_OIDC_JWKS_URI: z.string().url().default('https://www.googleapis.com/oauth2/v3/certs'),
  APPLE_OIDC_ENABLED: booleanString.default(false),
  APPLE_OIDC_CLIENT_ID: z.string().trim().min(1).max(500).optional(),
  APPLE_OIDC_CLIENT_SECRET: z.string().min(1).max(4000).optional(),
  APPLE_OIDC_REDIRECT_URI: z.string().url().optional(),
  APPLE_OIDC_AUTHORIZATION_ENDPOINT: z.string().url().default('https://appleid.apple.com/auth/authorize'),
  APPLE_OIDC_TOKEN_ENDPOINT: z.string().url().default('https://appleid.apple.com/auth/token'),
  APPLE_OIDC_JWKS_URI: z.string().url().default('https://appleid.apple.com/auth/keys'),
  TRUST_PROXY: booleanString.default(false),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100_000).default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(20),
  RATE_LIMIT_NETWORK_MULTIPLIER: z.coerce.number().int().min(1).max(100).default(10),
  RATE_LIMIT_IDENTITY_SECRET: z.string().min(32).max(500).optional(),
  SELF_REGISTRATION_ENABLED: booleanString.default(true),
  REGISTRATION_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1_000).default(5),
  REGISTRATION_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(24),
  REGISTRATION_EMAIL_MODE: z.enum(['log', 'resend']).default('log'),
  REGISTRATION_EMAIL_FROM: z.string().email().max(320).optional(),
  REGISTRATION_EMAIL_CAPTURE_PATH: z.string().trim().min(1).max(1024).optional(),
  RESEND_API_KEY: z.string().min(20).max(500).optional(),
  REGISTRATION_AUDIT_PEPPER: z.string().min(32).max(500).optional(),
  REGISTRATION_TOKEN_SECRET: z.string().min(32).max(500).optional(),
  PASSWORD_RESET_ENABLED: booleanString.default(false),
  PASSWORD_RESET_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1_000).default(5),
  PASSWORD_RESET_TOKEN_TTL_MINUTES: z.coerce.number().int().min(10).max(1_440).default(60),
  BANK_RECONCILIATION_ENABLED: booleanString.default(false),
  BANK_RECONCILIATION_COMPANY_IDS: z.string().trim().regex(/^(?:\*|[1-9][0-9]*(?:,[1-9][0-9]*)*)?$/u).default(''),
  BANK_RECONCILIATION_ROLLOUT_STAGE: z.enum(['OFF', 'SHADOW', 'REVIEW', 'CLOSE']).default('OFF'),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  OUTBOX_LEASE_MS: z.coerce.number().int().min(2_000).max(600_000).default(30_000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
  OUTBOX_BASE_BACKOFF_MS: z.coerce.number().int().min(10).max(60_000).default(1_000),
  OUTBOX_HANDLER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(8_000),
  OUTBOX_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  // ADR-140: collection reminders. "log" builds every reminder and emails no one.
  COLLECTION_REMINDERS_SCHEDULER_ENABLED: booleanString.default(true),
  COLLECTION_REMINDER_SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(60_000).max(3_600_000).default(900_000),
  COLLECTION_REMINDER_EMAIL_MODE: z.enum(['log', 'resend']).default('log'),
  COLLECTION_REMINDER_EMAIL_FROM: z.string().email().max(320).optional(),
  HR_LEAVE_STATUS_SYNC_ENABLED: booleanString.default(true),
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(3_000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  LOG_REQUESTS: booleanString.default(true),
  HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(70_000),
  HTTP_HEADERS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  HTTP_KEEP_ALIVE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),
  API_READ_DEADLINE_MS: z.coerce.number().int().min(250).max(120_000).default(10_000),
  API_WRITE_DEADLINE_MS: z.coerce.number().int().min(250).max(120_000).default(15_000),
  API_REGISTRATION_WRITE_DEADLINE_MS: z.coerce.number().int().min(1_000).max(120_000).default(65_000),
  METRICS_ENABLED: booleanString.default(false),
  METRICS_BEARER_TOKEN: z.string().trim().min(32).max(500).optional(),
  PLATFORM_OPERATOR_USER_IDS: unsignedBigIntCsv.default(''),
  PLATFORM_OPERATOR_EMAILS: z.string().trim().regex(/^(?:[^,\s]+@[^,\s]+(?:\s*,\s*[^,\s]+@[^,\s]+)*)?$/u).default(''),
  PLATFORM_PAYMENT_PROVIDER_MODE: z.enum(['disabled', 'development']).default('disabled'),
  PLATFORM_PAYMENT_DEVELOPMENT_WEBHOOK_SECRET: z.string().min(32).max(500).optional(),
  PLATFORM_PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  ALERT_WINDOW_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
  ALERT_MIN_TRANSACTION_SAMPLES: z.coerce.number().int().min(1).max(100_000).default(20),
  ALERT_DEADLOCK_RATIO_THRESHOLD: z.coerce.number().min(0.0001).max(1).default(0.05),
  ALERT_RETRY_EXHAUSTED_RATIO_THRESHOLD: z.coerce.number().min(0.0001).max(1).default(0.02),
  ALERT_REQUEST_DEADLINE_COUNT_THRESHOLD: z.coerce.number().int().min(1).max(100_000).default(5),
  ALERT_OUTBOX_LAG_MS_THRESHOLD: z.coerce.number().int().min(1_000).max(86_400_000).default(60_000),
  ALERT_OUTBOX_DEAD_LETTER_COUNT_THRESHOLD: z.coerce.number().int().min(1).max(100_000).default(1),
  ALERT_COOLDOWN_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
}).superRefine((config, context) => {
  const requireSocial = (enabled: boolean, provider: 'GOOGLE' | 'APPLE', values: Array<[string, unknown]>) => {
    if (!enabled) return;
    if (!config.SOCIAL_AUTH_TRANSACTION_SECRET) context.addIssue({ code: 'custom', path: ['SOCIAL_AUTH_TRANSACTION_SECRET'], message: 'Enabled social login requires a transaction protection secret' });
    for (const [key, value] of values) if (!value) context.addIssue({ code: 'custom', path: [key], message: `${provider} social login is enabled but ${key} is missing` });
  };
  requireSocial(config.GOOGLE_OIDC_ENABLED, 'GOOGLE', [
    ['GOOGLE_OIDC_CLIENT_ID', config.GOOGLE_OIDC_CLIENT_ID], ['GOOGLE_OIDC_CLIENT_SECRET', config.GOOGLE_OIDC_CLIENT_SECRET], ['GOOGLE_OIDC_REDIRECT_URI', config.GOOGLE_OIDC_REDIRECT_URI],
  ]);
  requireSocial(config.APPLE_OIDC_ENABLED, 'APPLE', [
    ['APPLE_OIDC_CLIENT_ID', config.APPLE_OIDC_CLIENT_ID], ['APPLE_OIDC_CLIENT_SECRET', config.APPLE_OIDC_CLIENT_SECRET], ['APPLE_OIDC_REDIRECT_URI', config.APPLE_OIDC_REDIRECT_URI],
  ]);
  if (config.OUTBOX_LEASE_MS <= config.OUTBOX_HANDLER_TIMEOUT_MS + 1_000) {
    context.addIssue({ code: 'custom', path: ['OUTBOX_LEASE_MS'], message: 'OUTBOX_LEASE_MS must exceed OUTBOX_HANDLER_TIMEOUT_MS by more than one second' });
  }
  if (config.SHUTDOWN_TIMEOUT_MS <= config.OUTBOX_HANDLER_TIMEOUT_MS + 1_000) {
    context.addIssue({ code: 'custom', path: ['SHUTDOWN_TIMEOUT_MS'], message: 'SHUTDOWN_TIMEOUT_MS must exceed OUTBOX_HANDLER_TIMEOUT_MS by more than one second' });
  }
  if (config.HTTP_HEADERS_TIMEOUT_MS > config.HTTP_REQUEST_TIMEOUT_MS) {
    context.addIssue({ code: 'custom', path: ['HTTP_HEADERS_TIMEOUT_MS'], message: 'HTTP_HEADERS_TIMEOUT_MS must not exceed HTTP_REQUEST_TIMEOUT_MS' });
  }
  if (config.API_WRITE_DEADLINE_MS < config.API_READ_DEADLINE_MS) {
    context.addIssue({ code: 'custom', path: ['API_WRITE_DEADLINE_MS'], message: 'API_WRITE_DEADLINE_MS must not be shorter than API_READ_DEADLINE_MS' });
  }
  if (config.API_REGISTRATION_WRITE_DEADLINE_MS < config.API_WRITE_DEADLINE_MS) {
    context.addIssue({ code: 'custom', path: ['API_REGISTRATION_WRITE_DEADLINE_MS'], message: 'API_REGISTRATION_WRITE_DEADLINE_MS must not be shorter than API_WRITE_DEADLINE_MS' });
  }
  if (config.HTTP_REQUEST_TIMEOUT_MS <= config.API_REGISTRATION_WRITE_DEADLINE_MS + 1_000) {
    context.addIssue({ code: 'custom', path: ['HTTP_REQUEST_TIMEOUT_MS'], message: 'HTTP_REQUEST_TIMEOUT_MS must leave more than one second beyond the longest application deadline' });
  }
  if (config.DATABASE_POOL_MIN_IDLE > config.DATABASE_POOL_CONNECTION_LIMIT) {
    context.addIssue({ code: 'custom', path: ['DATABASE_POOL_MIN_IDLE'], message: 'DATABASE_POOL_MIN_IDLE must not exceed DATABASE_POOL_CONNECTION_LIMIT' });
  }
  if (config.DATABASE_CONNECT_TIMEOUT_MS > config.DATABASE_POOL_ACQUIRE_TIMEOUT_MS) {
    context.addIssue({ code: 'custom', path: ['DATABASE_CONNECT_TIMEOUT_MS'], message: 'DATABASE_CONNECT_TIMEOUT_MS must not exceed DATABASE_POOL_ACQUIRE_TIMEOUT_MS' });
  }
  if (config.PLATFORM_PAYMENT_PROVIDER_MODE === 'development' && !config.PLATFORM_PAYMENT_DEVELOPMENT_WEBHOOK_SECRET) {
    context.addIssue({
      code: 'custom',
      path: ['PLATFORM_PAYMENT_DEVELOPMENT_WEBHOOK_SECRET'],
      message: 'The development payment adapter requires an explicit webhook signing secret',
    });
  }
  if (config.NODE_ENV === 'production' && config.PLATFORM_PAYMENT_PROVIDER_MODE !== 'disabled') {
    context.addIssue({
      code: 'custom',
      path: ['PLATFORM_PAYMENT_PROVIDER_MODE'],
      message: 'The development payment adapter is forbidden in production; a reviewed commercial adapter is not included',
    });
  }
  if (config.NODE_ENV === 'production' && config.PLATFORM_PAYMENT_DEVELOPMENT_WEBHOOK_SECRET) {
    context.addIssue({
      code: 'custom',
      path: ['PLATFORM_PAYMENT_DEVELOPMENT_WEBHOOK_SECRET'],
      message: 'The development payment webhook secret is forbidden in production',
    });
  }
  if (config.NODE_ENV === 'production' && config.BANK_RECONCILIATION_ENABLED) {
    if (config.BANK_RECONCILIATION_ROLLOUT_STAGE !== 'OFF' && !config.BANK_RECONCILIATION_COMPANY_IDS) {
      context.addIssue({ code: 'custom', path: ['BANK_RECONCILIATION_COMPANY_IDS'], message: 'An explicit company allowlist is required for bank reconciliation rollout' });
    }
    if (config.BANK_RECONCILIATION_COMPANY_IDS === '*') {
      context.addIssue({ code: 'custom', path: ['BANK_RECONCILIATION_COMPANY_IDS'], message: 'Wildcard bank reconciliation rollout is forbidden in production' });
    }
  }
  if (config.COLLECTION_REMINDER_EMAIL_MODE === 'resend' && (!config.RESEND_API_KEY || !config.COLLECTION_REMINDER_EMAIL_FROM)) {
    context.addIssue({ code: 'custom', path: ['COLLECTION_REMINDER_EMAIL_MODE'], message: 'Collection reminder email delivery needs RESEND_API_KEY and COLLECTION_REMINDER_EMAIL_FROM' });
  }
  if (config.NODE_ENV === 'production' && !config.MEDIA_ROOT) {
    context.addIssue({
      code: 'custom',
      path: ['MEDIA_ROOT'],
      message: 'Production product media requires an explicit absolute persistent MEDIA_ROOT',
    });
  }
  if (config.NODE_ENV !== 'production') return;
  const requireProductionOidcEndpoints = (enabled: boolean, provider: string, redirectUri: string | undefined, endpoints: Array<[string, string, string]>) => {
    if (!enabled) return;
    if (!redirectUri?.startsWith('https://') || new URL(redirectUri).origin !== new URL(config.WEB_ORIGIN).origin) context.addIssue({ code: 'custom', path: [`${provider}_OIDC_REDIRECT_URI`], message: `${provider} redirect URI must be HTTPS and same-origin with WEB_ORIGIN` });
    for (const [key, actual, expected] of endpoints) if (actual !== expected) context.addIssue({ code: 'custom', path: [key], message: `${key} cannot override the canonical provider endpoint in production` });
  };
  requireProductionOidcEndpoints(config.GOOGLE_OIDC_ENABLED, 'GOOGLE', config.GOOGLE_OIDC_REDIRECT_URI, [
    ['GOOGLE_OIDC_AUTHORIZATION_ENDPOINT', config.GOOGLE_OIDC_AUTHORIZATION_ENDPOINT, 'https://accounts.google.com/o/oauth2/v2/auth'], ['GOOGLE_OIDC_TOKEN_ENDPOINT', config.GOOGLE_OIDC_TOKEN_ENDPOINT, 'https://oauth2.googleapis.com/token'], ['GOOGLE_OIDC_JWKS_URI', config.GOOGLE_OIDC_JWKS_URI, 'https://www.googleapis.com/oauth2/v3/certs'],
  ]);
  requireProductionOidcEndpoints(config.APPLE_OIDC_ENABLED, 'APPLE', config.APPLE_OIDC_REDIRECT_URI, [
    ['APPLE_OIDC_AUTHORIZATION_ENDPOINT', config.APPLE_OIDC_AUTHORIZATION_ENDPOINT, 'https://appleid.apple.com/auth/authorize'], ['APPLE_OIDC_TOKEN_ENDPOINT', config.APPLE_OIDC_TOKEN_ENDPOINT, 'https://appleid.apple.com/auth/token'], ['APPLE_OIDC_JWKS_URI', config.APPLE_OIDC_JWKS_URI, 'https://appleid.apple.com/auth/keys'],
  ]);
  if (config.REGISTRATION_EMAIL_CAPTURE_PATH) {
    context.addIssue({ code: 'custom', path: ['REGISTRATION_EMAIL_CAPTURE_PATH'], message: 'Registration email capture is forbidden in production' });
  }
  if (!config.DATABASE_URL) {
    context.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL is required in production' });
  } else if (hasRetiredDatabaseBrand(config.DATABASE_URL)) {
    context.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL schema name must use the neutral identifier before deployment' });
  }
  if (!config.SESSION_COOKIE_SECURE) {
    context.addIssue({ code: 'custom', path: ['SESSION_COOKIE_SECURE'], message: 'Secure cookies are required in production' });
  }
  if (!config.TRUST_PROXY) {
    context.addIssue({ code: 'custom', path: ['TRUST_PROXY'], message: 'TRUST_PROXY must be enabled for the production reverse proxy deployment' });
  }
  if (!config.RATE_LIMIT_IDENTITY_SECRET) {
    context.addIssue({ code: 'custom', path: ['RATE_LIMIT_IDENTITY_SECRET'], message: 'A stable rate-limit identity secret is required in production' });
  }
  if (!config.WEB_ORIGIN.startsWith('https://')) {
    context.addIssue({ code: 'custom', path: ['WEB_ORIGIN'], message: 'WEB_ORIGIN must use HTTPS in production' });
  }
  if (config.METRICS_ENABLED && !config.METRICS_BEARER_TOKEN) {
    context.addIssue({ code: 'custom', path: ['METRICS_BEARER_TOKEN'], message: 'A metrics bearer token is required when the production metrics endpoint is enabled' });
  }
  if (config.PLATFORM_OPERATOR_EMAILS) {
    context.addIssue({ code: 'custom', path: ['PLATFORM_OPERATOR_EMAILS'], message: 'PLATFORM_OPERATOR_EMAILS is development-only; production platform access must use PLATFORM_OPERATOR_USER_IDS' });
  }
  const publicEmailDeliveryEnabled = config.SELF_REGISTRATION_ENABLED || config.PASSWORD_RESET_ENABLED;
  if (publicEmailDeliveryEnabled && config.REGISTRATION_EMAIL_MODE !== 'resend') {
    context.addIssue({ code: 'custom', path: ['REGISTRATION_EMAIL_MODE'], message: 'Production registration or password reset requires the resend delivery mode' });
  }
  if (publicEmailDeliveryEnabled && !config.REGISTRATION_EMAIL_FROM) {
    context.addIssue({ code: 'custom', path: ['REGISTRATION_EMAIL_FROM'], message: 'REGISTRATION_EMAIL_FROM is required when public email delivery is enabled' });
  }
  if (publicEmailDeliveryEnabled && !config.RESEND_API_KEY) {
    context.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'RESEND_API_KEY is required when public email delivery is enabled' });
  }
  if (config.SELF_REGISTRATION_ENABLED && !config.REGISTRATION_AUDIT_PEPPER) {
    context.addIssue({ code: 'custom', path: ['REGISTRATION_AUDIT_PEPPER'], message: 'REGISTRATION_AUDIT_PEPPER is required when production self-registration is enabled' });
  }
  if (publicEmailDeliveryEnabled && !config.REGISTRATION_TOKEN_SECRET) {
    context.addIssue({ code: 'custom', path: ['REGISTRATION_TOKEN_SECRET'], message: 'REGISTRATION_TOKEN_SECRET is required when registration or password reset is enabled' });
  }
});

type LoadedAppConfig = z.infer<typeof configSchema>;

// The newer operational fields remain optional at construction sites so focused
// tests can keep using compact fixtures. loadConfig always returns every field.
export type AppConfig = Pick<LoadedAppConfig,
  'NODE_ENV' | 'PORT' | 'DATABASE_URL' | 'WEB_ORIGIN' | 'SESSION_COOKIE_SECURE' | 'PRE_AUTH_TTL_MINUTES' | 'SESSION_TTL_HOURS'
> & Partial<Pick<LoadedAppConfig,
  'DATABASE_POOL_CONNECTION_LIMIT' | 'DATABASE_POOL_MIN_IDLE' | 'DATABASE_POOL_ACQUIRE_TIMEOUT_MS' | 'DATABASE_CONNECT_TIMEOUT_MS' | 'DATABASE_POOL_IDLE_TIMEOUT_SECONDS' | 'SERVE_WEB_ASSETS' | 'TRUST_PROXY' | 'RATE_LIMIT_WINDOW_MS' | 'RATE_LIMIT_MAX' | 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_NETWORK_MULTIPLIER' | 'RATE_LIMIT_IDENTITY_SECRET' | 'SELF_REGISTRATION_ENABLED' | 'REGISTRATION_RATE_LIMIT_MAX' | 'REGISTRATION_TOKEN_TTL_HOURS' | 'REGISTRATION_EMAIL_MODE' | 'REGISTRATION_EMAIL_FROM' | 'REGISTRATION_EMAIL_CAPTURE_PATH' | 'RESEND_API_KEY' | 'REGISTRATION_AUDIT_PEPPER' | 'REGISTRATION_TOKEN_SECRET' | 'PASSWORD_RESET_ENABLED' | 'PASSWORD_RESET_RATE_LIMIT_MAX' | 'PASSWORD_RESET_TOKEN_TTL_MINUTES' | 'BANK_RECONCILIATION_ENABLED' | 'BANK_RECONCILIATION_COMPANY_IDS' | 'BANK_RECONCILIATION_ROLLOUT_STAGE' | 'OUTBOX_POLL_INTERVAL_MS' | 'OUTBOX_LEASE_MS' | 'OUTBOX_BATCH_SIZE' | 'OUTBOX_MAX_ATTEMPTS' | 'OUTBOX_BASE_BACKOFF_MS' | 'OUTBOX_HANDLER_TIMEOUT_MS' | 'OUTBOX_RETENTION_DAYS' | 'COLLECTION_REMINDERS_SCHEDULER_ENABLED' | 'COLLECTION_REMINDER_SCHEDULER_INTERVAL_MS' | 'COLLECTION_REMINDER_EMAIL_MODE' | 'COLLECTION_REMINDER_EMAIL_FROM' | 'READINESS_TIMEOUT_MS' | 'SHUTDOWN_TIMEOUT_MS' | 'LOG_REQUESTS' | 'HTTP_REQUEST_TIMEOUT_MS' | 'HTTP_HEADERS_TIMEOUT_MS' | 'HTTP_KEEP_ALIVE_TIMEOUT_MS' | 'API_READ_DEADLINE_MS' | 'API_WRITE_DEADLINE_MS' | 'API_REGISTRATION_WRITE_DEADLINE_MS' | 'METRICS_ENABLED' | 'METRICS_BEARER_TOKEN' | 'PLATFORM_OPERATOR_USER_IDS' | 'PLATFORM_OPERATOR_EMAILS' | 'PLATFORM_PAYMENT_PROVIDER_MODE' | 'PLATFORM_PAYMENT_DEVELOPMENT_WEBHOOK_SECRET' | 'PLATFORM_PAYMENT_WEBHOOK_TOLERANCE_SECONDS' | 'ALERT_WINDOW_MS' | 'ALERT_MIN_TRANSACTION_SAMPLES' | 'ALERT_DEADLOCK_RATIO_THRESHOLD' | 'ALERT_RETRY_EXHAUSTED_RATIO_THRESHOLD' | 'ALERT_REQUEST_DEADLINE_COUNT_THRESHOLD' | 'ALERT_OUTBOX_LAG_MS_THRESHOLD' | 'ALERT_OUTBOX_DEAD_LETTER_COUNT_THRESHOLD' | 'ALERT_COOLDOWN_MS' | 'SOCIAL_AUTH_TRANSACTION_SECRET' | 'MFA_TOTP_ENCRYPTION_KEY' | 'MFA_TOTP_ISSUER' | 'SOCIAL_AUTH_TRANSACTION_TTL_MINUTES' | 'SOCIAL_ONBOARDING_CONTINUATION_TTL_MINUTES' | 'GOOGLE_OIDC_ENABLED' | 'GOOGLE_OIDC_CLIENT_ID' | 'GOOGLE_OIDC_CLIENT_SECRET' | 'GOOGLE_OIDC_REDIRECT_URI' | 'GOOGLE_OIDC_AUTHORIZATION_ENDPOINT' | 'GOOGLE_OIDC_TOKEN_ENDPOINT' | 'GOOGLE_OIDC_JWKS_URI' | 'APPLE_OIDC_ENABLED' | 'APPLE_OIDC_CLIENT_ID' | 'APPLE_OIDC_CLIENT_SECRET' | 'APPLE_OIDC_REDIRECT_URI' | 'APPLE_OIDC_AUTHORIZATION_ENDPOINT' | 'APPLE_OIDC_TOKEN_ENDPOINT' | 'APPLE_OIDC_JWKS_URI'
>> & Partial<Pick<LoadedAppConfig,
  'MEDIA_ROOT' | 'PRODUCT_IMAGE_MAX_UPLOAD_BYTES' | 'PRODUCT_IMAGE_MAX_INPUT_PIXELS'
>>;

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): LoadedAppConfig {
  const config = configSchema.parse(environment);
  const withMediaRoot = {
    ...config,
    MEDIA_ROOT: config.MEDIA_ROOT ?? path.join(os.tmpdir(), 'mcap-finance-product-media'),
  };
  if (!config.DATABASE_URL) return withMediaRoot;
  return {
    ...withMediaRoot,
    DATABASE_URL: databaseUrlWithPoolOptions(config.DATABASE_URL, {
      connectionLimit: config.DATABASE_POOL_CONNECTION_LIMIT,
      minimumIdle: config.DATABASE_POOL_MIN_IDLE,
      acquireTimeoutMs: config.DATABASE_POOL_ACQUIRE_TIMEOUT_MS,
      connectTimeoutMs: config.DATABASE_CONNECT_TIMEOUT_MS,
      idleTimeoutSeconds: config.DATABASE_POOL_IDLE_TIMEOUT_SECONDS,
    }),
  };
}
