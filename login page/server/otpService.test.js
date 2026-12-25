import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './app.js';
import { getServerConfig } from './config.js';
import { composeWarrantyClaimEmail } from './services/claimEmailComposer.js';
import {
  clearClaimEmailCache,
  lookupBrandClaimEmail,
} from './services/claimEmailLookup.js';
import { dispatchWarrantyClaimEmail } from './services/claimMailDelivery.js';
import { sendBrevoOtpEmail, sendBrevoOtpSms } from './services/brevoMailer.js';
import { scanGmailForWarranties } from './services/gmailWarrantyScanner.js';
import { extractBillWithAi } from './services/aiBillExtractor.js';
import { parseBillContent } from './services/billParser.js';
import { createOtpService } from './services/otpService.js';
import {
  clearWarrantyLookupCache,
  lookupManufacturerWarranty,
} from './services/warrantyLookup.js';
import { extractTextFromPdfBuffer } from './services/pdfTextService.js';
import {
  evaluatePhoneLinkedBill,
  normalizePhoneVariants,
  textMatchesPhone,
} from './services/phoneBillService.js';
import { verifySignedToken } from './services/tokenService.js';
import { createDbStore } from './store/dbStore.js';
import { createMemoryOtpStore } from './store/otpStore.js';
import {
  detectBrowserLocation,
  normalizeLocationResult,
} from '../src/services/locationService.js';
import {
  evaluateWarrantyStatusClient,
  formatWarrantyDuration,
} from '../src/utils/warranty.js';
import { formatGoogleOAuthError } from '../src/utils/googleGsi.js';
import {
  areWarrantiesDuplicate,
  evaluateWarrantyStatus,
  sanitizeWarrantyIdentifier,
} from './utils/warrantyUtils.js';

function withTestEnv(fn) {
  const prev = {
    NODE_ENV: process.env.NODE_ENV,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    BREVO_SENDER_EMAIL: process.env.BREVO_SENDER_EMAIL,
    BREVO_SENDER_NAME: process.env.BREVO_SENDER_NAME,
    BREVO_SMS_SENDER: process.env.BREVO_SMS_SENDER,
    SMS_OTP_MODE: process.env.SMS_OTP_MODE,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    OTP_HMAC_SECRET: process.env.OTP_HMAC_SECRET,
    OTP_MAX_ATTEMPTS: process.env.OTP_MAX_ATTEMPTS,
    OTP_RESEND_COOLDOWN_SECONDS: process.env.OTP_RESEND_COOLDOWN_SECONDS,
  };

  process.env.NODE_ENV = 'test';
  process.env.BREVO_API_KEY = 'xkeysib-test-secret-key';
  process.env.BREVO_SENDER_EMAIL = 'security@example.com';
  process.env.BREVO_SENDER_NAME = 'Warranzy';
  process.env.BREVO_SMS_SENDER = 'Warranzy';
  process.env.SMS_OTP_MODE = 'live';
  process.env.OTP_HMAC_SECRET = 'test-hmac-secret-for-unit-tests-only-32bytes';
  process.env.OTP_MAX_ATTEMPTS = '3';
  process.env.OTP_RESEND_COOLDOWN_SECONDS = '45';

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('sendBrevoOtpEmail posts correct payload and api-key header to Brevo', async () => {
  let capturedUrl = '';
  let capturedOptions = null;

  const mockFetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({ messageId: '<msg-123>' }),
    };
  };

  const result = await sendBrevoOtpEmail(
    {
      toEmail: 'user@example.com',
      otp: '482910',
      purpose: 'login_otp',
      expiresInSeconds: 600,
    },
    {
      brevoApiKey: 'secret-key-123',
      brevoSenderEmail: 'noreply@app.test',
      brevoSenderName: 'App Auth',
    },
    mockFetch
  );

  assert.equal(capturedUrl, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(capturedOptions.method, 'POST');
  assert.equal(capturedOptions.headers['api-key'], 'secret-key-123');
  const parsedBody = JSON.parse(capturedOptions.body);
  assert.equal(parsedBody.sender.email, 'noreply@app.test');
  assert.equal(parsedBody.to[0].email, 'user@example.com');
  assert.match(parsedBody.htmlContent, /482910/);
  assert.equal(result.messageId, '<msg-123>');
});

test('Login OTP flow: sends, hashes, enforces cooldown, verifies once, and returns signed session token', async () => {
  await withTestEnv(async () => {
    const sentEmails = [];
    const store = new Map();
    const otpService = createOtpService(store);
    const app = createApp({
      otpService,
      mailer: {
        sendOtpEmail: async (payload) => {
          sentEmails.push(payload);
        },
      },
    });

    const srv = await startTestServer(app);
    try {
      // 1. Send OTP
      const sendRes = await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: '  Aarav@Example.com ',
          purpose: 'login_otp',
        }),
      });
      const sendJson = await sendRes.json();
      assert.equal(sendRes.status, 200);
      assert.equal(sendJson.success, true);
      assert.equal(sendJson.otp, undefined, 'Raw OTP must never be exposed in API response');
      assert.equal(sentEmails.length, 1);
      assert.match(sentEmails[0].otp, /^\d{6}$/);

      // Ensure stored record only keeps hash, never plaintext OTP
      const storedRecord = store.get('login_otp:aarav@example.com');
      assert.ok(storedRecord);
      assert.equal(storedRecord.otp, undefined);
      assert.ok(storedRecord.otpHash && storedRecord.salt);

      // 2. Resend cooldown check
      const resendRes = await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'aarav@example.com',
          purpose: 'login_otp',
        }),
      });
      assert.equal(resendRes.status, 429);

      // 3. Wrong OTP decrements attempts
      const badRes = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'aarav@example.com',
          code: '000000',
          purpose: 'login_otp',
        }),
      });
      assert.equal(badRes.status, 400);

      // 4. Correct OTP succeeds & returns signed token (accepting canonical `otp` field)
      const verifyRes = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'aarav@example.com',
          otp: sentEmails[0].otp,
          purpose: 'login_otp',
        }),
      });
      const verifyJson = await verifyRes.json();
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyJson.verified, true);
      assert.equal(verifyJson.tokenType, 'session');

      const tokenCheck = verifySignedToken(verifyJson.token, {
        hmacSecret: process.env.OTP_HMAC_SECRET,
        expectedType: 'session',
      });
      assert.equal(tokenCheck.valid, true);
      assert.equal(tokenCheck.payload.sub, 'aarav@example.com');

      // 5. Reusing the same OTP must fail (invalidated immediately)
      const replayRes = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'aarav@example.com',
          code: sentEmails[0].otp,
          purpose: 'login_otp',
        }),
      });
      assert.equal(replayRes.status, 400);
    } finally {
      await srv.close();
    }
  });
});

test('Forgot password flow: max attempts lock out & valid reset token is single-use', async () => {
  await withTestEnv(async () => {
    const sentEmails = [];
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async (payload) => {
          sentEmails.push(payload);
        },
      },
    });

    const srv = await startTestServer(app);
    try {
      await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset@example.com',
          purpose: 'reset_password',
        }),
      });

      const verifyRes = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset@example.com',
          code: sentEmails[0].otp,
          purpose: 'reset_password',
        }),
      });
      const verifyJson = await verifyRes.json();
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyJson.tokenType, 'password_reset');

      // First password reset succeeds
      const resetRes = await fetch(`${srv.baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset@example.com',
          resetToken: verifyJson.token,
          newPassword: 'NewStrongPassword1',
        }),
      });
      assert.equal(resetRes.status, 200);

      // Replaying same resetToken must fail
      const replayReset = await fetch(`${srv.baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset@example.com',
          resetToken: verifyJson.token,
          newPassword: 'AnotherPassword1',
        }),
      });
      assert.equal(replayReset.status, 401);
    } finally {
      await srv.close();
    }
  });
});

test('Max attempts lockout invalidates OTP after 3 wrong guesses', async () => {
  await withTestEnv(async () => {
    const sentEmails = [];
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async (payload) => {
          sentEmails.push(payload);
        },
      },
    });

    const srv = await startTestServer(app);
    try {
      await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lock@example.com',
          purpose: 'login_otp',
        }),
      });

      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'lock@example.com',
            code: '000001',
            purpose: 'login_otp',
          }),
        });
        assert.equal(res.status, 400);
      }

      // 3rd wrong guess hits maxAttempts (3) and locks out
      const thirdRes = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lock@example.com',
          code: '000001',
          purpose: 'login_otp',
        }),
      });
      assert.equal(thirdRes.status, 429);

      // Even the real code no longer works after lockout
      const afterLockRes = await fetch(`${srv.baseUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lock@example.com',
          otp: sentEmails[0].otp,
          purpose: 'login_otp',
        }),
      });
      assert.equal(afterLockRes.status, 400);
    } finally {
      await srv.close();
    }
  });
});

test('Sliding-window rate limiter blocks OTP spam across purposes', async () => {
  await withTestEnv(async () => {
    process.env.OTP_RATE_LIMIT_MAX = '2';
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {} },
    });

    const srv = await startTestServer(app);
    try {
      const r1 = await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'spam@example.com', purpose: 'login_otp' }),
      });
      assert.equal(r1.status, 200);

      const r2 = await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'spam@example.com', purpose: 'reset_password' }),
      });
      assert.equal(r2.status, 200);

      // 3rd request within window across a different purpose triggers rate limit (429)
      const r3 = await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'spam@example.com', purpose: 'signup_email' }),
      });
      assert.equal(r3.status, 429);
      assert.ok(r3.headers.get('retry-after'));
    } finally {
      delete process.env.OTP_RATE_LIMIT_MAX;
      await srv.close();
    }
  });
});

test('Brevo 401 IP error returns clear JSON details and rolls back OTP state', async () => {
  await withTestEnv(async () => {
    const store = new Map();
    const app = createApp({
      otpService: createOtpService(store),
      mailer: {
        sendOtpEmail: (payload, cfg) =>
          sendBrevoOtpEmail(payload, cfg, async () => ({
            ok: false,
            status: 401,
            text: async () =>
              JSON.stringify({
                message: 'We have detected you are using an unrecognised IP address',
                code: 'unauthorized',
              }),
          })),
      },
    });

    const srv = await startTestServer(app);
    try {
      const res = await fetch(`${srv.baseUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ipcheck@example.com', purpose: 'login_otp' }),
      });
      const json = await res.json();
      assert.equal(res.status, 502);
      assert.equal(json.code, 'unauthorized');
      assert.equal(json.statusCode, 401);
      assert.match(json.message, /Authorised IPs/i);
      assert.equal(store.size, 0, 'Failed delivery must roll back stored OTP');
    } finally {
      await srv.close();
    }
  });
});

test('Phone OTP sends real Brevo transactional SMS without exposing raw OTP', async () => {
  await withTestEnv(async () => {
    process.env.BREVO_SMS_SENDER = 'Warranzy-App!';
    const smsPayloads = [];
    let capturedOtp = '';
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: (payload, cfg) => {
          capturedOtp = payload.otp;
          return sendBrevoOtpSms(payload, cfg, async (url, opts) => {
            smsPayloads.push({
              url,
              headers: opts.headers,
              body: JSON.parse(opts.body),
            });
            return { ok: true, json: async () => ({ reference: 'sms-1' }) };
          });
        },
      },
    });

    const srv = await startTestServer(app);
    try {
      const sendRes = await fetch(`${srv.baseUrl}/api/auth/send-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countryCode: '+91', phone: '98765 43210' }),
      });
      const sendJson = await sendRes.json();
      assert.equal(sendRes.status, 200);
      assert.equal(sendJson.success, true);
      assert.equal(sendJson.demoOtp, undefined);
      assert.equal(sendJson.otp, undefined);
      assert.equal(smsPayloads.length, 1);
      assert.equal(
        smsPayloads[0].url,
        'https://api.brevo.com/v3/transactionalSMS/send'
      );
      assert.equal(smsPayloads[0].headers['api-key'], 'xkeysib-test-secret-key');
      assert.equal(smsPayloads[0].body.recipient, '919876543210');
      assert.equal(smsPayloads[0].body.sender, 'WarranzyApp');
      assert.equal(smsPayloads[0].body.type, 'transactional');
      assert.doesNotMatch(smsPayloads[0].body.content, /\bSTOP\b/i);
      assert.match(smsPayloads[0].body.content, new RegExp(capturedOtp));

      const verifyRes = await fetch(`${srv.baseUrl}/api/auth/verify-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countryCode: '+91',
          phone: '9876543210',
          otp: capturedOtp,
        }),
      });
      const verifyJson = await verifyRes.json();
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyJson.verified, true);
      assert.equal(verifyJson.tokenType, 'phone_verified');

      // Single-use invalidation
      const replayRes = await fetch(`${srv.baseUrl}/api/auth/verify-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countryCode: '+91',
          phone: '9876543210',
          otp: capturedOtp,
        }),
      });
      assert.equal(replayRes.status, 400);
    } finally {
      delete process.env.BREVO_SMS_SENDER;
      await srv.close();
    }
  });
});

test('otpStore pruneExpired deletes expired OTP entries automatically', async () => {
  const backing = new Map();
  const store = createMemoryOtpStore(backing);
  await store.set('expired', { expiresAt: Date.now() - 1000 });
  await store.set('active', { expiresAt: Date.now() + 60_000 });

  assert.equal(await store.get('expired'), null);
  assert.ok(await store.get('active'));
  assert.equal(backing.has('expired'), false);

  store.pruneExpired(Date.now() + 120_000);
  assert.equal(backing.size, 0);
});

test('SMS_OTP_MODE=live surfaces Brevo 402 credits error truthfully without faking 200 OK', async () => {
  await withTestEnv(async () => {
    process.env.SMS_OTP_MODE = 'live';
    const store = new Map();
    const app = createApp({
      otpService: createOtpService(store),
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: (payload, cfg) =>
          sendBrevoOtpSms(payload, cfg, async () => ({
            ok: false,
            status: 402,
            text: async () =>
              JSON.stringify({
                message: 'Not enough credits to send SMS',
                code: 'not_enough_credits',
              }),
          })),
      },
    });

    const srv = await startTestServer(app);
    try {
      const res = await fetch(`${srv.baseUrl}/api/auth/send-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countryCode: '+91', phone: '9876543210' }),
      });
      const json = await res.json();
      assert.equal(res.status, 502);
      assert.equal(json.statusCode, 402);
      assert.equal(json.success, false);
      assert.equal(json.code, 'not_enough_credits');
      assert.equal(json.brevoMessage, 'Not enough credits to send SMS');
      assert.match(json.message, /SMS credits/i);
      assert.equal(store.size, 0);
    } finally {
      delete process.env.SMS_OTP_MODE;
      await srv.close();
    }
  });
});

