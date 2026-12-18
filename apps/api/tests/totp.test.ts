import { describe, expect, it } from 'vitest';
import {
  TotpSecretVault,
  base32Decode,
  base32Encode,
  generateRecoveryCode,
  matchTotpStep,
  normalizeRecoveryCode,
  otpauthUri,
  totpCode,
  totpStep,
} from '../src/auth/totp.js';

// RFC 6238 appendix B uses the ASCII secret "12345678901234567890" for SHA-1.
const rfcSecret = Buffer.from('12345678901234567890', 'ascii');

describe('ADR-073 TOTP primitives', () => {
  it('matches the RFC 6238 SHA-1 test vectors (last six digits)', () => {
    const vectors: Array<[number, string]> = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [seconds, expected] of vectors) {
      expect(totpCode(rfcSecret, totpStep(new Date(seconds * 1000)))).toBe(expected);
    }
  });

  it('round-trips base32 and builds an authenticator URI', () => {
    expect(base32Encode(rfcSecret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).toEqual(rfcSecret);
    const uri = otpauthUri({ issuer: 'MCAP Finance', account: 'user@example.test', secret: rfcSecret });
    expect(uri).toBe('otpauth://totp/MCAP%20Finance:user%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=MCAP+Finance&algorithm=SHA1&digits=6&period=30');
  });

  it('accepts one step of drift and never a step at or before the last used one', () => {
    const now = new Date(1111111109 * 1000);
    const step = totpStep(now);
    expect(matchTotpStep(rfcSecret, totpCode(rfcSecret, step - 1), now, null)).toBe(step - 1);
    expect(matchTotpStep(rfcSecret, totpCode(rfcSecret, step + 1), now, null)).toBe(step + 1);
    expect(matchTotpStep(rfcSecret, totpCode(rfcSecret, step - 2), now, null)).toBeNull();
    expect(matchTotpStep(rfcSecret, totpCode(rfcSecret, step), now, BigInt(step))).toBeNull();
    expect(matchTotpStep(rfcSecret, totpCode(rfcSecret, step - 1), now, BigInt(step - 1))).toBeNull();
    expect(matchTotpStep(rfcSecret, ` ${totpCode(rfcSecret, step).slice(0, 3)} ${totpCode(rfcSecret, step).slice(3)} `, now, null)).toBe(step);
    expect(matchTotpStep(rfcSecret, 'abcdef', now, null)).toBeNull();
  });

  it('seals secrets per user so a copied ciphertext does not open for another account', () => {
    const vault = new TotpSecretVault('unit-test-key-material-that-is-long-enough');
    const sealed = vault.seal(rfcSecret, 7n);
    expect(Buffer.from(sealed).includes(rfcSecret)).toBe(false);
    expect(vault.open(sealed, 7n)).toEqual(rfcSecret);
    expect(() => vault.open(sealed, 8n)).toThrow();
    expect(() => new TotpSecretVault('another-key-material-that-is-long-enough').open(sealed, 7n)).toThrow();
  });

  it('issues readable recovery codes with no ambiguous characters', () => {
    const codes = new Set(Array.from({ length: 200 }, generateRecoveryCode));
    expect(codes.size).toBe(200);
    for (const code of codes) {
      expect(code).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
      expect(normalizeRecoveryCode(code.toUpperCase())).toBe(code.replace('-', ''));
    }
  });
});
