/**
 * Pluggable OTP storage adapter with automatic expired-entry pruning.
 *
 * Implements async get/set/delete methods so you can swap this in-memory store
 * for PostgreSQL, MongoDB, or Redis without changing otpService.js.
 */
export function createMemoryOtpStore(backingMap = new Map()) {
  function pruneExpired(now = Date.now()) {
    for (const [key, record] of backingMap.entries()) {
      if (!record || now > record.expiresAt) {
        backingMap.delete(key);
      }
    }
  }

  // Sweep expired OTP hashes periodically without blocking Node shutdown
  const sweepTimer = setInterval(() => pruneExpired(), 60_000);
  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref();
  }

  return {
    async get(key) {
      const record = backingMap.get(key);
      if (!record) return null;
      if (Date.now() > record.expiresAt) {
        backingMap.delete(key);
        return null;
      }
      return record;
    },
    async set(key, record) {
      if (backingMap.size > 500) {
        pruneExpired();
      }
      backingMap.set(key, record);
    },
    async delete(key) {
      backingMap.delete(key);
    },
    pruneExpired,
    _backingMap: backingMap,
  };
}
