import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { loginWithGoogle } from '../../services/authApi';
import {
  formatGoogleOAuthError,
  getConfiguredGoogleClientId,
  loadGoogleGsiScript,
} from '../../utils/googleGsi';

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

function AppleLogo() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43Zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45Z" />
    </svg>
  );
}

/**
 * Sleek divider + side-by-side Google (real GSI) & Apple OAuth buttons.
 */
export function SocialAuthButtons({
  loadingProvider,
  onOAuth,
  onAuthenticated,
  notice,
}) {
  const googleSlotRef = useRef(null);
  const onAuthRef = useRef(onAuthenticated);
  onAuthRef.current = onAuthenticated;

  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleReady, setGoogleReady] = useState(false);
  const [googleError, setGoogleError] = useState('');

  const googleClientId = getConfiguredGoogleClientId();

  useEffect(() => {
    if (!googleClientId) {
      setGoogleReady(false);
      return undefined;
    }

    let cancelled = false;
    loadGoogleGsiScript()
      .then((google) => {
        if (cancelled || !googleSlotRef.current) return;

        google.accounts.id.initialize({
          client_id: googleClientId,
          callback: async (response) => {
            if (!response?.credential) {
              setGoogleError('Google sign-in was cancelled or returned no token.');
              return;
            }
            setGoogleError('');
            setGoogleBusy(true);
            try {
              const res = await loginWithGoogle(response.credential);
              if (onAuthRef.current && res?.token) {
                onAuthRef.current({
                  token: res.token,
                  user: res.user,
                  initialScan: res.initialScan,
                });
              }
            } catch (err) {
              setGoogleError(
                err.message || 'Unable to verify Google account with server.'
              );
            } finally {
              setGoogleBusy(false);
            }
          },
        });

        googleSlotRef.current.innerHTML = '';
        const targetWidth = Math.max(
          200,
          Math.min(googleSlotRef.current.offsetWidth || 260, 400)
        );
        google.accounts.id.renderButton(googleSlotRef.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          width: targetWidth,
        });
        setGoogleReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setGoogleReady(false);
          setGoogleError(formatGoogleOAuthError(err, err.message));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [googleClientId]);

  const handleFallbackGoogleClick = () => {
    setGoogleError('');
    if (!googleClientId) {
      setGoogleError(
        'Google Sign-In is not configured. Set VITE_GOOGLE_CLIENT_ID in .env and restart Vite.'
      );
      return;
    }
    const currentOrigin =
      typeof window !== 'undefined' ? window.location?.origin || '' : '';
    if (
      currentOrigin &&
      currentOrigin !== 'http://localhost:5173' &&
      !googleReady
    ) {
      setGoogleError(formatGoogleOAuthError({ error: 'origin_mismatch' }));
      return;
    }
    if (!googleReady) {
      setGoogleError(
        `Google Sign-In could not initialize on "${currentOrigin || 'this origin'}". Verify http://localhost:5173 is in Google Cloud Authorized JavaScript origins or disable script blockers.`
      );
    }
  };

  const anyBusy = Boolean(loadingProvider) || googleBusy;

  return (
    <div className="social-section">
      <div className="divider-row" role="separator">
        <span className="divider-line" />
        <span className="divider-label">or continue with</span>
        <span className="divider-line" />
      </div>

      <div className="social-grid">
        <div className="oauth-google-wrap">
          <button
            type="button"
            className="btn-oauth btn-oauth--full"
            onClick={handleFallbackGoogleClick}
            disabled={anyBusy}
          >
            {googleBusy || loadingProvider === 'google' ? (
              <Loader2 className="spin" size={18} />
            ) : (
              <GoogleLogo />
            )}
            <span>{googleBusy ? 'Signing in...' : 'Continue with Google'}</span>
          </button>

          {googleClientId && !anyBusy && (
            <div
              ref={googleSlotRef}
              className="oauth-google-overlay"
              aria-hidden="true"
            />
          )}
        </div>

        <button
          type="button"
          className="btn-oauth"
          onClick={() => {
            setGoogleError('');
            onOAuth('apple');
          }}
          disabled={anyBusy}
        >
          {loadingProvider === 'apple' ? (
            <Loader2 className="spin" size={18} />
          ) : (
            <AppleLogo />
          )}
          <span>Continue with Apple</span>
        </button>
      </div>

      {googleError && (
        <p className="field-error field-error--center" role="alert">
          {googleError}
        </p>
      )}
      {!googleError && notice && (
        <p className="oauth-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
