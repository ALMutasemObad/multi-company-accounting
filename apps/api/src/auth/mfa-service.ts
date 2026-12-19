import type { Prisma, PrismaClient, SecuritySeverity } from '@prisma/client';
import type { SecurityEventAppendPort } from '../platform/security-event-append-port.js';
import { PrismaSecurityEventAppendAdapter } from '../security/prisma-security-event-append-adapter.js';
import type { ClientMetadata } from './auth-store.js';
import type { LoginSecondFactorPort, SecondFactorVerification } from './second-factor-port.js';
import {
  base32Encode,
  generateRecoveryCode,
  generateTotpSecret,
  hashRecoveryCode,
  matchTotpStep,
  normalizeRecoveryCode,
  normalizeTotpCode,
  otpauthUri,
  type TotpSecretVault,
} from './totp.js';

export const RECOVERY_CODE_COUNT = 10;
export const MAX_SECOND_FACTOR_ATTEMPTS = 5;

export type MfaErrorCode =
  | 'MFA_UNAVAILABLE'
  | 'MFA_ALREADY_ENABLED'
  | 'MFA_NOT_ENABLED'
  | 'MFA_SETUP_NOT_STARTED'
  | 'INVALID_MFA_CODE';

export class MfaError extends Error {
  constructor(public readonly code: MfaErrorCode) {
    super(code);
  }
}

type MfaOptions = {
  /** Null when no encryption key is configured: enrollment is unavailable. */
  vault: TotpSecretVault | null;
  issuer: string;
};

type CodeCheck = { kind: 'TOTP'; step: number } | { kind: 'RECOVERY'; id: bigint } | null;

