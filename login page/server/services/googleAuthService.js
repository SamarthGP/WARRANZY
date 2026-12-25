import { OAuth2Client } from 'google-auth-library';

const PLACEHOLDER_CLIENT_ID = 'your_copied_client_id.apps.googleusercontent.com';

const clientCache = new Map();

export function isConfiguredGoogleClientId(clientId) {
  const clean = String(clientId || '').trim();
  return Boolean(clean && clean !== PLACEHOLDER_CLIENT_ID);
}

function getOAuthClient(clientId) {
  let client = clientCache.get(clientId);
  if (!client) {
    client = new OAuth2Client(clientId);
    clientCache.set(clientId, client);
  }
  return client;
}

/**
 * Verify a Google Identity Services ID token (credential) against GOOGLE_CLIENT_ID
 * and ensure email_verified is true before trusting the profile.
 */
export async function verifyGoogleIdToken(credential, clientId) {
  const client = getOAuthClient(clientId);
  const ticket = await client.verifyIdToken({
    idToken: credential,
    audience: clientId,
  });

  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email) {
    throw new Error('Google ID token payload is incomplete.');
  }
  if (!payload.email_verified) {
    throw new Error('Google account email is not verified.');
  }

  return {
    sub: payload.sub,
    email: String(payload.email).trim().toLowerCase(),
    name: String(payload.name || '').trim(),
    picture: String(payload.picture || '').trim(),
  };
}
