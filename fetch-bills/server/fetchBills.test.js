import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './app.js';
import { fetchWarrantyCandidateEmails } from './services/gmailService.js';
import { extractWarrantyFields } from './services/warrantyExtractor.js';
import {
  buildGmailSearchQuery,
  isWarrantyEmail,
  stripHtmlAndNoise,
} from './services/warrantyFilter.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('buildGmailSearchQuery builds warranty-aware query with optional daysBack', () => {
  const base = buildGmailSearchQuery();
  assert.match(base, /warranty period/);
  assert.match(base, /invoice OR bill OR receipt OR order/);
  assert.match(base, /-category:promotions/);

  const scoped = buildGmailSearchQuery({ daysBack: 180 });
  assert.match(scoped, /newer_than:180d$/);
});

test('isWarrantyEmail rejects newsletters, food/ticket receipts, and trading statements', () => {
  const zomato = isWarrantyEmail({
    subject: 'Your Zomato order receipt',
    from: 'noreply@zomato.com',
    bodyText: 'Restaurant Bill & Food Delivery Receipt. Order ID: ZMT-11',
  });
  assert.equal(zomato.accepted, false);

  const zerodha = isWarrantyEmail({
    subject: 'Zerodha Daily Contract Note',
    from: 'no-reply@zerodha.com',
    bodyText: 'NSE India Equity Demat Account Statement.',
  });
  assert.equal(zerodha.accepted, false);

  const newsletter = isWarrantyEmail({
    subject: 'Weekly Digest: Best Warranty Tips & Flash Sale',
    from: 'digest@tech.example',
    bodyText: 'Weekly Digest curated for you. 12 months warranty tips. View in browser.',
  });
  assert.equal(newsletter.accepted, false);

  const realBill = isWarrantyEmail({
    subject: 'Tax Invoice #INV-2026-10',
    from: 'Apple Store <noreply@apple.com>',
    bodyText: 'Order ID: W12345. Product: MacBook Pro. 12 months manufacturer warranty.',
  });
  assert.equal(realBill.accepted, true);
});

test('stripHtmlAndNoise strips HTML tags, scripts, and legal/unsubscribe footers', () => {
  const clean = stripHtmlAndNoise(`
    <html><head><style>.a{color:red}</style></head><body>
      <p>Order ID: ORD-551</p>
      <p>18 months warranty valid</p>
      <p>Unsubscribe from promotional emails anytime.</p>
    </body></html>
  `);
  assert.match(clean, /Order ID: ORD-551/);
  assert.match(clean, /18 months warranty valid/);
  assert.doesNotMatch(clean, /Unsubscribe/);
  assert.doesNotMatch(clean, /color:red/);
});

test('extractWarrantyFields parses only structured warranty fields and status', () => {
  const fixedNow = new Date('2026-12-11T00:00:00Z');

  // Expiring soon (within 30 days)
  const soon = extractWarrantyFields(
    {
      id: 'msg_1',
      subject: 'Invoice for LG 260L Refrigerator',
      from: 'Amazon <auto-confirm@amazon.in>',
      date: '2025-12-25',
      bodyText: `
        Order No: 408-1234567-8901234
        Tax Invoice No: AMZ-88421
        Purchase Date: 25 Dec 2025
        Product Name: LG 260L Smart Refrigerator
        Model No: GL-I292RPZX
        Warranty Period: 1 Year comprehensive warranty
      `,
    },
    fixedNow
  );

  assert.deepEqual(Object.keys(soon).sort(), [
    'brand',
    'category',
    'computedExpiryDate',
    'daysRemaining',
    'expiryDate',
    'id',
    'invoiceNumber',
    'orderId',
    'productName',
    'purchaseDate',
    'serialOrModel',
    'sourceDate',
    'status',
    'warrantyDurationMonths',
  ]);
  assert.equal(soon.brand, 'LG');
  assert.equal(soon.category, 'Appliances');
  assert.equal(soon.purchaseDate, '2025-12-25');
  assert.equal(soon.warrantyDurationMonths, 12);
  assert.equal(soon.computedExpiryDate, '2026-12-25');
  assert.equal(soon.invoiceNumber, 'AMZ-88421');
  assert.equal(soon.orderId, '408-1234567-8901234');
  assert.equal(soon.serialOrModel, 'GL-I292RPZX');
  assert.equal(soon.status, 'expiring_soon');
  assert.equal(soon.daysRemaining, 14);
});

test('fetchWarrantyCandidateEmails decodes Gmail API MIME messages cleanly', async () => {
  const plain = Buffer.from(
    'Order ID: ORD-99\nProduct: Sony Bravia OLED TV\n24 months warranty',
    'utf8'
  )
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const mockFetch = async (url) => {
    if (url.includes('?q=')) {
      return {
        ok: true,
        json: async () => ({ messages: [{ id: 'gmail_1' }] }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: 'gmail_1',
        payload: {
          headers: [
            { name: 'Subject', value: 'Invoice - Sony Bravia TV' },
            { name: 'From', value: 'Sony Center <orders@sony.in>' },
            { name: 'Date', value: 'Mon, 10 Aug 2026 10:00:00 +0000' },
          ],
          mimeType: 'multipart/alternative',
          parts: [{ mimeType: 'text/plain', body: { data: plain } }],
        },
      }),
    };
  };

  const res = await fetchWarrantyCandidateEmails(
    { accessToken: 'ya29.test-token', daysBack: 365 },
    mockFetch
  );
  assert.equal(res.emails.length, 1);
  assert.equal(res.emails[0].subject, 'Invoice - Sony Bravia TV');
  assert.match(res.emails[0].bodyText, /24 months warranty/);
});

test('POST /api/fetch-bills/extract filters sample inbox noise and /scan-gmail requires auth', async () => {
  const app = createApp();
  const srv = await startTestServer(app);
  try {
    const sampleRes = await fetch(`${srv.baseUrl}/api/fetch-bills/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ useSampleInbox: true }),
    });
    const sampleJson = await sampleRes.json();
    assert.equal(sampleRes.status, 200);
    assert.equal(sampleJson.matchedCount, 3);
    assert.equal(sampleJson.filteredOutCount, 4);
    assert.equal(sampleJson.summary.expiringSoon, 1);
    assert.equal(sampleJson.summary.active, 1);
    assert.equal(sampleJson.summary.expired, 1);

    const unauthScan = await fetch(`${srv.baseUrl}/api/fetch-bills/scan-gmail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthScan.status, 401);
  } finally {
    await srv.close();
  }
});
