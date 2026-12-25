import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  FileText,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getReceiptUrl } from './perBillApi';
import {
  calculateExpiryDate,
  evaluateWarrantyStatusClient,
  formatDisplayDate,
  getStatusLabel,
  getTodayLocalIso,
  WARRANTY_CATEGORIES,
} from '../utils/warranty';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

function getTodayIso() {
  return getTodayLocalIso();
}

/**
 * Glassmorphic modal for creating or editing a product warranty item
 * with live expiry date calculation and image/PDF receipt preview.
 */
export function WarrantyFormModal({
  open,
  initialItem,
  token,
  userPhone = '',
  onClose,
  onSave,
}) {
  const [productName, setProductName] = useState('');
  const [category, setCategory] = useState(WARRANTY_CATEGORIES[0]);
  const [brand, setBrand] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(getTodayIso());
  const [durationValue, setDurationValue] = useState('12');
  const [durationUnit, setDurationUnit] = useState('months');
  const [serialNumber, setSerialNumber] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [sourceType, setSourceType] = useState('manual');
  const [autoRemind, setAutoRemind] = useState(true);
  const [notes, setNotes] = useState('');

  const [newReceipt, setNewReceipt] = useState(null); // { name, type, dataUrl }
  const [removeExistingReceipt, setRemoveExistingReceipt] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initialItem) {
      setProductName(initialItem.productName || '');
      setCategory(initialItem.category || WARRANTY_CATEGORIES[0]);
      setBrand(initialItem.brand || '');
      setPurchaseDate(initialItem.purchaseDate || getTodayIso());
      setDurationValue(String(initialItem.durationValue || 12));
      setDurationUnit(initialItem.durationUnit || 'months');
      setSerialNumber(initialItem.serialNumber || '');
      setPhoneNumber(initialItem.phoneNumber || userPhone || '');
      setSourceType(initialItem.sourceType || 'manual');
      setAutoRemind(initialItem.autoRemind !== false);
      setNotes(initialItem.notes || '');
    } else {
      setProductName('');
      setCategory(WARRANTY_CATEGORIES[0]);
      setBrand('');
      setPurchaseDate(getTodayIso());
      setDurationValue('12');
      setDurationUnit('months');
      setSerialNumber('');
      setPhoneNumber(userPhone || '');
      setSourceType('manual');
      setAutoRemind(true);
      setNotes('');
    }
    setNewReceipt(null);
    setRemoveExistingReceipt(false);
    setError('');
    setSaving(false);
  }, [initialItem, open, userPhone]);

  const computedExpiry = useMemo(
    () => calculateExpiryDate(purchaseDate, Number(durationValue), durationUnit),
    [purchaseDate, durationValue, durationUnit]
  );
  const computedStatus = useMemo(
    () => evaluateWarrantyStatusClient(computedExpiry),
    [computedExpiry]
  );

  if (!open) return null;

  const handleFileChange = (e) => {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_TYPES.has(file.type)) {
      setError('Upload a PNG, JPG, WEBP image or PDF bill.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError('Bill/receipt file must be 2 MB or smaller.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setNewReceipt({
        name: file.name,
        type: file.type,
        dataUrl: String(reader.result || ''),
      });
      setRemoveExistingReceipt(false);
    };
    reader.onerror = () => {
      setError('Unable to read the selected file.');
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (productName.trim().length < 2) {
      setError('Enter a product name (at least 2 characters).');
      return;
    }
    if (!brand.trim()) {
      setError('Enter the product brand.');
      return;
    }
    if (!purchaseDate || !computedExpiry) {
      setError('Provide a valid purchase date and warranty duration.');
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          productName: productName.trim(),
          category,
          brand: brand.trim(),
          purchaseDate,
          durationValue: Number(durationValue),
          durationUnit,
          serialNumber: serialNumber.trim(),
          phoneNumber: phoneNumber.trim(),
          sourceType,
          autoRemind,
          notes: notes.trim(),
          ...(newReceipt ? { receipt: newReceipt } : {}),
          ...(removeExistingReceipt ? { removeReceipt: true } : {}),
        },
        initialItem?.id
      );
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to save warranty.');
      setSaving(false);
    }
  };

  const existingReceiptUrl =
    initialItem?.hasReceipt && !removeExistingReceipt && !newReceipt
      ? getReceiptUrl(initialItem.id, token)
      : '';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="warranty-modal-title"
    >
      <div className="modal-card">
        <header className="modal-header">
          <div>
            <h2 id="warranty-modal-title" className="modal-title">
              {initialItem ? 'Edit Warranty Item' : 'Add Warranty & Bill'}
            </h2>
            <p className="modal-subtitle">
              Track purchase coverage, expiry alerts, and your digital invoice.
            </p>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </header>

        <form className="modal-form" onSubmit={handleSubmit} noValidate>
          <div className="modal-grid-2">
            <div className="field-group">
              <label htmlFor="w-product" className="field-label">
                Product Name
              </label>
              <div className="input-shell">
                <input
                  id="w-product"
                  type="text"
                  className="text-input"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="MacBook Pro 14 M3"
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="w-brand" className="field-label">
                Brand
              </label>
              <div className="input-shell">
                <input
                  id="w-brand"
                  type="text"
                  className="text-input"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="Apple, LG, Samsung..."
                />
              </div>
            </div>
          </div>

          <div className="modal-grid-2">
            <div className="field-group">
              <label htmlFor="w-category" className="field-label">
                Category
              </label>
              <div className="input-shell">
                <select
                  id="w-category"
                  className="select-input"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  {WARRANTY_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="w-serial" className="field-label">
                Serial / Invoice No.
              </label>
              <div className="input-shell">
                <input
                  id="w-serial"
                  type="text"
                  className="text-input"
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  placeholder="INV-2026-8841"
                />
              </div>
            </div>
          </div>

          <div className="modal-grid-2">
            <div className="field-group">
              <label htmlFor="w-phone" className="field-label">
                Linked Phone Number
              </label>
              <div className="input-shell">
                <input
                  id="w-phone"
                  type="tel"
                  className="text-input"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+91 7892985428"
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="w-source" className="field-label">
                Bill Source
              </label>
              <div className="input-shell">
                <select
                  id="w-source"
                  className="select-input"
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value)}
                >
                  <option value="manual">Manual Entry</option>
                  <option value="app_bill">App / Store Bill</option>
                </select>
              </div>
            </div>
          </div>

          <div className="modal-grid-3">
            <div className="field-group">
              <label htmlFor="w-purchase" className="field-label">
                Purchase Date
              </label>
              <div className="input-shell">
                <input
                  id="w-purchase"
                  type="date"
                  className="text-input"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="w-duration" className="field-label">
                Warranty Duration
              </label>
              <div className="duration-row">
                <div className="input-shell input-shell--grow">
                  <input
                    id="w-duration"
                    type="number"
                    min="1"
                    max="120"
                    className="text-input"
                    value={durationValue}
                    onChange={(e) => setDurationValue(e.target.value)}
                  />
                </div>
                <div className="input-shell duration-unit-shell">
                  <select
                    aria-label="Duration unit"
                    className="select-input"
                    value={durationUnit}
                    onChange={(e) => setDurationUnit(e.target.value)}
                  >
                    <option value="months">Months</option>
                    <option value="years">Years</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="field-group">
              <span className="field-label">Auto-Calculated Expiry</span>
              <div className="expiry-preview-box">
                <Calendar size={15} />
                <strong>{formatDisplayDate(computedExpiry)}</strong>
                {computedStatus && (
                  <span className={`w-status-badge w-status-badge--${computedStatus.status}`}>
                    {getStatusLabel(computedStatus.status, computedStatus.daysRemaining)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="field-group">
            <label htmlFor="w-receipt" className="field-label">
              Bill / Receipt Upload (PNG, JPG, WEBP, or PDF · max 2 MB)
            </label>
            <label htmlFor="w-receipt" className="upload-dropzone">
              <Upload size={16} />
              <span>
                {newReceipt
                  ? newReceipt.name
                  : existingReceiptUrl
                    ? `Current: ${initialItem.receiptName} (click to replace)`
                    : 'Choose invoice image or PDF receipt'}
              </span>
              <input
                id="w-receipt"
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                className="sr-only-input"
                onChange={handleFileChange}
              />
            </label>

            {newReceipt && (
              <div className="receipt-preview-chip">
                {newReceipt.type === 'application/pdf' ? (
                  <div className="receipt-pdf-pill">
                    <FileText size={16} />
                    <span>{newReceipt.name} (PDF ready)</span>
                  </div>
                ) : (
                  <img
                    src={newReceipt.dataUrl}
                    alt="Receipt preview"
                    className="receipt-thumb"
                  />
                )}
                <button
                  type="button"
                  className="btn-remove-receipt"
                  onClick={() => setNewReceipt(null)}
                >
                  <Trash2 size={13} />
                  <span>Clear</span>
                </button>
              </div>
            )}

            {existingReceiptUrl && (
              <div className="receipt-preview-chip">
                {initialItem.receiptMimeType === 'application/pdf' ? (
                  <div className="receipt-pdf-pill">
                    <FileText size={16} />
                    <span>{initialItem.receiptName}</span>
                  </div>
                ) : (
                  <img
                    src={existingReceiptUrl}
                    alt="Saved receipt"
                    className="receipt-thumb"
                  />
                )}
                <button
                  type="button"
                  className="btn-remove-receipt"
                  onClick={() => setRemoveExistingReceipt(true)}
                >
                  <Trash2 size={13} />
                  <span>Remove saved bill</span>
                </button>
              </div>
            )}
          </div>

          <div className="field-group">
            <label htmlFor="w-notes" className="field-label">
              Notes <span className="optional-tag">(Optional)</span>
            </label>
            <div className="input-shell">
              <input
                id="w-notes"
                type="text"
                className="text-input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Store location, extended care plan, service contact..."
              />
            </div>
          </div>

          <div className="reminder-rule-box">
            <div className="reminder-rule-box__top">
              <label className="reminder-toggle-label">
                <input
                  type="checkbox"
                  checked={autoRemind}
                  onChange={(e) => setAutoRemind(e.target.checked)}
                />
                <span>Receive automated email reminders for this warranty</span>
              </label>
            </div>
            <p className="location-detect-box__copy" style={{ margin: 0 }}>
              <span>
                Scheduled automatically at 30d, 7d, 1d, and expiry day to your account email.
              </span>
            </p>
          </div>

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}

          <div className="modal-actions">
            <button type="button" className="btn-ghost-reset" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-signup" disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="spin" size={16} />
                  <span>Saving...</span>
                </>
              ) : (
                <span>{initialItem ? 'Update Warranty' : 'Save Warranty'}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