test('GET / and /api/health return status ok, service name, and smsOtpMode; missing BREVO_SMS_SENDER fails fast in live mode', async () => {
  await withTestEnv(async () => {
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
    });

    const srv = await startTestServer(app);
    try {
      const rootRes = await fetch(`${srv.baseUrl}/`);
      const rootJson = await rootRes.json();
      assert.equal(rootRes.status, 200);
      assert.deepEqual(rootJson, {
        status: 'ok',
        service: 'Warranzy Auth API',
        smsOtpMode: 'live',
      });

      const healthRes = await fetch(`${srv.baseUrl}/api/health`);
      const healthJson = await healthRes.json();
      assert.equal(healthRes.status, 200);
      assert.deepEqual(healthJson, {
        status: 'ok',
        service: 'Warranzy Auth API',
        smsOtpMode: 'live',
      });

      delete process.env.BREVO_SMS_SENDER;
      const missingSenderRes = await fetch(`${srv.baseUrl}/api/auth/send-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countryCode: '+91', phone: '078929-85428' }),
      });
      const missingJson = await missingSenderRes.json();
      assert.equal(missingSenderRes.status, 503);
      assert.equal(missingJson.code, 'BREVO_SMS_SENDER_MISSING');
    } finally {
      await srv.close();
    }
  });
});

test('Phone normalization strips leading 0s/dashes and enforces 5-minute TTL text', async () => {
  await withTestEnv(async () => {
    let sentPayload = null;
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: (payload, cfg) =>
          sendBrevoOtpSms(payload, cfg, async (_url, opts) => {
            sentPayload = JSON.parse(opts.body);
            return { ok: true, json: async () => ({ reference: 'sms-norm' }) };
          }),
      },
    });

    const srv = await startTestServer(app);
    try {
      const res = await fetch(`${srv.baseUrl}/api/auth/send-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countryCode: '+91', phone: '078929-85428' }),
      });
      assert.equal(res.status, 200);
      assert.equal(sentPayload.recipient, '917892985428');
      assert.match(sentPayload.content, /Valid for 5 minutes\.$/);
      assert.doesNotMatch(sentPayload.content, /\bSTOP\b/i);
    } finally {
      await srv.close();
    }
  });
});

test('SMS_OTP_MODE=mock returns 6-digit otp for inline display and verifies phone login_otp flow', async () => {
  await withTestEnv(async () => {
    process.env.SMS_OTP_MODE = 'mock';
    const store = new Map();
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(store),
      dbStore,
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: async () => {
          throw new Error('Should not call Brevo SMS in mock mode');
        },
      },
    });

    const srv = await startTestServer(app);
    try {
      const sendRes = await fetch(`${srv.baseUrl}/api/auth/send-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countryCode: '+91',
          phone: '9876543210',
          purpose: 'login_otp',
        }),
      });
      const json = await sendRes.json();
      assert.equal(sendRes.status, 200);
      assert.equal(json.success, true);
      assert.equal(json.mode, 'mock');
      assert.match(json.otp, /^\d{6}$/);
      assert.equal(json.demoOtp, undefined);
      assert.equal(store.size, 1);

      const verifyRes = await fetch(`${srv.baseUrl}/api/auth/verify-phone-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countryCode: '+91',
          phone: '9876543210',
          otp: json.otp,
          purpose: 'login_otp',
        }),
      });
      const verifyJson = await verifyRes.json();
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyJson.verified, true);
      assert.ok(verifyJson.token);
      assert.equal(verifyJson.user.phone, '+919876543210');
    } finally {
      delete process.env.SMS_OTP_MODE;
      await srv.close();
    }
  });
});

test('Persistent signup, password login, and warranty CRUD with receipt upload & expiry alerts', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      // 1. Signup persists user and issues session token
      const signupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Aarav',
          lname: 'Sharma',
          email: 'aarav.warranty@example.com',
          countryCode: '+91',
          phone: '9876543210',
          password: 'StrongPassword1',
        }),
      });
      const signupJson = await signupRes.json();
      assert.equal(signupRes.status, 201);
      assert.ok(signupJson.token);
      assert.equal(signupJson.user.email, 'aarav.warranty@example.com');

      // Duplicate signup returns 409
      const dupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Aarav',
          lname: 'Sharma',
          email: 'aarav.warranty@example.com',
          countryCode: '+91',
          phone: '9876543210',
          password: 'StrongPassword1',
        }),
      });
      assert.equal(dupRes.status, 409);

      // Wrong password returns 401
      const badLoginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'aarav.warranty@example.com',
          password: 'WrongPassword1',
        }),
      });
      assert.equal(badLoginRes.status, 401);

      // Valid password login succeeds
      const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'aarav.warranty@example.com',
          password: 'StrongPassword1',
        }),
      });
      const loginJson = await loginRes.json();
      assert.equal(loginRes.status, 200);
      const token = loginJson.token;

      // Unauthenticated warranty request returns 401
      const unauthRes = await fetch(`${srv.baseUrl}/api/warranties`);
      assert.equal(unauthRes.status, 401);

      // 2. Create warranty item with tiny PNG receipt & auto-calculated expiry
      const tinyPng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const todayMinus11Months = new Date();
      todayMinus11Months.setUTCMonth(todayMinus11Months.getUTCMonth() - 11);
      todayMinus11Months.setUTCDate(todayMinus11Months.getUTCDate() - 15);
      const purchaseDate = todayMinus11Months.toISOString().slice(0, 10);

      const createRes = await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          productName: 'MacBook Pro 14',
          brand: 'Apple',
          category: 'Electronics',
          purchaseDate,
          durationValue: 1,
          durationUnit: 'years',
          serialNumber: 'MBP-2026-001',
          receipt: { name: 'invoice.png', type: 'image/png', dataUrl: tinyPng },
        }),
      });
      const createJson = await createRes.json();
      assert.equal(createRes.status, 201);
      assert.equal(createJson.item.status, 'expiring_soon');
      assert.equal(createJson.item.hasReceipt, true);

      // 3. List warranties verifies summary counts & alerts
      const listRes = await fetch(`${srv.baseUrl}/api/warranties`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const listJson = await listRes.json();
      assert.equal(listRes.status, 200);
      assert.equal(listJson.summary.total, 1);
      assert.equal(listJson.summary.expiringSoon, 1);
      assert.equal(listJson.alerts.length, 1);

      // 4. Receipt endpoint streams uploaded PNG image
      const receiptRes = await fetch(
        `${srv.baseUrl}/api/warranties/${createJson.item.id}/receipt?token=${encodeURIComponent(
          token
        )}`
      );
      assert.equal(receiptRes.status, 200);
      assert.equal(receiptRes.headers.get('content-type'), 'image/png');

      // 5. Update & Delete warranty
      const updateRes = await fetch(
        `${srv.baseUrl}/api/warranties/${createJson.item.id}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            productName: 'MacBook Pro 14 M3',
            brand: 'Apple',
            category: 'Electronics',
            purchaseDate,
            durationValue: 2,
            durationUnit: 'years',
            serialNumber: 'MBP-2026-001',
          }),
        }
      );
      const updateJson = await updateRes.json();
      assert.equal(updateRes.status, 200);
      assert.equal(updateJson.item.status, 'active');

      const delRes = await fetch(
        `${srv.baseUrl}/api/warranties/${createJson.item.id}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      assert.equal(delRes.status, 200);
    } finally {
      await srv.close();
    }
  });
});

test('POST /api/auth/google validates config, verifies ID token, persists user, and issues session token', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      googleVerifier: async (credential, audience) => {
        if (credential !== 'valid-google-jwt') {
          throw new Error('Invalid Google ID token');
        }
        return {
          sub: 'google-sub-12345',
          email: 'samarth.google@example.com',
          name: 'Samarth GP',
          picture: 'https://example.com/avatar.png',
          audience,
        };
      },
    });

    const srv = await startTestServer(app);
    try {
      // 1. Missing/placeholder GOOGLE_CLIENT_ID returns 503
      process.env.GOOGLE_CLIENT_ID = 'your_copied_client_id.apps.googleusercontent.com';
      const unconfiguredRes = await fetch(`${srv.baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: 'valid-google-jwt' }),
      });
      assert.equal(unconfiguredRes.status, 503);

      // 2. Configured client ID validates missing credential (400)
      process.env.GOOGLE_CLIENT_ID = '123456-real.apps.googleusercontent.com';
      const missingCredRes = await fetch(`${srv.baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(missingCredRes.status, 400);

      // 3. Invalid ID token returns 401
      const invalidRes = await fetch(`${srv.baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: 'tampered-token' }),
      });
      assert.equal(invalidRes.status, 401);

      // 4. Valid ID token creates user and issues working session token
      const okRes = await fetch(`${srv.baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: 'valid-google-jwt' }),
      });
      const okJson = await okRes.json();
      assert.equal(okRes.status, 200);
      assert.equal(okJson.success, true);
      assert.equal(okJson.user.email, 'samarth.google@example.com');
      assert.equal(okJson.user.fname, 'Samarth');
      assert.equal(okJson.user.lname, 'GP');
      assert.ok(okJson.token);

      // Session token works against /api/warranties
      const warRes = await fetch(`${srv.baseUrl}/api/warranties`, {
        headers: { Authorization: `Bearer ${okJson.token}` },
      });
      assert.equal(warRes.status, 200);

      // Password login on Google-only user returns helpful 401
      const pwdRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'samarth.google@example.com',
          password: 'AnyPassword1',
        }),
      });
      assert.equal(pwdRes.status, 401);
      const pwdJson = await pwdRes.json();
      assert.match(pwdJson.message, /Google Sign-In/i);
    } finally {
      await srv.close();
    }
  });
});

test('scanGmailForWarranties parses PDF attachments and filters non-warranty noise', async () => {
  const samplePdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Length 90 >>\nstream\nBT (Order ID: PDF-99210) Tj (Product: Dyson V15 Vacuum) Tj (24 months warranty) Tj ET\nendstream\nendobj\n%%EOF',
    'latin1'
  );
  const extractedPdfText = extractTextFromPdfBuffer(samplePdf);
  assert.match(extractedPdfText, /24 months warranty/);

  const toB64Url = (buf) =>
    buf
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  const mockFetch = async (url) => {
    if (url.includes('?q=')) {
      return {
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg_pdf_bill' }, { id: 'msg_zomato_noise' }],
        }),
      };
    }
    if (url.includes('/messages/msg_pdf_bill/attachments/att_1')) {
      return {
        ok: true,
        json: async () => ({ data: toB64Url(samplePdf) }),
      };
    }
    if (url.includes('/messages/msg_pdf_bill')) {
      return {
        ok: true,
        json: async () => ({
          id: 'msg_pdf_bill',
          payload: {
            headers: [
              { name: 'Subject', value: 'Your Dyson Invoice' },
              { name: 'From', value: 'Dyson <orders@dyson.in>' },
              { name: 'Date', value: '2026-08-10' },
            ],
            parts: [
              {
                mimeType: 'text/plain',
                body: { data: toB64Url(Buffer.from('Please see attached PDF invoice.')) },
              },
              {
                mimeType: 'application/pdf',
                filename: 'dyson-invoice.pdf',
                body: { attachmentId: 'att_1', size: samplePdf.length },
              },
            ],
          },
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: 'msg_zomato_noise',
        payload: {
          headers: [
            { name: 'Subject', value: 'Your Zomato order receipt' },
            { name: 'From', value: 'Zomato <noreply@zomato.com>' },
            { name: 'Date', value: '2026-08-11' },
          ],
          mimeType: 'text/plain',
          body: { data: toB64Url(Buffer.from('Restaurant Bill & Food Delivery Receipt')) },
        },
      }),
    };
  };

  const scanRes = await scanGmailForWarranties(
    { accessToken: 'ya29.gmail-token', daysBack: 365 },
    mockFetch
  );
  assert.equal(scanRes.totalScanned, 2);
  assert.equal(scanRes.filteredOutCount, 1);
  assert.equal(scanRes.warranties.length, 1);
  assert.equal(scanRes.warranties[0].productName, 'Dyson V15 Vacuum');
  assert.equal(scanRes.warranties[0].brand, 'Dyson');
  assert.equal(scanRes.warranties[0].warrantyDurationMonths, 24);
  assert.equal(scanRes.warranties[0].sourceEmailId, 'msg_pdf_bill');
});

