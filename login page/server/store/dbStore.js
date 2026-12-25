import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePhoneVariants, phonesMatch } from '../utils/phoneUtils.js';
import {
  areWarrantiesDuplicate,
  calculateExpiryDate,
  mergeWarrantyFields,
  normalizeSourceType,
  resolveDurationFields,
  sanitizeWarrantyIdentifier,
  scoreWarrantyCompleteness,
} from '../utils/warrantyUtils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');

const ALLOWED_RECEIPT_MIME = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['application/pdf', '.pdf'],
]);

const MAX_RECEIPT_BYTES = 3 * 1024 * 1024; // 3 MB cap aligned with bill upload parser

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, hashHex] = storedHash.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function sanitizeCoordinate(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return Number(num.toFixed(6));
}

export function sanitizeLocation(rawLocation) {
  if (!rawLocation || typeof rawLocation !== 'object') return null;

  const city = String(rawLocation.city || rawLocation.locality || '')
    .trim()
    .slice(0, 100);
  const state = String(rawLocation.state || rawLocation.principalSubdivision || '')
    .trim()
    .slice(0, 100);
  const country = String(rawLocation.country || rawLocation.countryName || '')
    .trim()
    .slice(0, 100);
  const postcode = String(rawLocation.postcode || '')
    .trim()
    .slice(0, 24);
  const latitude = sanitizeCoordinate(rawLocation.latitude, -90, 90);
  const longitude = sanitizeCoordinate(rawLocation.longitude, -180, 180);

  if (!city && !state && !postcode && !country) {
    return null;
  }

  return {
    city,
    state,
    country,
    postcode,
    latitude,
    longitude,
    updatedAt: rawLocation.updatedAt || new Date().toISOString(),
  };
}

export const DEFAULT_REMINDER_OFFSETS = [30, 7, 1, 0];

export function sanitizeReminderPreferences(rawPrefs) {
  if (!rawPrefs || typeof rawPrefs !== 'object') {
    return {
      autoRemind: true,
      reminderOffsetsDays: [...DEFAULT_REMINDER_OFFSETS],
    };
  }
  const autoRemind = rawPrefs.autoRemind !== false;
  const rawOffsets = Array.isArray(rawPrefs.reminderOffsetsDays)
    ? rawPrefs.reminderOffsetsDays
    : DEFAULT_REMINDER_OFFSETS;
  const normalizedOffsets = Array.from(
    new Set(
      rawOffsets
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 180)
    )
  ).sort((a, b) => b - a);

  return {
    autoRemind,
    reminderOffsetsDays:
      normalizedOffsets.length > 0 ? normalizedOffsets : [30, 7, 1, 0],
    updatedAt: rawPrefs.updatedAt || new Date().toISOString(),
  };
}

export function sanitizeCustomDates(rawDates) {
  const arr = Array.isArray(rawDates)
    ? rawDates
    : rawDates
      ? [rawDates]
      : [];
  return Array.from(
    new Set(
      arr
        .map((d) => String(d || '').trim())
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    )
  ).sort();
}

function createEmptyDb() {
  return {
    users: [],
    warranties: [],
    phoneBills: [],
    sentReminders: [],
    complaints: [],
  };
}

/**
 * Lightweight persistent JSON + receipt file store.
 * Pass { memoryOnly: true } in unit tests for zero disk side effects.
 */
