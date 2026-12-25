import { normalizePhoneVariants } from '../utils/phoneUtils.js';
import {
  calculateExpiryDate,
  evaluateWarrantyStatus,
  resolveDurationFields,
} from '../utils/warrantyUtils.js';
import {
  extractBillWithAi,
  lookupStandardWarrantyWithAi,
} from './aiBillExtractor.js';
import {
  extractWarrantyFields,
  isEligibleForOnlineWarrantyLookup,
  isGenericBrandDescriptor,
  isWarrantyEmail,
  stripHtmlAndNoise,
} from './gmailWarrantyScanner.js';
import {
  extractEmbeddedImageText,
  extractTextFromPdfBuffer,
} from './pdfTextService.js';
import { lookupManufacturerWarranty } from './warrantyLookup.js';

const MAX_BILL_BYTES = 3 * 1024 * 1024;
const SUPPORTED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

/**
 * Decode a base64 data URL into `{ mimeType, buffer }`, validating encoding and size.
 */
export function parseBillDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(
    String(dataUrl || '').trim()
  );
  if (!match) {
    const err = new Error('Invalid base64 data URL format.');
    err.statusCode = 400;
    err.code = 'INVALID_DATA_URL';
    throw err;
  }

  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    const err = new Error('Uploaded bill payload is empty.');
    err.statusCode = 400;
    err.code = 'EMPTY_FILE';
    throw err;
  }
  if (buffer.length > MAX_BILL_BYTES) {
    const err = new Error('Bill file size must be 3 MB or smaller.');
    err.statusCode = 413;
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  return { mimeType, buffer };
}

function extractPhoneFromText(rawPhone, text) {
  const direct = rawPhone ? normalizePhoneVariants(rawPhone) : null;
  if (direct) return direct.formatted;

  const source = String(text || '');
  const labeledMatches = [
    /(?:Phone|Mobile|Mob\.?|Tel|Contact(?:\s*(?:No\.?|Number))?|Registered\s*(?:Mobile|Phone))\s*[:\-]?\s*(\+?\d[\d\s()-]{8,16}\d)/gi,
  ];
  for (const pattern of labeledMatches) {
    let match;
    while ((match = pattern.exec(source)) !== null) {
      if (/\d{1,2}[-/]\d{1,2}[-/]20\d{2}/.test(match[1])) continue;
      const normalized = normalizePhoneVariants(match[1]);
      if (normalized) return normalized.formatted;
    }
  }

  const standaloneIndian = /(?:^|[\s,:])(\+?91[\s-]?[6-9]\d{9}|[6-9]\d{9})(?=$|[\s,.)])/m.exec(
    source
  );
  if (standaloneIndian) {
    const normalized = normalizePhoneVariants(standaloneIndian[1]);
    if (normalized) return normalized.formatted;
  }
  return '';
}

/**
 * Extract only warranty-relevant fields from PDF, plain/HTML text, or image/OCR input,
 * filtering out non-warranty receipts (food, movie tickets, apparel, payments, newsletters).
 */
