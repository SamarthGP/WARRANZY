import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  LocateFixed,
  LogOut,
  Mail,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  createWarranty,
  deleteWarranty,
  updateWarranty,
} from '../../per-bill-action/perBillApi';
import { ClaimWarrantyModal } from '../../per-bill-action/ClaimWarrantyModal';
import { ReceiptPreviewModal } from '../../per-bill-action/ReceiptPreviewModal';
import { WarrantyCard } from '../../per-bill-action/WarrantyCard';
import { WarrantyFormModal } from '../../per-bill-action/WarrantyFormModal';
import { fetchCurrentProfile, saveUserLocation } from '../../services/authApi';
import {
  detectBrowserLocation,
  formatLocationSummary,
} from '../../services/locationService';
import {
  fetchForwardingInfo,
  fetchGmailScanStatus,
  fetchPhoneWarrantyBills,
  fetchWarranties,
  seedDemoWarranties,
  triggerGmailScan,
} from '../../services/warrantyApi';
import { requestGmailReadonlyToken } from '../../utils/googleGsi';
import {
  evaluateWarrantyStatusClient,
  getStatusLabel,
  WARRANTY_CATEGORIES,
} from '../../utils/warranty';
import { ImportBillModal } from './ImportBillModal';
import { ProfileLocationModal } from './ProfileLocationModal';
import { ReminderModal } from './ReminderModal';
import { WarranzyAssistantWidget } from './WarranzyAssistantWidget';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'expiring_soon', label: 'Expiring Soon' },
  { id: 'expired', label: 'Expired' },
];

const SOURCE_FILTERS = [
  { id: 'all', label: 'All Sources' },
  { id: 'gmail', label: 'Gmail' },
  { id: 'forwarded', label: 'Forwarded' },
  { id: 'uploaded_pasted', label: 'Uploaded / Pasted' },
  { id: 'merchant_api', label: 'Partner / App Bill' },
  { id: 'manual', label: 'Manual' },
];

const SORT_OPTIONS = [
  { id: 'expiry_asc', label: 'Sort: Expiring Soonest' },
  { id: 'expiry_desc', label: 'Sort: Longest Coverage' },
  { id: 'newest', label: 'Sort: Recently Added' },
  { id: 'name_asc', label: 'Sort: Name (A–Z)' },
];

/**
 * Core Warranzy Dashboard: summary counts, expiry reminder alerts,
 * category/status search & filters, warranty cards, and receipt preview.
 */