test('Signup auto-scan triggers in background when Gmail token is present and deduplicates re-scans', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    let scanCalls = 0;

    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      gmailScanner: async () => {
        scanCalls += 1;
        return {
          totalScanned: 2,
          filteredOutCount: 1,
          warranties: [
            {
              productName: 'Sony WH-1000XM5',
              brand: 'Sony',
              category: 'Gadgets',
              purchaseDate: '2026-02-01',
              warrantyDurationMonths: 12,
              expiryDate: null,
              computedExpiryDate: '2027-02-01',
              invoiceNumber: 'INV-SONY-1',
              orderId: 'ORD-SONY-1',
              serialOrModel: 'SN-XM5-01',
              sourceEmailId: 'gmail_sony_1',
            },
          ],
        };
      },
    });

    const srv = await startTestServer(app);
    try {
      // 1. Signup without Gmail token marks scope_required
      const noScopeSignup = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Meera',
          lname: 'Nair',
          email: 'meera@example.com',
          countryCode: '+91',
          phone: '9876501234',
          password: 'StrongPassword1',
        }),
      });
      const noScopeJson = await noScopeSignup.json();
      assert.equal(noScopeSignup.status, 201);
      assert.equal(noScopeJson.initialScan.status, 'scope_required');

      // 2. Signup WITH gmailAccessToken starts background scan immediately without blocking
      const autoSignup = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Rohan',
          lname: 'Verma',
          email: 'rohan@example.com',
          countryCode: '+91',
          phone: '9876509999',
          password: 'StrongPassword1',
          gmailAccessToken: 'ya29.auto-token',
        }),
      });
      const autoJson = await autoSignup.json();
      assert.equal(autoSignup.status, 201);
      assert.equal(autoJson.initialScan.status, 'scanning');

      // Wait briefly for setImmediate background scan to finish
      await new Promise((r) => setTimeout(r, 40));

      const statusRes = await fetch(`${srv.baseUrl}/api/warranties/scan-status`, {
        headers: { Authorization: `Bearer ${autoJson.token}` },
      });
      const statusJson = await statusRes.json();
      assert.equal(statusJson.scan.status, 'completed');
      assert.equal(statusJson.scan.addedCount, 1);
      assert.equal(statusJson.scan.filteredOutCount, 1);

      const listRes = await fetch(`${srv.baseUrl}/api/warranties`, {
        headers: { Authorization: `Bearer ${autoJson.token}` },
      });
      const listJson = await listRes.json();
      assert.equal(listJson.items.length, 1);
      assert.equal(listJson.items[0].sourceEmailId, 'gmail_sony_1');

      // 3. Re-scan deduplicates by sourceEmailId / orderId + productName
      const rescanRes = await fetch(`${srv.baseUrl}/api/warranties/scan-gmail`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${autoJson.token}`,
        },
        body: JSON.stringify({ gmailAccessToken: 'ya29.auto-token' }),
      });
      assert.equal(rescanRes.status, 202);

      await new Promise((r) => setTimeout(r, 40));
      const afterRescanStatus = await (
        await fetch(`${srv.baseUrl}/api/warranties/scan-status`, {
          headers: { Authorization: `Bearer ${autoJson.token}` },
        })
      ).json();
      assert.equal(afterRescanStatus.scan.addedCount, 0);
      assert.equal(afterRescanStatus.scan.duplicateCount, 1);
      assert.equal(scanCalls, 2);
    } finally {
      await srv.close();
    }
  });
});

test('stripHtmlAndNoise preserves warranty terms below auto-generated header and awaitResult returns items immediately', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });

    const toB64Url = (str) =>
      Buffer.from(str, 'utf8')
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

    const mockFetch = async (url) => {
      if (url.includes('?q=')) {
        return {
          ok: true,
          json: async () => ({ messages: [{ id: 'msg_top_disclaimer' }] }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          id: 'msg_top_disclaimer',
          payload: {
            headers: [
              { name: 'Subject', value: 'Amazon.in Order Invoice' },
              { name: 'From', value: 'Amazon <auto-confirm@amazon.in>' },
              { name: 'Date', value: '2026-09-01' },
            ],
            mimeType: 'text/plain',
            body: {
              data: toB64Url(
                'This is an auto-generated email, please do not reply.\nOrder ID: AMZ-44019\nProduct: Samsung 27 Monitor\nWarranty: 36 months manufacturer warranty'
              ),
            },
          },
        }),
      };
    };

    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      gmailScanner: (opts) => scanGmailForWarranties(opts, mockFetch),
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Kiran',
            lname: 'Das',
            email: 'kiran@example.com',
            countryCode: '+91',
            phone: '9876511111',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      const syncRes = await fetch(`${srv.baseUrl}/api/warranties/scan-gmail`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          gmailAccessToken: 'ya29.sync-token',
          awaitResult: true,
        }),
      });
      const syncJson = await syncRes.json();
      assert.equal(syncRes.status, 200);
      assert.equal(syncJson.scan.status, 'completed');
      assert.equal(syncJson.scan.addedCount, 1);
      assert.equal(syncJson.items.length, 1);
      assert.equal(syncJson.items[0].productName, 'Samsung 27 Monitor');
      assert.equal(syncJson.items[0].warrantyDurationMonths, 36);
    } finally {
      await srv.close();
    }
  });
});

test('awaitResult returns 403 and exact Gmail error message when Gmail rejects token or API is disabled', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      gmailScanner: async () => {
        const err = new Error('Gmail API has not been used in project or it is disabled.');
        err.statusCode = 403;
        throw err;
      },
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Neha',
            lname: 'Kulkarni',
            email: 'neha@example.com',
            countryCode: '+91',
            phone: '9876522222',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      const res = await fetch(`${srv.baseUrl}/api/warranties/scan-gmail`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          gmailAccessToken: 'ya29.bad-scope',
          awaitResult: true,
        }),
      });
      const json = await res.json();
      assert.equal(res.status, 403);
      assert.equal(json.scan.status, 'scope_required');
      assert.match(json.message, /Gmail API has not been used/);
    } finally {
      await srv.close();
    }
  });
});

test('detectBrowserLocation queries BigDataCloud and normalizes city || locality', async () => {
  let calledUrl = '';
  const result = await detectBrowserLocation({
    geolocation: {
      getCurrentPosition(success) {
        success({ coords: { latitude: 12.9715987, longitude: 77.5945627 } });
      },
    },
    fetchImpl: async (url) => {
      calledUrl = url;
      return {
        ok: true,
        async json() {
          return {
            city: '',
            locality: 'Indiranagar',
            principalSubdivision: 'Karnataka',
            countryName: 'India',
            postcode: '560038',
          };
        },
      };
    },
  });

  assert.match(
    calledUrl,
    /^https:\/\/api\.bigdatacloud\.net\/data\/reverse-geocode-client\?latitude=12\.9715987&longitude=77\.5945627&localityLanguage=en$/
  );
  assert.deepEqual(result, {
    city: 'Indiranagar',
    state: 'Karnataka',
    country: 'India',
    postcode: '560038',
    latitude: 12.971599,
    longitude: 77.594563,
  });

  await assert.rejects(
    () =>
      detectBrowserLocation({
        geolocation: {
          getCurrentPosition(_ok, fail) {
            fail({ code: 1 });
          },
        },
      }),
    /permission was denied/i
  );

  const manual = normalizeLocationResult({
    city: 'Pune',
    state: 'Maharashtra',
    postcode: '411001',
    country: 'India',
  });
  assert.equal(manual.city, 'Pune');
  assert.equal(manual.latitude, null);
});

test('PUT /api/auth/location persists user location and returns it on GET /api/auth/me', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Kiran',
            lname: 'Nair',
            email: 'kiran@example.com',
            countryCode: '+91',
            phone: '9876533333',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      assert.equal(signup.user.location, null);

      const unauth = await fetch(`${srv.baseUrl}/api/auth/location`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ city: 'Kochi' }),
      });
      assert.equal(unauth.status, 401);

      const badRes = await fetch(`${srv.baseUrl}/api/auth/location`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({ location: { city: '', state: '', postcode: '' } }),
      });
      assert.equal(badRes.status, 400);

      const saveRes = await fetch(`${srv.baseUrl}/api/auth/location`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          location: {
            city: 'Bengaluru',
            state: 'Karnataka',
            country: 'India',
            postcode: '560001',
            latitude: 12.9716,
            longitude: 77.5946,
          },
        }),
      });
      const saveJson = await saveRes.json();
      assert.equal(saveRes.status, 200);
      assert.equal(saveJson.success, true);
      assert.equal(saveJson.user.location.city, 'Bengaluru');
      assert.equal(saveJson.user.location.state, 'Karnataka');
      assert.equal(saveJson.user.location.postcode, '560001');

      const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${signup.token}` },
      });
      const meJson = await meRes.json();
      assert.equal(meRes.status, 200);
      assert.equal(meJson.user.location.city, 'Bengaluru');
      assert.equal(meJson.user.location.postcode, '560001');
    } finally {
      await srv.close();
    }
  });
});

test('phoneBillService normalizes phone variants and filters out non-warranty or mismatched receipts', () => {
  const variants = normalizePhoneVariants('+91 78929-85428');
  assert.equal(variants.e164Digits, '917892985428');
  assert.equal(variants.local10, '7892985428');
  assert.equal(variants.formatted, '+917892985428');

  assert.equal(
    textMatchesPhone('Customer Mobile: +91 78929-85428 · Order #12', variants),
    true
  );
  assert.equal(
    textMatchesPhone('Customer Mobile: 07892985428', variants),
    true
  );
  assert.equal(
    textMatchesPhone('Invoice #9178929854280001 for 9876543210', variants),
    false
  );

  // Clothing receipt matching user phone but NO warranty details -> rejected
  const clothing = evaluatePhoneLinkedBill(
    {
      id: 'bill_cloth_1',
      phoneNumber: '+917892985428',
      productName: 'Myntra Cotton T-Shirt',
      rawText: 'Myntra Apparel Order. Paid Rs 999. Customer Phone: 7892985428.',
    },
    variants
  );
  assert.equal(clothing.matched, false);

  // Warranty receipt belonging to a different phone number -> rejected
  const otherPhone = evaluatePhoneLinkedBill(
    {
      id: 'bill_other_1',
      phoneNumber: '+919999900000',
      productName: 'LG OLED TV',
      rawText: 'LG Electronics 24 months manufacturer warranty. Serial No: LG-55.',
    },
    variants
  );
  assert.equal(otherPhone.matched, false);

  // App bill matching phone AND containing warranty details -> accepted with clean fields
  const validAppBill = evaluatePhoneLinkedBill(
    {
      id: 'bill_app_1',
      phoneNumber: '7892985428',
      sourceType: 'app_bill',
      rawText:
        'Product Name: Sony WH-1000XM5 Headphones\nBrand: Sony\nPurchase Date: 2026-08-01\nWarranty Period: 12 months warranty\nInvoice No: SNY-8821\nOrder ID: ORD-SONY-91\nSerial No: SN-XM5-001\nContact: +91 7892985428',
    },
    variants
  );
  assert.equal(validAppBill.matched, true);
  assert.equal(validAppBill.record.productName, 'Sony WH-1000XM5 Headphones');
  assert.equal(validAppBill.record.brand, 'Sony');
  assert.equal(validAppBill.record.sourceType, 'app_bill');
  assert.equal(validAppBill.record.phoneNumber, '+917892985428');
  assert.equal(validAppBill.record.warrantyDurationMonths, 12);
  assert.equal(validAppBill.record.computedExpiryDate, '2027-08-01');
  assert.equal(validAppBill.record.serialOrModel, 'SN-XM5-001');
});

test('POST /api/warranties/fetch-phone-bills unifies Gmail + app_bill + manual warranty bills by phone and deduplicates', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      gmailScanner: async ({ phoneNumber }) => ({
        queryUsed: `warranty (${phoneNumber})`,
        totalScanned: 2,
        filteredOutCount: 1,
        skipped: [
          {
            id: 'gm_skip_1',
            subject: 'Zara Denim Jacket Receipt',
            reason: 'Filtered out (clothing, grocery, or payment receipt without warranty)',
          },
        ],
        warranties: [
          {
            sourceEmailId: 'gm_phone_1',
            sourceType: 'gmail',
            phoneNumber,
            productName: 'Apple MacBook Air M4',
            brand: 'Apple',
            category: 'Electronics',
            purchaseDate: '2026-06-15',
            warrantyDurationMonths: 12,
            computedExpiryDate: '2027-06-15',
            invoiceNumber: 'APL-4021',
            orderId: 'ORD-APL-4021',
            serialOrModel: 'C02MBA499',
          },
        ],
      }),
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Rohan',
            lname: 'Verma',
            email: 'rohan@example.com',
            countryCode: '+91',
            phone: '7892985428',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // Add a manual warranty item linked to user's phone
      const manualRes = await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Bosch Mixer Grinder',
          brand: 'Bosch',
          category: 'Appliances',
          purchaseDate: '2026-07-10',
          durationValue: 24,
          durationUnit: 'months',
          serialNumber: 'BSH-2211',
          sourceType: 'manual',
        }),
      });
      assert.equal(manualRes.status, 201);

      // Import mix of valid warranty app_bill, non-warranty clothing receipt, and wrong-phone bill
      const importRes = await fetch(`${srv.baseUrl}/api/warranties/import-phone-bills`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          bills: [
            {
              id: 'pos_101',
              phoneNumber: '7892985428',
              sourceType: 'app_bill',
              productName: 'Samsung WindFree AC',
              brand: 'Samsung',
              category: 'Appliances',
              purchaseDate: '2026-05-01',
              warrantyDurationMonths: 60,
              invoiceNumber: 'CROM-9901',
              serialOrModel: 'SAM-AC-9901',
              rawText: 'Croma POS Bill · 60 months compressor warranty · Mobile 7892985428',
            },
            {
              id: 'pos_clothing_102',
              phoneNumber: '+917892985428',
              sourceType: 'app_bill',
              productName: 'H&M Linen Shirt',
              rawText: 'Apparel store bill. No warranty applicable. Phone 7892985428.',
            },
            {
              id: 'pos_other_phone_103',
              phoneNumber: '+919111122222',
              sourceType: 'app_bill',
              productName: 'Dell Monitor',
              warrantyDurationMonths: 36,
              rawText: '36 months warranty for 9111122222.',
            },
          ],
        }),
      });
      assert.equal(importRes.status, 201);

      // First fetch with Gmail token
      const fetchRes1 = await fetch(`${srv.baseUrl}/api/warranties/fetch-phone-bills`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({ gmailAccessToken: 'ya29.phone-test' }),
      });
      const json1 = await fetchRes1.json();
      assert.equal(fetchRes1.status, 200);
      assert.equal(json1.success, true);
      assert.equal(json1.phoneNumber, '+917892985428');
      assert.equal(json1.stats.warrantyMatchedCount, 3);
      assert.equal(json1.stats.gmailMatchedCount, 1);
      assert.equal(json1.stats.appBillMatchedCount, 1);
      assert.equal(json1.stats.manualMatchedCount, 1);
      assert.equal(json1.stats.filteredOutCount, 2); // clothing app_bill + Gmail Zara clothing skip
      assert.equal(json1.fetchedBills.length, 3);

      // Verify clean warranty-only schema on fetchedBills
      for (const bill of json1.fetchedBills) {
        assert.ok(bill.id);
        assert.ok(bill.productName);
        assert.ok(bill.computedExpiryDate);
        assert.equal(bill.phoneNumber, '+917892985428');
        assert.equal('notes' in bill, false);
        assert.equal('rawText' in bill, false);
      }

      // Second fetch should deduplicate cleanly
      const fetchRes2 = await fetch(`${srv.baseUrl}/api/warranties/fetch-phone-bills`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({ gmailAccessToken: 'ya29.phone-test' }),
      });
      const json2 = await fetchRes2.json();
      assert.equal(fetchRes2.status, 200);
      assert.equal(json2.stats.addedCount, 0);
      assert.equal(json2.stats.duplicateCount, 2);
      assert.equal(json2.items.length, 3);
    } finally {
      await srv.close();
    }
  });
});

