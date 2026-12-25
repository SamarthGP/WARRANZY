const BREVO_SMTP_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const BREVO_SMS_ENDPOINT = 'https://api.brevo.com/v3/transactionalSMS/send';

const PURPOSE_COPY = {
  login_otp: {
    subject: 'Your Warranzy sign-in verification code',
    heading: 'Sign in with your 6-digit code',
    lead: 'Use this one-time verification code to sign in to your Warranzy account.',
  },
  reset_password: {
    subject: 'Reset your Warranzy password — verification code',
    heading: 'Password reset verification',
    lead: 'Enter this 6-digit code to verify your email and choose a new Warranzy password.',
  },
  signup_email: {
    subject: 'Verify your email for Warranzy',
    heading: 'Confirm your email address',
    lead: 'Enter this 6-digit code on the Warranzy signup form to verify your email.',
  },
};

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function maskApiKey(key) {
  if (!key) return '(missing)';
  if (key.length <= 12) return '***masked***';
  return `${key.slice(0, 8)}...${key.slice(-4)}`;
}

function sanitizePayloadForLog(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const clone = { ...payload };
  if (typeof clone.content === 'string') {
    clone.content = clone.content.replace(/\b\d{6}\b/g, '******');
  }
  if (typeof clone.htmlContent === 'string') {
    clone.htmlContent = '[HTML template]';
  }
  if (typeof clone.textContent === 'string') {
    clone.textContent = '[Text content]';
  }
  return clone;
}

function buildOtpEmailHtml({ senderName, heading, lead, otp, expiresMinutes }) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#0b1222;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#f8fafc;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#111b33;border:1px solid rgba(255,255,255,0.12);border-radius:16px;padding:28px;">
      <tr>
        <td>
          <p style="margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#a5b4fc;">${escapeHtml(senderName)}</p>
          <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#f8fafc;">${heading}</h1>
          <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#cbd5e1;">${lead}</p>
          <div style="margin:0 0 22px;padding:16px;text-align:center;background:#090f1e;border:1px solid rgba(129,140,248,0.35);border-radius:12px;">
            <span style="font-size:30px;font-weight:700;letter-spacing:0.28em;color:#ffffff;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${otp}</span>
          </div>
          <p style="margin:0;font-size:12.5px;line-height:1.5;color:#94a3b8;">
            This code expires in ${expiresMinutes} minutes and can only be used once. If you did not request it, you can safely ignore this email.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildFriendlyBrevoError(status, parsedBody, rawText, channel = 'email') {
  const brevoMessage = parsedBody?.message || rawText || `HTTP ${status}`;
  const brevoCode = parsedBody?.code || 'BREVO_DELIVERY_FAILED';
  const lower = brevoMessage.toLowerCase();

  let userMessage =
    channel === 'sms'
      ? `SMS delivery failed (${status}): ${brevoMessage}`
      : `Email delivery failed (${status}): ${brevoMessage}`;

  if (status === 401) {
    userMessage = lower.includes('ip')
      ? 'Brevo blocked this server IP (401). Authorize the IP in Brevo Security → Authorised IPs.'
      : `Brevo rejected the API key (401): ${brevoMessage}`;
  } else if (status === 402 || lower.includes('credit') || lower.includes('balance')) {
    userMessage =
      channel === 'sms'
        ? `Brevo SMS failed (${status}): ${brevoMessage}. Add SMS credits in Brevo or set SMS_OTP_MODE=mock for local testing.`
        : `Brevo email failed (${status}): ${brevoMessage}`;
  } else if (status === 400) {
    userMessage =
      channel === 'sms'
        ? `Brevo rejected the SMS (${brevoMessage}). Check sender ID, recipient, or DLT setup.`
        : `Brevo rejected the email (${brevoMessage}). Confirm BREVO_SENDER_EMAIL is verified.`;
  } else if (status === 429) {
    userMessage = `Brevo rate limit exceeded (${status}): ${brevoMessage}`;
  }

  const err = new Error(userMessage);
  err.code = 'BREVO_DELIVERY_FAILED';
  err.statusCode = status;
  err.brevoCode = brevoCode;
  err.brevoMessage = brevoMessage;
  return err;
}

async function postToBrevo(
  endpoint,
  payload,
  config,
  fetchImpl = fetch,
  channel = 'email'
) {
  if (!config.brevoApiKey) {
    const err = new Error('BREVO_API_KEY is not configured on the server.');
    err.code = 'BREVO_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }

  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'api-key': config.brevoApiKey,
  };

  console.log('[brevo] Outgoing request:', {
    endpoint,
    headers: { ...headers, 'api-key': maskApiKey(config.brevoApiKey) },
    body: sanitizePayloadForLog(payload),
  });

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  let parsedBody = null;
  let rawText = '';
  if (typeof response.json === 'function') {
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = null;
    }
  }
  if (!parsedBody && typeof response.text === 'function') {
    rawText = await response.text().catch(() => '');
    try {
      parsedBody = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsedBody = null;
    }
  }

  console.log('[brevo] Response:', {
    endpoint,
    status: response.status,
    body: parsedBody ?? rawText,
  });

  if (!response.ok) {
    throw buildFriendlyBrevoError(response.status, parsedBody, rawText, channel);
  }

  return parsedBody || { ok: true };
}

