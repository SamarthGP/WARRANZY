import { getServerConfig } from '../config.js';
import { normalizePhoneVariants } from '../utils/phoneUtils.js';
import {
  resolveDurationFields,
  sanitizeWarrantyIdentifier,
  WARRANTY_CATEGORIES,
} from '../utils/warrantyUtils.js';
import {
  isGenericBrandDescriptor,
  normalizeDateString,
} from './gmailWarrantyScanner.js';

function stripMarkdownJsonFences(raw = '') {
  return String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function buildAiExtractionPrompt({ text, subject = '', from = '', date = '' }) {
  const truncatedText = String(text || '').slice(0, 6000);
  const contextLines = [
    subject ? `Subject: ${subject}` : '',
    from ? `From: ${from}` : '',
    date ? `Email/Receipt Date: ${date}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    'Extract structured warranty bill fields from the following raw invoice/receipt text.',
    'Return strictly a single JSON object (no markdown fences, no commentary) with these exact keys:',
    '{',
    '  "productName": string,',
    '  "brand": string,',
    '  "category": "Electronics" | "Appliances" | "Gadgets" | "Vehicles" | "Home & Furniture" | "Other",',
    '  "purchaseDate": "YYYY-MM-DD" | null,',
    '  "durationValue": number | null,',
    '  "durationUnit": "months" | "years" | null,',
    '  "expiryDate": "YYYY-MM-DD" | null,',
    '  "invoiceNumber": string,',
    '  "orderId": string,',
    '  "serialOrModel": string,',
    '  "sellerName": string,',
    '  "linkedPhone": string,',
    '  "isWarrantyEligible": boolean,',
    '  "rejectionReason": string',
    '}',
    'Rules:',
    '1. productName: extract the complete, clean product title from the invoice line item without truncating mid-phrase and without seller, GSTIN, FSSAI, or address clutter.',
    '2. brand: extract the actual manufacturer/brand name of the product (e.g., Pigeon, Sony, Samsung, LG, HP, Apple, Dell, Lenovo, Bosch, Philips, Boat, Dyson, Asus, Whirlpool, or any company/brand on the bill). NEVER return a generic category/adjective (Air, Digital, Smart, Wireless, Pro, Max, Ultra, Mini, Electric, Portable, LED, Steel, Nonstick) and NEVER return a third-party seller/marketplace (Spwave Pvt Ltd, Amazon, Flipkart, Croma, Reliance Digital) unless they manufactured it. Use "Unknown" only if no manufacturer can be inferred.',
    '3. Parse Indian DD-MM-YYYY and DD/MM/YYYY dates accurately to YYYY-MM-DD.',
    '4. Only populate durationValue/durationUnit or expiryDate if explicitly stated in the text (otherwise set them to null).',
    '5. Set isWarrantyEligible=false for food delivery, restaurants, groceries, tickets, bank/trading statements, or non-warranty services.',
    contextLines ? `\nContext:\n${contextLines}` : '',
    `\nBill Text:\n${truncatedText}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function sanitizeAiExtractionPayload(rawObj) {
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return null;
  }

  const productName = String(rawObj.productName || '').trim().slice(0, 140);
  const rawBrand = String(rawObj.brand || '').trim().slice(0, 80);
  const brand =
    rawBrand &&
    !/^(null|undefined|n\/a|none)$/i.test(rawBrand) &&
    !isGenericBrandDescriptor(rawBrand)
      ? rawBrand
      : 'Unknown';
  const category = WARRANTY_CATEGORIES.includes(rawObj.category)
    ? rawObj.category
    : 'Other';
  const purchaseDate = normalizeDateString(rawObj.purchaseDate) || null;
  const expiryDate = normalizeDateString(rawObj.expiryDate) || null;

  const rawDurationVal = Number(rawObj.durationValue);
  const rawUnit = String(rawObj.durationUnit || '').trim().toLowerCase();
  let durationValue = null;
  let durationUnit = null;
  let warrantyDurationMonths = null;

  if (Number.isFinite(rawDurationVal) && rawDurationVal > 0 && rawDurationVal <= 120) {
    const resolved = resolveDurationFields({
      durationValue: rawDurationVal,
      durationUnit: rawUnit === 'years' ? 'years' : 'months',
    });
    if (resolved.warrantyDurationMonths <= 120) {
      durationValue = resolved.durationValue;
      durationUnit = resolved.durationUnit;
      warrantyDurationMonths = resolved.warrantyDurationMonths;
    }
  }

  const phoneNorm = rawObj.linkedPhone
    ? normalizePhoneVariants(String(rawObj.linkedPhone))
    : null;

  return {
    productName,
    brand,
    category,
    purchaseDate,
    durationValue,
    durationUnit,
    warrantyDurationMonths,
    expiryDate,
    invoiceNumber: sanitizeWarrantyIdentifier(rawObj.invoiceNumber),
    orderId: sanitizeWarrantyIdentifier(rawObj.orderId),
    serialOrModel: sanitizeWarrantyIdentifier(rawObj.serialOrModel),
    sellerName: /^(unknown|n\/a|none|null|na)$/i.test(String(rawObj.sellerName || '').trim())
      ? ''
      : String(rawObj.sellerName || '').trim().slice(0, 80),
    linkedPhone: phoneNorm ? phoneNorm.formatted : '',
    isWarrantyEligible: rawObj.isWarrantyEligible !== false,
    rejectionReason: String(rawObj.rejectionReason || '').trim().slice(0, 160),
  };
}

/**
 * Extract structured bill & warranty fields using configured AI API (Gemini or OpenAI),
 * returning `{ usedAi: false, extracted: null }` cleanly if unconfigured or on failure.
 */
export async function extractBillWithAi(
  { text = '', subject = '', from = '', date = '' } = {},
  { config = getServerConfig(), fetchImpl = fetch } = {}
) {
  const aiApiKey = config?.aiApiKey?.trim() || '';
  const cleanText = String(text || '').trim();
  if (!aiApiKey || !cleanText || typeof fetchImpl !== 'function') {
    return { usedAi: false, extracted: null, reason: 'AI extractor unconfigured' };
  }

  const prompt = buildAiExtractionPrompt({ text: cleanText, subject, from, date });
  const customModel = config?.aiModel?.trim() || '';

  try {
    let rawContent = '';
    if (aiApiKey.startsWith('sk-')) {
      const model = customModel || 'gpt-4o-mini';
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
          max_tokens: 700,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp?.ok) {
        const errBody = await resp?.json?.().catch(() => null);
        const errMsg = errBody?.error?.message || `AI HTTP ${resp?.status || 'error'}`;
        console.error('[aiBillExtractor] OpenAI API error:', {
          model,
          status: resp?.status,
          error: errMsg,
        });
        return { usedAi: false, extracted: null, reason: errMsg };
      }
      const data = await resp.json().catch(() => null);
      rawContent = data?.choices?.[0]?.message?.content || '';
    } else {
      const candidateModels = customModel
        ? [customModel]
        : ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];

      for (const model of candidateModels) {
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
              maxOutputTokens: 700,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (!resp?.ok) {
          const errBody = await resp?.json?.().catch(() => null);
          const apiMessage =
            errBody?.error?.message ||
            errBody?.message ||
            `Gemini HTTP ${resp?.status || 'error'}`;
          console.error('[aiBillExtractor] Gemini API error:', {
            model,
            status: resp?.status,
            error: apiMessage,
          });
          if (model === candidateModels[candidateModels.length - 1]) {
            return {
              usedAi: false,
              extracted: null,
              reason: `Gemini HTTP ${resp?.status || 'error'}: ${apiMessage}`,
            };
          }
          continue;
        }
        const data = await resp.json().catch(() => null);
        rawContent = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (rawContent) break;
      }
    }

    if (!rawContent) {
      console.error('[aiBillExtractor] Empty response content from AI model.');
      return { usedAi: false, extracted: null, reason: 'Empty response from AI model' };
    }

    const parsedJson = JSON.parse(stripMarkdownJsonFences(rawContent));
    const sanitized = sanitizeAiExtractionPayload(parsedJson);
    if (!sanitized) {
      console.error('[aiBillExtractor] Invalid AI JSON structure.');
      return { usedAi: false, extracted: null, reason: 'Invalid AI JSON structure' };
    }

    console.log('[aiBillExtractor] Extracted bill fields:', {
      productName: sanitized.productName,
      brand: sanitized.brand,
      category: sanitized.category,
      purchaseDate: sanitized.purchaseDate,
      duration: sanitized.durationValue
        ? `${sanitized.durationValue} ${sanitized.durationUnit}`
        : null,
      isWarrantyEligible: sanitized.isWarrantyEligible,
    });

    return {
      usedAi: true,
      extracted: sanitized,
      reason: 'Extracted with AI',
    };
  } catch (err) {
    console.error('[aiBillExtractor] Extraction failed:', err?.message || err);
    return {
      usedAi: false,
      extracted: null,
      reason: err?.message || 'AI extraction failed',
    };
  }
}

