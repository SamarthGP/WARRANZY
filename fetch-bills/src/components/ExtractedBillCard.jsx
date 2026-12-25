import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function getStatusBadgeLabel(status, daysRemaining) {
  if (status === 'active') return `Active · ${daysRemaining}d left`;
  if (status === 'expiring_soon') {
    return daysRemaining === 0 ? 'Expires today' : `Expiring in ${daysRemaining}d`;
  }
  if (status === 'expired') {
    return `Expired ${Math.abs(daysRemaining)}d ago`;
  }
  return 'Expiry uncalculated';
}

export function ExtractedBillCard({ item }) {
  const [copied, setCopied] = useState(false);

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(item, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failure in restricted contexts
    }
  };

  return (
    <article className="bill-card">
      <div className="bill-card__head">
        <div>
          <span className="category-chip">{item.category}</span>
          <h3 className="bill-title">{item.productName}</h3>
          <p className="bill-brand">{item.brand}</p>
        </div>

        <span className={`status-badge status-badge--${item.status}`}>
          {getStatusBadgeLabel(item.status, item.daysRemaining)}
        </span>
      </div>

      <dl className="bill-fields-grid">
        <div>
          <dt>Purchase Date</dt>
          <dd>{item.purchaseDate || '—'}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>
            {item.warrantyDurationMonths
              ? `${item.warrantyDurationMonths} months`
              : '—'}
          </dd>
        </div>
        <div>
          <dt>Computed Expiry</dt>
          <dd>{item.computedExpiryDate || item.expiryDate || '—'}</dd>
        </div>
        <div>
          <dt>Invoice No.</dt>
          <dd>{item.invoiceNumber || '—'}</dd>
        </div>
        <div>
          <dt>Order ID</dt>
          <dd>{item.orderId || '—'}</dd>
        </div>
        <div>
          <dt>Serial / Model</dt>
          <dd>{item.serialOrModel || '—'}</dd>
        </div>
        <div>
          <dt>Source Date</dt>
          <dd>{item.sourceDate || '—'}</dd>
        </div>
      </dl>

      <div className="bill-card__foot">
        <span className="schema-note">Warranty-only schema</span>
        <button type="button" className="btn-copy-json" onClick={handleCopyJson}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? 'Copied JSON' : 'Copy JSON'}</span>
        </button>
      </div>
    </article>
  );
}
