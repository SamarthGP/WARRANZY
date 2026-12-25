import express from 'express';
import { getServerConfig } from '../config.js';
import { createSessionMiddleware } from '../middleware/authMiddleware.js';
import { enrichWarranty } from '../per-bill-action/perBillService.js';
import { composeWarrantyClaimEmail, resolveUserDisplayName } from '../services/claimEmailComposer.js';
import {
  lookupBrandClaimEmail,
  normalizeValidSupportEmail,
} from '../services/claimEmailLookup.js';
import { dispatchWarrantyClaimEmail } from '../services/claimMailDelivery.js';

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Warranty Claim Mail Sender routes:
 * - POST /api/claims/prepare -> resolve brand support email + draft AI/template claim email from user's own identity
 * - POST /api/claims/send    -> send from user's own email (Gmail API primary or Brevo fallback) and log claimHistory
 */
export function createClaimRouter({
  dbStore,
  claimLookup = lookupBrandClaimEmail,
  claimComposer = composeWarrantyClaimEmail,
  claimDispatcher = dispatchWarrantyClaimEmail,
} = {}) {
  const router = express.Router();
  router.use(createSessionMiddleware());

  router.post('/prepare', async (req, res) => {
    const warrantyId = String(req.body?.warrantyId || '').trim();
    const issueDescription = String(req.body?.issueDescription || '').trim();

    if (!warrantyId) {
      return res.status(400).json({
        success: false,
        message: 'Select a warranty product first.',
      });
    }
    if (issueDescription.length < 5) {
      return res.status(400).json({
        success: false,
        message: 'Describe the issue with at least 5 characters.',
      });
    }

    try {
      const warranty = await dbStore.getWarrantyById(req.userEmail, warrantyId);
      if (!warranty) {
        return res.status(404).json({
          success: false,
          message: 'Warranty record not found.',
        });
      }

      const user = dbStore.findUserByEmail
        ? await dbStore.findUserByEmail(req.userEmail)
        : null;
      const fromEmail = String(user?.email || req.userEmail || '').trim().toLowerCase();
      if (!fromEmail || /@warranzy\.app$/i.test(fromEmail)) {
        return res.status(400).json({
          success: false,
          message: 'A verified user email address is required to prepare a warranty claim.',
        });
      }

      const enriched = enrichWarranty(warranty);
      const fromName = resolveUserDisplayName(user || { email: fromEmail });
      const config = getServerConfig();

      const [supportLookup, draft] = await Promise.all([
        claimLookup(
          {
            brand: enriched.brand,
            productName: enriched.productName,
            category: enriched.category,
          },
          { config }
        ),
        claimComposer(
          {
            user: user || { email: fromEmail },
            warranty: enriched,
            issueDescription,
          },
          { config }
        ),
      ]);

      return res.status(200).json({
        success: true,
        toEmail: supportLookup?.claimEmail || '',
        supportLookup: {
          claimEmail: supportLookup?.claimEmail || '',
          source: supportLookup?.source || 'manual_required',
          confidence: supportLookup?.confidence || 'low',
          supportPhoneOptional: supportLookup?.supportPhoneOptional || '',
          cached: Boolean(supportLookup?.cached),
        },
        fromEmail,
        fromName,
        subject: draft.subject,
        body: draft.body,
        aiGenerated: Boolean(draft.aiGenerated),
        warranty: enriched,
      });
    } catch (err) {
      console.error('[claims/prepare] Failed:', err?.message || err);
      return res.status(err.statusCode || 500).json({
        success: false,
        message: err.message || 'Unable to prepare warranty claim email.',
      });
    }
  });

  router.post('/send', async (req, res) => {
    const warrantyId = String(req.body?.warrantyId || '').trim();
    const toEmail = String(req.body?.toEmail || '').trim();
    const subject = String(req.body?.subject || '').trim();
    const body = String(req.body?.body || '').trim();
    const issueDescription = String(req.body?.issueDescription || '').trim();
    const gmailAccessToken = String(
      req.body?.gmailAccessToken || req.headers['x-gmail-access-token'] || ''
    ).trim();

    if (!warrantyId) {
      return res.status(400).json({
        success: false,
        message: 'Warranty ID is required.',
      });
    }
    if (!BASIC_EMAIL_REGEX.test(toEmail) || /@warranzy\.app$/i.test(toEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid brand warranty support recipient email.',
      });
    }
    if (!subject || body.length < 15) {
      return res.status(400).json({
        success: false,
        message: 'Subject and email body are required before sending.',
      });
    }

    try {
      const warranty = await dbStore.getWarrantyById(req.userEmail, warrantyId);
      if (!warranty) {
        return res.status(404).json({
          success: false,
          message: 'Warranty record not found.',
        });
      }

      const user = dbStore.findUserByEmail
        ? await dbStore.findUserByEmail(req.userEmail)
        : null;
      const fromEmail = String(user?.email || req.userEmail || '').trim().toLowerCase();
      if (!fromEmail || /@warranzy\.app$/i.test(fromEmail)) {
        return res.status(400).json({
          success: false,
          message: 'User account email is required as sender.',
        });
      }
      const fromName = resolveUserDisplayName(user || { email: fromEmail });
      const config = getServerConfig();

      const delivery = await claimDispatcher(
        {
          gmailAccessToken,
          fromName,
          fromEmail,
          toEmail: normalizeValidSupportEmail(toEmail) || toEmail,
          subject,
          body,
        },
        config
      );

      const persisted = await dbStore.recordWarrantyClaim(req.userEmail, warrantyId, {
        toEmail,
        fromEmail,
        subject,
        issueDescription,
        deliveryMethod: delivery.deliveryMethod,
        messageId: delivery.messageId || '',
      });

      return res.status(200).json({
        success: true,
        deliveryMethod: delivery.deliveryMethod,
        messageId: delivery.messageId || '',
        fromEmail,
        toEmail,
        claim: persisted?.claim || null,
        item: persisted?.record ? enrichWarranty(persisted.record) : enrichWarranty(warranty),
        message:
          delivery.deliveryMethod === 'gmail_api'
            ? `Claim email sent directly from ${fromEmail} (check your Gmail Sent folder).`
            : `Claim email sent from ${fromEmail} to ${toEmail}.`,
      });
    } catch (err) {
      console.error('[claims/send] Failed:', {
        code: err?.code || '',
        statusCode: err?.statusCode || 500,
        error: err?.message || err,
      });
      return res.status(err.statusCode || 502).json({
        success: false,
        code: err.code || 'CLAIM_SEND_FAILED',
        fallbackRecommended: Boolean(err.fallbackRecommended),
        message: err.message || 'Unable to send warranty claim email.',
      });
    }
  });

  return router;
}
