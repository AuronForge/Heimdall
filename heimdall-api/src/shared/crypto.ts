import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const PAT_ENV_PREFIX = 'hmd_live_';

export interface GeneratedPat {
  plainToken: string;
  tokenPrefix: string;
  tokenHash: string;
}

export function generateScopedPat(): GeneratedPat {
  const prefixBytes = randomBytes(4).toString('hex'); // 8 hex chars
  const secretBytes = randomBytes(24).toString('base64url');
  const tokenPrefix = `${PAT_ENV_PREFIX}${prefixBytes}`;
  const plainToken = `${tokenPrefix}_${secretBytes}`;
  const tokenHash = hashToken(plainToken);

  return { plainToken, tokenPrefix, tokenHash };
}

export function extractPatPrefix(plainToken: string): string | null {
  if (!plainToken.startsWith(PAT_ENV_PREFIX)) {
    return null;
  }
  const idx = plainToken.indexOf('_', PAT_ENV_PREFIX.length);
  if (idx <= PAT_ENV_PREFIX.length) {
    return null;
  }
  return plainToken.slice(0, idx);
}

export function hashToken(plainToken: string): string {
  return createHash('sha256').update(plainToken, 'utf8').digest('hex');
}

export function verifyTokenHash(plainToken: string, expectedHashHex: string): boolean {
  const computed = Buffer.from(hashToken(plainToken), 'hex');
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (computed.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(computed, expected);
}