export class MfaService implements LoginSecondFactorPort {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: MfaOptions,
    private readonly security: SecurityEventAppendPort = new PrismaSecurityEventAppendAdapter(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  get available() {
    return this.options.vault !== null;
  }

  async status(userId: bigint) {
    const credential = await this.prisma.userTotpCredential.findUnique({ where: { userId }, select: { confirmedAt: true } });
    const enabled = Boolean(credential?.confirmedAt);
    const recoveryCodesRemaining = enabled
      ? await this.prisma.userMfaRecoveryCode.count({ where: { userId, usedAt: null } })
      : 0;
    return { available: this.available, enabled, pendingSetup: Boolean(credential && !credential.confirmedAt), recoveryCodesRemaining };
  }

  async startSetup(userId: bigint) {
    const vault = this.requireVault();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { emailNormalized: true, totpCredential: { select: { confirmedAt: true } } },
    });
    if (user.totpCredential?.confirmedAt) throw new MfaError('MFA_ALREADY_ENABLED');
    const secret = generateTotpSecret();
    const secretCiphertext = vault.seal(secret, userId);
    // Starting again replaces an unconfirmed secret; a confirmed one is never
    // overwritten (the conditional update below matches nothing).
    await this.prisma.$transaction(async (tx) => {
      const replaced = await tx.userTotpCredential.updateMany({
        where: { userId, confirmedAt: null },
        data: { secretCiphertext, lastUsedStep: null },
      });
      if (replaced.count === 0) {
        const existing = await tx.userTotpCredential.findUnique({ where: { userId }, select: { userId: true } });
        if (existing) throw new MfaError('MFA_ALREADY_ENABLED');
        await tx.userTotpCredential.create({ data: { userId, secretCiphertext } });
      }
    });
    return {
      secret: base32Encode(secret),
      otpauthUri: otpauthUri({ issuer: this.options.issuer, account: user.emailNormalized, secret }),
    };
  }

  async confirmSetup(input: { userId: bigint; code: string; metadata?: ClientMetadata | undefined }) {
    const vault = this.requireVault();
    const now = this.now();
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await this.prisma.$transaction(async (tx) => {
      const credential = await tx.userTotpCredential.findUnique({ where: { userId: input.userId } });
      if (!credential) throw new MfaError('MFA_SETUP_NOT_STARTED');
      if (credential.confirmedAt) throw new MfaError('MFA_ALREADY_ENABLED');
      const step = matchTotpStep(vault.open(credential.secretCiphertext, input.userId), input.code, now, credential.lastUsedStep);
      if (step === null) throw new MfaError('INVALID_MFA_CODE');
      const confirmed = await tx.userTotpCredential.updateMany({
        where: { userId: input.userId, confirmedAt: null },
        data: { confirmedAt: now, lastUsedStep: BigInt(step) },
      });
      if (confirmed.count !== 1) throw new MfaError('MFA_ALREADY_ENABLED');
      await this.replaceRecoveryCodes(tx, input.userId, recoveryCodes);
      await this.recordEvent(tx, { userId: input.userId, eventType: 'MFA_ENABLED', severity: 'INFO', metadata: input.metadata });
    });
    return { recoveryCodes };
  }

  async regenerateRecoveryCodes(input: { userId: bigint; code: string; metadata?: ClientMetadata | undefined }) {
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await this.prisma.$transaction(async (tx) => {
      await this.requireEnabledCode(tx, input.userId, input.code, { allowRecovery: false });
      await this.replaceRecoveryCodes(tx, input.userId, recoveryCodes);
      await this.recordEvent(tx, { userId: input.userId, eventType: 'MFA_RECOVERY_CODES_REGENERATED', severity: 'WARNING', metadata: input.metadata });
    });
    return { recoveryCodes };
  }

  async disable(input: { userId: bigint; code: string; metadata?: ClientMetadata | undefined }) {
    await this.prisma.$transaction(async (tx) => {
      await this.requireEnabledCode(tx, input.userId, input.code, { allowRecovery: true });
      await tx.userMfaRecoveryCode.deleteMany({ where: { userId: input.userId } });
      await tx.userTotpCredential.delete({ where: { userId: input.userId } });
      await this.recordEvent(tx, { userId: input.userId, eventType: 'MFA_DISABLED', severity: 'HIGH', metadata: input.metadata });
    });
  }

  async requiresSecondFactor(userId: bigint) {
    const credential = await this.prisma.userTotpCredential.findUnique({ where: { userId }, select: { confirmedAt: true } });
    return Boolean(credential?.confirmedAt);
  }

  async beginChallenge(input: { sessionId: bigint; userId: bigint }) {
    const updated = await this.prisma.session.updateMany({
      where: { id: input.sessionId, state: 'PRE_AUTH', revokedAt: null },
      data: { mfaPendingUserId: input.userId, mfaFailedAttempts: 0 },
    });
    if (updated.count !== 1) throw new Error('Second-factor challenge requires a live PRE_AUTH session');
  }

  async verifyChallenge(input: { sessionId: bigint; code: string; metadata?: ClientMetadata | undefined }): Promise<SecondFactorVerification> {
    if (!this.options.vault) return { status: 'UNAVAILABLE' };
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: input.sessionId },
        select: { state: true, revokedAt: true, mfaPendingUserId: true, mfaFailedAttempts: true },
      });
      const userId = session?.mfaPendingUserId;
      if (!session || session.state !== 'PRE_AUTH' || session.revokedAt || !userId) return { status: 'NO_CHALLENGE' as const };
      const check = await this.consumeCode(tx, userId, input.code, { allowRecovery: true });
      if (check) {
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, displayName: true, isActive: true, lockedUntil: true } });
        if (check.kind === 'RECOVERY') {
          await this.recordEvent(tx, { userId, sessionId: input.sessionId, eventType: 'MFA_RECOVERY_CODE_USED', severity: 'WARNING', metadata: input.metadata });
        }
        return { status: 'VERIFIED' as const, user };
      }
      const attempts = session.mfaFailedAttempts + 1;
      const exhausted = attempts >= MAX_SECOND_FACTOR_ATTEMPTS;
      // An exhausted challenge burns the half-signed-in session: the next try
      // has to start again from the password (or provider) step.
      await tx.session.update({
        where: { id: input.sessionId },
        data: exhausted
          ? { mfaFailedAttempts: attempts, mfaPendingUserId: null, revokedAt: this.now() }
          : { mfaFailedAttempts: attempts },
      });
      await this.recordEvent(tx, { userId, sessionId: input.sessionId, eventType: 'MFA_FAILED', severity: 'WARNING', metadata: input.metadata, details: { attempts } });
      return exhausted ? { status: 'EXHAUSTED' as const, userId } : { status: 'INVALID' as const, userId };
    });
  }

  private requireVault() {
    if (!this.options.vault) throw new MfaError('MFA_UNAVAILABLE');
    return this.options.vault;
  }

  private async requireEnabledCode(tx: Prisma.TransactionClient, userId: bigint, code: string, options: { allowRecovery: boolean }) {
    this.requireVault();
    const credential = await tx.userTotpCredential.findUnique({ where: { userId }, select: { confirmedAt: true } });
    if (!credential?.confirmedAt) throw new MfaError('MFA_NOT_ENABLED');
    const check = await this.consumeCode(tx, userId, code, options);
    if (!check) throw new MfaError('INVALID_MFA_CODE');
    return check;
  }

  /**
   * Accepts a current authenticator code or (when allowed) an unused recovery
   * code, and consumes it with a conditional update so two concurrent requests
   * cannot both use the same code.
   */
  private async consumeCode(tx: Prisma.TransactionClient, userId: bigint, code: string, options: { allowRecovery: boolean }): Promise<CodeCheck> {
    const vault = this.requireVault();
    const credential = await tx.userTotpCredential.findUnique({ where: { userId } });
    if (!credential?.confirmedAt) return null;
    if (normalizeTotpCode(code)) {
      const step = matchTotpStep(vault.open(credential.secretCiphertext, userId), code, this.now(), credential.lastUsedStep);
      if (step === null) return null;
      const used = await tx.userTotpCredential.updateMany({
        where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: BigInt(step) } }] },
        data: { lastUsedStep: BigInt(step) },
      });
      return used.count === 1 ? { kind: 'TOTP', step } : null;
    }
    if (!options.allowRecovery) return null;
    const normalized = normalizeRecoveryCode(code);
    if (!normalized) return null;
    const row = await tx.userMfaRecoveryCode.findUnique({
      where: { userId_codeHash: { userId, codeHash: hashRecoveryCode(normalized) } },
      select: { id: true, usedAt: true },
    });
    if (!row || row.usedAt) return null;
    const used = await tx.userMfaRecoveryCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: this.now() } });
    return used.count === 1 ? { kind: 'RECOVERY', id: row.id } : null;
  }

  private async replaceRecoveryCodes(tx: Prisma.TransactionClient, userId: bigint, codes: readonly string[]) {
    await tx.userMfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.userMfaRecoveryCode.createMany({
      data: codes.map((code) => ({ userId, codeHash: hashRecoveryCode(normalizeRecoveryCode(code)!) })),
    });
  }

  private async recordEvent(tx: Prisma.TransactionClient, input: {
    userId: bigint;
    sessionId?: bigint | undefined;
    eventType: string;
    severity: SecuritySeverity;
    metadata?: ClientMetadata | undefined;
    details?: Prisma.InputJsonValue | undefined;
  }) {
    const user = await tx.user.findUniqueOrThrow({
      where: { id: input.userId },
      select: { emailNormalized: true, assignments: { where: { isActive: true, company: { isActive: true } }, select: { companyId: true } } },
    });
    if (!user.assignments.length) return;
    await this.security.appendMany(tx, user.assignments.map(({ companyId }) => ({
      companyId,
      userId: input.userId,
      sessionId: input.sessionId ?? null,
      eventType: input.eventType,
      severity: input.severity,
      emailSnapshot: user.emailNormalized,
      ipAddress: input.metadata?.ipAddress ?? null,
      userAgent: input.metadata?.userAgent ?? null,
      ...(input.details !== undefined ? { details: input.details } : {}),
    })));
  }
}