test('Multi-source ingestion: extract-bill, forwarded alias webhook, merchant API, and Gmail image OCR attachment', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Tanvi',
            lname: 'Rao',
            email: 'tanvi@example.com',
            countryCode: '+91',
            phone: '9876541234',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // 1. Pasted text extraction + save
      const pasteRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          mode: 'paste',
          save: true,
          subject: 'Flipkart Tax Invoice',
          text: 'Product Name: Sony Bravia 55 OLED\nPurchase Date: 2026-08-01\nWarranty Period: 24 months onsite warranty\nInvoice No: FLIP-5501\nOrder ID: ORD-FLIP-55\nSerial No: SN-BRAVIA-55',
        }),
      });
      const pasteJson = await pasteRes.json();
      assert.equal(pasteRes.status, 201);
      assert.equal(pasteJson.sourceType, 'paste');
      assert.equal(pasteJson.warrantyFound, true);
      assert.equal(pasteJson.saved, true);
      assert.equal(pasteJson.warranty.brand, 'Sony');

      // 2. Non-warranty receipt with save: true returns 422 unless confirmWarranty: true
      const rejectRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          mode: 'paste',
          save: true,
          text: 'Swiggy restaurant order #SW-211 delivered. Paid Rs 420.',
        }),
      });
      assert.equal(rejectRes.status, 422);

      // 3. Confirming missing warranty details manually saves with upload sourceType
      const confirmRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          mode: 'upload',
          save: true,
          confirmWarranty: true,
          productName: 'Prestige Induction Cooktop',
          brand: 'Prestige',
          category: 'Appliances',
          purchaseDate: '2026-09-01',
          warrantyDurationMonths: 12,
          invoiceNumber: 'PRE-902',
          dataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        }),
      });
      const confirmJson = await confirmRes.json();
      assert.equal(confirmRes.status, 201);
      assert.equal(confirmJson.sourceType, 'upload');
      assert.equal(confirmJson.warranty.computedExpiryDate, '2027-09-01');

      // 4. Forwarding alias & webhook ingestion (no Bearer, verified by HMAC alias)
      const fwdInfo = await (
        await fetch(`${srv.baseUrl}/api/warranties/forwarding-info`, {
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.match(fwdInfo.personalAlias, /^bills\+[a-f0-9]{12}@warranzy\.app$/);

      const spoofedFwd = await fetch(`${srv.baseUrl}/api/warranties/ingest/forwarded`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: 'bills+000000000000@warranzy.app',
          text: 'Invoice #X · 12 months warranty',
        }),
      });
      assert.equal(spoofedFwd.status, 401);

      const fwdWebhook = await fetch(`${srv.baseUrl}/api/warranties/ingest/forwarded`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: fwdInfo.personalAlias,
          messageId: 'msg-fwd-99',
          subject: 'Fwd: Croma Invoice Dyson Airwrap',
          text: 'Product Name: Dyson Airwrap\nPurchase Date: 2026-10-05\nWarranty Period: 24 months limited warranty\nOrder ID: ORD-DYS-88\nInvoice No: CRM-DYS-88',
        }),
      });
      const fwdJson = await fwdWebhook.json();
      assert.equal(fwdWebhook.status, 201);
      assert.equal(fwdJson.sourceType, 'forwarded');
      assert.equal(fwdJson.saved, true);
      assert.equal(fwdJson.warranty.brand, 'Dyson');

      // 5. Official merchant webhook integration
      const integrationsRes = await (
        await fetch(`${srv.baseUrl}/api/warranties/integrations`, {
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.equal(integrationsRes.adapters.length >= 2, true);

      const merchantRes = await fetch(`${srv.baseUrl}/api/warranties/ingest/merchant`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          providerId: 'partner_webhook',
          payload: {
            merchantName: 'Apple Authorised Store',
            orderId: 'ORD-PARTNER-12',
            items: [
              {
                productName: 'iPad Air M3',
                category: 'Electronics',
                purchaseDate: '2026-10-20',
                warrantyMonths: 12,
                serialNumber: 'DLXIPAD990',
                invoiceNumber: 'APL-INV-77',
              },
              {
                productName: 'Canvas Carrying Sleeve',
                purchaseDate: '2026-10-20',
                warrantyMonths: 0,
              },
            ],
          },
        }),
      });
      const merchantJson = await merchantRes.json();
      assert.equal(merchantRes.status, 200);
      assert.equal(merchantJson.addedCount, 1);
      assert.equal(merchantJson.filteredOutCount, 1);
      assert.equal(merchantJson.items.length, 4); // paste + upload + forwarded + merchant_api
    } finally {
      await srv.close();
    }
  });
});

test('scanGmailForWarranties extracts image attachment OCR and supports orderReferences filter', async () => {
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
  const fakeImgB64 = Buffer.from('fake-png-bytes').toString('base64url');

  const res = await scanGmailForWarranties(
    {
      accessToken: 'ya29.img-test',
      orderReferences: ['ORD-IMG-501'],
      ocrExtractor: async () =>
        'Tax Invoice\nProduct: Canon EOS R50\nPurchase Date: 2026-11-01\nWarranty Period: 24 months manufacturer warranty\nOrder ID: ORD-IMG-501\nSerial No: CAN50998',
    },
    async (url) => {
      if (url.includes('?q=')) {
        return {
          ok: true,
          async json() {
            return { messages: [{ id: 'msg_img_1' }, { id: 'msg_other_2' }] };
          },
        };
      }
      if (url.includes('msg_img_1')) {
        return {
          ok: true,
          async json() {
            return {
              id: 'msg_img_1',
              payload: {
                headers: [{ name: 'Subject', value: 'Your camera receipt' }],
                parts: [
                  { mimeType: 'text/plain', body: { data: b64('See attached receipt photo.') } },
                  {
                    mimeType: 'image/png',
                    filename: 'receipt.png',
                    body: { data: fakeImgB64, size: 14 },
                  },
                ],
              },
            };
          },
        };
      }
      return {
        ok: true,
        async json() {
          return {
            id: 'msg_other_2',
            payload: {
              headers: [{ name: 'Subject', value: 'Warranty Invoice' }],
              parts: [
                {
                  mimeType: 'text/plain',
                  body: {
                    data: b64('Order ID: ORD-UNRELATED-999\n12 months warranty'),
                  },
                },
              ],
            },
          };
        },
      };
    }
  );

  assert.equal(res.warranties.length, 1);
  assert.equal(res.warranties[0].productName, 'Canon EOS R50');
  assert.equal(res.warranties[0].sourceType, 'gmail');
  assert.equal(res.warranties[0].computedExpiryDate, '2028-11-01');
  assert.equal(res.filteredOutCount, 1);
});

test('POST /api/warranties/extract-bill returns partial fields on ambiguous store bill and preserves app_bill sourceType', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Arjun',
            lname: 'Mehta',
            email: 'arjun@example.com',
            countryCode: '+91',
            phone: '9876548888',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // 1. Ambiguous offline electronics receipt missing explicit warranty duration
      const analyzeRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          sourceType: 'app_bill',
          save: false,
          skipOnlineLookup: true,
          text: 'Croma Retail Receipt\nProduct Name: Philips Digital Air Fryer\nPurchase Date: 2026-10-15\nInvoice No: CRM-AF-909\nContact: +91 9876548888',
        }),
      });
      const analyzeJson = await analyzeRes.json();
      assert.equal(analyzeRes.status, 200);
      assert.equal(analyzeJson.sourceType, 'app_bill');
      assert.equal(analyzeJson.warrantyFound, false);
      assert.equal(analyzeJson.warranty, null);
      assert.ok(analyzeJson.partialWarranty);
      assert.equal(analyzeJson.partialWarranty.productName, 'Philips Digital Air Fryer');
      assert.equal(analyzeJson.partialWarranty.brand, 'Philips');
      assert.equal(analyzeJson.partialWarranty.purchaseDate, '2026-10-15');
      assert.equal(analyzeJson.partialWarranty.invoiceNumber, 'CRM-AF-909');
      assert.equal(analyzeJson.partialWarranty.phoneNumber, '+919876548888');
      assert.equal(analyzeJson.partialWarranty.warrantyDurationMonths, null);

      // 2. Confirm with filled warrantyDurationMonths
      const confirmRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          sourceType: 'app_bill',
          save: true,
          confirmWarranty: true,
          productName: analyzeJson.partialWarranty.productName,
          brand: analyzeJson.partialWarranty.brand,
          category: analyzeJson.partialWarranty.category,
          purchaseDate: analyzeJson.partialWarranty.purchaseDate,
          invoiceNumber: analyzeJson.partialWarranty.invoiceNumber,
          phoneNumber: analyzeJson.partialWarranty.phoneNumber,
          warrantyDurationMonths: 24,
        }),
      });
      const confirmJson = await confirmRes.json();
      assert.equal(confirmRes.status, 201);
      assert.equal(confirmJson.sourceType, 'app_bill');
      assert.equal(confirmJson.warranty.computedExpiryDate, '2028-10-15');
      assert.equal(confirmJson.items[0].sourceType, 'app_bill');
    } finally {
      await srv.close();
    }
  });
});

test('POST /api/warranties/:id/send-reminder previews & sends via Brevo, uploaded PDF bill downloads, and demo-seed works cleanly', async () => {
  await withTestEnv(async () => {
    const sentReminders = [];
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: async () => {},
        sendWarrantyReminderEmail: async (payload) => {
          sentReminders.push(payload);
          return { messageId: '<rem-123>' };
        },
      },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Ananya',
            lname: 'Sen',
            email: 'ananya@example.com',
            countryCode: '+91',
            phone: '9876545555',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // 1. Demo seed creates Active, Expiring Soon (<=7d & <=30d), and Expired records with receipts
      const seedRes = await fetch(`${srv.baseUrl}/api/warranties/demo-seed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signup.token}` },
      });
      const seedJson = await seedRes.json();
      assert.equal(seedRes.status, 200);
      assert.equal(seedJson.addedCount, 4);
      assert.equal(seedJson.summary.active, 1);
      assert.equal(seedJson.summary.expiringSoon, 2);
      assert.equal(seedJson.summary.expired, 1);
      assert.equal(seedJson.alerts.length, 3);

      // Repeat seed deduplicates
      const seedRes2 = await fetch(`${srv.baseUrl}/api/warranties/demo-seed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signup.token}` },
      });
      const seedJson2 = await seedRes2.json();
      assert.equal(seedJson2.addedCount, 0);

      // 2. Uploaded bill has downloadable attachment
      const itemWithReceipt = seedJson.items.find((i) => i.hasReceipt);
      assert.ok(itemWithReceipt);
      const downloadRes = await fetch(
        `${srv.baseUrl}/api/warranties/${itemWithReceipt.id}/receipt?download=1`,
        { headers: { Authorization: `Bearer ${signup.token}` } }
      );
      assert.equal(downloadRes.status, 200);
      assert.match(downloadRes.headers.get('content-disposition') || '', /^attachment;/);
      assert.equal(downloadRes.headers.get('content-type'), 'application/pdf');
      const pdfBytes = Buffer.from(await downloadRes.arrayBuffer());
      assert.ok(pdfBytes.subarray(0, 5).toString('latin1') === '%PDF-');

      // 3. Reminder preview + Brevo send
      const expiringItem = seedJson.alerts[0];
      const previewRes = await fetch(
        `${srv.baseUrl}/api/warranties/${expiringItem.id}/send-reminder`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({ previewOnly: true }),
        }
      );
      const previewJson = await previewRes.json();
      assert.equal(previewRes.status, 200);
      assert.equal(previewJson.previewOnly, true);
      assert.equal(previewJson.sent, false);
      assert.equal(previewJson.preview.toEmail, 'ananya@example.com');
      assert.match(previewJson.preview.subject, /Warranzy Alert/);
      assert.equal(sentReminders.length, 0);

      const sendRes = await fetch(
        `${srv.baseUrl}/api/warranties/${expiringItem.id}/send-reminder`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({ previewOnly: false }),
        }
      );
      const sendJson = await sendRes.json();
      assert.equal(sendRes.status, 200);
      assert.equal(sendJson.sent, true);
      assert.equal(sentReminders.length, 1);
      assert.equal(sentReminders[0].toEmail, 'ananya@example.com');
    } finally {
      await srv.close();
    }
  });
});

