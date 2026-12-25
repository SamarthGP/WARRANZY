import {
  normalizePhoneVariants,
  textMatchesPhone,
} from '../utils/phoneUtils.js';
import {
  calculateExpiryDate,
  evaluateWarrantyStatus,
  resolveDurationFields,
  sanitizeWarrantyIdentifier,
} from '../utils/warrantyUtils.js';
import {
  extractEmbeddedImageText,
  extractTextFromPdfBuffer,
} from './pdfTextService.js';
import { lookupManufacturerWarranty } from './warrantyLookup.js';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const MAX_PDF_ATTACHMENT_BYTES = 3 * 1024 * 1024;

export const WARRANTY_GMAIL_QUERY =
  '(warranty OR "warranty period" OR "warranty valid" OR "months warranty" OR "years warranty" OR "serial number" OR "model no") (invoice OR bill OR receipt OR order) -category:promotions -category:social';

const STRICT_FOOD_OR_TICKET_PATTERN =
  /\b(zomato|uber\s*eats|dominos|pizza\s*hut|bookmyshow|pvr\s*cinemas|irctc|boarding\s*pass|pnr\s*status|food\s*delivery|restaurant\s*bill|restaurant\s*order|movie\s*ticket|seat\s*no|delivery\s*partner|tip\s*for\s*rider|biryani|dosa|paneer|pizza|burger)\b/i;

const QUICK_COMMERCE_APP_PATTERN = /\b(swiggy|instamart|blinkit|zepto|bigbasket)\b/i;

const DURABLE_PRODUCT_HINT_PATTERN =
  /\b(kettle|laptop|macbook|monitor|tv|television|oled|qled|headphones|earbuds|earphones|airpods|smartwatch|speaker|router|modem|printer|scanner|camera|lens|drill|power\s*tool|vacuum|purifier|geyser|microwave|dishwasher|washing\s*machine|refrigerator|fridge|air\s*conditioner|\bac\b|cooktop|induction|mixer|grinder|blender|toaster|air\s*fryer|heater|fan|trimmer|shaver|hair\s*dryer|iron|charger|power\s*bank|tablet|ipad|keyboard|mouse|inverter|ups|stabilizer|projector|chair|desk)\b/i;

const NOISE_RULES = [
  {
    label: 'food_or_ticket_receipt',
    pattern: STRICT_FOOD_OR_TICKET_PATTERN,
  },
  {
    label: 'trading_or_bank_statement',
    pattern:
      /\b(zerodha|groww|upstox|angel\s*one|contract\s*note|demat\s*account|mutual\s*fund|sip\s*installment|folio\s*no|nse\s*india|bse\s*india|account\s*statement|credit\s*card\s*statement|minimum\s*amount\s*due|ledger\s*balance)\b/i,
  },
  {
    label: 'newsletter_or_digest',
    pattern:
      /\b(weekly\s*digest|daily\s*digest|monthly\s*newsletter|top\s*stories|curated\s*for\s*you|view\s*(this\s*email\s*)?in\s*(your\s*)?browser|special\s*sale\s*ends\s*tonight|flash\s*sale)\b/i,
  },
  {
    label: 'warranzy_alert_email',
    pattern: /^\s*\[warranzy\s+alert\]|\bwarranzy\s+automated\s+warranty\s+reminder\b/i,
  },
];

const NON_WARRANTY_CLOTHING_OR_PAYMENT_PATTERN =
  /\b(apparel|clothing|t-shirt|shirt|jeans|trousers|kurta|saree|footwear|shoes|myntra|ajio|zara|h&m|nykaa|grocery|groceries|vegetables|fruits|upi\s*transfer|money\s*sent)\b/i;

const WARRANTY_EVIDENCE_PATTERNS = [
  /\b\d{1,3}\s*[- ]?(?:months?|mos?|yrs?|years?)\s*(?:company|oem|manufacturer|limited|brand|standard|extended|onsite|product|official|comprehensive)?\s*warranty\b/i,
  /\b(?:one|two|three|four|five)\s*[- ]?years?\s*(?:company|oem|manufacturer|limited|brand|standard|extended|onsite|product|official|comprehensive)?\s*warranty\b/i,
  /\bwarranty\s*(?:period|duration|term|valid(?:ity)?|coverage|expires?|expiry|end\s*date|card|status)\b/i,
  /\b(?:company|oem|manufacturer|limited|extended|standard|onsite|comprehensive)\s+warranty\b/i,
  /\bwarranty\s*(?:is|of|for|:|-)\s*(?:\d{1,3}|one|two|three|four|five)\s*(?:months?|mos?|yrs?|years?)\b/i,
  /\b(?:covered|protected)\s+(?:under|by)\s+warranty\b/i,
  /\bwarranty\s*:\s*\d+/i,
];

