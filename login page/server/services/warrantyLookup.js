import {
  calculateExpiryDate,
  collapseNormalizedText,
  resolveDurationFields,
} from '../utils/warrantyUtils.js';

const CATEGORY_DEFAULT_NORMS = {
  Vehicles: { durationValue: 2, durationUnit: 'years', warrantyDurationMonths: 24 },
  Appliances: { durationValue: 1, durationUnit: 'years', warrantyDurationMonths: 12 },
  Electronics: { durationValue: 1, durationUnit: 'years', warrantyDurationMonths: 12 },
  Gadgets: { durationValue: 1, durationUnit: 'years', warrantyDurationMonths: 12 },
  'Home & Furniture': {
    durationValue: 1,
    durationUnit: 'years',
    warrantyDurationMonths: 12,
  },
  Other: { durationValue: 1, durationUnit: 'years', warrantyDurationMonths: 12 },
};

const WORD_NUMBERS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const lookupCache = new Map();
const MAX_CACHE_ENTRIES = 500;

function extractDurationFromText(text) {
  const source = String(text || '');
  if (!source.trim()) return null;

  const numToken = '(\\d{1,3}|one|two|three|four|five)(?:\\s*\\(\\d{1,3}\\))?';
  const unitToken = '(months?|mos?|mths?|years?|yrs?)';
  const patterns = [
    new RegExp(
      `\\bwarranty\\s*(?:period|duration|term|coverage|valid(?:ity)?(?:\\s+for)?)?\\s*(?:is|of|:|-)?\\s*${numToken}\\s*[- ]?${unitToken}\\b`,
      'i'
    ),
    new RegExp(
      `\\b(?:company|oem|manufacturer|limited|hardware|brand|standard|extended|onsite|product|official|comprehensive)\\s+warranty\\s*(?:period|duration|of|for|:|-)?\\s*${numToken}\\s*[- ]?${unitToken}\\b`,
      'i'
    ),
    new RegExp(
      `\\b${numToken}\\s*[- ]?${unitToken}\\s+(?:[a-z-]+\\s+){0,2}?warranty\\b`,
      'i'
    ),
    new RegExp(`\\b(?:covered|warranty)\\s+(?:of|for)\\s+${numToken}\\s*[- ]?${unitToken}\\b`, 'i'),
  ];

  for (const regex of patterns) {
    const match = regex.exec(source);
    if (!match) continue;
    const rawNum = String(match[1] || '').toLowerCase();
    const count = WORD_NUMBERS[rawNum] || Number(rawNum);
    const unitRaw = String(match[2] || '').toLowerCase();
    const isYears = unitRaw.startsWith('y');
    const months = isYears ? count * 12 : count;
    if (Number.isFinite(months) && months > 0 && months <= 120) {
      return resolveDurationFields({
        durationValue: count,
        durationUnit: isYears ? 'years' : 'months',
        warrantyDurationMonths: months,
      });
    }
  }
  return null;
}

function buildCacheKey(brand, productName) {
  const b = collapseNormalizedText(brand) || 'unknown';
  const p = collapseNormalizedText(productName);
  if (!p) return '';
  return `${b}::${p}`;
}

export function buildWarrantyLookupQueries({ brand = '', productName = '', category = '' } = {}) {
  const cleanBrand =
    brand && brand.trim().toLowerCase() !== 'unknown' ? brand.trim() : '';
  const cleanProduct = String(productName || '').trim();
  const cleanCategory =
    category && category.trim().toLowerCase() !== 'other' ? category.trim() : 'product';

  const startsWithBrand =
    cleanBrand &&
    cleanProduct.toLowerCase().startsWith(cleanBrand.toLowerCase());
  const productTerm = (startsWithBrand
    ? cleanProduct
    : [cleanBrand, cleanProduct].filter(Boolean).join(' ')
  )
    .replace(/\s+/g, ' ')
    .trim();

  const queries = [];
  if (productTerm) {
    queries.push(`${productTerm} warranty years India`);
    queries.push(`${productTerm} manufacturer warranty years`);
  }
  const brandTarget = cleanBrand || cleanProduct;
  if (brandTarget) {
    queries.push(`${brandTarget} ${cleanCategory} standard warranty period`);
  }
  return queries;
}

