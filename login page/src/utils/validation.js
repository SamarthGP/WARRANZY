const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_REGEX = /^[a-zA-Z][a-zA-Z\s'-]*$/;

/**
 * Validate first, middle, or last name fields.
 */
export function validateName(value, label, { required = true } = {}) {
  const trimmed = value.trim();
  if (!trimmed) {
    return required ? `${label} is required.` : '';
  }
  if (trimmed.length < 2) {
    return `${label} must be at least 2 characters.`;
  }
  if (!NAME_REGEX.test(trimmed)) {
    return `${label} can only contain letters, spaces, hyphens, or apostrophes.`;
  }
  return '';
}

/**
 * Validate email address format.
 */
export function validateEmail(value) {
  const trimmed = value.trim();
  if (!trimmed) {
    return 'Email ID is required.';
  }
  if (!EMAIL_REGEX.test(trimmed)) {
    return 'Enter a valid email address (e.g. name@domain.com).';
  }
  return '';
}

/**
 * Validate phone number digits based on country dial code.
 */
export function validatePhone(value, countryCode = '+91') {
  const digits = value.replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) {
    return 'Phone number is required.';
  }
  if (countryCode === '+91') {
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return 'Enter a valid 10-digit Indian mobile number.';
    }
    return '';
  }
  if (digits.length < 7 || digits.length > 14) {
    return 'Enter a valid phone number (7–14 digits).';
  }
  return '';
}

/**
 * Evaluate password strength and discrete requirement checks.
 */
export function evaluatePasswordStrength(password) {
  const checks = {
    minLength: password.length >= 8,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /\d/.test(password),
    hasSymbol: /[^A-Za-z0-9]/.test(password),
  };

  const metCount = [
    checks.minLength,
    checks.hasUpper && checks.hasLower,
    checks.hasNumber,
    checks.hasSymbol,
  ].filter(Boolean).length;

  const labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'];
  const tones = ['weak', 'weak', 'fair', 'good', 'strong'];

  return {
    score: password ? metCount : 0,
    label: password ? labels[metCount] : '',
    tone: password ? tones[metCount] : 'idle',
    checks,
    isAcceptable: checks.minLength && checks.hasUpper && checks.hasNumber,
  };
}

/**
 * Validate password field for signup submission.
 */
export function validatePassword(password) {
  if (!password) {
    return 'Password is required.';
  }
  const { checks } = evaluatePasswordStrength(password);
  if (!checks.minLength) {
    return 'Use at least 8 characters.';
  }
  if (!checks.hasUpper || !checks.hasNumber) {
    return 'Include an uppercase letter and a number.';
  }
  return '';
}

/**
 * Validate confirm password matches primary password.
 */
export function validateConfirmPassword(password, confirmPassword) {
  if (!confirmPassword) {
    return 'Please confirm your password.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }
  return '';
}