test('Automated reminder scheduler dispatches due offset & custom-date emails via Brevo once (idempotent) and logs history', async () => {
  await withTestEnv(async () => {
    const fixedNow = new Date('2026-12-10T09:00:00Z');
    const dispatched = [];
    let shouldFailNext = false;

    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: async () => {},
        sendWarrantyReminderEmail: async (payload) => {
          if (shouldFailNext) {
            const err = new Error('Simulated Brevo temporary outage');
            err.statusCode = 502;
            throw err;
          }
          dispatched.push(payload);
          return { messageId: `<auto-${dispatched.length}>` };
        },
      },
      dbStore,
      nowProvider: () => fixedNow,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Kabir',
            lname: 'Malhotra',
            email: 'kabir@example.com',
            countryCode: '+91',
            phone: '9876546666',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // Update account-wide reminder preferences
      const prefRes = await fetch(`${srv.baseUrl}/api/reminders/preferences`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          autoRemind: true,
          reminderOffsetsDays: [30, 7, 1, 0],
        }),
      });
      const prefJson = await prefRes.json();
      assert.equal(prefRes.status, 200);
      assert.deepEqual(prefJson.preferences.reminderOffsetsDays, [30, 7, 1, 0]);

      // 1. Expiring in 5 days -> due for offset:7
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Whirlpool Washing Machine',
          brand: 'Whirlpool',
          category: 'Appliances',
          purchaseDate: '2025-12-15', // +12 months = 2026-12-15 (5 days from 2026-12-10)
          durationValue: 12,
          durationUnit: 'months',
          serialNumber: 'WHP-881',
          autoRemind: true,
        }),
      });

      // 2. Expiring in 6 months, but has custom reminder date matching today (2026-12-10)
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Apple iPad Pro',
          brand: 'Apple',
          category: 'Electronics',
          purchaseDate: '2026-06-15', // +12 months = 2027-06-15
          durationValue: 12,
          durationUnit: 'months',
          serialNumber: 'APL-IPAD-10',
          autoRemind: true,
          customReminderDates: ['2026-12-10'],
        }),
      });

      // 3. Expiring in 2 days, but autoRemind: false -> must NOT send
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Muted Gadget',
          brand: 'boAt',
          category: 'Gadgets',
          purchaseDate: '2025-12-12', // +12m = 2026-12-12
          durationValue: 12,
          durationUnit: 'months',
          autoRemind: false,
        }),
      });

      // Run 1: dispatches 2 reminders (offset:7 + custom date:2026-12-10)
      const run1 = await (
        await fetch(`${srv.baseUrl}/api/reminders/run-now`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.equal(run1.success, true);
      assert.equal(run1.summary.sent, 2);
      assert.equal(run1.summary.failed, 0);
      assert.equal(dispatched.length, 2);
      assert.match(dispatched[0].copy.textContent, /compressor|motor|checklist|invoice/i);

      // Run 2 (idempotent): skips both already-sent milestones and sends 0 emails
      const run2 = await (
        await fetch(`${srv.baseUrl}/api/reminders/run-now`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.equal(run2.summary.sent, 0);
      assert.equal(run2.summary.skipped, 2);
      assert.equal(dispatched.length, 2);

      // Simulate Brevo failure on a new due warranty -> logged as failed, then recovers on retry
      shouldFailNext = true;
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Dell XPS 13',
          brand: 'Dell',
          category: 'Electronics',
          purchaseDate: '2025-12-11', // +12m = 2026-12-11 (1 day left)
          durationValue: 12,
          durationUnit: 'months',
          serialNumber: 'DELL-XPS-1',
        }),
      });

      const runFail = await (
        await fetch(`${srv.baseUrl}/api/reminders/run-now`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.equal(runFail.summary.failed, 1);

      const historyAfterFail = await (
        await fetch(`${srv.baseUrl}/api/reminders/history`, {
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      const failedLog = historyAfterFail.history.find((h) => h.status === 'failed');
      assert.ok(failedLog);
      assert.match(failedLog.error, /Simulated Brevo temporary outage/);

      // Retry succeeds because failed attempts do not block delivery
      shouldFailNext = false;
      const runRetry = await (
        await fetch(`${srv.baseUrl}/api/reminders/run-now`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.equal(runRetry.summary.sent, 1);
      assert.equal(dispatched.length, 3);
    } finally {
      await srv.close();
    }
  });
});

test('Developer-configured REMINDER_OFFSETS_DAYS and REMINDER_CUSTOM_DATES drive /api/reminders/schedule and automated sweeps', async () => {
  await withTestEnv(async () => {
    const prevOffsets = process.env.REMINDER_OFFSETS_DAYS;
    const prevDates = process.env.REMINDER_CUSTOM_DATES;
    process.env.REMINDER_OFFSETS_DAYS = '15,5,0';
    process.env.REMINDER_CUSTOM_DATES = '2026-12-10';

    const fixedNow = new Date('2026-12-10T08:00:00Z');
    const dispatched = [];
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: {
        sendOtpEmail: async () => {},
        sendOtpSms: async () => {},
        sendWarrantyReminderEmail: async (payload) => {
          dispatched.push(payload);
          return { messageId: `<dev-${dispatched.length}>` };
        },
      },
      dbStore,
      nowProvider: () => fixedNow,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Dev',
            lname: 'Tester',
            email: 'devtester@example.com',
            countryCode: '+91',
            phone: '9876547777',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // Expiring in 12 days (matches offset:15 AND developer custom date 2026-12-10)
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Samsung Galaxy Watch 7',
          brand: 'Samsung',
          category: 'Gadgets',
          purchaseDate: '2025-12-22', // +12m = 2026-12-22 (12 days from 2026-12-10)
          durationValue: 12,
          durationUnit: 'months',
          serialNumber: 'GAL-W7-100',
        }),
      });

      const schedRes = await fetch(`${srv.baseUrl}/api/reminders/schedule`, {
        headers: { Authorization: `Bearer ${signup.token}` },
      });
      const schedJson = await schedRes.json();
      assert.equal(schedRes.status, 200);
      assert.deepEqual(schedJson.schedule.reminderOffsetsDays, [15, 5, 0]);
      assert.deepEqual(schedJson.schedule.reminderCustomDates, ['2026-12-10']);
      assert.ok(schedJson.upcoming.some((u) => u.milestoneKey === 'offset:15'));
      assert.ok(schedJson.upcoming.some((u) => u.milestoneKey === 'date:2026-12-10'));

      const sweep = await (
        await fetch(`${srv.baseUrl}/api/reminders/run-now`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${signup.token}` },
        })
      ).json();
      assert.equal(sweep.summary.sent, 2); // offset:15 + date:2026-12-10
      assert.equal(dispatched.length, 2);
      assert.equal(dispatched[0].toEmail, 'devtester@example.com');
    } finally {
      await srv.close();
      if (prevOffsets === undefined) delete process.env.REMINDER_OFFSETS_DAYS;
      else process.env.REMINDER_OFFSETS_DAYS = prevOffsets;
      if (prevDates === undefined) delete process.env.REMINDER_CUSTOM_DATES;
      else process.env.REMINDER_CUSTOM_DATES = prevDates;
    }
  });
});

test('perBillRoutes handles single-item GET /api/warranties/:id without colliding with collection routes', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Isha',
            lname: 'Kulkarni',
            email: 'isha@example.com',
            countryCode: '+91',
            phone: '9876549999',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // Static collection GET routes still resolve cleanly
      const scanStatus = await fetch(`${srv.baseUrl}/api/warranties/scan-status`, {
        headers: { Authorization: `Bearer ${signup.token}` },
      });
      assert.equal(scanStatus.status, 200);

      // Create single item & read back via GET /:id
      const created = await (
        await fetch(`${srv.baseUrl}/api/warranties`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({
            productName: 'LG OLED C4 TV',
            brand: 'LG',
            category: 'Electronics',
            purchaseDate: '2026-11-01',
            durationValue: 24,
            durationUnit: 'months',
            serialNumber: 'LGC4-99',
          }),
        })
      ).json();

      const singleRes = await fetch(
        `${srv.baseUrl}/api/warranties/${created.item.id}`,
        { headers: { Authorization: `Bearer ${signup.token}` } }
      );
      const singleJson = await singleRes.json();
      assert.equal(singleRes.status, 200);
      assert.equal(singleJson.item.id, created.item.id);
      assert.equal(singleJson.item.productName, 'LG OLED C4 TV');

      const missingRes = await fetch(
        `${srv.baseUrl}/api/warranties/war_missing`,
        { headers: { Authorization: `Bearer ${signup.token}` } }
      );
      assert.equal(missingRes.status, 404);
    } finally {
      await srv.close();
    }
  });
});

test('Warranty deduplication cleans existing duplicates keeping richest record, skips repeat scans, and ignores placeholder serials', async () => {
  await withTestEnv(async () => {
    let gmailCallCount = 0;
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      gmailScanner: async () => {
        gmailCallCount += 1;
        return {
          totalScanned: 3,
          filteredOutCount: 1,
          skipped: [{ id: 'rem-msg', subject: '[Warranzy Alert] HP Victus', reason: 'Filtered out (warranzy alert email)' }],
          warranties:
            gmailCallCount === 1
              ? [
                  {
                    productName: 'HP Victus 16 Gaming Laptop (16-s0094AX)',
                    brand: 'HP',
                    category: 'Electronics',
                    purchaseDate: '2026-12-11',
                    warrantyDurationMonths: 12,
                    computedExpiryDate: '2027-12-11',
                    invoiceNumber: '',
                    orderId: '',
                    serialOrModel: '#number',
                    sourceEmailId: 'msg-partial-1',
                  },
                  {
                    productName: 'HP Victus 16 Gaming Laptop (16-s0094AX)',
                    brand: 'HP',
                    category: 'Electronics',
                    purchaseDate: '2025-11-18',
                    warrantyDurationMonths: 13,
                    computedExpiryDate: '2026-12-18',
                    invoiceNumber: 'INV-HP-2025-8831',
                    orderId: 'ORD-552190',
                    serialOrModel: '5CD51908KL',
                    sourceEmailId: 'msg-full-2',
                  },
                ]
              : [
                  {
                    productName: 'HP Victus 16 Gaming Laptop (16-s0094AX)',
                    brand: 'HP',
                    category: 'Electronics',
                    purchaseDate: '2026-12-11',
                    warrantyDurationMonths: 12,
                    computedExpiryDate: '2027-12-11',
                    invoiceNumber: '',
                    orderId: '',
                    serialOrModel: 'n/a',
                    sourceEmailId: 'msg-partial-repeat-3',
                  },
                  {
                    productName: 'HP Victus 16 Gaming Laptop (16-s0094AX)',
                    brand: 'HP',
                    category: 'Electronics',
                    purchaseDate: '2026-12-12',
                    warrantyDurationMonths: 12,
                    computedExpiryDate: '2027-12-12',
                    invoiceNumber: 'INV-HP-SECOND-2',
                    orderId: 'ORD-999999',
                    serialOrModel: '5CD99999ZZ',
                    sourceEmailId: 'msg-distinct-4',
                  },
                ],
        };
      },
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Aarav',
            lname: 'Mehta',
            email: 'aarav@example.com',
            countryCode: '+91',
            phone: '9876501111',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // Pre-seed two duplicate manual/partial entries to simulate pre-existing duplicates in store
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Samsung Odyssey G5 Monitor',
          brand: 'Samsung',
          category: 'Electronics',
          purchaseDate: '2026-12-11',
          durationValue: 12,
          durationUnit: 'months',
          serialNumber: 'number',
        }),
      });
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Samsung Odyssey G5 Monitor!',
          brand: 'Samsung',
          category: 'Electronics',
          purchaseDate: '2025-12-12',
          durationValue: 12,
          durationUnit: 'months',
          serialNumber: 'CN47091823X',
        }),
      });

      const dedupeRes = await fetch(`${srv.baseUrl}/api/warranties/deduplicate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signup.token}` },
      });
      const dedupeJson = await dedupeRes.json();
      assert.equal(dedupeRes.status, 200);
      assert.equal(dedupeJson.removedCount, 1);
      assert.equal(dedupeJson.items.length, 1);
      assert.equal(dedupeJson.items[0].serialOrModel, 'CN47091823X');

      // First Gmail scan: enriches existing partial match vs full match so only 1 HP Victus is added
      const scan1 = await (
        await fetch(`${srv.baseUrl}/api/warranties/scan-gmail`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({ gmailAccessToken: 'tok-1', awaitResult: true }),
        })
      ).json();
      assert.equal(scan1.scan.addedCount, 1);
      assert.equal(scan1.scan.duplicateCount, 1);
      assert.equal(scan1.scan.enrichedCount, 1);
      const hpAfterScan1 = scan1.items.find((w) => w.brand === 'HP');
      assert.equal(hpAfterScan1.orderId, 'ORD-552190');
      assert.equal(hpAfterScan1.serialOrModel, '5CD51908KL');

      // Second Gmail scan: skips repeat email with different sourceEmailId & empty IDs,
      // while still adding a genuinely distinct order (ORD-999999) of the same product
      const scan2 = await (
        await fetch(`${srv.baseUrl}/api/warranties/scan-gmail`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({ gmailAccessToken: 'tok-1', awaitResult: true }),
        })
      ).json();
      assert.equal(scan2.scan.addedCount, 1);
      assert.equal(scan2.scan.duplicateCount, 1);
      assert.equal(scan2.items.filter((w) => w.brand === 'HP').length, 2);

      // Re-importing Samsung Odyssey G5 via extract-bill detects duplicate without adding a row
      const dupImport = await (
        await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({
            mode: 'paste',
            save: true,
            confirmWarranty: true,
            productName: 'Samsung Odyssey G5 Monitor',
            brand: 'Samsung',
            category: 'Electronics',
            purchaseDate: '2026-12-12',
            warrantyDurationMonths: 12,
            orderId: 'ORD-SAM-NEW',
          }),
        })
      ).json();
      assert.equal(dupImport.duplicate, true);
      assert.equal(dupImport.saved, false);
      assert.equal(dupImport.items.filter((w) => w.brand === 'Samsung').length, 1);
      // Enriched missing orderId onto existing record without duplicating
      assert.equal(
        dupImport.items.find((w) => w.brand === 'Samsung').orderId,
        'ORD-SAM-NEW'
      );
    } finally {
      await srv.close();
    }
  });
});

test('Company warranty years/months extract cleanly from email & phone bills to set expiryDate and status', async () => {
  await withTestEnv(async () => {
    const dbStore = createDbStore({ memoryOnly: true });

    // Mock Gmail returning an invoice with "2 Years Company Warranty" and linked phone number
    const gmailMockFetch = async (url) => {
      if (String(url).includes('?q=')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ messages: [{ id: 'msg_bos_2yr' }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'msg_bos_2yr',
          payload: {
            headers: [
              { name: 'Subject', value: 'Tax Invoice - Bosch Series 6 Washing Machine' },
              { name: 'From', value: 'orders@bosch-home.in' },
              { name: 'Date', value: 'Tue, 15 Jun 2026 10:00:00 +0530' },
            ],
            parts: [
              {
                mimeType: 'text/plain',
                body: {
                  data: Buffer.from(
                    [
                      'Tax Invoice #BSH-2026-901',
                      'Order ID: ORD-BSH-901',
                      'Product Name: Bosch Series 6 Washing Machine',
                      'Mobile: +91 9876543210',
                      'Purchase Date: 2026-06-15',
                      'Company Warranty: 2 Years on product',
                      'Serial No: BSH6-99012',
                    ].join('\n'),
                    'utf8'
                  ).toString('base64url'),
                },
              },
            ],
          },
        }),
      };
    };

    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      gmailScanner: (params) => scanGmailForWarranties(params, gmailMockFetch),
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Nisha',
            lname: 'Patel',
            email: 'nisha@example.com',
            countryCode: '+91',
            phone: '9876543210',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // 1. Scan Gmail invoice with "2 Years" company warranty
      const scanRes = await (
        await fetch(`${srv.baseUrl}/api/warranties/scan-gmail`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({ gmailAccessToken: 'tok-yr', awaitResult: true }),
        })
      ).json();
      assert.equal(scanRes.scan.addedCount, 1);
      const bosch = scanRes.items.find((w) => w.brand === 'Bosch');
      assert.equal(bosch.durationValue, 2);
      assert.equal(bosch.durationUnit, 'years');
      assert.equal(bosch.warrantyDurationMonths, 24);
      assert.equal(bosch.expiryDate, '2028-06-15');
      assert.equal(bosch.phoneNumber, '+919876543210');

      // 2. Fetch phone-linked app bill mentioning "3-year manufacturer warranty" + same Bosch invoice dedupes
      const phoneFetch = await (
        await fetch(`${srv.baseUrl}/api/warranties/fetch-phone-bills`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({
            appBills: [
              {
                id: 'app_lg_3yr',
                phoneNumber: '9876543210',
                sourceType: 'app_bill',
                title: 'Croma Invoice - LG Split AC',
                rawText:
                  'Product Name: LG 1.5 Ton Dual Inverter AC\nInvoice No: CRM-LG-33\nOrder ID: ORD-LG-33\nPurchase Date: 2025-11-10\nIncludes 3-year manufacturer warranty\nSerial No: LGAC-3030',
              },
              {
                id: 'app_bosch_dup',
                phoneNumber: '+919876543210',
                sourceType: 'app_bill',
                title: 'Bosch Series 6 Washing Machine',
                productName: 'Bosch Series 6 Washing Machine',
                brand: 'Bosch',
                purchaseDate: '2026-06-15',
                warrantyYears: 2,
                orderId: 'ORD-BSH-901',
              },
            ],
          }),
        })
      ).json();
      assert.equal(phoneFetch.success, true);
      assert.equal(phoneFetch.stats.addedCount, 1);
      assert.equal(phoneFetch.stats.duplicateCount, 1);

      const lg = phoneFetch.items.find((w) => w.brand === 'LG');
      assert.equal(lg.durationValue, 3);
      assert.equal(lg.durationUnit, 'years');
      assert.equal(lg.warrantyDurationMonths, 36);
      assert.equal(lg.expiryDate, '2028-11-10');

      // 3. Edit duration in years -> recalculates warrantyDurationMonths & expiryDate & status
      const editRes = await (
        await fetch(`${srv.baseUrl}/api/warranties/${lg.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signup.token}`,
          },
          body: JSON.stringify({
            productName: lg.productName,
            brand: lg.brand,
            category: lg.category,
            purchaseDate: '2025-01-01',
            durationValue: 1,
            durationUnit: 'years',
            serialNumber: lg.serialOrModel,
            phoneNumber: lg.phoneNumber,
            sourceType: lg.sourceType,
          }),
        })
      ).json();
      assert.equal(editRes.item.durationValue, 1);
      assert.equal(editRes.item.durationUnit, 'years');
      assert.equal(editRes.item.warrantyDurationMonths, 12);
      assert.equal(editRes.item.expiryDate, '2026-01-01');
      assert.equal(editRes.item.status, 'expired');
    } finally {
      await srv.close();
    }
  });
});

test('Brand-agnostic invoice extraction + online warranty lookup caches by brand+product and handles arbitrary brands', async () => {
  clearWarrantyLookupCache();
  const seenQueries = [];

  const mockSearchFetcher = async (query) => {
    seenQueries.push(query);
    if (/Makita/i.test(query)) {
      return 'Makita India Power Tools officially include 6 months limited warranty against manufacturing defects.';
    }
    if (/Keychron/i.test(query)) {
      return 'Keychron India products come with 1 year warranty from the date of delivery.';
    }
    if (/Havells/i.test(query)) {
      return 'Havells Instanio water heater carries 2 years company warranty on product.';
    }
    return '';
  };

  // 1. Invoice with omitted warranty period for unlisted hardware brand -> resolves via online lookup
  const makitaParsed = await parseBillContent({
    subject: 'Tax Invoice - ToolBox Hardware',
    text: [
      'Sold By: ToolBox Hardware Pvt Ltd',
      'Product Name: Makita 18V Brushless Hammer Drill',
      'Order ID: ORD-TBX-701',
      'Invoice No: INV-TBX-701',
      'Purchase Date: 2026-08-01',
      'Model No: DHP484Z',
      'Total Amount Paid: INR 14,990',
    ].join('\n'),
    searchFetcher: mockSearchFetcher,
    now: new Date('2026-12-10T00:00:00Z'),
  });

  assert.equal(makitaParsed.warrantyFound, true);
  assert.equal(makitaParsed.warrantySource, 'online_lookup');
  assert.equal(makitaParsed.warranty.brand, 'Makita');
  assert.equal(makitaParsed.warranty.sellerName, 'ToolBox Hardware Pvt Ltd');
  assert.equal(makitaParsed.warranty.amountPaid, 'INR 14,990');
  assert.equal(makitaParsed.warranty.warrantyDurationMonths, 6);
  assert.equal(makitaParsed.warranty.computedExpiryDate, '2027-02-01');
  assert.match(seenQueries[0], /Makita 18V Brushless Hammer Drill warranty years India/);

  // 2. Second invoice for same Makita model hits lookup cache without repeating external search
  const queryCountBeforeCacheHit = seenQueries.length;
  const cachedMakita = await lookupManufacturerWarranty(
    {
      brand: 'makita',
      productName: 'Makita 18V Brushless Hammer Drill!',
      category: 'Electronics',
      purchaseDate: '2026-10-15',
    },
    { searchFetcher: mockSearchFetcher }
  );
  assert.equal(cachedMakita.cached, true);
  assert.equal(seenQueries.length, queryCountBeforeCacheHit);
  assert.equal(cachedMakita.warrantyDurationMonths, 6);
  assert.equal(cachedMakita.computedExpiryDate, '2027-04-15');

  // 3. Another unlisted brand (Havells) with explicit warranty on invoice -> sets invoice_explicit
  const havellsExplicit = await parseBillContent({
    text: [
      'Seller: Reliance Digital',
      'Product Name: Havells Instanio 3L Water Heater',
      'Purchase Date: 2026-09-01',
      'Company Warranty: 2 Years on product',
      'Order ID: ORD-HAV-202',
      'Amount Paid: Rs. 3,899',
    ].join('\n'),
    searchFetcher: mockSearchFetcher,
    now: new Date('2026-12-10T00:00:00Z'),
  });
  assert.equal(havellsExplicit.warrantyFound, true);
  assert.equal(havellsExplicit.warrantySource, 'invoice_explicit');
  assert.equal(havellsExplicit.warranty.brand, 'Havells');
  assert.equal(havellsExplicit.warranty.sellerName, 'Reliance Digital');
  assert.equal(havellsExplicit.warranty.amountPaid, 'Rs. 3,899');
  assert.equal(havellsExplicit.warranty.durationValue, 2);
  assert.equal(havellsExplicit.warranty.durationUnit, 'years');
  assert.equal(havellsExplicit.warranty.computedExpiryDate, '2028-09-01');

  // 4. Keychron durable peripheral without explicit terms in Gmail scan -> resolves via online_lookup
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
  const gmailMockFetch = async (url) => {
    if (String(url).includes('?q=')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'msg_keychron_1' }] }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: 'msg_keychron_1',
        payload: {
          headers: [
            { name: 'Subject', value: 'Order Delivered: Keychron K2 Keyboard' },
            { name: 'From', value: 'Keychron India <orders@keychron.in>' },
            { name: 'Date', value: '2026-11-01' },
          ],
          mimeType: 'text/plain',
          body: {
            data: b64(
              'Tax Invoice #KC-1102\nOrder ID: ORD-KC-88\nProduct Name: Keychron K2 Pro Mechanical Keyboard\nSerial No: KC2PRO-991'
            ),
          },
        },
      }),
    };
  };

  const gmailScan = await scanGmailForWarranties(
    {
      accessToken: 'tok-kc',
      searchFetcher: mockSearchFetcher,
    },
    gmailMockFetch
  );
  assert.equal(gmailScan.warranties.length, 1);
  assert.equal(gmailScan.warranties[0].brand, 'Keychron');
  assert.equal(gmailScan.warranties[0].warrantySource, 'online_lookup');
  assert.equal(gmailScan.warranties[0].warrantyDurationMonths, 12);
  assert.equal(gmailScan.warranties[0].computedExpiryDate, '2027-11-01');
});

test('Real-world multi-brand PDF/table invoices extract product before filename, skip seller/GSTIN/FSSAI headers, parse DD-MM-YYYY dates, and lookup warranty across brands', async () => {
  clearWarrantyLookupCache();
  const lookupCalls = [];
  const multiBrandSearcher = async (query) => {
    lookupCalls.push(query);
    if (/Pigeon/i.test(query)) {
      return 'Pigeon Amaze Plus Electric Kettle carries 2 years manufacturer warranty in India.';
    }
    if (/boAt/i.test(query)) {
      return 'boAt Nirvana Ion ANC comes with 1 year warranty from date of purchase.';
    }
    if (/ASUS/i.test(query)) {
      return 'ASUS ROG Strix laptops have 1 year global warranty.';
    }
    if (/Anker/i.test(query)) {
      return 'Anker Nano II chargers feature an 18 months warranty in India.';
    }
    return '';
  };

  // Build compressed PDF with TJ kerning + Spwave/GSTIN/FSSAI/Handling fee noise + DD-MM-YYYY date
  const buildPdfDataUrl = (streams) => {
    const rawPdf = [
      '%PDF-1.4',
      '1 0 obj',
      `<< /Length ${Buffer.byteLength(streams, 'latin1')} >>`,
      'stream',
      streams,
      'endstream',
      'endobj',
      '%%EOF',
    ].join('\n');
    return `data:application/pdf;base64,${Buffer.from(rawPdf, 'latin1').toString('base64')}`;
  };

  const instamartPdf = buildPdfDataUrl(
    [
      'BT',
      '(TAX INVOICE - INSTAMART) Tj',
      '(Sold By: Spwave Pvt Ltd) Tj',
      '(GSTIN: 29AABCS1234F1Z5) Tj',
      '(FSSAI License No: 1122334455) Tj',
      '(Customer Address: 42 Residency Road, Bengaluru 560025) Tj',
      '(Order ID: INST-882104) Tj',
      '(Invoice No: SPW-2026-8821) Tj',
      '(Invoice Date: 08-11-2026) Tj',
      '(Item Description Qty HSN Rate Amount) Tj',
      '[(Pigeon) -220 (Amaze Plus Electric Kettle 1.5L) -220 (1) -220 (8516) -220 (649.00) -220 (649.00)] TJ',
      '(Handling fee 1 15.00 15.00) Tj',
      '(Total Amount Paid: Rs. 664.00) Tj',
      'ET',
    ].join('\n')
  );

  // 1. Appliance PDF: skips Spwave Pvt Ltd / GSTIN / FSSAI / Handling fee & download_9921 filename; parses DD-MM-YYYY -> 2026-11-08
  const pigeonRes = await parseBillContent({
    dataUrl: instamartPdf,
    fileName: 'download_9921.pdf',
    searchFetcher: multiBrandSearcher,
    now: new Date('2026-12-10T00:00:00Z'),
  });
  assert.equal(pigeonRes.warrantyFound, true);
  assert.equal(pigeonRes.warrantySource, 'online_lookup');
  assert.equal(pigeonRes.warranty.brand, 'Pigeon');
  assert.equal(pigeonRes.warranty.productName, 'Pigeon Amaze Plus Electric Kettle 1.5L');
  assert.equal(pigeonRes.warranty.sellerName, 'Spwave Pvt Ltd');
  assert.equal(pigeonRes.warranty.purchaseDate, '2026-11-08');
  assert.equal(pigeonRes.warranty.durationValue, 2);
  assert.equal(pigeonRes.warranty.durationUnit, 'years');
  assert.equal(pigeonRes.warranty.warrantyDurationMonths, 24);
  assert.equal(pigeonRes.warranty.computedExpiryDate, '2028-11-08');

  // 2. Audio earbuds with DD/MM/YYYY date
  const boatRes = await parseBillContent({
    fileName: 'generic_bill_01.txt',
    text: [
      'Sold By: Appario Retail Pvt Ltd',
      'GSTIN: 27AAACA1111F1Z2',
      'Date of Invoice: 22/07/2026',
      'Order ID: AMZ-BOAT-771',
      'Description  Qty  Amount',
      'boAt Nirvana Ion ANC Earbuds 1 Rs. 1,799',
      'Delivery fee Rs. 0',
      'Grand Total: Rs. 1,799',
    ].join('\n'),
    searchFetcher: multiBrandSearcher,
    now: new Date('2026-12-10T00:00:00Z'),
  });
  assert.equal(boatRes.warrantyFound, true);
  assert.equal(boatRes.warrantySource, 'online_lookup');
  assert.equal(boatRes.warranty.brand, 'boAt');
  assert.equal(boatRes.warranty.purchaseDate, '2026-07-22');
  assert.equal(boatRes.warranty.warrantyDurationMonths, 12);
  assert.equal(boatRes.warranty.computedExpiryDate, '2027-07-22');

  // 3. Laptop with named ordinal date "15th Aug 2026"
  const asusRes = await parseBillContent({
    fileName: 'invoice_laptop.txt',
    text: [
      'Retailer: Croma Electronics Ltd',
      'Bill Date: 15th Aug 2026',
      'Invoice No: CRM-ASU-900',
      'Item: ASUS ROG Strix G16 Gaming Laptop',
      'Serial No: R9NRCX001122',
    ].join('\n'),
    searchFetcher: multiBrandSearcher,
    now: new Date('2026-12-10T00:00:00Z'),
  });
  assert.equal(asusRes.warrantyFound, true);
  assert.equal(asusRes.warranty.brand, 'Asus');
  assert.equal(asusRes.warranty.purchaseDate, '2026-08-15');
  assert.equal(asusRes.warranty.computedExpiryDate, '2027-08-15');

  // 4. Accessory with DD.MM.YYYY date and unlisted brand Anker (18 months)
  const ankerRes = await parseBillContent({
    fileName: 'receipt.txt',
    text: [
      'Merchant: Vijay Sales Pvt Ltd',
      'Date: 12.09.2026',
      'Order ID: VS-ANK-332',
      'Item Description | Qty | Price',
      'Anker Nano II 65W USB-C Charger | Qty: 1 | Rs. 3,499',
    ].join('\n'),
    searchFetcher: multiBrandSearcher,
    now: new Date('2026-12-10T00:00:00Z'),
  });
  assert.equal(ankerRes.warrantyFound, true);
  assert.equal(ankerRes.warranty.brand, 'Anker');
  assert.equal(ankerRes.warranty.purchaseDate, '2026-09-12');
  assert.equal(ankerRes.warranty.warrantyDurationMonths, 18);
  assert.equal(ankerRes.warranty.computedExpiryDate, '2028-03-12');
  assert.ok(lookupCalls.length >= 4);
});

test('AI bill extractor extracts structured JSON, falls back gracefully on errors/missing keys, and feeds online lookup via extract-bill', async () => {
  await withTestEnv(async () => {
    clearWarrantyLookupCache();

    // 1. Missing API key -> clean fallback without throwing
    const noKey = await extractBillWithAi(
      { text: 'Invoice #101 Pigeon Kettle' },
      { config: { aiApiKey: '' } }
    );
    assert.equal(noKey.usedAi, false);
    assert.equal(noKey.extracted, null);

    // 2. Gemini API success returns sanitized fields
    const aiGemini = await extractBillWithAi(
      { text: 'Tax Invoice LG 4K OLED TV Purchased 04-10-2026 Order ORD-LG-1' },
      {
        config: { aiApiKey: 'AIza-mock-test-key', aiModel: 'gemini-2.0-flash' },
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        productName: 'LG C4 55-inch OLED 4K TV',
                        brand: 'LG',
                        category: 'Electronics',
                        purchaseDate: '04-10-2026',
                        durationValue: 2,
                        durationUnit: 'years',
                        expiryDate: null,
                        invoiceNumber: 'INV-LG-55',
                        orderId: 'ORD-LG-1',
                        serialOrModel: 'OLED55C4PSA',
                        sellerName: 'Croma Retail',
                        linkedPhone: '9876543210',
                        isWarrantyEligible: true,
                        rejectionReason: '',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        }),
      }
    );
    assert.equal(aiGemini.usedAi, true);
    assert.equal(aiGemini.extracted.productName, 'LG C4 55-inch OLED 4K TV');
    assert.equal(aiGemini.extracted.brand, 'LG');
    assert.equal(aiGemini.extracted.purchaseDate, '2026-10-04');
    assert.equal(aiGemini.extracted.durationValue, 2);
    assert.equal(aiGemini.extracted.durationUnit, 'years');
    assert.equal(aiGemini.extracted.linkedPhone, '+919876543210');

    // 3. AI error (OpenAI + Gemini) -> falls back gracefully with exact reason
    const prevGeminiModel = process.env.GEMINI_MODEL;
    process.env.GEMINI_MODEL = 'gemini-custom-test';
    try {
      assert.equal(getServerConfig().aiModel, 'gemini-custom-test');
    } finally {
      if (prevGeminiModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = prevGeminiModel;
    }

    const failedAi = await extractBillWithAi(
      { text: 'Some receipt text' },
      {
        config: { aiApiKey: 'sk-mock-openai' },
        fetchImpl: async () => ({ ok: false, status: 500 }),
      }
    );
    assert.equal(failedAi.usedAi, false);

    const failedGemini = await extractBillWithAi(
      { text: 'Some receipt text' },
      {
        config: { aiApiKey: 'AIza-mock-gemini' },
        fetchImpl: async () => ({
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'API key expired' } }),
        }),
      }
    );
    assert.equal(failedGemini.usedAi, false);
    assert.match(failedGemini.reason, /Gemini HTTP 400: API key expired/);

    // 4. POST /api/warranties/extract-bill with AI extractor + online lookup + food rejection
    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
      aiExtractor: async ({ text }) => {
        if (/biryani|swiggy food/i.test(text)) {
          return {
            usedAi: true,
            extracted: {
              productName: 'Chicken Biryani',
              brand: 'Unknown',
              category: 'Other',
              purchaseDate: '2026-11-10',
              durationValue: null,
              durationUnit: null,
              expiryDate: null,
              invoiceNumber: 'FD-11',
              orderId: 'ORD-FD-11',
              serialOrModel: '',
              sellerName: 'Spice Garden',
              linkedPhone: '',
              isWarrantyEligible: false,
              rejectionReason: 'Food delivery order without warranty coverage',
            },
          };
        }
        if (/pigeon/i.test(text)) {
          return {
            usedAi: true,
            extracted: {
              productName: 'Pigeon Favourite Electric Kettle 1.5L',
              brand: 'Pigeon',
              category: 'Appliances',
              purchaseDate: '2026-07-05',
              durationValue: null,
              durationUnit: null,
              expiryDate: null,
              invoiceNumber: 'INV-SPW-100',
              orderId: 'ORD-SPW-100',
              serialOrModel: 'PG-KT-15L',
              sellerName: 'Spwave Pvt Ltd',
              linkedPhone: '+917892985428',
              isWarrantyEligible: true,
              rejectionReason: '',
            },
          };
        }
        if (/sony bravia/i.test(text)) {
          return {
            usedAi: true,
            extracted: {
              productName: 'Sony Bravia 55" 4K Smart TV',
              brand: 'Sony',
              category: 'Electronics',
              purchaseDate: '2026-06-15',
              durationValue: 2,
              durationUnit: 'years',
              expiryDate: null,
              invoiceNumber: 'INV-SONY-55',
              orderId: 'ORD-SONY-55',
              serialOrModel: 'KD-55X75L',
              sellerName: 'Reliance Digital',
              linkedPhone: '+917892985428',
              isWarrantyEligible: true,
              rejectionReason: '',
            },
          };
        }
        return { usedAi: false, extracted: null };
      },
    });

    const srv = await startTestServer(app);
    try {
      const signup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Riya',
            lname: 'Sen',
            email: 'riya@example.com',
            countryCode: '+91',
            phone: '7892985428',
            password: 'StrongPassword1',
          }),
        })
      ).json();

      // Food receipt rejected cleanly via AI
      const foodRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          mode: 'paste',
          save: false,
          text: 'Swiggy food delivery #ORD-FD-11: Chicken Biryani Rs 320',
        }),
      });
      const foodJson = await foodRes.json();
      assert.equal(foodRes.status, 200);
      assert.equal(foodJson.warrantyFound, false);
      assert.equal(foodJson.aiExtracted, true);
      assert.equal(foodJson.warranty, null);

      // Explicit warranty duration extracted cleanly via POST /api/warranties/extract-bill + AI
      const explicitRes = await fetch(`${srv.baseUrl}/api/warranties/extract-bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          source: 'paste',
          save: false,
          text: 'Reliance Digital Invoice INV-SONY-55 Sony Bravia 55" 4K Smart TV Purchase 15-06-2026 2 Years Warranty',
        }),
      });
      const explicitJson = await explicitRes.json();
      assert.equal(explicitRes.status, 200);
      assert.equal(explicitJson.warrantyFound, true);
      assert.equal(explicitJson.aiExtracted, true);
      assert.equal(explicitJson.warrantySource, 'invoice_explicit');
      assert.equal(explicitJson.warranty.brand, 'Sony');
      assert.equal(explicitJson.warranty.durationValue, 2);
      assert.equal(explicitJson.warranty.durationUnit, 'years');
      assert.equal(explicitJson.warranty.computedExpiryDate, '2028-06-15');

      // Durable item missing warranty duration populates via AI + online lookup cleanly (or partial if offline)
      const parsedPigeon = await parseBillContent({
        text: 'Spwave Pvt Ltd Pigeon Kettle ORD-SPW-100 05-07-2026',
        useAi: true,
        aiExtractor: async () => ({
          usedAi: true,
          extracted: {
            productName: 'Pigeon Favourite Electric Kettle 1.5L',
            brand: 'Pigeon',
            category: 'Appliances',
            purchaseDate: '2026-07-05',
            durationValue: null,
            durationUnit: null,
            expiryDate: null,
            invoiceNumber: 'INV-SPW-100',
            orderId: 'ORD-SPW-100',
            serialOrModel: 'PG-KT-15L',
            sellerName: 'Spwave Pvt Ltd',
            linkedPhone: '+917892985428',
            isWarrantyEligible: true,
            rejectionReason: '',
          },
        }),
        searchFetcher: async () =>
          'Pigeon Favourite Electric Kettle carries 1 year manufacturer warranty in India.',
      });
      assert.equal(parsedPigeon.aiExtracted, true);
      assert.equal(parsedPigeon.warrantyFound, true);
      assert.equal(parsedPigeon.warrantySource, 'online_lookup');
      assert.equal(parsedPigeon.warranty.brand, 'Pigeon');
      assert.equal(parsedPigeon.warranty.productName, 'Pigeon Favourite Electric Kettle 1.5L');
      assert.equal(parsedPigeon.warranty.sellerName, 'Spwave Pvt Ltd');
      assert.equal(parsedPigeon.warranty.phoneNumber, '+917892985428');
      assert.equal(parsedPigeon.warranty.durationValue, 1);
      assert.equal(parsedPigeon.warranty.durationUnit, 'years');
      assert.equal(parsedPigeon.warranty.computedExpiryDate, '2027-07-05');
    } finally {
      await srv.close();
    }
  });
});

