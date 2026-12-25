import { Download, ExternalLink, X } from 'lucide-react';
import { getReceiptDownloadUrl, getReceiptUrl } from './perBillApi';

/**
 * Clean modal for previewing and downloading uploaded receipt images or PDF bills.
 */
export function ReceiptPreviewModal({ item, token, onClose }) {
  if (!item) return null;
  const receiptUrl = getReceiptUrl(item.id, token);
  const downloadUrl = getReceiptDownloadUrl(item.id, token);
  const isPdf = item.receiptMimeType === 'application/pdf';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-preview-title"
    >
      <div className="modal-card modal-card--wide">
        <header className="modal-header">
          <div>
            <h2 id="receipt-preview-title" className="modal-title">
              {item.productName} — Bill / Receipt
            </h2>
            <p className="modal-subtitle">
              {item.receiptName || 'Uploaded invoice'}
              {item.serialNumber ? ` · #${item.serialNumber}` : ''}
            </p>
          </div>
          <div className="receipt-modal-tools">
            <a
              href={downloadUrl}
              download={item.receiptName || 'bill-receipt'}
              className="btn-inline-edit"
            >
              <Download size={13} />
              <span>Download</span>
            </a>
            <a
              href={receiptUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-inline-edit"
            >
              <ExternalLink size={13} />
              <span>Open Tab</span>
            </a>
            <button
              type="button"
              className="modal-close-btn"
              onClick={onClose}
              aria-label="Close preview"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="receipt-viewer-frame">
          {isPdf ? (
            <iframe
              src={receiptUrl}
              title={item.receiptName || 'Warranty PDF receipt'}
              className="receipt-pdf-iframe"
            />
          ) : (
            <img
              src={receiptUrl}
              alt={`${item.productName} bill`}
              className="receipt-full-image"
            />
          )}
        </div>
      </div>
    </div>
  );
}
