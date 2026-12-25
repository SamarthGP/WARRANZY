import { getServerConfig } from '../config.js';
import { verifySignedToken } from '../services/tokenService.js';

export function extractSessionToken(req, { allowQuery = false } = {}) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  if (allowQuery && typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return '';
}

/**
 * Express middleware verifying a signed 'session' Bearer token (or optional ?token=
 * for inline image/PDF receipt previews) and attaching req.userEmail.
 */
export function createSessionMiddleware({ allowQuery = false } = {}) {
  return (req, res, next) => {
    const config = getServerConfig();
    const token = extractSessionToken(req, { allowQuery });
    const check = verifySignedToken(token, {
      hmacSecret: config.hmacSecret,
      expectedType: 'session',
    });

    if (!check.valid || !check.payload?.sub) {
      return res.status(401).json({
        success: false,
        message: check.reason || 'Authentication required.',
      });
    }

    req.userEmail = check.payload.sub;
    return next();
  };
}
