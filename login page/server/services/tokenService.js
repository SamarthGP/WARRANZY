import crypto from 'node:crypto';

// Map<jti, expEpochSeconds> with automatic pruning of expired single-use tokens
const consumedResetJtis = new Map();

function pruneConsumedJtis(nowSec = Math.floor(Date.now() / 1000)) {
  for (const [jti, exp] of consumedResetJtis.entries()) {
    if (nowSec > exp) {
      consumedResetJtis.delete(jti);
    }
  }
}

function toBase64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function fromBase64Url(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLength), 'base64').toString('utf8');
}

/**
 * Create a short-lived HMAC-SHA256 signed verification or session token.
 */
export function signVerificationToken(
  { sub, tokenType, purpose },
  { hmacSecret, ttlSeconds }
) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    jti: crypto.randomUUID(),
    sub,
    tokenType,
    purpose,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };

  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signature = toBase64Url(
    crypto.createHmac('sha256', hmacSecret).update(encodedPayload).digest()
  );

  return {
    token: `${encodedPayload}.${signature}`,
    expiresIn: ttlSeconds,
    tokenType,
  };
}

/**
 * Verify signature, expiration, and expected tokenType using timing-safe comparison.
 */
export function verifySignedToken(token, { hmacSecret, expectedType, consumeOnce = false }) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'Invalid verification token.' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Malformed verification token.' };
  }

  const [encodedPayload, providedSig] = parts;
  const expectedSig = toBase64Url(
    crypto.createHmac('sha256', hmacSecret).update(encodedPayload).digest()
  );

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'Invalid verification token signature.' };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(encodedPayload));
  } catch {
    return { valid: false, reason: 'Corrupted verification token.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || nowSec > payload.exp) {
    return { valid: false, reason: 'Verification token has expired.' };
  }

  if (expectedType && payload.tokenType !== expectedType) {
    return { valid: false, reason: 'Token type mismatch.' };
  }

  if (consumeOnce) {
    pruneConsumedJtis(nowSec);
    if (!payload.jti || consumedResetJtis.has(payload.jti)) {
      return { valid: false, reason: 'Verification token has already been used.' };
    }
    consumedResetJtis.set(payload.jti, payload.exp);
  }

  return { valid: true, payload };
}
