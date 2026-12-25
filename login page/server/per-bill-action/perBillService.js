import { getServerConfig } from '../config.js';
import { generateReminderEmailCopy } from '../services/reminderCopyService.js';
import {
  sanitizeCustomDates,
  sanitizeReminderPreferences,
} from '../store/dbStore.js';
import { normalizePhoneVariants } from '../utils/phoneUtils.js';
import {
  calculateExpiryDate,
  evaluateWarrantyStatus,
  getUrgencyTier,
  normalizeSourceType,
  resolveDurationFields,
  WARRANTY_CATEGORIES,
} from '../utils/warrantyUtils.js';

/**
 * Enrich a single stored warranty record with live status, remaining days,
 * urgency tier, receipt metadata, and reminder configuration.
 */
export function enrichWarranty(record) {
  const effectiveExpiry = record.expiryDate || record.computedExpiryDate || '';
  const { status, daysRemaining } = evaluateWarrantyStatus(effectiveExpiry);
  const urgencyTier = getUrgencyTier(status, daysRemaining);
  const duration = resolveDurationFields({
    durationValue: record.durationValue,
    durationUnit: record.durationUnit,
    warrantyDurationMonths: record.warrantyDurationMonths,
  });
  return {
    id: record.id,
    productName: record.productName,
    category: record.category,
    brand: record.brand,
    phoneNumber: record.phoneNumber || '',
    sourceType: normalizeSourceType(
      record.sourceType,
      record.sourceEmailId ? 'gmail' : 'manual'
    ),
    purchaseDate: record.purchaseDate,
    durationValue: duration.durationValue,
    durationUnit: duration.durationUnit,
    warrantyDurationMonths: duration.warrantyDurationMonths,
    expiryDate: effectiveExpiry,
    computedExpiryDate: record.computedExpiryDate || effectiveExpiry,
    invoiceNumber: record.invoiceNumber || '',
    orderId: record.orderId || '',
    serialOrModel: record.serialOrModel || record.serialNumber || '',
    serialNumber: record.serialNumber || record.serialOrModel || '',
    sellerName: record.sellerName || '',
    amountPaid: record.amountPaid || '',
    warrantySource: record.warrantySource || '',
    sourceEmailId: record.sourceEmailId || '',
    autoRemind: record.autoRemind !== false,
    reminderOffsetsDays: Array.isArray(record.reminderOffsetsDays)
      ? record.reminderOffsetsDays
      : null,
    customReminderDates: sanitizeCustomDates(
      record.customReminderDates ?? record.customReminderDate
    ),
    notes: record.notes,
    status,
    daysRemaining,
    urgencyTier,
    hasReceipt: Boolean(record.receipt?.fileName),
    receiptName: record.receipt?.originalName || null,
    receiptMimeType: record.receipt?.mimeType || null,
    claimHistory: Array.isArray(record.claimHistory) ? record.claimHistory : [],
    latestClaim:
      Array.isArray(record.claimHistory) && record.claimHistory.length > 0
        ? record.claimHistory[record.claimHistory.length - 1]
        : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/**
 * Validate and normalize payload fields for creating or updating a single warranty item.
 */
export function validateWarrantyBody(body) {
  const productName = String(body?.productName || '').trim();
  const brand = String(body?.brand || '').trim();
  const category = String(body?.category || '').trim();
  const purchaseDate = String(body?.purchaseDate || '').trim();
  const durationValue = Number(body?.durationValue);
  const durationUnit = body?.durationUnit === 'years' ? 'years' : 'months';
  const serialNumber = String(body?.serialNumber || '').trim();
  const notes = String(body?.notes || '').trim();
  const phoneVariants = body?.phoneNumber
    ? normalizePhoneVariants(body.phoneNumber)
    : null;
  const sourceType = normalizeSourceType(body?.sourceType, 'manual');
  const autoRemind = body?.autoRemind !== false;
  const reminderOffsetsDays = Array.isArray(body?.reminderOffsetsDays)
    ? sanitizeReminderPreferences({
        reminderOffsetsDays: body.reminderOffsetsDays,
      }).reminderOffsetsDays
    : null;
  const customReminderDates = sanitizeCustomDates(
    body?.customReminderDates ?? body?.customReminderDate
  );

  if (productName.length < 2) {
    return { error: 'Product name must be at least 2 characters.' };
  }
  if (brand.length < 1) {
    return { error: 'Brand name is required.' };
  }
  if (!WARRANTY_CATEGORIES.includes(category)) {
    return { error: 'Select a valid product category.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) {
    return { error: 'Enter a valid purchase date.' };
  }
  if (!Number.isInteger(durationValue) || durationValue < 1 || durationValue > 120) {
    return { error: 'Warranty duration must be between 1 and 120.' };
  }

  const expiryDate = calculateExpiryDate(purchaseDate, durationValue, durationUnit);
  if (!expiryDate) {
    return { error: 'Unable to calculate warranty expiry date.' };
  }

  return {
    data: {
      productName: productName.slice(0, 100),
      brand: brand.slice(0, 80),
      category,
      purchaseDate,
      durationValue,
      durationUnit,
      expiryDate,
      phoneNumber: phoneVariants ? phoneVariants.formatted : '',
      sourceType,
      autoRemind,
      reminderOffsetsDays,
      customReminderDates,
      serialNumber: serialNumber.slice(0, 80),
      notes: notes.slice(0, 300),
    },
  };
}

/**
 * Prepare a validated image/PDF receipt data URL attachment for a single bill record.
 */
export function buildReceiptAttachment(dataUrl, fileName) {
  const raw = String(dataUrl || '').trim();
  if (
    !/^data:(application\/pdf|image\/(?:png|jpeg|jpg|webp));base64,/i.test(raw)
  ) {
    return null;
  }
  return {
    name: String(fileName || 'bill-receipt').slice(0, 120),
    dataUrl: raw,
  };
}

/**
 * Generate a preview or dispatch a reminder email for a single warranty record by ID.
 */
export async function dispatchSingleWarrantyReminder({
  dbStore,
  mailer,
  ownerEmail,
  warrantyId,
  previewOnly = false,
  config = getServerConfig(),
}) {
  const record = await dbStore.getWarrantyById(ownerEmail, warrantyId);
  if (!record) {
    return { status: 404, body: { success: false, message: 'Warranty item not found.' } };
  }

  const enriched = enrichWarranty(record);
  const user = dbStore?.findUserByEmail
    ? await dbStore.findUserByEmail(ownerEmail)
    : null;

  const copy = await generateReminderEmailCopy({
    user: user ? dbStore.toPublicUser(user) : { email: ownerEmail },
    warranty: enriched,
    daysRemaining: enriched.daysRemaining,
    triggerLabel: 'Single warranty alert',
    config,
  });

  const preview = {
    toEmail: ownerEmail,
    subject: copy.subject,
    textContent: copy.textContent,
    aiGenerated: copy.aiGenerated,
    warranty: enriched,
  };

  if (previewOnly) {
    return {
      status: 200,
      body: {
        success: true,
        previewOnly: true,
        sent: false,
        preview,
      },
    };
  }

  if (!mailer?.sendWarrantyReminderEmail) {
    return {
      status: 503,
      body: {
        success: false,
        message: 'Warranty reminder mailer is not configured.',
      },
    };
  }

  try {
    await mailer.sendWarrantyReminderEmail(
      {
        toEmail: ownerEmail,
        userName: [user?.fname, user?.lname].filter(Boolean).join(' '),
        warranty: enriched,
        copy,
      },
      config
    );

    if (dbStore?.recordReminderAttempt) {
      await dbStore.recordReminderAttempt({
        userId: user?.id || '',
        ownerEmail,
        warrantyId: enriched.id,
        productName: enriched.productName,
        milestoneKey: 'manual',
        triggerType: 'manual',
        status: 'sent',
        recipient: ownerEmail,
        subject: copy.subject,
        aiGenerated: copy.aiGenerated,
      });
    }

    return {
      status: 200,
      body: {
        success: true,
        previewOnly: false,
        sent: true,
        preview,
        message: `Expiry reminder sent to ${ownerEmail}.`,
      },
    };
  } catch (err) {
    if (dbStore?.recordReminderAttempt) {
      await dbStore.recordReminderAttempt({
        userId: user?.id || '',
        ownerEmail,
        warrantyId: enriched.id,
        productName: enriched.productName,
        milestoneKey: 'manual',
        triggerType: 'manual',
        status: 'failed',
        recipient: ownerEmail,
        subject: copy.subject,
        aiGenerated: copy.aiGenerated,
        error: err.message || 'Brevo delivery failed',
      });
    }

    const httpStatus =
      err.code === 'BREVO_NOT_CONFIGURED' || err.code === 'BREVO_SENDER_MISSING'
        ? 503
        : err.statusCode === 400
          ? 400
          : 502;

    return {
      status: httpStatus,
      body: {
        success: false,
        code: err.brevoCode || err.code || 'REMINDER_SEND_FAILED',
        message: err.message || 'Unable to send warranty reminder email.',
      },
    };
  }
}
