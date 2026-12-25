import { Check, Eye, EyeOff, Lock } from 'lucide-react';

/**
 * Reusable password field with right-aligned show/hide eye toggle,
 * optional unobtrusive strength bar + requirements, and inline feedback.
 */
export function PasswordField({
  id,
  name,
  label,
  value,
  placeholder,
  autoComplete,
  visible,
  onToggleVisibility,
  onChange,
  onBlur,
  error,
  strength,
  matchBadge,
}) {
  return (
    <div className="field-group">
      <div className="field-label-row">
        <label htmlFor={id} className="field-label">
          {label}
        </label>
        {strength && value && (
          <span className={`strength-badge strength-badge--${strength.tone}`}>
            {strength.label}
          </span>
        )}
        {matchBadge && (
          <span className="match-badge">
            <Check size={12} />
            <span>Passwords match</span>
          </span>
        )}
      </div>

      <div className={`input-shell ${error ? 'input-shell--error' : ''}`}>
        <Lock className="input-leading-icon" size={16} aria-hidden="true" />
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          autoComplete={autoComplete}
          className="text-input text-input--with-icons"
          aria-invalid={Boolean(error)}
        />
        <button
          type="button"
          className="eye-toggle-btn"
          onClick={onToggleVisibility}
          aria-label={visible ? 'Hide password' : 'Show password'}
          title={visible ? 'Hide password' : 'Show password'}
        >
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>

      {strength && (
        <div className="strength-meter" aria-live="polite">
          <div className="strength-bars">
            {[1, 2, 3, 4].map((step) => (
              <span
                key={step}
                className={`strength-segment ${
                  strength.score >= step
                    ? `strength-segment--${strength.tone}`
                    : ''
                }`}
              />
            ))}
          </div>
          <div className="strength-reqs">
            <span className={strength.checks.minLength ? 'req-met' : ''}>
              8+ chars
            </span>
            <span className={strength.checks.hasUpper ? 'req-met' : ''}>
              Uppercase
            </span>
            <span className={strength.checks.hasNumber ? 'req-met' : ''}>
              Number
            </span>
            <span className={strength.checks.hasSymbol ? 'req-met' : ''}>
              Symbol
            </span>
          </div>
        </div>
      )}

      {error && <p className="field-error">{error}</p>}
    </div>
  );
}