const INVOICE_CONTEXT_PATTERN =
  /\b(invoice|tax\s*invoice|bill|receipt|order\s*(?:id|no|number|#)|serial\s*(?:no|number)|s\/n|imei|model\s*(?:no|number)|purchased?\s*(?:on|date))\b/i;

// Strip only individual boilerplate lines — never wipe subsequent body lines
const DISCLAIMER_LINE_PATTERNS = [
  /^\s*(?:unsubscribe|manage\s+(?:email\s+)?preferences|opt[\s-]?out|view\s+(?:this\s+email\s+)?in\s+(?:your\s+)?browser)\b.*$/gim,
  /^\s*(?:this\s+is\s+an?\s+auto[- ]?generated\s+email|please\s+do\s+not\s+reply|legal\s+disclaimer|copyright\s*©|all\s+rights\s+reserved)\b.*$/gim,
  /^\s*(?:follow\s+us\s+on|download\s+our\s+app|recommended\s+for\s+you)\b.*$/gim,
];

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
      /\b(scooter|motorcycle|bike|car|vehicle|ev\b|ather|royal\s*enfield|honda|hyundai|tyre|battery\s*pack|helmets?|dashcam)\b/i,
  },
  {
    category: 'Appliances',
    pattern:
      /\b(refrigerator|fridge|washing\s*machine|air\s*conditioner|\bac\b|microwave|dishwasher|geyser|water\s*purifier|vacuum|mixer|grinder|oven|chimney|kettle|toaster|air\s*fryer|cooktop|induction|iron|heater|room\s*heater|ceiling\s*fan|fan|juicer|blender|coffee\s*maker|pressure\s*cooker|bosch|whirlpool|ifb|voltas|daikin|godrej|haier)\b/i,
  },
  {
    category: 'Gadgets',
    pattern:
      /\b(earbuds|airpods|headphones|earphones|smartwatch|watch|speaker|bluetooth|charger|power\s*bank|mouse|keyboard|webcam|router|modem|kindle|trimmer|shaver|hair\s*dryer|gimbal|tripod|boat|jbl|logitech)\b/i,
  },
  {
    category: 'Home & Furniture',
    pattern:
      /\b(chair|desk|table|sofa|mattress|bed|wardrobe|bookshelf|ergonomic|ikea|sleepwell)\b/i,
  },
  {
    category: 'Electronics',
    pattern:
      /\b(laptop|macbook|iphone|ipad|phone|smartphone|tablet|monitor|tv|television|oled|qled|desktop|pc|printer|scanner|projector|camera|lens|ssd|hdd|nvme|gpu|ups|inverter|stabilizer|drill|power\s*tool|cordless|multimeter|apple|samsung|dell|hp|lenovo|asus|acer|sony|lg|canon|nikon)\b/i,
  },
];

const GENERIC_PRODUCT_PREFIXES = new Set([
  '1x',
  '2x',
  '3x',
  '4x',
  '5x',
  'qty',
  'the',
  'new',
  'with',
  'for',
  'and',
  'by',
  'from',
  'of',
  'in',
  'on',
  'to',
  'original',
  'genuine',
  'official',
  'combo',
  'pack',
  'set',
  'buy',
  'edition',
  'series',
  'gen',
  'model',
  'version',
  'air',
  'fryer',
  'split',
  'ac',
  'inverter',
  'smart',
  'digital',
  'electric',
  'electrical',
  'electronic',
  'electronics',
  'appliances',
  'appliance',
  'gadget',
  'gadgets',
  'cordless',
  'wireless',
  'bluetooth',
  'wifi',
  'portable',
  'gaming',
  'automatic',
  'semi',
  'manual',
  'stainless',
  'steel',
  'nonstick',
  'non-stick',
  'ceramic',
  'glass',
  'led',
  'oled',
  'qled',
  'lcd',
  'uhd',
  'fhd',
  'hd',
  '4k',
  '8k',
  '5g',
  'usb',
  'rechargeable',
  'battery',
  'powered',
  'compact',
  'slim',
  'ergonomic',
  'foldable',
  'adjustable',
  'dual',
  'single',
  'double',
  'triple',
  'multi',
  'mini',
  'pro',
  'ultra',
  'max',
  'plus',
  'super',
  'mega',
  'turbo',
  'power',
  'true',
  'pure',
  'high',
  'low',
  'fast',
  'rapid',
  'quick',
  'eco',
  'silent',
  'advanced',
  'premium',
  'classic',
  'essential',
  'favourite',
  'favorite',
  'heavy',
  'duty',
  'black',
  'white',
  'silver',
  'grey',
  'gray',
  'blue',
  'red',
  'green',
  'gold',
  'matte',
  'tax',
  'invoice',
  'order',
  'bill',
  'receipt',
  'purchased',
  'product',
  'item',
  'device',
  'unit',
  'warranty',
  'laptop',
  'phone',
  'smartphone',
  'tablet',
  'watch',
  'smartwatch',
  'headphones',
  'earphones',
  'earbuds',
  'speaker',
  'soundbar',
  'camera',
  'printer',
  'scanner',
  'projector',
  'router',
  'modem',
  'keyboard',
  'mouse',
  'charger',
  'adapter',
  'powerbank',
  'cable',
  'monitor',
  'tv',
  'television',
  'kettle',
  'fridge',
  'refrigerator',
  'washer',
  'washing',
  'machine',
  'dishwasher',
  'microwave',
  'oven',
  'toaster',
  'mixer',
  'grinder',
  'juicer',
  'blender',
  'cooker',
  'induction',
  'cooktop',
  'chimney',
  'geyser',
  'heater',
  'iron',
  'steamer',
  'vacuum',
  'purifier',
  'cooler',
  'fan',
  'trimmer',
  'shaver',
  'dryer',
  'chair',
  'desk',
  'table',
  'sofa',
  'mattress',
  'bed',
  'drill',
  'tool',
  'tools',
  'kit',
  'scooter',
  'motorcycle',
  'bike',
  'car',
  'vehicle',
  'pvt',
  'ltd',
  'private',
  'limited',
  'llp',
  'inc',
  'corp',
  'gstin',
  'fssai',
  'hsn',
  'sac',
  'qty',
  'mrp',
  'total',
  'india',
  'retail',
  'enterprises',
  'traders',
  'mart',
  'store',
  'unknown',
  'none',
  'null',
  'ton',
  'tons',
  'star',
  'stars',
  'inch',
  'inches',
  'litre',
  'litres',
  'liter',
  'liters',
  'watt',
  'watts',
  'volt',
  'volts',
  'kg',
  'gram',
  'grams',
  'size',
  'rpm',
  'cc',
  'amoled',
  'ips',
  'va',
]);

export const GENERIC_BRAND_STOP_WORDS = GENERIC_PRODUCT_PREFIXES;

export function isGenericBrandDescriptor(rawToken = '') {
  const clean = String(rawToken || '')
    .trim()
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9&'.-]+$/g, '');
  if (!clean || clean.length < 2) return true;
  const lower = clean.toLowerCase();
  if (GENERIC_BRAND_STOP_WORDS.has(lower)) return true;
  if (GENERIC_EMAIL_DOMAINS.has(lower)) return true;
  if (/^\d+(?:\.\d+)?(?:l|ml|w|kw|v|mah|ah|gb|tb|mb|ton|tons|mm|cm|m|inch|in|hz|khz|ft|kg|g|bar|rpm|psi)?$/i.test(clean)) {
    return true;
  }
  if (/^(?:https?|www)$/i.test(lower)) return true;
  return false;
}

