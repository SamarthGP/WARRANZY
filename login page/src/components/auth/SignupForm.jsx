import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  Mail,
  Pencil,
  Phone,
  Send,
  Sparkles,
  User,
} from 'lucide-react';
import { COUNTRY_CODES } from '../../constants/countries';
import { OtpVerificationInline } from './OtpVerificationInline';
import { PasswordField } from './PasswordField';
import { SocialAuthButtons } from './SocialAuthButtons';

/**
 * 7-line structured Signup Form component.
 * Preserves the exact vertical order:
 * 1. Name row (fname, mname, lname)
 * 2. Email + inline OTP verification
 * 3. Phone (+91 default) + inline OTP verification
 * 4. Password + strength & eye toggle
 * 5. Confirm password + eye toggle & match validation
 * 6. Centered Sign Up button
 * 7. Social OAuth options + Login switch link
 */
export function SignupForm({ form, onSwitchToLogin }) {
  const {
    fields,
    errors,
    showPassword,
    showConfirmPassword,
    togglePasswordVisibility,
    toggleConfirmVisibility,
    passwordStrength,
    passwordsMatch,
    emailOtp,
    phoneOtp,
    isReadyToSubmit,
    submitStatus,
    submitError,
    createdUser,
    oauthLoading,
    oauthNotice,
    onAuthenticated,
    handleFieldChange,
    handleBlur,
    handleSendEmailOtp,
    handleSendPhoneOtp,
    handleSubmit,
    handleOAuth,
    resetForm,
  } = form;

  if (submitStatus === 'success' && createdUser) {
    return (
      <div className="success-card" role="status">
        <div className="success-icon-wrap">
          <CheckCircle2 size={32} />
        </div>
        <h2 className="success-title">Account Verified & Created</h2>
        <p className="success-subtitle">
          Welcome aboard,{' '}
          <strong>
            {[createdUser.fname, createdUser.mname, createdUser.lname]
              .filter(Boolean)
              .join(' ')}
          </strong>
          . Both email and mobile channels are verified.
        </p>

        <div className="success-summary">
          <div>
            <span>Email</span>
            <strong>{createdUser.email}</strong>
          </div>
          <div>
            <span>Phone</span>
            <strong>{createdUser.phone}</strong>
          </div>
          <div>
            <span>User ID</span>
            <code>{createdUser.id}</code>
          </div>
        </div>

        <div className="success-actions">
          <button
            type="button"
            className="btn-signup"
            onClick={onSwitchToLogin}
          >
            <span>Proceed to Log in</span>
            <ArrowRight size={16} />
          </button>
          <button
            type="button"
            className="btn-ghost-reset"
            onClick={resetForm}
          >
            Reset Signup Preview
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="auth-form" onSubmit={handleSubmit} noValidate>
      <header className="form-header">
        <div className="form-eyebrow">
          <Sparkles size={13} />
          <span>Create your account</span>
        </div>
        <h2 className="form-title">Get started in minutes</h2>
        <p className="form-subtitle">
          Verify your email and phone number to activate your account.
        </p>
      </header>

      {/* LINE 1: Name row (fname, mname optional, lname) */}
      <div className="form-line name-row">
        <div className="field-group">
          <label htmlFor="fname" className="field-label">
            First Name
          </label>
          <div
            className={`input-shell ${errors.fname ? 'input-shell--error' : ''}`}
          >
            <User className="input-leading-icon" size={15} aria-hidden="true" />
            <input
              id="fname"
              name="fname"
              type="text"
              value={fields.fname}
              onChange={(e) => handleFieldChange('fname', e.target.value)}
              onBlur={() => handleBlur('fname')}
              placeholder="First Name"
              autoComplete="given-name"
              className="text-input text-input--leading"
              aria-invalid={Boolean(errors.fname)}
            />
          </div>
          {errors.fname && <p className="field-error">{errors.fname}</p>}
        </div>

        <div className="field-group">
          <div className="field-label-row">
            <label htmlFor="mname" className="field-label">
              Middle Name
            </label>
            <span className="optional-tag">Optional</span>
          </div>
          <div
            className={`input-shell ${errors.mname ? 'input-shell--error' : ''}`}
          >
            <input
              id="mname"
              name="mname"
              type="text"
              value={fields.mname}
              onChange={(e) => handleFieldChange('mname', e.target.value)}
              onBlur={() => handleBlur('mname')}
              placeholder="Middle Name"
              autoComplete="additional-name"
              className="text-input"
              aria-invalid={Boolean(errors.mname)}
            />
          </div>
          {errors.mname && <p className="field-error">{errors.mname}</p>}
        </div>

        <div className="field-group">
          <label htmlFor="lname" className="field-label">
            Last Name
          </label>
          <div
            className={`input-shell ${errors.lname ? 'input-shell--error' : ''}`}
          >
            <input
              id="lname"
              name="lname"
              type="text"
              value={fields.lname}
              onChange={(e) => handleFieldChange('lname', e.target.value)}
              onBlur={() => handleBlur('lname')}
              placeholder="Last Name"
              autoComplete="family-name"
              className="text-input"
              aria-invalid={Boolean(errors.lname)}
            />
          </div>
          {errors.lname && <p className="field-error">{errors.lname}</p>}
        </div>
      </div>

      {/* LINE 2: Email + OTP verification */}
      <div className="form-line">
        <div className="field-group">
          <div className="field-label-row">
            <label htmlFor="email" className="field-label">
              Email ID
            </label>
            {emailOtp.isVerified && (
              <span className="verified-badge">
                <CheckCircle2 size={12} />
                <span>Verified</span>
              </span>
            )}
          </div>

          <div className="action-input-row">
            <div
              className={`input-shell input-shell--grow ${
                errors.email ? 'input-shell--error' : ''
              } ${emailOtp.isVerified ? 'input-shell--verified' : ''}`}
            >
              <Mail
                className="input-leading-icon"
                size={16}
                aria-hidden="true"
              />
              <input
                id="email"
                name="email"
                type="email"
                value={fields.email}
                onChange={(e) => handleFieldChange('email', e.target.value)}
                onBlur={() => handleBlur('email')}
                placeholder="Enter your email-id"
                autoComplete="email"
                readOnly={emailOtp.isVerified}
                className="text-input text-input--leading"
                aria-invalid={Boolean(errors.email)}
              />
            </div>

            {emailOtp.isVerified ? (
              <button
                type="button"
                className="btn-inline-edit"
                onClick={emailOtp.reset}
                title="Change email address"
              >
                <Pencil size={13} />
                <span>Edit</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn-send-otp"
                onClick={handleSendEmailOtp}
                disabled={
                  emailOtp.isBusy ||
                  emailOtp.countdown > 0 ||
                  !fields.email.trim()
                }
              >
                {emailOtp.status === 'sending' ? (
                  <>
                    <Loader2 className="spin" size={14} />
                    <span>Sending</span>
                  </>
                ) : emailOtp.countdown > 0 ? (
                  <span>Wait {emailOtp.countdown}s</span>
                ) : (
                  <>
                    <Send size={13} />
                    <span>{emailOtp.isPending ? 'Resend OTP' : 'Send OTP'}</span>
                  </>
                )}
              </button>
            )}
          </div>

          {errors.email && (
            <p className="field-error" role="alert">
              {errors.email}
            </p>
          )}
          {!errors.email && !emailOtp.isPending && emailOtp.error && (
            <p className="field-error" role="alert">
              {emailOtp.error}
            </p>
          )}

          <OtpVerificationInline
            channelLabel="Email"
            targetLabel={fields.email}
            otpState={emailOtp}
            onResend={handleSendEmailOtp}
          />
        </div>
      </div>

      {/* LINE 3: Phone Number (+91 default) + OTP verification */}
      <div className="form-line">
        <div className="field-group">
          <div className="field-label-row">
            <label htmlFor="phone" className="field-label">
              Phone Number
            </label>
            {phoneOtp.isVerified && (
              <span className="verified-badge">
                <CheckCircle2 size={12} />
                <span>Verified</span>
              </span>
            )}
          </div>

          <div className="action-input-row">
            <div
              className={`input-shell input-shell--grow phone-shell ${
                errors.phone ? 'input-shell--error' : ''
              } ${phoneOtp.isVerified ? 'input-shell--verified' : ''}`}
            >
              <select
                id="countryCode"
                name="countryCode"
                aria-label="Country code"
                value={fields.countryCode}
                onChange={(e) =>
                  handleFieldChange('countryCode', e.target.value)
                }
                disabled={phoneOtp.isVerified}
                className="country-select"
              >
                {COUNTRY_CODES.map((c) => (
                  <option key={`${c.iso}-${c.code}`} value={c.code}>
                    {c.iso} {c.code}
                  </option>
                ))}
              </select>

              <span className="phone-divider" aria-hidden="true" />

              <Phone
                className="input-leading-icon input-leading-icon--phone"
                size={15}
                aria-hidden="true"
              />
              <input
                id="phone"
                name="phone"
                type="tel"
                inputMode="tel"
                value={fields.phone}
                onChange={(e) => handleFieldChange('phone', e.target.value)}
                onBlur={() => handleBlur('phone')}
                placeholder="Enter your phone number"
                autoComplete="tel-national"
                readOnly={phoneOtp.isVerified}
                className="text-input text-input--phone"
                aria-invalid={Boolean(errors.phone)}
              />
            </div>

            {phoneOtp.isVerified ? (
              <button
                type="button"
                className="btn-inline-edit"
                onClick={phoneOtp.reset}
                title="Change phone number"
              >
                <Pencil size={13} />
                <span>Edit</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn-send-otp"
                onClick={handleSendPhoneOtp}
                disabled={
                  phoneOtp.isBusy ||
                  phoneOtp.countdown > 0 ||
                  !fields.phone.trim()
                }
              >
                {phoneOtp.status === 'sending' ? (
                  <>
                    <Loader2 className="spin" size={14} />
                    <span>Sending</span>
                  </>
                ) : phoneOtp.countdown > 0 ? (
                  <span>Wait {phoneOtp.countdown}s</span>
                ) : (
                  <>
                    <Send size={13} />
                    <span>{phoneOtp.isPending ? 'Resend OTP' : 'Send OTP'}</span>
                  </>
                )}
              </button>
            )}
          </div>

          {errors.phone && (
            <p className="field-error" role="alert">
              {errors.phone}
            </p>
          )}
          {!errors.phone && !phoneOtp.isPending && phoneOtp.error && (
            <p className="field-error" role="alert">
              {phoneOtp.error}
            </p>
          )}

          <OtpVerificationInline
            channelLabel="Phone"
            targetLabel={`${fields.countryCode} ${fields.phone}`}
            otpState={phoneOtp}
            onResend={handleSendPhoneOtp}
            showGeneratedOtp
          />
        </div>
      </div>

      {/* LINE 4: Password */}
      <div className="form-line">
        <PasswordField
          id="password"
          name="password"
          label="Password"
          value={fields.password}
          placeholder="Create a strong password"
          autoComplete="new-password"
          visible={showPassword}
          onToggleVisibility={togglePasswordVisibility}
          onChange={(val) => handleFieldChange('password', val)}
          onBlur={() => handleBlur('password')}
          error={errors.password}
          strength={passwordStrength}
        />
      </div>

      {/* LINE 5: Confirm Password */}
      <div className="form-line">
        <PasswordField
          id="confirmPassword"
          name="confirmPassword"
          label="Confirm Password"
          value={fields.confirmPassword}
          placeholder="Re-enter your password"
          autoComplete="new-password"
          visible={showConfirmPassword}
          onToggleVisibility={toggleConfirmVisibility}
          onChange={(val) => handleFieldChange('confirmPassword', val)}
          onBlur={() => handleBlur('confirmPassword')}
          error={errors.confirmPassword}
          matchBadge={passwordsMatch && !errors.confirmPassword}
        />
      </div>

      {/* LINE 6: Centered Sign Up Button */}
      <div className="form-line submit-row">
        <button
          type="submit"
          className="btn-signup"
          disabled={!isReadyToSubmit}
        >
          {submitStatus === 'submitting' ? (
            <>
              <Loader2 className="spin" size={18} />
              <span>Creating Account...</span>
            </>
          ) : (
            <>
              <span>Sign Up</span>
              <ArrowRight className="btn-signup__arrow" size={17} />
            </>
          )}
        </button>

        {!isReadyToSubmit && submitStatus !== 'submitting' && (
          <p className="submit-hint">
            Complete required fields and verify both Email &amp; Phone OTPs to
            continue.
          </p>
        )}
        {submitError && <p className="field-error field-error--center">{submitError}</p>}
      </div>

      {/* LINE 7: Social OAuth options */}
      <div className="form-line">
        <SocialAuthButtons
          loadingProvider={oauthLoading}
          onOAuth={handleOAuth}
          onAuthenticated={onAuthenticated}
          notice={oauthNotice}
        />
      </div>

      {/* Bottom footer link */}
      <p className="auth-footer">
        Already have an account?{' '}
        <button
          type="button"
          className="auth-switch-link"
          onClick={onSwitchToLogin}
        >
          Log in
        </button>
      </p>
    </form>
  );
}
