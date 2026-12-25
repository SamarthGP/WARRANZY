import { getServerConfig } from '../config.js';
import { collapseNormalizedText } from '../utils/warrantyUtils.js';

const EMAIL_EXTRACT_REGEX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const STRICT_EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

const DISALLOWED_EMAIL_DOMAINS = new Set([
  'warranzy.app',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'localhost',
  'sentry.io',
  'duckduckgo.com',
  'schema.org',
  'w3.org',
]);

const BRAND_SUPPORT_DIRECTORY = new Map([
  [
    'pigeon',
    {
      claimEmail: 'customercare@stovekraft.com',
      supportPhoneOptional: '1800-425-66666',
    },
  ],
  [
    'stovekraft',
    {
      claimEmail: 'customercare@stovekraft.com',
      supportPhoneOptional: '1800-425-66666',
    },
  ],
  [
    'sony',
    {
      claimEmail: 'sonyindia.care@ap.sony.com',
      supportPhoneOptional: '1800-103-7799',
    },
  ],
  [
    'samsung',
    {
      claimEmail: 'support.india@samsung.com',
      supportPhoneOptional: '1800-40-7267864',
    },
  ],
  [
    'lg',
    {
      claimEmail: 'serviceindia@lge.com',
      supportPhoneOptional: '1800-315-9999',
    },
  ],
  [
    'hp',
    {
      claimEmail: 'in.contact@hp.com',
      supportPhoneOptional: '1800-258-7170',
    },
  ],
  [
    'dell',
    {
      claimEmail: 'support@dell.com',
      supportPhoneOptional: '1800-425-4002',
    },
  ],
  [
    'lenovo',
    {
      claimEmail: 'consumerts@lenovo.com',
      supportPhoneOptional: '1800-419-7555',
    },
  ],
  [
    'apple',
    {
      claimEmail: 'support@apple.com',
      supportPhoneOptional: '000800-100-9009',
    },
  ],
  [
    'boat',
    {
      claimEmail: 'info@imaginemarketingindia.com',
      supportPhoneOptional: '022-6918-1920',
    },
  ],
  [
    'philips',
    {
      claimEmail: 'customercare.india@philips.com',
      supportPhoneOptional: '1800-102-2929',
    },
  ],
  [
    'bosch',
    {
      claimEmail: 'service.in@bosch-home.com',
      supportPhoneOptional: '1800-266-1880',
    },
  ],
  [
    'whirlpool',
    {
      claimEmail: 'helpdeskindia@whirlpool.com',
      supportPhoneOptional: '1800-208-1800',
    },
  ],
  [
    'havells',
    {
      claimEmail: 'customercare@havells.com',
      supportPhoneOptional: '08045-77-1313',
    },
  ],
  [
    'voltas',
    {
      claimEmail: 'vcare@voltas.com',
      supportPhoneOptional: '1860-599-4555',
    },
  ],
  [
    'daikin',
    {
      claimEmail: 'customerservice@daikinindia.com',
      supportPhoneOptional: '1860-180-3900',
    },
  ],
  [
    'ifb',
    {
      claimEmail: 'customerservice@ifbglobal.com',
      supportPhoneOptional: '080-4584-5678',
    },
  ],
  [
    'godrej',
    {
      claimEmail: 'smartcare@godrej.com',
      supportPhoneOptional: '1800-209-5511',
    },
  ],
  [
    'dyson',
    {
      claimEmail: 'ask@dyson.in',
      supportPhoneOptional: '1800-258-6688',
    },
  ],
  [
    'noise',
    {
      claimEmail: 'help@nexxbase.com',
      supportPhoneOptional: '088821-32132',
    },
  ],
  [
    'asus',
    {
      claimEmail: 'rc_india@asus.com',
      supportPhoneOptional: '1800-209-0365',
    },
  ],
  [
    'acer',
    {
      claimEmail: 'ail.easycare@acer.com',
      supportPhoneOptional: '1800-11-6677',
    },
  ],
  [
    'oneplus',
    {
      claimEmail: 'onepluscare@oneplus.com',
      supportPhoneOptional: '1800-102-8411',
    },
  ],
  [
    'xiaomi',
    {
      claimEmail: 'service.in@xiaomi.com',
      supportPhoneOptional: '1800-103-6286',
    },
  ],
  [
    'redmi',
    {
      claimEmail: 'service.in@xiaomi.com',
      supportPhoneOptional: '1800-103-6286',
    },
  ],
  [
    'prestige',
    {
      claimEmail: 'customercare@ttkprestige.com',
      supportPhoneOptional: '1800-123-334411',
    },
  ],
  [
    'eureka forbes',
    {
      claimEmail: 'deepacharya@eurekaforbes.co.in',
      supportPhoneOptional: '1860-266-1177',
    },
  ],
  [
    'bajaj',
    {
      claimEmail: 'consumercare@bajajelectricals.com',
      supportPhoneOptional: '022-4128-0000',
    },
  ],
  [
    'jbl',
    {
      claimEmail: 'India_Support@harman.com',
      supportPhoneOptional: '1800-102-0525',
    },
  ],
  [
    'canon',
    {
      claimEmail: 'customersupport@canon.co.in',
      supportPhoneOptional: '1860-180-3366',
    },
  ],
  [
    'keychron',
    {
      claimEmail: 'support@keychron.in',
      supportPhoneOptional: '',
    },
  ],
  [
    'makita',
    {
      claimEmail: 'service@makita.in',
      supportPhoneOptional: '',
    },
  ],
]);

