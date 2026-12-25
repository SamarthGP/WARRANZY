/**
 * Normalize a raw phone string into canonical E.164-like digits, 10-digit local form,
 * and matchable formatting variants.
 */
export function normalizePhoneVariants(rawPhone, defaultCountryDigits = '91') {
  const digitsOnly = String(rawPhone || '')
    .replace(/\D/g, '')
    .replace(/^0+/, '');

  if (!digitsOnly || digitsOnly.length < 7) {
    return null;
  }

  const local10 =
    digitsOnly.length >= 10 ? digitsOnly.slice(-10) : digitsOnly;
  const e164Digits =
    digitsOnly.length === 10 && defaultCountryDigits
      ? `${defaultCountryDigits}${digitsOnly}`
      : digitsOnly;

  const formatted = `+${e164Digits}`;
  const variants = Array.from(
    new Set([e164Digits, local10, formatted].filter(Boolean))
  );

  return {
    e164Digits,
    local10,
    formatted,
    variants,
  };
}

/**
 * Check whether two phone values refer to the same user mobile number.
 */
export function phonesMatch(leftPhone, rightPhone) {
  const left =
    typeof leftPhone === 'object' && leftPhone?.local10
      ? leftPhone
      : normalizePhoneVariants(leftPhone);
  const right =
    typeof rightPhone === 'object' && rightPhone?.local10
      ? rightPhone
      : normalizePhoneVariants(rightPhone);

  if (!left || !right) return false;
  if (left.e164Digits === right.e164Digits) return true;
  if (left.local10.length >= 10 && right.local10.length >= 10) {
    return left.local10 === right.local10;
  }
  return false;
}

/**
 * Match formatted or unformatted occurrences of the user's phone number inside bill/email text.
 */
export function textMatchesPhone(text, phoneVariants) {
  if (!text || !phoneVariants?.local10) return false;
  const candidates = String(text).match(/\+?\d[\d\s().-]{6,18}\d/g) || [];
  for (const raw of candidates) {
    const clean = raw.replace(/\D/g, '').replace(/^0+/, '');
    if (!clean) continue;
    if (
      clean === phoneVariants.e164Digits ||
      clean === phoneVariants.local10 ||
      (phoneVariants.local10.length >= 10 &&
        clean.length <= 13 &&
        clean.endsWith(phoneVariants.local10))
    ) {
      return true;
    }
  }
  return false;
}
