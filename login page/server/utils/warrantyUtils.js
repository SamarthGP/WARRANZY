/**
 * Shared warranty date calculation and status classification helpers.
 */

export const WARRANTY_CATEGORIES = [
  'Electronics',
  'Appliances',
  'Vehicles',
  'Gadgets',
  'Home & Furniture',
  'Other',
];

export const EXPIRING_SOON_DAYS = 30;

export const ALLOWED_SOURCE_TYPES = new Set([
  'gmail',
  'forwarded',
  'upload',
  'paste',
  'merchant_api',
  'app_bill',
  'manual',
]);

/**
 * Normalize a warranty sourceType against the supported multi-channel values.
 */
export function normalizeSourceType(value, fallback = 'manual') {
  const clean = String(value || '').trim().toLowerCase();
  return ALLOWED_SOURCE_TYPES.has(clean) ? clean : fallback;
}

/**
 * Calculate ISO expiry date (YYYY-MM-DD) from purchaseDate and duration.
 */
export function calculateExpiryDate(purchaseDate, durationValue, durationUnit) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(purchaseDate || '').trim());
  if (!match) return '';

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const count = Number(durationValue);
  if (!Number.isFinite(count) || count <= 0) return '';

  const monthsToAdd = durationUnit === 'years' ? count * 12 : count;
  const targetMonthIndex = month + monthsToAdd;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;

  // Clamp day to end of target month (e.g. Jan 31 + 1 month -> Feb 28/29)
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  const mm = String(normalizedMonth + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

/**
 * Resolve consistent `{ durationValue, durationUnit, warrantyDurationMonths }`
 * from any combination of years/months inputs.
 */
export function resolveDurationFields({
  durationValue,
  durationUnit,
  warrantyDurationMonths,
} = {}) {
  const unit = String(durationUnit || '').trim().toLowerCase() === 'years' ? 'years' : 'months';
  const rawVal = Number(durationValue);
  const rawMonths = Number(warrantyDurationMonths);

  if (unit === 'years' && Number.isFinite(rawVal) && rawVal > 0) {
    const cleanYears = Math.round(rawVal);
    return {
      durationValue: cleanYears,
      durationUnit: 'years',
      warrantyDurationMonths: cleanYears * 12,
    };
  }

  const months =
    (Number.isFinite(rawMonths) && rawMonths > 0 ? Math.round(rawMonths) : 0) ||
    (Number.isFinite(rawVal) && rawVal > 0
      ? Math.round(unit === 'years' ? rawVal * 12 : rawVal)
      : 12);

  if (unit === 'years' && months >= 12 && months % 12 === 0) {
    return {
      durationValue: months / 12,
      durationUnit: 'years',
      warrantyDurationMonths: months,
    };
  }

  return {
    durationValue: months,
    durationUnit: 'months',
    warrantyDurationMonths: months,
  };
}

/**
 * Return local YYYY-MM-DD calendar date (never shifts to yesterday in IST early hours).
 */
export function getTodayLocalIso(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Classify warranty status relative to today's local calendar date.
 * Returns { status: 'active' | 'expiring_soon' | 'expired', daysRemaining }
 */
export function evaluateWarrantyStatus(expiryDate, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiryDate || '').trim());
  if (!match) {
    return { status: 'expired', daysRemaining: 0 };
  }

  const expiryUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const todayLocal = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const daysRemaining = Math.round((expiryUtc - todayLocal) / 86_400_000);

  if (daysRemaining < 0) {
    return { status: 'expired', daysRemaining };
  }
  if (daysRemaining <= EXPIRING_SOON_DAYS) {
    return { status: 'expiring_soon', daysRemaining };
  }
  return { status: 'active', daysRemaining };
}

/**
 * Bucket warranty urgency for tiered dashboard reminder views (1d, 7d, 30d, expired).
 */
export function getUrgencyTier(status, daysRemaining) {
  if (status === 'expired' || daysRemaining < 0) return 'expired';
  if (daysRemaining <= 1) return '1d';
  if (daysRemaining <= 7) return '7d';
  if (daysRemaining <= EXPIRING_SOON_DAYS) return '30d';
  return 'active';
}

const PLACEHOLDER_IDENTIFIERS = new Set([
  'number',
  'no',
  'na',
  'n/a',
  'none',
  'null',
  'nil',
  'undefined',
  'unknown',
  'tbd',
  'pending',
  'missing',
  'notprovided',
  'notavailable',
  'notapplicable',
  'serial',
  'serialno',
  'serialnumber',
  'model',
  'modelno',
  'modelnumber',
  'invoice',
  'invoiceno',
  'invoicenumber',
  'order',
  'orderid',
  'orderno',
  'ordernumber',
]);

