import { buildWarrantyReminderContent } from './brevoMailer.js';

const CATEGORY_CLAIM_CHECKLIST = {
  Electronics:
    'Back up personal data, confirm your serial/IMEI number on the device, and verify authorized service center coverage before filing a claim.',
  Appliances:
    'Check sub-component terms (such as compressor or motor coverage), keep your GST tax invoice ready, and schedule preventive inspection if performance has dipped.',
  Gadgets:
    'Test battery hold, charging accessories, and firmware logs; keep the serial number and original order ID handy for doorstep replacement or claim.',
  Vehicles:
    'Review periodic service stamps and battery/drivetrain coverage windows so warranty eligibility stays valid.',
  'Home & Furniture':
    'Inspect structural joints, hardware fittings, or foam sag and photograph any defects alongside your purchase invoice.',
  Other:
    'Keep your tax invoice PDF, serial/model number, and order reference ready when contacting brand support.',
};

function getUrgencyPhrase(daysRemaining) {
  if (daysRemaining < 0) {
    return `expired ${Math.abs(daysRemaining)} day(s) ago`;
  }
  if (daysRemaining === 0) return 'expires today';
  if (daysRemaining === 1) return 'expires tomorrow (1 day remaining)';
  return `expires in ${daysRemaining} days`;
}

async function tryGenerateAiSummary(
  { productName, brand, category, daysRemaining, expiryDate, triggerLabel, checklist },
  aiApiKey,
  fetchImpl
) {
  if (!aiApiKey || typeof fetchImpl !== 'function') return null;

  const prompt = `Write a concise, helpful 2-sentence warranty expiry email tip for a ${brand} ${productName} (${category}) whose warranty ${getUrgencyPhrase(
    daysRemaining
  )} on ${expiryDate} (trigger: ${triggerLabel}). Base advice on: ${checklist}. Return plain text only, no markdown.`;

  try {
    // Support Gemini API key (AIza...) or OpenAI API key (sk-...) without extra SDK bloat
    if (aiApiKey.startsWith('sk-')) {
      const resp = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aiApiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 120,
          temperature: 0.4,
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!resp.ok) return null;
      const json = await resp.json();
      const text = json?.choices?.[0]?.message?.content?.trim();
      return text || null;
    }

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      'gemini-3.5-flash-lite'
    )}:generateContent?key=${encodeURIComponent(aiApiKey)}`;
    const resp = await fetchImpl(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 120, temperature: 0.4 },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Generate personalized, category-tailored warranty reminder copy (with optional AI API polish
 * and deterministic template fallback).
 */
export async function generateReminderEmailCopy({
  user,
  warranty,
  daysRemaining,
  triggerLabel = 'Scheduled reminder',
  config = {},
  fetchImpl = fetch,
}) {
  const userName = [user?.fname, user?.lname].filter(Boolean).join(' ');
  const category = warranty?.category || 'Other';
  const checklist =
    CATEGORY_CLAIM_CHECKLIST[category] || CATEGORY_CLAIM_CHECKLIST.Other;

  const aiTip = await tryGenerateAiSummary(
    {
      productName: warranty?.productName || 'Product',
      brand: warranty?.brand || 'Brand',
      category,
      daysRemaining,
      expiryDate: warranty?.expiryDate || warranty?.computedExpiryDate || '',
      triggerLabel,
      checklist,
    },
    config?.aiApiKey,
    fetchImpl
  );

  const personalizedAdvice = aiTip || checklist;
  const copy = buildWarrantyReminderContent({
    senderName: config?.brevoSenderName || 'Warranzy',
    userName,
    warranty: { ...warranty, daysRemaining },
    personalizedAdvice,
    triggerLabel,
  });

  return {
    ...copy,
    personalizedAdvice,
    aiGenerated: Boolean(aiTip),
  };
}
