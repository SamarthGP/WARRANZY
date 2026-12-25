/**
 * Sliding-window rate limiter for OTP send requests with automatic cleanup
 * so expired buckets do not accumulate in memory.
 */
export function createOtpRateLimiter() {
  const buckets = new Map();
  let lastWindowMs = 900_000;

  function pruneExpired(windowMs = lastWindowMs, now = Date.now()) {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(key);
      } else if (active.length !== timestamps.length) {
        buckets.set(key, active);
      }
    }
  }

  const sweepTimer = setInterval(() => pruneExpired(), 120_000);
  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref();
  }

  function pruneAndCheck(key, maxRequests, windowMs, now = Date.now()) {
    const cutoff = now - windowMs;
    const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxRequests) {
      const oldestActive = timestamps[0];
      const retryAfter = Math.max(1, Math.ceil((oldestActive + windowMs - now) / 1000));
      buckets.set(key, timestamps);
      return { allowed: false, retryAfter, remaining: 0 };
    }

    timestamps.push(now);
    buckets.set(key, timestamps);
    return {
      allowed: true,
      retryAfter: 0,
      remaining: Math.max(0, maxRequests - timestamps.length),
    };
  }

  function consume(keys, { maxRequests, windowSeconds }) {
    const windowMs = windowSeconds * 1000;
    lastWindowMs = windowMs;
    const now = Date.now();
    const acceptedKeys = [];

    if (buckets.size > 500) {
      pruneExpired(windowMs, now);
    }

    for (const key of keys) {
      if (!key) continue;
      const result = pruneAndCheck(key, maxRequests, windowMs, now);
      if (!result.allowed) {
        for (const prevKey of acceptedKeys) {
          const list = buckets.get(prevKey);
          if (list && list.length > 0) list.pop();
        }
        return result;
      }
      acceptedKeys.push(key);
    }

    return { allowed: true, retryAfter: 0 };
  }

  function rollback(keys) {
    for (const key of keys) {
      const list = buckets.get(key);
      if (!list) continue;
      if (list.length > 0) list.pop();
      if (list.length === 0) buckets.delete(key);
    }
  }

  return { consume, rollback, pruneExpired };
}