export async function parseBillContent({
  text = '',
  html = '',
  pdfBase64 = '',
  imageBase64 = '',
  dataUrl = '',
  ocrText = '',
  subject = '',
  from = '',
  date = '',
  fileName = '',
  phoneNumber = '',
  ocrExtractor = null,
  searchFetcher = null,
  warrantyLookup = lookupManufacturerWarranty,
  aiExtractor = extractBillWithAi,
  aiWarrantyLookup = lookupStandardWarrantyWithAi,
  useAi = undefined,
  skipAi = false,
  allowCategoryFallback = false,
  skipOnlineLookup = false,
  now = new Date(),
} = {}) {
  let inputType = 'text';
  const collectedParts = [];

  if (dataUrl) {
    const parsed = parseBillDataUrl(dataUrl);
    if (parsed.mimeType === 'application/pdf') {
      inputType = 'pdf';
      const pdfText = extractTextFromPdfBuffer(parsed.buffer);
      if (!pdfText && !ocrText && !text) {
        const err = new Error(
          'Could not extract selectable text from PDF. Verify it is a valid PDF or upload scanned OCR text.'
        );
        err.statusCode = 422;
        err.code = 'UNREADABLE_PDF';
        throw err;
      }
      if (pdfText) collectedParts.push(pdfText);
    } else if (SUPPORTED_IMAGE_MIME.has(parsed.mimeType)) {
      inputType = 'image';
      const embeddedText = extractEmbeddedImageText(parsed.buffer);
      if (embeddedText) collectedParts.push(embeddedText);
      if (!embeddedText && !ocrText && typeof ocrExtractor === 'function') {
        const externalText = await ocrExtractor(parsed.buffer, parsed.mimeType);
        if (externalText) collectedParts.push(String(externalText));
      }
    } else if (parsed.mimeType.startsWith('text/')) {
      inputType = parsed.mimeType === 'text/html' ? 'html' : 'text';
      collectedParts.push(parsed.buffer.toString('utf8'));
    } else {
      const err = new Error(
        `Unsupported bill MIME type "${parsed.mimeType}". Use PDF, PNG/JPG/WEBP, HTML, or plain text.`
      );
      err.statusCode = 415;
      err.code = 'UNSUPPORTED_MEDIA_TYPE';
      throw err;
    }
  } else if (pdfBase64) {
    inputType = 'pdf';
    const pdfBuf = Buffer.from(String(pdfBase64).trim(), 'base64');
    if (pdfBuf.length > MAX_BILL_BYTES) {
      const err = new Error('PDF file size must be 3 MB or smaller.');
      err.statusCode = 413;
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
    const pdfText = extractTextFromPdfBuffer(pdfBuf);
    if (!pdfText && !ocrText && !text) {
      const err = new Error(
        'Could not extract readable text from the provided PDF buffer.'
      );
      err.statusCode = 422;
      err.code = 'UNREADABLE_PDF';
      throw err;
    }
    if (pdfText) collectedParts.push(pdfText);
  } else if (imageBase64) {
    inputType = 'image';
    const imgBuf = Buffer.from(String(imageBase64).trim(), 'base64');
    if (imgBuf.length > MAX_BILL_BYTES) {
      const err = new Error('Image file size must be 3 MB or smaller.');
      err.statusCode = 413;
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
    const embeddedText = extractEmbeddedImageText(imgBuf);
    if (embeddedText) collectedParts.push(embeddedText);
    if (!embeddedText && !ocrText && typeof ocrExtractor === 'function') {
      const externalText = await ocrExtractor(imgBuf, 'image/png');
      if (externalText) collectedParts.push(String(externalText));
    }
  }

  if (html) {
    if (!dataUrl && !pdfBase64 && !imageBase64) inputType = 'html';
    collectedParts.push(html);
  }
  if (text) collectedParts.push(text);
  if (ocrText) collectedParts.push(ocrText);

  const mergedRaw = collectedParts.join('\n').trim();
  if (!mergedRaw) {
    if (inputType === 'image') {
      return {
        success: true,
        inputType: 'image',
        warrantyFound: false,
        reason:
          'Image receipt received without embedded/OCR text. Provide ocrText or use a text-based PDF/invoice.',
        warranty: null,
        textLength: 0,
      };
    }
    const err = new Error(
      'Provide bill text, HTML, PDF, or image receipt content to parse.'
    );
    err.statusCode = 400;
    err.code = 'EMPTY_BILL_INPUT';
    throw err;
  }

  const cleanedText = stripHtmlAndNoise(mergedRaw);
  const cleanedSubject = String(subject || '').trim();
  const fallbackFileTitle = String(fileName || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  const effectiveSubject = cleanedSubject || (cleanedText ? '' : fallbackFileTitle);

  const detectedPhone = extractPhoneFromText(phoneNumber, cleanedText);

  const verdict = isWarrantyEmail({
    subject: effectiveSubject || fallbackFileTitle,
    from,
    bodyText: cleanedText,
  });

  // AI extraction path for all text-bearing bills (PDF, pasted text, HTML, OCR, email)
  const shouldTryAi =
    !skipAi &&
    typeof aiExtractor === 'function' &&
    useAi !== false;
  let aiReason = '';

  if (shouldTryAi && cleanedText) {
    const aiRes = await aiExtractor({
      text: cleanedText,
      subject: effectiveSubject,
      from,
      date,
    });

    if (!aiRes?.usedAi && aiRes?.reason && aiRes.reason !== 'AI extractor unconfigured') {
      aiReason = aiRes.reason;
      console.warn('[billParser] Falling back to deterministic parser:', aiReason);
    }

    if (aiRes?.usedAi && aiRes.extracted) {
      const ai = aiRes.extracted;
      const detFields = extractWarrantyFields(
        {
          id: '',
          subject: effectiveSubject,
          from,
          date,
          bodyText: cleanedText,
        },
        now
      );

      // Filter out non-warranty food, grocery, or service bills flagged by AI (unless explicit invoice warranty exists)
      if (ai.isWarrantyEligible === false && !verdict.accepted) {
        return {
          success: true,
          inputType,
          aiExtracted: true,
          warrantyFound: false,
          reason:
            ai.rejectionReason ||
            verdict.reason ||
            'Filtered out non-warranty food, grocery, or service receipt',
          warranty: null,
          partialWarranty: null,
          extractedTextPreview: cleanedText.slice(0, 360),
          textLength: cleanedText.length,
        };
      }

      const productName = ai.productName || detFields.productName;
      const brand =
        ai.brand && ai.brand !== 'Unknown' && !isGenericBrandDescriptor(ai.brand)
          ? ai.brand
          : detFields.brand;
      const category =
        ai.category && ai.category !== 'Other' ? ai.category : detFields.category;
      const purchaseDate = ai.purchaseDate || detFields.purchaseDate;
      const invoiceNumber = ai.invoiceNumber || detFields.invoiceNumber;
      const orderId = ai.orderId || detFields.orderId;
      const serialOrModel = ai.serialOrModel || detFields.serialOrModel;
      const sellerName = ai.sellerName || detFields.sellerName;
      const resolvedPhone =
        ai.linkedPhone || detectedPhone || detFields.phoneNumber || '';

      const hasExplicitAiDuration = Boolean(ai.durationValue && ai.durationUnit);
      const hasExplicitAiExpiry = Boolean(ai.expiryDate);

      if (hasExplicitAiDuration || hasExplicitAiExpiry || detFields.hasExplicitWarranty) {
        const duration = resolveDurationFields(
          hasExplicitAiDuration
            ? { durationValue: ai.durationValue, durationUnit: ai.durationUnit }
            : {
                durationValue: detFields.durationValue,
                durationUnit: detFields.durationUnit,
                warrantyDurationMonths: detFields.warrantyDurationMonths,
              }
        );
        const explicitExpiry = ai.expiryDate || detFields.expiryDate || null;
        const computedExpiryDate =
          explicitExpiry ||
          calculateExpiryDate(
            purchaseDate,
            duration.durationValue,
            duration.durationUnit
          );
        const { status } = evaluateWarrantyStatus(
          computedExpiryDate || purchaseDate,
          now
        );

        return {
          success: true,
          inputType,
          aiExtracted: true,
          warrantyFound: true,
          warrantySource: 'invoice_explicit',
          reason: 'Warranty extracted via AI from pasted bill text',
          extractedTextPreview: cleanedText.slice(0, 360),
          textLength: cleanedText.length,
          warranty: {
            productName,
            brand,
            category,
            purchaseDate,
            durationValue: duration.durationValue,
            durationUnit: duration.durationUnit,
            warrantyDurationMonths: duration.warrantyDurationMonths,
            ...(explicitExpiry ? { expiryDate: explicitExpiry } : {}),
            computedExpiryDate,
            status,
            invoiceNumber,
            orderId,
            serialOrModel,
            ...(sellerName ? { sellerName } : {}),
            ...(detFields.amountPaid ? { amountPaid: detFields.amountPaid } : {}),
            ...(resolvedPhone ? { phoneNumber: resolvedPhone } : {}),
            warrantySource: 'invoice_explicit',
            warrantyFound: true,
          },
        };
      }

      if (!skipOnlineLookup && productName && productName !== 'Purchased Product') {
        const lookup = await warrantyLookup(
          { brand, productName, category, purchaseDate },
          { searchFetcher, aiWarrantyLookup, allowCategoryFallback }
        );

        if (lookup?.warrantyFound && lookup.computedExpiryDate) {
          const { status } = evaluateWarrantyStatus(lookup.computedExpiryDate, now);
          return {
            success: true,
            inputType,
            aiExtracted: true,
            warrantyFound: true,
            warrantySource: lookup.warrantySource || 'online_lookup',
            lookupCached: Boolean(lookup.cached),
            lookupQueries: lookup.queriesUsed || [],
            reason: lookup.matchedOnline
              ? `AI extracted fields & online lookup matched ${brand} ${productName}`
              : `AI extracted fields & estimated via standard ${category} warranty norm`,
            extractedTextPreview: cleanedText.slice(0, 360),
            textLength: cleanedText.length,
            warranty: {
              productName,
              brand,
              category,
              purchaseDate,
              durationValue: lookup.durationValue,
              durationUnit: lookup.durationUnit,
              warrantyDurationMonths: lookup.warrantyDurationMonths,
              computedExpiryDate: lookup.computedExpiryDate,
              status,
              invoiceNumber,
              orderId,
              serialOrModel,
              ...(sellerName ? { sellerName } : {}),
              ...(detFields.amountPaid ? { amountPaid: detFields.amountPaid } : {}),
              ...(resolvedPhone ? { phoneNumber: resolvedPhone } : {}),
              warrantySource: lookup.warrantySource || 'online_lookup',
              warrantyFound: true,
            },
          };
        }
      }

      return {
        success: true,
        inputType,
        aiExtracted: true,
        warrantyFound: false,
        reason: 'No explicit or online warranty duration found; review and confirm below.',
        warranty: null,
        partialWarranty: {
          productName,
          brand,
          category,
          purchaseDate,
          warrantyDurationMonths: null,
          computedExpiryDate: '',
          invoiceNumber,
          orderId,
          serialOrModel,
          ...(sellerName ? { sellerName } : {}),
          ...(detFields.amountPaid ? { amountPaid: detFields.amountPaid } : {}),
          phoneNumber: resolvedPhone,
          warrantyFound: false,
        },
        extractedTextPreview: cleanedText.slice(0, 360),
        textLength: cleanedText.length,
      };
    }
  }

  if (!verdict.accepted) {
    const isExplicitNoise = /^Filtered out \((food or ticket|trading or bank|newsletter|warranzy alert)/i.test(
      verdict.reason || ''
    );
    let partialWarranty = null;
    if (!isExplicitNoise && cleanedText) {
      const partial = extractWarrantyFields(
        {
          id: '',
          subject: effectiveSubject,
          from,
          date,
          bodyText: cleanedText,
        },
        now
      );

      const eligibleForLookup = isEligibleForOnlineWarrantyLookup({
        subject: effectiveSubject,
        from,
        bodyText: cleanedText,
        extracted: partial,
      });

      if (eligibleForLookup && !skipOnlineLookup) {
        const lookup = await warrantyLookup(
          {
            brand: partial.brand,
            productName: partial.productName,
            category: partial.category,
            purchaseDate: partial.purchaseDate,
          },
          { searchFetcher, aiWarrantyLookup, allowCategoryFallback }
        );

        if (lookup?.warrantyFound && lookup.computedExpiryDate) {
          const { status } = evaluateWarrantyStatus(lookup.computedExpiryDate, now);
          return {
            success: true,
            inputType,
            aiExtracted: false,
            ...(aiReason ? { aiReason } : {}),
            warrantyFound: true,
            warrantySource: lookup.warrantySource || 'online_lookup',
            lookupCached: Boolean(lookup.cached),
            lookupQueries: lookup.queriesUsed || [],
            reason: lookup.matchedOnline
              ? `Manufacturer warranty matched online for ${partial.brand} ${partial.productName}`
              : `Estimated via standard ${partial.category} warranty norm`,
            extractedTextPreview: cleanedText.slice(0, 360),
            textLength: cleanedText.length,
            warranty: {
              productName: partial.productName,
              brand: partial.brand,
              category: partial.category,
              purchaseDate: partial.purchaseDate,
              durationValue: lookup.durationValue,
              durationUnit: lookup.durationUnit,
              warrantyDurationMonths: lookup.warrantyDurationMonths,
              computedExpiryDate: lookup.computedExpiryDate,
              status,
              invoiceNumber: partial.invoiceNumber,
              orderId: partial.orderId,
              serialOrModel: partial.serialOrModel,
              ...(partial.sellerName ? { sellerName: partial.sellerName } : {}),
              ...(partial.amountPaid ? { amountPaid: partial.amountPaid } : {}),
              ...(detectedPhone || partial.phoneNumber
                ? { phoneNumber: detectedPhone || partial.phoneNumber }
                : {}),
              warrantySource: lookup.warrantySource || 'online_lookup',
              warrantyFound: true,
            },
          };
        }
      }

      partialWarranty = {
        productName: partial.productName,
        brand: partial.brand,
        category: partial.category,
        purchaseDate: partial.purchaseDate,
        warrantyDurationMonths: null,
        computedExpiryDate: '',
        invoiceNumber: partial.invoiceNumber,
        orderId: partial.orderId,
        serialOrModel: partial.serialOrModel,
        ...(partial.sellerName ? { sellerName: partial.sellerName } : {}),
        ...(partial.amountPaid ? { amountPaid: partial.amountPaid } : {}),
        phoneNumber: detectedPhone || partial.phoneNumber || '',
        warrantyFound: false,
      };
    }

    return {
      success: true,
      inputType,
      aiExtracted: false,
      ...(aiReason ? { aiReason } : {}),
      warrantyFound: false,
      reason: verdict.reason,
      warranty: null,
      partialWarranty,
      extractedTextPreview: cleanedText.slice(0, 360),
      textLength: cleanedText.length,
    };
  }

  const extracted = extractWarrantyFields(
    {
      id: '',
      subject: effectiveSubject,
      from,
      date,
      bodyText: cleanedText,
    },
    now
  );

  return {
    success: true,
    inputType,
    aiExtracted: false,
    ...(aiReason ? { aiReason } : {}),
    warrantyFound: true,
    warrantySource: 'invoice_explicit',
    reason: verdict.reason,
    extractedTextPreview: cleanedText.slice(0, 360),
    textLength: cleanedText.length,
    warranty: {
      productName: extracted.productName,
      brand: extracted.brand,
      category: extracted.category,
      purchaseDate: extracted.purchaseDate,
      durationValue: extracted.durationValue,
      durationUnit: extracted.durationUnit,
      warrantyDurationMonths: extracted.warrantyDurationMonths,
      ...(extracted.expiryDate ? { expiryDate: extracted.expiryDate } : {}),
      computedExpiryDate: extracted.computedExpiryDate,
      status: extracted.status,
      invoiceNumber: extracted.invoiceNumber,
      orderId: extracted.orderId,
      serialOrModel: extracted.serialOrModel,
      ...(extracted.sellerName ? { sellerName: extracted.sellerName } : {}),
      ...(extracted.amountPaid ? { amountPaid: extracted.amountPaid } : {}),
      ...(detectedPhone || extracted.phoneNumber
        ? { phoneNumber: detectedPhone || extracted.phoneNumber }
        : {}),
      warrantySource: 'invoice_explicit',
      warrantyFound: true,
    },
  };
}
