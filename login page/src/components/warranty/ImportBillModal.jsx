import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  FileText,
  Forward,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  extractBillWarranty,
  fetchForwardingInfo,
  ingestForwardedBill,
} from '../../services/warrantyApi';
import {
  calculateExpiryDate,
  formatDisplayDate,
  getTodayLocalIso,
  WARRANTY_CATEGORIES,
} from '../../utils/warranty';

const TABS = [
  { id: 'upload', label: 'Upload PDF / Image', icon: Upload },
  { id: 'paste', label: 'Paste Receipt Text', icon: ClipboardPaste },
  { id: 'forwarded', label: 'Forward Email', icon: Forward },
];

const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

/**
 * Multi-source bill import modal supporting PDF/Image OCR upload, receipt text paste,
 * dedicated forwarding alias / email ingest, and interactive warranty confirmation.
 */
export function ImportBillModal({
  open,
  token,
  userPhone = '',
  onClose,
  onImported,
}) {
  const [tab, setTab] = useState('upload');
  const [forwardingInfo, setForwardingInfo] = useState(null);
  const [copiedAlias, setCopiedAlias] = useState(false);

  // Input channel states
  const [fileMeta, setFileMeta] = useState(null); // { name, type, dataUrl }
  const [dragActive, setDragActive] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [subject, setSubject] = useState('');
  const [sender, setSender] = useState('');
  const [pasteSourceType, setPasteSourceType] = useState('paste');

  // Extraction & review states
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [analysis, setAnalysis] = useState(null);

  // Editable confirmation fields
  const [productName, setProductName] = useState('');
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState(WARRANTY_CATEGORIES[0]);
  const [purchaseDate, setPurchaseDate] = useState(getTodayLocalIso());
  const [warrantyDurationValue, setWarrantyDurationValue] = useState('12');
  const [warrantyDurationUnit, setWarrantyDurationUnit] = useState('months');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [orderId, setOrderId] = useState('');
  const [serialOrModel, setSerialOrModel] = useState('');
  const [sellerName, setSellerName] = useState('');
  const [amountPaid, setAmountPaid] = useState('');
  const [warrantySource, setWarrantySource] = useState('invoice_explicit');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [explicitExpiryDate, setExplicitExpiryDate] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setAnalysis(null);
    setAnalyzing(false);
    setSaving(false);
    setFileMeta(null);
    setDragActive(false);
    setOcrText('');
    setPastedText('');
    setSubject('');
    setSender('');
    setPasteSourceType('paste');
    setWarrantySource('manual');
    setPhoneNumber(userPhone || '');
    setExplicitExpiryDate('');
    setCopiedAlias(false);

    fetchForwardingInfo(token)
      .then((res) => setForwardingInfo(res))
      .catch(() => {});
  }, [open, token, userPhone]);

  if (!open) return null;

  const computedExpiry =
    explicitExpiryDate ||
    calculateExpiryDate(
      purchaseDate,
      Number(warrantyDurationValue),
      warrantyDurationUnit
    );

  const handleFileObject = (file) => {
    setError('');
    setAnalysis(null);
    if (!file) return;

    if (!ALLOWED_MIMES.has(file.type)) {
      setError('Upload a PDF or PNG/JPG/WEBP receipt image.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('File size must be 3 MB or smaller.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setFileMeta({
        name: file.name,
        type: file.type,
        dataUrl: String(reader.result || ''),
      });
    };
    reader.readAsDataURL(file);
  };

  const handleFilePick = (e) => {
    handleFileObject(e.target.files?.[0]);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    handleFileObject(e.dataTransfer?.files?.[0]);
  };

  const applyParsedFields = (res) => {
    setAnalysis(res);
    const seed = res?.warranty || res?.partialWarranty || null;
    if (seed) {
      setProductName(seed.productName || '');
      setBrand(seed.brand || '');
      setCategory(
        WARRANTY_CATEGORIES.includes(seed.category) ? seed.category : 'Other'
      );
      setPurchaseDate(seed.purchaseDate || getTodayLocalIso());
      if (seed.durationUnit === 'years' && Number(seed.durationValue) > 0) {
        setWarrantyDurationUnit('years');
        setWarrantyDurationValue(String(seed.durationValue));
      } else if (
        Number(seed.warrantyDurationMonths) >= 12 &&
        Number(seed.warrantyDurationMonths) % 12 === 0
      ) {
        setWarrantyDurationUnit('years');
        setWarrantyDurationValue(String(Number(seed.warrantyDurationMonths) / 12));
      } else {
        setWarrantyDurationUnit('months');
        setWarrantyDurationValue(
          seed.warrantyDurationMonths ? String(seed.warrantyDurationMonths) : ''
        );
      }
      setInvoiceNumber(seed.invoiceNumber || '');
      setOrderId(seed.orderId || '');
      setSerialOrModel(seed.serialOrModel || '');
      setSellerName(seed.sellerName || '');
      setAmountPaid(seed.amountPaid || '');
      setWarrantySource(
        seed.warrantySource ||
          (res?.warrantyFound ? 'invoice_explicit' : 'manual')
      );
      setPhoneNumber(seed.phoneNumber || seed.linkedPhone || userPhone || '');
      setExplicitExpiryDate(seed.expiryDate || '');
    } else {
      setProductName(subject.trim() || fileMeta?.name?.replace(/\.[^.]+$/, '') || '');
      setBrand('');
      setCategory('Other');
      setPurchaseDate(getTodayLocalIso());
      setWarrantyDurationUnit('months');
      setWarrantyDurationValue('');
      setInvoiceNumber('');
      setOrderId('');
      setSerialOrModel('');
      setSellerName('');
      setAmountPaid('');
      setWarrantySource('manual');
      setPhoneNumber(userPhone || '');
      setExplicitExpiryDate('');
    }
  };

  const handleAnalyze = async () => {
    setError('');
    setAnalysis(null);
    setAnalyzing(true);
    try {
      let res;
      if (tab === 'upload') {
        if (!fileMeta?.dataUrl && !ocrText.trim()) {
          setError('Select a PDF/image file or provide OCR text first.');
          setAnalyzing(false);
          return;
        }
        res = await extractBillWarranty(token, {
          mode: 'upload',
          sourceType: 'upload',
          dataUrl: fileMeta?.dataUrl || '',
          fileName: fileMeta?.name || '',
          ocrText: ocrText.trim(),
          subject: subject.trim(),
          phoneNumber: phoneNumber.trim() || userPhone,
          save: false,
        });
      } else if (tab === 'paste') {
        if (!pastedText.trim()) {
          setError('Paste the receipt or invoice text first.');
          setAnalyzing(false);
          return;
        }
        res = await extractBillWarranty(token, {
          mode: 'paste',
          sourceType: pasteSourceType,
          text: pastedText.trim(),
          subject: subject.trim(),
          from: sender.trim(),
          phoneNumber: phoneNumber.trim() || userPhone,
          save: false,
        });
      } else {
        if (!pastedText.trim() && !fileMeta?.dataUrl) {
          setError('Paste forwarded email text or attach a forwarded PDF/image.');
          setAnalyzing(false);
          return;
        }
        res = await ingestForwardedBill(token, {
          subject: subject.trim(),
          from: sender.trim(),
          text: pastedText.trim(),
          dataUrl: fileMeta?.dataUrl || '',
          fileName: fileMeta?.name || '',
          save: false,
        });
      }

      applyParsedFields(res);
    } catch (err) {
      setError(err.message || 'Unable to inspect this bill.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleConfirmSave = async (e) => {
    e.preventDefault();
    setError('');

    if (productName.trim().length < 2) {
      setError('Enter a product name (at least 2 characters).');
      return;
    }
    const rawDuration = Number(warrantyDurationValue);
    const months =
      warrantyDurationUnit === 'years' ? rawDuration * 12 : rawDuration;
    if (!Number.isInteger(rawDuration) || rawDuration < 1 || months > 120) {
      setError('Enter warranty duration between 1 and 120 months (or up to 10 years).');
      return;
    }

    setSaving(true);
    try {
      const commonOverrides = {
        save: true,
        confirmWarranty: true,
        productName: productName.trim(),
        brand: brand.trim() || 'Unknown',
        category,
        purchaseDate,
        durationValue: rawDuration,
        durationUnit: warrantyDurationUnit,
        warrantyDurationMonths: months,
        invoiceNumber: invoiceNumber.trim(),
        orderId: orderId.trim(),
        serialOrModel: serialOrModel.trim(),
        sellerName: sellerName.trim(),
        amountPaid: amountPaid.trim(),
        warrantySource,
        ...(explicitExpiryDate ? { expiryDate: explicitExpiryDate } : {}),
        ...(phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {}),
      };

      const res =
        tab === 'forwarded'
          ? await ingestForwardedBill(token, {
              ...commonOverrides,
              subject: subject.trim(),
              from: sender.trim(),
              text: pastedText.trim(),
              dataUrl: fileMeta?.dataUrl || '',
              fileName: fileMeta?.name || '',
            })
          : await extractBillWarranty(token, {
              ...commonOverrides,
              mode: tab === 'upload' ? 'upload' : 'paste',
              sourceType: tab === 'upload' ? 'upload' : pasteSourceType,
              dataUrl: tab === 'upload' ? fileMeta?.dataUrl || '' : '',
              fileName: tab === 'upload' ? fileMeta?.name || '' : '',
              ocrText: tab === 'upload' ? ocrText.trim() : '',
              text: tab === 'paste' ? pastedText.trim() : '',
              subject: subject.trim(),
              from: sender.trim(),
            });

      if (onImported) {
        await onImported(res);
      }
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to save extracted warranty.');
      setSaving(false);
    }
  };

  const handleCopyAlias = async () => {
    const alias =
      forwardingInfo?.personalAlias ||
      forwardingInfo?.sharedAlias ||
      'bills@warranzy.app';
    try {
      await navigator.clipboard.writeText(alias);
      setCopiedAlias(true);
      setTimeout(() => setCopiedAlias(false), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-bill-title"
    >
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <h3 id="import-bill-title">Import &amp; Extract Warranty Bill</h3>
            <p className="modal-subtitle">
              Upload a PDF/image receipt, paste order text, or forward an email bill.
            </p>
          </div>
          <button
            type="button"
            className="btn-icon-action"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>

        <div className="import-tabs" role="tablist" aria-label="Import source">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`import-tab ${tab === t.id ? 'import-tab--active' : ''}`}
                onClick={() => {
                  setTab(t.id);
                  setError('');
                  setAnalysis(null);
                }}
              >
                <Icon size={14} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {tab === 'forwarded' && (
          <div className="forward-alias-box">
            <div>
              <span className="field-label">Dedicated Forwarding Alias</span>
              <code className="forward-alias-code">
                {forwardingInfo?.personalAlias || 'bills@warranzy.app'}
              </code>
              <p className="forward-alias-hint">
                Forward e-invoices from any app/store here, or test by pasting forwarded email content below.
              </p>
            </div>
            <button
              type="button"
              className="btn-inline-edit"
              onClick={handleCopyAlias}
            >
              {copiedAlias ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedAlias ? 'Copied' : 'Copy Alias'}</span>
            </button>
          </div>
        )}

        <div className="modal-form">
          {tab === 'upload' && (
            <>
              <label
                className={`upload-dropzone ${
                  dragActive ? 'upload-dropzone--active' : ''
                }`}
                htmlFor="bill-extract-file"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleDrop}
              >
                <FileText size={16} />
                <span>
                  {fileMeta
                    ? `${fileMeta.name} (${fileMeta.type})`
                    : 'Drag & drop or choose PDF / Receipt Image (PNG, JPG, WEBP · max 3 MB)'}
                </span>
                <input
                  id="bill-extract-file"
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handleFilePick}
                  hidden
                />
              </label>

              <div className="field-group">
                <label htmlFor="bill-ocr-text" className="field-label">
                  Optional OCR / Additional Text (helpful for photo-only bills)
                </label>
                <textarea
                  id="bill-ocr-text"
                  rows="3"
                  className="textarea-input"
                  value={ocrText}
                  onChange={(e) => setOcrText(e.target.value)}
                  placeholder="Paste any warranty line from a photo receipt if the image has no embedded text..."
                />
              </div>
            </>
          )}

          {(tab === 'paste' || tab === 'forwarded') && (
            <>
              <div className="modal-grid-2">
                <div className="field-group">
                  <label htmlFor="bill-subject" className="field-label">
                    Email Subject / Title (optional)
                  </label>
                  <div className="input-shell">
                    <input
                      id="bill-subject"
                      type="text"
                      className="text-input"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="Tax Invoice - Apple MacBook Air"
                    />
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="bill-sender" className="field-label">
                    Store / Sender (optional)
                  </label>
                  <div className="input-shell">
                    <input
                      id="bill-sender"
                      type="text"
                      className="text-input"
                      value={sender}
                      onChange={(e) => setSender(e.target.value)}
                      placeholder="orders@amazon.in"
                    />
                  </div>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="bill-raw-text" className="field-label">
                  {tab === 'forwarded'
                    ? 'Forwarded Email Body / Invoice Content'
                    : 'Pasted Receipt or Invoice Text'}
                </label>
                <textarea
                  id="bill-raw-text"
                  rows="4"
                  className="textarea-input"
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder="Paste receipt text including product name, purchase date, invoice/order ID, and warranty period..."
                />
              </div>

              {tab === 'paste' && (
                <div className="modal-grid-2">
                  <div className="field-group">
                    <label htmlFor="paste-source-type" className="field-label">
                      Bill Source Type
                    </label>
                    <div className="input-shell">
                      <select
                        id="paste-source-type"
                        className="select-input"
                        value={pasteSourceType}
                        onChange={(e) => setPasteSourceType(e.target.value)}
                      >
                        <option value="paste">Pasted Text</option>
                        <option value="app_bill">App / Store Receipt (app_bill)</option>
                      </select>
                    </div>
                  </div>
                  <div className="field-group">
                    <label htmlFor="paste-phone-hint" className="field-label">
                      Linked Phone (optional)
                    </label>
                    <div className="input-shell">
                      <input
                        id="paste-phone-hint"
                        type="tel"
                        className="text-input"
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="+91 7892985428"
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          <div className="import-analyze-row">
            <button
              type="button"
              className="btn-gmail-scan"
              onClick={handleAnalyze}
              disabled={analyzing || saving}
            >
              {analyzing ? (
                <>
                  <Loader2 className="spin" size={14} />
                  <span>Analyzing Warranty Terms...</span>
                </>
              ) : (
                <>
                  <Sparkles size={14} />
                  <span>Extract Warranty Details</span>
                </>
              )}
            </button>
          </div>

          {analysis && (
            <form
              className="extracted-review-box"
              onSubmit={handleConfirmSave}
              noValidate
            >
              <div
                className={`warranty-verdict-banner ${
                  analysis.warrantyFound
                    ? 'warranty-verdict-banner--ok'
                    : 'warranty-verdict-banner--warn'
                }`}
              >
                {analysis.warrantyFound ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <AlertTriangle size={16} />
                )}
                <span>
                  {analysis.warrantyFound
                    ? analysis.warrantySource === 'online_lookup'
                      ? `${analysis.aiExtracted ? 'AI + Online' : 'Online'} lookup matched ${brand || 'Manufacturer'} · ${productName} (${warrantyDurationValue} ${warrantyDurationUnit === 'years' ? (Number(warrantyDurationValue) === 1 ? 'Year' : 'Years') : (Number(warrantyDurationValue) === 1 ? 'Month' : 'Months')}${analysis.lookupCached ? ' · cached' : ''})`
                      : `${analysis.aiExtracted ? 'AI verified warranty from text' : 'Warranty verified from invoice'} (${analysis.reason})`
                    : `No explicit or online warranty found (${analysis.reason}). Enter warranty duration below if this item includes coverage.`}
                  {!analysis.aiExtracted && analysis.aiReason && analysis.aiReason !== 'AI extractor unconfigured'
                    ? ` · AI fallback: ${analysis.aiReason}`
                    : ''}
                </span>
              </div>

              <div className="modal-grid-2">
                <div className="field-group">
                  <label htmlFor="imp-product" className="field-label">
                    Product Name
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-product"
                      type="text"
                      className="text-input"
                      value={productName}
                      onChange={(e) => setProductName(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="imp-brand" className="field-label">
                    Brand
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-brand"
                      type="text"
                      className="text-input"
                      value={brand}
                      onChange={(e) => setBrand(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-grid-3">
                <div className="field-group">
                  <label htmlFor="imp-category" className="field-label">
                    Category
                  </label>
                  <div className="input-shell">
                    <select
                      id="imp-category"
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
                  <label htmlFor="imp-purchase" className="field-label">
                    Purchase Date
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-purchase"
                      type="date"
                      className="text-input"
                      value={purchaseDate}
                      onChange={(e) => {
                        setExplicitExpiryDate('');
                        setPurchaseDate(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label htmlFor="imp-duration" className="field-label">
                    Warranty Duration
                  </label>
                  <div className="duration-row">
                    <div className="input-shell input-shell--grow">
                      <input
                        id="imp-duration"
                        type="number"
                        min="1"
                        max={warrantyDurationUnit === 'years' ? 10 : 120}
                        className="text-input"
                        value={warrantyDurationValue}
                        onChange={(e) => {
                          setExplicitExpiryDate('');
                          setWarrantyDurationValue(e.target.value);
                        }}
                      />
                    </div>
                    <div className="input-shell duration-unit-shell">
                      <select
                        aria-label="Imported duration unit"
                        className="select-input"
                        value={warrantyDurationUnit}
                        onChange={(e) => {
                          setExplicitExpiryDate('');
                          setWarrantyDurationUnit(e.target.value);
                        }}
                      >
                        <option value="months">Months</option>
                        <option value="years">Years</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              <div className="modal-grid-3">
                <div className="field-group">
                  <label htmlFor="imp-invoice" className="field-label">
                    Invoice No.
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-invoice"
                      type="text"
                      className="text-input"
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label htmlFor="imp-order" className="field-label">
                    Order ID
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-order"
                      type="text"
                      className="text-input"
                      value={orderId}
                      onChange={(e) => setOrderId(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label htmlFor="imp-serial" className="field-label">
                    Serial / Model
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-serial"
                      type="text"
                      className="text-input"
                      value={serialOrModel}
                      onChange={(e) => setSerialOrModel(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-grid-2">
                <div className="field-group">
                  <label htmlFor="imp-phone" className="field-label">
                    Linked Phone Number (optional)
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-phone"
                      type="tel"
                      className="text-input"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      placeholder="+91 7892985428"
                    />
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="imp-seller" className="field-label">
                    Seller / Store
                  </label>
                  <div className="input-shell">
                    <input
                      id="imp-seller"
                      type="text"
                      className="text-input"
                      value={sellerName}
                      onChange={(e) => setSellerName(e.target.value)}
                      placeholder="Amazon, Croma, Brand Store..."
                    />
                  </div>
                </div>
              </div>

              {computedExpiry && (
                <p className="location-success-note">
                  Computed Expiry: <strong>{formatDisplayDate(computedExpiry)}</strong>
                </p>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-inline-edit"
                  onClick={onClose}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-add-warranty"
                  disabled={saving}
                >
                  {saving && <Loader2 className="spin" size={14} />}
                  <span>
                    {saving ? 'Saving...' : 'Confirm & Save Warranty'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
