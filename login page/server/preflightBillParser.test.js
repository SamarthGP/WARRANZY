import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { createApp } from './app.js';
import { parseBillContent } from './services/billParser.js';
import { createOtpService } from './services/otpService.js';
import { createDbStore } from './store/dbStore.js';

function buildFlatePdfDataUrl(lines) {
  const ops = lines
    .map((line) => `(${String(line).replace(/([()\\])/g, '\\$1')}) Tj`)
    .join('\n');
  const compressed = zlib.deflateSync(Buffer.from(`BT\n${ops}\nET`, 'latin1'));
  const header = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
    'latin1'
  );
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
  const fullPdf = Buffer.concat([header, compressed, footer]);
  return `data:application/pdf;base64,${fullPdf.toString('base64')}`;
}

function buildMinimalPngDataUrl() {
  // 1x1 transparent PNG
  return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
}

test('Pre-flight 1: Extracts strictly warranty fields from compressed warranty-bearing PDF receipt', async () => {
  const warrantyPdfDataUrl = buildFlatePdfDataUrl([
    'TAX INVOICE - CROMA RETAIL',
    'Product Name: LG Dual Inverter Split AC 1.5 Ton',
    'Brand: LG',
    'Purchase Date: 2026-07-01',
    'Invoice No: CRM-2026-8812',
    'Order ID: ORD-LG-4490',
    'Serial No: SN-LG15AC-9012',
    'Warranty Period: 24 months manufacturer warranty',
    'Total Amount Paid: INR 42,990 (inclusive of GST)',
  ]);

  const result = await parseBillContent({
    dataUrl: warrantyPdfDataUrl,
    fileName: 'croma_lg_ac_invoice.pdf',
    now: new Date('2026-12-10T00:00:00Z'),
  });

  assert.equal(result.success, true);
  assert.equal(result.inputType, 'pdf');
  assert.equal(result.warrantyFound, true);
  assert.ok(result.warranty);

  const w = result.warranty;
  assert.equal(w.productName, 'LG Dual Inverter Split AC 1.5 Ton');
  assert.equal(w.brand, 'LG');
  assert.equal(w.category, 'Appliances');
  assert.equal(w.purchaseDate, '2026-07-01');
  assert.equal(w.warrantyDurationMonths, 24);
  assert.equal(w.computedExpiryDate, '2028-07-01');
  assert.equal(w.status, 'active');
  assert.equal(w.invoiceNumber, 'CRM-2026-8812');
  assert.equal(w.orderId, 'ORD-LG-4490');
  assert.equal(w.serialOrModel, 'SN-LG15AC-9012');
  assert.equal(w.warrantyFound, true);

  // Verify no raw amount/tax/HTML fields leaked into warranty object
  const allowedKeys = new Set([
    'productName',
    'brand',
    'category',
    'purchaseDate',
    'durationValue',
    'durationUnit',
    'warrantyDurationMonths',
    'expiryDate',
    'computedExpiryDate',
    'status',
    'invoiceNumber',
    'orderId',
    'serialOrModel',
    'sellerName',
    'amountPaid',
    'warrantySource',
    'phoneNumber',
    'warrantyFound',
  ]);
  for (const key of Object.keys(w)) {
    assert.ok(allowedKeys.has(key), `Unexpected non-warranty field: ${key}`);
  }
});

test('Pre-flight 2: Filters out non-warranty food & movie bills cleanly with warrantyFound: false', async () => {
  const foodResult = await parseBillContent({
    subject: 'Your Swiggy food delivery order #SW-99104',
    html: `
      <div>
        <p>Restaurant Bill - Meghana Foods</p>
        <p>1x Paneer Biryani - Rs. 360</p>
        <p>Delivery Partner Tip: Rs. 20</p>
        <p>Order ID: SW-99104 | Invoice Date: 2026-12-01</p>
      </div>
    `,
  });

  assert.equal(foodResult.success, true);
  assert.equal(foodResult.inputType, 'html');
  assert.equal(foodResult.warrantyFound, false);
  assert.equal(foodResult.warranty, null);
  assert.match(foodResult.reason, /food|ticket/i);

  const moviePdfDataUrl = buildFlatePdfDataUrl([
    'BOOKMYSHOW E-TICKET RECEIPT',
    'PVR Cinemas - IMAX Screen 2',
    'Movie Ticket Booking Order ID: BMS-77421',
    'Seat No: J12, J13 | Showtime: 7:30 PM',
    'Paid INR 980 via UPI',
  ]);

  const movieResult = await parseBillContent({
    dataUrl: moviePdfDataUrl,
    fileName: 'bms_movie_ticket.pdf',
  });

  assert.equal(movieResult.success, true);
  assert.equal(movieResult.inputType, 'pdf');
  assert.equal(movieResult.warrantyFound, false);
  assert.equal(movieResult.warranty, null);
  assert.match(movieResult.reason, /food|ticket/i);
});

