export const API_BASE =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '';

export async function requestWarrantyApi(
  endpoint,
  { method = 'GET', token, body } = {}
) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Unable to reach the Warranzy server.');
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    const err = new Error(data.message || `Request failed (${response.status}).`);
    err.status = response.status;
    if (data.scan) err.scan = data.scan;
    throw err;
  }

  return data;
}

export function fetchWarranties(token) {
  return requestWarrantyApi('/api/warranties', { token });
}

export function fetchGmailScanStatus(token) {
  return requestWarrantyApi('/api/warranties/scan-status', { token });
}

export function triggerGmailScan(token, { gmailAccessToken, daysBack = 365 }) {
  return requestWarrantyApi('/api/warranties/scan-gmail', {
    method: 'POST',
    token,
    body: { gmailAccessToken, daysBack, awaitResult: true },
  });
}

export function fetchPhoneWarrantyBills(token, payload = {}) {
  return requestWarrantyApi('/api/warranties/fetch-phone-bills', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function importPhoneBills(token, bills) {
  return requestWarrantyApi('/api/warranties/import-phone-bills', {
    method: 'POST',
    token,
    body: { bills },
  });
}

export function fetchForwardingInfo(token) {
  return requestWarrantyApi('/api/warranties/forwarding-info', { token });
}

export function extractBillWarranty(token, payload) {
  return requestWarrantyApi('/api/warranties/extract-bill', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function ingestForwardedBill(token, payload) {
  return requestWarrantyApi('/api/warranties/ingest/forwarded', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function sendWarrantyReminder(token, id, { previewOnly = false } = {}) {
  return requestWarrantyApi(
    `/api/warranties/${encodeURIComponent(id)}/send-reminder`,
    {
      method: 'POST',
      token,
      body: { previewOnly },
    }
  );
}

export function seedDemoWarranties(token) {
  return requestWarrantyApi('/api/warranties/demo-seed', {
    method: 'POST',
    token,
  });
}

export function fetchReminderState(token) {
  return requestWarrantyApi('/api/reminders/schedule', { token });
}

export function deduplicateWarranties(token) {
  return requestWarrantyApi('/api/warranties/deduplicate', {
    method: 'POST',
    token,
  });
}