/**
 * Send a 6-digit transactional OTP email via Brevo's SMTP API.
 * Uses process.env.BREVO_API_KEY exclusively on the server.
 */
export async function sendBrevoOtpEmail(
  { toEmail, otp, purpose, expiresInSeconds },
  config,
  fetchImpl = fetch
) {
  if (!config.brevoSenderEmail) {
    const err = new Error('BREVO_SENDER_EMAIL is not configured on the server.');
    err.code = 'BREVO_SENDER_MISSING';
    err.statusCode = 503;
    throw err;
  }

  const copy = PURPOSE_COPY[purpose] || PURPOSE_COPY.login_otp;
  const expiresMinutes = Math.max(1, Math.round(expiresInSeconds / 60));

  const payload = {
    sender: {
      name: config.brevoSenderName,
      email: config.brevoSenderEmail,
    },
    to: [{ email: toEmail }],
    subject: copy.subject,
    htmlContent: buildOtpEmailHtml({
      senderName: config.brevoSenderName,
      heading: copy.heading,
      lead: copy.lead,
      otp,
      expiresMinutes,
    }),
    textContent: `${copy.heading}\n\nYour verification code is: ${otp}\n\nThis code expires in ${expiresMinutes} minutes and can only be used once.`,
  };

  return postToBrevo(BREVO_SMTP_ENDPOINT, payload, config, fetchImpl, 'email');
}

/**
 * Send a 6-digit transactional SMS OTP via Brevo's Transactional SMS API.
 * Normalizes recipient to international digits without '+' or spaces (e.g. 917892985428)
 * and keeps transactional content free of opt-out keywords like STOP.
 */
export async function sendBrevoOtpSms(
  { toPhone, otp, expiresInSeconds },
  config,
  fetchImpl = fetch
) {
  if (!config.brevoSmsSender) {
    const err = new Error(
      'BREVO_SMS_SENDER is not configured in .env (max 11 alphanumeric chars).'
    );
    err.code = 'BREVO_SMS_SENDER_MISSING';
    err.statusCode = 503;
    throw err;
  }

  const expiresMinutes = Math.max(1, Math.round(expiresInSeconds / 60));
  const recipient = String(toPhone || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!/^\d{8,15}$/.test(recipient)) {
    const err = new Error('Invalid recipient phone number for SMS delivery.');
    err.code = 'INVALID_SMS_RECIPIENT';
    err.statusCode = 400;
    throw err;
  }

  const payload = {
    sender: config.brevoSmsSender,
    recipient,
    content: `Your Warranzy verification code is ${otp}. Valid for ${expiresMinutes} minutes.`,
    type: 'transactional',
  };

  return postToBrevo(BREVO_SMS_ENDPOINT, payload, config, fetchImpl, 'sms');
}

/**
 * Build subject, HTML, and plain-text copy for a warranty expiry reminder email.
 */
