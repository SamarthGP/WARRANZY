import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { fetchReminderState } from '../../services/warrantyApi';

/**
 * End-user Scheduled Reminders & Automated Delivery History modal.
 * Displays upcoming reminder dates computed from the backend schedule
 * and automated Brevo delivery statuses without manual send controls.
 */
export function ReminderModal({
  open = false,
  initialTab = 'schedule',
  userEmail = '',
  token,
  onClose,
}) {
  const [tab, setTab] = useState(initialTab);
  const [loading, setLoading] = useState(false);
  const [schedule, setSchedule] = useState({
    autoEnabled: true,
    reminderOffsetsDays: [30, 7, 1, 0],
    reminderCustomDates: [],
    intervalMs: 900000,
  });
  const [upcoming, setUpcoming] = useState([]);
  const [history, setHistory] = useState([]);
  const [schedulerInfo, setSchedulerInfo] = useState(null);
  const [error, setError] = useState('');

  const loadScheduleAndHistory = useCallback(async () => {
    setError('');
    setLoading(true);
    try {
      const res = await fetchReminderState(token);
      if (res?.schedule) setSchedule(res.schedule);
      setUpcoming(res?.upcoming || []);
      setHistory(res?.history || []);
      setSchedulerInfo(res?.scheduler || null);
    } catch (err) {
      setError(err.message || 'Unable to load automated reminder schedule.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab === 'history' ? 'history' : 'schedule');
    loadScheduleAndHistory();
  }, [initialTab, loadScheduleAndHistory, open]);

  if (!open) return null;

  const intervalMinutes = Math.max(
    1,
    Math.round((schedule?.intervalMs || schedulerInfo?.intervalMs || 900000) / 60000)
  );
  const offsetSummary = (schedule?.reminderOffsetsDays || [30, 7, 1, 0])
    .map((d) => (d === 0 ? 'Expiry Day' : `${d}d before`))
    .join(' · ');

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reminder-modal-title"
    >
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <h3 id="reminder-modal-title">Automated Email Reminders</h3>
            <p className="modal-subtitle">
              Sent automatically to <strong>{userEmail || 'your account email'}</strong> ·{' '}
              checks every {intervalMinutes}m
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

        <div className="reminder-prefs-card">
          <div className="reminder-rule-box__top">
            <span className="field-label">Configured Reminder Schedule</span>
            <span
              className={`reminder-badge ${
                schedule.autoEnabled ? 'reminder-badge--sent' : 'reminder-badge--skipped'
              }`}
            >
              {schedule.autoEnabled ? 'Automatic Active' : 'Paused'}
            </span>
          </div>
          <p className="location-detect-box__copy" style={{ margin: 0 }}>
            <span>
              <strong>Triggers:</strong> {offsetSummary}
              {schedule?.reminderCustomDates?.length > 0
                ? ` · Custom dates: ${schedule.reminderCustomDates.join(', ')}`
                : ''}
            </span>
          </p>
          <p className="location-detect-box__copy" style={{ margin: 0 }}>
            <span>
              <Sparkles size={12} />{' '}
              {schedulerInfo?.aiEnabled
                ? 'Personalized via AI copy generator + category claim checklist'
                : 'Personalized dynamically by product category, serial/order ID & claim checklist'}
            </span>
          </p>
        </div>

        <div
          className="import-tabs"
          role="tablist"
          aria-label="Reminder schedule and history"
          style={{ marginTop: 14 }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'schedule'}
            className={`import-tab ${tab === 'schedule' ? 'import-tab--active' : ''}`}
            onClick={() => setTab('schedule')}
          >
            <CalendarClock size={14} />
            <span>Scheduled Dates ({upcoming.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            className={`import-tab ${tab === 'history' ? 'import-tab--active' : ''}`}
            onClick={() => setTab('history')}
          >
            <History size={14} />
            <span>Delivery History ({history.length})</span>
          </button>
        </div>

        <div className="modal-form">
          {tab === 'schedule' && (
            <div className="field-group">
              <div className="reminder-rule-box__top">
                <span className="field-label">
                  <Clock size={12} /> Upcoming Scheduled Reminder Dates
                </span>
                <button
                  type="button"
                  className="btn-inline-edit"
                  onClick={loadScheduleAndHistory}
                  disabled={loading}
                >
                  <RefreshCw size={12} className={loading ? 'spin' : ''} />
                  <span>Refresh</span>
                </button>
              </div>

              {loading ? (
                <div className="reminder-loading">
                  <Loader2 className="spin" size={16} />
                  <span>Loading scheduled dates...</span>
                </div>
              ) : upcoming.length === 0 ? (
                <p className="alerts-empty">
                  No upcoming scheduled reminders for active warranties yet.
                </p>
              ) : (
                <ul className="reminder-history-list">
                  {upcoming.map((entry) => (
                    <li
                      key={`${entry.warrantyId}-${entry.milestoneKey}`}
                      className="reminder-history-item"
                    >
                      <div>
                        <strong>{entry.productName}</strong>
                        <span>
                          {entry.label} · Scheduled for{' '}
                          <strong>{entry.scheduledDate}</strong> (Warranty expires{' '}
                          {entry.expiryDate})
                        </span>
                      </div>
                      <span
                        className={`reminder-badge ${
                          entry.sent
                            ? 'reminder-badge--sent'
                            : entry.dueNow
                              ? 'reminder-badge--due'
                              : 'reminder-badge--pending'
                        }`}
                      >
                        {entry.sent ? 'Sent' : entry.dueNow ? 'Queued Auto' : 'Scheduled'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {tab === 'history' && (
            <div className="field-group">
              <div className="reminder-rule-box__top">
                <span className="field-label">Automated Delivery Log</span>
                <button
                  type="button"
                  className="btn-inline-edit"
                  onClick={loadScheduleAndHistory}
                  disabled={loading}
                >
                  <RefreshCw size={12} className={loading ? 'spin' : ''} />
                  <span>Refresh</span>
                </button>
              </div>

              {loading ? (
                <div className="reminder-loading">
                  <Loader2 className="spin" size={16} />
                  <span>Loading delivery log...</span>
                </div>
              ) : history.length === 0 ? (
                <p className="alerts-empty">
                  No automated reminder emails have been sent yet. Emails are delivered automatically when your warranties reach a scheduled date.
                </p>
              ) : (
                <ul className="reminder-history-list">
                  {history.map((log) => (
                    <li key={log.id} className="reminder-history-item">
                      <div>
                        <strong>{log.productName || 'Warranty Reminder'}</strong>
                        <span>
                          {log.recipient || userEmail} · {log.milestoneKey} ·{' '}
                          {new Date(log.triggeredAt).toLocaleString()}
                        </span>
                        {log.error && <em className="history-err">{log.error}</em>}
                      </div>
                      <span className={`reminder-badge reminder-badge--${log.status}`}>
                        {log.status === 'sent' && <CheckCircle2 size={10} />} {log.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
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