export function WarranzyDashboard({ session, onUserUpdated, onSignOut }) {
  const { token, user } = session;

  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    active: 0,
    expiringSoon: 0,
    expired: 0,
  });
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [scanState, setScanState] = useState(
    session.initialScan || { status: 'idle' }
  );
  const [gmailBusy, setGmailBusy] = useState(false);
  const [gmailError, setGmailError] = useState('');
  const [showSkipped, setShowSkipped] = useState(false);
  const gmailTokenRef = useRef('');
  const gmailSendTokenRef = useRef('');

  const [phoneFetchBusy, setPhoneFetchBusy] = useState(false);
  const [phoneFetchError, setPhoneFetchError] = useState('');
  const [phoneFetchResult, setPhoneFetchResult] = useState(null);
  const [showPhoneSkipped, setShowPhoneSkipped] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState('expiry_asc');
  const [showSyncPanels, setShowSyncPanels] = useState(false);

  const [showAlertsPanel, setShowAlertsPanel] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [forwardingAlias, setForwardingAlias] = useState('bills@warranzy.app');
  const [copiedAlias, setCopiedAlias] = useState(false);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [locationOnboardingDismissed, setLocationOnboardingDismissed] =
    useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [previewItem, setPreviewItem] = useState(null);
  const [claimModalOpen, setClaimModalOpen] = useState(false);
  const [claimingItem, setClaimingItem] = useState(null);
  const [reminderCenterOpen, setReminderCenterOpen] = useState(false);
  const [reminderInitialTab, setReminderInitialTab] = useState('schedule');
  const [alertWindowFilter, setAlertWindowFilter] = useState('all'); // all | 1d | 7d | 30d | expired
  const [demoBusy, setDemoBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [importNotice, setImportNotice] = useState('');

  const applyLocalWarrantyEval = useCallback((rawList = []) => {
    const nextItems = rawList.map((item) => {
      const live = evaluateWarrantyStatusClient(
        item.computedExpiryDate || item.expiryDate
      );
      if (!live) return item;
      return {
        ...item,
        status: live.status,
        daysRemaining: live.daysRemaining,
      };
    });
    const nextSummary = {
      total: nextItems.length,
      active: nextItems.filter((i) => i.status === 'active').length,
      expiringSoon: nextItems.filter((i) => i.status === 'expiring_soon').length,
      expired: nextItems.filter((i) => i.status === 'expired').length,
    };
    const nextAlerts = nextItems
      .filter((i) => i.status !== 'active')
      .sort((a, b) => a.daysRemaining - b.daysRemaining);
    setItems(nextItems);
    setSummary(nextSummary);
    setAlerts(nextAlerts);
  }, []);

  const refreshWarranties = useCallback(async () => {
    setLoadError('');
    try {
      const data = await fetchWarranties(token);
      applyLocalWarrantyEval(data.items || []);
    } catch (err) {
      if (err.status === 401) {
        onSignOut();
        return;
      }
      setLoadError(err.message || 'Unable to load warranties.');
    } finally {
      setLoading(false);
    }
  }, [applyLocalWarrantyEval, onSignOut, token]);

  useEffect(() => {
    refreshWarranties();
    fetchGmailScanStatus(token)
      .then((res) => {
        if (res?.scan) setScanState(res.scan);
      })
      .catch(() => {});
    fetchCurrentProfile(token)
      .then((res) => {
        if (res?.user && onUserUpdated) {
          onUserUpdated(res.user);
        }
      })
      .catch(() => {});
    fetchForwardingInfo(token)
      .then((res) => {
        if (res?.personalAlias) setForwardingAlias(res.personalAlias);
      })
      .catch(() => {});
  }, [onUserUpdated, refreshWarranties, token]);

  useEffect(() => {
    if (scanState?.status !== 'scanning') return undefined;
    const timer = setInterval(async () => {
      try {
        const res = await fetchGmailScanStatus(token);
        if (res?.scan) {
          setScanState(res.scan);
          if (res.scan.status !== 'scanning') {
            refreshWarranties();
          }
        }
      } catch {
        // Keep polling gracefully on transient error
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [refreshWarranties, scanState?.status, token]);

  const handleConnectAndScanGmail = async () => {
    setGmailError('');
    setGmailBusy(true);
    try {
      const gmailAccessToken = await requestGmailReadonlyToken(user?.email);
      gmailTokenRef.current = gmailAccessToken || '';
      const res = await triggerGmailScan(token, {
        gmailAccessToken,
        daysBack: 365,
      });
      if (res?.scan) {
        setScanState(res.scan);
      }
      if (Array.isArray(res?.items)) {
        applyLocalWarrantyEval(res.items);
      } else {
        await refreshWarranties();
      }
    } catch (err) {
      if (err.scan) {
        setScanState(err.scan);
      }
      setGmailError(err.message || 'Unable to connect Gmail for warranty scan.');
    } finally {
      setGmailBusy(false);
    }
  };

  const handleFetchPhoneBills = async () => {
    setPhoneFetchError('');
    setPhoneFetchBusy(true);
    try {
      const res = await fetchPhoneWarrantyBills(token, {
        ...(gmailTokenRef.current ? { gmailAccessToken: gmailTokenRef.current } : {}),
        daysBack: 365,
      });
      setPhoneFetchResult(res);
      if (Array.isArray(res?.items)) {
        applyLocalWarrantyEval(res.items);
      } else {
        await refreshWarranties();
      }
    } catch (err) {
      setPhoneFetchError(
        err.message || 'Unable to fetch phone-linked warranty bills.'
      );
    } finally {
      setPhoneFetchBusy(false);
    }
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    categoryFilter !== 'All' ||
    sourceFilter !== 'all' ||
    statusFilter !== 'all' ||
    sortBy !== 'expiry_asc';

  const handleResetFilters = () => {
    setSearchQuery('');
    setCategoryFilter('All');
    setSourceFilter('all');
    setStatusFilter('all');
    setSortBy('expiry_asc');
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = items.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (categoryFilter !== 'All' && item.category !== categoryFilter) {
        return false;
      }
      const itemSource =
        item.sourceType || (item.sourceEmailId ? 'gmail' : 'manual');
      if (sourceFilter !== 'all') {
        if (sourceFilter === 'uploaded_pasted') {
          if (itemSource !== 'upload' && itemSource !== 'paste') return false;
        } else if (sourceFilter === 'merchant_api') {
          if (itemSource !== 'merchant_api' && itemSource !== 'app_bill') {
            return false;
          }
        } else if (itemSource !== sourceFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        item.productName.toLowerCase().includes(q) ||
        item.brand.toLowerCase().includes(q) ||
        (item.phoneNumber && item.phoneNumber.toLowerCase().includes(q)) ||
        (item.serialNumber && item.serialNumber.toLowerCase().includes(q)) ||
        (item.serialOrModel && item.serialOrModel.toLowerCase().includes(q)) ||
        (item.invoiceNumber && item.invoiceNumber.toLowerCase().includes(q)) ||
        (item.orderId && item.orderId.toLowerCase().includes(q))
      );
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'expiry_desc') {
        return String(b.computedExpiryDate || b.expiryDate || '').localeCompare(
          String(a.computedExpiryDate || a.expiryDate || '')
        );
      }
      if (sortBy === 'newest') {
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      }
      if (sortBy === 'name_asc') {
        return String(a.productName || '').localeCompare(String(b.productName || ''));
      }
      return String(a.computedExpiryDate || a.expiryDate || '').localeCompare(
        String(b.computedExpiryDate || b.expiryDate || '')
      );
    });
  }, [categoryFilter, items, searchQuery, sortBy, sourceFilter, statusFilter]);

  const handleSaveWarranty = async (payload, existingId) => {
    setLoadError('');
    if (existingId) {
      await updateWarranty(token, existingId, payload);
    } else {
      await createWarranty(token, payload);
    }
    await refreshWarranties();
  };

  const handleDelete = async (id) => {
    setLoadError('');
    setDeletingId(id);
    try {
      await deleteWarranty(token, id);
      setConfirmDeleteId('');
      await refreshWarranties();
    } catch (err) {
      setLoadError(err.message || 'Unable to delete warranty item.');
    } finally {
      setDeletingId('');
    }
  };

  const handleToggleAutoRemind = async (item) => {
    setLoadError('');
    try {
      await updateWarranty(token, item.id, {
        productName: item.productName,
        category: item.category,
        brand: item.brand,
        purchaseDate: item.purchaseDate,
        durationValue: item.durationValue,
        durationUnit: item.durationUnit,
        serialNumber: item.serialNumber || '',
        phoneNumber: item.phoneNumber || '',
        sourceType: item.sourceType || 'manual',
        autoRemind: !(item.autoRemind !== false),
        notes: item.notes || '',
      });
      await refreshWarranties();
    } catch (err) {
      setLoadError(err.message || 'Unable to update item reminder setting.');
    }
  };

  const handleLoadDemoWarranties = async () => {
    setLoadError('');
    setDemoBusy(true);
    try {
      const res = await seedDemoWarranties(token);
      if (Array.isArray(res?.items)) {
        applyLocalWarrantyEval(res.items);
      } else {
        await refreshWarranties();
      }
    } catch (err) {
      setLoadError(err.message || 'Unable to load sample warranties.');
    } finally {
      setDemoBusy(false);
    }
  };

  const filteredAlerts = useMemo(() => {
    return alerts.filter((alert) => {
      if (alertWindowFilter === 'all') return true;
      if (alertWindowFilter === 'expired') {
        return alert.status === 'expired' || alert.daysRemaining < 0;
      }
      if (alertWindowFilter === '1d') {
        return alert.daysRemaining >= 0 && alert.daysRemaining <= 1;
      }
      if (alertWindowFilter === '7d') {
        return alert.daysRemaining >= 0 && alert.daysRemaining <= 7;
      }
      if (alertWindowFilter === '30d') {
        return alert.daysRemaining >= 0 && alert.daysRemaining <= 30;
      }
      return true;
    });
  }, [alertWindowFilter, alerts]);

  const locationSummary = formatLocationSummary(user?.location);
  const hasSavedLocation = Boolean(
    user?.location?.city || user?.location?.state || user?.location?.postcode
  );

  const handleQuickDetectLocation = async () => {
    setLocationError('');
    setLocationBusy(true);
    try {
      const detected = await detectBrowserLocation();
      if (!detected.city && !detected.state && !detected.postcode) {
        setLocationError(
          'Coordinates detected, but address fields were empty. Enter your city, state, and postcode manually.'
        );
        setLocationModalOpen(true);
        return;
      }
      const res = await saveUserLocation(token, detected);
      if (res?.user && onUserUpdated) {
        onUserUpdated(res.user);
      }
    } catch (err) {
      setLocationError(
        err.message ||
          'Unable to detect location. Click "Enter Manually" to fill your city, state, and postcode.'
      );
    } finally {
      setLocationBusy(false);
    }
  };

  const displayName =
    [user?.fname, user?.lname].filter(Boolean).join(' ') || user?.email || 'Member';

  return (
    <div className="dashboard-shell">
      <header className="dash-topbar">
        <div className="dash-brand">
          <span className="brand-mark">
            <ShieldCheck size={18} />
          </span>
          <div>
            <div className="dash-brand-row">
              <span className="brand-name">Warranzy</span>
              <span className="brand-tag">Bill &amp; Warranty Vault</span>
            </div>
            <p className="dash-user-line">
              Signed in as <strong>{displayName}</strong> ({user?.email})
              {locationSummary ? ` · ${locationSummary}` : ''}
            </p>
          </div>
        </div>

        <div className="dash-actions">
          <button
            type="button"
            className={`btn-location-pill ${
              hasSavedLocation ? 'btn-location-pill--saved' : ''
            }`}
            onClick={() => setLocationModalOpen(true)}
            title="Profile & Location Settings"
          >
            <MapPin size={14} />
            <span>{locationSummary || 'Set Location'}</span>
          </button>

          <div className="alerts-anchor">
            <button
              type="button"
              className={`btn-alerts ${alerts.length > 0 ? 'btn-alerts--active' : ''}`}
              onClick={() => setShowAlertsPanel((prev) => !prev)}
            >
              <Bell size={15} />
              <span>Reminders</span>
              {alerts.length > 0 && (
                <span className="alerts-count">{alerts.length}</span>
              )}
            </button>

            {showAlertsPanel && (
              <div className="alerts-popover" role="region" aria-label="Expiry reminders">
                <div className="alerts-popover__head">
                  <strong>Expiry Reminders</strong>
                  <div className="alerts-item-actions">
                    <button
                      type="button"
                      className="login-inline-link"
                      onClick={() => {
                        setReminderInitialTab('schedule');
                        setReminderCenterOpen(true);
                        setShowAlertsPanel(false);
                      }}
                    >
                      Schedule &amp; History
                    </button>
                    <button
                      type="button"
                      className="login-inline-link"
                      onClick={() => setShowAlertsPanel(false)}
                    >
                      Close
                    </button>
                  </div>
                </div>

                {alerts.length === 0 ? (
                  <p className="alerts-empty">
                    No expiring or expired warranties right now.
                  </p>
                ) : (
                  <>
                    <div className="alerts-window-pills">
                      {[
                        { id: 'all', label: `All (${alerts.length})` },
                        {
                          id: '1d',
                          label: `<= 1d (${
                            alerts.filter(
                              (a) => a.daysRemaining >= 0 && a.daysRemaining <= 1
                            ).length
                          })`,
                        },
                        {
                          id: '7d',
                          label: `<= 7d (${
                            alerts.filter(
                              (a) => a.daysRemaining >= 0 && a.daysRemaining <= 7
                            ).length
                          })`,
                        },
                        {
                          id: '30d',
                          label: `<= 30d (${
                            alerts.filter(
                              (a) => a.daysRemaining >= 0 && a.daysRemaining <= 30
                            ).length
                          })`,
                        },
                        {
                          id: 'expired',
                          label: `Expired (${
                            alerts.filter(
                              (a) => a.status === 'expired' || a.daysRemaining < 0
                            ).length
                          })`,
                        },
                      ].map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          className={`alerts-window-pill ${
                            alertWindowFilter === w.id
                              ? 'alerts-window-pill--active'
                              : ''
                          }`}
                          onClick={() => setAlertWindowFilter(w.id)}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>

                    {filteredAlerts.length === 0 ? (
                      <p className="alerts-empty">
                        No warranties match this expiry window.
                      </p>
                    ) : (
                      <ul className="alerts-list">
                        {filteredAlerts.map((alert) => (
                          <li key={alert.id} className="alerts-list__item">
                            <div>
                              <strong>{alert.productName}</strong>
                              <span>
                                {alert.brand} ·{' '}
                                {getStatusLabel(alert.status, alert.daysRemaining)}
                              </span>
                            </div>
                            <div className="alerts-item-actions">
                              <button
                                type="button"
                                className="btn-inline-edit"
                                onClick={() => {
                                  setStatusFilter(alert.status);
                                  setShowAlertsPanel(false);
                                }}
                              >
                                View
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}

                <div className="alerts-popover__footer">
                  <button
                    type="button"
                    className="btn-inline-edit"
                    onClick={() => {
                      setReminderInitialTab('schedule');
                      setReminderCenterOpen(true);
                      setShowAlertsPanel(false);
                    }}
                  >
                    Scheduled Dates
                  </button>
                  <button
                    type="button"
                    className="btn-inline-edit"
                    onClick={() => {
                      setReminderInitialTab('history');
                      setReminderCenterOpen(true);
                      setShowAlertsPanel(false);
                    }}
                  >
                    Delivery History
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn-alerts"
            onClick={() => {
              setClaimingItem(null);
              setClaimModalOpen(true);
            }}
            disabled={items.length === 0}
            title="Draft and send a warranty claim email from your own email"
          >
            <ShieldAlert size={15} />
            <span>Claim Warranty</span>
          </button>

          <button
            type="button"
            className="btn-alerts"
            onClick={() => setImportModalOpen(true)}
            title="Upload PDF/Image bill, paste text, or forward email"
          >
            <Upload size={15} />
            <span>Import Bill</span>
          </button>

          <button
            type="button"
            className="btn-add-warranty"
            onClick={() => {
              setEditingItem(null);
              setModalOpen(true);
            }}
          >
            <Plus size={16} />
            <span>Add Warranty</span>
          </button>

          <button type="button" className="btn-inline-edit" onClick={onSignOut}>
            <LogOut size={14} />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Profile Location Onboarding Banner */}
      {!hasSavedLocation && !locationOnboardingDismissed && (
        <section
          className="location-onboarding-banner"
          aria-label="Location setup onboarding"
        >
          <div className="location-onboarding-banner__info">
            <div className="location-onboarding-banner__title">
              <MapPin size={16} />
              <strong>Complete your profile location</strong>
            </div>
            <p className="location-onboarding-banner__sub">
              Detect your city, state, and postcode automatically for regional
              warranty support, or enter them manually.
            </p>
            {locationError && (
              <p className="field-error" role="alert">
                {locationError}
              </p>
            )}
          </div>

          <div className="location-onboarding-banner__actions">
            <button
              type="button"
              className="btn-detect-location"
              onClick={handleQuickDetectLocation}
              disabled={locationBusy}
            >
              {locationBusy ? (
                <>
                  <Loader2 className="spin" size={14} />
                  <span>Detecting...</span>
                </>
              ) : (
                <>
                  <LocateFixed size={14} />
                  <span>Detect Location</span>
                </>
              )}
            </button>
            <button
              type="button"
              className="btn-inline-edit"
              onClick={() => setLocationModalOpen(true)}
            >
              Enter Manually
            </button>
            <button
              type="button"
              className="login-inline-link"
              onClick={() => setLocationOnboardingDismissed(true)}
            >
              Skip
            </button>
          </div>
        </section>
      )}

      {/* Compact Collapsible Bill Sync & Auto-Fetchers Strip */}
      <section className="sync-strip" aria-label="Bill synchronization tools">
        <div className="sync-strip__bar">
          <div className="sync-strip__summary">
            <Mail size={15} />
            <span>
              <strong>Bill Sync &amp; Forwarding:</strong>{' '}
              {scanState.status === 'completed'
                ? `Gmail scanned (${scanState.addedCount ?? 0} added, ${scanState.duplicateCount ?? 0} dup skipped)`
                : 'Gmail ready'}
              {user?.phone ? ` · Phone ${user.phone}` : ''}
              {' · '}
              <code>{forwardingAlias}</code>
            </span>
            <button
              type="button"
              className="login-inline-link"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(forwardingAlias);
                  setCopiedAlias(true);
                  setTimeout(() => setCopiedAlias(false), 1800);
                } catch {
                  // Ignore clipboard errors
                }
              }}
            >
              {copiedAlias ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedAlias ? 'Copied' : 'Copy Alias'}</span>
            </button>
          </div>

          <div className="sync-strip__quick-actions">
            <button
              type="button"
              className="btn-gmail-scan btn-gmail-scan--compact"
              onClick={handleConnectAndScanGmail}
              disabled={gmailBusy || scanState.status === 'scanning'}
            >
              {gmailBusy || scanState.status === 'scanning' ? (
                <>
                  <Loader2 className="spin" size={13} />
                  <span>Scanning...</span>
                </>
              ) : (
                <>
                  <RefreshCw size={13} />
                  <span>
                    {scanState.status === 'completed' ? 'Rescan Gmail' : 'Gmail Scan'}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              className="btn-phone-bills btn-phone-bills--compact"
              onClick={handleFetchPhoneBills}
              disabled={phoneFetchBusy}
            >
              {phoneFetchBusy ? (
                <>
                  <Loader2 className="spin" size={13} />
                  <span>Filtering...</span>
                </>
              ) : (
                <>
                  <Phone size={13} />
                  <span>Phone Bills</span>
                </>
              )}
            </button>

            <button
              type="button"
              className="btn-inline-edit"
              onClick={() => setShowSyncPanels((prev) => !prev)}
            >
              {showSyncPanels ? 'Hide Details' : 'Sync Details'}
            </button>
          </div>
        </div>

        {(gmailError || scanState.error || phoneFetchError) && (
          <div className="sync-strip__errors">
            {(gmailError || scanState.error) && (
              <p className="field-error" role="alert">
                {gmailError || scanState.error}
              </p>
            )}
            {phoneFetchError && (
              <p className="field-error" role="alert">
                {phoneFetchError}
              </p>
            )}
          </div>
        )}

        {showSyncPanels && (
          <div className="sync-panels-grid">
            {/* Gmail Auto-Scan Details */}
            <div
              className={`gmail-scan-banner ${
                scanState.status === 'completed' ? 'gmail-scan-banner--done' : ''
              }`}
              aria-label="Gmail warranty scan status"
            >
              <div className="gmail-scan-banner__info">
                <div className="gmail-scan-banner__title">
                  <Mail size={15} />
                  <strong>
                    {gmailBusy || scanState.status === 'scanning'
                      ? 'Scanning Gmail for warranty-bearing bills...'
                      : scanState.status === 'completed'
                        ? 'Gmail connected · Warranty scan complete'
                        : scanState.status === 'failed'
                          ? 'Gmail scan could not complete'
                          : 'Auto-fetch warranty bills from Gmail'}
                  </strong>
                </div>
                <p className="gmail-scan-banner__sub">
                  {gmailBusy || scanState.status === 'scanning'
                    ? 'Querying Gmail invoices, order receipts, and PDF/image attachments while filtering out non-warranty mail.'
                    : scanState.status === 'completed'
                      ? scanState.totalScanned === 0
                        ? 'Scan ran successfully: 0 emails matched the warranty query in the last 365 days.'
                        : scanState.addedCount === 0 && scanState.duplicateCount === 0
                          ? `Scanned ${scanState.totalScanned} candidate email(s): no emails contained explicit warranty terms (${scanState.filteredOutCount} skipped).`
                          : `Scanned ${scanState.totalScanned} candidate email(s): added ${scanState.addedCount} warranty bill(s), skipped ${scanState.duplicateCount} duplicate(s)${scanState.enrichedCount ? ` (${scanState.enrichedCount} enriched)` : ''}, filtered ${scanState.filteredOutCount} non-warranty email(s).`
                      : 'Grant read-only Gmail access (gmail.readonly) to extract warranty periods, serial numbers, and expiry dates from emails and PDF/image attachments.'}
                </p>
                {scanState.status === 'completed' && scanState.skipped?.length > 0 && (
                  <div>
                    <button
                      type="button"
                      className="login-inline-link"
                      onClick={() => setShowSkipped((prev) => !prev)}
                    >
                      {showSkipped
                        ? 'Hide skipped email details'
                        : `View ${scanState.skipped.length} skipped email(s)`}
                    </button>
                    {showSkipped && (
                      <ul className="skipped-list">
                        {scanState.skipped.map((entry) => (
                          <li key={entry.id}>
                            <span>{entry.subject}</span>
                            <em>{entry.reason}</em>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Phone-Linked Warranty Bills Details */}
            <div
              className={`phone-bills-banner ${
                phoneFetchResult ? 'phone-bills-banner--done' : ''
              }`}
              aria-label="Phone-linked warranty bill fetcher"
            >
              <div className="phone-bills-banner__info">
                <div className="phone-bills-banner__title">
                  <Phone size={15} />
                  <strong>
                    Phone-Linked Warranty Bills
                    {user?.phone ? ` (${user.phone})` : ''}
                  </strong>
                </div>
                <p className="phone-bills-banner__sub">
                  {phoneFetchResult
                    ? `Found ${phoneFetchResult.stats?.warrantyMatchedCount ?? 0} warranty bill(s) linked to ${phoneFetchResult.phoneNumber} (${phoneFetchResult.stats?.gmailMatchedCount ?? 0} Gmail, ${phoneFetchResult.stats?.appBillMatchedCount ?? 0} App Bill, ${phoneFetchResult.stats?.manualMatchedCount ?? 0} Manual) · Filtered out ${phoneFetchResult.stats?.filteredOutCount ?? 0} non-warranty/unmatched receipt(s).`
                    : user?.phone
                      ? 'Fetches & filters only warranty-bearing bills (Gmail receipts, app bills, and manual records) matching your registered mobile number.'
                      : 'Add a mobile phone number in Profile Settings to fetch phone-linked warranty bills.'}
                </p>
                {!user?.phone && (
                  <div>
                    <button
                      type="button"
                      className="btn-inline-edit"
                      onClick={() => setLocationModalOpen(true)}
                    >
                      Add Phone
                    </button>
                  </div>
                )}
                {phoneFetchResult?.stats?.gmailError && (
                  <p className="field-error" role="alert">
                    Gmail check note: {phoneFetchResult.stats.gmailError}
                  </p>
                )}
                {phoneFetchResult?.stats?.skipped?.length > 0 && (
                  <div>
                    <button
                      type="button"
                      className="login-inline-link"
                      onClick={() => setShowPhoneSkipped((prev) => !prev)}
                    >
                      {showPhoneSkipped
                        ? 'Hide filtered non-warranty/unmatched bills'
                        : `View ${phoneFetchResult.stats.skipped.length} filtered bill(s)`}
                    </button>
                    {showPhoneSkipped && (
                      <ul className="skipped-list">
                        {phoneFetchResult.stats.skipped.map((entry, idx) => (
                          <li key={`${entry.id || idx}-${entry.subject}`}>
                            <span>
                              [{entry.sourceType || 'bill'}] {entry.subject}
                            </span>
                            <em>{entry.reason}</em>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Expiry Alert Banner when items are expiring within 30 days */}
      {summary.expiringSoon > 0 && (
        <div className="expiry-alert-banner" role="status">
          <div className="expiry-alert-banner__text">
            <AlertTriangle size={18} />
            <span>
              <strong>
                {summary.expiringSoon} warrant
                {summary.expiringSoon === 1 ? 'y' : 'ies'} expiring within 30
                days.
              </strong>{' '}
              Review invoices before your claim deadline passes.
            </span>
          </div>
          <button
            type="button"
            className="btn-alert-filter"
            onClick={() => setStatusFilter('expiring_soon')}
          >
            Show Expiring Soon
          </button>
        </div>
      )}

      {/* Summary KPI Cards */}
      <section className="kpi-grid" aria-label="Warranty summary">
        <button
          type="button"
          className={`kpi-card ${statusFilter === 'all' ? 'kpi-card--selected' : ''}`}
          onClick={() => setStatusFilter('all')}
        >
          <span className="kpi-label">Total Tracked</span>
          <strong className="kpi-value">{summary.total}</strong>
        </button>

        <button
          type="button"
          className={`kpi-card kpi-card--active ${
            statusFilter === 'active' ? 'kpi-card--selected' : ''
          }`}
          onClick={() => setStatusFilter('active')}
        >
          <span className="kpi-label">
            <CheckCircle2 size={14} /> Active
          </span>
          <strong className="kpi-value">{summary.active}</strong>
        </button>

        <button
          type="button"
          className={`kpi-card kpi-card--soon ${
            statusFilter === 'expiring_soon' ? 'kpi-card--selected' : ''
          }`}
          onClick={() => setStatusFilter('expiring_soon')}
        >
          <span className="kpi-label">
            <CalendarClock size={14} /> Expiring Soon
          </span>
          <strong className="kpi-value">{summary.expiringSoon}</strong>
        </button>

        <button
          type="button"
          className={`kpi-card kpi-card--expired ${
            statusFilter === 'expired' ? 'kpi-card--selected' : ''
          }`}
          onClick={() => setStatusFilter('expired')}
        >
          <span className="kpi-label">
            <ShieldAlert size={14} /> Expired
          </span>
          <strong className="kpi-value">{summary.expired}</strong>
        </button>
      </section>

      {/* Search & Filters */}
      <section className="dash-toolbar" aria-label="Search and filters">
        <div className="input-shell dash-search-shell">
          <Search className="input-leading-icon" size={16} aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by product, brand, or invoice/serial..."
            className="text-input text-input--leading"
          />
        </div>

        <div className="dash-filter-group">
          <div className="input-shell dash-cat-shell">
            <select
              aria-label="Filter by source"
              className="select-input"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
            >
              {SOURCE_FILTERS.map((src) => (
                <option key={src.id} value={src.id}>
                  {src.label}
                </option>
              ))}
            </select>
          </div>

          <div className="input-shell dash-cat-shell">
            <select
              aria-label="Filter by category"
              className="select-input"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="All">All Categories</option>
              {WARRANTY_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="input-shell dash-cat-shell">
            <select
              aria-label="Sort warranties"
              className="select-input"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="status-pills" role="group" aria-label="Status filter">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`status-pill ${
                  statusFilter === f.id ? 'status-pill--active' : ''
                }`}
                onClick={() => setStatusFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="btn-reset-filters"
              onClick={handleResetFilters}
            >
              Reset Filters
            </button>
          )}
        </div>
      </section>

      {loadError && (
        <p className="field-error" role="alert">
          {loadError}
        </p>
      )}
      {importNotice && (
        <p className="field-hint" role="status">
          {importNotice}
        </p>
      )}

      {/* Warranties List / Empty State */}
      {loading ? (
        <div className="dash-empty-card">
          <p className="form-subtitle">Loading your warranty vault...</p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="dash-empty-card">
          <ShieldCheck size={34} className="empty-icon" />
          <h3>
            {items.length === 0
              ? 'No warranties tracked yet'
              : 'No matching warranties'}
          </h3>
          <p className="form-subtitle">
            {items.length === 0
              ? 'Add your first product bill and purchase date to track coverage and expiry alerts.'
              : 'Try clearing your search or switching category/status filters.'}
          </p>
          {items.length === 0 ? (
            <div className="empty-actions-row">
              <button
                type="button"
                className="btn-signup"
                onClick={() => {
                  setEditingItem(null);
                  setModalOpen(true);
                }}
              >
                <Plus size={16} />
                <span>Add Your First Warranty</span>
              </button>
              <button
                type="button"
                className="btn-inline-edit"
                onClick={handleLoadDemoWarranties}
                disabled={demoBusy}
              >
                {demoBusy ? 'Loading...' : 'Load Sample Dataset'}
              </button>
            </div>
          ) : (
            hasActiveFilters && (
              <button
                type="button"
                className="btn-reset-filters"
                onClick={handleResetFilters}
              >
                Reset Filters
              </button>
            )
          )}
        </div>
      ) : (
        <section className="warranty-grid" aria-label="Warranty items">
          {filteredItems.map((item) => (
            <WarrantyCard
              key={item.id}
              item={item}
              confirmDeleteId={confirmDeleteId}
              deletingId={deletingId}
              onPreviewReceipt={setPreviewItem}
              onClaimWarranty={(target) => {
                setClaimingItem(target);
                setClaimModalOpen(true);
              }}
              onEdit={(target) => {
                setEditingItem(target);
                setModalOpen(true);
              }}
              onRequestDelete={setConfirmDeleteId}
              onConfirmDelete={handleDelete}
              onToggleAutoRemind={handleToggleAutoRemind}
            />
          ))}
        </section>
      )}

      <WarrantyFormModal
        open={modalOpen}
        initialItem={editingItem}
        token={token}
        userPhone={user?.phone || ''}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveWarranty}
      />

      <ReceiptPreviewModal
        item={previewItem}
        token={token}
        onClose={() => setPreviewItem(null)}
      />

      <ReminderModal
        open={reminderCenterOpen}
        initialTab={reminderInitialTab}
        userEmail={user?.email || ''}
        token={token}
        onClose={() => setReminderCenterOpen(false)}
      />

      <ImportBillModal
        open={importModalOpen}
        token={token}
        userPhone={user?.phone || ''}
        onClose={() => setImportModalOpen(false)}
        onImported={async (res) => {
          if (res?.duplicate && !res?.saved) {
            setImportNotice(
              res.enriched
                ? 'Already tracked in your vault — updated missing warranty details instead of adding a duplicate.'
                : 'Duplicate bill skipped — this warranty is already tracked in your vault.'
            );
          } else {
            setImportNotice('');
          }
          if (Array.isArray(res?.items)) {
            applyLocalWarrantyEval(res.items);
          } else {
            await refreshWarranties();
          }
        }}
      />

      <ProfileLocationModal
        open={locationModalOpen}
        user={user}
        token={token}
        initialError={locationError}
        onClose={() => setLocationModalOpen(false)}
        onProfileUpdated={(updatedUser) => {
          setLocationError('');
          if (onUserUpdated) onUserUpdated(updatedUser);
        }}
      />

      <ClaimWarrantyModal
        open={claimModalOpen}
        initialItem={claimingItem}
        warranties={items}
        userEmail={user?.email || ''}
        token={token}
        cachedGmailSendToken={gmailSendTokenRef.current}
        onGmailSendToken={(nextToken) => {
          gmailSendTokenRef.current = nextToken || '';
        }}
        onClose={() => {
          setClaimModalOpen(false);
          setClaimingItem(null);
        }}
        onClaimSent={async () => {
          await refreshWarranties();
        }}
      />

      <WarranzyAssistantWidget
        token={token}
        userEmail={user?.email || ''}
        warrantyCount={items.length}
      />
    </div>
  );
}
