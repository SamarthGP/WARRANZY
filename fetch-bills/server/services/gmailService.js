import { buildGmailSearchQuery, stripHtmlAndNoise } from './warrantyFilter.js';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';

function decodeBase64Url(data) {
  if (!data) return '';
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function collectMimeParts(payload, acc = { plain: [], html: [] }) {
  if (!payload) return acc;

  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    acc.plain.push(decodeBase64Url(payload.body.data));
  } else if (payload.mimeType === 'text/html' && payload.body?.data) {
    acc.html.push(decodeBase64Url(payload.body.data));
  }

  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      collectMimeParts(part, acc);
    }
  }
  return acc;
}

function getHeader(headers = [], targetName) {
  const lower = targetName.toLowerCase();
  const hit = headers.find((h) => String(h.name || '').toLowerCase() === lower);
  return hit ? String(hit.value || '') : '';
}

async function fetchGmailJson(url, accessToken, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(
      data?.error?.message || `Gmail API request failed (${response.status}).`
    );
    err.statusCode = response.status;
    throw err;
  }
  return data;
}

/**
 * Fetch candidate warranty/invoice messages from Gmail using gmail.readonly OAuth token.
 */
export async function fetchWarrantyCandidateEmails(
  { accessToken, daysBack, maxResults = 20 },
  fetchImpl = fetch
) {
  if (!accessToken) {
    const err = new Error('Gmail OAuth access token is required.');
    err.statusCode = 401;
    throw err;
  }

  const query = buildGmailSearchQuery({ daysBack });
  const cappedMax = Math.min(Math.max(Number(maxResults) || 20, 1), 50);
  const listUrl = `${GMAIL_API_BASE}?q=${encodeURIComponent(
    query
  )}&maxResults=${cappedMax}`;

  const listResult = await fetchGmailJson(listUrl, accessToken, fetchImpl);
  const stubs = Array.isArray(listResult.messages) ? listResult.messages : [];

  const emails = [];
  const batchSize = 5;

  for (let i = 0; i < stubs.length; i += batchSize) {
    const slice = stubs.slice(i, i + batchSize);
    const details = await Promise.all(
      slice.map((msg) =>
        fetchGmailJson(
          `${GMAIL_API_BASE}/${encodeURIComponent(msg.id)}?format=full`,
          accessToken,
          fetchImpl
        )
      )
    );

    for (const msg of details) {
      const headers = msg.payload?.headers || [];
      const parts = collectMimeParts(msg.payload);
      const rawBody =
        parts.plain.join('\n') || parts.html.join('\n') || msg.snippet || '';

      emails.push({
        id: msg.id,
        subject: getHeader(headers, 'Subject'),
        from: getHeader(headers, 'From'),
        date: getHeader(headers, 'Date'),
        bodyText: stripHtmlAndNoise(rawBody),
      });
    }
  }

  return { queryUsed: query, emails };
}
