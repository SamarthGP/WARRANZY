import { getServerConfig } from '../config.js';

function stripMarkdownJsonFences(raw = '') {
  return String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function resolveUserDisplayName(user = {}) {
  const full = [user.fname, user.mname, user.lname]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (full) return full;
  if (user.name && String(user.name).trim()) return String(user.name).trim();
  if (user.email) return String(user.email).split('@')[0];
  return 'Customer';
}

export function buildTemplateClaimEmail({
  user = {},
  warranty = {},
  issueDescription = '',
}) {
  const userName = resolveUserDisplayName(user);
  const userEmail = String(user.email || '').trim().toLowerCase();
  const userPhone = String(warranty.phoneNumber || user.phone || '').trim();
  const brand =
    warranty.brand && warranty.brand !== 'Unknown'
      ? warranty.brand
      : 'Manufacturer';
  const productName = warranty.productName || 'Product';
  const serialOrModel = warranty.serialOrModel || warranty.serialNumber || '';
  const invoiceNumber = warranty.invoiceNumber || '';
  const orderId = warranty.orderId || '';
  const sellerName = warranty.sellerName || '';
  const purchaseDate = warranty.purchaseDate || 'N/A';
  const expiryDate =
    warranty.computedExpiryDate || warranty.expiryDate || 'Active coverage';
  const cleanIssue = String(issueDescription || '').trim();

  const refBits = [];
  if (invoiceNumber) refBits.push(`Invoice #${invoiceNumber}`);
  if (orderId) refBits.push(`Order #${orderId}`);
  const refSuffix = refBits.length > 0 ? ` (${refBits.join(' / ')})` : '';

  const startsWithBrand =
    brand !== 'Manufacturer' &&
    productName.toLowerCase().startsWith(brand.toLowerCase());
  const subject = `Warranty Claim Request: ${
    startsWithBrand || brand === 'Manufacturer'
      ? productName
      : `${brand} ${productName}`
  }${refSuffix}`.slice(0, 180);

  const detailLines = [
    `• Product: ${productName}`,
    `• Brand: ${warranty.brand || 'N/A'}`,
    `• Category: ${warranty.category || 'N/A'}`,
    serialOrModel ? `• Model / Serial No.: ${serialOrModel}` : '',
    `• Purchase Date: ${purchaseDate}`,
    `• Warranty Valid Till: ${expiryDate}`,
    invoiceNumber ? `• Invoice Number: ${invoiceNumber}` : '',
    orderId ? `• Order ID: ${orderId}` : '',
    sellerName ? `• Seller / Store: ${sellerName}` : '',
  ].filter(Boolean);

  const contactLines = [
    userName,
    userEmail ? `Email: ${userEmail}` : '',
    userPhone ? `Phone: ${userPhone}` : '',
  ].filter(Boolean);

  const body = [
    `Dear ${brand} Customer Support / Warranty Team,`,
    '',
    `I am writing to request warranty service for my ${productName}, which is currently within its active manufacturer warranty period.`,
    '',
    'Issue / Defect Description:',
    cleanIssue,
    '',
    'Product & Purchase Details:',
    ...detailLines,
    '',
    'Kindly register this warranty claim and guide me through the inspection, repair, or replacement process at the earliest. Copies of the invoice can be shared upon request.',
    '',
    'Thank you,',
    ...contactLines,
  ].join('\n');

  return {
    subject,
    body,
    aiGenerated: false,
  };
}

/**
 * Draft a polite, clear, structured warranty claim email from the user's own
 * identity and invoice details using Gemini (with automatic template fallback).
 */
export async function composeWarrantyClaimEmail(
  { user = {}, warranty = {}, issueDescription = '' } = {},
  { config = getServerConfig(), fetchImpl = fetch } = {}
) {
  const fallback = buildTemplateClaimEmail({ user, warranty, issueDescription });
  const aiApiKey = config?.aiApiKey?.trim() || '';
  if (!aiApiKey || typeof fetchImpl !== 'function') {
    return fallback;
  }

  const userName = resolveUserDisplayName(user);
  const userEmail = String(user.email || '').trim().toLowerCase();
  const userPhone = String(warranty.phoneNumber || user.phone || '').trim();

  const prompt = [
    'Draft a polite, concise, legally sound consumer warranty claim email.',
    'Return strictly a single JSON object (no markdown fences): {"subject": string, "body": string}.',
    'Requirements:',
    '1. Send as the customer themselves (use ONLY the customer details below, never invent or mention warranzy.app as the sender).',
    '2. Include all provided product, serial/model, invoice/order ID, purchase date, warranty validity, and seller details accurately.',
    '3. Clearly explain the customer defect and politely request inspection, repair, or replacement under active manufacturer warranty.',
    `4. End with the customer sign-off: Name="${userName}", Email="${userEmail}"${userPhone ? `, Phone="${userPhone}"` : ''}.`,
    '',
    'Data:',
    JSON.stringify({
      customerName: userName,
      customerEmail: userEmail,
      customerPhone: userPhone,
      productName: warranty.productName || '',
      brand: warranty.brand || '',
      category: warranty.category || '',
      serialOrModel: warranty.serialOrModel || warranty.serialNumber || '',
      purchaseDate: warranty.purchaseDate || '',
      warrantyValidTill: warranty.computedExpiryDate || warranty.expiryDate || '',
      invoiceNumber: warranty.invoiceNumber || '',
      orderId: warranty.orderId || '',
      sellerName: warranty.sellerName || '',
      issueDescription: String(issueDescription || '').trim(),
    }),
  ].join('\n');

  try {
    let rawContent = '';
    if (aiApiKey.startsWith('sk-')) {
      const model = config?.aiModel?.trim() || 'gpt-4o-mini';
      const resp = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aiApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.25,
          max_tokens: 750,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp?.ok) return fallback;
      const data = await resp.json().catch(() => null);
      rawContent = data?.choices?.[0]?.message?.content || '';
    } else {
      const model = config?.aiModel?.trim() || 'gemini-3.5-flash-lite';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(aiApiKey)}`;
      const resp = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: 750,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp?.ok) return fallback;
      const data = await resp.json().catch(() => null);
      rawContent = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    const parsed = JSON.parse(stripMarkdownJsonFences(rawContent));
    const subject = String(parsed?.subject || '').trim().slice(0, 180);
    const body = String(parsed?.body || '').trim();
    if (!subject || body.length < 40) return fallback;
    if (/@warranzy\.app/i.test(body) || /@warranzy\.app/i.test(subject)) {
      return fallback;
    }

    return {
      subject,
      body: userEmail && !body.includes(userEmail) ? `${body}\nEmail: ${userEmail}` : body,
      aiGenerated: true,
    };
  } catch {
    return fallback;
  }
}
