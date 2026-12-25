import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Reusable hook managing an inline 6-digit OTP verification flow
 * (sending, server-synced cooldown timer, resend, verifying, verified badge, and reset).
 */
export function useOtpChannel({ requestOtp, confirmOtp, onVerified }) {
  const [status, setStatus] = useState('idle'); // idle | sending | pending | verifying | verified
  const statusRef = useRef(status);
  statusRef.current = status;

  const [otp, setOtp] = useState('');
  const [displayOtp, setDisplayOtp] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [verificationData, setVerificationData] = useState(null);

  useEffect(() => {
    if (countdown <= 0) return undefined;
    const timerId = setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timerId);
  }, [countdown]);

  const sendOtp = useCallback(async () => {
    const wasPending = statusRef.current === 'pending';
    setError('');
    setStatusMessage('');
    setStatus('sending');

    try {
      const result = await requestOtp();
      setOtp('');
      setDisplayOtp(result?.otp ? String(result.otp) : '');
      setCountdown(result.expiresIn ?? 45);
      setStatusMessage(result.message || '');
      setStatus('pending');
      return true;
    } catch (err) {
      if (typeof err.retryAfter === 'number') {
        setCountdown(err.retryAfter);
      }
      setError(err.message || 'Unable to send OTP. Try again.');
      setStatus(wasPending ? 'pending' : 'idle');
      return false;
    }
  }, [requestOtp]);

  const verifyOtp = useCallback(
    async (codeOverride) => {
      const targetCode = (codeOverride ?? otp).trim();
      if (targetCode.length !== 6) {
        setError('Enter the complete 6-digit code.');
        return false;
      }

      setError('');
      setStatus('verifying');
      try {
        const result = await confirmOtp(targetCode);
        setStatus('verified');
        setDisplayOtp('');
        setCountdown(0);
        setStatusMessage(result?.message || 'Verified.');
        setVerificationData(result || null);
        if (onVerified) {
          onVerified(result);
        }
        return true;
      } catch (err) {
        setError(err.message || 'Verification failed.');
        setStatus('pending');
        return false;
      }
    },
    [confirmOtp, onVerified, otp]
  );

  const reset = useCallback(() => {
    setStatus('idle');
    setOtp('');
    setDisplayOtp('');
    setCountdown(0);
    setError('');
    setStatusMessage('');
    setVerificationData(null);
  }, []);

  const updateOtp = useCallback((nextVal) => {
    setError('');
    setOtp(nextVal);
  }, []);

  return useMemo(
    () => ({
      status,
      otp,
      displayOtp,
      setOtp: updateOtp,
      countdown,
      error,
      statusMessage,
      verificationData,
      isVerified: status === 'verified',
      isPending: status === 'pending' || status === 'verifying',
      isBusy: status === 'sending' || status === 'verifying',
      sendOtp,
      verifyOtp,
      reset,
    }),
    [
      countdown,
      displayOtp,
      error,
      otp,
      reset,
      sendOtp,
      status,
      statusMessage,
      updateOtp,
      verificationData,
      verifyOtp,
    ]
  );
}
