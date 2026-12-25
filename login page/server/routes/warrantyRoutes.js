import crypto from 'node:crypto';
import express from 'express';
import zlib from 'node:zlib';
import { getServerConfig } from '../config.js';
import { createSessionMiddleware } from '../middleware/authMiddleware.js';
import {
  buildReceiptAttachment,
  enrichWarranty,
} from '../per-bill-action/perBillService.js';
import { parseBillContent } from '../services/billParser.js';
import { createMerchantIntegrationRegistry } from '../services/merchantIntegrations.js';
import {
  evaluatePhoneLinkedBillWithLookup,
  normalizePhoneVariants,
  toWarrantyOnlyRecord,
} from '../services/phoneBillService.js';
import { lookupManufacturerWarranty } from '../services/warrantyLookup.js';
import { verifySignedToken } from '../services/tokenService.js';
import {
  calculateExpiryDate,
  getTodayLocalIso,
  normalizeSourceType,
  resolveDurationFields,
  WARRANTY_CATEGORIES,
} from '../utils/warrantyUtils.js';

async function buildWarrantiesSnapshot(dbStore, ownerEmail) {
  const records = await dbStore.listWarranties(ownerEmail);
  const items = records.map(enrichWarranty);

  const summary = {
    total: items.length,
    active: 0,
    expiringSoon: 0,
    expired: 0,
  };

  for (const item of items) {
    if (item.status === 'active') summary.active += 1;
    else if (item.status === 'expiring_soon') summary.expiringSoon += 1;
    else summary.expired += 1;
  }

  const alerts = items
    .filter((item) => item.status !== 'active')
    .sort((a, b) => a.daysRemaining - b.daysRemaining);
  return { items, summary, alerts };
}

function buildSamplePdfDataUrl(lines) {
  const ops = lines
    .map((line) => `(${String(line).replace(/([()\\])/g, '\\$1')}) Tj`)
    .join('\n');
  const compressed = zlib.deflateSync(Buffer.from(`BT\n${ops}\nET`, 'latin1'));
  const fullPdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
      'latin1'
    ),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);
  return `data:application/pdf;base64,${fullPdf.toString('base64')}`;
}