const GENERIC_EMAIL_DOMAINS = new Set([
  'gmail',
  'yahoo',
  'outlook',
  'hotmail',
  'icloud',
  'protonmail',
  'amazon',
  'flipkart',
  'croma',
  'reliancedigital',
  'tatacliq',
  'snapdeal',
  'meesho',
  'jiomart',
  'paytm',
  'myntra',
  'nykaa',
  'ajio',
  'swiggy',
  'instamart',
  'blinkit',
  'zepto',
  'bigbasket',
  'spwave',
  'zomato',
  'example',
]);

const MULTI_WORD_BRANDS = [
  'Morphy Richards',
  'Royal Enfield',
  'TP-Link',
  'Harman Kardon',
  'Western Digital',
  'Eureka Forbes',
  'Black+Decker',
  'Bajaj Electricals',
  'Kent RO',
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

function decodeBase64UrlBuffer(data) {
  if (!data) return Buffer.alloc(0);
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64');
}

export function stripHtmlAndNoise(rawBody = '') {
  let text = String(rawBody || '');
  text = text
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|section|article|table)>/gi, '\n')
    .replace(/<\/td>/gi, '  ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#8377;/g, '₹');

  for (const pattern of DISCLAIMER_LINE_PATTERNS) {
    text = text.replace(pattern, '');
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function hasNoiseMatch(combined = '') {
  for (const rule of NOISE_RULES) {
    if (rule.pattern.test(combined)) {
      return `Filtered out (${rule.label.replace(/_/g, ' ')})`;
    }
  }
  if (
    QUICK_COMMERCE_APP_PATTERN.test(combined) &&
    !DURABLE_PRODUCT_HINT_PATTERN.test(combined)
  ) {
    return 'Filtered out (food or grocery quick-commerce receipt)';
  }
  return '';
}

export function isWarrantyEmail({ subject = '', from = '', bodyText = '' }) {
  const combined = `${subject}\n${from}\n${bodyText}`;

  const noiseReason = hasNoiseMatch(combined);
  if (noiseReason) {
    return { accepted: false, reason: noiseReason };
  }

  const hasWarranty = WARRANTY_EVIDENCE_PATTERNS.some((p) => p.test(combined));
  if (!hasWarranty) {
    if (NON_WARRANTY_CLOTHING_OR_PAYMENT_PATTERN.test(combined)) {
      return {
        accepted: false,
        reason: 'Filtered out (clothing, grocery, or payment receipt without warranty)',
      };
    }
    return { accepted: false, reason: 'No warranty terms found' };
  }

  if (!INVOICE_CONTEXT_PATTERN.test(combined)) {
    return { accepted: false, reason: 'No purchase or invoice context' };
  }

  return { accepted: true, reason: 'Warranty coverage verified' };
}

export function normalizeDateString(raw) {
  const input = String(raw || '').trim();
  if (!input) return null;

  // 1. ISO / YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  let m = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(input);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo)}-${pad2(d)}`;
    }
  }

  // 2. Indian/international DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY (and 2-digit YY)
  m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/.exec(input);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    const rawYear = Number(m[3]);
    const y = rawYear < 100 ? 2000 + rawYear : rawYear;
    const mo = second > 12 ? first : second;
    const d = second > 12 ? second : first;
    if (y >= 2000 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo)}-${pad2(d)}`;
    }
  }

  // 3. DD MMM YYYY / DDth MMM YYYY / DD-MMM-YYYY
  m = /\b(\d{1,2})(?:st|nd|rd|th)?[\s,-]+([A-Za-z]{3,9})[\s,-]+(20\d{2})\b/.exec(
    input
  );
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[m[2].toLowerCase()];
    const y = Number(m[3]);
    if (mo !== undefined && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo + 1)}-${pad2(d)}`;
    }
  }

  // 4. MMM DD, YYYY / MMM DDth YYYY
  m = /\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/.exec(
    input
  );
  if (m) {
    const mo = MONTH_MAP[m[1].toLowerCase()];
    const d = Number(m[2]);
    const y = Number(m[3]);
    if (mo !== undefined && d >= 1 && d <= 31) {
      return `${y}-${pad2(mo + 1)}-${pad2(d)}`;
    }
  }

  // Only invoke Date constructor when input is an RFC/ISO timestamp with month name or 'T'
  if (/[A-Za-z]{3}/.test(input) || /\d{4}-\d{2}-\d{2}T/.test(input)) {
    const parsed = new Date(input);
    if (!Number.isNaN(parsed.getTime()) && parsed.getUTCFullYear() >= 2000) {
      return `${parsed.getUTCFullYear()}-${pad2(
        parsed.getUTCMonth() + 1
      )}-${pad2(parsed.getUTCDate())}`;
    }
  }

  return null;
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

const WORD_COUNT_MAP = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

/**
 * Extract company-provided warranty duration preserving whether it was given in years or months.
 */
export function extractDurationInfo(text) {
  const numOrWord = '(\\d{1,3}|one|two|three|four|five)(?:\\s*\\(\\d{1,3}\\))?';
  const unitToken = '(months?|mos?|years?|yrs?)';
  const patterns = [
    new RegExp(
      `\\bwarranty\\s*(?:period|duration|term|coverage|valid(?:ity)?(?:\\s+for)?)?\\s*(?:is|of|:|-)?\\s*${numOrWord}\\s*[- ]?${unitToken}\\b`,
      'i'
    ),
    new RegExp(
      `\\b(?:company|oem|manufacturer|limited|brand|standard|extended|onsite|product|official|comprehensive)\\s+warranty\\s*(?:period|duration|of|for|:|-)?\\s*${numOrWord}\\s*[- ]?${unitToken}\\b`,
      'i'
    ),
    new RegExp(
      `\\b${numOrWord}\\s*[- ]?${unitToken}\\s+(?:[a-z-]+\\s+){0,2}?warranty\\b`,
      'i'
    ),
    new RegExp(`\\bcovered\\s+for\\s+${numOrWord}\\s*[- ]?${unitToken}\\b`, 'i'),
  ];

  for (const regex of patterns) {
    const match = regex.exec(text);
    if (!match) continue;
    const rawNum = String(match[1] || '').toLowerCase();
    const count = WORD_COUNT_MAP[rawNum] || Number(rawNum);
    const unitRaw = String(match[2] || '').toLowerCase();
    const isYears = unitRaw.startsWith('y');
    const months = isYears ? count * 12 : count;
    if (Number.isFinite(months) && months > 0 && months <= 120) {
      return {
        durationValue: count,
        durationUnit: isYears ? 'years' : 'months',
        warrantyDurationMonths: months,
      };
    }
  }
  return null;
}

