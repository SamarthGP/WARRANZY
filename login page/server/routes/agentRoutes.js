import express from 'express';
import { getServerConfig } from '../config.js';
import {
  createSessionMiddleware,
  extractSessionToken,
} from '../middleware/authMiddleware.js';
import { enrichWarranty } from '../per-bill-action/perBillService.js';
import { resolveUserDisplayName } from '../services/claimEmailComposer.js';
import { verifySignedToken } from '../services/tokenService.js';
import { runWarranzyAgentChat } from '../services/warranzyAgent.js';

function escapeHtml(value = '') {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderComplaintsInspectorHtml(complaints = []) {
  const rows = complaints
    .map(
      (c) => `
      <tr>
        <td><code>${escapeHtml(c.id)}</code></td>
        <td>
          <strong>${escapeHtml(c.userName || 'User')}</strong><br />
          <small>${escapeHtml(c.userEmail)}</small>
        </td>
        <td><span class="pill pill--cat">${escapeHtml(c.category)}</span></td>
        <td><span class="pill pill--${escapeHtml(c.severity)}">${escapeHtml(c.severity)}</span></td>
        <td>
          <strong>${escapeHtml(c.summary)}</strong>
          <div class="msg">${escapeHtml(c.message)}</div>
          <small>Context: ${escapeHtml(c.pageContext)} · ${escapeHtml(c.createdAt)}</small>
        </td>
        <td><span class="pill pill--${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></td>
        <td class="actions">
          <button onclick="setStatus('${escapeHtml(c.id)}','reviewed')">Reviewed</button>
          <button onclick="setStatus('${escapeHtml(c.id)}','resolved')">Resolve</button>
        </td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Warranzy Complaints & Feedback Inspector</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 28px; background: #0f172a; color: #e2e8f0; }
    h1 { margin: 0 0 6px; font-size: 22px; }
    p.sub { margin: 0 0 20px; color: #94a3b8; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 12px; border-bottom: 1px solid #334155; font-size: 13px; vertical-align: top; }
    th { background: #0b1220; color: #94a3b8; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    .msg { color: #cbd5e1; margin: 4px 0; white-space: pre-wrap; }
    small { color: #94a3b8; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; text-transform: uppercase; }
    .pill--open { background: rgba(244,63,94,.2); color: #fda4af; }
    .pill--reviewed { background: rgba(245,158,11,.2); color: #fde68a; }
    .pill--resolved { background: rgba(16,185,129,.2); color: #6ee7b7; }
    .pill--high { background: rgba(239,68,68,.2); color: #fca5a5; }
    .pill--medium { background: rgba(245,158,11,.2); color: #fcd34d; }
    .pill--low { background: rgba(56,189,248,.18); color: #7dd3fc; }
    .pill--cat { background: rgba(99,102,241,.2); color: #c7d2fe; }
    .actions { display: flex; gap: 6px; }
    button { background: #334155; color: #f8fafc; border: 1px solid #475569; border-radius: 6px; padding: 5px 9px; cursor: pointer; font-size: 12px; }
    button:hover { background: #475569; }
    .empty { padding: 24px; background: #1e293b; border-radius: 10px; color: #94a3b8; }
  </style>
</head>
<body>
  <h1>Warranzy Support Complaints &amp; Feedback</h1>
  <p class="sub">Logged directly from the Warranzy Support &amp; Feedback AI Agent (${complaints.length} total).</p>
  ${
    complaints.length === 0
      ? '<div class="empty">No Warranzy complaints or feedback recorded yet.</div>'
      : `<table>
          <thead><tr><th>ID</th><th>User</th><th>Category</th><th>Severity</th><th>Feedback</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`
  }
  <script>
    async function setStatus(id, status) {
      const res = await fetch('/api/agent/complaints/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      if (res.ok) location.reload();
    }
  </script>
</body>
</html>`;
}

/**
 * Routes for the Warranzy Support & Feedback AI Agent + developer complaint inspector:
 * - POST /api/agent/chat            (authenticated: scoped to user's stored warranties)
 * - GET  /api/agent/complaints      (JSON complaint/feedback log)
 * - GET  /api/agent/complaints-view (HTML inspector page on backend)
 * - PATCH /api/agent/complaints/:id (update status: open | reviewed | resolved)
 */
export function createAgentRouter({ dbStore, agentHandler = runWarranzyAgentChat } = {}) {
  const router = express.Router();
  const requireSession = createSessionMiddleware();

  const enforceDevInspectorAccess = (req, res, next) => {
    const config = getServerConfig();
    const requestOrigin = String(req.headers.origin || '').trim();
    const userPortalOrigins = new Set([
      config.clientOrigin,
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]);
    const token = extractSessionToken(req, { allowQuery: true });

    if (token) {
      const check = verifySignedToken(token, {
        hmacSecret: config.hmacSecret,
        expectedType: 'session',
      });
      if (!check.valid || !check.payload?.sub) {
        return res.status(401).json({
          success: false,
          code: 'INVALID_DEV_TOKEN',
          message: check.reason || 'Invalid session token.',
        });
      }
      const callerEmail = String(check.payload.sub).trim().toLowerCase();
      if (
        config.devAdminEmails.length > 0 &&
        !config.devAdminEmails.includes(callerEmail)
      ) {
        return res.status(403).json({
          success: false,
          code: 'DEVELOPER_ACCESS_REQUIRED',
          message: 'Developer portal complaints are restricted to DEV_ADMIN_EMAILS.',
        });
      }
      return next();
    }

    if (requestOrigin && userPortalOrigins.has(requestOrigin)) {
      return res.status(403).json({
        success: false,
        code: 'DEVELOPER_PORTAL_ISOLATION',
        message: 'Complaints inspector is isolated to the Developer Portal.',
      });
    }

    return next();
  };

  router.post('/chat', requireSession, async (req, res) => {
    const message = String(req.body?.message || '').trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const pageContext = String(req.body?.pageContext || 'dashboard').trim();

    if (message.length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Enter a message for the Warranzy AI assistant.',
      });
    }

    try {
      const [user, rawWarranties] = await Promise.all([
        dbStore.findUserByEmail ? dbStore.findUserByEmail(req.userEmail) : null,
        dbStore.listWarranties ? dbStore.listWarranties(req.userEmail) : [],
      ]);

      const warranties = (rawWarranties || []).map(enrichWarranty);
      const userObj = user || { email: req.userEmail };
      const config = getServerConfig();

      const agentRes = await agentHandler(
        {
          user: userObj,
          warranties,
          message,
          history,
          pageContext,
        },
        { config }
      );

      let complaint = null;
      if (agentRes?.isWarranzyComplaint) {
        const userName = resolveUserDisplayName(userObj);
        complaint = await dbStore.createComplaint({
          userId: userObj.id || '',
          userEmail: req.userEmail,
          userName,
          message,
          summary: agentRes.complaintSummary || message,
          category: agentRes.complaintCategory || 'general_complaint',
          severity: agentRes.severity || 'medium',
          pageContext,
        });

        console.log('[warranzy-complaint]', {
          id: complaint.id,
          userEmail: complaint.userEmail,
          category: complaint.category,
          severity: complaint.severity,
          summary: complaint.summary,
          pageContext: complaint.pageContext,
          createdAt: complaint.createdAt,
        });
      }

      return res.status(200).json({
        success: true,
        reply: agentRes.reply,
        aiGenerated: Boolean(agentRes.aiGenerated),
        complaintLogged: Boolean(complaint),
        complaint,
      });
    } catch (err) {
      console.error('[agent/chat] Failed:', err?.message || err);
      return res.status(err.statusCode || 500).json({
        success: false,
        message: err.message || 'Unable to process Warranzy assistant request.',
      });
    }
  });

  router.get('/complaints', enforceDevInspectorAccess, async (req, res) => {
    const status = String(req.query?.status || '').trim();
    const userEmail = String(req.query?.userEmail || '').trim();
    const items = await dbStore.listComplaints({ status, userEmail });
    return res.status(200).json({
      success: true,
      count: items.length,
      openCount: items.filter((c) => c.status === 'open').length,
      complaints: items,
    });
  });

  router.get('/complaints-view', enforceDevInspectorAccess, async (req, res) => {
    const status = String(req.query?.status || '').trim();
    const items = await dbStore.listComplaints({ status });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(renderComplaintsInspectorHtml(items));
  });

  router.patch('/complaints/:id', enforceDevInspectorAccess, async (req, res) => {
    try {
      const updated = await dbStore.updateComplaintStatus(
        req.params.id,
        req.body?.status,
        req.body?.resolutionNote
      );
      if (!updated) {
        return res.status(404).json({
          success: false,
          message: 'Complaint record not found.',
        });
      }
      console.log('[warranzy-complaint] Status updated:', {
        id: updated.id,
        status: updated.status,
      });
      return res.status(200).json({
        success: true,
        complaint: updated,
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message || 'Unable to update complaint status.',
      });
    }
  });

  return router;
}
