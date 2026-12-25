import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Mail,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { requestGmailSendToken } from '../utils/googleGsi';
import { formatDisplayDate, getStatusLabel } from '../utils/warranty';
import { prepareWarrantyClaim, sendWarrantyClaim } from './perBillApi';

const LOOKUP_SOURCE_LABELS = {
  brand_directory: 'Verified Directory',
  ai_lookup: 'AI Support Lookup',
  web_search: 'Web Lookup',
  manual_required: 'Enter Manually',
};

function getWarrantyOptionId(item) {
  return String(item?.id || item?._id || '');
}

/**
 * Per-warranty 2-step Claim Mail Sender modal:
 * Step 1: Select product (if needed) & describe defect/issue.
 * Step 2: Review auto-resolved brand support email, editable subject/body,
 *         confirm user's own `From:` email, and dispatch via Gmail (`gmail.send`),
 *         Brevo user-identity relay, or Gmail/mailto compose fallback.
 */
export function ClaimWarrantyModal({
  open,
  initialItem = null,
  warranties = [],
  userEmail = '',
  token,
  cachedGmailSendToken = '',
  onGmailSendToken,
  onClose,
  onClaimSent,
}) {
  const claimableWarranties = useMemo(() => {
    const activeFirst = [...warranties].sort((a, b) => {
      const aExpired = a.status === 'expired' ? 1 : 0;
      const bExpired = b.status === 'expired' ? 1 : 0;
      return aExpired - bExpired;
    });
    return activeFirst;
  }, [warranties]);

  const [selectedWarrantyId, setSelectedWarrantyId] = useState('');
  const [step, setStep] = useState(1);
  const [issueDescription, setIssueDescription] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [sendingMode, setSendingMode] = useState('');
  const [error, setError] = useState('');
  const [successNote, setSuccessNote] = useState('');

  // Prepared draft fields
  const [toEmail, setToEmail] = useState('');
  const [fromEmail, setFromEmail] = useState(userEmail);
  const [supportLookup, setSupportLookup] = useState(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [aiGenerated, setAiGenerated] = useState(false);

  const wasOpenRef = useRef(false);
  const initialItemId = getWarrantyOptionId(initialItem);
  const lastInitialIdRef = useRef('');

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      lastInitialIdRef.current = '';
      return;
    }

    const justOpened = !wasOpenRef.current;
    const cardTargetChanged = Boolean(
      initialItemId && initialItemId !== lastInitialIdRef.current
    );

    if (!justOpened && !cardTargetChanged) {
      if (claimableWarranties.length > 0) {
        setSelectedWarrantyId((prev) => prev || getWarrantyOptionId(claimableWarranties[0]));
      }
      return;
    }

    wasOpenRef.current = true;
    lastInitialIdRef.current = initialItemId;

    setStep(1);
    setIssueDescription('');
    setPreparing(false);
    setSendingMode('');
    setError('');
    setSuccessNote('');
    setToEmail('');
    setFromEmail(userEmail || '');
    setSupportLookup(null);
    setSubject('');
    setBody('');
    setAiGenerated(false);
    setSelectedWarrantyId(
      initialItemId || getWarrantyOptionId(claimableWarranties[0])
    );
  }, [open, initialItemId, claimableWarranties, userEmail]);

  if (!open) return null;

  const selectedWarranty =
    claimableWarranties.find(
      (w) => getWarrantyOptionId(w) === String(selectedWarrantyId)
    ) ||
    (initialItem &&
    getWarrantyOptionId(initialItem) === String(selectedWarrantyId)
      ? initialItem
      : null);
  const activeWarrantyId = getWarrantyOptionId(selectedWarranty);

  const handlePrepare = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessNote('');
    if (!activeWarrantyId) {
      setError('Select a warranty product first.');
      return;
    }
    if (issueDescription.trim().length < 5) {
      setError('Describe the defect or issue in at least 5 characters.');
      return;
    }

    setPreparing(true);
    try {
      const res = await prepareWarrantyClaim(token, {
        warrantyId: activeWarrantyId,
        issueDescription: issueDescription.trim(),
      });
      setToEmail(res.toEmail || '');
      setFromEmail(res.fromEmail || userEmail);
      setSupportLookup(res.supportLookup || null);
      setSubject(res.subject || '');
      setBody(res.body || '');
      setAiGenerated(Boolean(res.aiGenerated));
      setStep(2);
    } catch (err) {
      setError(err.message || 'Unable to prepare warranty claim email.');
    } finally {
      setPreparing(false);
    }
  };

  const handleSendViaGmail = async () => {
    if (!activeWarrantyId) return;
    setError('');
    setSuccessNote('');
    setSendingMode('gmail');
    try {
      let gmailAccessToken = cachedGmailSendToken;
      if (!gmailAccessToken) {
        gmailAccessToken = await requestGmailSendToken(fromEmail || userEmail);
        if (gmailAccessToken && onGmailSendToken) {
          onGmailSendToken(gmailAccessToken);
        }
      }

      const sendWithToken = async (tok) =>
        sendWarrantyClaim(token, {
          warrantyId: activeWarrantyId,
          toEmail: toEmail.trim(),
          subject: subject.trim(),
          body: body.trim(),
          issueDescription: issueDescription.trim(),
          gmailAccessToken: tok,
        });

      let res;
      try {
        res = await sendWithToken(gmailAccessToken);
      } catch (innerErr) {
        if (innerErr.code === 'GMAIL_SEND_SCOPE_REQUIRED') {
          const freshToken = await requestGmailSendToken(fromEmail || userEmail);
          if (freshToken && onGmailSendToken) {
            onGmailSendToken(freshToken);
          }
          res = await sendWithToken(freshToken);
        } else {
          throw innerErr;
        }
      }

      setSuccessNote(
        res.message || `Claim email sent directly from ${fromEmail || userEmail}.`
      );
      if (onClaimSent) await onClaimSent(res);
    } catch (err) {
      setError(
        err.message ||
          'Unable to send via Gmail. You can use Email Relay or Open in Gmail below.'
      );
    } finally {
      setSendingMode('');
    }
  };

  const handleSendViaRelay = async () => {
    if (!activeWarrantyId) return;
    setError('');
    setSuccessNote('');
    setSendingMode('relay');
    try {
      const res = await sendWarrantyClaim(token, {
        warrantyId: activeWarrantyId,
        toEmail: toEmail.trim(),
        subject: subject.trim(),
        body: body.trim(),
        issueDescription: issueDescription.trim(),
      });
      setSuccessNote(
        res.message || `Claim email sent from ${fromEmail || userEmail}.`
      );
      if (onClaimSent) await onClaimSent(res);
    } catch (err) {
      setError(
        err.message ||
          'Unable to send via mail relay. Click "Send via My Gmail" or "Open in Gmail".'
      );
    } finally {
      setSendingMode('');
    }
  };

  const gmailComposeUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(
    toEmail.trim()
  )}&su=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(
    body.trim()
  )}`;
  const mailtoUrl = `mailto:${encodeURIComponent(
    toEmail.trim()
  )}?subject=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(
    body.trim()
  )}`;

  const sourceLabel =
    LOOKUP_SOURCE_LABELS[supportLookup?.source] || 'Support Lookup';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="claim-modal-title"
    >
      <div className="modal-card modal-card--wide">
        <div className="modal-header">
          <div>
            <h2 id="claim-modal-title">Claim Warranty</h2>
            <p className="import-modal-sub">
              Draft and send an official warranty claim directly from your own
              email address.
            </p>
          </div>
          <button
            type="button"
            className="btn-icon-action"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-form">
          {!initialItem && claimableWarranties.length > 0 && (
            <div className="field-group">
              <label htmlFor="claim-product-select" className="field-label">
                Select Product
              </label>
              <div className="input-shell">
                <select
                  id="claim-product-select"
                  className="select-input"
                  value={String(selectedWarrantyId)}
                  onChange={(e) => {
                    setSelectedWarrantyId(String(e.target.value));
                    setStep(1);
                    setError('');
                    setSuccessNote('');
                    setToEmail('');
                    setSupportLookup(null);
                    setSubject('');
                    setBody('');
                  }}
                >
                  {claimableWarranties.map((w) => {
                    const optId = getWarrantyOptionId(w);
                    return (
                      <option key={optId} value={optId}>
                        {w.productName} ({w.brand}) ·{' '}
                        {getStatusLabel(w.status, w.daysRemaining)}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
          )}

          {selectedWarranty ? (
            <div className="claim-product-summary">
              <div>
                <div className="warranty-chip-row">
                  <span className="category-chip">{selectedWarranty.brand}</span>
                  <span
                    className={`w-status-badge w-status-badge--${selectedWarranty.status}`}
                  >
                    {getStatusLabel(
                      selectedWarranty.status,
                      selectedWarranty.daysRemaining
                    )}
                  </span>
                </div>
                <strong>{selectedWarranty.productName}</strong>
                <p className="claim-product-meta">
                  Purchased {formatDisplayDate(selectedWarranty.purchaseDate)} ·
                  Valid till{' '}
                  {formatDisplayDate(
                    selectedWarranty.computedExpiryDate ||
                      selectedWarranty.expiryDate
                  )}
                  {selectedWarranty.serialOrModel
                    ? ` · Serial #${selectedWarranty.serialOrModel}`
                    : ''}
                  {selectedWarranty.invoiceNumber
                    ? ` · Inv ${selectedWarranty.invoiceNumber}`
                    : ''}
                </p>
              </div>
            </div>
          ) : (
            <p className="field-error" role="alert">
              Add or scan a warranty item before filing a warranty claim.
            </p>
          )}

          {step === 1 && selectedWarranty && (
            <form onSubmit={handlePrepare} className="claim-step-form" noValidate>
              <div className="field-group">
                <label htmlFor="claim-issue-input" className="field-label">
                  What is wrong with your product?
                </label>
                <textarea
                  id="claim-issue-input"
                  rows="4"
                  className="textarea-input"
                  value={issueDescription}
                  onChange={(e) => setIssueDescription(e.target.value)}
                  placeholder="Describe what is wrong with your product (e.g., motor not turning on, display flickering, charging issue)..."
                  required
                />
              </div>

              <div className="claim-sender-preview">
                <Mail size={14} />
                <span>
                  Will send from your email: <strong>{userEmail}</strong>
                </span>
              </div>

              {error && (
                <p className="field-error" role="alert">
                  {error}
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
                  disabled={preparing}
                >
                  {preparing ? (
                    <>
                      <Loader2 className="spin" size={14} />
                      <span>Finding Support Email & Drafting...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles size={14} />
                      <span>Find Support Email & Draft Claim</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}

          {step === 2 && selectedWarranty && (
            <div className="claim-review-box">
              <div className="claim-identity-bar">
                <div className="claim-from-pill">
                  <ShieldCheck size={14} />
                  <span>
                    From: <strong>{fromEmail || userEmail}</strong>
                  </span>
                </div>
                <span className="category-chip">
                  {aiGenerated ? 'AI Drafted' : 'Structured Draft'}
                </span>
              </div>

              <div className="field-group">
                <div className="claim-label-row">
                  <label htmlFor="claim-to-email" className="field-label">
                    To (Brand Warranty Support Email)
                  </label>
                  <span
                    className={`claim-source-badge claim-source-badge--${
                      supportLookup?.source || 'manual_required'
                    }`}
                  >
                    {sourceLabel}
                  </span>
                </div>
                <div className="input-shell">
                  <input
                    id="claim-to-email"
                    type="email"
                    className="text-input"
                    value={toEmail}
                    onChange={(e) => setToEmail(e.target.value)}
                    placeholder="Enter brand warranty support email (e.g. customercare@brand.com)"
                    required
                  />
                </div>
                {supportLookup?.supportPhoneOptional && (
                  <span className="claim-helpline-note">
                    Optional toll-free helpline: {supportLookup.supportPhoneOptional}
                  </span>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="claim-subject" className="field-label">
                  Subject
                </label>
                <div className="input-shell">
                  <input
                    id="claim-subject"
                    type="text"
                    className="text-input"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="claim-body" className="field-label">
                  Email Body
                </label>
                <textarea
                  id="claim-body"
                  rows="9"
                  className="textarea-input"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  required
                />
              </div>

              {error && (
                <div className="warranty-verdict-banner warranty-verdict-banner--warn">
                  <AlertTriangle size={15} />
                  <span>{error}</span>
                </div>
              )}

              {successNote && (
                <div className="warranty-verdict-banner warranty-verdict-banner--ok">
                  <CheckCircle2 size={15} />
                  <span>{successNote}</span>
                </div>
              )}

              <div className="claim-send-actions">
                <button
                  type="button"
                  className="btn-inline-edit"
                  onClick={() => {
                    setStep(1);
                    setError('');
                  }}
                >
                  Edit Issue
                </button>

                <button
                  type="button"
                  className="btn-add-warranty"
                  onClick={handleSendViaGmail}
                  disabled={Boolean(sendingMode) || !toEmail.trim()}
                >
                  {sendingMode === 'gmail' ? (
                    <>
                      <Loader2 className="spin" size={14} />
                      <span>Sending via Gmail...</span>
                    </>
                  ) : (
                    <>
                      <Send size={14} />
                      <span>Send Claim Email</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  className="btn-alerts"
                  onClick={handleSendViaRelay}
                  disabled={Boolean(sendingMode) || !toEmail.trim()}
                  title={`Attempt direct SMTP relay from ${fromEmail || userEmail}`}
                >
                  {sendingMode === 'relay' ? (
                    <>
                      <Loader2 className="spin" size={14} />
                      <span>Relaying...</span>
                    </>
                  ) : (
                    <>
                      <Mail size={14} />
                      <span>Send via Relay</span>
                    </>
                  )}
                </button>
              </div>

              <div className="claim-external-links">
                <span>Prefer opening your mail client?</span>
                <a
                  href={gmailComposeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="login-inline-link"
                >
                  <ExternalLink size={12} />
                  <span>Open in Gmail</span>
                </a>
                <a href={mailtoUrl} className="login-inline-link">
                  <Mail size={12} />
                  <span>Default Mail App</span>
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
