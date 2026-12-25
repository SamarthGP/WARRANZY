const GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const PLACEHOLDER_CLIENT_ID = 'your_copied_client_id.apps.googleusercontent.com';

let scriptPromise = null;

export function getConfiguredGoogleClientId() {
  const id = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (!id || id === PLACEHOLDER_CLIENT_ID) return '';
  return id;
}

export function formatGoogleOAuthError(errOrCode, fallbackMessage = 'Google authorization failed.') {
  const code = String(errOrCode?.error || errOrCode?.type || '').toLowerCase();
  const desc = String(errOrCode?.error_description || errOrCode?.message || '');
  const combined = `${code} ${desc}`.toLowerCase();
  const currentOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173';

  if (
    combined.includes('origin_mismatch') ||
    combined.includes('idpiframe_initialization_failed') ||
    combined.includes('redirect_uri_mismatch') ||
    combined.includes('unauthorized_client') ||
    combined.includes('origin is not allowed')
  ) {
    return `Google OAuth origin mismatch for "${currentOrigin}". Open the app at http://localhost:5173 or add "${currentOrigin}" under Google Cloud Console → Credentials → Authorized JavaScript origins.`;
  }
  if (combined.includes('popup_failed_to_open')) {
    return 'Google sign-in popup was blocked by your browser. Allow popups for this site and try again.';
  }
  if (combined.includes('popup_closed')) {
    return 'Google authorization window was closed before completing sign-in.';
  }
  return desc || errOrCode?.error || fallbackMessage;
}

/**
 * Lazily load Google Identity Services (gsi/client) once per page session.
 */
export function loadGoogleGsiScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Sign-In requires a browser environment.'));
  }
  if (window.google?.accounts?.id) {
    return Promise.resolve(window.google);
  }
  if (scriptPromise) {
    return scriptPromise;
  }

  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GSI_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(window.google), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error('Unable to load Google Sign-In script.')),
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GSI_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.id) {
        resolve(window.google);
      } else {
        scriptPromise = null;
        reject(new Error('Google Sign-In failed to initialize.'));
      }
    };
    script.onerror = () => {
      scriptPromise = null;
      reject(
        new Error(
          'Unable to load Google Sign-In script. Check network or ad-blocker settings.'
        )
      );
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

/**
 * Request a short-lived Gmail read-only OAuth access token via Google Identity Services.
 * @param {string} [loginHint]
 */
export async function requestGmailReadonlyToken(loginHint = '') {
  const clientId = getConfiguredGoogleClientId();
  if (!clientId) {
    throw new Error(
      'Google Client ID is not configured. Set VITE_GOOGLE_CLIENT_ID in .env.'
    );
  }

  const google = await loadGoogleGsiScript();
  if (!google?.accounts?.oauth2) {
    throw new Error('Google OAuth2 client is unavailable in this browser.');
  }

  return new Promise((resolve, reject) => {
    const tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/gmail.readonly',
      ...(loginHint ? { hint: loginHint } : {}),
      callback: (resp) => {
        if (resp?.error || !resp?.access_token) {
          reject(
            new Error(
              formatGoogleOAuthError(resp, 'Gmail read-only access was not granted.')
            )
          );
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(
          new Error(
            formatGoogleOAuthError(err, 'Google authorization window closed.')
          )
        );
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
}

/**
 * Request a short-lived Gmail send OAuth access token (`gmail.send`) via Google Identity Services
 * so warranty claim emails are sent directly from the user's own Gmail account.
 * @param {string} [loginHint]
 */
export async function requestGmailSendToken(loginHint = '') {
  const clientId = getConfiguredGoogleClientId();
  if (!clientId) {
    throw new Error(
      'Google Client ID is not configured. Set VITE_GOOGLE_CLIENT_ID in .env.'
    );
  }

  const google = await loadGoogleGsiScript();
  if (!google?.accounts?.oauth2) {
    throw new Error('Google OAuth2 client is unavailable in this browser.');
  }

  return new Promise((resolve, reject) => {
    const tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/gmail.send',
      ...(loginHint ? { hint: loginHint } : {}),
      callback: (resp) => {
        if (resp?.error || !resp?.access_token) {
          reject(
            new Error(
              formatGoogleOAuthError(resp, 'Gmail send permission was not granted.')
            )
          );
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(
          new Error(
            formatGoogleOAuthError(err, 'Google authorization window closed.')
          )
        );
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
}
