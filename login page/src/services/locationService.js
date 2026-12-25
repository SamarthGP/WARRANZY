const BIGDATACLOUD_REVERSE_GEOCODE_URL =
  'https://api.bigdatacloud.net/data/reverse-geocode-client';

/**
 * Normalize BigDataCloud or manual location fields into a consistent Warranzy location object.
 */
export function normalizeLocationResult(data = {}, coords = {}) {
  const latSource =
    coords.latitude !== undefined ? coords.latitude : data.latitude;
  const lngSource =
    coords.longitude !== undefined ? coords.longitude : data.longitude;

  const latNum =
    latSource !== null && latSource !== undefined && latSource !== ''
      ? Number(latSource)
      : null;
  const lngNum =
    lngSource !== null && lngSource !== undefined && lngSource !== ''
      ? Number(lngSource)
      : null;

  return {
    city: String(data.city || data.locality || '').trim(),
    state: String(data.state || data.principalSubdivision || '').trim(),
    country: String(data.country || data.countryName || '').trim(),
    postcode: String(data.postcode || '').trim(),
    latitude: Number.isFinite(latNum) ? Number(latNum.toFixed(6)) : null,
    longitude: Number.isFinite(lngNum) ? Number(lngNum.toFixed(6)) : null,
  };
}

/**
 * Format a saved location object as a short readable badge label.
 */
export function formatLocationSummary(location) {
  if (!location) return '';
  const primary = [location.city, location.state].filter(Boolean).join(', ');
  const suffix = location.postcode || location.country || '';
  if (primary && suffix && !primary.includes(suffix)) {
    return `${primary} · ${suffix}`;
  }
  return primary || suffix;
}

function getCurrentBrowserPosition(geolocation) {
  if (!geolocation || typeof geolocation.getCurrentPosition !== 'function') {
    return Promise.reject(
      new Error(
        'Geolocation is not supported in this browser. Please enter your location manually.'
      )
    );
  }

  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(
      (position) => resolve(position),
      (err) => {
        if (err?.code === 1) {
          reject(
            new Error(
              'Location permission was denied. Allow access in your browser or enter your city, state, and postcode manually.'
            )
          );
          return;
        }
        if (err?.code === 2) {
          reject(
            new Error(
              'Your position is currently unavailable. Please enter your location manually.'
            )
          );
          return;
        }
        if (err?.code === 3) {
          reject(
            new Error(
              'Location detection timed out. Try again or enter your location manually.'
            )
          );
          return;
        }
        reject(
          new Error(
            err?.message ||
              'Unable to read your browser location. Please enter it manually.'
          )
        );
      },
      {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 60000,
      }
    );
  });
}

/**
 * Detect browser coordinates and reverse-geocode via BigDataCloud into
 * `{ city, state, country, postcode, latitude, longitude }`.
 */
export async function detectBrowserLocation({
  geolocation = typeof navigator !== 'undefined' ? navigator.geolocation : null,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
} = {}) {
  const position = await getCurrentBrowserPosition(geolocation);
  const latitude = position?.coords?.latitude;
  const longitude = position?.coords?.longitude;

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error(
      'Received invalid coordinates from browser geolocation. Enter your location manually.'
    );
  }

  if (!fetchImpl) {
    throw new Error('Network fetch is unavailable in this environment.');
  }

  const url = `${BIGDATACLOUD_REVERSE_GEOCODE_URL}?latitude=${encodeURIComponent(
    latitude
  )}&longitude=${encodeURIComponent(longitude)}&localityLanguage=en`;

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new Error(
      'Network error while resolving your address from BigDataCloud. Check your connection or enter your location manually.'
    );
  }

  if (!response.ok) {
    throw new Error(
      `Reverse geocoding failed (HTTP ${response.status}). Enter your city, state, and postcode manually.`
    );
  }

  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== 'object') {
    throw new Error(
      'Unexpected response from BigDataCloud reverse geocoding. Enter your location manually.'
    );
  }

  return normalizeLocationResult(payload, { latitude, longitude });
}
