import express from 'express';
import { getServerConfig } from './config.js';
import { createOtpRateLimiter } from './middleware/rateLimiter.js';
import { createPerBillRouter } from './per-bill-action/perBillRoutes.js';
import { createAgentRouter } from './routes/agentRoutes.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createClaimRouter } from './routes/claimRoutes.js';
import { createReminderRouter } from './routes/reminderRoutes.js';
import { createWarrantyRouter } from './routes/warrantyRoutes.js';
import {
  sendBrevoOtpEmail,
  sendBrevoOtpSms,
  sendBrevoWarrantyReminderEmail,
} from './services/brevoMailer.js';
import { verifyGoogleIdToken } from './services/googleAuthService.js';
import { scanGmailForWarranties } from './services/gmailWarrantyScanner.js';
import { createOtpService } from './services/otpService.js';
import { createReminderScheduler } from './services/reminderScheduler.js';
import { createScanJobManager } from './services/scanJobManager.js';
import { createDbStore } from './store/dbStore.js';

/**
 * Create Express application with injectable mailer/store/limiter/scanner for clean unit testing.
 */
export function createApp({
  otpService = createOtpService(),
  mailer = {
    sendOtpEmail: sendBrevoOtpEmail,
    sendOtpSms: sendBrevoOtpSms,
    sendWarrantyReminderEmail: sendBrevoWarrantyReminderEmail,
  },
  rateLimiter = createOtpRateLimiter(),
  dbStore = createDbStore(),
  googleVerifier = verifyGoogleIdToken,
  gmailScanner = scanGmailForWarranties,
  reminderCopyGenerator,
  aiExtractor,
  claimLookup,
  claimComposer,
  claimDispatcher,
  agentHandler,
  nowProvider,
} = {}) {
  const app = express();
  const config = getServerConfig();
  const scanManager = createScanJobManager({
    dbStore,
    scanner: gmailScanner,
  });
  const reminderScheduler = createReminderScheduler({
    dbStore,
    mailer,
    ...(reminderCopyGenerator ? { copyGenerator: reminderCopyGenerator } : {}),
    ...(nowProvider ? { nowProvider } : {}),
  });
  app.locals.dbStore = dbStore;
  app.locals.reminderScheduler = reminderScheduler;

  const allowedOrigins = new Set([
    config.clientOrigin,
    config.devPortalOrigin,
    ...(config.corsOrigins || []),
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
    'http://localhost:5175',
    'http://127.0.0.1:5175',
  ]);

  app.use((req, res, next) => {
    if (req.headers.origin && allowedOrigins.has(req.headers.origin)) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS'
      );
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });

  const sendHealthStatus = (_req, res) => {
    const current = getServerConfig();
    res.status(200).json({
      status: 'ok',
      service: 'Warranzy Auth API',
      smsOtpMode: current.smsOtpMode,
    });
  };

  app.get('/', sendHealthStatus);
  app.get('/api/health', sendHealthStatus);

  app.use(
    '/api/auth',
    express.json({ limit: '32kb' }),
    createAuthRouter({
      otpService,
      mailer,
      rateLimiter,
      dbStore,
      scanManager,
      googleVerifier,
    })
  );

  app.use(
    '/api/warranties',
    express.json({ limit: '4mb' }),
    createWarrantyRouter({ dbStore, scanManager, aiExtractor }),
    createPerBillRouter({ dbStore, mailer })
  );

  app.use(
    '/api/reminders',
    express.json({ limit: '64kb' }),
    createReminderRouter({ dbStore, reminderScheduler })
  );

  app.use(
    '/api/claims',
    express.json({ limit: '128kb' }),
    createClaimRouter({
      dbStore,
      ...(claimLookup ? { claimLookup } : {}),
      ...(claimComposer ? { claimComposer } : {}),
      ...(claimDispatcher ? { claimDispatcher } : {}),
    })
  );

  app.use(
    '/api/agent',
    express.json({ limit: '64kb' }),
    createAgentRouter({
      dbStore,
      ...(agentHandler ? { agentHandler } : {}),
    })
  );

  // Centralized JSON error handler for malformed JSON, payload-too-large, or unexpected exceptions
  app.use((err, _req, res, _next) => {
    const status = err?.status || err?.statusCode || (err?.type === 'entity.too.large' ? 413 : 400);
    const code =
      err?.type === 'entity.too.large'
        ? 'PAYLOAD_TOO_LARGE'
        : err?.type === 'entity.parse.failed'
          ? 'INVALID_JSON'
          : err?.code || 'REQUEST_ERROR';
    if (status >= 500) {
      console.error('[express-error]', err?.message || err);
    }
    res.status(status).json({
      success: false,
      code,
      message:
        err?.type === 'entity.too.large'
          ? 'Uploaded payload exceeds size limit.'
          : err?.type === 'entity.parse.failed'
            ? 'Invalid JSON request body.'
            : err?.message || 'Unexpected server error.',
    });
  });

  return app;
}
