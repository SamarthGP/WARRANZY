import { useRef } from 'react';
import { Check, Loader2, MailCheck, RefreshCw } from 'lucide-react';

/**
 * Inline 6-digit OTP verification drawer with individual digit cells,
 * keyboard navigation, paste handling, countdown timer, and resend action.
 */
export function OtpVerificationInline({
  channelLabel,
  targetLabel,
  otpState,
  onResend,
  verifyLabel = 'Verify',
  showGeneratedOtp = false,
}) {
  const inputRefs = useRef([]);

  if (!otpState.isPending) {
    return null;
  }

  const digits = Array.from({ length: 6 }, (_, i) => otpState.otp[i] || '');

  const updateDigitAt = (index, rawChar) => {
    const digit = rawChar.replace(/\D/g, '').slice(-1);
    const nextDigits = [...digits];
    nextDigits[index] = digit;
    const joined = nextDigits.join('');
    otpState.setOtp(joined);

    if (digit && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index, event) => {
    if (event.key === 'Backspace') {
      if (digits[index]) {
        const nextDigits = [...digits];
        nextDigits[index] = '';
        otpState.setOtp(nextDigits.join(''));
      } else if (index > 0) {
        inputRefs.current[index - 1]?.focus();
      }
    } else if (event.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < 5) {
      inputRefs.current[index + 1]?.focus();
    } else if (event.key === 'Enter' && otpState.otp.length === 6) {
      event.preventDefault();
      otpState.verifyOtp();
    }
  };

  const handlePaste = (event) => {
    event.preventDefault();
    const pasted = event.clipboardData
      .getData('text')
      .replace(/\D/g, '')
      .slice(0, 6);
    if (!pasted) return;
    otpState.setOtp(pasted);
    const focusIdx = Math.min(pasted.length, 5);
    inputRefs.current[focusIdx]?.focus();
  };

  return (
    <>
      <div
        className="otp-drawer"
        role="region"
        aria-label={`${channelLabel} OTP verification`}
      >
        <div className="otp-drawer__header">
          <span className="otp-drawer__prompt">
            Enter 6-digit code sent to <strong>{targetLabel}</strong>
          </span>
        </div>

        {otpState.statusMessage && (
          <p className="otp-status-note">
            <MailCheck size={13} aria-hidden="true" />
            <span>{otpState.statusMessage}</span>
          </p>
        )}

        <div className="otp-drawer__controls">
          <div className="otp-boxes" onPaste={handlePaste}>
            {digits.map((digit, index) => (
              <input
                key={index}
                ref={(el) => {
                  inputRefs.current[index] = el;
                }}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={1}
                aria-label={`${channelLabel} OTP digit ${index + 1}`}
                className={`otp-box ${digit ? 'otp-box--filled' : ''} ${
                  otpState.error ? 'otp-box--error' : ''
                }`}
                value={digit}
                onChange={(e) => updateDigitAt(index, e.target.value)}
                onKeyDown={(e) => handleKeyDown(index, e)}
                disabled={otpState.status === 'verifying'}
              />
            ))}
          </div>

          <div className="otp-drawer__actions">
            <button
              type="button"
              className="btn-verify-otp"
              onClick={() => otpState.verifyOtp()}
              disabled={otpState.otp.length !== 6 || otpState.isBusy}
            >
              {otpState.status === 'verifying' ? (
                <>
                  <Loader2 className="spin" size={14} />
                  <span>Verifying</span>
                </>
              ) : (
                <>
                  <Check size={14} />
                  <span>{verifyLabel}</span>
                </>
              )}
            </button>

            {otpState.countdown > 0 ? (
              <span className="otp-countdown">Resend in {otpState.countdown}s</span>
            ) : (
              <button
                type="button"
                className="btn-resend-otp"
                onClick={onResend}
                disabled={otpState.isBusy}
              >
                <RefreshCw size={12} />
                <span>Resend</span>
              </button>
            )}
          </div>
        </div>

        {otpState.error && (
          <p className="field-error" role="alert">
            {otpState.error}
          </p>
        )}
      </div>

      {showGeneratedOtp && otpState.displayOtp && (
        <p className="otp-inline-display" role="status" aria-live="polite">
          OTP: {otpState.displayOtp}
        </p>
      )}
    </>
  );
}
