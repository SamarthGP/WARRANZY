const GSI_URL = 'https://accounts.google.com/gsi/client';
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const PLACEHOLDER_ID = 'your_copied_client_id.apps.googleusercontent.com';

let gsiLoadPromise = null;

export function getGoogleClientId() {
  const id = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (!id || id === PLACEHOLDER_ID) return '';
  return id;
}

function loadGsiScript() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve(window.google);
  }
  if (gsiLoadPromise) return gsiLoadPromise;

  gsiLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GSI_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(window.google), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error('Failed to load Google OAuth script.')),
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GSI_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.google);
    script.onerror = () => {
      gsiLoadPromise = null;
      reject(new Error('Unable to load Google OAuth script.'));
    };
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

/**
 * Request a short-lived Gmail readonly OAuth access token via Google Identity Services.
 */
export async function requestGmailReadonlyToken() {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error(
      'Set VITE_GOOGLE_CLIENT_ID in fetch-bills/.env to connect your Gmail account.'
    );
  }

  const google = await loadGsiScript();
  if (!google?.accounts?.oauth2) {
    throw new Error('Google OAuth2 client unavailable in this browser.');
  }

  return new Promise((resolve, reject) => {
    const tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GMAIL_READONLY_SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(
            new Error(
              resp.error_description ||
                resp.error ||
                'Gmail authorization was cancelled.'
            )
          );
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || 'Google popup closed or blocked.'));
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
}