test('Universal brand extraction rejects generic descriptors (Air, Digital, Pro) and resolves arbitrary brands online', async () => {
    clearWarrantyLookupCache();
    const cases = [
      {
        text: 'Amazon Retail India Invoice\nDate: 12-08-2026\nOrder ID: ORD-HAV-1\nItem: Digital Air Fryer Pro 4.5L by Havells',
        expectedBrand: 'Havells',
        searchSnippet: 'Havells Digital Air Fryer carries 2 years manufacturer warranty in India.',
        expectedDuration: 2,
        expectedExpiry: '2028-08-12',
      },
      {
        text: 'Croma Tax Invoice\nDate: 05-09-2026\nInvoice No: INV-BENQ-27\nItem: Gaming Monitor 27-inch Pro Ultra BenQ EW2780',
        expectedBrand: 'BenQ',
        searchSnippet: 'BenQ monitor standard warranty period is 3 years onsite warranty.',
        expectedDuration: 3,
        expectedExpiry: '2029-09-05',
      },
      {
        text: 'Flipkart Order Receipt\nDate: 20-10-2026\nOrder ID: OD-NOISE-55\nProduct Name: Noise ColorFit Pro 5 Max Smartwatch',
        expectedBrand: 'Noise',
        searchSnippet: 'Noise smartwatch includes 1 year brand warranty.',
        expectedDuration: 1,
        expectedExpiry: '2027-10-20',
      },
      {
        text: 'Reliance Digital Invoice\nDate: 15-05-2026\nInvoice No: INV-DAIK-15\nItem: Split Inverter AC 1.5 Ton Daikin MTKM50U',
        expectedBrand: 'Daikin',
        searchSnippet: 'Daikin Split Inverter AC 1 year comprehensive product warranty.',
        expectedDuration: 1,
        expectedExpiry: '2027-05-15',
      },
    ];

    for (const c of cases) {
      const parsed = await parseBillContent({
        text: c.text,
        skipAi: true,
        searchFetcher: async () => c.searchSnippet,
      });
      assert.equal(parsed.warrantyFound, true);
      assert.equal(parsed.warrantySource, 'online_lookup');
      assert.equal(parsed.warranty.brand, c.expectedBrand);
      assert.equal(parsed.warranty.durationValue, c.expectedDuration);
      assert.equal(parsed.warranty.computedExpiryDate, c.expectedExpiry);
    }

    // Even if AI echoes a generic word like "Digital", sanitizer rejects it cleanly so heuristic rescues real brand
    const aiSanitizedRes = await parseBillContent({
      text: 'Tax Invoice 12-08-2026\nProduct Name: Digital Air Fryer Pro 4.5L by Havells\n1 year warranty',
      useAi: true,
      aiExtractor: async () => ({
        usedAi: true,
        extracted: {
          productName: 'Digital Air Fryer Pro 4.5L by Havells',
          brand: 'Unknown',
          category: 'Appliances',
          purchaseDate: '2026-08-12',
          durationValue: 1,
          durationUnit: 'years',
          expiryDate: null,
          invoiceNumber: '',
          orderId: '',
          serialOrModel: '',
          sellerName: '',
          linkedPhone: '',
          isWarrantyEligible: true,
          rejectionReason: '',
        },
      }),
    });
  assert.equal(aiSanitizedRes.warrantyFound, true);
  assert.equal(aiSanitizedRes.warranty.brand, 'Havells');
});

