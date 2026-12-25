import express from 'express';
import { getConfig } from '../config.js';
import { fetchWarrantyCandidateEmails } from '../services/gmailService.js';
import { buildSampleInboxEmails } from '../services/sampleEmails.js';
import { extractWarrantyFields } from '../services/warrantyExtractor.js';
import {
  buildGmailSearchQuery,
  isWarrantyEmail,
  stripHtmlAndNoise,
  WARRANTY_GMAIL_QUERY,
} from '../services/warrantyFilter.js';

function summarizeWarranties(warranties) {
  const summary = {
    total: warranties.length,
    active: 0,
    expiringSoon: 0,
    expired: 0,
    unknown: 0,
  };

  for (const item of warranties) {
    if (item.status === 'active') summary.active += 1;
    else if (item.status === 'expiring_soon') summary.expiringSoon += 1;
    else if (item.status === 'expired') summary.expired += 1;
    else summary.unknown += 1;
  }
  return summary;
}

function filterAndExtractEmails(rawEmails = []) {
  const warranties = [];
  const filteredOut = [];

  for (const raw of rawEmails) {
    const cleanBody = stripHtmlAndNoise(raw.bodyText ?? raw.body ?? '');
    const check = isWarrantyEmail({
      subject: raw.subject,
      from: raw.from,
      bodyText: cleanBody,
    });

    if (!check.accepted) {
      filteredOut.push({
        id: raw.id || null,
        subject: String(raw.subject || '(no subject)').slice(0, 80),
        reason: check.reason,
      });
      continue;
    }

    const extracted = extractWarrantyFields({
      id: raw.id,
      subject: raw.subject,
      from: raw.from,
      date: raw.date,
      bodyText: cleanBody,
    });
    warranties.push(extracted);
  }

  // Sort urgent expiring/expired items near the top
  warranties.sort((a, b) => {
    const aDays = a.daysRemaining ?? 99999;
    const bDays = b.daysRemaining ?? 99999;
    return aDays - bDays;
  });

  return {
    totalScanned: rawEmails.length,
    matchedCount: warranties.length,
    filteredOutCount: filteredOut.length,
    filteredOut,
    warranties,
    summary: summarizeWarranties(warranties),
  };
}

/**
 * Warranty bill fetcher & extractor API routes.
 */
export function createBillFetchRouter({
  gmailFetcher = fetchWarrantyCandidateEmails,
} = {}) {
  const router = express.Router();

  router.get('/query', (req, res) => {
    const query = buildGmailSearchQuery({ daysBack: req.query.daysBack });
    res.json({
      success: true,
      baseQuery: WARRANTY_GMAIL_QUERY,
      query,
      scope: 'https://www.googleapis.com/auth/gmail.readonly',
    });
  });

  router.post('/scan-gmail', async (req, res) => {
    const config = getConfig();
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const accessToken = bearerToken || String(req.body?.accessToken || '').trim();

    if (!accessToken) {
      return res.status(401).json({
        success: false,
        message: 'Connect Gmail first (OAuth access token missing).',
      });
    }

    try {
      const { queryUsed, emails } = await gmailFetcher({
        accessToken,
        daysBack: req.body?.daysBack,
        maxResults: req.body?.maxResults || config.defaultMaxResults,
      });

      const result = filterAndExtractEmails(emails);
      return res.json({
        success: true,
        source: 'gmail',
        queryUsed,
        ...result,
      });
    } catch (err) {
      return res.status(err.statusCode || 502).json({
        success: false,
        message: err.message || 'Failed to fetch emails from Gmail.',
      });
    }
  });

  router.post('/extract', (req, res) => {
    const useSampleInbox = Boolean(req.body?.useSampleInbox);
    const inputEmails = useSampleInbox
      ? buildSampleInboxEmails()
      : Array.isArray(req.body?.emails)
        ? req.body.emails
        : null;

    if (!inputEmails) {
      return res.status(400).json({
        success: false,
        message: 'Provide an emails array or set useSampleInbox: true.',
      });
    }

    const result = filterAndExtractEmails(inputEmails);
    return res.json({
      success: true,
      source: useSampleInbox ? 'sample_inbox' : 'manual_input',
      queryUsed: WARRANTY_GMAIL_QUERY,
      ...result,
    });
  });

  return router;
}
