const EXPIRING_SOON_DAYS = 30;

const KNOWN_BRANDS = [
  'Apple',
  'Samsung',
  'LG',
  'Sony',
  'Dell',
  'HP',
  'Lenovo',
  'Asus',
  'Acer',
  'OnePlus',
  'Xiaomi',
  'Redmi',
  'Realme',
  'Nothing',
  'Motorola',
  'Google',
  'Microsoft',
  'Bosch',
  'Whirlpool',
  'IFB',
  'Godrej',
  'Voltas',
  'Daikin',
  'Haier',
  'Philips',
  'Dyson',
  'boAt',
  'JBL',
  'Logitech',
  'Canon',
  'Nikon',
  'Epson',
  'Honda',
  'Hyundai',
  'Royal Enfield',
  'Hero',
  'Bajaj',
  'Ather',
  'Ola',
  'IKEA',
  'Sleepwell',
];

const CATEGORY_RULES = [
  {
    category: 'Vehicles',
    pattern:
      /\b(scooter|motorcycle|bike|car|vehicle|ev\b|ather|royal\s*enfield|honda|hyundai|tyre|battery\s*pack|helmets?)\b/i,
  },
  {
    category: 'Appliances',
    pattern:
      /\b(refrigerator|fridge|washing\s*machine|air\s*conditioner|\bac\b|microwave|dishwasher|geyser|water\s*purifier|vacuum|mixer|grinder|oven|chimney|bosch|whirlpool|ifb|voltas|daikin|godrej|haier)\b/i,
  },
  {
    category: 'Gadgets',
    pattern:
      /\b(earbuds|airpods|headphones|smartwatch|watch|speaker|bluetooth|charger|power\s*bank|mouse|keyboard|webcam|router|kindle|boat|jbl|logitech)\b/i,
  },
  {
    category: 'Home & Furniture',
    pattern:
      /\b(chair|desk|table|sofa|mattress|bed|wardrobe|bookshelf|ergonomic|ikea|sleepwell)\b/i,
  },
  {
    category: 'Electronics',
    pattern:
      /\b(laptop|macbook|iphone|ipad|phone|smartphone|tablet|monitor|tv|television|oled|qled|desktop|pc|printer|camera|ssd|gpu|apple|samsung|dell|hp|lenovo|asus|acer|sony|lg|canon|nikon)\b/i,
  },
];

const MONTH_MAP = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Parse common invoice date formats into canonical YYYY-MM-DD.
 */
export function normalizeDateString(raw) {
  const input = String(raw || '').trim();
  if (!input) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD
  let m = /\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(input);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo)}-${pad2(d)}`;
    }
  }

  // 2. DD/MM/YYYY or DD-MM-YYYY (common in Indian invoices)
  m = /\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b/.exec(input);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    const y = Number(m[3]);
    // Assume DD/MM/YYYY unless second > 12 (MM/DD/YYYY)
    const mo = second > 12 ? first : second;
    const d = second > 12 ? second : first;
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo)}-${pad2(d)}`;
    }
  }

  // 3. "12 Jan 2026" or "12 January, 2026"
  m = /\b(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(20\d{2})\b/.exec(input);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[m[2].toLowerCase()];
    const y = Number(m[3]);
    if (mo !== undefined && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo + 1)}-${pad2(d)}`;
    }
  }

  // 4. "Jan 12, 2026" or "January 12 2026"
  m = /\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2})\b/.exec(input);
  if (m) {
    const mo = MONTH_MAP[m[1].toLowerCase()];
    const d = Number(m[2]);
    const y = Number(m[3]);
    if (mo !== undefined && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo + 1)}-${pad2(d)}`;
    }
  }

  // 5. RFC 2822 / ISO timestamp fallback (e.g. Gmail Date header)
  const parsed = new Date(input);
  if (!Number.isNaN(parsed.getTime()) && parsed.getUTCFullYear() >= 2000) {
    return `${parsed.getUTCFullYear()}-${pad2(parsed.getUTCMonth() + 1)}-${pad2(
      parsed.getUTCDate()
    )}`;
  }

  return null;
}

export function addMonthsToIsoDate(isoDate, months) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  const count = Number(months);
  if (!m || !Number.isFinite(count) || count <= 0) return null;

  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1 + count;
  const day = Number(m[3]);
  const targetYear = year + Math.floor(monthIdx / 12);
  const normalizedMonth = ((monthIdx % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();

  return `${targetYear}-${pad2(normalizedMonth + 1)}-${pad2(Math.min(day, maxDay))}`;
}

export function evaluateWarrantyStatus(expiryIso, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiryIso || ''));
  if (!m) {
    return { status: 'unknown', daysRemaining: null };
  }

  const expiryUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysRemaining = Math.round((expiryUtc - todayUtc) / 86_400_000);

  if (daysRemaining < 0) {
    return { status: 'expired', daysRemaining };
  }
  if (daysRemaining <= EXPIRING_SOON_DAYS) {
    return { status: 'expiring_soon', daysRemaining };
  }
  return { status: 'active', daysRemaining };
}

function extractFirstMatch(text, patterns) {
  for (const regex of patterns) {
    const match = regex.exec(text);
    if (match && match[1]) {
      return match[1].trim().replace(/\s+/g, ' ');
    }
  }
  return null;
}

