import type { AuthStore, ClientMetadata, PasswordVerifier, StoredSession } from './auth-store.js';
import type { CompanyCapabilityPort } from '../platform-subscriptions/company-capability-service.js';
import type { LoginSecondFactorPort, SecondFactorUser } from './second-factor-port.js';
import {
  AUTHENTICATED_CSRF_TTL_MS,
  authenticatedCsrfSigningKey,
  authenticatedCsrfTokenMatches,
  createAuthenticatedCsrfToken,
  createOpaqueToken,
  hashToken,
  tokenMatches,
} from './session-tokens.js';

// A fixed, valid Argon2id hash keeps unknown and social-only accounts on the
// same expensive verification path as password accounts without introducing a
// usable credential.
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,p=4,t=3$MDEyMzQ1Njc4OWFiY2RlZg$gLpnTAbsSMkKR/Zs3x82Wsr3k5ntmvImI0rlwrCNjDk';

export class AuthError extends Error {
  constructor(public readonly reason: 'UNAUTHENTICATED' | 'INVALID_CSRF' | 'INVALID_CREDENTIALS' | 'ACCOUNT_LOCKED' | 'FORBIDDEN'
    | 'MFA_REQUIRED' | 'INVALID_MFA_CODE' | 'MFA_UNAVAILABLE') {
    super(reason);
  }
}

type AuthOptions = {
  preAuthTtlMinutes: number;
  sessionTtlHours: number;
  companyCapabilities: CompanyCapabilityPort;
  /** ADR-073: when present, users with a confirmed second factor must pass it. */
  secondFactor?: LoginSecondFactorPort | undefined;
};

/** HTTP status for an AuthError, shared by the auth router and the app-wide handler. */
export function authErrorStatus(reason: AuthError['reason']) {
  if (reason === 'MFA_UNAVAILABLE') return 503;
  if (reason === 'FORBIDDEN' || reason === 'INVALID_CSRF') return 403;
  return 401;
}

