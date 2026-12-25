import { scanGmailForWarranties } from './gmailWarrantyScanner.js';

/**
 * Tracks per-user Gmail warranty scan status and executes scans
 * cleanly (either asynchronously in background or awaited for immediate UI updates).
 */
export function createScanJobManager({
  dbStore,
  scanner = scanGmailForWarranties,
} = {}) {
  const states = new Map();

  function getStatus(ownerEmail) {
    const key = String(ownerEmail || '').trim().toLowerCase();
    return (
      states.get(key) || {
        status: 'idle', // idle | scanning | completed | failed | scope_required
        totalScanned: 0,
        addedCount: 0,
        duplicateCount: 0,
        filteredOutCount: 0,
        skipped: [],
        error: '',
        updatedAt: null,
      }
    );
  }

  function markScopeRequired(ownerEmail, error = '') {
    const key = String(ownerEmail || '').trim().toLowerCase();
    const existing = states.get(key);
    if (!error && existing && (existing.status === 'scanning' || existing.status === 'completed')) {
      return existing;
    }
    const next = {
      status: 'scope_required',
      totalScanned: 0,
      addedCount: 0,
      duplicateCount: 0,
      filteredOutCount: 0,
      skipped: [],
      error,
      updatedAt: new Date().toISOString(),
    };
    states.set(key, next);
    return next;
  }

  async function executeScan({ ownerEmail, accessToken, daysBack = 365, maxResults = 20 }) {
    const key = String(ownerEmail || '').trim().toLowerCase();
    try {
      const result = await scanner({ accessToken, daysBack, maxResults });
      const persisted = dbStore
        ? await dbStore.upsertScannedWarranties(key, result.warranties)
        : { addedCount: result.warranties.length, duplicateCount: 0, enrichedCount: 0 };

      const completedState = {
        status: 'completed',
        totalScanned: result.totalScanned,
        addedCount: persisted.addedCount,
        duplicateCount: persisted.duplicateCount,
        enrichedCount: persisted.enrichedCount || 0,
        filteredOutCount: result.filteredOutCount,
        skipped: Array.isArray(result.skipped) ? result.skipped.slice(0, 15) : [],
        error: '',
        updatedAt: new Date().toISOString(),
      };
      console.log(
        `[gmail-scan] Persisted for ${key}: added=${persisted.addedCount}, duplicatesSkipped=${persisted.duplicateCount}, enriched=${persisted.enrichedCount || 0}`
      );
      states.set(key, completedState);
      return completedState;
    } catch (err) {
      const needsScope = err.statusCode === 401 || err.statusCode === 403;
      const errMessage =
        err.message ||
        'Unable to scan Gmail right now. Reconnect Gmail and try again.';

      console.error(
        `[gmail-scan] Failed for ${key} (status=${err.statusCode || 500}): ${errMessage}`
      );

      const failedState = {
        status: needsScope ? 'scope_required' : 'failed',
        totalScanned: 0,
        addedCount: 0,
        duplicateCount: 0,
        filteredOutCount: 0,
        skipped: [],
        error: errMessage,
        updatedAt: new Date().toISOString(),
      };
      states.set(key, failedState);
      return failedState;
    }
  }

  function startBackgroundScan({
    ownerEmail,
    accessToken,
    daysBack = 365,
    maxResults = 20,
  }) {
    const key = String(ownerEmail || '').trim().toLowerCase();
    if (!accessToken) {
      return markScopeRequired(key);
    }

    const scanningState = {
      status: 'scanning',
      totalScanned: 0,
      addedCount: 0,
      duplicateCount: 0,
      filteredOutCount: 0,
      skipped: [],
      error: '',
      updatedAt: new Date().toISOString(),
    };
    states.set(key, scanningState);

    setImmediate(() => {
      executeScan({ ownerEmail: key, accessToken, daysBack, maxResults });
    });

    return scanningState;
  }

  async function runScanAndWait({
    ownerEmail,
    accessToken,
    daysBack = 365,
    maxResults = 20,
  }) {
    const key = String(ownerEmail || '').trim().toLowerCase();
    if (!accessToken) {
      return markScopeRequired(key, 'Grant read-only Gmail access to scan for warranty bills.');
    }

    states.set(key, {
      status: 'scanning',
      totalScanned: 0,
      addedCount: 0,
      duplicateCount: 0,
      filteredOutCount: 0,
      skipped: [],
      error: '',
      updatedAt: new Date().toISOString(),
    });

    return executeScan({ ownerEmail: key, accessToken, daysBack, maxResults });
  }

  return {
    getStatus,
    markScopeRequired,
    startBackgroundScan,
    runScanAndWait,
    scanGmail: (params) => scanner(params),
  };
}