function isoDateDaysFromToday(offsetDays) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function computeForwardingToken(email, hmacSecret) {
  return crypto
    .createHmac('sha256', String(hmacSecret || 'warranzy-dev-secret'))
    .update(String(email || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 12);
}

function extractForwardingTokenFromRequest(req) {
  const explicit = String(
    req.body?.forwardingToken ||
      req.headers['x-warranzy-forwarding-token'] ||
      ''
  ).trim();
  if (explicit) return explicit;

  const toHeader = String(req.body?.to || req.body?.recipient || '').trim();
  const aliasMatch = /bills\+([a-f0-9]{8,24})@/i.exec(toHeader);
  return aliasMatch ? aliasMatch[1].toLowerCase() : '';
}

function mergeConfirmedWarrantyOverrides(parsedWarranty, overrides = {}, sourceType, defaultPhone) {
  const hasExplicitWarranty = Boolean(
    parsedWarranty ||
      (overrides.confirmWarranty &&
        (Number(overrides.warrantyDurationMonths) > 0 ||
          Number(overrides.durationValue) > 0 ||
          overrides.expiryDate))
  );
  if (!hasExplicitWarranty) return null;

  const purchaseDate = String(
    overrides.purchaseDate ||
      parsedWarranty?.purchaseDate ||
      getTodayLocalIso()
  ).slice(0, 10);

  const duration = resolveDurationFields(
    Number(overrides.durationValue) > 0 && overrides.durationUnit
      ? {
          durationValue: overrides.durationValue,
          durationUnit: overrides.durationUnit,
          warrantyDurationMonths: overrides.warrantyDurationMonths,
        }
      : Number(overrides.warrantyDurationMonths) > 0
        ? {
            warrantyDurationMonths: overrides.warrantyDurationMonths,
            durationUnit: overrides.durationUnit || parsedWarranty?.durationUnit || 'months',
          }
        : parsedWarranty || {}
  );

  const expiryDate = overrides.expiryDate || parsedWarranty?.expiryDate || null;
  const computedExpiryDate =
    expiryDate ||
    calculateExpiryDate(purchaseDate, duration.durationValue, duration.durationUnit);
  const phoneVar = normalizePhoneVariants(
    overrides.phoneNumber ||
      overrides.linkedPhone ||
      parsedWarranty?.phoneNumber ||
      parsedWarranty?.linkedPhone ||
      defaultPhone
  );

  return toWarrantyOnlyRecord({
    productName: String(
      overrides.productName || parsedWarranty?.productName || 'Purchased Product'
    )
      .trim()
      .slice(0, 140),
    brand: String(overrides.brand || parsedWarranty?.brand || 'Unknown')
      .trim()
      .slice(0, 80),
    category: WARRANTY_CATEGORIES.includes(overrides.category)
      ? overrides.category
      : parsedWarranty?.category || 'Other',
    phoneNumber: phoneVar ? phoneVar.formatted : '',
    sourceType,
    purchaseDate,
    durationValue: duration.durationValue,
    durationUnit: duration.durationUnit,
    warrantyDurationMonths: duration.warrantyDurationMonths,
    ...(expiryDate ? { expiryDate } : {}),
    computedExpiryDate,
    invoiceNumber: String(
      overrides.invoiceNumber || parsedWarranty?.invoiceNumber || ''
    ).trim(),
    orderId: String(overrides.orderId || parsedWarranty?.orderId || '').trim(),
    serialOrModel: String(
      overrides.serialOrModel ||
        overrides.serialNumber ||
        parsedWarranty?.serialOrModel ||
        ''
    ).trim(),
    sellerName: String(
      overrides.sellerName || parsedWarranty?.sellerName || ''
    ).trim(),
    amountPaid: String(
      overrides.amountPaid || parsedWarranty?.amountPaid || ''
    ).trim(),
    warrantySource: String(
      overrides.warrantySource ||
        parsedWarranty?.warrantySource ||
        (overrides.confirmWarranty && !parsedWarranty ? 'manual' : 'invoice_explicit')
    ).trim(),
  });
}

/**
 * Authenticated CRUD + receipt preview routes for Warranzy bill & warranty tracking.
 */
export function createWarrantyRouter({
  dbStore,
  scanManager,
  mailer = null,
  merchantRegistry = createMerchantIntegrationRegistry(),
  aiExtractor = null,
}) {
  const router = express.Router();

  // Supports both Bearer-authenticated users and HMAC forwarding-alias webhooks
  router.post('/ingest/forwarded', async (req, res) => {
    const config = getServerConfig();
    let ownerEmail = '';

    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const tokenCheck = verifySignedToken(authHeader.slice(7).trim(), {
        hmacSecret: config.hmacSecret,
        expectedType: 'session',
      });
      if (!tokenCheck.valid || !tokenCheck.payload?.sub) {
        return res.status(401).json({
          success: false,
          message: 'Invalid or expired session token.',
        });
      }
      ownerEmail = tokenCheck.payload.sub;
    } else {
      const forwardingToken = extractForwardingTokenFromRequest(req);
      if (!forwardingToken || !dbStore?.findUserByForwardingToken) {
        return res.status(401).json({
          success: false,
          code: 'FORWARDING_AUTH_REQUIRED',
          message:
            'Authenticate with Bearer token or send to your dedicated bills+<token>@warranzy.app alias.',
        });
      }
      const matchedUser = await dbStore.findUserByForwardingToken(
        forwardingToken,
        (email) => computeForwardingToken(email, config.hmacSecret)
      );
      if (!matchedUser) {
        return res.status(401).json({
          success: false,
          code: 'INVALID_FORWARDING_TOKEN',
          message: 'Unrecognized forwarding alias token.',
        });
      }
      ownerEmail = matchedUser.email;
    }

    try {
      const attachments = Array.isArray(req.body?.attachments)
        ? req.body.attachments
        : [];
      const firstPdfOrImg = attachments.find(
        (att) => att?.dataUrl || att?.pdfBase64 || att?.imageBase64
      );

      const parsed = await parseBillContent({
        text: req.body?.text || req.body?.bodyText || '',
        html: req.body?.html || req.body?.bodyHtml || '',
        dataUrl: req.body?.dataUrl || firstPdfOrImg?.dataUrl || '',
        pdfBase64: req.body?.pdfBase64 || firstPdfOrImg?.pdfBase64 || '',
        imageBase64: req.body?.imageBase64 || firstPdfOrImg?.imageBase64 || '',
        ocrText: req.body?.ocrText || '',
        subject: req.body?.subject || '',
        from: req.body?.from || '',
        date: req.body?.date || '',
        fileName: req.body?.fileName || firstPdfOrImg?.fileName || '',
        ...(aiExtractor ? { aiExtractor } : {}),
      });

      const user = dbStore?.findUserByEmail
        ? await dbStore.findUserByEmail(ownerEmail)
        : null;
      const shouldSave = req.body?.save !== false;
      const candidate = mergeConfirmedWarrantyOverrides(
        parsed.warranty,
        req.body,
        'forwarded',
        user?.phone || ''
      );

      if (!candidate) {
        return res.status(200).json({
          success: true,
          sourceType: 'forwarded',
          warrantyFound: false,
          saved: false,
          reason: parsed.reason,
          extractedTextPreview: parsed.extractedTextPreview || '',
          warranty: null,
        });
      }

      const sourceEmailId = req.body?.messageId
        ? `fwd_${String(req.body.messageId)}`
        : '';

      if (!shouldSave) {
        return res.status(200).json({
          success: true,
          sourceType: 'forwarded',
          warrantyFound: parsed.warrantyFound,
          saved: false,
          reason: parsed.reason,
          extractedTextPreview: parsed.extractedTextPreview || '',
          warranty: candidate,
        });
      }

      const forwardedReceipt = buildReceiptAttachment(
        req.body?.dataUrl || firstPdfOrImg?.dataUrl,
        req.body?.fileName || firstPdfOrImg?.fileName || 'forwarded-bill'
      );
      const persisted = await dbStore.upsertScannedWarranties(ownerEmail, [
        {
          ...candidate,
          sourceEmailId,
          ...(forwardedReceipt ? { receipt: forwardedReceipt } : {}),
        },
      ]);
      const snapshot = await buildWarrantiesSnapshot(dbStore, ownerEmail);

      return res.status(persisted.addedCount > 0 ? 201 : 200).json({
        success: true,
        sourceType: 'forwarded',
        warrantyFound: true,
        saved: persisted.addedCount > 0,
        duplicate: persisted.duplicateCount > 0,
        enriched: (persisted.enrichedCount || 0) > 0,
        reason:
          persisted.duplicateCount > 0
            ? persisted.enrichedCount > 0
              ? 'Duplicate warranty already tracked (missing details updated)'
              : 'Duplicate warranty already tracked'
            : parsed.reason,
        warranty: persisted.addedItems[0]
          ? toWarrantyOnlyRecord(enrichWarranty(persisted.addedItems[0]))
          : persisted.enrichedItems?.[0]
            ? toWarrantyOnlyRecord(enrichWarranty(persisted.enrichedItems[0]))
            : candidate,
        ...snapshot,
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        code: err.code || 'FORWARDED_INGEST_FAILED',
        warrantyFound: false,
        message: err.message || 'Unable to ingest forwarded email bill.',
      });
    }
  });

  router.use(createSessionMiddleware({ allowQuery: true }));

  router.get('/forwarding-info', (req, res) => {
    const config = getServerConfig();
    const forwardingToken = computeForwardingToken(
      req.userEmail,
      config.hmacSecret
    );
    return res.json({
      success: true,
      sharedAlias: 'bills@warranzy.app',
      personalAlias: `bills+${forwardingToken}@warranzy.app`,
      forwardingToken,
    });
  });

  router.get('/integrations', (_req, res) => {
    return res.json({
      success: true,
      adapters: merchantRegistry.listAdapters(),
      nonApiNote:
        'Apps without official partner APIs are supported cleanly via Gmail scan, dedicated email forwarding (bills@warranzy.app), PDF/image upload, or text paste without unofficial scraping.',
    });
  });

  router.post('/ingest/merchant', async (req, res) => {
    const user = dbStore?.findUserByEmail
      ? await dbStore.findUserByEmail(req.userEmail)
      : null;

    try {
      const { extracted, skipped } = merchantRegistry.ingest({
        providerId: req.body?.providerId || 'partner_webhook',
        payload: req.body?.payload || req.body,
        fallbackPhone: user?.phone || '',
      });

      const persisted = await dbStore.upsertScannedWarranties(
        req.userEmail,
        extracted
      );
      const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);

      return res.status(200).json({
        success: true,
        sourceType: 'merchant_api',
        addedCount: persisted.addedCount,
        duplicateCount: persisted.duplicateCount,
        filteredOutCount: skipped.length,
        skipped,
        extractedBills: extracted,
        ...snapshot,
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        code: err.code || 'MERCHANT_INGEST_FAILED',
        message: err.message || 'Unable to process merchant integration payload.',
      });
    }
  });

  router.post('/extract-bill', async (req, res) => {
    const body = req.body || {};
    const inferredDefault =
      body.mode === 'paste' || body.source === 'paste'
        ? 'paste'
        : body.dataUrl || body.pdfBase64 || body.imageBase64 || body.mode === 'upload'
          ? 'upload'
          : 'paste';
    const inferredSource = normalizeSourceType(body.sourceType, inferredDefault);

    try {
      const user = dbStore?.findUserByEmail
        ? await dbStore.findUserByEmail(req.userEmail)
        : null;

      const hasRawBillInput = Boolean(
        body.text ||
          body.html ||
          body.dataUrl ||
          body.pdfBase64 ||
          body.imageBase64 ||
          body.ocrText
      );
      const canConfirmWithoutRaw = Boolean(
        body.save &&
          body.confirmWarranty &&
          body.productName &&
          (Number(body.warrantyDurationMonths) > 0 || body.expiryDate)
      );

      const parsed =
        !hasRawBillInput && canConfirmWithoutRaw
          ? {
              success: true,
              inputType: inferredSource,
              warrantyFound: true,
              reason: 'Warranty details confirmed by user',
              warranty: null,
              partialWarranty: null,
              extractedTextPreview: '',
            }
          : await parseBillContent({
              ...body,
              phoneNumber: body.phoneNumber || body.linkedPhone || user?.phone || '',
              skipOnlineLookup: Boolean(body.skipOnlineLookup),
              useAi: body.useAi !== false,
              ...(aiExtractor ? { aiExtractor } : {}),
            });

      const candidate = mergeConfirmedWarrantyOverrides(
        parsed.warranty,
        body,
        inferredSource,
        user?.phone || ''
      );

      if (!body.save) {
        return res.status(200).json({
          ...parsed,
          sourceType: inferredSource,
          saved: false,
          warranty: candidate || parsed.warranty,
        });
      }

      if (!candidate) {
        return res.status(422).json({
          success: false,
          sourceType: inferredSource,
          warrantyFound: false,
          saved: false,
          code: 'NO_WARRANTY_DETAILS',
          message: `${parsed.reason}. Confirm and enter warranty duration or expiry date if you still want to save this receipt.`,
          reason: parsed.reason,
          partialWarranty: parsed.partialWarranty || null,
          extractedTextPreview: parsed.extractedTextPreview || '',
        });
      }

      const uploadedReceipt = buildReceiptAttachment(
        body.dataUrl,
        body.fileName || 'uploaded-bill'
      );
      const persisted = await dbStore.upsertScannedWarranties(req.userEmail, [
        {
          ...candidate,
          ...(uploadedReceipt ? { receipt: uploadedReceipt } : {}),
        },
      ]);
      const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);

      return res.status(persisted.addedCount > 0 ? 201 : 200).json({
        success: true,
        sourceType: inferredSource,
        inputType: parsed.inputType,
        warrantyFound: true,
        saved: persisted.addedCount > 0,
        duplicate: persisted.duplicateCount > 0,
        enriched: (persisted.enrichedCount || 0) > 0,
        reason:
          persisted.duplicateCount > 0
            ? persisted.enrichedCount > 0
              ? 'Duplicate warranty already tracked (missing details updated)'
              : 'Duplicate warranty already tracked'
            : parsed.reason,
        warranty: persisted.addedItems[0]
          ? toWarrantyOnlyRecord(enrichWarranty(persisted.addedItems[0]))
          : persisted.enrichedItems?.[0]
            ? toWarrantyOnlyRecord(enrichWarranty(persisted.enrichedItems[0]))
            : candidate,
        ...snapshot,
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        code: err.code || 'EXTRACT_BILL_FAILED',
        warrantyFound: false,
        saved: false,
        message: err.message || 'Unable to extract warranty details from bill.',
      });
    }
  });

  router.get('/scan-status', (req, res) => {
    const scan = scanManager
      ? scanManager.getStatus(req.userEmail)
      : { status: 'idle' };
    return res.json({ success: true, scan });
  });

  router.post('/scan-gmail', async (req, res) => {
    if (!scanManager) {
      return res.status(503).json({
        success: false,
        message: 'Gmail scan service unavailable.',
      });
    }

    const authHeader = req.headers.authorization || '';
    const gmailAccessToken = String(
      req.body?.gmailAccessToken ||
        req.headers['x-gmail-access-token'] ||
        (req.body?.useBearerAsGmail && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7)
          : '')
    ).trim();

    if (!gmailAccessToken) {
      const scan = scanManager.markScopeRequired(
        req.userEmail,
        'Grant read-only Gmail access to scan for warranty bills.'
      );
      return res.status(400).json({
        success: false,
        code: 'GMAIL_SCOPE_REQUIRED',
        scan,
        message: 'Grant read-only Gmail access to scan for warranty bills.',
      });
    }

    if (req.body?.awaitResult) {
      const scan = await scanManager.runScanAndWait({
        ownerEmail: req.userEmail,
        accessToken: gmailAccessToken,
        daysBack: req.body?.daysBack || 365,
        maxResults: req.body?.maxResults || 20,
      });

      if (scan.status === 'failed' || scan.status === 'scope_required') {
        return res.status(scan.status === 'scope_required' ? 403 : 502).json({
          success: false,
          scan,
          message: scan.error || 'Gmail scan failed.',
        });
      }

      const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);
      return res.status(200).json({
        success: true,
        scan,
        ...snapshot,
        message: 'Gmail warranty scan completed.',
      });
    }

    const scan = scanManager.startBackgroundScan({
      ownerEmail: req.userEmail,
      accessToken: gmailAccessToken,
      daysBack: req.body?.daysBack || 365,
      maxResults: req.body?.maxResults || 20,
    });

    return res.status(202).json({
      success: true,
      scan,
      message: 'Gmail warranty scan started.',
    });
  });

  router.post('/parse-bill', async (req, res) => {
    try {
      const result = await parseBillContent(req.body || {});
      return res.status(200).json(result);
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        code: err.code || 'BILL_PARSE_FAILED',
        warrantyFound: false,
        message: err.message || 'Unable to parse bill content.',
      });
    }
  });

  router.post('/lookup-manufacturer', async (req, res) => {
    const { brand, productName, category, purchaseDate, allowCategoryFallback } =
      req.body || {};
    if (!String(productName || '').trim() && !String(brand || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Provide productName or brand to look up warranty coverage.',
      });
    }

    const result = await lookupManufacturerWarranty({
      brand,
      productName,
      category,
      purchaseDate,
      allowCategoryFallback: Boolean(allowCategoryFallback),
    }, {
      allowCategoryFallback: Boolean(allowCategoryFallback),
    });
    return res.status(200).json({ success: true, ...result });
  });

  router.post('/import-phone-bills', async (req, res) => {
    const bills = Array.isArray(req.body?.bills) ? req.body.bills : [];
    if (bills.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Provide an array of bill records to import.',
      });
    }

    const user = dbStore.findUserByEmail
      ? await dbStore.findUserByEmail(req.userEmail)
      : null;
    const defaultPhone = user?.phone || '';
    const prepared = bills.slice(0, 100).map((b) => ({
      ...b,
      phoneNumber: b?.phoneNumber || defaultPhone,
      sourceType: b?.sourceType || 'app_bill',
    }));

    const imported = await dbStore.upsertPhoneBills(prepared);
    return res.status(201).json({
      success: true,
      importedCount: imported.addedCount,
      message: `Imported ${imported.addedCount} bill record(s) into phone-linked store.`,
    });
  });

  router.post('/fetch-phone-bills', async (req, res) => {
    const user = dbStore.findUserByEmail
      ? await dbStore.findUserByEmail(req.userEmail)
      : null;
    const rawPhone = String(user?.phone || req.body?.phoneNumber || '').trim();
    const phoneVariants = normalizePhoneVariants(rawPhone);

    if (!phoneVariants) {
      return res.status(400).json({
        success: false,
        code: 'PHONE_REQUIRED',
        message:
          'No phone number is linked to your profile yet. Add a mobile number in Profile settings first.',
      });
    }

    const authHeader = req.headers.authorization || '';
    const gmailAccessToken = String(
      req.body?.gmailAccessToken ||
        req.headers['x-gmail-access-token'] ||
        (req.body?.useBearerAsGmail && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7)
          : '')
    ).trim();

    const inlineAppBills = Array.isArray(req.body?.appBills)
      ? req.body.appBills.slice(0, 100)
      : [];
    if (inlineAppBills.length > 0 && req.body?.persistImports !== false) {
      await dbStore.upsertPhoneBills(inlineAppBills);
    }

    const storedPhoneBills = await dbStore.listPhoneBills(phoneVariants);
    const existingPhoneWarranties = await dbStore.listWarrantiesByPhone(
      req.userEmail,
      phoneVariants
    );

    const candidateBills = [...storedPhoneBills];
    const seenInlineIds = new Set(
      storedPhoneBills.map((b) => b.id).filter(Boolean)
    );
    for (const bill of inlineAppBills) {
      if (bill?.id && seenInlineIds.has(bill.id)) continue;
      candidateBills.push(bill);
    }

    const skipped = [];
    const extractedFromBills = [];

    for (const bill of candidateBills) {
      const verdict = await evaluatePhoneLinkedBillWithLookup(bill, phoneVariants, {
        allowCategoryFallback: Boolean(req.body?.allowCategoryFallback),
      });
      if (!verdict.matched) {
        skipped.push({
          id: bill.id || '',
          subject: String(
            bill.productName || bill.title || bill.subject || 'Bill record'
          ).slice(0, 80),
          sourceType: bill.sourceType || 'app_bill',
          reason: verdict.reason,
        });
        continue;
      }
      extractedFromBills.push(verdict.record);
    }

    let gmailMatchedCount = 0;
    let gmailTotalScanned = 0;
    let gmailError = '';

    if (gmailAccessToken && scanManager?.scanGmail) {
      try {
        const gmailResult = await scanManager.scanGmail({
          accessToken: gmailAccessToken,
          daysBack: req.body?.daysBack || 365,
          maxResults: req.body?.maxResults || 20,
          phoneNumber: phoneVariants.formatted,
        });
        gmailTotalScanned = gmailResult.totalScanned || 0;
        for (const item of gmailResult.warranties || []) {
          extractedFromBills.push({
            ...item,
            phoneNumber: phoneVariants.formatted,
            sourceType: 'gmail',
          });
          gmailMatchedCount += 1;
        }
        for (const skip of gmailResult.skipped || []) {
          skipped.push({ ...skip, sourceType: 'gmail' });
        }
      } catch (err) {
        gmailError =
          err.message || 'Gmail scan failed while checking phone-linked bills.';
        console.error(
          `[phone-bills] Gmail scan failed for ${req.userEmail}: ${gmailError}`
        );
      }
    }

    const persisted = await dbStore.upsertScannedWarranties(
      req.userEmail,
      extractedFromBills
    );

    const refreshedPhoneWarranties = await dbStore.listWarrantiesByPhone(
      req.userEmail,
      phoneVariants
    );

    // Ensure manually added warranties matching the phone are also filtered strictly for warranty validity
    const validPhoneWarranties = [];
    for (const record of refreshedPhoneWarranties) {
      const enriched = enrichWarranty(record);
      const verdict = await evaluatePhoneLinkedBillWithLookup(
        { ...enriched, phoneNumber: record.phoneNumber || phoneVariants.formatted },
        phoneVariants,
        { allowCategoryFallback: Boolean(req.body?.allowCategoryFallback) }
      );
      if (verdict.matched) {
        validPhoneWarranties.push(
          toWarrantyOnlyRecord(enriched, phoneVariants.formatted)
        );
      }
    }

    // Fallback include any newly matched bills not yet in refreshed list
    const existingIds = new Set(validPhoneWarranties.map((w) => w.id));
    for (const item of persisted.addedItems) {
      if (!existingIds.has(item.id)) {
        validPhoneWarranties.push(
          toWarrantyOnlyRecord(enrichWarranty(item), phoneVariants.formatted)
        );
      }
    }

    const appBillMatchedCount = validPhoneWarranties.filter(
      (w) => w.sourceType === 'app_bill'
    ).length;
    const manualMatchedCount = validPhoneWarranties.filter(
      (w) => w.sourceType === 'manual'
    ).length;

    const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);
    const totalChecked =
      candidateBills.length + existingPhoneWarranties.length + gmailTotalScanned;

    console.log(
      `[phone-bills] User=${req.userEmail} phone=${phoneVariants.formatted} checked=${totalChecked} matched=${validPhoneWarranties.length} added=${persisted.addedCount} skipped=${skipped.length}`
    );

    return res.status(200).json({
      success: true,
      phoneNumber: phoneVariants.formatted,
      phoneVariants: phoneVariants.variants,
      stats: {
        totalChecked,
        warrantyMatchedCount: validPhoneWarranties.length,
        addedCount: persisted.addedCount,
        duplicateCount: persisted.duplicateCount,
        filteredOutCount: skipped.length,
        gmailMatchedCount,
        appBillMatchedCount,
        manualMatchedCount,
        gmailScanned: Boolean(gmailAccessToken && !gmailError),
        gmailError,
        skipped: skipped.slice(0, 20),
      },
      fetchedBills: validPhoneWarranties,
      ...snapshot,
      message: `Found ${validPhoneWarranties.length} warranty bill(s) linked to ${phoneVariants.formatted}.`,
    });
  });

  router.get('/', async (req, res) => {
    const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);
    return res.json({ success: true, ...snapshot });
  });

  router.post('/deduplicate', async (req, res) => {
    const result = await dbStore.deduplicateWarranties(req.userEmail);
    const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);
    return res.status(200).json({
      success: true,
      removedCount: result.removedCount,
      keptCount: result.keptCount,
      ...snapshot,
      message:
        result.removedCount > 0
          ? `Cleaned up ${result.removedCount} duplicate warranty record(s).`
          : 'No duplicate warranties found.',
    });
  });

  router.post('/demo-seed', async (req, res) => {
    const user = dbStore?.findUserByEmail
      ? await dbStore.findUserByEmail(req.userEmail)
      : null;
    const phone = user?.phone || '';

    const activeExpiry = isoDateDaysFromToday(185);
    const soon7Expiry = isoDateDaysFromToday(5);
    const soon30Expiry = isoDateDaysFromToday(20);
    const expiredExpiry = isoDateDaysFromToday(-15);

    const demoItems = [
      {
        sourceBillId: 'demo_active_macbook',
        productName: 'Apple MacBook Pro 14 M4',
        brand: 'Apple',
        category: 'Electronics',
        phoneNumber: phone,
        sourceType: 'gmail',
        purchaseDate: isoDateDaysFromToday(-180),
        warrantyDurationMonths: 12,
        expiryDate: activeExpiry,
        computedExpiryDate: activeExpiry,
        invoiceNumber: 'DEMO-APL-101',
        orderId: 'ORD-DEMO-101',
        serialOrModel: 'C02DEMO4M4',
        receipt: {
          name: 'macbook-pro-invoice.pdf',
          dataUrl: buildSamplePdfDataUrl([
            'APPLE AUTHORISED TAX INVOICE',
            'Product: Apple MacBook Pro 14 M4',
            `Expiry Date: ${activeExpiry}`,
            'Serial: C02DEMO4M4 | 12 Months Warranty',
          ]),
        },
      },
      {
        sourceBillId: 'demo_soon_dyson',
        productName: 'Dyson V15 Detect Vacuum',
        brand: 'Dyson',
        category: 'Appliances',
        phoneNumber: phone,
        sourceType: 'upload',
        purchaseDate: isoDateDaysFromToday(-725),
        warrantyDurationMonths: 24,
        expiryDate: soon7Expiry,
        computedExpiryDate: soon7Expiry,
        invoiceNumber: 'DEMO-DYS-202',
        orderId: 'ORD-DEMO-202',
        serialOrModel: 'DYS15-DEMO22',
        receipt: {
          name: 'dyson-v15-bill.pdf',
          dataUrl: buildSamplePdfDataUrl([
            'CROMA RETAIL INVOICE',
            'Product: Dyson V15 Detect Vacuum',
            `Warranty Valid Until: ${soon7Expiry}`,
            'Serial: DYS15-DEMO22 | 24 Months Warranty',
          ]),
        },
      },
      {
        sourceBillId: 'demo_soon_sony',
        productName: 'Sony WH-1000XM5 Headphones',
        brand: 'Sony',
        category: 'Gadgets',
        phoneNumber: phone,
        sourceType: 'forwarded',
        purchaseDate: isoDateDaysFromToday(-345),
        warrantyDurationMonths: 12,
        expiryDate: soon30Expiry,
        computedExpiryDate: soon30Expiry,
        invoiceNumber: 'DEMO-SNY-303',
        orderId: 'ORD-DEMO-303',
        serialOrModel: 'SNYXM5-303',
      },
      {
        sourceBillId: 'demo_expired_chair',
        productName: 'Featherlite Ergonomic Mesh Chair',
        brand: 'Featherlite',
        category: 'Home & Furniture',
        phoneNumber: phone,
        sourceType: 'manual',
        purchaseDate: isoDateDaysFromToday(-380),
        warrantyDurationMonths: 12,
        expiryDate: expiredExpiry,
        computedExpiryDate: expiredExpiry,
        invoiceNumber: 'DEMO-CHR-404',
        orderId: 'ORD-DEMO-404',
        serialOrModel: 'FL-CHAIR-404',
      },
    ];

    const persisted = await dbStore.upsertScannedWarranties(req.userEmail, demoItems);
    const snapshot = await buildWarrantiesSnapshot(dbStore, req.userEmail);
    return res.status(200).json({
      success: true,
      addedCount: persisted.addedCount,
      duplicateCount: persisted.duplicateCount,
      ...snapshot,
      message:
        persisted.addedCount > 0
          ? `Added ${persisted.addedCount} sample warranty record(s) (Active, Expiring Soon, Expired).`
          : 'Sample warranty records are already present in your vault.',
    });
  });

  return router;
}