export class AuthService {
  constructor(
    private readonly store: AuthStore,
    private readonly passwords: PasswordVerifier,
    private readonly options: AuthOptions,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async issueCsrf() {
    const sid = createOpaqueToken();
    const csrfToken = createOpaqueToken();
    const expiresAt = new Date(this.now().getTime() + this.options.preAuthTtlMinutes * 60_000);
    await this.store.createPreAuth({ tokenHash: hashToken(sid), csrfHash: hashToken(csrfToken), expiresAt });
    return { sid, csrfToken, expiresAt };
  }

  async issueAuthenticatedCsrf(input: { sid?: string | undefined }) {
    if (!input.sid) throw new AuthError('UNAUTHENTICATED');
    const session = await this.requireAuthenticated(input.sid);
    const now = this.now();
    const expiresAt = new Date(Math.min(session.expiresAt.getTime(), now.getTime() + AUTHENTICATED_CSRF_TTL_MS));
    return {
      csrfToken: createAuthenticatedCsrfToken({ sessionId: session.id, expiresAt, sessionSigningKey: authenticatedCsrfSigningKey(input.sid) }),
      expiresAt,
    };
  }

  async login(input: { sid?: string | undefined; csrfToken?: string | undefined; email: string; password: string; metadata?: ClientMetadata }) {
    const session = await this.requireSession(input.sid, input.csrfToken, 'PRE_AUTH');
    const emailNormalized = input.email.trim().toLocaleLowerCase('en-US');
    const user = await this.store.findUser(emailNormalized);
    const validPassword = await this.passwords.verify(user?.passwordHash ?? DUMMY_PASSWORD_HASH, input.password);
    const now = this.now();

    if (!user || !user.isActive || !validPassword) {
      if (user?.isActive && user.passwordHash) await this.store.recordFailedLogin(user.id, now, input.metadata);
      else if (user && !user.isActive) await this.store.recordDisabledLogin(user.id, now, input.metadata);
      throw new AuthError('INVALID_CREDENTIALS');
    }
    if (user.lockedUntil && user.lockedUntil > now) {
      await this.store.recordLockedLogin(user.id, now, input.metadata);
      throw new AuthError('ACCOUNT_LOCKED');
    }

    if (this.options.secondFactor && await this.options.secondFactor.requiresSecondFactor(user.id)) {
      // The password was right, but the session stays PRE_AUTH until the
      // second step. The browser keeps the same SID and CSRF token for it.
      await this.options.secondFactor.beginChallenge({ sessionId: session.id, userId: user.id });
      throw new AuthError('MFA_REQUIRED');
    }
    return this.completeLogin(session.id, user, now, input.metadata);
  }

  /** ADR-073: second step of a login (password or provider) that is waiting for a code. */
  async loginSecondFactor(input: { sid?: string | undefined; csrfToken?: string | undefined; code: string; metadata?: ClientMetadata }) {
    const session = await this.requireSession(input.sid, input.csrfToken, 'PRE_AUTH');
    if (!this.options.secondFactor) throw new AuthError('UNAUTHENTICATED');
    const result = await this.options.secondFactor.verifyChallenge({ sessionId: session.id, code: input.code, metadata: input.metadata });
    const now = this.now();
    if (result.status === 'NO_CHALLENGE') throw new AuthError('UNAUTHENTICATED');
    if (result.status === 'UNAVAILABLE') throw new AuthError('MFA_UNAVAILABLE');
    if (result.status === 'INVALID' || result.status === 'EXHAUSTED') {
      // Wrong codes count toward the same account lockout as wrong passwords.
      await this.store.recordFailedLogin(result.userId, now, input.metadata);
      throw new AuthError(result.status === 'EXHAUSTED' ? 'UNAUTHENTICATED' : 'INVALID_MFA_CODE');
    }
    const user = result.user;
    if (!user.isActive) {
      await this.store.recordDisabledLogin(user.id, now, input.metadata);
      throw new AuthError('INVALID_CREDENTIALS');
    }
    if (user.lockedUntil && user.lockedUntil > now) {
      await this.store.recordLockedLogin(user.id, now, input.metadata);
      throw new AuthError('ACCOUNT_LOCKED');
    }
    return this.completeLogin(session.id, user, now, input.metadata);
  }

  private async completeLogin(oldSessionId: bigint, user: Pick<SecondFactorUser, 'id' | 'displayName'>, now: Date, metadata?: ClientMetadata) {
    const sid = createOpaqueToken();
    const csrfToken = createOpaqueToken();
    const expiresAt = new Date(now.getTime() + this.options.sessionTtlHours * 3_600_000);
    await this.store.rotateToAuthenticated({
      oldSessionId,
      userId: user.id,
      tokenHash: hashToken(sid),
      csrfHash: hashToken(csrfToken),
      authenticatedAt: now,
      expiresAt,
      metadata,
    });
    return { sid, csrfToken, expiresAt, user: { id: user.id.toString(), displayName: user.displayName } };
  }

  async validatePreAuth(input: { sid?: string | undefined; csrfToken?: string | undefined }) {
    await this.requireSession(input.sid, input.csrfToken, 'PRE_AUTH');
  }

  async companies(input: { sid?: string | undefined }) {
    const session = await this.requireAuthenticated(input.sid);
    return this.store.listCompanies(session.userId!);
  }

  async me(input: { sid?: string | undefined }) {
    const session = await this.requireAuthenticated(input.sid);
    const snapshot = await this.store.readAuthorizationSnapshot({
      userId: session.userId!,
      companyId: session.selectedCompanyId,
    });
    if (!snapshot) {
      throw new AuthError(session.selectedCompanyId ? 'FORBIDDEN' : 'UNAUTHENTICATED');
    }
    if (!snapshot.selectedCompany) return { ...snapshot, modules: [], permissions: [] };
    const capabilities = await this.options.companyCapabilities.resolve(
      snapshot.selectedCompany.id,
      snapshot.permissions,
    );
    return { ...snapshot, modules: capabilities.moduleCodes, permissions: capabilities.permissions };
  }

  async selectCompany(input: { sid?: string | undefined; csrfToken?: string | undefined; companyId: bigint; metadata?: ClientMetadata }) {
    const session = await this.requireSession(input.sid, input.csrfToken, 'AUTHENTICATED');
    if (input.companyId <= 0n) throw new AuthError('FORBIDDEN');
    const selected = await this.store.selectCompany({ sessionId: session.id, userId: session.userId!, companyId: input.companyId, metadata: input.metadata });
    if (!selected) throw new AuthError('FORBIDDEN');
  }

  async logout(input: { sid?: string | undefined; csrfToken?: string | undefined; metadata?: ClientMetadata }) {
    const session = await this.requireSession(input.sid, input.csrfToken, 'AUTHENTICATED');
    await this.store.revokeCurrentSession(session.id, input.metadata);
  }

  async sessions(input: { sid?: string | undefined; page: number; pageSize: number }) {
    const session = await this.requireAuthenticated(input.sid);
    await this.requirePermission(session, 'auth.sessions.view');
    const result = await this.store.listUserSessions({ userId: session.userId!, skip: (input.page - 1) * input.pageSize, take: input.pageSize });
    return { ...result, currentSessionId: session.id };
  }

  async revokeSession(input: { sid?: string | undefined; csrfToken?: string | undefined; sessionId: string; metadata?: ClientMetadata }) {
    const session = await this.requireSession(input.sid, input.csrfToken, 'AUTHENTICATED');
    await this.requirePermission(session, 'auth.sessions.revoke');
    if (!/^[1-9][0-9]*$/.test(input.sessionId)) throw new AuthError('FORBIDDEN');
    await this.store.revokeUserSession({ userId: session.userId!, sessionId: BigInt(input.sessionId), actorSessionId: session.id, metadata: input.metadata });
  }

  async authorize(input: { sid?: string | undefined; csrfToken?: string | undefined; permission: string; requireCsrf: boolean }) {
    const session = input.requireCsrf
      ? await this.requireSession(input.sid, input.csrfToken, 'AUTHENTICATED')
      : await this.requireAuthenticated(input.sid);
    await this.requirePermission(session, input.permission);
    const entitled = await this.options.companyCapabilities.allows(session.selectedCompanyId!, input.permission);
    if (!entitled) throw new AuthError('FORBIDDEN');
    return { sessionId: session.id, userId: session.userId!, companyId: session.selectedCompanyId! };
  }

  async authenticate(input: { sid?: string | undefined; csrfToken?: string | undefined; requireCsrf?: boolean | undefined }) {
    const session = input.requireCsrf
      ? await this.requireSession(input.sid, input.csrfToken, 'AUTHENTICATED')
      : await this.requireAuthenticated(input.sid);
    return { sessionId: session.id, userId: session.userId!, companyId: session.selectedCompanyId };
  }

  private async requirePermission(session: StoredSession, code: string) {
    if (!session.selectedCompanyId) throw new AuthError('FORBIDDEN');
    const allowed = await this.store.hasPermission({ userId: session.userId!, companyId: session.selectedCompanyId, code });
    if (!allowed) throw new AuthError('FORBIDDEN');
  }

  private async requireAuthenticated(sid?: string) {
    if (!sid) throw new AuthError('UNAUTHENTICATED');
    const session = await this.store.findSession(hashToken(sid));
    if (!session || session.state !== 'AUTHENTICATED' || !session.userId || session.revokedAt || session.expiresAt <= this.now()) {
      throw new AuthError('UNAUTHENTICATED');
    }
    return session;
  }

  private async requireSession(sid: string | undefined, csrfToken: string | undefined, state: 'PRE_AUTH' | 'AUTHENTICATED') {
    if (!sid) throw new AuthError('UNAUTHENTICATED');
    const session = await this.store.findSession(hashToken(sid));
    if (!session || session.state !== state || session.revokedAt || session.expiresAt <= this.now()) throw new AuthError('UNAUTHENTICATED');
    const validCsrf = csrfToken && (tokenMatches(csrfToken, session.csrfHash)
      || state === 'AUTHENTICATED' && authenticatedCsrfTokenMatches(csrfToken, {
        sessionId: session.id,
        sessionExpiresAt: session.expiresAt,
        sessionSigningKey: authenticatedCsrfSigningKey(sid),
        now: this.now(),
      }));
    if (!validCsrf) throw new AuthError('INVALID_CSRF');
    return session;
  }
}
