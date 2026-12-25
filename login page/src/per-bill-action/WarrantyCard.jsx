import { Bell, CheckCircle2, FileText, Pencil, ShieldAlert, Trash2 } from 'lucide-react';
import {
  evaluateWarrantyStatusClient,
  formatDisplayDate,
  formatWarrantyDuration,
  getStatusLabel,
} from '../utils/warranty';

const SOURCE_LABELS = {
  gmail: 'Gmail',
  forwarded: 'Forwarded',
  upload: 'Uploaded Bill',
  paste: 'Pasted Bill',
  merchant_api: 'Partner API',
  app_bill: 'App Bill',
  manual: 'Manual',
};

/**
 * Single-bill / per-warranty item card exposing per-record actions:
 * View / Download Bill, Claim Warranty, toggle per-item automated reminder status, Edit, and Delete.
 */
export function WarrantyCard({
  item,
  confirmDeleteId,
  deletingId = '',
  onPreviewReceipt,
  onClaimWarranty,
  onEdit,
  onRequestDelete,
  onConfirmDelete,
  onToggleAutoRemind,
}) {
  const src = item.sourceType || (item.sourceEmailId ? 'gmail' : 'manual');
  const autoRemindEnabled = item.autoRemind !== false;
  const effectiveExpiry = item.computedExpiryDate || item.expiryDate;
  const liveEval = evaluateWarrantyStatusClient(effectiveExpiry);
  const status = liveEval?.status || item.status;
  const daysRemaining = liveEval ? liveEval.daysRemaining : item.daysRemaining;

  const latestClaim =
    item.latestClaim ||
    (Array.isArray(item.claimHistory) && item.claimHistory.length > 0
      ? item.claimHistory[item.claimHistory.length - 1]
      : null);
  const isClaimable = status !== 'expired';
  const serialVal = item.serialOrModel || item.serialNumber || '';
  const metaParts = [
    item.brand || 'Unknown',
    serialVal ? `#${serialVal}` : '',
    item.orderId ? `Order ${item.orderId}` : item.invoiceNumber ? `Inv ${item.invoiceNumber}` : '',
    item.sellerName || '',
  ].filter(Boolean);

  return (
    <article className="warranty-card">
      <div className="warranty-card__body">
        <div className="warranty-card__top">
          <div className="warranty-card__heading">
            <div className="warranty-chip-row">
              <span className="category-chip">{item.category}</span>
              <span className={`gmail-source-pill source-pill--${src}`}>
                {SOURCE_LABELS[src] || src}
              </span>
              {item.warrantySource === 'online_lookup' && (
                <span
                  className="category-chip"
                  title="Duration resolved via brand-agnostic manufacturer warranty lookup"
                >
                  Online Lookup
                </span>
              )}
              {latestClaim && (
                <span
                  className="claim-sent-pill"
                  title={`Claim sent to ${latestClaim.toEmail} from ${latestClaim.fromEmail}`}
                >
                  <CheckCircle2 size={11} />
                  <span>
                    Claim Sent · {formatDisplayDate(latestClaim.sentAt?.slice(0, 10))}
                  </span>
                </span>
              )}
            </div>
            <h3 className="warranty-title" title={item.productName}>
              {item.productName}
            </h3>
            <p className="warranty-brand" title={metaParts.join(' · ')}>
              {metaParts.join(' · ')}
            </p>
          </div>

          <span className={`w-status-badge w-status-badge--${status}`}>
            {getStatusLabel(status, daysRemaining)}
          </span>
        </div>

        <div className="warranty-meta-grid">
          <div>
            <span>Purchased</span>
            <strong>{formatDisplayDate(item.purchaseDate)}</strong>
          </div>
          <div>
            <span>Duration</span>
            <strong>{formatWarrantyDuration(item)}</strong>
          </div>
          <div>
            <span>Expires</span>
            <strong>{formatDisplayDate(effectiveExpiry)}</strong>
          </div>
        </div>

        {item.notes && <p className="warranty-notes">{item.notes}</p>}
      </div>

      <div className="warranty-card__footer">
        {item.hasReceipt ? (
          <button
            type="button"
            className="btn-view-bill"
            onClick={() => onPreviewReceipt(item)}
            title={`View or download ${item.receiptName || 'bill'}`}
          >
            <FileText size={14} />
            <span>View Bill</span>
          </button>
        ) : (
          <button
            type="button"
            className="btn-view-bill btn-view-bill--empty"
            disabled
            title="No receipt file attached to this warranty"
          >
            <FileText size={13} />
            <span>No Bill</span>
          </button>
        )}

        <div className="warranty-card__actions">
          {onClaimWarranty && isClaimable && (
            <button
              type="button"
              className="btn-claim-warranty"
              onClick={() => onClaimWarranty(item)}
              title={`File a warranty claim from your email for ${item.productName}`}
            >
              <ShieldAlert size={13} />
              <span>Claim</span>
            </button>
          )}

          {onToggleAutoRemind && (
            <button
              type="button"
              className={`btn-icon-action ${
                autoRemindEnabled ? 'btn-icon-action--remind-on' : ''
              }`}
              onClick={() => onToggleAutoRemind(item)}
              title={
                autoRemindEnabled
                  ? 'Automated reminders enabled (click to mute)'
                  : 'Automated reminders muted (click to enable)'
              }
              aria-label={`Toggle automated reminder for ${item.productName}`}
            >
              <Bell size={14} />
            </button>
          )}

          <button
            type="button"
            className="btn-icon-action"
            onClick={() => onEdit(item)}
            title="Edit warranty"
            aria-label={`Edit ${item.productName}`}
          >
            <Pencil size={14} />
          </button>

          {confirmDeleteId === item.id ? (
            <button
              type="button"
              className="btn-confirm-delete"
              disabled={deletingId === item.id}
              onClick={() => onConfirmDelete(item.id)}
            >
              {deletingId === item.id ? '...' : 'Confirm'}
            </button>
          ) : (
            <button
              type="button"
              className="btn-icon-action btn-icon-action--danger"
              onClick={() => onRequestDelete(item.id)}
              title="Delete warranty"
              aria-label={`Delete ${item.productName}`}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
