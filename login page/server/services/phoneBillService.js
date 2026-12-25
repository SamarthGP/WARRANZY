import {
  normalizePhoneVariants,
  phonesMatch,
  textMatchesPhone,
} from '../utils/phoneUtils.js';
import {
  calculateExpiryDate,
  evaluateWarrantyStatus,
  normalizeSourceType,
  resolveDurationFields,
  WARRANTY_CATEGORIES,
} from '../utils/warrantyUtils.js';
import {
  extractWarrantyFields,
  isEligibleForOnlineWarrantyLookup,
  isWarrantyEmail,
} from './gmailWarrantyScanner.js';
import { lookupManufacturerWarranty } from './warrantyLookup.js';

export { normalizePhoneVariants, phonesMatch, textMatchesPhone };

const GENERIC_NON_WARRANTY_PATTERN =
  /\b(apparel|clothing|t-shirt|shirt|jeans|trousers|kurta|saree|dress|footwear|shoes|sneakers|myntra|ajio|zara|h&m|nykaa|blinkit|zepto|instamart|bigbasket|grocery|groceries|vegetables|upi\s*transfer|money\s*sent|wallet\s*topup|recharge|electricity\s*bill|broadband\s*bill|gas\s*bill)\b/i;

const EXPLICIT_WARRANTY_PATTERN =
  /\b(?:\d{1,3}\s*[- ]?(?:months?|mos?|yrs?|years?)\s*(?:manufacturer|limited|brand|standard|extended|onsite|product|official|comprehensive)?\s*warranty|warranty\s*(?:period|duration|term|valid(?:ity)?|coverage|expires?|expiry|end\s*date|card|status|terms?)|(?:manufacturer|limited|extended|standard|onsite|comprehensive)\s+warranty|(?:covered|protected)\s+(?:under|by)\s+warranty)\b/i;

const SERIAL_WITH_WARRANTY_PATTERN =
  /\b(?:serial\s*(?:no\.?|number)|s\/n|imei|model\s*(?:no\.?|number))\b[\s\S]{0,120}\bwarranty\b|\bwarranty\b[\s\S]{0,120}\b(?:serial\s*(?:no\.?|number)|s\/n|imei|model\s*(?:no\.?|number))\b/i;

/**
 * Project a warranty record down to strictly the warranty-relevant fields.
 */
export function toWarrantyOnlyRecord(record, fallbackPhone = '') {
  const duration = resolveDurationFields({
    durationValue: record.durationValue,
    durationUnit: record.durationUnit,
    warrantyDurationMonths: record.warrantyDurationMonths,
  });

  const purchaseDate = String(record.purchaseDate || '').slice(0, 10);
  const expiry =
    record.computedExpiryDate ||
    record.expiryDate ||
    (purchaseDate
      ? calculateExpiryDate(purchaseDate, duration.durationValue, duration.durationUnit)
      : '');
  const { status } = evaluateWarrantyStatus(expiry || purchaseDate);

  return {
    id: record.id || '',
    productName: String(record.productName || '').trim(),
    brand: String(record.brand || 'Unknown').trim(),
    category: WARRANTY_CATEGORIES.includes(record.category)
      ? record.category
      : 'Other',
    phoneNumber: String(record.phoneNumber || fallbackPhone || '').trim(),
    sourceType: normalizeSourceType(
      record.sourceType,
      record.sourceEmailId ? 'gmail' : 'manual'
    ),
    purchaseDate,
    durationValue: duration.durationValue,
    durationUnit: duration.durationUnit,
    warrantyDurationMonths: duration.warrantyDurationMonths,
    ...(record.expiryDate ? { expiryDate: record.expiryDate } : {}),
    computedExpiryDate: expiry,
    status,
    invoiceNumber: String(record.invoiceNumber || '').trim(),
    orderId: String(record.orderId || '').trim(),
    serialOrModel: String(record.serialOrModel || record.serialNumber || '').trim(),
    ...(record.sellerName ? { sellerName: String(record.sellerName).trim() } : {}),
    ...(record.amountPaid ? { amountPaid: String(record.amountPaid).trim() } : {}),
    ...(record.warrantySource
      ? { warrantySource: String(record.warrantySource).trim() }
      : {}),
  };
}

/**
 * Inspect a non-email/app-sourced or manual bill record:
 * 1) Require linkage to the user's phone number.
 * 2) Reject non-warranty bills (clothing, food, tickets, generic payments).
 * 3) Extract only structured warranty fields.
 */