test('Warranty Claim Mail Sender: lookup, compose, Gmail send, Brevo user-sender fallback, and claimHistory persistence', async () => {
  clearClaimEmailCache();

  // 1. Dynamic lookup across brands & unindexed web search fallback
  const pigeon = await lookupBrandClaimEmail({ brand: 'Pigeon', productName: 'Kettle' });
  assert.equal(pigeon.claimEmail, 'customercare@stovekraft.com');
  assert.equal(pigeon.source, 'brand_directory');

  const sony = await lookupBrandClaimEmail({ brand: 'Sony', productName: 'Bravia TV' });
  assert.equal(sony.claimEmail, 'sonyindia.care@ap.sony.com');

  const samsung = await lookupBrandClaimEmail({ brand: 'Samsung', productName: 'Monitor' });
  assert.equal(samsung.claimEmail, 'support.india@samsung.com');

  const boat = await lookupBrandClaimEmail({ brand: 'boAt', productName: 'Rockerz 450' });
  assert.equal(boat.claimEmail, 'info@imaginemarketingindia.com');

  const unindexed = await lookupBrandClaimEmail(
    { brand: 'Karcher', productName: 'K2 Pressure Washer' },
    {
      searchFetcher: async () =>
        'Ignore fake noreply@karcher.in and admin@example.com. Official India support: customercare@karcher.in.',
    }
  );
  assert.equal(unindexed.claimEmail, 'customercare@karcher.in');
  assert.equal(unindexed.source, 'web_search');

  // 2. Composer drafts clear email using user's own email (never @warranzy.app)
  const drafted = await composeWarrantyClaimEmail(
    {
      user: {
        fname: 'Arjun',
        lname: 'Verma',
        email: 'arjun.verma@gmail.com',
        phone: '+919876543210',
      },
      warranty: {
        productName: 'Pigeon Electric Kettle 1.5L',
        brand: 'Pigeon',
        category: 'Appliances',
        purchaseDate: '2026-07-05',
        computedExpiryDate: '2027-07-05',
        invoiceNumber: 'INV-SPW-100',
        orderId: 'ORD-SPW-100',
        serialOrModel: 'PG-KT-15L',
        sellerName: 'Spwave Pvt Ltd',
      },
      issueDescription: 'Heating element stopped working and lid latch is loose.',
    },
    { config: { aiApiKey: '' } }
  );
  assert.match(drafted.subject, /Pigeon/);
  assert.match(drafted.subject, /INV-SPW-100/);
  assert.match(drafted.body, /Heating element stopped working/);
  assert.match(drafted.body, /arjun\.verma@gmail\.com/);
  assert.doesNotMatch(drafted.body, /@warranzy\.app/i);

  // 3. Dispatch verifies Gmail MIME sender & Brevo user-sender fallback (never @warranzy.app)
  let capturedGmailCall = null;
  const gmailDelivery = await dispatchWarrantyClaimEmail(
    {
      gmailAccessToken: 'ya29.mock-send-token',
      fromName: 'Arjun Verma',
      fromEmail: 'arjun.verma@gmail.com',
      toEmail: 'customercare@stovekraft.com',
      subject: drafted.subject,
      body: drafted.body,
    },
    {},
    async (url, opts) => {
      capturedGmailCall = { url, opts, json: JSON.parse(opts.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'gmail-msg-1', threadId: 'thread-1' }),
      };
    }
  );
  assert.equal(gmailDelivery.deliveryMethod, 'gmail_api');
  assert.equal(gmailDelivery.fromEmail, 'arjun.verma@gmail.com');
  assert.match(capturedGmailCall.url, /gmail\/v1\/users\/me\/messages\/send/);
  const decodedMime = Buffer.from(
    capturedGmailCall.json.raw.replace(/-/g, '+').replace(/_/g, '/'),
    'base64'
  ).toString('utf8');
  assert.match(decodedMime, /From: "Arjun Verma" <arjun\.verma@gmail\.com>/);
  assert.match(decodedMime, /To: customercare@stovekraft\.com/);

  let capturedBrevoBody = null;
  const brevoDelivery = await dispatchWarrantyClaimEmail(
    {
      fromName: 'Arjun Verma',
      fromEmail: 'arjun.verma@gmail.com',
      toEmail: 'customercare@stovekraft.com',
      subject: drafted.subject,
      body: drafted.body,
    },
    { brevoApiKey: 'xkeysib-test-key' },
    async (_url, opts) => {
      capturedBrevoBody = JSON.parse(opts.body);
      return { ok: true, status: 201, json: async () => ({ messageId: '<brevo-1>' }) };
    }
  );
  assert.equal(brevoDelivery.deliveryMethod, 'brevo_user_sender');
  assert.equal(capturedBrevoBody.sender.email, 'arjun.verma@gmail.com');
  assert.equal(capturedBrevoBody.replyTo.email, 'arjun.verma@gmail.com');

  // Unverified personal domain error from Brevo instructs user cleanly
  await assert.rejects(
    dispatchWarrantyClaimEmail(
      {
        fromName: 'Arjun Verma',
        fromEmail: 'arjun.verma@gmail.com',
        toEmail: 'customercare@stovekraft.com',
        subject: drafted.subject,
        body: drafted.body,
      },
      { brevoApiKey: 'xkeysib-test-key' },
      async () => ({
        ok: false,
        status: 400,
        json: async () => ({ message: 'sender is not validated', code: 'invalid_parameter' }),
      })
    ),
    (err) => err.code === 'PERSONAL_SENDER_REQUIRES_GMAIL_OR_MAILTO' && err.statusCode === 422
  );

  // 4. Full HTTP /api/claims/prepare and /api/claims/send persistence
  const dbStore = createDbStore({ memoryOnly: true });
  const app = createApp({
    otpService: createOtpService(),
    mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
    dbStore,
    claimDispatcher: async ({ fromEmail, toEmail }) => ({
      deliveryMethod: 'gmail_api',
      messageId: 'mock-claim-msg',
      fromEmail,
      toEmail,
    }),
  });
  const srv = await startTestServer(app);
  try {
    const signup = await (
      await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Arjun',
          lname: 'Verma',
          email: 'arjun.verma@gmail.com',
          countryCode: '+91',
          phone: '9876543210',
          password: 'StrongPassword1',
        }),
      })
    ).json();

    const created = await (
      await fetch(`${srv.baseUrl}/api/warranties`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${signup.token}`,
        },
        body: JSON.stringify({
          productName: 'Sony Bravia 55 OLED TV',
          brand: 'Sony',
          category: 'Electronics',
          purchaseDate: '2026-06-15',
          durationValue: 2,
          durationUnit: 'years',
          serialNumber: 'KD-55A80L',
        }),
      })
    ).json();

    const prepRes = await fetch(`${srv.baseUrl}/api/claims/prepare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        warrantyId: created.item.id,
        issueDescription: 'Vertical green lines appearing on display panel.',
      }),
    });
    const prepJson = await prepRes.json();
    assert.equal(prepRes.status, 200);
    assert.equal(prepJson.fromEmail, 'arjun.verma@gmail.com');
    assert.equal(prepJson.toEmail, 'sonyindia.care@ap.sony.com');
    assert.match(prepJson.body, /Vertical green lines/);

    const sendRes = await fetch(`${srv.baseUrl}/api/claims/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        warrantyId: created.item.id,
        toEmail: prepJson.toEmail,
        subject: prepJson.subject,
        body: prepJson.body,
        issueDescription: 'Vertical green lines appearing on display panel.',
        gmailAccessToken: 'ya29.mock',
      }),
    });
    const sendJson = await sendRes.json();
    assert.equal(sendRes.status, 200);
    assert.equal(sendJson.success, true);
    assert.equal(sendJson.fromEmail, 'arjun.verma@gmail.com');
    assert.equal(sendJson.deliveryMethod, 'gmail_api');
    assert.equal(sendJson.item.claimHistory.length, 1);
    assert.equal(sendJson.item.latestClaim.toEmail, 'sonyindia.care@ap.sony.com');
    assert.equal(sendJson.item.latestClaim.fromEmail, 'arjun.verma@gmail.com');
  } finally {
    await srv.close();
  }
});

test('Warranzy Support & Feedback AI Agent answers stored bill questions and logs Warranzy complaints to store & inspector', async () => {
  const dbStore = createDbStore({ memoryOnly: true });
  const app = createApp({
    otpService: createOtpService(),
    mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
    dbStore,
  });

  const srv = await startTestServer(app);
  try {
    const signup = await (
      await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Meera',
          lname: 'Nair',
          email: 'meera.nair@gmail.com',
          countryCode: '+91',
          phone: '9876501234',
          password: 'StrongPassword1',
        }),
      })
    ).json();

    await fetch(`${srv.baseUrl}/api/warranties`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        productName: 'HP Victus 16 Gaming Laptop',
        brand: 'HP',
        category: 'Electronics',
        purchaseDate: '2026-04-10',
        durationValue: 1,
        durationUnit: 'years',
        serialNumber: 'HP-V16-9981',
      }),
    });

    // 1. Stored bill inquiry returns user's warranty details without logging a complaint
    const askBillRes = await fetch(`${srv.baseUrl}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        message: 'When does my HP Victus laptop warranty expire?',
      }),
    });
    const askBillJson = await askBillRes.json();
    assert.equal(askBillRes.status, 200);
    assert.equal(askBillJson.success, true);
    assert.equal(askBillJson.complaintLogged, false);
    assert.match(askBillJson.reply, /HP Victus 16 Gaming Laptop/);
    assert.match(askBillJson.reply, /2027-04-10/);
    assert.match(askBillJson.reply, /HP-V16-9981/);

    // 2. Complaint about Warranzy logs structured complaint to store & backend console
    const complaintRes = await fetch(`${srv.baseUrl}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        message:
          'Warranzy bill upload gave wrong brand and Gmail scan is failing for me.',
        pageContext: 'import_modal',
      }),
    });
    const complaintJson = await complaintRes.json();
    assert.equal(complaintRes.status, 200);
    assert.equal(complaintJson.complaintLogged, true);
    assert.equal(complaintJson.complaint.userEmail, 'meera.nair@gmail.com');
    assert.equal(complaintJson.complaint.status, 'open');
    assert.equal(complaintJson.complaint.pageContext, 'import_modal');
    assert.match(complaintJson.reply, /logged|feedback/i);

    // 3. Backend inspector JSON & HTML + status update work cleanly
    const listRes = await fetch(`${srv.baseUrl}/api/agent/complaints`);
    const listJson = await listRes.json();
    assert.equal(listRes.status, 200);
    assert.equal(listJson.count, 1);
    assert.equal(listJson.openCount, 1);
    assert.equal(listJson.complaints[0].id, complaintJson.complaint.id);

    const viewRes = await fetch(`${srv.baseUrl}/api/agent/complaints-view`);
    const viewHtml = await viewRes.text();
    assert.equal(viewRes.status, 200);
    assert.match(viewHtml, /Warranzy Support Complaints/);
    assert.match(viewHtml, /meera\.nair@gmail\.com/);

    const patchRes = await fetch(
      `${srv.baseUrl}/api/agent/complaints/${encodeURIComponent(complaintJson.complaint.id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved', resolutionNote: 'Fixed parser.' }),
      }
    );
    const patchJson = await patchRes.json();
    assert.equal(patchRes.status, 200);
    assert.equal(patchJson.complaint.status, 'resolved');
  } finally {
    await srv.close();
  }
});

