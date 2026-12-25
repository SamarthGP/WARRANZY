import express from 'express';
import { getServerConfig } from '../config.js';
import { createSessionMiddleware } from '../middleware/authMiddleware.js';
import {
  isConfiguredGoogleClientId,
  verifyGoogleIdToken,
} from '../services/googleAuthService.js';
import {
  isValidEmail,
  isValidPhone,
  normalizeEmail,
  normalizePhone,
} from '../services/otpService.js';
import { signVerificationToken, verifySignedToken } from '../services/tokenService.js';
import { sanitizeLocation, verifyPassword } from '../store/dbStore.js';

function enforceRateLimit({ rateLimiter, rateKeys, config, res }) {
  if (!rateLimiter) return true;
  const limit = rateLimiter.consume(rateKeys, {
    maxRequests: config.rateLimitMaxRequests,
    windowSeconds: config.rateLimitWindowSeconds,
  });
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfter));
    res.status(429).json({
      success: false,
      code: 'RATE_LIMITED',
      retryAfter: limit.retryAfter,
      message: `Too many OTP requests. Please wait ${limit.retryAfter}s before trying again.`,
    });
    return false;
  }
  return true;
}

function sendBrevoErrorResponse({ routeName, err, res }) {
  const isConfigIssue =
    err.code === 'BREVO_NOT_CONFIGURED' ||
    err.code === 'BREVO_SENDER_MISSING' ||
    err.code === 'BREVO_SMS_SENDER_MISSING';
  const httpStatus = isConfigIssue
    ? 503
    : err.statusCode === 400
      ? 400
      : 502;

  console.error(
    `[${routeName}] Provider error (http=${httpStatus}, brevoStatus=${
      err.statusCode || 'n/a'
    }, code=${err.brevoCode || err.code || 'UNKNOWN'}): ${
      err.brevoMessage || err.message
    }`
  );

  return res.status(httpStatus).json({
    success: false,
    code: err.brevoCode || err.code || 'BREVO_DELIVERY_FAILED',
    statusCode: err.statusCode || httpStatus,
    brevoMessage: err.brevoMessage || err.message,
    message: err.message,
  });
}

/**
 * Auth API routes handling Brevo email/SMS OTP issuance & verification,
 * password resets, persistent signup/login, and session validation.
 */