export function evaluatePhoneLinkedBill(
  bill,
  phoneVariants,
  now = new Date()
) {
  if (!bill || typeof bill !== 'object') {
    return { matched: false, reason: 'Invalid bill payload' };
  }

  const rawText = [
    bill.title,
    bill.subject,
    bill.productName,
    bill.brand,
    bill.warrantyText,
    bill.warrantyTerms,
    bill.rawText,
    bill.billText,
    bill.notes,
  ]
    .filter(Boolean)
    .join('\n');

  const explicitPhoneLinked = bill.phoneNumber
    ? phonesMatch(bill.phoneNumber, phoneVariants)
    : false;
  const textPhoneLinked = textMatchesPhone(rawText, phoneVariants);

  if (!explicitPhoneLinked && !textPhoneLinked) {
    return {
      matched: false,
      reason: 'Phone number does not match authenticated user',
    };
  }

  const hasStructuredDuration =
    Number(bill.warrantyDurationMonths) > 0 ||
    Number(bill.warrantyYears) > 0 ||
    Number(bill.durationValue) > 0;
  const hasStructuredExpiry = Boolean(bill.expiryDate || bill.computedExpiryDate);
  const emailVerdict = isWarrantyEmail({
    subject: bill.title || bill.subject || bill.productName || '',
    from: bill.vendor || bill.merchant || bill.brand || '',
    bodyText: rawText,
  });

  const hasExplicitWarranty =
    hasStructuredDuration ||
    hasStructuredExpiry ||
    emailVerdict.accepted ||
    EXPLICIT_WARRANTY_PATTERN.test(rawText) ||
    SERIAL_WITH_WARRANTY_PATTERN.test(rawText);

  if (!hasExplicitWarranty) {
    if (GENERIC_NON_WARRANTY_PATTERN.test(rawText)) {
      return {
        matched: false,
        reason: 'Filtered out non-warranty receipt (clothing/grocery/payment)',
      };
    }
    return {
      matched: false,
      reason: emailVerdict.reason || 'No explicit warranty details found',
    };
  }

  if (
    GENERIC_NON_WARRANTY_PATTERN.test(rawText) &&
    !hasStructuredDuration &&
    !hasStructuredExpiry &&
    !EXPLICIT_WARRANTY_PATTERN.test(rawText)
  ) {
    return {
      matched: false,
      reason: 'Filtered out non-warranty clothing/payment receipt',
    };
  }

  const parsedFromText = rawText
    ? extractWarrantyFields(
        {
          id: bill.id || '',
          subject: bill.title || bill.subject || bill.productName || '',
          from: bill.vendor || bill.merchant || bill.brand || '',
          date: bill.purchaseDate || bill.sourceDate || '',
          bodyText: rawText,
        },
        now
      )
    : null;

  const explicitYears = Number(bill.warrantyYears || 0);
  const duration = resolveDurationFields(
    explicitYears > 0
      ? { durationValue: explicitYears, durationUnit: 'years' }
      : Number(bill.durationValue) > 0 && bill.durationUnit
        ? {
            durationValue: bill.durationValue,
            durationUnit: bill.durationUnit,
            warrantyDurationMonths: bill.warrantyDurationMonths,
          }
        : Number(bill.warrantyDurationMonths) > 0
          ? {
              warrantyDurationMonths: bill.warrantyDurationMonths,
              durationUnit: parsedFromText?.durationUnit || 'months',
            }
          : parsedFromText || {}
  );

  const purchaseDate =
    String(bill.purchaseDate || parsedFromText?.purchaseDate || '').slice(0, 10) ||
    now.toISOString().slice(0, 10);

  const explicitExpiry = bill.expiryDate || parsedFromText?.expiryDate || null;
  const computedExpiryDate =
    bill.computedExpiryDate ||
    explicitExpiry ||
    calculateExpiryDate(purchaseDate, duration.durationValue, duration.durationUnit);

  const sourceType = normalizeSourceType(bill.sourceType, 'app_bill');

  const record = toWarrantyOnlyRecord(
    {
      id: bill.id || '',
      productName:
        bill.productName || parsedFromText?.productName || 'Purchased Product',
      brand: bill.brand || parsedFromText?.brand || 'Unknown',
      category: bill.category || parsedFromText?.category || 'Other',
      phoneNumber: phoneVariants.formatted,
      sourceType,
      purchaseDate,
      durationValue: duration.durationValue,
      durationUnit: duration.durationUnit,
      warrantyDurationMonths: duration.warrantyDurationMonths,
      ...(explicitExpiry ? { expiryDate: explicitExpiry } : {}),
      computedExpiryDate,
      invoiceNumber: bill.invoiceNumber || parsedFromText?.invoiceNumber || '',
      orderId: bill.orderId || parsedFromText?.orderId || '',
      serialOrModel:
        bill.serialOrModel ||
        bill.serialNumber ||
        parsedFromText?.serialOrModel ||
        '',
      sellerName: bill.sellerName || parsedFromText?.sellerName || '',
      amountPaid: bill.amountPaid || parsedFromText?.amountPaid || '',
      warrantySource:
        bill.warrantySource ||
        (parsedFromText?.hasExplicitWarranty || hasStructuredDuration || hasStructuredExpiry
          ? 'invoice_explicit'
          : 'manual'),
    },
    phoneVariants.formatted
  );

  return {
    matched: true,
    record: {
      ...record,
      sourceBillId: bill.sourceBillId || bill.id || '',
      sourceEmailId: bill.sourceEmailId || '',
    },
  };
}

