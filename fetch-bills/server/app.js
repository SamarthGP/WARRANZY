import express from 'express';
import { getConfig } from './config.js';
import { createBillFetchRouter } from './routes/billFetchRoutes.js';

export function createApp({ gmailFetcher } = {}) {
  const app = express();
  const config = getConfig();

  const allowedOrigins = new Set([
    config.clientOrigin,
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
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });

  app.use(express.json({ limit: '512kb' }));

  const healthHandler = (_req, res) => {
    res.json({
      status: 'ok',
      service: 'Warranzy Fetch-Bills API',
    });
  };

  app.get('/', healthHandler);
  app.get('/api/health', healthHandler);
  app.use('/api/fetch-bills', createBillFetchRouter({ gmailFetcher }));

  return app;
}