/**
 * Strip placeholder tokens (e.g. "#number", "n/a", "unknown") from extracted IDs/serials.
 */
export function sanitizeWarrantyIdentifier(value) {
  const cleaned = String(value || '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';

  const collapsed = cleaned.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!collapsed || collapsed.length < 2) return '';
  if (PLACEHOLDER_IDENTIFIERS.has(collapsed) || PLACEHOLDER_IDENTIFIERS.has(cleaned.toLowerCase())) {
    return '';
  }
  if (/^0+$/.test(collapsed)) return '';
  if (/^\d+(?:\.\d+)?\s*(?:w|kw|v|hz|ml|l|kg|gm|g|gb|tb|mb|mah|ton|tons|inch|mm|cm)$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Lowercase text and collapse punctuation/whitespace for resilient matching.
 */
export function collapseNormalizedText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalize an identifier for composite key comparisons.
 */
export function normalizeIdentifierKey(value) {
  const clean = sanitizeWarrantyIdentifier(value);
  return clean ? clean.toLowerCase().replace(/[^a-z0-9]+/g, '') : '';
}

/**
 * Extract primary and fallback deduplication descriptors for a warranty record.
 */
export function getWarrantyDedupKeys(record = {}) {
  const ownerEmail = String(record.ownerEmail || '').trim().toLowerCase();
  const sourceEmailId = String(record.sourceEmailId || '').trim().toLowerCase();
  const sourceBillId = String(record.sourceBillId || '').trim().toLowerCase();
  const orderId = normalizeIdentifierKey(record.orderId);
  const invoiceNumber = normalizeIdentifierKey(record.invoiceNumber);
  const rawSerial = sanitizeWarrantyIdentifier(record.serialOrModel || record.serialNumber);
  const serialOrModel = rawSerial && rawSerial.length >= 4 ? normalizeIdentifierKey(rawSerial) : '';
  const brand = collapseNormalizedText(record.brand);
  const productName = collapseNormalizedText(record.productName);
  const effectiveBrand = brand && brand !== 'unknown' ? brand : '';
  const fallbackKey = productName
    ? `${effectiveBrand || 'unknown'}::${productName}`
    : '';

  return {
    ownerEmail,
    sourceEmailId,
    sourceBillId,
    orderId,
    invoiceNumber,
    serialOrModel,
    brand: effectiveBrand,
    productName,
    fallbackKey,
  };
}

/**
 * Determine whether two warranties for the same user represent the same item/bill.
 */
export function areWarrantiesDuplicate(existing, candidate) {
  const a = getWarrantyDedupKeys(existing);
  const b = getWarrantyDedupKeys(candidate);

  if (a.ownerEmail && b.ownerEmail && a.ownerEmail !== b.ownerEmail) {
    return false;
  }

  if (a.sourceEmailId && b.sourceEmailId && a.sourceEmailId === b.sourceEmailId) {
    return true;
  }
  if (a.sourceBillId && b.sourceBillId && a.sourceBillId === b.sourceBillId) {
    return true;
  }

  if (a.orderId && b.orderId && a.invoiceNumber && b.invoiceNumber) {
    if (a.orderId === b.orderId && a.invoiceNumber === b.invoiceNumber) {
      return true;
    }
  }
  if (a.serialOrModel && b.serialOrModel) {
    return a.serialOrModel === b.serialOrModel;
  }
  if (a.orderId && b.orderId) {
    return a.orderId === b.orderId;
  }
  if (a.invoiceNumber && b.invoiceNumber) {
    return a.invoiceNumber === b.invoiceNumber;
  }

  // Do not collapse distinct products that only match by fallback if primary IDs are absent on one side
  // Wait: match when product + brand match cleanly, unless one side has conflicting explicit IDs (already returned false above)
  if (!a.productName || !b.productName || a.productName !== b.productName) {
    return false;
  }

  if (a.brand && b.brand) {
    return a.brand === b.brand;
  }

  // If one brand is Unknown/empty, allow fallback match when the known brand appears in the product name or both are empty
  const knownBrand = a.brand || b.brand;
  if (!knownBrand) return true;
  return a.productName.split(' ').includes(knownBrand);
}

/**
 * Score record completeness so deduplication keeps the richest record.
 */
export function scoreWarrantyCompleteness(record = {}) {
  let score = 0;
  if (record.receipt?.fileName || record.hasReceipt) score += 50;
  if (sanitizeWarrantyIdentifier(record.orderId)) score += 30;
  if (sanitizeWarrantyIdentifier(record.invoiceNumber)) score += 25;
  const validSerial = sanitizeWarrantyIdentifier(record.serialOrModel || record.serialNumber);
  if (validSerial && validSerial.length >= 4) score += 20;

  if (/^\d{4}-\d{2}-\d{2}$/.test(String(record.purchaseDate || ''))) {
    score += 5;
    const createdDay = String(record.createdAt || '').slice(0, 10);
    if (createdDay && record.purchaseDate !== createdDay) {
      score += 15;
    }
  }
  if (record.phoneNumber) score += 5;
  if (record.brand && String(record.brand).trim().toLowerCase() !== 'unknown') score += 5;
  if (String(record.productName || '').trim().length >= 16) score += 10;
  if (Array.isArray(record.claimHistory) && record.claimHistory.length > 0) score += 15;
  if (record.notes) score += 3;
  if (record.sourceBillId || record.sourceEmailId) score += 2;
  return score;
}

/**
 * Clean placeholder identifiers on a record and enrich any missing fields from a duplicate copy.
 */
export function mergeWarrantyFields(winner, redundant) {
  let changed = false;
  const next = { ...winner };

  const cleanWinnerOrder = sanitizeWarrantyIdentifier(next.orderId);
  const cleanWinnerInvoice = sanitizeWarrantyIdentifier(next.invoiceNumber);
  const cleanWinnerSerial = sanitizeWarrantyIdentifier(next.serialOrModel || next.serialNumber);

  if (cleanWinnerOrder !== (next.orderId || '')) {
    next.orderId = cleanWinnerOrder;
    changed = true;
  }
  if (cleanWinnerInvoice !== (next.invoiceNumber || '')) {
    next.invoiceNumber = cleanWinnerInvoice;
    changed = true;
  }
  if (cleanWinnerSerial !== (next.serialOrModel || '')) {
    next.serialOrModel = cleanWinnerSerial;
    changed = true;
  }
  if (cleanWinnerSerial !== (next.serialNumber || '')) {
    next.serialNumber = cleanWinnerSerial;
    changed = true;
  }

  if (!redundant || typeof redundant !== 'object') {
    return { record: next, changed };
  }

  const redOrder = sanitizeWarrantyIdentifier(redundant.orderId);
  const redInvoice = sanitizeWarrantyIdentifier(redundant.invoiceNumber);
  const redSerial = sanitizeWarrantyIdentifier(redundant.serialOrModel || redundant.serialNumber);

  if (!next.orderId && redOrder) {
    next.orderId = redOrder;
    changed = true;
  }
  if (!next.invoiceNumber && redInvoice) {
    next.invoiceNumber = redInvoice;
    changed = true;
  }
  if (!next.serialOrModel && redSerial) {
    next.serialOrModel = redSerial;
    next.serialNumber = redSerial;
    changed = true;
  }
  if (!next.phoneNumber && redundant.phoneNumber) {
    next.phoneNumber = redundant.phoneNumber;
    changed = true;
  }
  if (
    (!next.brand || next.brand.trim().toLowerCase() === 'unknown') &&
    redundant.brand &&
    redundant.brand.trim().toLowerCase() !== 'unknown'
  ) {
    next.brand = redundant.brand;
    changed = true;
  }
  if (
    redundant.productName &&
    String(redundant.productName).trim().length > String(next.productName || '').trim().length + 4 &&
    String(next.productName || '').trim().length <= 16
  ) {
    next.productName = String(redundant.productName).trim();
    changed = true;
  }
  if (next.category === 'Other' && redundant.category && redundant.category !== 'Other') {
    next.category = redundant.category;
    changed = true;
  }
  if (!next.notes && redundant.notes) {
    next.notes = redundant.notes;
    changed = true;
  }
  if (Array.isArray(redundant.claimHistory) && redundant.claimHistory.length > 0) {
    const existingIds = new Set((next.claimHistory || []).map((c) => c.id));
    const mergedClaims = [...(next.claimHistory || [])];
    let addedClaim = false;
    for (const c of redundant.claimHistory) {
      if (c && !existingIds.has(c.id)) {
        mergedClaims.push(c);
        addedClaim = true;
      }
    }
    if (addedClaim) {
      next.claimHistory = mergedClaims;
      changed = true;
    }
  }
  if (!next.sourceEmailId && redundant.sourceEmailId) {
    next.sourceEmailId = redundant.sourceEmailId;
    changed = true;
  }
  if (!next.sourceBillId && redundant.sourceBillId) {
    next.sourceBillId = redundant.sourceBillId;
    changed = true;
  }
  if (!next.receipt && redundant.receipt) {
    next.receipt = redundant.receipt;
    changed = true;
  }

  if (changed) {
    next.updatedAt = new Date().toISOString();
  }
  return { record: next, changed };
}
