import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, LocateFixed, MapPin, X } from 'lucide-react';
import { saveUserLocation, saveUserProfile } from '../../services/authApi';
import {
  detectBrowserLocation,
  normalizeLocationResult,
} from '../../services/locationService';

/**
 * Profile & Location modal with browser geolocation + BigDataCloud reverse geocoding
 * and editable manual fallback inputs for city, state, postcode, and country.
 */
export function ProfileLocationModal({
  open,
  user,
  token,
  initialError = '',
  onClose,
  onProfileUpdated,
}) {
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [postcode, setPostcode] = useState('');
  const [country, setCountry] = useState('');
  const [phone, setPhone] = useState('');
  const [latitude, setLatitude] = useState(null);
  const [longitude, setLongitude] = useState(null);

  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [statusNotice, setStatusNotice] = useState('');

  useEffect(() => {
    if (!open) return;
    const loc = user?.location || {};
    setCity(loc.city || '');
    setStateName(loc.state || '');
    setPostcode(loc.postcode || '');
    setCountry(loc.country || '');
    setPhone(user?.phone || '');
    setLatitude(typeof loc.latitude === 'number' ? loc.latitude : null);
    setLongitude(typeof loc.longitude === 'number' ? loc.longitude : null);
    setError(initialError || '');
    setStatusNotice('');
    setDetecting(false);
    setSaving(false);
  }, [initialError, open, user]);

  if (!open) return null;

  const handleManualChange = (setter) => (e) => {
    setter(e.target.value);
    setLatitude(null);
    setLongitude(null);
    setError('');
    setStatusNotice('');
  };

  const handleDetectLocation = async () => {
    setError('');
    setStatusNotice('');
    setDetecting(true);
    try {
      const detected = await detectBrowserLocation();
      setCity(detected.city);
      setStateName(detected.state);
      setPostcode(detected.postcode);
      setCountry(detected.country);
      setLatitude(detected.latitude);
      setLongitude(detected.longitude);

      if (detected.city || detected.state || detected.postcode) {
        const res = await saveUserLocation(token, detected);
        if (res?.user && onProfileUpdated) {
          onProfileUpdated(res.user);
        }
        setStatusNotice('Location detected and saved to your profile.');
      } else {
        setStatusNotice(
          'Coordinates detected, but city/postcode were unavailable. Complete the fields below.'
        );
      }
    } catch (err) {
      setError(
        err.message ||
          'Unable to detect your location. Please enter your city, state, and postcode manually.'
      );
    } finally {
      setDetecting(false);
    }
  };

  const handleSaveManual = async (e) => {
    e.preventDefault();
    setError('');
    setStatusNotice('');

    const payload = normalizeLocationResult({
      city,
      state: stateName,
      country,
      postcode,
      latitude,
      longitude,
    });

    const trimmedPhone = phone.trim();
    const hasLocationInput = Boolean(
      payload.city || payload.state || payload.postcode || payload.country
    );
    const hasPhoneUpdate = Boolean(trimmedPhone && trimmedPhone !== (user?.phone || ''));

    if (!hasLocationInput && !hasPhoneUpdate) {
      setError('Enter a mobile number or at least a city, state, or postcode to save.');
      return;
    }

    setSaving(true);
    try {
      const profilePayload = {
        ...(hasLocationInput ? { location: payload } : {}),
        ...(trimmedPhone ? { phone: trimmedPhone } : {}),
      };
      const res = await saveUserProfile(token, profilePayload);
      if (res?.user && onProfileUpdated) {
        onProfileUpdated(res.user);
      }
      setStatusNotice('Profile settings saved.');
    } catch (err) {
      setError(err.message || 'Unable to save profile details.');
    } finally {
      setSaving(false);
    }
  };

  const fullName =
    [user?.fname, user?.mname, user?.lname].filter(Boolean).join(' ') ||
    user?.email ||
    'Member';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-location-title"
    >
      <div className="modal-card modal-card--compact">
        <div className="modal-header">
          <div>
            <h3 id="profile-location-title">Profile &amp; Location</h3>
            <p className="modal-subtitle">
              {fullName} · {user?.email}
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

        <div className="location-detect-box">
          <div className="location-detect-box__copy">
            <strong>
              <MapPin size={15} /> Browser Location Detection
            </strong>
            <span>
              Detects city, state, country, and postcode using your browser and
              BigDataCloud reverse geocoding, or edit manually below.
            </span>
          </div>
          <button
            type="button"
            className="btn-detect-location"
            onClick={handleDetectLocation}
            disabled={detecting || saving}
          >
            {detecting ? (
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
        </div>

        <form className="modal-form" onSubmit={handleSaveManual} noValidate>
          <div className="modal-grid-2">
            <div className="field-group">
              <label htmlFor="loc-city" className="field-label">
                City
              </label>
              <div className="input-shell">
                <input
                  id="loc-city"
                  type="text"
                  className="text-input"
                  value={city}
                  onChange={handleManualChange(setCity)}
                  placeholder="Bengaluru"
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="loc-state" className="field-label">
                State
              </label>
              <div className="input-shell">
                <input
                  id="loc-state"
                  type="text"
                  className="text-input"
                  value={stateName}
                  onChange={handleManualChange(setStateName)}
                  placeholder="Karnataka"
                />
              </div>
            </div>
          </div>

          <div className="modal-grid-2">
            <div className="field-group">
              <label htmlFor="loc-postcode" className="field-label">
                Postcode / PIN
              </label>
              <div className="input-shell">
                <input
                  id="loc-postcode"
                  type="text"
                  className="text-input"
                  value={postcode}
                  onChange={handleManualChange(setPostcode)}
                  placeholder="560001"
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="loc-country" className="field-label">
                Country
              </label>
              <div className="input-shell">
                <input
                  id="loc-country"
                  type="text"
                  className="text-input"
                  value={country}
                  onChange={handleManualChange(setCountry)}
                  placeholder="India"
                />
              </div>
            </div>
          </div>

          <div className="field-group">
            <label htmlFor="profile-phone" className="field-label">
              Linked Mobile Phone (for phone bill fetch)
            </label>
            <div className="input-shell">
              <input
                id="profile-phone"
                type="tel"
                className="text-input"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setError('');
                  setStatusNotice('');
                }}
                placeholder="+91 7892985428"
              />
            </div>
          </div>

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}

          {statusNotice && !error && (
            <p className="location-success-note" role="status">
              <CheckCircle2 size={14} />
              <span>{statusNotice}</span>
            </p>
          )}

          <div className="modal-actions">
            <button type="button" className="btn-inline-edit" onClick={onClose}>
              Close
            </button>
            <button
              type="submit"
              className="btn-add-warranty"
              disabled={saving || detecting}
            >
              {saving && <Loader2 className="spin" size={14} />}
              <span>{saving ? 'Saving...' : 'Save Location'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