export function createAuthRouter({
  otpService,
  mailer,
  rateLimiter,
  dbStore,
  scanManager,
  googleVerifier = verifyGoogleIdToken,
}) {
  const router = express.Router();

  router.post('/send-email-otp', async (req, res) => {
    const config = getServerConfig();
    const { email, purpose = 'login_otp' } = req.body || {};
    const normalizedEmail = normalizeEmail(email);

    if (!isValidEmail(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid email address.',
      });
    }

    const rateKeys = [
      req.ip ? `ip:${req.ip}` : null,
      `email:${normalizedEmail}`,
    ].filter(Boolean);

    if (!enforceRateLimit({ rateLimiter, rateKeys, config, res })) {
      return undefined;
    }

    const issued = await otpService.issueEmailOtp(
      { email: normalizedEmail, purpose },
      config
    );
    if (!issued.ok) {
      if (rateLimiter) rateLimiter.rollback(rateKeys);
      if (issued.retryAfter) {
        res.setHeader('Retry-After', String(issued.retryAfter));
      }
      return res.status(issued.status).json({
        success: false,
        retryAfter: issued.retryAfter,
        message: issued.message,
      });
    }

    try {
      await mailer.sendOtpEmail(
        {
          toEmail: issued.normalizedEmail,
          otp: issued.otp,
          purpose: issued.purpose,
          expiresInSeconds: issued.expiresInSeconds,
        },
        config
      );

      return res.status(200).json({
        success: true,
        expiresIn: issued.cooldownSeconds,
        otpTtlSeconds: issued.expiresInSeconds,
        message:
          'If this email is valid, a 6-digit verification code has been sent.',
      });
    } catch (err) {
      await otpService.rollbackIssuedOtp({
        email: issued.normalizedEmail,
        purpose: issued.purpose,
      });
      if (rateLimiter) rateLimiter.rollback(rateKeys);
      return sendBrevoErrorResponse({
        routeName: 'auth/send-email-otp',
        err,
        res,
      });
    }
  });

  router.post('/verify-email-otp', async (req, res) => {
    const config = getServerConfig();
    const { email, otp, code, purpose = 'login_otp' } = req.body || {};

    const result = await otpService.verifyEmailOtp(
      { email, otp, code, purpose },
      config
    );
    if (!result.ok) {
      return res.status(result.status).json({
        success: false,
        remainingAttempts: result.remainingAttempts,
        message: result.message,
      });
    }

    let user = null;
    if (purpose === 'login_otp' && dbStore) {
      const existing = await dbStore.findUserByEmail(result.email);
      user = existing
        ? dbStore.toPublicUser(existing)
        : {
            id: `usr_${Date.now().toString(36)}`,
            fname: result.email.split('@')[0],
            lname: '',
            email: result.email,
            emailVerified: true,
          };
    }

    return res.status(200).json({
      success: true,
      verified: true,
      token: result.token,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
      ...(user ? { user } : {}),
      message:
        purpose === 'login_otp'
          ? 'Code verified. Signed in successfully.'
          : 'Email verified successfully.',
    });
  });

  router.post('/send-phone-otp', async (req, res) => {
    const config = getServerConfig();
    const { countryCode = '+91', phone, purpose = 'signup_phone' } =
      req.body || {};

    if (config.smsOtpMode === 'live' && (!config.brevoApiKey || !config.brevoSmsSender)) {
      const missing = !config.brevoApiKey ? 'BREVO_API_KEY' : 'BREVO_SMS_SENDER';
      console.error(
        `[auth/send-phone-otp] Missing ${missing} while SMS_OTP_MODE=live.`
      );
      return res.status(503).json({
        success: false,
        code: !config.brevoApiKey ? 'BREVO_NOT_CONFIGURED' : 'BREVO_SMS_SENDER_MISSING',
        message: `${missing} is missing in .env while SMS_OTP_MODE=live.`,
      });
    }

    if (!isValidPhone(countryCode, phone)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PHONE',
        message: 'Please enter a valid phone number.',
      });
    }

    const normalizedPhone = normalizePhone(countryCode, phone);
    const rateKeys = [
      req.ip ? `ip:${req.ip}` : null,
      `phone:${normalizedPhone}`,
    ].filter(Boolean);

    if (!enforceRateLimit({ rateLimiter, rateKeys, config, res })) {
      return undefined;
    }

    const issued = await otpService.issuePhoneOtp(
      { countryCode, phone, purpose },
      config
    );
    if (!issued.ok) {
      if (rateLimiter) rateLimiter.rollback(rateKeys);
      if (issued.retryAfter) {
        res.setHeader('Retry-After', String(issued.retryAfter));
      }
      return res.status(issued.status).json({
        success: false,
        retryAfter: issued.retryAfter,
        message: issued.message,
      });
    }

    if (config.smsOtpMode === 'mock') {
      console.info(
        `[SMS_OTP_MODE=mock] Phone OTP for ${issued.normalizedPhone}: ${issued.otp}`
      );
      return res.status(200).json({
        success: true,
        mode: 'mock',
        otp: issued.otp,
        expiresIn: issued.cooldownSeconds,
        otpTtlSeconds: issued.expiresInSeconds,
        message: '6-digit verification OTP generated.',
      });
    }

    try {
      await mailer.sendOtpSms(
        {
          toPhone: issued.normalizedPhone,
          otp: issued.otp,
          expiresInSeconds: issued.expiresInSeconds,
        },
        config
      );

      return res.status(200).json({
        success: true,
        mode: 'live',
        expiresIn: issued.cooldownSeconds,
        otpTtlSeconds: issued.expiresInSeconds,
        message: `Verification SMS sent to ${issued.normalizedPhone}.`,
      });
    } catch (err) {
      await otpService.rollbackIssuedOtp({
        phoneTarget: issued.normalizedPhone,
        purpose: issued.purpose,
      });
      if (rateLimiter) rateLimiter.rollback(rateKeys);
      return sendBrevoErrorResponse({
        routeName: 'auth/send-phone-otp',
        err,
        res,
      });
    }
  });

  router.post('/verify-phone-otp', async (req, res) => {
    const config = getServerConfig();
    const {
      countryCode = '+91',
      phone,
      otp,
      code,
      purpose = 'signup_phone',
    } = req.body || {};

    const result = await otpService.verifyPhoneOtp(
      { countryCode, phone, otp, code, purpose },
      config
    );
    if (!result.ok) {
      return res.status(result.status).json({
        success: false,
        remainingAttempts: result.remainingAttempts,
        message: result.message,
      });
    }

    let user = null;
    let token = result.token;
    if (purpose === 'login_otp' && dbStore) {
      const existing = await dbStore.findUserByIdentifier(result.phone);
      if (existing) {
        user = dbStore.toPublicUser(existing);
        const session = signVerificationToken(
          { sub: existing.email, tokenType: 'session', purpose: 'phone_login_otp' },
          { hmacSecret: config.hmacSecret, ttlSeconds: 3600 }
        );
        token = session.token;
      } else {
        user = {
          id: `usr_${Date.now().toString(36)}`,
          fname: result.phone,
          lname: '',
          email: '',
          phone: result.phone,
          phoneVerified: true,
        };
      }
    }

    return res.status(200).json({
      success: true,
      verified: true,
      token,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
      ...(user ? { user } : {}),
      message:
        purpose === 'login_otp'
          ? 'Code verified. Signed in successfully.'
          : 'Phone number verified successfully.',
    });
  });

  router.post('/reset-password', async (req, res) => {
    const config = getServerConfig();
    const { email, resetToken, newPassword } = req.body || {};
    const normalizedEmail = normalizeEmail(email);

    if (!normalizedEmail || !resetToken || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Email, verification token, and new password are required.',
      });
    }

    if (
      newPassword.length < 8 ||
      !/[A-Z]/.test(newPassword) ||
      !/\d/.test(newPassword)
    ) {
      return res.status(400).json({
        success: false,
        message:
          'Password must be at least 8 characters and include an uppercase letter and a number.',
      });
    }

    const tokenCheck = verifySignedToken(resetToken, {
      hmacSecret: config.hmacSecret,
      expectedType: 'password_reset',
      consumeOnce: true,
    });

    if (!tokenCheck.valid || tokenCheck.payload.sub !== normalizedEmail) {
      return res.status(401).json({
        success: false,
        message:
          tokenCheck.reason || 'Invalid or expired password reset verification.',
      });
    }

    if (dbStore) {
      await dbStore.updateUserPassword(normalizedEmail, newPassword);
    }

    return res.status(200).json({
      success: true,
      message: 'Your password has been updated. You can now log in.',
    });
  });

  router.post('/login', async (req, res) => {
    const config = getServerConfig();
    const { identifier, password } = req.body || {};
    if (!String(identifier || '').trim() || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please enter both your email/phone and password.',
      });
    }

    if (!dbStore) {
      return res.status(503).json({
        success: false,
        message: 'User store unavailable.',
      });
    }

    const user = await dbStore.findUserByIdentifier(identifier);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email/phone or password.',
      });
    }
    if (!user.passwordHash) {
      return res.status(401).json({
        success: false,
        message:
          'This account uses Google Sign-In. Click "Continue with Google" or reset your password.',
      });
    }
    if (!verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email/phone or password.',
      });
    }

    const session = signVerificationToken(
      { sub: user.email, tokenType: 'session', purpose: 'password_login' },
      { hmacSecret: config.hmacSecret, ttlSeconds: 3600 }
    );

    return res.status(200).json({
      success: true,
      token: session.token,
      tokenType: session.tokenType,
      expiresIn: session.expiresIn,
      user: dbStore.toPublicUser(user),
      message: 'Signed in successfully.',
    });
  });

  router.post('/signup', async (req, res) => {
    const config = getServerConfig();
    const {
      fname,
      mname,
      lname,
      email,
      countryCode,
      phone,
      password,
      emailVerificationToken,
      phoneVerificationToken,
    } = req.body || {};

    if (!fname || !lname || !email || !phone || !password) {
      return res.status(400).json({
        success: false,
        message: 'All required signup fields must be provided.',
      });
    }

    if (emailVerificationToken) {
      const check = verifySignedToken(emailVerificationToken, {
        hmacSecret: config.hmacSecret,
        expectedType: 'email_verified',
      });
      if (!check.valid || check.payload.sub !== normalizeEmail(email)) {
        return res.status(401).json({
          success: false,
          message: 'Email verification token is invalid or expired.',
        });
      }
    }

    if (phoneVerificationToken) {
      const check = verifySignedToken(phoneVerificationToken, {
        hmacSecret: config.hmacSecret,
        expectedType: 'phone_verified',
      });
      if (
        !check.valid ||
        check.payload.sub !== normalizePhone(countryCode, phone)
      ) {
        return res.status(401).json({
          success: false,
          message: 'Phone verification token is invalid or expired.',
        });
      }
    }

    try {
      const normalizedEmail = normalizeEmail(email);
      const normalizedPhone = normalizePhone(countryCode, phone);
      const normalizedLocation = sanitizeLocation(req.body?.location);
      const user = dbStore
        ? await dbStore.createUser({
            fname,
            mname,
            lname,
            email: normalizedEmail,
            phone: normalizedPhone,
            password,
            location: normalizedLocation,
          })
        : {
            id: `usr_${Date.now().toString(36)}`,
            fname: String(fname).trim(),
            mname: mname ? String(mname).trim() : null,
            lname: String(lname).trim(),
            email: normalizedEmail,
            phone: normalizedPhone,
            location: normalizedLocation,
            emailVerified: true,
            phoneVerified: true,
          };

      const session = signVerificationToken(
        { sub: user.email, tokenType: 'session', purpose: 'signup' },
        { hmacSecret: config.hmacSecret, ttlSeconds: 3600 }
      );

      let initialScan = { status: 'scope_required' };
      if (scanManager) {
        const gmailToken = String(req.body?.gmailAccessToken || '').trim();
        initialScan = gmailToken
          ? scanManager.startBackgroundScan({
              ownerEmail: user.email,
              accessToken: gmailToken,
            })
          : scanManager.markScopeRequired(user.email);
      }

      return res.status(201).json({
        success: true,
        token: session.token,
        tokenType: session.tokenType,
        expiresIn: session.expiresIn,
        user,
        initialScan,
        message: 'Account created successfully.',
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message || 'Unable to create account.',
      });
    }
  });

  router.post('/google', async (req, res) => {
    const config = getServerConfig();
    if (!isConfiguredGoogleClientId(config.googleClientId)) {
      return res.status(503).json({
        success: false,
        code: 'GOOGLE_AUTH_NOT_CONFIGURED',
        message:
          'Google OAuth is not configured on the server. Set GOOGLE_CLIENT_ID in .env.',
      });
    }

    const { credential } = req.body || {};
    if (!credential || typeof credential !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_GOOGLE_CREDENTIAL',
        message: 'Google credential ID token is required.',
      });
    }

    let profile;
    try {
      profile = await googleVerifier(credential, config.googleClientId);
    } catch (err) {
      console.error('[auth/google] Token verification failed:', err.message);
      return res.status(401).json({
        success: false,
        code: 'INVALID_GOOGLE_CREDENTIAL',
        message: err.message || 'Invalid or expired Google ID token.',
      });
    }

    const googleResult = dbStore
      ? await dbStore.findOrCreateGoogleUser(profile)
      : {
          user: {
            id: `usr_${Date.now().toString(36)}`,
            fname: profile.name || profile.email.split('@')[0],
            lname: '',
            email: profile.email,
            picture: profile.picture,
            emailVerified: true,
          },
          isNewUser: true,
        };

    const { user, isNewUser } = googleResult;

    const session = signVerificationToken(
      { sub: user.email, tokenType: 'session', purpose: 'google_oauth' },
      { hmacSecret: config.hmacSecret, ttlSeconds: 3600 }
    );

    let initialScan = scanManager ? scanManager.getStatus(user.email) : { status: 'idle' };
    if (scanManager) {
      const gmailToken = String(req.body?.gmailAccessToken || '').trim();
      if (gmailToken) {
        initialScan = scanManager.startBackgroundScan({
          ownerEmail: user.email,
          accessToken: gmailToken,
        });
      } else if (isNewUser) {
        initialScan = scanManager.markScopeRequired(user.email);
      }
    }

    return res.status(200).json({
      success: true,
      user,
      isNewUser,
      initialScan,
      token: session.token,
      tokenType: session.tokenType,
      expiresIn: session.expiresIn,
      message: 'Signed in with Google.',
    });
  });

  router.get('/me', createSessionMiddleware(), async (req, res) => {
    const existing = dbStore
      ? await dbStore.findUserByEmail(req.userEmail)
      : null;
    const user = existing
      ? dbStore.toPublicUser(existing)
      : {
          email: req.userEmail,
          fname: req.userEmail.split('@')[0],
          lname: '',
          location: null,
        };

    return res.json({ success: true, user });
  });

  const handleSaveProfile = async (req, res) => {
    if (!dbStore) {
      return res.status(503).json({
        success: false,
        message: 'User store unavailable.',
      });
    }

    const rawLocation =
      req.body?.location && typeof req.body.location === 'object'
        ? req.body.location
        : req.body?.city || req.body?.state || req.body?.postcode || req.body?.country
          ? req.body
          : undefined;
    const rawPhone =
      req.body?.phone !== undefined ? req.body.phone : req.body?.phoneNumber;

    const normalizedLocation = rawLocation ? sanitizeLocation(rawLocation) : undefined;
    if (rawLocation && !normalizedLocation) {
      return res.status(400).json({
        success: false,
        message: 'Enter at least a city, state, or postcode.',
      });
    }

    if (normalizedLocation === undefined && rawPhone === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Provide location details or a phone number to update.',
      });
    }

    try {
      const updatedUser = await dbStore.updateUserProfile(req.userEmail, {
        ...(normalizedLocation !== undefined ? { location: normalizedLocation } : {}),
        ...(rawPhone !== undefined ? { phone: rawPhone } : {}),
      });
      if (!updatedUser) {
        return res.status(404).json({
          success: false,
          message: 'User profile not found.',
        });
      }

      return res.status(200).json({
        success: true,
        user: updatedUser,
        location: updatedUser.location,
        message:
          normalizedLocation !== undefined
            ? 'Location saved to profile.'
            : 'Profile updated.',
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message || 'Unable to save profile.',
      });
    }
  };

  router.put('/location', createSessionMiddleware(), handleSaveProfile);
  router.put('/profile', createSessionMiddleware(), handleSaveProfile);
  router.patch('/profile', createSessionMiddleware(), handleSaveProfile);

  return router;
}
