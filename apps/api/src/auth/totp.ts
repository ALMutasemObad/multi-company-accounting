import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// ADR-073: RFC 6238 TOTP with the parameters every common authenticator app
// accepts by default (SHA-1, 6 digits, 30-second steps). Implemented with
// node:crypto so the second factor adds no runtime dependency.
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** Steps accepted on either side of now, for phone clock drift. */
export const TOTP_DRIFT_STEPS = 1;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string) {
  const clean = input.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const character of clean) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpSecret() {
  // 160 bits, the RFC 4226 recommended key length for HMAC-SHA1.
  return randomBytes(20);
}

export function totpStep(now: Date) {
  return Math.floor(now.getTime() / 1000 / TOTP_PERIOD_SECONDS);
}

export function totpCode(secret: Uint8Array, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function normalizeTotpCode(code: string) {
  const digits = code.replace(/[\s-]/g, '');
  return /^[0-9]{6}$/.test(digits) ? digits : null;
}

/**
 * Returns the matching step, or null. A step at or before lastUsedStep is
 * never accepted, so a code (or an older one) cannot be replayed.
 */
export function matchTotpStep(secret: Uint8Array, code: string, now: Date, lastUsedStep: bigint | null) {
  const normalized = normalizeTotpCode(code);
  if (!normalized) return null;
  const current = totpStep(now);
  const expected = Buffer.from(normalized);
  let matched: number | null = null;
  for (let delta = -TOTP_DRIFT_STEPS; delta <= TOTP_DRIFT_STEPS; delta += 1) {
    const step = current + delta;
    // Compare every candidate so timing does not reveal which window matched.
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), expected) && matched === null) matched = step;
  }
  if (matched === null) return null;
  if (lastUsedStep !== null && BigInt(matched) <= lastUsedStep) return null;
  return matched;
}

export function otpauthUri(input: { issuer: string; account: string; secret: Uint8Array }) {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const query = new URLSearchParams({
    secret: base32Encode(input.secret),
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

/** AES-256-GCM sealing for the TOTP shared secret (iv 12 | tag 16 | body). */
export class TotpSecretVault {
  private readonly key: Buffer;

  constructor(keyMaterial: string) {
    this.key = createHash('sha256').update(`mcap-mfa-totp-v1:${keyMaterial}`).digest();
  }

  seal(secret: Uint8Array, userId: bigint) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    // Binding the ciphertext to its user stops a copied row from working for
    // another account.
    cipher.setAAD(Buffer.from(`user:${userId.toString()}`));
    const body = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  open(sealed: Uint8Array, userId: bigint) {
    const bytes = Buffer.from(sealed);
    if (bytes.length < 29) throw new Error('Sealed TOTP secret is too short');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`user:${userId.toString()}`));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  }
}

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Ten-character recovery code shown as xxxxx-xxxxx (about 49 bits each). */
export function generateRecoveryCode() {
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % RECOVERY_ALPHABET.length);
  let code = '';
  while (code.length < 10) {
    for (const byte of randomBytes(16)) {
      if (byte < limit && code.length < 10) code += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    }
  }
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

export function normalizeRecoveryCode(code: string) {
  const clean = code.replace(/[\s-]/g, '').toLowerCase();
  return /^[a-z0-9]{10}$/.test(clean) ? clean : null;
}

export function hashRecoveryCode(normalized: string) {
  return createHash('sha256').update(`mcap-mfa-recovery-v1:${normalized}`).digest();
}
