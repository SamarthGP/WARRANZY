import crypto from 'node:crypto';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
let warnedAboutSecret = false;

function sanitizeSmsSender(rawSender) {
  return String(rawSender || '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 11);
}

function parseSmsOtpMode(rawMode) {
  const normalized = String(rawMode || 'live').trim().toLowerCase();
  return normalized === 'mock' ? 'mock' : 'live';
}

function parseReminderOffsets(rawOffsets) {
  const raw = String(rawOffsets || '30,7,1,0').trim();
  const parsed = Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 180)
    )
  ).sort((a, b) => b - a);
  return parsed.length > 0 ? parsed : [30, 7, 1, 0];
}

function parseReminderCustomDates(rawDates) {
  return Array.from(
    new Set(
      String(rawDates || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
    )
  ).sort();
}

function parseCsvList(rawValue, { lowercase = false } = {}) {
  return Array.from(
    new Set(
      String(rawValue || '')
        .split(',')
        .map((s) => (lowercase ? s.trim().toLowerCase() : s.trim()))
        .filter(Boolean)
    )
  );
}

/**
 * Read runtime configuration from environment variables.
 * Reading dynamically ensures dotenv or test overrides take effect cleanly.
 */
export function getServerConfig() {
  const secret = process.env.OTP_HMAC_SECRET?.trim();
  if (!secret && !warnedAboutSecret && process.env.NODE_ENV !== 'test') {
    warnedAboutSecret = true;
    console.warn(
      '[auth-server] OTP_HMAC_SECRET is not set; using an ephemeral secret for this process.'
    );
  }

  return {
    port: Number(process.env.PORT || 4000),
    clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
    devPortalOrigin: process.env.DEV_PORTAL_ORIGIN?.trim() || 'http://localhost:5175',
    corsOrigins: parseCsvList(process.env.CORS_ORIGINS),
    devAdminEmails: parseCsvList(process.env.DEV_ADMIN_EMAILS, { lowercase: true }),
    brevoApiKey: process.env.BREVO_API_KEY?.trim() || '',
    brevoSenderEmail: process.env.BREVO_SENDER_EMAIL?.trim() || '',
    brevoSenderName: process.env.BREVO_SENDER_NAME?.trim() || 'Warranzy',
    brevoSmsSender: sanitizeSmsSender(process.env.BREVO_SMS_SENDER),
    smsOtpMode: parseSmsOtpMode(process.env.SMS_OTP_MODE),
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
    aiApiKey:
      process.env.AI_API_KEY?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.OPENAI_API_KEY?.trim() ||
      '',
    aiModel:
      process.env.GEMINI_MODEL?.trim() ||
      process.env.AI_MODEL?.trim() ||
      '',
    reminderAutoEnabled: process.env.REMINDER_AUTO_ENABLED !== 'false',
    reminderOffsetsDays: parseReminderOffsets(process.env.REMINDER_OFFSETS_DAYS),
    reminderCustomDates: parseReminderCustomDates(process.env.REMINDER_CUSTOM_DATES),
    reminderCheckIntervalMs: Math.max(
      Number(process.env.REMINDER_CHECK_INTERVAL_MS || 900_000),
      10_000
    ),
    hmacSecret: secret || EPHEMERAL_FALLBACK_SECRET,
    otpTtlSeconds: Math.min(Math.max(Number(process.env.OTP_TTL_SECONDS || 300), 300), 600),
    resendCooldownSeconds: Math.min(
      Math.max(Number(process.env.OTP_RESEND_COOLDOWN_SECONDS || 45), 30),
      60
    ),
    maxAttempts: Math.min(Math.max(Number(process.env.OTP_MAX_ATTEMPTS || 5), 3), 5),
    rateLimitMaxRequests: Math.min(
      Math.max(Number(process.env.OTP_RATE_LIMIT_MAX || 5), 2),
      20
    ),
    rateLimitWindowSeconds: Math.min(
      Math.max(Number(process.env.OTP_RATE_LIMIT_WINDOW_SECONDS || 900), 60),
      3600
    ),
  };
}
