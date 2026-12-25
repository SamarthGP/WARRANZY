import { sendBrevoUserClaimEmail } from './brevoMailer.js';

const GMAIL_SEND_ENDPOINT = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

function encodeMimeHeaderUtf8(value = '') {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function formatMimeAddress(name, email) {
  const safeEmail = String(email || '').replace(/[\r\n<>]+/g, '').trim();
  const safeName = String(name || '').replace(/[\r\n"]+/g, '').trim();
  if (!safeName || safeName.toLowerCase() === safeEmail.toLowerCase()) {
    return safeEmail;
  }
  return `"${encodeMimeHeaderUtf8(safeName)}" <${safeEmail}>`;
}

/**
 * Build a base64url-encoded RFC 2822 MIME message signed under the user's own email.
 */
export function buildUserRfc2822RawEmail({
  fromName,
  fromEmail,
  toEmail,
  subject,
  body,
}) {
  const headers = [
    `From: ${formatMimeAddress(fromName, fromEmail)}`,
    `To: ${String(toEmail || '').replace(/[\r\n]+/g, '').trim()}`,
    `Reply-To: ${formatMimeAddress(fromName, fromEmail)}`,
    `Subject: ${encodeMimeHeaderUtf8(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(body || '').replace(/\r?\n/g, '\r\n'),
  ];
  return Buffer.from(headers.join('\r\n'), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Send a warranty claim directly from the user's Gmail account via Gmail API `gmail.send`
 * so the email is dispatched by the user and stored in their Gmail Sent folder.
 */
export async function sendViaGmailApi(
  { gmailAccessToken, fromName, fromEmail, toEmail, subject, body },
  fetchImpl = fetch
) {
  const raw = buildUserRfc2822RawEmail({
    fromName,
    fromEmail,
    toEmail,
    subject,
    body,
  });

  const resp = await fetchImpl(GMAIL_SEND_ENDPOINT, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${gmailAccessToken}`,
    },
    body: JSON.stringify({ raw }),
  });

  const data = await resp.json().catch(() => null);
  if (!resp?.ok) {
    const errMsg =
      data?.error?.message ||
      (resp?.status === 401 || resp?.status === 403
        ? 'Gmail send permission expired or not granted (gmail.send). Authorize Gmail Send or use Email Relay / Open in Gmail.'
        : `Gmail send failed (HTTP ${resp?.status || 'error'})`);
    const err = new Error(errMsg);
    err.statusCode = resp?.status === 401 || resp?.status === 403 ? 403 : 502;
    err.code =
      resp?.status === 401 || resp?.status === 403
        ? 'GMAIL_SEND_SCOPE_REQUIRED'
        : 'GMAIL_SEND_FAILED';
    throw err;
  }

  return {
    deliveryMethod: 'gmail_api',
    messageId: data?.id || '',
    threadId: data?.threadId || '',
    fromEmail,
  };
}

/**
 * Dispatch a warranty claim strictly from the logged-in user's own email address:
 * 1) Primary: Gmail API (`gmail.send`) when `gmailAccessToken` is supplied.
 * 2) Fallback: Brevo SMTP API with `sender` and `replyTo` set to `fromEmail` (never warranzy.app).
 */
export async function dispatchWarrantyClaimEmail(
  { gmailAccessToken = '', fromName = '', fromEmail = '', toEmail = '', subject = '', body = '' },
  config,
  fetchImpl = fetch
) {
  if (!fromEmail || /@warranzy\.app$/i.test(fromEmail)) {
    const err = new Error('User account email is required to send warranty claims.');
    err.statusCode = 400;
    err.code = 'USER_EMAIL_REQUIRED';
    throw err;
  }

  if (gmailAccessToken) {
    return sendViaGmailApi(
      { gmailAccessToken, fromName, fromEmail, toEmail, subject, body },
      fetchImpl
    );
  }

  try {
    const brevoRes = await sendBrevoUserClaimEmail(
      {
        fromName,
        fromEmail,
        toEmail,
        subject,
        textContent: body,
      },
      config,
      fetchImpl
    );
    return {
      deliveryMethod: 'brevo_user_sender',
      messageId: brevoRes?.messageId || '',
      fromEmail,
    };
  } catch (err) {
    const rawMsg = String(err?.brevoMessage || err?.message || '');
    if (
      err?.statusCode === 400 ||
      err?.statusCode === 401 ||
      err?.statusCode === 403 ||
      /sender|domain|validated|not\s*verified|dmarc/i.test(rawMsg)
    ) {
      const wrapped = new Error(
        `Unable to relay from your personal email (${fromEmail}) without domain verification (${rawMsg}). Click "Send via My Gmail" to send from your Gmail Sent folder, or use "Open in Gmail".`
      );
      wrapped.statusCode = 422;
      wrapped.code = 'PERSONAL_SENDER_REQUIRES_GMAIL_OR_MAILTO';
      wrapped.fallbackRecommended = true;
      throw wrapped;
    }
    throw err;
  }
}
