import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FileSearch,
  Filter,
  Loader2,
  Mail,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ExtractedBillCard } from './components/ExtractedBillCard';
import { ManualEmailModal } from './components/ManualEmailModal';
import {
  extractFromManualEmail,
  fetchWarrantyQuery,
  runSampleInboxScan,
  scanGmailForWarrantyBills,
} from './services/fetchBillsApi';
import { requestGmailReadonlyToken } from './utils/googleGmailAuth';

export default function App() {
  const [daysBack, setDaysBack] = useState('365');
  const [queryText, setQueryText] = useState('');
  const [accessToken, setAccessToken] = useState('');

  const [scanResult, setScanResult] = useState(null);
  const [loadingSource, setLoadingSource] = useState(''); // '' | 'gmail' | 'sample'
  const [error, setError] = useState('');
  const [showFiltered, setShowFiltered] = useState(false);
  const [manualModalOpen, setManualModalOpen] = useState(false);

  useEffect(() => {
    fetchWarrantyQuery(daysBack)
      .then((res) => setQueryText(res.query))
      .catch(() => {});
  }, [daysBack]);

  const handleScanGmail = async () => {
    setError('');
    setLoadingSource('gmail');
    try {
      const token = accessToken || (await requestGmailReadonlyToken());
      setAccessToken(token);
      const data = await scanGmailForWarrantyBills({
        accessToken: token,
        daysBack: daysBack ? Number(daysBack) : undefined,
        maxResults: 20,
      });
      setScanResult(data);
    } catch (err) {
      if (err.message?.toLowerCase().includes('invalid credentials')) {
        setAccessToken('');
      }
      setError(err.message || 'Unable to scan Gmail.');
    } finally {
      setLoadingSource('');
    }
  };

  const handleRunSample = async () => {
    setError('');
    setLoadingSource('sample');
    try {
      const data = await runSampleInboxScan();
      setScanResult(data);
    } catch (err) {
      setError(err.message || 'Sample extraction failed.');
    } finally {
      setLoadingSource('');
    }
  };

  const handleManualExtract = async (email) => {
    const data = await extractFromManualEmail(email);
    setScanResult(data);
  };

  const summary = scanResult?.summary || {
    total: 0,
    active: 0,
    expiringSoon: 0,
    expired: 0,
  };

  return (
    <div className="fb-viewport">
      <div className="ambient-canvas" aria-hidden="true">
        <div className="ambient-grid" />
      </div>

      <main className="fb-shell">
        <header className="fb-header">
          <div className="fb-brand">
            <span className="brand-mark">
              <ShieldCheck size={18} />
            </span>
            <div>
              <div className="brand-row">
                <span className="brand-name">Warranzy</span>
                <span className="brand-tag">Fetch Bills</span>
              </div>
              <p className="fb-subtitle">
                Targeted Gmail warranty scanner &amp; structured field extractor
              </p>
            </div>
          </div>

          <div className="fb-controls">
            <select
              aria-label="Gmail lookback range"
              className="select-pill"
              value={daysBack}
              onChange={(e) => setDaysBack(e.target.value)}
            >
              <option value="90">Last 90 days</option>
              <option value="365">Last 12 months</option>
              <option value="1095">Last 3 years</option>
              <option value="">All mail</option>
            </select>

            <button
              type="button"
              className="btn-primary"
              onClick={handleScanGmail}
              disabled={Boolean(loadingSource)}
            >
              {loadingSource === 'gmail' ? (
                <>
                  <Loader2 className="spin" size={15} />
                  <span>Scanning Gmail...</span>
                </>
              ) : (
                <>
                  <Mail size={15} />
                  <span>
                    {accessToken ? 'Rescan Gmail' : 'Connect & Scan Gmail'}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              className="btn-secondary"
              onClick={handleRunSample}
              disabled={Boolean(loadingSource)}
            >
              {loadingSource === 'sample' ? (
                <>
                  <Loader2 className="spin" size={15} />
                  <span>Running...</span>
                </>
              ) : (
                <>
                  <Sparkles size={15} />
                  <span>Test Sample Inbox</span>
                </>
              )}
            </button>

            <button
              type="button"
              className="btn-secondary"
              onClick={() => setManualModalOpen(true)}
            >
              <FileSearch size={15} />
              <span>Paste Email</span>
            </button>
          </div>
        </header>

        {queryText && (
          <div className="query-bar">
            <span className="query-label">Targeted Gmail Query:</span>
            <code className="query-code">{queryText}</code>
          </div>
        )}

        {error && (
          <div className="error-banner" role="alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        )}

        {scanResult ? (
          <>
            {summary.expiringSoon > 0 && (
              <div className="alert-banner" role="status">
                <AlertTriangle size={17} />
                <span>
                  <strong>
                    {summary.expiringSoon} extracted warrant
                    {summary.expiringSoon === 1 ? 'y' : 'ies'} expiring within 30
                    days.
                  </strong>{' '}
                  Ready for Warranzy expiry reminders.
                </span>
              </div>
            )}

            <section className="kpi-grid">
              <div className="kpi-card">
                <span>Warranty Bills Found</span>
                <strong>{scanResult.matchedCount}</strong>
              </div>
              <div className="kpi-card kpi-card--active">
                <span>Active</span>
                <strong>{summary.active}</strong>
              </div>
              <div className="kpi-card kpi-card--soon">
                <span>Expiring Soon (&le;30d)</span>
                <strong>{summary.expiringSoon}</strong>
              </div>
              <div className="kpi-card kpi-card--expired">
                <span>Expired</span>
                <strong>{summary.expired}</strong>
              </div>
              <button
                type="button"
                className="kpi-card kpi-card--filtered"
                onClick={() => setShowFiltered((prev) => !prev)}
              >
                <span>
                  <Filter size={13} /> Noise Filtered Out
                </span>
                <strong>
                  {scanResult.filteredOutCount}{' '}
                  {showFiltered ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </strong>
              </button>
            </section>

            {showFiltered && scanResult.filteredOut?.length > 0 && (
              <section className="filtered-panel" aria-label="Filtered non-warranty emails">
                <h3>Excluded Non-Warranty Emails ({scanResult.filteredOutCount})</h3>
                <ul>
                  {scanResult.filteredOut.map((item, idx) => (
                    <li key={item.id || idx}>
                      <strong>{item.subject}</strong>
                      <span>{item.reason}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {scanResult.warranties.length === 0 ? (
              <div className="empty-card">
                <p>
                  Scanned {scanResult.totalScanned} email(s), but none contained
                  explicit product warranty coverage.
                </p>
              </div>
            ) : (
              <section className="bills-grid" aria-label="Extracted warranty bills">
                {scanResult.warranties.map((item) => (
                  <ExtractedBillCard key={item.id} item={item} />
                ))}
              </section>
            )}
          </>
        ) : (
          <div className="empty-card">
            <Mail size={34} className="empty-icon" />
            <h2>Ready to scan for warranty invoices</h2>
            <p>
              Connect Gmail with read-only access to fetch only product bills
              containing warranty terms—or click <strong>Test Sample Inbox</strong>{' '}
              to see newsletters, food orders, tickets, and trading notes
              filtered out live.
            </p>
          </div>
        )}
      </main>

      <ManualEmailModal
        open={manualModalOpen}
        onClose={() => setManualModalOpen(false)}
        onExtract={handleManualExtract}
      />
    </div>
  );
}