export function createDbStore({ dataDir = DEFAULT_DATA_DIR, memoryOnly = false } = {}) {
  const dbFilePath = path.join(dataDir, 'warranzy-db.json');
  const uploadsDir = path.join(dataDir, 'uploads');

  let cache = null;
  const memoryReceipts = new Map();
  let writeQueue = Promise.resolve();

  async function loadDb() {
    if (cache) return cache;
    if (memoryOnly) {
      cache = createEmptyDb();
      return cache;
    }

    try {
      const raw = await fs.readFile(dbFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      cache = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        warranties: Array.isArray(parsed.warranties) ? parsed.warranties : [],
        phoneBills: Array.isArray(parsed.phoneBills) ? parsed.phoneBills : [],
        sentReminders: Array.isArray(parsed.sentReminders)
          ? parsed.sentReminders
          : [],
        complaints: Array.isArray(parsed.complaints) ? parsed.complaints : [],
      };
      const cleanup = deduplicateWarrantiesInMemory(cache);
      if (cleanup.changed) {
        for (const orphanFile of cleanup.orphanedReceiptFiles) {
          await deleteReceiptFile(orphanFile);
        }
        await persistDb(cache);
        console.log(
          `[db-store] Cleaned up ${cleanup.removedCount} duplicate warranty record(s) (merged=${cleanup.mergedCount}).`
        );
      }
    } catch {
      cache = createEmptyDb();
    }
    return cache;
  }

  function deduplicateWarrantiesInMemory(db, ownerEmailFilter = null) {
    const normalizedFilter = ownerEmailFilter
      ? String(ownerEmailFilter).trim().toLowerCase()
      : '';

    const targeted = [];
    const untouched = [];
    for (const record of db.warranties) {
      const owner = String(record?.ownerEmail || '').trim().toLowerCase();
      if (!normalizedFilter || owner === normalizedFilter) {
        targeted.push(record);
      } else {
        untouched.push(record);
      }
    }

    // Rank highest-completeness first (then earliest createdAt) so richest record wins
    targeted.sort((a, b) => {
      const scoreDiff = scoreWarrantyCompleteness(b) - scoreWarrantyCompleteness(a);
      if (scoreDiff !== 0) return scoreDiff;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });

    const winners = [];
    const idRedirects = new Map();
    const orphanedReceiptFiles = [];
    let removedCount = 0;
    let changed = false;

    for (const candidate of targeted) {
      const winnerIndex = winners.findIndex((existing) =>
        areWarrantiesDuplicate(existing, candidate)
      );

      if (winnerIndex === -1) {
        const sanitized = mergeWarrantyFields(candidate, null);
        if (sanitized.changed) changed = true;
        winners.push(sanitized.record);
        continue;
      }

      const winner = winners[winnerIndex];
      const merged = mergeWarrantyFields(winner, candidate);
      winners[winnerIndex] = merged.record;
      removedCount += 1;
      changed = true;

      if (candidate.id && winner.id && candidate.id !== winner.id) {
        idRedirects.set(candidate.id, winner.id);
      }
      if (
        candidate.receipt?.fileName &&
        candidate.receipt.fileName !== winners[winnerIndex].receipt?.fileName
      ) {
        orphanedReceiptFiles.push(candidate.receipt.fileName);
      }
    }

    if (idRedirects.size > 0 && Array.isArray(db.sentReminders)) {
      for (const entry of db.sentReminders) {
        const replacement = idRedirects.get(entry.warrantyId);
        if (replacement) {
          entry.warrantyId = replacement;
        }
      }
    }

    if (changed) {
      db.warranties = [...untouched, ...winners];
    }

    return {
      changed,
      removedCount,
      keptCount: winners.length,
      mergedCount: idRedirects.size,
      orphanedReceiptFiles,
    };
  }

  async function deduplicateWarranties(ownerEmail = null) {
    const db = await loadDb();
    const result = deduplicateWarrantiesInMemory(db, ownerEmail);
    if (result.changed) {
      for (const orphanFile of result.orphanedReceiptFiles) {
        await deleteReceiptFile(orphanFile);
      }
      await persistDb(db);
    }
    return {
      removedCount: result.removedCount,
      keptCount: result.keptCount,
      mergedCount: result.mergedCount,
      changed: result.changed,
    };
  }

  function persistDb(snapshot) {
    if (memoryOnly) return Promise.resolve();
    const serialized = JSON.stringify(snapshot, null, 2);
    writeQueue = writeQueue.then(async () => {
      await fs.mkdir(dataDir, { recursive: true });
      const tmpPath = `${dbFilePath}.${process.pid}.tmp`;
      await fs.writeFile(tmpPath, serialized, 'utf8');
      await fs.rename(tmpPath, dbFilePath);
    });
    return writeQueue;
  }

  function toPublicUser(user) {
    if (!user) return null;
    const { passwordHash: _ignored, ...safeUser } = user;
    return safeUser;
  }

  async function findUserByEmail(email) {
    const db = await loadDb();
    const normalized = String(email || '').trim().toLowerCase();
    return db.users.find((u) => u.email === normalized) || null;
  }

  async function findUserByForwardingToken(token, computeTokenFn) {
    const cleanToken = String(token || '').trim().toLowerCase();
    if (!cleanToken || typeof computeTokenFn !== 'function') return null;
    const db = await loadDb();
    return (
      db.users.find((u) => computeTokenFn(u.email) === cleanToken) || null
    );
  }

  async function findUserByIdentifier(identifier) {
    const db = await loadDb();
    const clean = String(identifier || '').trim();
    const lower = clean.toLowerCase();
    const digits = clean.replace(/\D/g, '').replace(/^0+/, '');

    return (
      db.users.find(
        (u) =>
          u.email === lower ||
          (digits && u.phone.replace(/\D/g, '').endsWith(digits))
      ) || null
    );
  }

  async function createUser({ fname, mname, lname, email, phone, password, location }) {
    const db = await loadDb();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (db.users.some((u) => u.email === normalizedEmail)) {
      const err = new Error('An account with this email already exists.');
      err.statusCode = 409;
      throw err;
    }

    const normalizedLocation = sanitizeLocation(location);

    const user = {
      id: `usr_${crypto.randomUUID().slice(0, 8)}`,
      fname: String(fname || '').trim(),
      mname: mname ? String(mname).trim() : null,
      lname: String(lname || '').trim(),
      email: normalizedEmail,
      phone: String(phone || '').trim(),
      passwordHash: hashPassword(password),
      location: normalizedLocation,
      reminderPreferences: sanitizeReminderPreferences(),
      emailVerified: true,
      phoneVerified: true,
      createdAt: new Date().toISOString(),
    };

    db.users.push(user);
    await persistDb(db);
    return toPublicUser(user);
  }

  async function updateUserLocation(email, rawLocation) {
    const db = await loadDb();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const user = db.users.find((u) => u.email === normalizedEmail);
    if (!user) return null;

    const normalizedLocation = sanitizeLocation({
      ...rawLocation,
      updatedAt: new Date().toISOString(),
    });
    if (!normalizedLocation) {
      const err = new Error('Provide at least city, state, or postcode.');
      err.statusCode = 400;
      throw err;
    }

    user.location = normalizedLocation;
    user.updatedAt = new Date().toISOString();
    await persistDb(db);
    return toPublicUser(user);
  }

  async function updateUserProfile(email, { location, phone } = {}) {
    const db = await loadDb();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const user = db.users.find((u) => u.email === normalizedEmail);
    if (!user) return null;

    if (location !== undefined) {
      const normalizedLocation = sanitizeLocation({
        ...location,
        updatedAt: new Date().toISOString(),
      });
      if (!normalizedLocation) {
        const err = new Error('Provide at least city, state, or postcode.');
        err.statusCode = 400;
        throw err;
      }
      user.location = normalizedLocation;
    }

    if (phone !== undefined) {
      const variants = normalizePhoneVariants(phone);
      if (!variants) {
        const err = new Error('Enter a valid phone number.');
        err.statusCode = 400;
        throw err;
      }
      user.phone = variants.formatted;
    }

    user.updatedAt = new Date().toISOString();
    await persistDb(db);
    return toPublicUser(user);
  }

  async function updateUserReminderPreferences(email, rawPrefs) {
    const db = await loadDb();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const user = db.users.find((u) => u.email === normalizedEmail);
    if (!user) return null;

    user.reminderPreferences = sanitizeReminderPreferences({
      ...rawPrefs,
      updatedAt: new Date().toISOString(),
    });
    user.updatedAt = new Date().toISOString();
    await persistDb(db);
    return toPublicUser(user);
  }

  async function listAllUsers() {
    const db = await loadDb();
    return db.users.map(toPublicUser);
  }

  async function hasSentReminder({ ownerEmail, warrantyId, milestoneKey }) {
    const db = await loadDb();
    const normalizedEmail = String(ownerEmail || '').trim().toLowerCase();
    return db.sentReminders.some(
      (entry) =>
        entry.ownerEmail === normalizedEmail &&
        entry.warrantyId === warrantyId &&
        entry.milestoneKey === milestoneKey &&
        entry.status === 'sent'
    );
  }

  async function recordReminderAttempt(entry) {
    const db = await loadDb();
    const log = {
      id: `rem_${crypto.randomUUID().slice(0, 8)}`,
      userId: entry.userId || '',
      ownerEmail: String(entry.ownerEmail || '').trim().toLowerCase(),
      warrantyId: entry.warrantyId || '',
      productName: String(entry.productName || '').slice(0, 100),
      milestoneKey: String(entry.milestoneKey || 'manual'),
      triggerType: entry.triggerType || 'offset',
      status: entry.status || 'sent',
      recipient: String(entry.recipient || '').trim().toLowerCase(),
      subject: String(entry.subject || '').slice(0, 160),
      aiGenerated: Boolean(entry.aiGenerated),
      error: entry.error ? String(entry.error).slice(0, 260) : '',
      triggeredAt: entry.triggeredAt || new Date().toISOString(),
    };
    db.sentReminders.unshift(log);
    if (db.sentReminders.length > 500) {
      db.sentReminders.length = 500;
    }
    await persistDb(db);
    return log;
  }

  async function listReminderLogs(ownerEmail, limit = 50) {
    const db = await loadDb();
    const normalizedEmail = String(ownerEmail || '').trim().toLowerCase();
    return db.sentReminders
      .filter((entry) => entry.ownerEmail === normalizedEmail)
      .slice(0, limit);
  }

  async function updateUserPassword(email, newPassword) {
    const db = await loadDb();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const user = db.users.find((u) => u.email === normalizedEmail);
    if (!user) return false;
    user.passwordHash = hashPassword(newPassword);
    user.updatedAt = new Date().toISOString();
    await persistDb(db);
    return true;
  }

  async function findOrCreateGoogleUser({ sub, email, name, picture }) {
    const db = await loadDb();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    let user = db.users.find((u) => u.email === normalizedEmail);

    if (user) {
      user.googleSub = sub;
      if (picture) user.picture = picture;
      user.emailVerified = true;
      user.updatedAt = new Date().toISOString();
      await persistDb(db);
      return { user: toPublicUser(user), isNewUser: false };
    }

    const nameParts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const fname = nameParts[0] || normalizedEmail.split('@')[0];
    const lname = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

    user = {
      id: `usr_${crypto.randomUUID().slice(0, 8)}`,
      fname,
      mname: null,
      lname,
      email: normalizedEmail,
      phone: '',
      picture: picture || '',
      googleSub: sub,
      authProvider: 'google',
      passwordHash: null,
      location: null,
      emailVerified: true,
      phoneVerified: false,
      createdAt: new Date().toISOString(),
    };

    db.users.push(user);
    await persistDb(db);
    return { user: toPublicUser(user), isNewUser: true };
  }

  async function saveReceiptFile(warrantyId, receipt) {
    if (!receipt || !receipt.dataUrl) return null;
    const match = /^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/.exec(receipt.dataUrl);
    if (!match) {
      const err = new Error('Invalid receipt file encoding.');
      err.statusCode = 400;
      throw err;
    }

    const mimeType = match[1].toLowerCase();
    const ext = ALLOWED_RECEIPT_MIME.get(mimeType);
    if (!ext) {
      const err = new Error('Receipt must be a PNG, JPG, WEBP image or PDF.');
      err.statusCode = 400;
      throw err;
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > MAX_RECEIPT_BYTES) {
      const err = new Error('Receipt file size must be 2 MB or smaller.');
      err.statusCode = 400;
      throw err;
    }

    const fileName = `${warrantyId}${ext}`;
    if (memoryOnly) {
      memoryReceipts.set(fileName, { buffer, mimeType });
    } else {
      await fs.mkdir(uploadsDir, { recursive: true });
      await fs.writeFile(path.join(uploadsDir, fileName), buffer);
    }

    return {
      fileName,
      originalName: String(receipt.name || `receipt${ext}`).slice(0, 120),
      mimeType,
      sizeBytes: buffer.length,
    };
  }

  async function deleteReceiptFile(fileName) {
    if (!fileName) return;
    if (memoryOnly) {
      memoryReceipts.delete(fileName);
      return;
    }
    await fs.unlink(path.join(uploadsDir, fileName)).catch(() => {});
  }

  async function readReceiptFile(fileName) {
    if (!fileName) return null;
    if (memoryOnly) {
      return memoryReceipts.get(fileName) || null;
    }
    try {
      const buffer = await fs.readFile(path.join(uploadsDir, fileName));
      return { buffer };
    } catch {
      return null;
    }
  }

  async function listWarranties(ownerEmail) {
    const db = await loadDb();
    const normalized = String(ownerEmail || '').trim().toLowerCase();
    return db.warranties
      .filter((w) => w.ownerEmail === normalized)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  }

  async function getWarrantyById(ownerEmail, id) {
    const db = await loadDb();
    const normalized = String(ownerEmail || '').trim().toLowerCase();
    return (
      db.warranties.find((w) => w.id === id && w.ownerEmail === normalized) || null
    );
  }

  async function listWarrantiesByPhone(ownerEmail, phoneVariants) {
    const db = await loadDb();
    const normalizedOwner = String(ownerEmail || '').trim().toLowerCase();
    return db.warranties
      .filter((w) => {
        if (w.phoneNumber && phonesMatch(w.phoneNumber, phoneVariants)) {
          return w.ownerEmail === normalizedOwner || !w.ownerEmail;
        }
        return false;
      })
      .sort((a, b) => String(a.expiryDate || '').localeCompare(String(b.expiryDate || '')));
  }

  async function listPhoneBills(phoneVariants) {
    const db = await loadDb();
    return db.phoneBills.filter((bill) => {
      if (!bill?.phoneNumber) return false;
      return phonesMatch(bill.phoneNumber, phoneVariants);
    });
  }

  async function upsertPhoneBills(bills = []) {
    const db = await loadDb();
    const existingIds = new Set(db.phoneBills.map((b) => b.id).filter(Boolean));
    let addedCount = 0;

    for (const raw of bills) {
      if (!raw || typeof raw !== 'object') continue;
      const variants = normalizePhoneVariants(raw.phoneNumber);
      const id = String(raw.id || `bill_${crypto.randomUUID().slice(0, 8)}`);
      if (existingIds.has(id)) continue;

      db.phoneBills.push({
        ...raw,
        id,
        phoneNumber: variants ? variants.formatted : String(raw.phoneNumber || '').trim(),
        sourceType: raw.sourceType || 'app_bill',
        importedAt: new Date().toISOString(),
      });
      existingIds.add(id);
      addedCount += 1;
    }

    if (addedCount > 0) {
      await persistDb(db);
    }
    return { addedCount };
  }

  async function createWarranty(ownerEmail, data, receipt) {
    const db = await loadDb();
    const id = `war_${crypto.randomUUID().slice(0, 8)}`;
    const receiptMeta = await saveReceiptFile(id, receipt);

    const record = {
      id,
      ownerEmail: String(ownerEmail || '').trim().toLowerCase(),
      productName: data.productName,
      category: data.category,
      brand: data.brand,
      phoneNumber: data.phoneNumber || '',
      sourceType: normalizeSourceType(data.sourceType, 'manual'),
      purchaseDate: data.purchaseDate,
      durationValue: data.durationValue,
      durationUnit: data.durationUnit,
      warrantyDurationMonths:
        data.warrantyDurationMonths ||
        (data.durationUnit === 'years'
          ? Number(data.durationValue) * 12
          : Number(data.durationValue)),
      expiryDate: data.expiryDate,
      computedExpiryDate: data.computedExpiryDate || data.expiryDate,
      invoiceNumber: sanitizeWarrantyIdentifier(data.invoiceNumber),
      orderId: sanitizeWarrantyIdentifier(data.orderId),
      serialOrModel: sanitizeWarrantyIdentifier(data.serialOrModel || data.serialNumber),
      serialNumber: sanitizeWarrantyIdentifier(data.serialNumber || data.serialOrModel),
      sellerName: data.sellerName || '',
      amountPaid: data.amountPaid || '',
      warrantySource: data.warrantySource || 'manual',
      sourceEmailId: data.sourceEmailId || '',
      sourceBillId: data.sourceBillId || '',
      autoRemind: data.autoRemind !== false,
      reminderOffsetsDays: Array.isArray(data.reminderOffsetsDays)
        ? sanitizeReminderPreferences({
            reminderOffsetsDays: data.reminderOffsetsDays,
          }).reminderOffsetsDays
        : null,
      customReminderDates: sanitizeCustomDates(
        data.customReminderDates ?? data.customReminderDate
      ),
      notes: data.notes || '',
      receipt: receiptMeta,
      claimHistory: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.warranties.push(record);
    await persistDb(db);
    return record;
  }

  async function upsertScannedWarranties(ownerEmail, scannedItems = []) {
    const db = await loadDb();
    const normalizedOwner = String(ownerEmail || '').trim().toLowerCase();
    const existingForUser = db.warranties.filter(
      (w) => w.ownerEmail === normalizedOwner
    );

    let addedCount = 0;
    let duplicateCount = 0;
    let enrichedCount = 0;
    const addedItems = [];
    const enrichedItems = [];

    for (const rawItem of scannedItems) {
      if (!rawItem || typeof rawItem !== 'object') continue;

      const cleanOrderId = sanitizeWarrantyIdentifier(rawItem.orderId);
      const cleanInvoiceNumber = sanitizeWarrantyIdentifier(rawItem.invoiceNumber);
      const cleanSerial = sanitizeWarrantyIdentifier(
        rawItem.serialOrModel || rawItem.serialNumber
      );

      const normalizedItem = {
        ...rawItem,
        ownerEmail: normalizedOwner,
        orderId: cleanOrderId,
        invoiceNumber: cleanInvoiceNumber,
        serialOrModel: cleanSerial,
        serialNumber: cleanSerial,
      };

      const matchedExisting = existingForUser.find((existing) =>
        areWarrantiesDuplicate(existing, normalizedItem)
      );

      if (matchedExisting) {
        duplicateCount += 1;

        let incomingReceipt = null;
        if (!matchedExisting.receipt && rawItem.receipt?.dataUrl) {
          try {
            incomingReceipt = await saveReceiptFile(
              matchedExisting.id,
              rawItem.receipt
            );
          } catch {
            incomingReceipt = null;
          }
        }

        const merged = mergeWarrantyFields(matchedExisting, {
          ...normalizedItem,
          ...(incomingReceipt ? { receipt: incomingReceipt } : {}),
        });
        if (merged.changed) {
          Object.assign(matchedExisting, merged.record);
          enrichedCount += 1;
          enrichedItems.push(matchedExisting);
        }
        continue;
      }

      const id = `war_${crypto.randomUUID().slice(0, 8)}`;
      const emailKey = rawItem.sourceEmailId ? String(rawItem.sourceEmailId) : '';
      const billKey = rawItem.sourceBillId ? String(rawItem.sourceBillId) : '';
      const duration = resolveDurationFields({
        durationValue: rawItem.durationValue,
        durationUnit: rawItem.durationUnit,
        warrantyDurationMonths: rawItem.warrantyDurationMonths,
      });
      const expiry =
        rawItem.computedExpiryDate ||
        rawItem.expiryDate ||
        calculateExpiryDate(
          rawItem.purchaseDate,
          duration.durationValue,
          duration.durationUnit
        ) ||
        rawItem.purchaseDate;
      const sourceType = normalizeSourceType(
        rawItem.sourceType,
        emailKey ? 'gmail' : 'app_bill'
      );

      let receiptMeta = null;
      if (rawItem.receipt?.dataUrl) {
        try {
          receiptMeta = await saveReceiptFile(id, rawItem.receipt);
        } catch {
          receiptMeta = null;
        }
      }

      const record = {
        id,
        ownerEmail: normalizedOwner,
        productName: rawItem.productName,
        category: rawItem.category || 'Other',
        brand: rawItem.brand || 'Unknown',
        phoneNumber: rawItem.phoneNumber || '',
        sourceType,
        purchaseDate: rawItem.purchaseDate,
        durationValue: duration.durationValue,
        durationUnit: duration.durationUnit,
        warrantyDurationMonths: duration.warrantyDurationMonths,
        expiryDate: expiry,
        computedExpiryDate: expiry,
        invoiceNumber: cleanInvoiceNumber,
        orderId: cleanOrderId,
        serialOrModel: cleanSerial,
        serialNumber: cleanSerial || cleanInvoiceNumber,
        sellerName: rawItem.sellerName || '',
        amountPaid: rawItem.amountPaid || '',
        warrantySource:
          rawItem.warrantySource ||
          (rawItem.hasExplicitWarranty ? 'invoice_explicit' : 'invoice_explicit'),
        sourceEmailId: emailKey,
        sourceBillId: billKey,
        autoRemind: rawItem.autoRemind !== false,
        reminderOffsetsDays: Array.isArray(rawItem.reminderOffsetsDays)
          ? sanitizeReminderPreferences({
              reminderOffsetsDays: rawItem.reminderOffsetsDays,
            }).reminderOffsetsDays
          : null,
        customReminderDates: sanitizeCustomDates(
          rawItem.customReminderDates ?? rawItem.customReminderDate
        ),
        notes: rawItem.notes || '',
        receipt: receiptMeta,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      db.warranties.push(record);
      existingForUser.push(record);
      addedItems.push(record);
      addedCount += 1;
    }

    if (addedCount > 0 || enrichedCount > 0) {
      await persistDb(db);
    }

    return {
      addedCount,
      duplicateCount,
      enrichedCount,
      addedItems,
      enrichedItems,
    };
  }

  async function updateWarranty(ownerEmail, id, data, receipt, removeReceipt = false) {
    const db = await loadDb();
    const normalized = String(ownerEmail || '').trim().toLowerCase();
    const index = db.warranties.findIndex(
      (w) => w.id === id && w.ownerEmail === normalized
    );
    if (index === -1) return null;

    const existing = db.warranties[index];
    let nextReceipt = existing.receipt;

    if (removeReceipt && existing.receipt?.fileName) {
      await deleteReceiptFile(existing.receipt.fileName);
      nextReceipt = null;
    }

    if (receipt && receipt.dataUrl) {
      if (existing.receipt?.fileName) {
        await deleteReceiptFile(existing.receipt.fileName);
      }
      nextReceipt = await saveReceiptFile(id, receipt);
    }

    const resolvedDuration = resolveDurationFields({
      durationValue: data.durationValue,
      durationUnit: data.durationUnit,
      warrantyDurationMonths: data.warrantyDurationMonths,
    });
    const updated = {
      ...existing,
      productName: data.productName,
      category: data.category,
      brand: data.brand,
      phoneNumber: data.phoneNumber !== undefined ? data.phoneNumber : existing.phoneNumber || '',
      sourceType: data.sourceType || existing.sourceType || 'manual',
      purchaseDate: data.purchaseDate,
      durationValue: resolvedDuration.durationValue,
      durationUnit: resolvedDuration.durationUnit,
      warrantyDurationMonths: resolvedDuration.warrantyDurationMonths,
      expiryDate: data.expiryDate,
      computedExpiryDate: data.expiryDate,
      serialNumber: sanitizeWarrantyIdentifier(data.serialNumber),
      serialOrModel: sanitizeWarrantyIdentifier(data.serialNumber) || sanitizeWarrantyIdentifier(existing.serialOrModel),
      autoRemind:
        data.autoRemind !== undefined ? Boolean(data.autoRemind) : existing.autoRemind !== false,
      reminderOffsetsDays:
        data.reminderOffsetsDays !== undefined
          ? Array.isArray(data.reminderOffsetsDays)
            ? sanitizeReminderPreferences({
                reminderOffsetsDays: data.reminderOffsetsDays,
              }).reminderOffsetsDays
            : null
          : existing.reminderOffsetsDays || null,
      customReminderDates:
        data.customReminderDates !== undefined || data.customReminderDate !== undefined
          ? sanitizeCustomDates(
              data.customReminderDates ?? data.customReminderDate
            )
          : existing.customReminderDates || [],
      notes: data.notes || '',
      receipt: nextReceipt,
      claimHistory: Array.isArray(existing.claimHistory) ? existing.claimHistory : [],
      updatedAt: new Date().toISOString(),
    };

    db.warranties[index] = updated;
    await persistDb(db);
    return updated;
  }

  async function deleteWarranty(ownerEmail, id) {
    const db = await loadDb();
    const normalized = String(ownerEmail || '').trim().toLowerCase();
    const index = db.warranties.findIndex(
      (w) => w.id === id && w.ownerEmail === normalized
    );
    if (index === -1) return false;

    const [removed] = db.warranties.splice(index, 1);
    if (removed.receipt?.fileName) {
      await deleteReceiptFile(removed.receipt.fileName);
    }
    await persistDb(db);
    return true;
  }

  async function recordWarrantyClaim(ownerEmail, warrantyId, claimEntry) {
    const db = await loadDb();
    const normalized = String(ownerEmail || '').trim().toLowerCase();
    const record = db.warranties.find(
      (w) => w.id === warrantyId && w.ownerEmail === normalized
    );
    if (!record) return null;

    if (!Array.isArray(record.claimHistory)) {
      record.claimHistory = [];
    }
    const entry = {
      id: claimEntry.id || `clm_${crypto.randomUUID().slice(0, 8)}`,
      warrantyId,
      toEmail: String(claimEntry.toEmail || '').trim(),
      fromEmail: String(claimEntry.fromEmail || '').trim(),
      subject: String(claimEntry.subject || '').trim().slice(0, 200),
      issueDescription: String(claimEntry.issueDescription || '').trim().slice(0, 1000),
      deliveryMethod: String(claimEntry.deliveryMethod || 'gmail_api'),
      messageId: String(claimEntry.messageId || ''),
      sentAt: claimEntry.sentAt || new Date().toISOString(),
    };
    record.claimHistory.push(entry);
    record.updatedAt = new Date().toISOString();
    await persistDb(db);
    return { record, claim: entry };
  }

  async function createComplaint({
    userId = '',
    userEmail = '',
    userName = '',
    message = '',
    summary = '',
    category = 'general_complaint',
    severity = 'medium',
    pageContext = 'dashboard',
  }) {
    const db = await loadDb();
    if (!Array.isArray(db.complaints)) {
      db.complaints = [];
    }
    const allowedCategories = new Set([
      'bug',
      'ux_feedback',
      'feature_request',
      'billing_sync',
      'general_complaint',
    ]);
    const allowedSeverity = new Set(['low', 'medium', 'high']);

    const entry = {
      id: `cmp_${crypto.randomUUID().slice(0, 8)}`,
      userId: String(userId || '').trim(),
      userEmail: String(userEmail || '').trim().toLowerCase(),
      userName: String(userName || '').trim(),
      message: String(message || '').trim().slice(0, 1500),
      summary: String(summary || message || '').trim().slice(0, 220),
      category: allowedCategories.has(category) ? category : 'general_complaint',
      severity: allowedSeverity.has(severity) ? severity : 'medium',
      pageContext: String(pageContext || 'dashboard').trim().slice(0, 80),
      status: 'open',
      resolutionNote: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.complaints.push(entry);
    if (db.complaints.length > 500) {
      db.complaints = db.complaints.slice(-500);
    }
    await persistDb(db);
    return entry;
  }

  async function listComplaints({ userEmail = '', status = '' } = {}) {
    const db = await loadDb();
    const normEmail = String(userEmail || '').trim().toLowerCase();
    const normStatus = String(status || '').trim().toLowerCase();
    return (db.complaints || [])
      .filter((c) => {
        if (normEmail && c.userEmail !== normEmail) return false;
        if (normStatus && c.status !== normStatus) return false;
        return true;
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async function updateComplaintStatus(id, status, resolutionNote = '') {
    const db = await loadDb();
    const cleanStatus = ['open', 'reviewed', 'resolved'].includes(
      String(status || '').trim().toLowerCase()
    )
      ? String(status).trim().toLowerCase()
      : '';
    if (!cleanStatus) {
      const err = new Error('Complaint status must be open, reviewed, or resolved.');
      err.statusCode = 400;
      throw err;
    }

    const complaint = (db.complaints || []).find((c) => c.id === id);
    if (!complaint) return null;

    complaint.status = cleanStatus;
    if (resolutionNote !== undefined && String(resolutionNote).trim()) {
      complaint.resolutionNote = String(resolutionNote).trim().slice(0, 400);
    }
    complaint.updatedAt = new Date().toISOString();
    await persistDb(db);
    return complaint;
  }

  return {
    toPublicUser,
    findUserByEmail,
    findUserByForwardingToken,
    findUserByIdentifier,
    createUser,
    findOrCreateGoogleUser,
    updateUserLocation,
    updateUserProfile,
    updateUserReminderPreferences,
    updateUserPassword,
    listAllUsers,
    hasSentReminder,
    recordReminderAttempt,
    listReminderLogs,
    listWarranties,
    listWarrantiesByPhone,
    listPhoneBills,
    upsertPhoneBills,
    getWarrantyById,
    createWarranty,
    upsertScannedWarranties,
    deduplicateWarranties,
    updateWarranty,
    deleteWarranty,
    recordWarrantyClaim,
    createComplaint,
    listComplaints,
    updateComplaintStatus,
    readReceiptFile,
  };
}
