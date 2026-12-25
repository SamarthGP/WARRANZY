import { useState } from 'react';
import { Loader2, X } from 'lucide-react';

export function ManualEmailModal({ open, onClose, onExtract }) {
  const [subject, setSubject] = useState('');
  const [from, setFrom] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [bodyText, setBodyText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!subject.trim() || !bodyText.trim()) {
      setError('Enter both email subject and body text to test extraction.');
      return;
    }

    setBusy(true);
    try {
      await onExtract({ subject, from, date, bodyText });
      onClose();
    } catch (err) {
      setError(err.message || 'Extraction failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card">
        <header className="modal-head">
          <div>
            <h2>Test Warranty Email Extractor</h2>
            <p>Paste any invoice or receipt text to test filtering &amp; extraction.</p>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </header>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="field-group">
            <label htmlFor="m-subject">Email Subject</label>
            <input
              id="m-subject"
              type="text"
              className="input-field"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Tax Invoice for Sony WH-1000XM5 Headphones"
            />
          </div>

          <div className="modal-grid-2">
            <div className="field-group">
              <label htmlFor="m-from">Sender</label>
              <input
                id="m-from"
                type="text"
                className="input-field"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                placeholder="orders@amazon.in"
              />
            </div>

            <div className="field-group">
              <label htmlFor="m-date">Email Date</label>
              <input
                id="m-date"
                type="date"
                className="input-field"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
          </div>

          <div className="field-group">
            <label htmlFor="m-body">Email Body (Plain text or HTML)</label>
            <textarea
              id="m-body"
              rows={6}
              className="textarea-field"
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              placeholder={
                'Order ID: 405-1122334\nInvoice No: INV-2026-109\nPurchase Date: 2026-01-15\nProduct: Sony WH-1000XM5\nSerial No: SN984210\n12 months manufacturer warranty included.'
              }
            />
          </div>

          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}

          <div className="modal-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? (
                <>
                  <Loader2 className="spin" size={15} />
                  <span>Extracting...</span>
                </>
              ) : (
                <span>Filter &amp; Extract</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