const claimEmailCache = new Map();
const MAX_CACHE_SIZE = 500;

function stripMarkdownJsonFences(raw = '') {
  return String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function normalizeValidSupportEmail(raw = '') {
  const email = String(raw || '').trim().toLowerCase();
  if (!STRICT_EMAIL_REGEX.test(email)) return '';
  const [local, domain] = email.split('@');
  if (!local || !domain) return '';
  if (DISALLOWED_EMAIL_DOMAINS.has(domain)) return '';
  if (/^(?:noreply|no-reply|donotreply|do-not-reply|mailer-daemon|privacy|legal|dmca)$/i.test(local)) {
    return '';
  }
  return email;
}

function extractSupportEmailFromText(text = '', brand = '') {
  const matches = String(text || '').match(EMAIL_EXTRACT_REGEX) || [];
  const cleanBrand = collapseNormalizedText(brand).replace(/\s+/g, '');
  let best = '';
  let bestScore = -1;

  for (const raw of matches) {
    const candidate = normalizeValidSupportEmail(raw);
    if (!candidate) continue;
    let score = 1;
    if (/^(support|care|customercare|customerservice|service|warranty|help|helpdesk)/i.test(candidate)) {
      score += 4;
    }
    if (cleanBrand && candidate.includes(cleanBrand)) {
      score += 6;
    }
    if (/\.in$/i.test(candidate) || /india/i.test(candidate)) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

function stripTags(html = '') {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function defaultSupportSearchFetcher(query, fetchImpl = fetch) {
  const snippets = [];
  try {
    const apiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      query
    )}&format=json&no_html=1&skip_disambig=1`;
    const apiRes = await fetchImpl(apiUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(2500),
    });
    if (apiRes?.ok) {
      const data = await apiRes.json().catch(() => null);
      if (data?.AbstractText) snippets.push(data.AbstractText);
      if (data?.Answer) snippets.push(String(data.Answer));
    }
  } catch {
    // Ignore transient search API errors cleanly
  }

  try {
    const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const htmlRes = await fetchImpl(htmlUrl, {
      headers: {
        Accept: 'text/html',
        'User-Agent': 'Mozilla/5.0 (compatible; WarranzyClaimLookup/1.0)',
      },
      signal: AbortSignal.timeout(2500),
    });
    if (htmlRes?.ok && typeof htmlRes.text === 'function') {
      const html = await htmlRes.text();
      if (html) snippets.push(stripTags(html).slice(0, 5000));
    }
  } catch {
    // Offline/blocked web requests fall through cleanly
  }

  return snippets.join('\n');
}

async function lookupClaimEmailWithAi(
  { brand = '', productName = '', category = 'Other' },
  { config = getServerConfig(), fetchImpl = fetch } = {}
) {
  const aiApiKey = config?.aiApiKey?.trim() || '';
  if (!aiApiKey || typeof fetchImpl !== 'function') return null;

  const targetBrand = brand && brand.toLowerCase() !== 'unknown' ? brand : '';
  const prompt = [
    `Find the official manufacturer customer care / warranty claim support email address in India for:`,
    `Brand: ${targetBrand || 'Unknown'}`,
    `Product: ${productName || 'Consumer product'}`,
    `Category: ${category || 'Other'}`,
    'Return strictly a single JSON object (no markdown fences):',
    '{"claimEmail": string, "supportPhoneOptional": string, "confidence": "high" | "medium" | "low"}',
    'Rules:',
    '1. Return ONLY real official brand/manufacturer customer support emails (never placeholder domains like example.com or warranzy.app).',
    '2. If you do not know a verified support email with confidence, set "claimEmail": "" and "confidence": "low".',
  ].join('\n');

  try {
    let rawContent = '';
    if (aiApiKey.startsWith('sk-')) {
      const model = config?.aiModel?.trim() || 'gpt-4o-mini';
      const resp = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aiApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.1,
          max_tokens: 180,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!resp?.ok) return null;
      const data = await resp.json().catch(() => null);
      rawContent = data?.choices?.[0]?.message?.content || '';
    } else {
      const model = config?.aiModel?.trim() || 'gemini-3.5-flash-lite';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(aiApiKey)}`;
      const resp = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 180,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!resp?.ok) return null;
      const data = await resp.json().catch(() => null);
      rawContent = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    const parsed = JSON.parse(stripMarkdownJsonFences(rawContent));
    const claimEmail = normalizeValidSupportEmail(parsed?.claimEmail);
    if (!claimEmail) return null;
    const confRaw = String(parsed?.confidence || '').toLowerCase();
    const confidence =
      confRaw === 'high' || confRaw === 'medium' ? confRaw : 'medium';

    return {
      claimEmail,
      supportPhoneOptional: String(parsed?.supportPhoneOptional || '').trim().slice(0, 40),
      confidence,
      source: 'ai_lookup',
    };
  } catch {
    return null;
  }
}

export function clearClaimEmailCache() {
  claimEmailCache.clear();
}

/**
 * Dynamically resolve the official customer care / warranty claim email for any brand
 * using cached brand-support directory, Gemini AI lookup, and web search fallback.
 */
export async function lookupBrandClaimEmail(
  { brand = '', productName = '', category = 'Other' } = {},
  {
    config = getServerConfig(),
    fetchImpl = fetch,
    searchFetcher = null,
    cache = claimEmailCache,
  } = {}
) {
  const cleanBrand = String(brand || '').trim();
  const normalizedBrandKey = collapseNormalizedText(cleanBrand);
  const directoryKey = normalizedBrandKey.replace(/\s+/g, '');

  // 1. In-memory cache hit
  if (
    normalizedBrandKey &&
    typeof searchFetcher !== 'function' &&
    cache.has(normalizedBrandKey)
  ) {
    return {
      ...cache.get(normalizedBrandKey),
      cached: true,
    };
  }

  // 2. Verified cached brand-support directory (skipped if searchFetcher override is supplied for testing)
  const dirMatch =
    BRAND_SUPPORT_DIRECTORY.get(normalizedBrandKey) ||
    BRAND_SUPPORT_DIRECTORY.get(directoryKey) ||
    null;

  if (dirMatch && typeof searchFetcher !== 'function') {
    const result = {
      claimEmail: dirMatch.claimEmail,
      source: 'brand_directory',
      confidence: 'high',
      supportPhoneOptional: dirMatch.supportPhoneOptional || '',
      cached: false,
    };
    if (normalizedBrandKey) {
      if (cache.size >= MAX_CACHE_SIZE) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(normalizedBrandKey, result);
    }
    return result;
  }

  // 3. Gemini AI dynamic brand support lookup (for any unindexed brand)
  if (
    config?.aiApiKey &&
    typeof searchFetcher !== 'function' &&
    cleanBrand &&
    cleanBrand.toLowerCase() !== 'unknown'
  ) {
    const aiMatch = await lookupClaimEmailWithAi(
      { brand: cleanBrand, productName, category },
      { config, fetchImpl }
    );
    if (aiMatch?.claimEmail) {
      const result = {
        ...aiMatch,
        cached: false,
      };
      if (normalizedBrandKey) {
        if (cache.size >= MAX_CACHE_SIZE) {
          cache.delete(cache.keys().next().value);
        }
        cache.set(normalizedBrandKey, result);
      }
      return result;
    }
  }

  // 4. Web search lookup fallback (DuckDuckGo or injected searchFetcher)
  if (cleanBrand && cleanBrand.toLowerCase() !== 'unknown') {
    const query = `${cleanBrand} customer care warranty claim email India`;
    const runner =
      typeof searchFetcher === 'function'
        ? searchFetcher
        : (q) => defaultSupportSearchFetcher(q, fetchImpl);
    try {
      const snippet = String((await runner(query)) || '');
      const extractedEmail = extractSupportEmailFromText(snippet, cleanBrand);
      if (extractedEmail) {
        const result = {
          claimEmail: extractedEmail,
          source: 'web_search',
          confidence: 'medium',
          supportPhoneOptional: '',
          cached: false,
        };
        if (normalizedBrandKey && typeof searchFetcher !== 'function') {
          if (cache.size >= MAX_CACHE_SIZE) {
            cache.delete(cache.keys().next().value);
          }
          cache.set(normalizedBrandKey, result);
        }
        return result;
      }
    } catch {
      // Ignore search errors cleanly
    }
  }

  // 5. Fallback to directory if injected searchFetcher found nothing
  if (dirMatch) {
    return {
      claimEmail: dirMatch.claimEmail,
      source: 'brand_directory',
      confidence: 'high',
      supportPhoneOptional: dirMatch.supportPhoneOptional || '',
      cached: false,
    };
  }

  return {
    claimEmail: '',
    source: 'manual_required',
    confidence: 'low',
    supportPhoneOptional: '',
    cached: false,
  };
}