function extractDurationMonths(text) {
  return extractDurationInfo(text)?.warrantyDurationMonths || null;
}

function extractPhoneNumberFromBillText(text) {
  const source = String(text || '');
  const labeledMatches = [
    /(?:Phone|Mobile|Mob\.?|Tel|Contact(?:\s*(?:No\.?|Number))?|Registered\s*(?:Mobile|Phone))\s*[:\-]?\s*(\+?\d[\d\s()-]{8,16}\d)/gi,
  ];
  for (const pattern of labeledMatches) {
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const normalized = normalizePhoneVariants(match[1]);
      if (normalized) return normalized.formatted;
    }
  }

  const indianMobile = /\+?91[\s-]?([6-9]\d{9})\b/.exec(source);
  if (indianMobile) {
    const normalized = normalizePhoneVariants(indianMobile[0]);
    if (normalized) return normalized.formatted;
  }
  return '';
}

function estimateMonthsDelta(purchaseIso, expiryIso) {
  const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(purchaseIso || ''));
  const e = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiryIso || ''));
  if (!p || !e) return null;
  const total =
    (Number(e[1]) - Number(p[1])) * 12 + (Number(e[2]) - Number(p[2]));
  if (!Number.isInteger(total) || total < 1 || total > 120) return null;
  return total;
}

const NON_PRODUCT_LINE_PATTERN =
  /\b(pvt\.?\s*ltd\.?|private\s*limited|\bllp\b|\blimited\b|\bgstin\b|\bfssai\b|\bpan\s*(?:no|number)?\b|\bcin\b|\bcustomer\s*(?:name|address|phone|mobile|id)\b|\bbilling\s*address\b|\bshipping\s*address\b|\bdelivery\s*address\b|\bplace\s*of\s*supply\b|\bstate\s*code\b|\bhandling\s*fee\b|\bdelivery\s*(?:fee|charge)s?\b|\bpackaging\s*(?:fee|charge)s?\b|\bplatform\s*fee\b|\bconvenience\s*fee\b|\bsurge\s*fee\b|\bsmall\s*cart\s*fee\b|\brain\s*fee\b|\btip\s*for\b|\bsold\s*by\b|\bseller\b|\bbilled\s*by\b|\bsub\s*total\b|\bgrand\s*total\b|\bnet\s*payable\b|\btotal\s*(?:amount|payable|tax|qty|price|mrp|discount)?\b|\bcgst\b|\bsgst\b|\bigst\b|\butgst\b|\bcess\b|\bround\s*off\b|\bamount\s*in\s*words\b|\bauthorised\s*signatory\b|\bauthorized\s*signatory\b|\bthank\s*you\b|\btax\s*invoice\b|\bhsn\s*\/\s*sac\b)\b/i;

const TABLE_HEADER_LINE_PATTERN =
  /\b(?:item|product|description|particulars)\b[\s\S]*\b(?:qty|quantity|hsn|sac|rate|price|mrp|amount|total)\b/i;

