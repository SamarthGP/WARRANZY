import { getServerConfig } from '../config.js';
import { resolveUserDisplayName } from './claimEmailComposer.js';

function stripMarkdownJsonFences(raw = '') {
  return String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

const COMPLAINT_PHRASE_PATTERN =
  /\b(complaint|complain|bug|broken|glitch|crash(?:ing|ed)?|not\s*working|doesn'?t\s*work|didn'?t\s*work|isn'?t\s*working|stopped\s*working|fail(?:ed|ing|s)?|slow|laggy|confusing|annoying|frustrat(?:ing|ed)|useless|terrible|horrible|bad\s*ux|wrong\s*(?:brand|date|expiry|otp|email)|didn'?t\s*receive|missing\s*feature|feature\s*request|should\s*(?:have|add|support|fix)|please\s*fix|feedback|improve(?:ment)?|report\s*(?:an?\s*)?(?:issue|bug|problem)|warranzy\s*(?:is|app|dashboard|upload|scan|otp|reminder))\b/i;

const PRODUCT_DEFECT_ONLY_PATTERN =
  /\b(screen|display|flicker|motor|heating|battery|charging|speaker|earcup|cooling|compressor|power\s*on|turn\s*on|hardware|defect)\b/i;

function classifyDeterministicComplaint(message = '') {
  const text = String(message || '').trim();
  if (!text) return { isWarranzyComplaint: false, category: 'none', severity: 'low' };

  const mentionsWarranzy =
    /\b(warranzy|this\s*app|your\s*app|dashboard|gmail\s*scan|import\s*bill|paste\s*text|upload|otp|login|signup|reminder|claim\s*button|dropdown|modal|site|page)\b/i.test(
      text
    );
  const looksLikeComplaint = COMPLAINT_PHRASE_PATTERN.test(text);
  const looksLikeHardwareDefect =
    PRODUCT_DEFECT_ONLY_PATTERN.test(text) && !mentionsWarranzy;

  if (!looksLikeComplaint || looksLikeHardwareDefect) {
    return { isWarranzyComplaint: false, category: 'none', severity: 'low' };
  }

  let category = 'general_complaint';
  if (/\b(feature|add|support|wish|suggestion|should\s+have|would\s+be\s+nice)\b/i.test(text)) {
    category = 'feature_request';
  } else if (/\b(confusing|ui|ux|design|layout|hard\s+to\s+find|improve)\b/i.test(text)) {
    category = 'ux_feedback';
  } else if (/\b(gmail\s*scan|import|bill|pdf|extract|ocr|invoice|wrong\s*(?:brand|date|expiry))\b/i.test(text)) {
    category = 'billing_sync';
  } else if (/\b(bug|error|crash|glitch|broken|fail|not\s*working|doesn'?t\s*work|fix)\b/i.test(text)) {
    category = 'bug';
  }

  const severity = /\b(crash|blocked|cannot|can'?t|impossible|broken|urgent|data\s*loss)\b/i.test(text)
    ? 'high'
    : category === 'feature_request' || category === 'ux_feedback'
      ? 'low'
      : 'medium';

  return {
    isWarranzyComplaint: true,
    category,
    severity,
    summary: text.slice(0, 180),
  };
}

function buildCompactWarrantyContext(warranties = []) {
  return warranties.slice(0, 40).map((w) => ({
    id: w.id,
    productName: w.productName,
    brand: w.brand,
    category: w.category,
    purchaseDate: w.purchaseDate,
    expiryDate: w.computedExpiryDate || w.expiryDate,
    duration: `${w.durationValue || w.warrantyDurationMonths || 12} ${w.durationUnit || 'months'}`,
    status: w.status,
    daysRemaining: w.daysRemaining,
    invoiceNumber: w.invoiceNumber || '',
    orderId: w.orderId || '',
    serialOrModel: w.serialOrModel || w.serialNumber || '',
    sellerName: w.sellerName || '',
    sourceType: w.sourceType || 'manual',
    claimsFiled: Array.isArray(w.claimHistory) ? w.claimHistory.length : 0,
  }));
}

function buildDeterministicAgentReply({
  user,
  warranties = [],
  message = '',
}) {
  const userName = resolveUserDisplayName(user);
  const complaint = classifyDeterministicComplaint(message);

  if (complaint.isWarranzyComplaint) {
    return {
      reply: `Thanks for sharing this feedback, ${userName}. I've logged your report about Warranzy (${complaint.category.replace('_', ' ')}) for the developer team to review so we can fix and improve it. If you'd also like help checking a specific stored warranty while we look into this, just ask!`,
      isWarranzyComplaint: true,
      complaintCategory: complaint.category,
      complaintSummary: complaint.summary,
      severity: complaint.severity,
      aiGenerated: false,
    };
  }

  const q = String(message || '').trim().toLowerCase();
  const compact = buildCompactWarrantyContext(warranties);

  // Match specific stored product/brand queries first
  const matchedItems = compact.filter((w) => {
    const productTokens = `${w.productName} ${w.brand}`.toLowerCase().split(/\s+/);
    const brandMatch =
      w.brand && w.brand.toLowerCase() !== 'unknown' && q.includes(w.brand.toLowerCase());
    const strongWord = productTokens.some(
      (tok) => tok.length >= 4 && q.includes(tok)
    );
    return brandMatch || strongWord;
  });

  if (matchedItems.length > 0) {
    const lines = matchedItems.slice(0, 5).map((item) => {
      const refs = [
        item.serialOrModel ? `Serial #${item.serialOrModel}` : '',
        item.invoiceNumber ? `Invoice #${item.invoiceNumber}` : '',
        item.orderId ? `Order #${item.orderId}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      return `• ${item.productName} (${item.brand}) — Status: ${item.status} (${item.daysRemaining >= 0 ? `${item.daysRemaining}d left` : 'expired'}), Purchased: ${item.purchaseDate}, Expires: ${item.expiryDate}${refs ? `, ${refs}` : ''}`;
    });
    return {
      reply: `Here is what I found in your stored warranties:\n${lines.join('\n')}`,
      isWarranzyComplaint: false,
      complaintCategory: 'none',
      complaintSummary: '',
      severity: 'low',
      aiGenerated: false,
    };
  }

  if (/\b(expir|soon|due|alert|renew|deadline)\b/i.test(q)) {
    const expiring = compact.filter((w) => w.status === 'expiring_soon');
    const expired = compact.filter((w) => w.status === 'expired');
    if (expiring.length === 0 && expired.length === 0) {
      return {
        reply:
          compact.length === 0
            ? 'You do not have any warranties saved yet. Use "Import Bill" or "Add Warranty" to add your first item!'
            : `All ${compact.length} of your tracked warranties are currently Active with more than 30 days remaining.`,
        isWarranzyComplaint: false,
        complaintCategory: 'none',
        complaintSummary: '',
        severity: 'low',
        aiGenerated: false,
      };
    }
    const parts = [];
    if (expiring.length > 0) {
      parts.push(
        `Expiring Soon (${expiring.length}):\n` +
          expiring
            .slice(0, 5)
            .map((w) => `• ${w.productName} (${w.brand}) — ${w.daysRemaining} days left, expires ${w.expiryDate}`)
            .join('\n')
      );
    }
    if (expired.length > 0) {
      parts.push(
        `Expired (${expired.length}):\n` +
          expired
            .slice(0, 3)
            .map((w) => `• ${w.productName} (${w.brand}) — expired ${w.expiryDate}`)
            .join('\n')
      );
    }
    return {
      reply: parts.join('\n\n'),
      isWarranzyComplaint: false,
      complaintCategory: 'none',
      complaintSummary: '',
      severity: 'low',
      aiGenerated: false,
    };
  }

  if (/\b(list|all|how\s*many|stored|vault|my\s*(?:bill|warrant|item|product))\b/i.test(q)) {
    if (compact.length === 0) {
      return {
        reply:
          'Your Warranzy vault has 0 saved bills right now. Click "Import Bill (PDF / Image / Paste)", "Connect Gmail & Scan", or "+ Add Warranty" to start tracking.',
        isWarranzyComplaint: false,
        complaintCategory: 'none',
        complaintSummary: '',
        severity: 'low',
        aiGenerated: false,
      };
    }
    const listText = compact
      .slice(0, 6)
      .map(
        (w) =>
          `• ${w.productName} (${w.brand}) — ${w.status}, valid till ${w.expiryDate}`
      )
      .join('\n');
    return {
      reply: `You currently have ${compact.length} stored warrant${compact.length === 1 ? 'y' : 'ies'}:\n${listText}`,
      isWarranzyComplaint: false,
      complaintCategory: 'none',
      complaintSummary: '',
      severity: 'low',
      aiGenerated: false,
    };
  }

  if (/\b(claim|support|defect|repair|replace)\b/i.test(q)) {
    return {
      reply:
        'To file a warranty claim, click "Claim Warranty" on an active card (or "File Warranty Claim" at the top of your dashboard), describe the product issue, and Warranzy will find the brand’s support email and draft the claim so you can send it directly from your own email.',
      isWarranzyComplaint: false,
      complaintCategory: 'none',
      complaintSummary: '',
      severity: 'low',
      aiGenerated: false,
    };
  }

  return {
    reply: `Hi ${userName}! I can look up details across your ${compact.length} stored warrant${compact.length === 1 ? 'y' : 'ies'} (expiry dates, serials, order IDs, claims), explain how to import bills or file claims in Warranzy, or record any bug report or feedback about Warranzy. What would you like help with?`,
    isWarranzyComplaint: false,
    complaintCategory: 'none',
    complaintSummary: '',
    severity: 'low',
    aiGenerated: false,
  };
}

/**
 * Warranzy Support & Feedback AI Agent:
 * Answers user questions strictly from their own stored warranties + app guide,
 * and classifies complaints/bugs/improvement feedback about Warranzy for backend logging.
 */
export async function runWarranzyAgentChat(
  { user = {}, warranties = [], message = '', history = [], pageContext = 'dashboard' } = {},
  { config = getServerConfig(), fetchImpl = fetch } = {}
) {
  const cleanMessage = String(message || '').trim();
  const fallback = buildDeterministicAgentReply({
    user,
    warranties,
    message: cleanMessage,
  });

  const aiApiKey = config?.aiApiKey?.trim() || '';
  if (!aiApiKey || typeof fetchImpl !== 'function') {
    return fallback;
  }

  const userName = resolveUserDisplayName(user);
  const compactWarranties = buildCompactWarrantyContext(warranties);
  const compactHistory = Array.isArray(history)
    ? history.slice(-6).map((h) => ({
        role: h?.role === 'assistant' ? 'assistant' : 'user',
        content: String(h?.content || '').slice(0, 350),
      }))
    : [];

  const prompt = [
    'You are the official Warranzy Support & Feedback AI Agent inside the Warranzy warranty-tracking app.',
    'Rules:',
    '1. Answer accurately ONLY using the authenticated user’s own stored warranties provided below and Warranzy app features (Gmail Scan, Import Bill PDF/Image/Paste, Online Manufacturer Warranty Lookup, Automated Email Reminders, and Claim Warranty Mail Sender). Never invent warranties, dates, or serials not present in the context.',
    '2. If the user asks about a physical defect on one of their purchased products (e.g., "My TV has lines on the screen"), help them using their stored warranty info and guide them to click "Claim Warranty" — set isWarranzyComplaint=false.',
    '3. Classify isWarranzyComplaint=true whenever the user reports a bug, error, frustration, complaint, missing functionality, or UX/feature improvement request about Warranzy itself (e.g., login/OTP issue, Gmail scan failing, wrong extraction, slow UI, feature request). Politely acknowledge that their feedback has been logged for the Warranzy team.',
    '4. Return strictly a single JSON object (no markdown fences) with these exact keys:',
    '{',
    '  "reply": string,',
    '  "isWarranzyComplaint": boolean,',
    '  "complaintCategory": "bug" | "ux_feedback" | "feature_request" | "billing_sync" | "general_complaint" | "none",',
    '  "complaintSummary": string,',
    '  "severity": "low" | "medium" | "high"',
    '}',
    '',
    `Context: userName="${userName}", pageContext="${pageContext}", warrantyCount=${compactWarranties.length}`,
    `User Warranties JSON: ${JSON.stringify(compactWarranties)}`,
    compactHistory.length > 0
      ? `Recent Conversation: ${JSON.stringify(compactHistory)}`
      : '',
    `User Message: ${cleanMessage}`,
  ]
    .filter(Boolean)
    .join('\n');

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
          temperature: 0.2,
          max_tokens: 550,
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
            temperature: 0.2,
            maxOutputTokens: 550,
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
    const reply = String(parsed?.reply || '').trim();
    if (!reply) return fallback;

    const isComplaint = Boolean(parsed?.isWarranzyComplaint);
    const validCategories = new Set([
      'bug',
      'ux_feedback',
      'feature_request',
      'billing_sync',
      'general_complaint',
    ]);
    const validSeverity = new Set(['low', 'medium', 'high']);

    return {
      reply,
      isWarranzyComplaint: isComplaint,
      complaintCategory: isComplaint
        ? validCategories.has(parsed?.complaintCategory)
          ? parsed.complaintCategory
          : 'general_complaint'
        : 'none',
      complaintSummary: isComplaint
        ? String(parsed?.complaintSummary || cleanMessage).trim().slice(0, 220)
        : '',
      severity: isComplaint
        ? validSeverity.has(parsed?.severity)
          ? parsed.severity
          : 'medium'
        : 'low',
      aiGenerated: true,
    };
  } catch {
    return fallback;
  }
}
