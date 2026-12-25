/**
 * Lean Authentication API client.
 *
 * Delegates all email OTP, phone OTP, password reset, login, and signup flows
 * to /api/auth/* on the Express backend so secrets and OTP hashes stay server-side.
 */

const API_BASE = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '';

async function requestAuthJson(endpoint, { method = 'POST', body, token } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(
      'Unable to reach the auth server. Start the backend with "npm run server".'
    );
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    const err = new Error(
      data.message ||
        `Request failed (${response.status}). Check that the auth server is running.`
    );
    err.status = response.status;
    if (typeof data.retryAfter === 'number') {
      err.retryAfter = data.retryAfter;
    }
    throw err;
  }

  return data;
}

function postJson(endpoint, body) {
  return requestAuthJson(endpoint, { method: 'POST', body });
}

export function sendEmailOtp(email, purpose = 'login_otp') {
  return postJson('/api/auth/send-email-otp', {
    email: email.trim().toLowerCase(),
    purpose,
  });
}

export function verifyEmailOtp(email, code, purpose = 'login_otp') {
  return postJson('/api/auth/verify-email-otp', {
    email: email.trim().toLowerCase(),
    otp: code.trim(),
    purpose,
  });
}

export function sendPhoneOtp(countryCode, phoneNumber, purpose = 'signup_phone') {
  return postJson('/api/auth/send-phone-otp', {
    countryCode,
    phone: phoneNumber.replace(/\D/g, '').replace(/^0+/, ''),
    purpose,
  });
}

export function verifyPhoneOtp(
  countryCode,
  phoneNumber,
  code,
  purpose = 'signup_phone'
) {
  return postJson('/api/auth/verify-phone-otp', {
    countryCode,
    phone: phoneNumber.replace(/\D/g, '').replace(/^0+/, ''),
    otp: code.trim(),
    purpose,
  });
}

export function resetPassword({ email, resetToken, newPassword }) {
  return postJson('/api/auth/reset-password', {
    email: email.trim().toLowerCase(),
    resetToken,
    newPassword,
  });
}

export function signupUser(payload) {
  return postJson('/api/auth/signup', payload);
}

export function loginUser({ identifier, password }) {
  return postJson('/api/auth/login', { identifier, password });
}

export function loginWithGoogle(credential) {
  return postJson('/api/auth/google', { credential });
}

export function fetchCurrentProfile(token) {
  return requestAuthJson('/api/auth/me', { method: 'GET', token });
}

export function saveUserLocation(token, location) {
  return requestAuthJson('/api/auth/location', {
    method: 'PUT',
    token,
    body: { location },
  });
}

export function saveUserProfile(token, profile) {
  return requestAuthJson('/api/auth/profile', {
    method: 'PUT',
    token,
    body: profile,
  });
}

export async function initiateOAuth(provider) {
  const label = provider === 'google' ? 'Google' : 'Apple';
  return {
    provider,
    redirectReady: true,
    message: `Ready to redirect to ${label} OAuth consent screen.`,
  };
}