test('Local calendar date parity, spec-unit serial filtering, invoice+orderId deduplication, and malformed JSON guard', async () => {
  // 1. Local calendar date calculation matches on both backend & frontend even near local midnight
  const localMidnightHalf = new Date(2026, 11, 15, 0, 30, 0);
  const srvEval = evaluateWarrantyStatus('2026-12-18', localMidnightHalf);
  const cliEval = evaluateWarrantyStatusClient('2026-12-18', localMidnightHalf);
  assert.equal(srvEval.status, 'expiring_soon');
  assert.equal(srvEval.daysRemaining, 3);
  assert.deepEqual(cliEval, srvEval);
  assert.equal(formatWarrantyDuration({ durationValue: 2, durationUnit: 'years' }), '2 Years');
  assert.equal(formatWarrantyDuration({ durationValue: 13, durationUnit: 'months' }), '13 Months');

  // 2. Reject wattage/capacity spec strings as serial numbers & collapse order+invoice duplicates
  assert.equal(sanitizeWarrantyIdentifier('1200W'), '');
  const genericShort = {
    ownerEmail: 'user@gmail.com',
    productName: 'Air Fryer',
    brand: 'Pigeon',
    orderId: '250775714988122',
    invoiceNumber: '261012IMWLG00873',
    serialOrModel: '261012IMWLG00873',
  };
  const specificLong = {
    ownerEmail: 'user@gmail.com',
    productName: 'Pigeon Healthify Digital Air Fryer 1200W with Nonstick (Green)',
    brand: 'Pigeon',
    orderId: '250775714988122',
    invoiceNumber: '261012IMWLG00873',
    serialOrModel: '1200W',
  };
  assert.equal(areWarrantiesDuplicate(genericShort, specificLong), true);

  // 3. Express returns clean JSON 400 INVALID_JSON instead of HTML on malformed JSON body
  const dbStore = createDbStore({ memoryOnly: true });
  const app = createApp({
    otpService: createOtpService(),
    mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
    dbStore,
  });
  const srv = await startTestServer(app);
  try {
    const badRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"badJson":',
    });
    const badJson = await badRes.json();
    assert.equal(badRes.status, 400);
    assert.equal(badJson.success, false);
    assert.equal(badJson.code, 'INVALID_JSON');
  } finally {
    await srv.close();
  }
});

test('CORS allows 5175 Developer Portal, agent complaints isolate User Portal/non-admin tokens, and origin_mismatch error is clear', async () => {
  await withTestEnv(async () => {
    const prevDevAdmins = process.env.DEV_ADMIN_EMAILS;
    process.env.DEV_ADMIN_EMAILS = 'dev.admin@warranzy.test';

    const dbStore = createDbStore({ memoryOnly: true });
    const app = createApp({
      otpService: createOtpService(),
      mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
      dbStore,
    });

    const srv = await startTestServer(app);
    try {
      // 1. CORS headers allow 5175 Developer Portal
      const corsRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: { Origin: 'http://localhost:5175' },
      });
      assert.equal(corsRes.status, 200);
      assert.equal(corsRes.headers.get('access-control-allow-origin'), 'http://localhost:5175');

      // 2. Unauthenticated request from User Portal (5173) to complaints is rejected (403)
      const userOriginRes = await fetch(`${srv.baseUrl}/api/agent/complaints`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      assert.equal(userOriginRes.status, 403);

      // 3. Regular non-admin Bearer token cannot access developer complaints when DEV_ADMIN_EMAILS is set
      const regSignup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Regular',
            lname: 'User',
            email: 'regular.user@gmail.com',
            countryCode: '+91',
            phone: '9876543219',
            password: 'StrongPassword1',
          }),
        })
      ).json();
      const nonAdminRes = await fetch(`${srv.baseUrl}/api/agent/complaints`, {
        headers: { Authorization: `Bearer ${regSignup.token}` },
      });
      assert.equal(nonAdminRes.status, 403);

      // 4. Listed DEV_ADMIN_EMAILS Bearer token succeeds cleanly
      const devSignup = await (
        await fetch(`${srv.baseUrl}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fname: 'Dev',
            lname: 'Admin',
            email: 'dev.admin@warranzy.test',
            countryCode: '+91',
            phone: '9876543218',
            password: 'StrongPassword1',
          }),
        })
      ).json();
      const adminRes = await fetch(`${srv.baseUrl}/api/agent/complaints`, {
        headers: {
          Origin: 'http://localhost:5175',
          Authorization: `Bearer ${devSignup.token}`,
        },
      });
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.headers.get('access-control-allow-origin'), 'http://localhost:5175');

      // 5. Google OAuth origin_mismatch helper gives actionable http://localhost:5173 guidance
      const oauthMsg = formatGoogleOAuthError({ error: 'origin_mismatch' });
      assert.match(oauthMsg, /origin mismatch/i);
      assert.match(oauthMsg, /localhost:5173/);
    } finally {
      await srv.close();
      if (prevDevAdmins === undefined) delete process.env.DEV_ADMIN_EMAILS;
      else process.env.DEV_ADMIN_EMAILS = prevDevAdmins;
    }
  });
});
