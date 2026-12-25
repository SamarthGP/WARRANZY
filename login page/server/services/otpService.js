import crypto from 'node:crypto';
import { createMemoryOtpStore } from '../store/otpStore.js';
import { signVerificationToken } from './tokenService.js';

export const ALLOWED_EMAIL_PURPOSES = new Set([
  'login_otp',
  'reset_password',
  'signup_email',
]);

export const ALLOWED_PHONE_PURPOSES = new Set(['signup_phone', 'login_otp']);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return EMAIL_REGEX.test(normalizeEmail(email));
}

export function stripLeadingZeros(digits) {
  return String(digits || '').replace(/\D/g, '').replace(/^0+/, '');
}

export function normalizePhone(countryCode, phone) {
  const code = String(countryCode || '+91').trim();
  const digits = stripLeadingZeros(phone);
  return `${code.startsWith('+') ? code : `+${code}`}${digits}`;
}

export function isValidPhone(countryCode, phone) {
  const digits = stripLeadingZeros(phone);
  if (String(countryCode || '+91').trim() === '+91') {
    return /^[6-9]\d{9}$/.test(digits);
  }
  return digits.length >= 7 && digits.length <= 14;
}

function hashOtp({ salt, purpose, target, code, hmacSecret }) {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${purpose}:${target}:${code}:${hmacSecret}`)
    .digest('hex');
}

function makeStoreKey(purpose, target) {
  return `${purpose}:${target}`;
}

function resolveStore(storeOrMap) {
  if (storeOrMap instanceof Map) {
    return createMemoryOtpStore(storeOrMap);
  }
  if (
    storeOrMap &&
    typeof storeOrMap.get === 'function' &&
    typeof storeOrMap.set === 'function' &&
    typeof storeOrMap.delete === 'function'
  ) {
    return storeOrMap;
  }
  return createMemoryOtpStore();
}

function getTokenConfig(purpose) {
  if (purpose === 'login_otp') {
    return { tokenType: 'session', ttlSeconds: 3600 };
  }
  if (purpose === 'reset_password') {
    return { tokenType: 'password_reset', ttlSeconds: 600 };
  }
  if (purpose === 'signup_phone') {
    return { tokenType: 'phone_verified', ttlSeconds: 900 };
  }
  return { tokenType: 'email_verified', ttlSeconds: 900 };
}

/**
 * Create an isolated OTP service instance backed by a pluggable store
 * (defaults to in-memory store with automatic expiration pruning).
 */
export function createOtpService(storeOrMap) {
  const store = resolveStore(storeOrMap);

  async function issueOtpForTarget({ target, purpose }, config) {
    const key = makeStoreKey(purpose, target);
    const existing = await store.get(key);
    const now = Date.now();

    if (existing && now < existing.resendAvailableAt) {
      const retryAfter = Math.ceil((existing.resendAvailableAt - now) / 1000);
      return {
        ok: false,
        status: 429,
        retryAfter,
        message: `Please wait ${retryAfter}s before requesting a new code.`,
      };
    }

    // Cryptographically random 6-digit code in [100000, 999999]
    const otp = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtp({
      salt,
      purpose,
      target,
      code: otp,
      hmacSecret: config.hmacSecret,
    });

    await store.set(key, {
      target,
      purpose,
      salt,
      otpHash,
      attempts: 0,
      maxAttempts: config.maxAttempts,
      expiresAt: now + config.otpTtlSeconds * 1000,
      resendAvailableAt: now + config.resendCooldownSeconds * 1000,
    });

    return {
      ok: true,
      target,
      purpose,
      otp,
      expiresInSeconds: config.otpTtlSeconds,
      cooldownSeconds: config.resendCooldownSeconds,
    };
  }

  async function verifyOtpForTarget({ target, submittedCode, purpose }, config) {
    const cleanCode = String(submittedCode ?? '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return {
        ok: false,
        status: 400,
        message: 'Enter a valid 6-digit verification code.',
      };
    }

    const key = makeStoreKey(purpose, target);
    const record = await store.get(key);
    const now = Date.now();

    if (!record || now > record.expiresAt) {
      if (record) await store.delete(key);
      return {
        ok: false,
        status: 400,
        message: 'Invalid or expired verification code. Please request a new one.',
      };
    }

    if (record.attempts >= record.maxAttempts) {
      await store.delete(key);
      return {
        ok: false,
        status: 429,
        message: 'Too many failed attempts. Please request a new code.',
      };
    }

    const candidateHash = hashOtp({
      salt: record.salt,
      purpose,
      target,
      code: cleanCode,
      hmacSecret: config.hmacSecret,
    });

    const candidateBuf = Buffer.from(candidateHash, 'hex');
    const expectedBuf = Buffer.from(record.otpHash, 'hex');
    const isMatch =
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf);

    if (!isMatch) {
      const nextAttempts = record.attempts + 1;
      const remainingAttempts = record.maxAttempts - nextAttempts;

      if (remainingAttempts <= 0) {
        await store.delete(key);
        return {
          ok: false,
          status: 429,
          remainingAttempts: 0,
          message: 'Too many failed attempts. Please request a new code.',
        };
      }

      await store.set(key, {
        ...record,
        attempts: nextAttempts,
      });

      return {
        ok: false,
        status: 400,
        remainingAttempts,
        message: `Invalid verification code. ${remainingAttempts} attempt${
          remainingAttempts === 1 ? '' : 's'
        } remaining.`,
      };
    }

    // Invalidate immediately upon successful verification (single-use)
    await store.delete(key);

    const tokenConfig = getTokenConfig(purpose);
    const signed = signVerificationToken(
      {
        sub: target,
        tokenType: tokenConfig.tokenType,
        purpose,
      },
      {
        hmacSecret: config.hmacSecret,
        ttlSeconds: tokenConfig.ttlSeconds,
      }
    );

    return {
      ok: true,
      status: 200,
      target,
      purpose,
      ...signed,
    };
  }

  async function issueEmailOtp({ email, purpose = 'login_otp' }, config) {
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      return {
        ok: false,
        status: 400,
        message: 'Please enter a valid email address.',
      };
    }
    if (!ALLOWED_EMAIL_PURPOSES.has(purpose)) {
      return {
        ok: false,
        status: 400,
        message: 'Invalid verification purpose.',
      };
    }

    const res = await issueOtpForTarget({ target: normalizedEmail, purpose }, config);
    return res.ok ? { ...res, normalizedEmail } : res;
  }

  async function verifyEmailOtp({ email, otp, code, purpose = 'login_otp' }, config) {
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      return {
        ok: false,
        status: 400,
        message: 'Please enter a valid email address.',
      };
    }
    if (!ALLOWED_EMAIL_PURPOSES.has(purpose)) {
      return {
        ok: false,
        status: 400,
        message: 'Invalid verification purpose.',
      };
    }

    const res = await verifyOtpForTarget(
      { target: normalizedEmail, submittedCode: otp ?? code, purpose },
      config
    );
    return res.ok ? { ...res, email: normalizedEmail } : res;
  }

  async function issuePhoneOtp({ countryCode = '+91', phone, purpose = 'signup_phone' }, config) {
    if (!isValidPhone(countryCode, phone)) {
      return {
        ok: false,
        status: 400,
        message: 'Please enter a valid phone number.',
      };
    }
    if (!ALLOWED_PHONE_PURPOSES.has(purpose)) {
      return {
        ok: false,
        status: 400,
        message: 'Invalid phone verification purpose.',
      };
    }

    const normalizedPhone = normalizePhone(countryCode, phone);
    const res = await issueOtpForTarget({ target: normalizedPhone, purpose }, config);
    return res.ok ? { ...res, normalizedPhone } : res;
  }

  async function verifyPhoneOtp(
    { countryCode = '+91', phone, otp, code, purpose = 'signup_phone' },
    config
  ) {
    if (!isValidPhone(countryCode, phone)) {
      return {
        ok: false,
        status: 400,
        message: 'Please enter a valid phone number.',
      };
    }
    if (!ALLOWED_PHONE_PURPOSES.has(purpose)) {
      return {
        ok: false,
        status: 400,
        message: 'Invalid phone verification purpose.',
      };
    }

    const normalizedPhone = normalizePhone(countryCode, phone);
    const res = await verifyOtpForTarget(
      { target: normalizedPhone, submittedCode: otp ?? code, purpose },
      config
    );
    return res.ok ? { ...res, phone: normalizedPhone } : res;
  }

  async function rollbackIssuedOtp({ email, phoneTarget, purpose = 'login_otp' }) {
    const target = phoneTarget || normalizeEmail(email);
    await store.delete(makeStoreKey(purpose, target));
  }

  return {
    issueEmailOtp,
    verifyEmailOtp,
    issuePhoneOtp,
    verifyPhoneOtp,
    rollbackIssuedOtp,
  };
}