/**
 * Async phone-linked bill evaluator that falls back to brand-agnostic online lookup
 * when a phone-linked bill contains a physical/durable product without explicit warranty terms.
 */
export async function evaluatePhoneLinkedBillWithLookup(
  bill,
  phoneVariants,
  {
    searchFetcher = null,
    warrantyLookup = lookupManufacturerWarranty,
    allowCategoryFallback = false,
    now = new Date(),
  } = {}
) {
  const syncVerdict = evaluatePhoneLinkedBill(bill, phoneVariants, now);
  if (syncVerdict.matched) return syncVerdict;

  if (!bill || typeof bill !== 'object') return syncVerdict;

  const rawText = [
    bill.title,
    bill.subject,
    bill.productName,
    bill.brand,
    bill.rawText,
    bill.billText,
    bill.notes,
  ]
    .filter(Boolean)
    .join('\n');

  const explicitPhoneLinked = bill.phoneNumber
    ? phonesMatch(bill.phoneNumber, phoneVariants)
    : false;
  const textPhoneLinked = textMatchesPhone(rawText, phoneVariants);
  if (!explicitPhoneLinked && !textPhoneLinked) {
    return syncVerdict;
  }

  const parsed = extractWarrantyFields(
    {
      id: bill.id || '',
      subject: bill.title || bill.subject || bill.productName || '',
      from: bill.vendor || bill.merchant || bill.brand || '',
      date: bill.purchaseDate || bill.sourceDate || '',
      bodyText: rawText,
    },
    now
  );

  if (
    !isEligibleForOnlineWarrantyLookup({
      subject: bill.title || bill.subject || bill.productName || '',
      from: bill.vendor || bill.merchant || bill.brand || '',
      bodyText: rawText,
      extracted: parsed,
    })
  ) {
    return syncVerdict;
  }

  const lookup = await warrantyLookup(
    {
      brand: bill.brand || parsed.brand,
      productName: bill.productName || parsed.productName,
      category: bill.category || parsed.category,
      purchaseDate: bill.purchaseDate || parsed.purchaseDate,
    },
    { searchFetcher, allowCategoryFallback }
  );

  if (!lookup?.warrantyFound || !lookup.computedExpiryDate) {
    return syncVerdict;
  }

  const record = toWarrantyOnlyRecord(
    {
      id: bill.id || '',
      productName: bill.productName || parsed.productName,
      brand: bill.brand || parsed.brand,
      category: bill.category || parsed.category,
      phoneNumber: phoneVariants.formatted,
      sourceType: normalizeSourceType(bill.sourceType, 'app_bill'),
      purchaseDate: bill.purchaseDate || parsed.purchaseDate,
      durationValue: lookup.durationValue,
      durationUnit: lookup.durationUnit,
      warrantyDurationMonths: lookup.warrantyDurationMonths,
      computedExpiryDate: lookup.computedExpiryDate,
      invoiceNumber: bill.invoiceNumber || parsed.invoiceNumber || '',
      orderId: bill.orderId || parsed.orderId || '',
      serialOrModel: bill.serialOrModel || bill.serialNumber || parsed.serialOrModel || '',
      sellerName: bill.sellerName || parsed.sellerName || '',
      amountPaid: bill.amountPaid || parsed.amountPaid || '',
      warrantySource: lookup.warrantySource || 'online_lookup',
    },
    phoneVariants.formatted
  );

  return {
    matched: true,
    record: {
      ...record,
      sourceBillId: bill.sourceBillId || bill.id || '',
      sourceEmailId: bill.sourceEmailId || '',
    },
  };
}