/**
 * Look up standard official manufacturer warranty period (in India) via Gemini
 * when a pasted/uploaded invoice omits the warranty duration and web search snippets fail.
 */
export async function lookupStandardWarrantyWithAi(
  { brand = '', productName = '', category = 'Other' } = {},
  { config = getServerConfig(), fetchImpl = fetch } = {}
) {
  const aiApiKey = config?.aiApiKey?.trim() || '';
  if (!aiApiKey || aiApiKey.startsWith('sk-') || typeof fetchImpl !== 'function') {
    return null;
  }
  const target = [brand && brand !== 'Unknown' ? brand : '', productName]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!target) return null;

  const customModel = config?.aiModel?.trim() || '';
  const model = customModel || 'gemini-3.5-flash-lite';
  const prompt = [
    `What is the standard official manufacturer base warranty period in India for "${target}" (category: ${category})?`,
    'Respond with strictly a JSON object: {"durationValue": number | null, "durationUnit": "months" | "years" | null, "summary": string}.',
    'Set null only if this item clearly carries no manufacturer warranty (such as food, clothing, or services).',
  ].join('\n');

  try {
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
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(stripMarkdownJsonFences(rawText));
    const val = Number(parsed?.durationValue);
    if (!Number.isFinite(val) || val <= 0 || val > 120) return null;
    const resolved = resolveDurationFields({
      durationValue: val,
      durationUnit: String(parsed?.durationUnit || '').toLowerCase() === 'years' ? 'years' : 'months',
    });
    if (resolved.warrantyDurationMonths <= 0 || resolved.warrantyDurationMonths > 120) {
      return null;
    }
    return {
      ...resolved,
      summary: String(parsed?.summary || '').trim().slice(0, 220),
    };
  } catch {
    return null;
  }
}
