import {
  normalizePhoneVariants,
  toWarrantyOnlyRecord,
} from './phoneBillService.js';
import { calculateExpiryDate, resolveDurationFields } from '../utils/warrantyUtils.js';

/**
 * Official Merchant / App Integration Registry.
 * Supports partner webhooks & official billing APIs (explicitly avoiding unofficial scraping).
 * Consumer apps without public APIs should ingest via Gmail scan, forwarding alias, upload, or paste.
 */
export function createMerchantIntegrationRegistry() {
  const adapters = new Map();

  function registerAdapter(adapter) {
    if (!adapter?.id || typeof adapter.normalizePayload !== 'function') {
      throw new Error('Merchant adapter must define an id and normalizePayload().');
    }
    adapters.set(adapter.id, adapter);
  }

  // Official Retail POS / Partner E-Invoice Webhook Adapter
  registerAdapter({
    id: 'partner_webhook',
    name: 'Official Partner Invoice Webhook',
    officialApiSupported: true,
    description:
      'Accepts signed JSON warranty/invoice payloads directly from retail POS or e-commerce partner webhooks.',
    normalizePayload(payload = {}, fallbackPhone = '') {
      const items = Array.isArray(payload.items) ? payload.items : [payload];
      const results = [];
      const skipped = [];

      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue;
        const warrantyYears = Number(entry.warrantyYears || 0);
        const warrantyMonths = Number(
          entry.warrantyMonths || entry.warrantyDurationMonths || 0
        );
        const explicitExpiry = entry.expiryDate || entry.warrantyValidUntil || null;
        const hasWarranty = warrantyYears > 0 || warrantyMonths > 0 || Boolean(explicitExpiry);

        if (!hasWarranty) {
          skipped.push({
            id: entry.orderId || entry.invoiceNumber || '',
            subject: entry.productName || 'Partner item',
            reason: 'Partner line item has no explicit warranty coverage',
          });
          continue;
        }

        const purchaseDate = String(
          entry.purchaseDate || payload.orderDate || new Date().toISOString().slice(0, 10)
        ).slice(0, 10);
        const duration = resolveDurationFields(
          warrantyYears > 0
            ? { durationValue: warrantyYears, durationUnit: 'years' }
            : {
                durationValue: entry.durationValue,
                durationUnit: entry.durationUnit,
                warrantyDurationMonths: warrantyMonths > 0 ? warrantyMonths : 12,
              }
        );
        const computedExpiryDate =
          explicitExpiry ||
          calculateExpiryDate(purchaseDate, duration.durationValue, duration.durationUnit);
        const phoneVar = normalizePhoneVariants(
          entry.phoneNumber || payload.customerPhone || fallbackPhone
        );

        results.push(
          toWarrantyOnlyRecord(
            {
              id: entry.id || '',
              sourceBillId: entry.externalId || entry.invoiceNumber || entry.orderId || '',
              productName: entry.productName || entry.title || 'Partner Product',
              brand: entry.brand || entry.manufacturer || payload.merchantName || 'Unknown',
              category: entry.category || 'Other',
              phoneNumber: phoneVar ? phoneVar.formatted : '',
              sourceType: 'merchant_api',
              purchaseDate,
              durationValue: duration.durationValue,
              durationUnit: duration.durationUnit,
              warrantyDurationMonths: duration.warrantyDurationMonths,
              ...(explicitExpiry ? { expiryDate: explicitExpiry } : {}),
              computedExpiryDate,
              invoiceNumber: entry.invoiceNumber || payload.invoiceNumber || '',
              orderId: entry.orderId || payload.orderId || '',
              serialOrModel: entry.serialNumber || entry.serialOrModel || entry.modelNo || '',
            },
            phoneVar ? phoneVar.formatted : ''
          )
        );
      }

      return { extracted: results, skipped };
    },
  });

  // Official Brand / OEM Warranty Portal Adapter
  registerAdapter({
    id: 'oem_warranty_api',
    name: 'OEM Warranty Registration API',
    officialApiSupported: true,
    description:
      'Normalizes serial-verified warranty registration payloads from authorized OEM electronics/appliance portals.',
    normalizePayload(payload = {}, fallbackPhone = '') {
      const adapter = adapters.get('partner_webhook');
      return adapter.normalizePayload(payload, fallbackPhone);
    },
  });

  return {
    listAdapters() {
      return Array.from(adapters.values()).map(
        ({ id, name, officialApiSupported, description }) => ({
          id,
          name,
          officialApiSupported,
          description,
        })
      );
    },
    getAdapter(id) {
      return adapters.get(String(id || '').trim()) || null;
    },
    ingest({ providerId = 'partner_webhook', payload, fallbackPhone = '' }) {
      const adapter = adapters.get(String(providerId || 'partner_webhook').trim());
      if (!adapter) {
        const err = new Error(
          `Unknown merchant adapter "${providerId}". Unofficial scraping is not supported; use Gmail scan, forwarding, or bill upload/paste.`
        );
        err.statusCode = 400;
        err.code = 'UNKNOWN_MERCHANT_ADAPTER';
        throw err;
      }
      return adapter.normalizePayload(payload, fallbackPhone);
    },
  };
}
