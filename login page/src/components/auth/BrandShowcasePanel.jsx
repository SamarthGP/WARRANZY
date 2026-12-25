import { Check, Lock, Mail, Phone, ShieldCheck, UserCheck } from 'lucide-react';

const STEPS = [
  {
    key: 'identity',
    title: 'Identity Profile',
    subtitle: 'Full legal name details',
    icon: UserCheck,
  },
  {
    key: 'email',
    title: 'Email Verification',
    subtitle: '6-digit inbox confirmation',
    icon: Mail,
  },
  {
    key: 'phone',
    title: 'Mobile Verification',
    subtitle: 'SMS OTP with region code',
    icon: Phone,
  },
  {
    key: 'security',
    title: 'Credentials & Guard',
    subtitle: 'Strong encrypted password',
    icon: Lock,
  },
];

/**
 * Left split-screen architectural rail displaying brand identity
 * and a live verification checklist synced to form progress.
 */
export function BrandShowcasePanel({ mode, progress }) {
  const completedCount = Object.values(progress).filter(Boolean).length;

  return (
    <aside className="showcase-panel" aria-label="Account security overview">
      <div className="showcase-top">
        <div className="brand-badge">
          <span className="brand-mark">
            <ShieldCheck size={18} />
          </span>
          <span className="brand-name">Warranzy</span>
          <span className="brand-tag">Auth Module</span>
        </div>

        <h1 className="showcase-heading">
          {mode === 'signup' ? (
            <>
              Verify once.
              <br />
              <span>Access everything.</span>
            </>
          ) : (
            <>
              Welcome back
              <br />
              <span>to your workspace.</span>
            </>
          )}
        </h1>

        <p className="showcase-copy">
          {mode === 'signup'
            ? 'Dual-channel OTP verification and strong credential checks keep every workspace session protected from day one.'
            : 'Sign in with your verified credentials or continue seamlessly with your linked OAuth identity.'}
        </p>
      </div>

      {mode === 'signup' ? (
        <div className="progress-card">
          <div className="progress-card__header">
            <span className="progress-card__title">Verification Checklist</span>
            <span className="progress-card__counter">{completedCount}/4</span>
          </div>

          <ul className="checklist">
            {STEPS.map(({ key, title, subtitle, icon: Icon }) => {
              const done = Boolean(progress[key]);
              return (
                <li
                  key={key}
                  className={`checklist-item ${done ? 'checklist-item--done' : ''}`}
                >
                  <span className="checklist-icon">
                    {done ? <Check size={14} /> : <Icon size={14} />}
                  </span>
                  <div className="checklist-text">
                    <span className="checklist-title">{title}</span>
                    <span className="checklist-sub">{subtitle}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="progress-card">
          <div className="progress-card__header">
            <span className="progress-card__title">Session Protection</span>
            <span className="verified-pill">TLS 1.3</span>
          </div>
          <p className="login-rail-note">
            Every sign-in validates against your verified email or mobile
            number configured during onboarding.
          </p>
        </div>
      )}

      <div className="showcase-footer">
        <span className="status-dot" />
        <span>Modular Auth Component · Ready for API wiring</span>
      </div>
    </aside>
  );
}
