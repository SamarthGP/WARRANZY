import { useCallback, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Loader2,
  Mail,
  Phone,
  Send,
  Sparkles,
} from 'lucide-react';
import { COUNTRY_CODES, DEFAULT_COUNTRY_CODE } from '../../constants/countries';
import { useOtpChannel } from '../../hooks/useOtpChannel';
import {
  initiateOAuth,
  loginUser,
  resetPassword,
  sendEmailOtp,
  sendPhoneOtp,
  verifyEmailOtp,
  verifyPhoneOtp,
} from '../../services/authApi';
import {
  evaluatePasswordStrength,
  validateConfirmPassword,
  validateEmail,
  validatePassword,
  validatePhone,
} from '../../utils/validation';
import { OtpVerificationInline } from './OtpVerificationInline';
import { PasswordField } from './PasswordField';
import { SocialAuthButtons } from './SocialAuthButtons';

/**
 * Glassmorphic Login card supporting:
 * 1. Standard Password Login (with eye toggle)
 * 2. "Login with OTP" via Brevo email OTP
 * 3. "Forgot password" via Brevo email OTP + signed reset token
 * Keeps Google & Apple OAuth options and Signup link intact across modes.
 */
export function LoginForm({ onSwitchToSignup, onAuthenticated }) {
  const [loginMode, setLoginMode] = useState('password'); // 'password' | 'otp' | 'forgot'

  // Standard password login state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Email / Phone for OTP Login & Forgot Password
  const [otpChannel, setOtpChannel] = useState('email'); // 'email' | 'phone'
  const [otpEmail, setOtpEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [otpCountryCode, setOtpCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [otpPhone, setOtpPhone] = useState('');
  const [phoneError, setPhoneError] = useState('');

  // Forgot password reset state
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [resetError, setResetError] = useState('');

  // Shared status / feedback
  const [error, setError] = useState('');
  const [bannerMessage, setBannerMessage] = useState('');
  const [status, setStatus] = useState('idle'); // idle | submitting | success
  const [authenticatedInfo, setAuthenticatedInfo] = useState(null);
  const [oauthLoading, setOauthLoading] = useState(null);
  const [oauthNotice, setOauthNotice] = useState('');

  // OTP channel for "Login with OTP"
  const requestLoginOtp = useCallback(
    () => sendEmailOtp(otpEmail, 'login_otp'),
    [otpEmail]
  );
  const confirmLoginOtp = useCallback(
    (code) => verifyEmailOtp(otpEmail, code, 'login_otp'),
    [otpEmail]
  );
  const handleLoginOtpVerified = useCallback(
    (result) => {
      const userObj = result?.user || {
        email: otpEmail.trim().toLowerCase(),
        fname: otpEmail.trim().split('@')[0],
        lname: '',
      };
      if (onAuthenticated && result?.token) {
        onAuthenticated({ token: result.token, user: userObj });
        return;
      }
      setAuthenticatedInfo({
        identity: otpEmail.trim().toLowerCase(),
        method: 'Email OTP',
        tokenType: result?.tokenType || 'session',
      });
      setStatus('success');
    },
    [onAuthenticated, otpEmail]
  );
  const loginOtp = useOtpChannel({
    requestOtp: requestLoginOtp,
    confirmOtp: confirmLoginOtp,
    onVerified: handleLoginOtpVerified,
  });

  // Phone OTP channel for "Login with OTP"
  const requestPhoneLoginOtp = useCallback(
    () => sendPhoneOtp(otpCountryCode, otpPhone, 'login_otp'),
    [otpCountryCode, otpPhone]
  );
  const confirmPhoneLoginOtp = useCallback(
    (code) => verifyPhoneOtp(otpCountryCode, otpPhone, code, 'login_otp'),
    [otpCountryCode, otpPhone]
  );
  const handlePhoneLoginOtpVerified = useCallback(
    (result) => {
      const formattedPhone = `${otpCountryCode}${otpPhone.replace(/\D/g, '').replace(/^0+/, '')}`;
      const userObj = result?.user || {
        phone: formattedPhone,
        fname: formattedPhone,
        lname: '',
      };
      if (onAuthenticated && result?.token) {
        onAuthenticated({ token: result.token, user: userObj });
        return;
      }
      setAuthenticatedInfo({
        identity: userObj.email || formattedPhone,
        method: 'Phone OTP',
        tokenType: result?.tokenType || 'session',
      });
      setStatus('success');
    },
    [onAuthenticated, otpCountryCode, otpPhone]
  );
  const phoneLoginOtp = useOtpChannel({
    requestOtp: requestPhoneLoginOtp,
    confirmOtp: confirmPhoneLoginOtp,
    onVerified: handlePhoneLoginOtpVerified,
  });

  // OTP channel for "Forgot password"
  const requestResetOtp = useCallback(
    () => sendEmailOtp(otpEmail, 'reset_password'),
    [otpEmail]
  );
  const confirmResetOtp = useCallback(
    (code) => verifyEmailOtp(otpEmail, code, 'reset_password'),
    [otpEmail]
  );
  const handleResetOtpVerified = useCallback((result) => {
    setResetToken(result?.token || '');
    setResetError('');
  }, []);
  const resetOtp = useOtpChannel({
    requestOtp: requestResetOtp,
    confirmOtp: confirmResetOtp,
    onVerified: handleResetOtpVerified,
  });

  const newPasswordStrength = useMemo(
    () => evaluatePasswordStrength(newPassword),
    [newPassword]
  );
  const newPasswordsMatch =
    Boolean(confirmNewPassword) && newPassword === confirmNewPassword;

  const switchLoginMode = (nextMode) => {
    setLoginMode(nextMode);
    setError('');
    setEmailError('');
    setPhoneError('');
    setResetError('');
    setBannerMessage('');
    if (nextMode !== 'otp') {
      loginOtp.reset();
      phoneLoginOtp.reset();
    }
    if (nextMode !== 'forgot') {
      resetOtp.reset();
      setResetToken('');
      setNewPassword('');
      setConfirmNewPassword('');
    }
    // Prefill email if user already typed an email into the password identifier field
    if (
      (nextMode === 'otp' || nextMode === 'forgot') &&
      !otpEmail &&
      identifier.includes('@')
    ) {
      setOtpEmail(identifier.trim());
    }
  };

  const handlePasswordLoginSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBannerMessage('');

    if (!identifier.trim() || !password) {
      setError('Enter your email/phone and password.');
      return;
    }

    setStatus('submitting');
    try {
      const res = await loginUser({ identifier: identifier.trim(), password });
      if (onAuthenticated && res?.token) {
        onAuthenticated({ token: res.token, user: res.user });
        return;
      }
      setAuthenticatedInfo({
        identity: identifier.trim(),
        method: 'Password',
        tokenType: 'session',
      });
      setStatus('success');
    } catch (err) {
      setError(err.message || 'Sign in failed.');
      setStatus('idle');
    }
  };

  const handleSendOtpForMode = async (channel) => {
    setError('');
    setBannerMessage('');
    const validationErr = validateEmail(otpEmail);
    if (validationErr) {
      setEmailError(validationErr);
      return;
    }
    setEmailError('');
    await channel.sendOtp();
  };

  const handleSendPhoneLoginOtp = async () => {
    setError('');
    setBannerMessage('');
    const validationErr = validatePhone(otpPhone, otpCountryCode);
    if (validationErr) {
      setPhoneError(validationErr);
      return;
    }
    setPhoneError('');
    await phoneLoginOtp.sendOtp();
  };

  const handleResetPasswordSubmit = async (e) => {
    e.preventDefault();
    setResetError('');

    const pwdErr = validatePassword(newPassword);
    if (pwdErr) {
      setResetError(pwdErr);
      return;
    }
    const confirmErr = validateConfirmPassword(newPassword, confirmNewPassword);
    if (confirmErr) {
      setResetError(confirmErr);
      return;
    }

    setStatus('submitting');
    try {
      const res = await resetPassword({
        email: otpEmail,
        resetToken,
        newPassword,
      });
      const savedEmail = otpEmail.trim().toLowerCase();
      setStatus('idle');
      switchLoginMode('password');
      setIdentifier(savedEmail);
      setPassword('');
      setBannerMessage(res.message || 'Password updated. You can now log in.');
    } catch (err) {
      setResetError(err.message || 'Unable to update password.');
      setStatus('idle');
    }
  };

  const handleOAuth = async (provider) => {
    setOauthLoading(provider);
    setOauthNotice('');
    try {
      const res = await initiateOAuth(provider);
      setOauthNotice(res.message);
    } finally {
      setOauthLoading(null);
    }
  };

  if (status === 'success' && authenticatedInfo) {
    return (
      <div className="success-card" role="status">
        <div className="success-icon-wrap">
          <CheckCircle2 size={32} />
        </div>
        <h2 className="success-title">Signed In</h2>
        <p className="success-subtitle">
          Authenticated as <strong>{authenticatedInfo.identity}</strong> via{' '}
          {authenticatedInfo.method}. Ready to mount your main application
          dashboard.
        </p>

        <div className="success-summary">
          <div>
            <span>Identity</span>
            <strong>{authenticatedInfo.identity}</strong>
          </div>
          <div>
            <span>Method</span>
            <strong>{authenticatedInfo.method}</strong>
          </div>
          <div>
            <span>Token Type</span>
            <code>{authenticatedInfo.tokenType}</code>
          </div>
        </div>

        <div className="success-actions">
          <button
            type="button"
            className="btn-signup"
            onClick={() => {
              setStatus('idle');
              setPassword('');
              setAuthenticatedInfo(null);
              loginOtp.reset();
            }}
          >
            <span>Back to Login</span>
          </button>
          <button
            type="button"
            className="btn-ghost-reset"
            onClick={onSwitchToSignup}
          >
            View Signup Page
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-form">
      <header className="form-header">
        <div className="form-eyebrow">
          <Sparkles size={13} />
          <span>
            {loginMode === 'password'
              ? 'Member sign in'
              : loginMode === 'otp'
                ? 'Passwordless sign in'
                : 'Account recovery'}
          </span>
        </div>

        <div className="login-header-row">
          <h2 className="form-title">
            {loginMode === 'password'
              ? 'Welcome back'
              : loginMode === 'otp'
                ? 'Login with OTP'
                : 'Reset your password'}
          </h2>

          {loginMode !== 'password' && (
            <button
              type="button"
              className="btn-back-mode"
              onClick={() => switchLoginMode('password')}
            >
              <ArrowLeft size={13} />
              <span>Use password</span>
            </button>
          )}
        </div>

        <p className="form-subtitle">
          {loginMode === 'password'
            ? 'Enter your verified email or phone number to continue.'
            : loginMode === 'otp'
              ? otpChannel === 'phone'
                ? 'Verify a 6-digit code sent to your mobile number.'
                : 'Receive a one-time 6-digit verification code in your inbox.'
              : 'Verify your email with a 6-digit OTP to set a new password.'}
        </p>
      </header>

      {bannerMessage && (
        <div className="inline-notice" role="status">
          <CheckCircle2 size={15} />
          <span>{bannerMessage}</span>
        </div>
      )}

      {/* MODE 1: STANDARD PASSWORD LOGIN */}
      {loginMode === 'password' && (
        <form className="auth-form" onSubmit={handlePasswordLoginSubmit} noValidate>
          <div className="form-line">
            <div className="field-group">
              <label htmlFor="login-identifier" className="field-label">
                Email ID or Phone Number
              </label>
              <div className={`input-shell ${error ? 'input-shell--error' : ''}`}>
                <Mail
                  className="input-leading-icon"
                  size={16}
                  aria-hidden="true"
                />
                <input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => {
                    setError('');
                    setIdentifier(e.target.value);
                  }}
                  placeholder="Enter your email-id or phone number"
                  autoComplete="username"
                  className="text-input text-input--leading"
                />
              </div>
            </div>
          </div>

          <div className="form-line">
            <PasswordField
              id="login-password"
              name="loginPassword"
              label="Password"
              value={password}
              placeholder="Enter your password"
              autoComplete="current-password"
              visible={showPassword}
              onToggleVisibility={() => setShowPassword((prev) => !prev)}
              onChange={(val) => {
                setError('');
                setPassword(val);
              }}
              error={error}
            />

            <div className="login-links-row">
              <button
                type="button"
                className="login-inline-action"
                onClick={() => switchLoginMode('otp')}
              >
                <KeyRound size={13} />
                <span>Login with OTP</span>
              </button>

              <button
                type="button"
                className="login-inline-link"
                onClick={() => switchLoginMode('forgot')}
              >
                Forgot password?
              </button>
            </div>
          </div>

          <div className="form-line submit-row">
            <button
              type="submit"
              className="btn-signup"
              disabled={
                status === 'submitting' || !identifier.trim() || !password
              }
            >
              {status === 'submitting' ? (
                <>
                  <Loader2 className="spin" size={18} />
                  <span>Signing In...</span>
                </>
              ) : (
                <>
                  <span>Log In</span>
                  <ArrowRight className="btn-signup__arrow" size={17} />
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* MODE 2: LOGIN WITH OTP (EMAIL / PHONE) */}
      {loginMode === 'otp' && (
        <div className="auth-form">
          <div className="otp-channel-tabs" role="tablist" aria-label="OTP login channel">
            <button
              type="button"
              role="tab"
              aria-selected={otpChannel === 'email'}
              className={`otp-channel-tab ${
                otpChannel === 'email' ? 'otp-channel-tab--active' : ''
              }`}
              onClick={() => {
                setOtpChannel('email');
                setPhoneError('');
                phoneLoginOtp.reset();
              }}
            >
              <Mail size={13} />
              <span>Email OTP</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={otpChannel === 'phone'}
              className={`otp-channel-tab ${
                otpChannel === 'phone' ? 'otp-channel-tab--active' : ''
              }`}
              onClick={() => {
                setOtpChannel('phone');
                setEmailError('');
                loginOtp.reset();
              }}
            >
              <Phone size={13} />
              <span>Phone OTP</span>
            </button>
          </div>

          {otpChannel === 'email' ? (
            <div className="form-line">
              <div className="field-group">
                <label htmlFor="otp-login-email" className="field-label">
                  Email ID
                </label>

                <div className="action-input-row">
                  <div
                    className={`input-shell input-shell--grow ${
                      emailError || (loginOtp.status === 'idle' && loginOtp.error)
                        ? 'input-shell--error'
                        : ''
                    }`}
                  >
                    <Mail
                      className="input-leading-icon"
                      size={16}
                      aria-hidden="true"
                    />
                    <input
                      id="otp-login-email"
                      type="email"
                      value={otpEmail}
                      onChange={(e) => {
                        setEmailError('');
                        setOtpEmail(e.target.value);
                        if (loginOtp.status !== 'idle') loginOtp.reset();
                      }}
                      placeholder="Enter your email-id"
                      autoComplete="email"
                      className="text-input text-input--leading"
                    />
                  </div>

                  <button
                    type="button"
                    className="btn-send-otp"
                    onClick={() => handleSendOtpForMode(loginOtp)}
                    disabled={
                      loginOtp.isBusy ||
                      loginOtp.countdown > 0 ||
                      !otpEmail.trim()
                    }
                  >
                    {loginOtp.status === 'sending' ? (
                      <>
                        <Loader2 className="spin" size={14} />
                        <span>Sending</span>
                      </>
                    ) : loginOtp.countdown > 0 ? (
                      <span>Wait {loginOtp.countdown}s</span>
                    ) : (
                      <>
                        <Send size={13} />
                        <span>{loginOtp.isPending ? 'Resend OTP' : 'Send OTP'}</span>
                      </>
                    )}
                  </button>
                </div>

                {emailError && (
                  <p className="field-error" role="alert">
                    {emailError}
                  </p>
                )}
                {!emailError && !loginOtp.isPending && loginOtp.error && (
                  <p className="field-error" role="alert">
                    {loginOtp.error}
                  </p>
                )}

                <OtpVerificationInline
                  channelLabel="Email login"
                  targetLabel={otpEmail.trim().toLowerCase()}
                  otpState={loginOtp}
                  onResend={() => handleSendOtpForMode(loginOtp)}
                  verifyLabel="Verify & Log In"
                />
              </div>
            </div>
          ) : (
            <div className="form-line">
              <div className="field-group">
                <label htmlFor="otp-login-phone" className="field-label">
                  Phone Number
                </label>

                <div className="action-input-row">
                  <div
                    className={`input-shell input-shell--grow phone-shell ${
                      phoneError ||
                      (phoneLoginOtp.status === 'idle' && phoneLoginOtp.error)
                        ? 'input-shell--error'
                        : ''
                    }`}
                  >
                    <select
                      id="otp-login-country-code"
                      name="otpCountryCode"
                      aria-label="Country code"
                      value={otpCountryCode}
                      onChange={(e) => {
                        setPhoneError('');
                        setOtpCountryCode(e.target.value);
                        if (phoneLoginOtp.status !== 'idle') phoneLoginOtp.reset();
                      }}
                      className="country-select"
                    >
                      {COUNTRY_CODES.map((c) => (
                        <option key={`${c.iso}-${c.code}`} value={c.code}>
                          {c.iso} {c.code}
                        </option>
                      ))}
                    </select>

                    <span className="phone-divider" aria-hidden="true" />

                    <Phone
                      className="input-leading-icon input-leading-icon--phone"
                      size={15}
                      aria-hidden="true"
                    />
                    <input
                      id="otp-login-phone"
                      type="tel"
                      inputMode="tel"
                      value={otpPhone}
                      onChange={(e) => {
                        setPhoneError('');
                        setOtpPhone(e.target.value.replace(/[^\d\s-]/g, ''));
                        if (phoneLoginOtp.status !== 'idle') phoneLoginOtp.reset();
                      }}
                      placeholder="Enter your phone number"
                      autoComplete="tel-national"
                      className="text-input text-input--phone"
                    />
                  </div>

                  <button
                    type="button"
                    className="btn-send-otp"
                    onClick={handleSendPhoneLoginOtp}
                    disabled={
                      phoneLoginOtp.isBusy ||
                      phoneLoginOtp.countdown > 0 ||
                      !otpPhone.trim()
                    }
                  >
                    {phoneLoginOtp.status === 'sending' ? (
                      <>
                        <Loader2 className="spin" size={14} />
                        <span>Sending</span>
                      </>
                    ) : phoneLoginOtp.countdown > 0 ? (
                      <span>Wait {phoneLoginOtp.countdown}s</span>
                    ) : (
                      <>
                        <Send size={13} />
                        <span>
                          {phoneLoginOtp.isPending ? 'Resend OTP' : 'Send OTP'}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                {phoneError && (
                  <p className="field-error" role="alert">
                    {phoneError}
                  </p>
                )}
                {!phoneError &&
                  !phoneLoginOtp.isPending &&
                  phoneLoginOtp.error && (
                    <p className="field-error" role="alert">
                      {phoneLoginOtp.error}
                    </p>
                  )}

                <OtpVerificationInline
                  channelLabel="Phone login"
                  targetLabel={`${otpCountryCode} ${otpPhone}`}
                  otpState={phoneLoginOtp}
                  onResend={handleSendPhoneLoginOtp}
                  verifyLabel="Verify & Log In"
                  showGeneratedOtp
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODE 3: FORGOT PASSWORD VIA EMAIL OTP (BREVO) */}
      {loginMode === 'forgot' && (
        <form
          className="auth-form"
          onSubmit={handleResetPasswordSubmit}
          noValidate
        >
          <div className="form-line">
            <div className="field-group">
              <div className="field-label-row">
                <label htmlFor="reset-email" className="field-label">
                  Account Email ID
                </label>
                {resetOtp.isVerified && (
                  <span className="verified-badge">
                    <CheckCircle2 size={12} />
                    <span>Verified</span>
                  </span>
                )}
              </div>

              <div className="action-input-row">
                <div
                  className={`input-shell input-shell--grow ${
                    emailError || (resetOtp.status === 'idle' && resetOtp.error)
                      ? 'input-shell--error'
                      : ''
                  } ${resetOtp.isVerified ? 'input-shell--verified' : ''}`}
                >
                  <Mail
                    className="input-leading-icon"
                    size={16}
                    aria-hidden="true"
                  />
                  <input
                    id="reset-email"
                    type="email"
                    value={otpEmail}
                    onChange={(e) => {
                      setEmailError('');
                      setOtpEmail(e.target.value);
                      if (resetOtp.status !== 'idle') {
                        resetOtp.reset();
                        setResetToken('');
                      }
                    }}
                    readOnly={resetOtp.isVerified}
                    placeholder="Enter your email-id"
                    autoComplete="email"
                    className="text-input text-input--leading"
                  />
                </div>

                {!resetOtp.isVerified && (
                  <button
                    type="button"
                    className="btn-send-otp"
                    onClick={() => handleSendOtpForMode(resetOtp)}
                    disabled={
                      resetOtp.isBusy ||
                      resetOtp.countdown > 0 ||
                      !otpEmail.trim()
                    }
                  >
                    {resetOtp.status === 'sending' ? (
                      <>
                        <Loader2 className="spin" size={14} />
                        <span>Sending</span>
                      </>
                    ) : resetOtp.countdown > 0 ? (
                      <span>Wait {resetOtp.countdown}s</span>
                    ) : (
                      <>
                        <Send size={13} />
                        <span>
                          {resetOtp.isPending ? 'Resend OTP' : 'Send OTP'}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {emailError && (
                <p className="field-error" role="alert">
                  {emailError}
                </p>
              )}
              {!emailError && !resetOtp.isPending && resetOtp.error && (
                <p className="field-error" role="alert">
                  {resetOtp.error}
                </p>
              )}

              <OtpVerificationInline
                channelLabel="Password reset"
                targetLabel={otpEmail.trim().toLowerCase()}
                otpState={resetOtp}
                onResend={() => handleSendOtpForMode(resetOtp)}
                verifyLabel="Verify Code"
              />
            </div>
          </div>

          {resetOtp.isVerified && resetToken && (
            <>
              <div className="form-line">
                <PasswordField
                  id="reset-new-password"
                  name="newPassword"
                  label="New Password"
                  value={newPassword}
                  placeholder="Create a strong new password"
                  autoComplete="new-password"
                  visible={showNewPassword}
                  onToggleVisibility={() =>
                    setShowNewPassword((prev) => !prev)
                  }
                  onChange={(val) => {
                    setResetError('');
                    setNewPassword(val);
                  }}
                  strength={newPasswordStrength}
                />
              </div>

              <div className="form-line">
                <PasswordField
                  id="reset-confirm-password"
                  name="confirmNewPassword"
                  label="Confirm New Password"
                  value={confirmNewPassword}
                  placeholder="Re-enter your new password"
                  autoComplete="new-password"
                  visible={showConfirmNewPassword}
                  onToggleVisibility={() =>
                    setShowConfirmNewPassword((prev) => !prev)
                  }
                  onChange={(val) => {
                    setResetError('');
                    setConfirmNewPassword(val);
                  }}
                  error={resetError}
                  matchBadge={newPasswordsMatch && !resetError}
                />
              </div>

              <div className="form-line submit-row">
                <button
                  type="submit"
                  className="btn-signup"
                  disabled={
                    status === 'submitting' ||
                    !newPassword ||
                    !confirmNewPassword
                  }
                >
                  {status === 'submitting' ? (
                    <>
                      <Loader2 className="spin" size={18} />
                      <span>Updating Password...</span>
                    </>
                  ) : (
                    <>
                      <span>Reset Password</span>
                      <ArrowRight className="btn-signup__arrow" size={17} />
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {/* Google & Apple OAuth options preserved */}
      <div className="form-line">
        <SocialAuthButtons
          loadingProvider={oauthLoading}
          onOAuth={handleOAuth}
          onAuthenticated={onAuthenticated}
          notice={oauthNotice}
        />
      </div>

      <p className="auth-footer">
        Don&apos;t have an account?{' '}
        <button
          type="button"
          className="auth-switch-link"
          onClick={onSwitchToSignup}
        >
          Sign up
        </button>
      </p>
    </div>
  );
}