export function buildWarrantyReminderContent({
  senderName = 'Warranzy',
  userName = '',
  warranty,
  personalizedAdvice = '',
  triggerLabel = '',
}) {
  const productName = String(warranty?.productName || 'Your Product');
  const brand = String(warranty?.brand || 'Unknown');
  const category = String(warranty?.category || 'Other');
  const expiryDate = String(warranty?.expiryDate || warranty?.computedExpiryDate || '');
  const daysRemaining = Number(warranty?.daysRemaining ?? 0);
  const reference =
    warranty?.serialOrModel ||
    warranty?.serialNumber ||
    warranty?.orderId ||
    warranty?.invoiceNumber ||
    'N/A';

  const statusHeadline =
    daysRemaining < 0
      ? `Warranty expired ${Math.abs(daysRemaining)} day(s) ago`
      : daysRemaining === 0
        ? 'Warranty expires today!'
        : daysRemaining === 1
          ? 'Warranty expires tomorrow (1 day left)'
          : `Warranty expires in ${daysRemaining} days`;

  const subject = `[Warranzy Alert] ${productName} — ${statusHeadline}`;
  const greeting = userName ? `Hi ${userName},` : 'Hi there,';
  const checklistText =
    personalizedAdvice ||
    'Open your Warranzy dashboard to download your bill/invoice before claiming service.';

  const textContent = [
    greeting,
    '',
    `${statusHeadline} for your ${brand} ${productName} (${category}).`,
    ...(triggerLabel ? [`Reminder Trigger: ${triggerLabel}`] : []),
    `Product: ${productName}`,
    `Brand: ${brand}`,
    `Category: ${category}`,
    `Serial / Order Ref: ${reference}`,
    `Expiry Date: ${expiryDate}`,
    `Days Remaining: ${daysRemaining < 0 ? `Expired (${Math.abs(daysRemaining)}d ago)` : `${daysRemaining} day(s)`}`,
    '',
    `Recommended Action: ${checklistText}`,
  ].join('\n');

  const htmlContent = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#0b1222;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#f8fafc;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#111b33;border:1px solid rgba(255,255,255,0.12);border-radius:16px;padding:28px;">
      <tr>
        <td>
          <p style="margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#fcd34d;">${escapeHtml(senderName)} Expiry Alert${triggerLabel ? ` · ${escapeHtml(triggerLabel)}` : ''}</p>
          <h1 style="margin:0 0 10px;font-size:20px;line-height:1.3;color:#f8fafc;">${escapeHtml(statusHeadline)}</h1>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#cbd5e1;">${escapeHtml(greeting)} Review your warranty details below and keep your invoice ready for any service claim.</p>
          <table width="100%" cellpadding="8" cellspacing="0" style="background:#090f1e;border:1px solid rgba(251,191,36,0.28);border-radius:12px;font-size:13.5px;color:#e2e8f0;">
            <tr><td style="color:#94a3b8;">Product</td><td align="right"><strong>${escapeHtml(productName)}</strong></td></tr>
            <tr><td style="color:#94a3b8;">Brand &amp; Category</td><td align="right">${escapeHtml(brand)} · ${escapeHtml(category)}</td></tr>
            <tr><td style="color:#94a3b8;">Serial / Order ID</td><td align="right">${escapeHtml(reference)}</td></tr>
            <tr><td style="color:#94a3b8;">Expiry Date</td><td align="right"><strong>${escapeHtml(expiryDate)}</strong></td></tr>
            <tr><td style="color:#94a3b8;">Status</td><td align="right" style="color:#fcd34d;"><strong>${daysRemaining < 0 ? `Expired (${Math.abs(daysRemaining)}d ago)` : `${daysRemaining} day(s) remaining`}</strong></td></tr>
          </table>
          <p style="margin:16px 0 0;padding:12px 14px;background:rgba(99,102,241,0.12);border:1px solid rgba(129,140,248,0.25);border-radius:10px;font-size:13px;line-height:1.5;color:#e0e7ff;">
            <strong>Recommended Action:</strong> ${escapeHtml(checklistText)}
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, htmlContent, textContent };
}

/**
 * Send a real warranty expiry reminder email via Brevo SMTP API.
 */
export async function sendBrevoWarrantyReminderEmail(
  { toEmail, userName, warranty, copy = null },
  config,
  fetchImpl = fetch
) {
  if (!config.brevoSenderEmail) {
    const err = new Error('BREVO_SENDER_EMAIL is not configured on the server.');
    err.code = 'BREVO_SENDER_MISSING';
    err.statusCode = 503;
    throw err;
  }

  const finalCopy =
    copy ||
    buildWarrantyReminderContent({
      senderName: config.brevoSenderName || 'Warranzy',
      userName,
      warranty,
    });

  const payload = {
    sender: {
      name: config.brevoSenderName || 'Warranzy',
      email: config.brevoSenderEmail,
    },
    to: [{ email: toEmail }],
    subject: finalCopy.subject,
    htmlContent: finalCopy.htmlContent,
    textContent: finalCopy.textContent,
  };

  return postToBrevo(BREVO_SMTP_ENDPOINT, payload, config, fetchImpl, 'email');
}

/**
 * Send a warranty claim email via Brevo using the logged-in user's own email
 * as both sender and reply-to (never a system or warranzy.app placeholder).
 */
export async function sendBrevoUserClaimEmail(
  { fromName = '', fromEmail = '', toEmail = '', subject = '', textContent = '' },
  config,
  fetchImpl = fetch
) {
  const safeFromEmail = String(fromEmail || '').trim().toLowerCase();
  if (!safeFromEmail || /@warranzy\.app$/i.test(safeFromEmail)) {
    const err = new Error('A valid user email address is required as sender.');
    err.code = 'USER_SENDER_REQUIRED';
    err.statusCode = 400;
    throw err;
  }

  const safeFromName = String(fromName || '').trim() || safeFromEmail.split('@')[0];
  const htmlEscaped = escapeHtml(textContent).replace(/\r?\n/g, '<br />');
  const payload = {
    sender: {
      name: safeFromName,
      email: safeFromEmail,
    },
    replyTo: {
      name: safeFromName,
      email: safeFromEmail,
    },
    to: [{ email: String(toEmail || '').trim() }],
    subject: String(subject || '').trim(),
    htmlContent: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55;color:#111827">${htmlEscaped}</div>`,
    textContent: String(textContent || ''),
  };

  return postToBrevo(BREVO_SMTP_ENDPOINT, payload, config, fetchImpl, 'email');
}
