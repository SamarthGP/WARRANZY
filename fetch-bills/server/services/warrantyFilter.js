export const WARRANTY_GMAIL_QUERY =
  '(warranty OR "warranty period" OR "warranty valid" OR "months warranty" OR "years warranty" OR "serial number" OR "model no") (invoice OR bill OR receipt OR order) -category:promotions -category:social';

const NOISE_RULES = [
  {
    label: 'food_or_ticket_receipt',
    pattern:
      /\b(swiggy|zomato|uber\s*eats|dominos|pizza\s*hut|bookmyshow|pvr\s*cinemas|irctc|boarding\s*pass|pnr\s*status|food\s*delivery|restaurant\s*bill|movie\s*ticket|seat\s*no|delivery\s*partner|tip\s*for\s*rider)\b/i,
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
];

const WARRANTY_EVIDENCE_PATTERNS = [
  /\b\d{1,3}\s*[- ]?(?:months?|mos?|yrs?|years?)\s*(?:manufacturer|limited|brand|standard|extended|onsite|product|official)?\s*warranty\b/i,
  /\bwarranty\s*(?:period|duration|term|valid(?:ity)?|coverage|expires?|expiry|end\s*date|card|status)\b/i,
  /\b(?:manufacturer|limited|extended|standard|onsite)\s+warranty\b/i,
  /\b(?:covered|protected)\s+(?:under|by)\s+warranty\b/i,
  /\bwarranty\s*:\s*\d+/i,
];

const INVOICE_CONTEXT_PATTERN =
  /\b(invoice|tax\s*invoice|bill|receipt|order\s*(?:id|no|number|#)|serial\s*(?:no|number)|s\/n|imei|model\s*(?:no|number)|purchased?\s*(?:on|date))\b/i;

const DISCLAIMER_PATTERNS = [
  /(?:^|\n)\s*(?:unsubscribe|manage\s+(?:email\s+)?preferences|opt[\s-]?out|view\s+in\s+browser).*$/ims,
  /(?:^|\n)\s*(?:legal\s+disclaimer|terms\s*(?:&|and)\s*conditions\s+apply|this\s+is\s+an?\s+auto[- ]?generated\s+email).*$/ims,
  /(?:^|\n)\s*(?:follow\s+us\s+on|download\s+our\s+app|shop\s+more\s+deals|recommended\s+for\s+you).*$/ims,
];

/**
 * Build the Gmail search query scoped to warranty-relevant invoices/orders.
 */
export function buildGmailSearchQuery({ daysBack } = {}) {
  const days = Number(daysBack);
  if (Number.isFinite(days) && days > 0 && days <= 3650) {
    return `${WARRANTY_GMAIL_QUERY} newer_than:${Math.floor(days)}d`;
  }
  return WARRANTY_GMAIL_QUERY;
}

/**
 * Convert HTML or plain-text email bodies into clean line-oriented text,
 * stripping promotional footers, legal disclaimers, and markup noise.
 */
export function stripHtmlAndNoise(rawBody = '') {
  let text = String(rawBody || '');

  // Drop style/script/head sections before stripping tags
  text = text
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ');

  // Preserve logical line breaks for tables, paragraphs, and breaks
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|section|article|table)>/gi, '\n')
    .replace(/<\/td>/gi, '  ')
    .replace(/<[^>]+>/g, ' ');

  // Decode common HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#8377;/g, '₹');

  // Remove trailing promotional banners & legal disclaimers
  for (const pattern of DISCLAIMER_PATTERNS) {
    text = text.replace(pattern, '');
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Decide whether an email genuinely represents a product bill/order with warranty coverage.
 * Filters out newsletters, food/ticket receipts, and trading/bank statements.
 */
export function isWarrantyEmail({ subject = '', from = '', bodyText = '' }) {
  const combined = `${subject}\n${from}\n${bodyText}`;

  // Check explicit non-warranty noise categories first
  for (const rule of NOISE_RULES) {
    if (rule.pattern.test(combined)) {
      return {
        accepted: false,
        reason: `Filtered out (${rule.label.replace(/_/g, ' ')})`,
        signals: [],
      };
    }
  }

  const signals = [];
  for (const pattern of WARRANTY_EVIDENCE_PATTERNS) {
    const match = pattern.exec(combined);
    if (match) {
      signals.push(match[0].trim());
    }
  }

  if (signals.length === 0) {
    return {
      accepted: false,
      reason: 'No explicit warranty period, coverage, or expiry terms found',
      signals: [],
    };
  }

  if (!INVOICE_CONTEXT_PATTERN.test(combined)) {
    return {
      accepted: false,
      reason: 'Mentions warranty without purchase, order, or invoice details',
      signals: [],
    };
  }

  return {
    accepted: true,
    reason: 'Warranty coverage and purchase context verified',
    signals,
  };
}