function isSellerOrMetaLine(line = '') {
  const clean = String(line || '').trim();
  if (!clean || clean.length < 3) return true;
  if (/^[\d\s.,/₹$:-]+$/.test(clean)) return true;
  if (/^(?:qty|hsn|sac|rate|mrp|tax|amount|total|sr\.?\s*no|sl\.?\s*no)$/i.test(clean)) {
    return true;
  }
  if (NON_PRODUCT_LINE_PATTERN.test(clean) && !DURABLE_PRODUCT_HINT_PATTERN.test(clean)) {
    return true;
  }
  if (/^\s*(?:invoice|order|bill|receipt)\s*(?:no\.?|number|id|date|#)/i.test(clean)) {
    return true;
  }
  if (/^\s*(?:purchase|billing|order)\s*date\b/i.test(clean)) {
    return true;
  }
  if (/\b\d{6}\b/.test(clean) && /\b(road|street|st|nagar|Bengaluru|Bangalore|Mumbai|Delhi|Chennai|Hyderabad|Pune|Pin)\b/i.test(clean)) {
    return true;
  }
  return false;
}

function cleanInvoiceTableProductLine(line = '') {
  return String(line || '')
    .replace(/^\s*(?:\d+[.)]|\d+\s*[xX])\s+/, '')
    .replace(
      /\s+(?:HSN\s*[:#-]?\s*\d{4,8}\s+)?(?:\d{4,8}\s+)?\d{1,3}(?:\.\d+)?\s+(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?(?:\s+(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?)*\s*$/i,
      ''
    )
    .replace(/\s+\|\s*(?:Qty|HSN|Rate|MRP|Amount|Total|Price).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractProductNameFromInvoice({ bodyText = '', subject = '' } = {}) {
  // 1. Labeled field inside extracted invoice text first
  const labeled = extractFirstMatch(bodyText, [
    /(?:^|\n)\s*(?:Product\s*Name|Product|Item(?:\s*(?:Name|Title|Description))?|Device|Model\s*Name|Description\s*of\s*Goods|Particulars)\s*[:\-]\s*([^\n]{3,140})/i,
  ]);
  if (labeled && !isSellerOrMetaLine(labeled) && !TABLE_HEADER_LINE_PATTERN.test(labeled)) {
    return cleanInvoiceTableProductLine(labeled).slice(0, 140);
  }

  const lines = String(bodyText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 2. Scan rows immediately after invoice table header
  for (let i = 0; i < lines.length; i += 1) {
    if (TABLE_HEADER_LINE_PATTERN.test(lines[i])) {
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j += 1) {
        if (isSellerOrMetaLine(lines[j])) continue;
        const candidate = cleanInvoiceTableProductLine(lines[j]);
        if (
          candidate.length >= 4 &&
          /[A-Za-z]{2,}/.test(candidate) &&
          !isSellerOrMetaLine(candidate)
        ) {
          return candidate.slice(0, 140);
        }
      }
    }
  }

  // 3. Best durable/branded line inside extracted invoice text (brand-agnostic heuristics)
  let bestLine = '';
  let bestScore = -1;
  for (const rawLine of lines) {
    if (isSellerOrMetaLine(rawLine) || TABLE_HEADER_LINE_PATTERN.test(rawLine)) {
      continue;
    }
    const candidate = cleanInvoiceTableProductLine(rawLine);
    if (candidate.length < 4 || !/[A-Za-z]{2,}/.test(candidate)) continue;
    if (isSellerOrMetaLine(candidate)) continue;

    let score = 0;
    if (DURABLE_PRODUCT_HINT_PATTERN.test(candidate)) score += 30;
    const brandLikeTokens = candidate
      .split(/\s+/)
      .filter((t) => /^[A-Z][A-Za-z0-9&'.-]{1,}$/.test(t) && !isGenericBrandDescriptor(t));
    if (brandLikeTokens.length > 0) score += 20;
    if (/\b\d+(?:\.\d+)?\s*(?:L|ml|W|kW|V|mAh|GB|TB|Ton|mm|cm|inch|Hz)\b/i.test(candidate)) {
      score += 15;
    }
    if (candidate.split(/\s+/).length >= 2 && candidate.split(/\s+/).length <= 16) {
      score += 5;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = candidate;
    }
  }
  if (bestLine && bestScore >= 15) {
    return bestLine.slice(0, 140);
  }

  // 4. Last resort fallback to email subject (never filename unless body had no product)
  const cleanedSubject = String(subject || '')
    .replace(
      /\b(tax\s*invoice|invoice|order\s*confirmation|order\s*delivered|receipt|your\s*order\s*of|for\s*your\s*order|e-receipt)\b/gi,
      ''
    )
    .replace(/[#:\-|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanedSubject && !isSellerOrMetaLine(cleanedSubject)) {
    return cleanedSubject.slice(0, 140);
  }
  return 'Purchased Product';
}

const KNOWN_BRAND_CANONICAL = new Map(
  KNOWN_BRANDS.map((b) => [b.toLowerCase(), b])
);

function canonicalizeBrandToken(token = '') {
  const clean = String(token || '')
    .trim()
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9&'.-]+$/g, '');
  if (!clean) return '';
  return KNOWN_BRAND_CANONICAL.get(clean.toLowerCase()) || clean;
}

function isLikelyModelCode(token = '') {
  return /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9-]{4,}$/.test(token) && /[-_]|\d{2,}/.test(token);
}

function resolveDynamicBrand({ productName = '', from = '', combined = '', bodyText = '' }) {
  const labeledBrand = extractFirstMatch(combined, [
    /(?:^|\n)\s*(?:Brand|Manufacturer|Make|Mfg\.?\s*By)\s*[:\-]\s*([A-Za-z0-9 &.+_-]{2,40})/i,
  ]);
  if (
    labeledBrand &&
    !/\b(pvt\.?\s*ltd\.?|private\s*limited|llp|limited|gstin|fssai|unknown|n\/a)\b/i.test(
      labeledBrand
    ) &&
    !isGenericBrandDescriptor(labeledBrand)
  ) {
    return canonicalizeBrandToken(labeledBrand);
  }

  const cleanLines = String(bodyText || '')
    .split(/\r?\n/)
    .filter((l) => !isSellerOrMetaLine(l))
    .join('\n');

  // 1. Multi-word manufacturer names first (anywhere in product or non-seller text)
  for (const space of [productName, cleanLines, combined]) {
    for (const multi of MULTI_WORD_BRANDS) {
      const escaped = multi.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(space)) {
        return multi;
      }
    }
  }

  // 2. General brand-agnostic token scan on productName (handles ANY brand anywhere in title)
  if (productName && productName !== 'Purchased Product') {
    const tokens = productName
      .replace(/^[\d]+\s*[xX]\s+/, '')
      .split(/[\s,/|()[\]]+/)
      .map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9&'+.-]+$/g, ''))
      .filter(Boolean);

    // Check explicit "by <Brand>" cue first when product starts with generic descriptors
    const byMatch = /\bby\s+([A-Z][A-Za-z0-9&'+.-]{1,28}(?:\s+[A-Z][A-Za-z0-9&'+.-]{1,20})?)/i.exec(
      productName
    );
    if (byMatch?.[1] && !isGenericBrandDescriptor(byMatch[1])) {
      return canonicalizeBrandToken(byMatch[1].split(/\s+/)[0]);
    }

    for (const token of tokens) {
      if (isGenericBrandDescriptor(token)) continue;
      if (isLikelyModelCode(token)) continue;
      if (/^[A-Za-z][A-Za-z0-9&'+.-]{1,24}$/.test(token)) {
        return canonicalizeBrandToken(token);
      }
    }
  }

  // 3. Recognized manufacturer keywords across non-seller lines
  for (const candidate of KNOWN_BRANDS) {
    const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(cleanLines)) {
      return candidate;
    }
  }

  // 4. Fallback to OEM domain in sender header if not a generic marketplace/seller domain
  const domainMatch = /@([a-z0-9-]+)\.[a-z]{2,}/i.exec(from);
  if (domainMatch) {
    const domainToken = domainMatch[1].toLowerCase();
    if (
      !GENERIC_EMAIL_DOMAINS.has(domainToken) &&
      !isGenericBrandDescriptor(domainToken) &&
      domainToken.length >= 2
    ) {
      return domainToken.charAt(0).toUpperCase() + domainToken.slice(1);
    }
  }

  return 'Unknown';
}

function extractSellerName({ subject = '', from = '', combined = '' }) {
  const labeled = extractFirstMatch(combined, [
    /(?:^|\n)\s*(?:Sold\s*By|Seller(?:\s*Name)?|Merchant|Retailer|Dealer|Vendor|Store|Billed\s*By)\s*[:\-]\s*([^\n|]{2,70})/i,
    /(?:^|\n)\s*Tax\s*Invoice\s*[-–]\s*([^\n|]{2,60})/i,
  ]);
  if (labeled) return labeled.slice(0, 80);

  const fromName = /^"?([^"<@]{2,50})"?\s*</.exec(String(from || '').trim());
  if (fromName && fromName[1]) {
    return fromName[1].trim().slice(0, 80);
  }

  const subjectStore = /^([A-Za-z0-9 .&-]{2,40}?)\s+(?:Order|Tax\s*Invoice|Invoice|Receipt)\b/i.exec(
    String(subject || '').trim()
  );
  if (subjectStore && subjectStore[1]) {
    return subjectStore[1].trim().slice(0, 80);
  }

  return '';
}

function extractAmountPaid(combined = '') {
  const labeled = extractFirstMatch(combined, [
    /(?:Total\s*(?:Amount\s*Paid|Payable|Invoice\s*Value|Amount)?|Amount\s*Paid|Grand\s*Total|Net\s*Payable|Paid)\s*[:\-]?\s*((?:INR|Rs\.?|₹|\$|USD|EUR|€|£)\s*[\d,]+(?:\.\d{1,2})?)/i,
  ]);
  if (labeled) return labeled.replace(/\s+/g, ' ').trim();

  const standalone = /\b((?:INR|Rs\.?|₹|\$|USD|EUR|€|£)\s*[\d,]+(?:\.\d{1,2})?)/i.exec(
    combined
  );
  return standalone ? standalone[1].replace(/\s+/g, ' ').trim() : '';
}

export function isEligibleForOnlineWarrantyLookup({
  subject = '',
  from = '',
  bodyText = '',
  extracted = {},
} = {}) {
  const combined = `${subject}\n${from}\n${bodyText}`;
  if (hasNoiseMatch(combined)) return false;
  if (
    NON_WARRANTY_CLOTHING_OR_PAYMENT_PATTERN.test(combined) &&
    !DURABLE_PRODUCT_HINT_PATTERN.test(combined)
  ) {
    return false;
  }
  if (!INVOICE_CONTEXT_PATTERN.test(combined)) {
    return false;
  }
  const hasRealProduct =
    extracted.productName && extracted.productName !== 'Purchased Product';
  if (!hasRealProduct) return false;

  const hasDurableCategory =
    extracted.category && extracted.category !== 'Other';
  const hasHardwareSpec = Boolean(
    extracted.serialOrModel ||
      DURABLE_PRODUCT_HINT_PATTERN.test(combined) ||
      /\b\d+(?:\.\d+)?\s*(?:watt|volt|litre|liter|inch|mah|gb|tb|ton|rpm|l|w|v)\b/i.test(
        combined
      )
  );
  return Boolean(hasDurableCategory || hasHardwareSpec);
}

export function extractWarrantyFields(
  { id, subject = '', from = '', date = '', bodyText = '' },
  now = new Date()
) {
  const combined = `${subject}\n${bodyText}`;
  const sourceDate =
    normalizeDateString(date) || normalizeDateString(now.toISOString());

  const productName = extractProductNameFromInvoice({ bodyText, subject });
  const brand = resolveDynamicBrand({ productName, from, combined, bodyText });

  let category = 'Other';
  const catSpace = `${productName} ${brand} ${combined}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(catSpace)) {
      category = rule.category;
      break;
    }
  }

  const rawPurchaseDate = extractFirstMatch(combined, [
    /(?:Purchase\s*Date|Date\s*of\s*Purchase|Order\s*(?:Placed\s*(?:On|Date)|Date)|Invoice\s*(?:Date|Dt\.?)|Date\s*of\s*Invoice|Billing\s*Date|Bill\s*Date|Issued\s*(?:On|Date)|Purchased\s*on)\s*[:\-]?\s*\n?\s*([A-Za-z0-9,.\s/-]{6,28})/i,
    /(?:^|\n)\s*Date\s*[:\-]\s*([A-Za-z0-9,.\s/-]{6,28})/i,
  ]);
  const purchaseDate = normalizeDateString(rawPurchaseDate) || sourceDate;
  const durationInfo = extractDurationInfo(combined);

  const rawExplicitExpiry = extractFirstMatch(combined, [
    /(?:Warranty\s*(?:Valid\s*(?:Till|Until|Through|Up\s*to)|Expires?\s*(?:On)?|Expiry\s*Date|End\s*Date)|Coverage\s*Valid\s*(?:Till|Until)|Valid\s*Until)\s*[:\-]?\s*([A-Za-z0-9,\s/-]{6,24})/i,
  ]);
  const expiryDate = normalizeDateString(rawExplicitExpiry);
  const hasExplicitWarranty = Boolean(durationInfo || expiryDate);

  const inferredMonths =
    durationInfo?.warrantyDurationMonths ||
    (purchaseDate && expiryDate ? estimateMonthsDelta(purchaseDate, expiryDate) : null) ||
    12;

  const resolvedDuration = resolveDurationFields(
    durationInfo || {
      warrantyDurationMonths: inferredMonths,
      durationUnit: inferredMonths >= 12 && inferredMonths % 12 === 0 ? 'years' : 'months',
    }
  );

  const computedExpiryDate =
    expiryDate ||
    calculateExpiryDate(
      purchaseDate,
      resolvedDuration.durationValue,
      resolvedDuration.durationUnit
    );

  const invoiceNumber = sanitizeWarrantyIdentifier(
    extractFirstMatch(combined, [
      /(?:Tax\s*)?Invoice\s*(?:No\.?|Number|#)\s*[:\-]?\s*([A-Za-z0-9\/-]{4,36})/i,
      /\bBill\s*(?:No\.?|Number|#)\s*[:\-]?\s*([A-Za-z0-9\/-]{4,36})/i,
    ])
  );

  const orderId = sanitizeWarrantyIdentifier(
    extractFirstMatch(combined, [
      /\bOrder\s*(?:ID|No\.?|Number|#)\s*[:\-]?\s*([A-Za-z0-9-]{5,40})/i,
    ])
  );

  const serialOrModel = sanitizeWarrantyIdentifier(
    extractFirstMatch(combined, [
      /(?:Serial\s*(?:No\.?|Number)|S\/N|IMEI(?:\s*No\.?)?)\s*[:\-]?\s*([A-Za-z0-9-]{5,36})/i,
      /(?:Model\s*(?:No\.?|Number|Code)?)\s*[:\-]?\s*([A-Za-z0-9\/-]{3,36})/i,
    ])
  );

  const phoneNumber = extractPhoneNumberFromBillText(combined);
  const sellerName = extractSellerName({ subject, from, combined });
  const amountPaid = extractAmountPaid(combined);

  const { status, daysRemaining } = evaluateWarrantyStatus(
    computedExpiryDate || purchaseDate,
    now
  );

  return {
    productName: productName.slice(0, 140),
    brand,
    category,
    purchaseDate,
    durationValue: resolvedDuration.durationValue,
    durationUnit: resolvedDuration.durationUnit,
    warrantyDurationMonths: resolvedDuration.warrantyDurationMonths,
    expiryDate,
    computedExpiryDate,
    hasExplicitWarranty,
    warrantySource: hasExplicitWarranty ? 'invoice_explicit' : 'category_norm_fallback',
    invoiceNumber: invoiceNumber || '',
    orderId: orderId || '',
    serialOrModel: serialOrModel || '',
    ...(sellerName ? { sellerName } : {}),
    ...(amountPaid ? { amountPaid } : {}),
    ...(phoneNumber ? { phoneNumber } : {}),
    sourceEmailId: id || '',
    sourceType: 'gmail',
    status,
    daysRemaining,
  };
}

function collectParts(payload, acc = { plain: [], html: [], pdfs: [], images: [] }) {
  if (!payload) return acc;

  const lowerName = String(payload.filename || '').toLowerCase();
  const mime = String(payload.mimeType || '').toLowerCase();

  if (mime === 'text/plain' && payload.body?.data) {
    acc.plain.push(decodeBase64UrlBuffer(payload.body.data).toString('utf8'));
  } else if (mime === 'text/html' && payload.body?.data) {
    acc.html.push(decodeBase64UrlBuffer(payload.body.data).toString('utf8'));
  } else if (
    (mime === 'application/pdf' || lowerName.endsWith('.pdf')) &&
    (payload.body?.data || payload.body?.attachmentId)
  ) {
    acc.pdfs.push({
      filename: payload.filename || 'attachment.pdf',
      data: payload.body.data || null,
      attachmentId: payload.body.attachmentId || null,
      size: Number(payload.body.size || 0),
    });
  } else if (
    (mime.startsWith('image/') ||
      /\.(png|jpe?g|webp)$/.test(lowerName)) &&
    (payload.body?.data || payload.body?.attachmentId)
  ) {
    acc.images.push({
      filename: payload.filename || 'receipt.png',
      mimeType: mime || 'image/png',
      data: payload.body.data || null,
      attachmentId: payload.body.attachmentId || null,
      size: Number(payload.body.size || 0),
    });
  }

  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      collectParts(part, acc);
    }
  }
  return acc;
}

function getHeader(headers = [], name) {
  const lower = name.toLowerCase();
  const hit = headers.find((h) => String(h.name || '').toLowerCase() === lower);
  return hit ? String(hit.value || '') : '';
}

async function fetchGmailJson(url, accessToken, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(
      data?.error?.message || `Gmail API request failed (${response.status}).`
    );
    err.statusCode = response.status;
    throw err;
  }
  return data;
}

/**
 * Scan Gmail messages + PDF attachments for warranty-bearing bills and
 * return strictly structured warranty records plus filtered counts.
 */
export async function scanGmailForWarranties(
  {
    accessToken,
    daysBack = 365,
    maxResults = 20,
    phoneNumber = '',
    orderReferences = [],
    ocrExtractor = null,
    searchFetcher = null,
    lookupWarranty = lookupManufacturerWarranty,
  },
  fetchImpl = fetch
) {
  if (!accessToken) {
    const err = new Error('Gmail access token is required.');
    err.statusCode = 401;
    throw err;
  }

  const phoneVariants = phoneNumber
    ? normalizePhoneVariants(phoneNumber)
    : null;
  const cleanRefs = Array.isArray(orderReferences)
    ? orderReferences
        .map((r) => String(r || '').trim())
        .filter((r) => r.length >= 4)
    : [];

  let query =
    Number.isFinite(Number(daysBack)) && Number(daysBack) > 0
      ? `${WARRANTY_GMAIL_QUERY} newer_than:${Math.floor(Number(daysBack))}d`
      : WARRANTY_GMAIL_QUERY;

  if (phoneVariants) {
    const phoneQueryTerms = Array.from(
      new Set([phoneVariants.local10, phoneVariants.e164Digits].filter(Boolean))
    )
      .map((term) => `"${term}"`)
      .join(' OR ');
    if (phoneQueryTerms) {
      query = `${query} (${phoneQueryTerms})`;
    }
  }

  const cappedMax = Math.min(Math.max(Number(maxResults) || 20, 1), 30);
  const listUrl = `${GMAIL_API_BASE}?q=${encodeURIComponent(
    query
  )}&maxResults=${cappedMax}`;

  const listResult = await fetchGmailJson(listUrl, accessToken, fetchImpl);
  const stubs = Array.isArray(listResult.messages) ? listResult.messages : [];
  console.log(
    `[gmail-scan] Query "${query}" matched ${stubs.length} candidate message(s).`
  );

  const extracted = [];
  const skipped = [];
  let filteredOutCount = 0;
  const batchSize = 5;

  for (let i = 0; i < stubs.length; i += batchSize) {
    const slice = stubs.slice(i, i + batchSize);
    const messages = await Promise.all(
      slice.map((m) =>
        fetchGmailJson(
          `${GMAIL_API_BASE}/${encodeURIComponent(m.id)}?format=full`,
          accessToken,
          fetchImpl
        )
      )
    );

    for (const msg of messages) {
      const headers = msg.payload?.headers || [];
      const subject = getHeader(headers, 'Subject');
      const from = getHeader(headers, 'From');
      const date = getHeader(headers, 'Date');
      const parts = collectParts(msg.payload);

      let attachmentText = '';
      for (const pdfPart of parts.pdfs.slice(0, 2)) {
        if (pdfPart.size > MAX_PDF_ATTACHMENT_BYTES) continue;
        let pdfBuffer = null;
        if (pdfPart.data) {
          pdfBuffer = decodeBase64UrlBuffer(pdfPart.data);
        } else if (pdfPart.attachmentId) {
          const att = await fetchGmailJson(
            `${GMAIL_API_BASE}/${encodeURIComponent(
              msg.id
            )}/attachments/${encodeURIComponent(pdfPart.attachmentId)}`,
            accessToken,
            fetchImpl
          );
          if (att?.data) {
            pdfBuffer = decodeBase64UrlBuffer(att.data);
          }
        }
        if (pdfBuffer) {
          const text = extractTextFromPdfBuffer(pdfBuffer);
          if (text) attachmentText += `\n${text}`;
        }
      }

      for (const imgPart of parts.images.slice(0, 2)) {
        if (imgPart.size > MAX_PDF_ATTACHMENT_BYTES) continue;
        let imgBuffer = null;
        if (imgPart.data) {
          imgBuffer = decodeBase64UrlBuffer(imgPart.data);
        } else if (imgPart.attachmentId) {
          const att = await fetchGmailJson(
            `${GMAIL_API_BASE}/${encodeURIComponent(
              msg.id
            )}/attachments/${encodeURIComponent(imgPart.attachmentId)}`,
            accessToken,
            fetchImpl
          );
          if (att?.data) {
            imgBuffer = decodeBase64UrlBuffer(att.data);
          }
        }
        if (imgBuffer) {
          let imgText = extractEmbeddedImageText(imgBuffer);
          if (!imgText && typeof ocrExtractor === 'function') {
            imgText = await ocrExtractor(imgBuffer, imgPart.mimeType);
          }
          if (imgText) attachmentText += `\n${imgText}`;
        }
      }

      const rawBody =
        parts.plain.join('\n') || parts.html.join('\n') || msg.snippet || '';
      const cleanBody = [stripHtmlAndNoise(rawBody), attachmentText.trim()]
        .filter(Boolean)
        .join('\n');

      const verdict = isWarrantyEmail({ subject, from, bodyText: cleanBody });
      let onlineLookupResult = null;
      let candidateFields = null;

      if (!verdict.accepted) {
        if (verdict.reason === 'No warranty terms found') {
          candidateFields = extractWarrantyFields({
            id: msg.id,
            subject,
            from,
            date,
            bodyText: cleanBody,
          });
          if (
            isEligibleForOnlineWarrantyLookup({
              subject,
              from,
              bodyText: cleanBody,
              extracted: candidateFields,
            })
          ) {
            onlineLookupResult = await lookupWarranty(
              {
                brand: candidateFields.brand,
                productName: candidateFields.productName,
                category: candidateFields.category,
                purchaseDate: candidateFields.purchaseDate,
              },
              { fetchImpl, searchFetcher, allowCategoryFallback: false }
            );
          }
        }

        if (!onlineLookupResult?.warrantyFound) {
          filteredOutCount += 1;
          skipped.push({
            id: msg.id,
            subject: String(subject || '(no subject)').slice(0, 80),
            reason: verdict.reason,
          });
          console.log(
            `[gmail-scan] Skipped "${String(subject || '(no subject)').slice(0, 60)}" -> ${verdict.reason}`
          );
          continue;
        }
      }

      const fullSearchText = `${subject}\n${from}\n${cleanBody}`;
      if (phoneVariants || cleanRefs.length > 0) {
        const matchesPhone = phoneVariants
          ? textMatchesPhone(fullSearchText, phoneVariants)
          : false;
        const matchesRef =
          cleanRefs.length > 0 &&
          cleanRefs.some((ref) =>
            fullSearchText.toLowerCase().includes(ref.toLowerCase())
          );

        if (!matchesPhone && !matchesRef) {
          filteredOutCount += 1;
          const reason = phoneVariants
            ? `Phone number (${phoneVariants.local10}) or order reference not found in bill/receipt`
            : 'Order/invoice reference not found in bill/receipt';
          skipped.push({
            id: msg.id,
            subject: String(subject || '(no subject)').slice(0, 80),
            reason,
          });
          console.log(
            `[gmail-scan] Skipped "${String(subject || '(no subject)').slice(0, 60)}" -> ${reason}`
          );
          continue;
        }
      }

      let item =
        candidateFields ||
        extractWarrantyFields({
          id: msg.id,
          subject,
          from,
          date,
          bodyText: cleanBody,
        });
      if (onlineLookupResult?.warrantyFound) {
        const { status, daysRemaining } = evaluateWarrantyStatus(
          onlineLookupResult.computedExpiryDate || item.purchaseDate
        );
        item = {
          ...item,
          durationValue: onlineLookupResult.durationValue,
          durationUnit: onlineLookupResult.durationUnit,
          warrantyDurationMonths: onlineLookupResult.warrantyDurationMonths,
          expiryDate: null,
          computedExpiryDate: onlineLookupResult.computedExpiryDate,
          warrantySource: 'online_lookup',
          status,
          daysRemaining,
        };
      }
      if (phoneVariants) {
        item.phoneNumber = phoneVariants.formatted;
      }
      extracted.push(item);
      console.log(
        `[gmail-scan] Extracted "${item.productName}" (brand=${item.brand}, months=${item.warrantyDurationMonths}, expiry=${item.computedExpiryDate})`
      );
    }
  }

  console.log(
    `[gmail-scan] Complete: candidates=${stubs.length}, extracted=${extracted.length}, skipped=${filteredOutCount}`
  );

  return {
    queryUsed: query,
    totalScanned: stubs.length,
    filteredOutCount,
    skipped,
    warranties: extracted,
  };
}
