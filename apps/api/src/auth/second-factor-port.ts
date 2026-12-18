import type { ClientMetadata } from './auth-store.js';

export type SecondFactorUser = {
  id: bigint;
  displayName: string;
  isActive: boolean;
  lockedUntil: Date | null;
};

export type SecondFactorVerification =
  | { status: 'VERIFIED'; user: SecondFactorUser }
  | { status: 'INVALID'; userId: bigint }
  | { status: 'EXHAUSTED'; userId: bigint }
  | { status: 'NO_CHALLENGE' }
  | { status: 'UNAVAILABLE' };

/**
 * ADR-073: the login flow's view of the second factor. AuthService owns the
 * session lifecycle; the port only decides whether a user needs a code,
 * remembers the pending challenge on the PRE_AUTH session, and checks codes.
 */
export interface LoginSecondFactorPort {
  requiresSecondFactor(userId: bigint): Promise<boolean>;
  beginChallenge(input: { sessionId: bigint; userId: bigint }): Promise<void>;
  verifyChallenge(input: { sessionId: bigint; code: string; metadata?: ClientMetadata | undefined }): Promise<SecondFactorVerification>;
}
