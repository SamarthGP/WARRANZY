async function requestJson(endpoint, { method = 'GET', headers = {}, body } = {}) {
  let response;
  try {
    response = await fetch(endpoint, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(
      'Unable to reach the fetch-bills server. Start it with "npm run server".'
    );
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    throw new Error(data.message || `Request failed (${response.status}).`);
  }
  return data;
}

export function fetchWarrantyQuery(daysBack) {
  const qs = daysBack ? `?daysBack=${encodeURIComponent(daysBack)}` : '';
  return requestJson(`/api/fetch-bills/query${qs}`);
}

export function scanGmailForWarrantyBills({ accessToken, daysBack, maxResults = 20 }) {
  return requestJson('/api/fetch-bills/scan-gmail', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: { daysBack, maxResults },
  });
}

export function runSampleInboxScan() {
  return requestJson('/api/fetch-bills/extract', {
    method: 'POST',
    body: { useSampleInbox: true },
  });
}

export function extractFromManualEmail(email) {
  return requestJson('/api/fetch-bills/extract', {
    method: 'POST',
    body: { emails: [email] },
  });
}
