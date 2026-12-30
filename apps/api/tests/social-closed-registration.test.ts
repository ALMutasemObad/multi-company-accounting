import { describe, expect, it, vi } from 'vitest';
import { createOpaqueToken, hashToken } from '../src/auth/session-tokens.js';
import { SocialAuthService } from '../src/social-auth/social-auth-service.js';

const now = new Date('2026-12-30T09:00:00.000Z');

/** A Google account that matches no user, after the provider adapter has verified it. */
const newcomer = {
  identity: { provider: 'GOOGLE' as const, issuer: 'https://accounts.google.com', subject: 'google-subject-1' },
  email: { value: 'newcomer@example.test', verified: true, privateRelay: false },
  displayName: 'Newcomer',
};

async function signInWith(onboarding: boolean) {
  const sid = createOpaqueToken();
  const csrfToken = createOpaqueToken();
  const session = {
    id: 7n, state: 'PRE_AUTH', userId: null, revokedAt: null, authenticatedAt: null,
    expiresAt: new Date(now.getTime() + 3_600_000), tokenHash: hashToken(sid), csrfHash: hashToken(csrfToken),
  };
  let stored: Record<string, unknown> | undefined;
  const continuationCreate = vi.fn();
  const tx = {
    socialAuthorizationTransaction: {
      findUniqueOrThrow: vi.fn(async () => ({ ...stored, id: 1n, initiatingSession: session })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    externalIdentity: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => null) },
    socialOnboardingContinuation: { updateMany: vi.fn(async () => ({ count: 0 })), create: continuationCreate },
  };
  const prisma = {
    session: { findUnique: vi.fn(async () => session) },
    socialOnboardingContinuation: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    socialAuthorizationTransaction: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { stored = { ...data, usedAt: null }; }),
      findUnique: vi.fn(async () => ({ ...stored, id: 1n })),
    },
    $transaction: vi.fn(async (work: (client: unknown) => unknown) => work(tx)),
  };
  const google = {
    authorizationUrl: () => new URL('https://accounts.google.com/o/oauth2/v2/auth'),
    exchange: vi.fn(async () => newcomer),
  };
  const service = new SocialAuthService(prisma as never, {
    transactionSecret: 'unit-social-closed-registration-secret-123',
    transactionTtlMinutes: 10,
    sessionTtlHours: 12,
    providers: { GOOGLE: google as never },
    ...(onboarding ? { onboarding: { continuationTtlMinutes: 10, provisioning: {} as never, owners: {} as never } } : {}),
  }, undefined, () => now);
  const started = await service.start({ provider: 'GOOGLE', purpose: 'SIGN_IN', sid, csrfToken, consent: false });
  const result = await service.callback({
    provider: 'GOOGLE', state: 'any-state', browserBinding: started.browserBinding,
    callback: new URL('https://callback.invalid/?code=c&state=any-state'),
  });
  return { result, continuationCreate };
}

describe('Google sign-in while self-registration is closed', () => {
  it('answers registration_closed and opens no company onboarding', async () => {
    const { result, continuationCreate } = await signInWith(false);
    expect(result.kind).toBe('registration_closed');
    expect(continuationCreate).not.toHaveBeenCalled();
  });

  it('still offers onboarding when self-registration is open', async () => {
    const { result, continuationCreate } = await signInWith(true);
    expect(result.kind).toBe('onboarding_required');
    expect(continuationCreate).toHaveBeenCalledOnce();
  });
});
