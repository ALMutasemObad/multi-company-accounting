import { hash, verify } from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/auth/auth-service.js';
import { MfaService } from '../src/auth/mfa-service.js';
import { PrismaAuthStore } from '../src/auth/prisma-auth-store.js';
import { createOpaqueToken, hashToken } from '../src/auth/session-tokens.js';
import { TotpSecretVault, base32Decode, totpCode, totpStep } from '../src/auth/totp.js';
import { createDatabase } from '../src/database.js';
import type { SocialOidcProvider } from '../src/social-auth/oidc-provider-adapter.js';
import { SocialAuthService } from '../src/social-auth/social-auth-service.js';
import { testAuthOptions } from './helpers/test-auth-options.js';

const enabled = process.env.RUN_DB_TESTS === 'true';
const databaseUrl = process.env.DATABASE_URL ?? '';
const prisma = enabled ? createDatabase(databaseUrl) : null;
const email = 'two-factor.integration@mcap.local';
const password = 'Two-factor-password-2026!';
const keyMaterial = 'two-factor-integration-key-material-0123456789';
const socialSubject = 'two-factor-social-subject';

describe.runIf(enabled)('ADR-073 two-step sign-in on a real database', () => {
  let userId = 0n;
  let clock = new Date();
  const now = () => clock;
  const advance = (seconds: number) => { clock = new Date(clock.getTime() + seconds * 1000); };

  const mfaService = (vault: TotpSecretVault | null = new TotpSecretVault(keyMaterial)) =>
    new MfaService(prisma!, { vault, issuer: 'MCAP Test' }, undefined, now);
  const authService = (mfa: MfaService) =>
    new AuthService(new PrismaAuthStore(prisma!), { verify }, { ...testAuthOptions(prisma!), secondFactor: mfa }, now);
  const appWith = (mfa: MfaService) => createApp({
    NODE_ENV: 'test', PORT: 3000, DATABASE_URL: databaseUrl, WEB_ORIGIN: 'http://localhost:5173',
    SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12,
  }, { auth: authService(mfa), mfa });

  async function cleanUser(id: bigint) {
    await prisma!.securityEvent.deleteMany({ where: { userId: id } });
    await prisma!.session.deleteMany({ where: { OR: [{ userId: id }, { mfaPendingUserId: id }] } });
    await prisma!.userMfaRecoveryCode.deleteMany({ where: { userId: id } });
    await prisma!.userTotpCredential.deleteMany({ where: { userId: id } });
    await prisma!.externalIdentity.deleteMany({ where: { userId: id } });
    await prisma!.userCompanyRole.deleteMany({ where: { userId: id } });
    await prisma!.userCompany.deleteMany({ where: { userId: id } });
  }

  async function currentCode(offsetSteps = 0) {
    const credential = await prisma!.userTotpCredential.findUniqueOrThrow({ where: { userId } });
    const secret = new TotpSecretVault(keyMaterial).open(credential.secretCiphertext, userId);
    return totpCode(secret, totpStep(clock) + offsetSteps);
  }

  async function passwordLogin(agent: ReturnType<typeof request.agent>) {
    const csrf = await agent.get('/api/v1/auth/csrf').expect(200);
    const response = await agent.post('/api/v1/auth/login').set('X-CSRF-Token', csrf.body.csrfToken).send({ email, password });
    return { csrf: csrf.body.csrfToken as string, response };
  }

  async function enroll(agent: ReturnType<typeof request.agent>, csrfToken: string) {
    const setup = await agent.post('/api/v1/auth/mfa/totp/setup').set('X-CSRF-Token', csrfToken).expect(200);
    advance(30);
    const confirmed = await agent.post('/api/v1/auth/mfa/totp/confirm').set('X-CSRF-Token', csrfToken).send({ code: totpCode(base32Decode(setup.body.secret), totpStep(clock)) }).expect(200);
    return { setup: setup.body as { secret: string; otpauthUri: string }, recoveryCodes: confirmed.body.recoveryCodes as string[] };
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: 'admin@mcap.local' } });
    const companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    const existing = await prisma!.user.findUnique({ where: { emailNormalized: email } });
    if (existing) {
      await cleanUser(existing.id);
      await prisma!.user.delete({ where: { id: existing.id } });
    }
    const user = await prisma!.user.create({ data: { emailNormalized: email, passwordHash: await hash(password), displayName: 'مستخدم التحقق بخطوتين' } });
    userId = user.id;
    await prisma!.userCompany.create({ data: { userId, companyId } });
  });

  beforeEach(async () => {
    clock = new Date();
    await prisma!.securityEvent.deleteMany({ where: { userId } });
    await prisma!.session.deleteMany({ where: { OR: [{ userId }, { mfaPendingUserId: userId }] } });
    await prisma!.userMfaRecoveryCode.deleteMany({ where: { userId } });
    await prisma!.userTotpCredential.deleteMany({ where: { userId } });
    await prisma!.externalIdentity.deleteMany({ where: { subject: socialSubject } });
    await prisma!.socialAuthorizationTransaction.deleteMany({});
    await prisma!.user.update({ where: { id: userId }, data: { failedLoginAttempts: 0, lockedUntil: null } });
  });

  afterAll(async () => {
    if (userId) {
      await cleanUser(userId);
      await prisma!.user.deleteMany({ where: { id: userId } });
    }
    await prisma!.$disconnect();
  });

  it('enrolls with a proven code, then holds the password login until a fresh code', async () => {
    const app = appWith(mfaService());
    const agent = request.agent(app);
    const first = await passwordLogin(agent);
    expect(first.response.status).toBe(200);
    const csrfToken = first.response.body.csrfToken as string;

    expect((await agent.get('/api/v1/auth/mfa').expect(200)).body).toEqual({ available: true, enabled: false, pendingSetup: false, recoveryCodesRemaining: 0 });
    const setup = await agent.post('/api/v1/auth/mfa/totp/setup').set('X-CSRF-Token', csrfToken).expect(200);
    expect(setup.headers['cache-control']).toBe('no-store');
    expect(setup.body.otpauthUri).toContain(`secret=${setup.body.secret}`);
    const stored = await prisma!.userTotpCredential.findUniqueOrThrow({ where: { userId } });
    expect(Buffer.from(stored.secretCiphertext).includes(base32Decode(setup.body.secret))).toBe(false);
    await agent.post('/api/v1/auth/mfa/totp/setup').expect(403);

    const wrong = await agent.post('/api/v1/auth/mfa/totp/confirm').set('X-CSRF-Token', csrfToken).send({ code: '000000' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('INVALID_MFA_CODE');
    const confirmed = await agent.post('/api/v1/auth/mfa/totp/confirm').set('X-CSRF-Token', csrfToken)
      .send({ code: totpCode(base32Decode(setup.body.secret), totpStep(clock)) }).expect(200);
    expect(confirmed.body.recoveryCodes).toHaveLength(10);
    expect((await agent.get('/api/v1/auth/mfa').expect(200)).body).toEqual({ available: true, enabled: true, pendingSetup: false, recoveryCodesRemaining: 10 });
    await agent.post('/api/v1/auth/mfa/totp/setup').set('X-CSRF-Token', csrfToken).expect(409);
    expect(await prisma!.securityEvent.count({ where: { userId, eventType: 'MFA_ENABLED' } })).toBeGreaterThan(0);

    const browser = request.agent(app);
    const second = await passwordLogin(browser);
    expect(second.response.status).toBe(401);
    expect(second.response.body.code).toBe('MFA_REQUIRED');
    expect(second.response.headers['set-cookie']).toBeUndefined();
    await browser.get('/api/v1/auth/me').expect(401);

    // The code used for enrollment is already spent for this step.
    const replay = await browser.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', second.csrf).send({ code: await currentCode() });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('INVALID_MFA_CODE');
    advance(30);
    await browser.post('/api/v1/auth/login/mfa').send({ code: await currentCode() }).expect(403);
    const done = await browser.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', second.csrf).send({ code: await currentCode() }).expect(200);
    expect(done.body.user.displayName).toBe('مستخدم التحقق بخطوتين');
    expect(done.headers['set-cookie']?.[0]).toMatch(/^sid=/);
    await browser.get('/api/v1/auth/me').expect(200);
    // The pending PRE_AUTH session is gone once the login completes.
    expect(await prisma!.session.count({ where: { mfaPendingUserId: userId } })).toBe(0);
    await browser.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', second.csrf).send({ code: await currentCode(1) }).expect(401);
  });

  it('accepts each recovery code once and counts wrong codes toward the account lockout', async () => {
    const app = appWith(mfaService());
    const owner = request.agent(app);
    const first = await passwordLogin(owner);
    const { recoveryCodes } = await enroll(owner, first.response.body.csrfToken);

    const browser = request.agent(app);
    const login = await passwordLogin(browser);
    expect(login.response.body.code).toBe('MFA_REQUIRED');
    await browser.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', login.csrf).send({ code: recoveryCodes[0]!.toUpperCase() }).expect(200);
    expect(await prisma!.securityEvent.count({ where: { userId, eventType: 'MFA_RECOVERY_CODE_USED' } })).toBeGreaterThan(0);

    const reuse = request.agent(app);
    const again = await passwordLogin(reuse);
    const reused = await reuse.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', again.csrf).send({ code: recoveryCodes[0]! });
    expect(reused.body.code).toBe('INVALID_MFA_CODE');
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      const response = await reuse.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', again.csrf).send({ code: '123456' });
      expect(response.body.code).toBe('INVALID_MFA_CODE');
    }
    const fifth = await reuse.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', again.csrf).send({ code: '123456' });
    expect(fifth.status).toBe(401);
    expect(fifth.body.code).toBe('UNAUTHENTICATED');
    const user = await prisma!.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.lockedUntil?.getTime()).toBeGreaterThan(clock.getTime());
    // The burned challenge cannot be used even with a valid code.
    advance(30);
    await reuse.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', again.csrf).send({ code: await currentCode() }).expect(401);
    expect(await prisma!.session.count({ where: { mfaPendingUserId: userId, revokedAt: null } })).toBe(0);
  });

  it('disables only with a valid code, after which the password alone signs in again', async () => {
    const app = appWith(mfaService());
    const owner = request.agent(app);
    const first = await passwordLogin(owner);
    const csrfToken = first.response.body.csrfToken as string;
    const { recoveryCodes } = await enroll(owner, csrfToken);

    advance(30);
    const regenerated = await owner.post('/api/v1/auth/mfa/recovery-codes').set('X-CSRF-Token', csrfToken).send({ code: await currentCode() }).expect(200);
    expect(regenerated.body.recoveryCodes).toHaveLength(10);
    expect(regenerated.body.recoveryCodes).not.toContain(recoveryCodes[1]);
    // Regenerating needs the authenticator itself, not a recovery code.
    await owner.post('/api/v1/auth/mfa/recovery-codes').set('X-CSRF-Token', csrfToken).send({ code: regenerated.body.recoveryCodes[0] }).expect(422);

    await owner.post('/api/v1/auth/mfa/totp/disable').set('X-CSRF-Token', csrfToken).send({ code: '111111' }).expect(422);
    await owner.post('/api/v1/auth/mfa/totp/disable').set('X-CSRF-Token', csrfToken).send({ code: recoveryCodes[1]! }).expect(422);
    await owner.post('/api/v1/auth/mfa/totp/disable').set('X-CSRF-Token', csrfToken).send({ code: regenerated.body.recoveryCodes[1] }).expect(204);
    expect(await prisma!.userTotpCredential.count({ where: { userId } })).toBe(0);
    expect(await prisma!.userMfaRecoveryCode.count({ where: { userId } })).toBe(0);
    expect(await prisma!.securityEvent.count({ where: { userId, eventType: 'MFA_DISABLED' } })).toBeGreaterThan(0);
    await owner.post('/api/v1/auth/mfa/totp/disable').set('X-CSRF-Token', csrfToken).send({ code: '111111' }).expect(409);

    const browser = request.agent(app);
    expect((await passwordLogin(browser)).response.status).toBe(200);
  });

  it('fails closed without the encryption key and keeps setup unavailable', async () => {
    const owner = request.agent(appWith(mfaService()));
    const first = await passwordLogin(owner);
    await enroll(owner, first.response.body.csrfToken);

    const keyless = appWith(mfaService(null));
    const fresh = request.agent(keyless);
    const login = await passwordLogin(fresh);
    expect(login.response.body.code).toBe('MFA_REQUIRED');
    advance(30);
    const blocked = await fresh.post('/api/v1/auth/login/mfa').set('X-CSRF-Token', login.csrf).send({ code: await currentCode() });
    expect(blocked.status).toBe(503);
    expect(blocked.body.code).toBe('MFA_UNAVAILABLE');
    await fresh.get('/api/v1/auth/me').expect(401);

    await prisma!.userMfaRecoveryCode.deleteMany({ where: { userId } });
    await prisma!.userTotpCredential.deleteMany({ where: { userId } });
    const plain = request.agent(keyless);
    const signedIn = await passwordLogin(plain);
    expect(signedIn.response.status).toBe(200);
    expect((await plain.get('/api/v1/auth/mfa').expect(200)).body.available).toBe(false);
    const setup = await plain.post('/api/v1/auth/mfa/totp/setup').set('X-CSRF-Token', signedIn.response.body.csrfToken);
    expect(setup.status).toBe(503);
    expect(setup.body.code).toBe('MFA_UNAVAILABLE');
  });

  it('holds a provider sign-in for an enrolled user at the same second step', async () => {
    const mfa = mfaService();
    const owner = request.agent(appWith(mfa));
    const first = await passwordLogin(owner);
    await enroll(owner, first.response.body.csrfToken);
    await prisma!.externalIdentity.create({ data: { userId, provider: 'GOOGLE', issuer: 'https://accounts.google.com', subject: socialSubject } });

    const provider: SocialOidcProvider = {
      authorizationUrl: ({ state }) => `https://issuer.example.test/auth?state=${encodeURIComponent(state)}`,
      exchange: async () => ({ identity: { provider: 'GOOGLE', issuer: 'https://accounts.google.com', subject: socialSubject }, email: null, displayName: 'Provider user' }),
    };
    const social = new SocialAuthService(prisma!, {
      transactionSecret: 'two-factor-social-transaction-secret-123456789',
      transactionTtlMinutes: 10,
      sessionTtlHours: 12,
      secondFactorChallengeTtlMinutes: 10,
      providers: { GOOGLE: provider },
    }, undefined, now);
    const sid = createOpaqueToken();
    const csrf = createOpaqueToken();
    await prisma!.session.create({ data: { tokenHash: hashToken(sid), csrfHash: hashToken(csrf), state: 'PRE_AUTH', expiresAt: new Date(clock.getTime() + 600_000) } });
    const started = await social.start({ provider: 'GOOGLE', purpose: 'SIGN_IN', sid, csrfToken: csrf, consent: false });
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    const result = await social.callback({ provider: 'GOOGLE', state, browserBinding: started.browserBinding, callback: new URL(`https://callback.test/?code=x&state=${state}`) });

    expect(result.kind).toBe('mfa_required');
    if (result.kind !== 'mfa_required') return;
    const pending = await prisma!.session.findUniqueOrThrow({ where: { tokenHash: hashToken(result.sid) } });
    expect(pending).toMatchObject({ state: 'PRE_AUTH', userId: null, mfaPendingUserId: userId });
    // Only the owner's earlier password session is signed in; the provider step created none.
    expect(await prisma!.session.count({ where: { userId, state: 'AUTHENTICATED' } })).toBe(1);

    const auth = authService(mfa);
    advance(30);
    // The browser keeps the CSRF token it held before going to the provider.
    const signedIn = await auth.loginSecondFactor({ sid: result.sid, csrfToken: csrf, code: await currentCode() });
    expect(signedIn.user.id).toBe(userId.toString());
    expect((await prisma!.session.findUniqueOrThrow({ where: { tokenHash: hashToken(signedIn.sid) } })).state).toBe('AUTHENTICATED');
  });
});