function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function defaultOnlineSearchFetcher(query, fetchImpl = fetch) {
  const snippets = [];

  // 1. Lightweight DuckDuckGo Instant Answer JSON API
  try {
    const ddgApiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      query
    )}&format=json&no_html=1&skip_disambig=1`;
    const apiRes = await fetchImpl(ddgApiUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(2200),
    });
    if (apiRes?.ok) {
      const data = await apiRes.json().catch(() => null);
      if (data?.AbstractText) snippets.push(data.AbstractText);
      if (data?.Answer) snippets.push(String(data.Answer));
      if (Array.isArray(data?.RelatedTopics)) {
        for (const topic of data.RelatedTopics.slice(0, 5)) {
          if (topic?.Text) snippets.push(topic.Text);
        }
      }
    }
  } catch {
    // Ignore transient network failures cleanly
  }

  if (snippets.length > 0 && extractDurationFromText(snippets.join('\n'))) {
    return snippets.join('\n');
  }

  // 2. Fallback to DuckDuckGo HTML search snippets when Instant Answer lacks warranty text
  try {
    const ddgHtmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const htmlRes = await fetchImpl(ddgHtmlUrl, {
      headers: {
        Accept: 'text/html',
        'User-Agent': 'Mozilla/5.0 (compatible; WarranzyLookup/1.0)',
      },
      signal: AbortSignal.timeout(2200),
    });
    if (htmlRes?.ok && typeof htmlRes.text === 'function') {
      const html = await htmlRes.text();
      const plain = stripTags(html);
      if (plain) snippets.push(plain.slice(0, 4000));
    }
  } catch {
    // Offline or blocked networks resolve cleanly to fallback norms/user confirmation
  }

  return snippets.join('\n');
}

export function getCategoryWarrantyNorm(category = 'Other') {
  return CATEGORY_DEFAULT_NORMS[category] || CATEGORY_DEFAULT_NORMS.Other;
}

export function clearWarrantyLookupCache() {
  lookupCache.clear();
}

export function getWarrantyLookupCacheSize() {
  return lookupCache.size;
}

/**
 * Brand-agnostic online manufacturer warranty lookup.
 * Dynamically searches for the extracted `<brand>` & `<productName>`, parses years/months,
 * caches results by normalized `brand + productName`, and falls back cleanly if offline/unmatched.
 */
export async function lookupManufacturerWarranty(
  { brand = '', productName = '', category = 'Other', purchaseDate = '' } = {},
  {
    fetchImpl = fetch,
    searchFetcher = null,
    aiWarrantyLookup = null,
    cache = lookupCache,
    allowCategoryFallback = false,
  } = {}
) {
  const effectivePurchaseDate = /^\d{4}-\d{2}-\d{2}$/.test(String(purchaseDate || ''))
    ? purchaseDate
    : new Date().toISOString().slice(0, 10);

  const queries = buildWarrantyLookupQueries({ brand, productName, category });
  const cacheKey = buildCacheKey(brand, productName);

  if (cacheKey && cache.has(cacheKey)) {
    const cached = cache.get(cacheKey);
    if (cached.matchedOnline || typeof searchFetcher !== 'function') {
      if (!cached.matchedOnline && !allowCategoryFallback) {
        return {
          ...cached,
          cached: true,
          warrantyFound: false,
          expiryDate: '',
          computedExpiryDate: '',
        };
      }
      const expiry = calculateExpiryDate(
        effectivePurchaseDate,
        cached.durationValue,
        cached.durationUnit
      );
      return {
        ...cached,
        cached: true,
        expiryDate: expiry,
        computedExpiryDate: expiry,
      };
    }
  }

  let matchedDuration = null;
  let matchedQuery = '';
  let matchedSnippetPreview = '';

  const runSearch =
    typeof searchFetcher === 'function'
      ? searchFetcher
      : (q) => defaultOnlineSearchFetcher(q, fetchImpl);

  for (const query of queries) {
    let snippetText = '';
    try {
      snippetText = String((await runSearch(query)) || '');
    } catch {
      snippetText = '';
    }
    if (!snippetText) continue;

    const extracted = extractDurationFromText(snippetText);
    if (extracted) {
      matchedDuration = extracted;
      matchedQuery = query;
      matchedSnippetPreview = snippetText.replace(/\s+/g, ' ').trim().slice(0, 220);
      break;
    }
  }

  if (
    !matchedDuration &&
    typeof searchFetcher !== 'function' &&
    fetchImpl === fetch &&
    typeof aiWarrantyLookup === 'function'
  ) {
    const aiWarranty = await aiWarrantyLookup({ brand, productName, category }).catch(
      () => null
    );
    if (aiWarranty?.durationValue && aiWarranty?.durationUnit) {
      matchedDuration = resolveDurationFields({
        durationValue: aiWarranty.durationValue,
        durationUnit: aiWarranty.durationUnit,
        warrantyDurationMonths: aiWarranty.warrantyDurationMonths,
      });
      matchedQuery = queries[0] || `${brand} ${productName} standard warranty`;
      matchedSnippetPreview =
        aiWarranty.summary ||
        `AI manufacturer warranty lookup for ${brand} ${productName}`;
    }
  }

  const categoryNorm = getCategoryWarrantyNorm(category);

  if (matchedDuration) {
    const expiryDate = calculateExpiryDate(
      effectivePurchaseDate,
      matchedDuration.durationValue,
      matchedDuration.durationUnit
    );
    const entry = {
      warrantyFound: true,
      matchedOnline: true,
      warrantySource: 'online_lookup',
      durationValue: matchedDuration.durationValue,
      durationUnit: matchedDuration.durationUnit,
      warrantyDurationMonths: matchedDuration.warrantyDurationMonths,
      queriesUsed: queries,
      matchedQuery,
      snippetPreview: matchedSnippetPreview,
      categoryNorm,
    };

    if (cacheKey) {
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
      }
      cache.set(cacheKey, entry);
    }

    return {
      ...entry,
      cached: false,
      expiryDate,
      computedExpiryDate: expiryDate,
    };
  }

  // Cache negative online lookup so repeat imports of the same unindexed item don't spam search
  const fallbackEntry = {
    warrantyFound: Boolean(allowCategoryFallback),
    matchedOnline: false,
    warrantySource: allowCategoryFallback ? 'online_lookup' : 'category_norm_fallback',
    fallbackReason: 'No specific manufacturer warranty period found online',
    durationValue: categoryNorm.durationValue,
    durationUnit: categoryNorm.durationUnit,
    warrantyDurationMonths: categoryNorm.warrantyDurationMonths,
    queriesUsed: queries,
    matchedQuery: '',
    snippetPreview: '',
    categoryNorm,
  };

  if (cacheKey) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
    cache.set(cacheKey, fallbackEntry);
  }

  const fallbackExpiry = allowCategoryFallback
    ? calculateExpiryDate(
        effectivePurchaseDate,
        categoryNorm.durationValue,
        categoryNorm.durationUnit
      )
    : '';

  return {
    ...fallbackEntry,
    cached: false,
    expiryDate: fallbackExpiry,
    computedExpiryDate: fallbackExpiry,
  };
}