test('Pre-flight 3: Handles image upload OCR fallback cleanly without heavy bloat', async () => {
  const binaryOnly = await parseBillContent({
    dataUrl: buildMinimalPngDataUrl(),
  });
  assert.equal(binaryOnly.success, true);
  assert.equal(binaryOnly.inputType, 'image');
  assert.equal(binaryOnly.warrantyFound, false);
  assert.equal(binaryOnly.warranty, null);
  assert.match(binaryOnly.reason, /ocr/i);

  const withOcrText = await parseBillContent({
    dataUrl: buildMinimalPngDataUrl(),
    ocrText:
      'Tax Invoice\nProduct: Apple AirPods Pro (2nd Gen)\nPurchase Date: 2026-09-10\n12 months limited warranty\nSerial No: G99APL2026\nInvoice No: APL-3321',
    now: new Date('2026-12-10T00:00:00Z'),
  });
  assert.equal(withOcrText.warrantyFound, true);
  assert.equal(withOcrText.warranty.brand, 'Apple');
  assert.equal(withOcrText.warranty.warrantyDurationMonths, 12);
  assert.equal(withOcrText.warranty.computedExpiryDate, '2027-09-10');
});

test('Pre-flight 4: POST /api/warranties/parse-bill handles warranty PDF, food bill, and invalid input JSON errors', async () => {
  const prevSecret = process.env.OTP_HMAC_SECRET;
  process.env.OTP_HMAC_SECRET = 'test-hmac-secret-must-be-long-enough-12345';

  const dbStore = createDbStore({ memoryOnly: true });
  const app = createApp({
    otpService: createOtpService(),
    mailer: { sendOtpEmail: async () => {}, sendOtpSms: async () => {} },
    dbStore,
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const signup = await (
      await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fname: 'Meera',
          lname: 'Iyer',
          email: 'meera@example.com',
          countryCode: '+91',
          phone: '9876540001',
          password: 'StrongPassword1',
        }),
      })
    ).json();

    // 1. Warranty PDF via endpoint
    const warrantyRes = await fetch(`${baseUrl}/api/warranties/parse-bill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        dataUrl: buildFlatePdfDataUrl([
          'Invoice #INV-HP-101',
          'Product Name: HP Spectre x360 Laptop',
          'Purchase Date: 2026-10-01',
          'Warranty Period: 12 months onsite warranty',
          'Serial No: 5CD1234XYZ',
        ]),
      }),
    });
    const warrantyJson = await warrantyRes.json();
    assert.equal(warrantyRes.status, 200);
    assert.equal(warrantyJson.warrantyFound, true);
    assert.equal(warrantyJson.warranty.brand, 'HP');
    assert.equal(warrantyJson.warranty.computedExpiryDate, '2027-10-01');

    // 2. Non-warranty food receipt via endpoint
    const foodRes = await fetch(`${baseUrl}/api/warranties/parse-bill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({
        subject: 'Zomato order delivered',
        text: 'Order ID: ZOM-552 | 2x Masala Dosa | Paid Rs 240',
      }),
    });
    const foodJson = await foodRes.json();
    assert.equal(foodRes.status, 200);
    assert.equal(foodJson.warrantyFound, false);
    assert.equal(foodJson.warranty, null);

    // 3. Empty request returns structured 400 JSON error
    const emptyRes = await fetch(`${baseUrl}/api/warranties/parse-bill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signup.token}`,
      },
      body: JSON.stringify({}),
    });
    const emptyJson = await emptyRes.json();
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyJson.success, false);
    assert.equal(emptyJson.warrantyFound, false);
    assert.equal(emptyJson.code, 'EMPTY_BILL_INPUT');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevSecret === undefined) delete process.env.OTP_HMAC_SECRET;
    else process.env.OTP_HMAC_SECRET = prevSecret;
  }
});