function extractDurationMonths(text) {
  const patterns = [
    /\bwarranty\s*(?:period|duration|term|coverage)?\s*[:\-]?\s*(\d{1,3})\s*(months?|mos?|years?|yrs?)\b/i,
    /\b(\d{1,3})\s*[- ]?(months?|mos?|years?|yrs?)\s*(?:manufacturer|limited|brand|standard|extended|onsite|product|official)?\s*warranty\b/i,
  ];

  for (const regex of patterns) {
    const match = regex.exec(text);
    if (match) {
      const num = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (Number.isFinite(num) && num > 0 && num <= 120) {
        return unit.startsWith('y') ? num * 12 : num;
      }
    }
  }
  return null;
}

function detectBrand(productName, combinedText) {
  const labeledBrand = extractFirstMatch(combinedText, [
    /(?:^|\n)\s*(?:Brand|Manufacturer)\s*[:\-]\s*([A-Za-z0-9 &.-]{2,40})/i,
  ]);
  if (labeledBrand) return labeledBrand;

  const searchSpace = `${productName || ''}\n${combinedText}`;
  for (const brand of KNOWN_BRANDS) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(searchSpace)) {
      return brand;
    }
  }
  return 'Unknown';
}

function inferCategory(productName, brand, combinedText) {
  const text = `${productName || ''} ${brand || ''} ${combinedText}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) {
      return rule.category;
    }
  }
  return 'Other';
}

function cleanSubjectFallback(subject) {
  return String(subject || '')
    .replace(
      /\b(tax\s*invoice|invoice|order\s*confirmation|order\s*delivered|receipt|your\s*order\s*of|for\s*your\s*order|e-receipt)\b/gi,
      ''
    )
    .replace(/[#:\-|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract strictly warranty-relevant structured fields from a verified warranty email.
 */
export function extractWarrantyFields(
  { id, subject = '', from = '', date = '', bodyText = '' },
  now = new Date()
) {
  const combined = `${subject}\n${bodyText}`;
  const sourceDate = normalizeDateString(date) || normalizeDateString(now.toISOString());

  const productName =
    extractFirstMatch(bodyText, [
      /(?:^|\n)\s*(?:Product\s*Name|Product|Item\s*Name|Item|Device)\s*[:\-]\s*([^\n]{3,90})/i,
    ]) ||
    cleanSubjectFallback(subject) ||
    'Purchased Product';

  const brand = detectBrand(productName, `${from}\n${combined}`);
  const category = inferCategory(productName, brand, combined);

  const rawPurchaseDate = extractFirstMatch(combined, [
    /(?:Purchase\s*Date|Date\s*of\s*Purchase|Order\s*Date|Invoice\s*Date|Billing\s*Date|Purchased\s*on)\s*[:\-]?\s*([A-Za-z0-9,\s/-]{6,24})/i,
  ]);
  const purchaseDate = normalizeDateString(rawPurchaseDate) || sourceDate;

  const warrantyDurationMonths = extractDurationMonths(combined);

  const rawExplicitExpiry = extractFirstMatch(combined, [
    /(?:Warranty\s*(?:Valid\s*(?:Till|Until|Through|Up\s*to)|Expires?\s*(?:On)?|Expiry\s*Date|End\s*Date)|Coverage\s*Valid\s*(?:Till|Until)|Valid\s*Until)\s*[:\-]?\s*([A-Za-z0-9,\s/-]{6,24})/i,
  ]);
  const expiryDate = normalizeDateString(rawExplicitExpiry);

  const computedExpiryDate =
    expiryDate ||
    (purchaseDate && warrantyDurationMonths
      ? addMonthsToIsoDate(purchaseDate, warrantyDurationMonths)
      : null);

  const invoiceNumber = extractFirstMatch(combined, [
    /(?:Tax\s*)?Invoice\s*(?:No\.?|Number|#)\s*[:\-]?\s*([A-Za-z0-9\/-]{4,36})/i,
    /\bBill\s*(?:No\.?|Number|#)\s*[:\-]?\s*([A-Za-z0-9\/-]{4,36})/i,
  ]);

  const orderId = extractFirstMatch(combined, [
    /\bOrder\s*(?:ID|No\.?|Number|#)\s*[:\-]?\s*([A-Za-z0-9-]{5,40})/i,
  ]);

  const serialOrModel = extractFirstMatch(combined, [
    /(?:Serial\s*(?:No\.?|Number)|S\/N|IMEI(?:\s*No\.?)?)\s*[:\-]?\s*([A-Za-z0-9-]{5,36})/i,
    /(?:Model\s*(?:No\.?|Number|Code)?)\s*[:\-]?\s*([A-Za-z0-9\/-]{3,36})/i,
  ]);

  const { status, daysRemaining } = evaluateWarrantyStatus(computedExpiryDate, now);

  return {
    id: id || `ext_${Date.now().toString(36)}`,
    productName: productName.slice(0, 90),
    brand,
    category,
    purchaseDate,
    warrantyDurationMonths,
    expiryDate,
    computedExpiryDate,
    invoiceNumber,
    orderId,
    serialOrModel,
    sourceDate,
    status,
    daysRemaining,
  };
}
