import { getServerConfig } from '../config.js';
import {
  DEFAULT_REMINDER_OFFSETS,
  sanitizeCustomDates,
  sanitizeReminderPreferences,
} from '../store/dbStore.js';
import { evaluateWarrantyStatus } from '../utils/warrantyUtils.js';
import { generateReminderEmailCopy } from './reminderCopyService.js';

function isoFromUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDaysToIso(isoDate, deltaDays) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!match) return '';
  const dt = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays)
  );
  return dt.toISOString().slice(0, 10);
}

function diffDaysUtc(laterIso, earlierIso) {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(laterIso || '').trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(earlierIso || '').trim());
  if (!m1 || !m2) return null;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((t1 - t2) / 86_400_000);
}

/**
 * Determine which reminder milestones are currently due for a warranty.
 */
export function findDueMilestones({
  warranty,
  user,
  config = getServerConfig(),
  now = new Date(),
}) {
  if (config?.reminderAutoEnabled === false) {
    return { due: [], reason: 'Global automated reminders disabled' };
  }

  const userPrefs = sanitizeReminderPreferences(user?.reminderPreferences);
  const autoRemind =
    warranty?.autoRemind === false
      ? false
      : warranty?.autoRemind === true
        ? true
        : userPrefs.autoRemind;

  if (!autoRemind) {
    return { due: [], reason: 'Auto-remind disabled' };
  }

  const expiryDate = String(
    warranty?.expiryDate || warranty?.computedExpiryDate || ''
  ).slice(0, 10);
  if (!expiryDate) {
    return { due: [], reason: 'Missing expiry date' };
  }

  const { daysRemaining } = evaluateWarrantyStatus(expiryDate, now);
  const todayIso = isoFromUtcDate(now);
  const defaultOffsets =
    Array.isArray(config?.reminderOffsetsDays) &&
    config.reminderOffsetsDays.length > 0
      ? config.reminderOffsetsDays
      : userPrefs.reminderOffsetsDays;
  const offsets =
    Array.isArray(warranty?.reminderOffsetsDays) &&
    warranty.reminderOffsetsDays.length > 0
      ? sanitizeReminderPreferences({
          reminderOffsetsDays: warranty.reminderOffsetsDays,
        }).reminderOffsetsDays
      : defaultOffsets;

  const due = [];

  // Match the tightest configured offset window covering current daysRemaining
  // (e.g., 5 days left matches offset 7 inside [30, 7, 1, 0])
  if (daysRemaining >= 0) {
    const sortedAsc = [...offsets].sort((a, b) => a - b);
    const matchedOffset = sortedAsc.find((offset) => daysRemaining <= offset);
    if (matchedOffset !== undefined) {
      due.push({
        milestoneKey: `offset:${matchedOffset}`,
        triggerType: 'offset',
        triggerLabel:
          matchedOffset === 0
            ? 'Expiry day reminder'
            : `${matchedOffset}-day reminder window`,
        daysRemaining,
      });
    }
  }

  // Match developer-configured custom dates (REMINDER_CUSTOM_DATES) + per-item custom dates
  const customDates = Array.from(
    new Set([
      ...(Array.isArray(config?.reminderCustomDates)
        ? config.reminderCustomDates
        : []),
      ...sanitizeCustomDates(
        warranty?.customReminderDates ?? warranty?.customReminderDate
      ),
    ])
  ).sort();

  for (const customDate of customDates) {
    const daysSinceCustom = diffDaysUtc(todayIso, customDate);
    if (daysSinceCustom !== null && daysSinceCustom >= 0 && daysSinceCustom <= 7 && daysRemaining >= -1) {
      due.push({
        milestoneKey: `date:${customDate}`,
        triggerType: 'custom_date',
        triggerLabel: `Scheduled date (${customDate})`,
        daysRemaining,
      });
    }
  }

  return { due, reason: due.length ? 'Milestone due' : 'Not within reminder window' };
}

/**
 * Compute upcoming & completed reminder milestones for display in the Reminders panel.
 */
export function buildScheduledPreview({
  warranties = [],
  user,
  sentLogs = [],
  config = getServerConfig(),
  now = new Date(),
}) {
  const userPrefs = sanitizeReminderPreferences(user?.reminderPreferences);
  const sentSet = new Set(
    sentLogs
      .filter((l) => l.status === 'sent')
      .map((l) => `${l.warrantyId}::${l.milestoneKey}`)
  );
  const todayIso = isoFromUtcDate(now);
  const upcoming = [];

  const defaultOffsets =
    Array.isArray(config?.reminderOffsetsDays) &&
    config.reminderOffsetsDays.length > 0
      ? config.reminderOffsetsDays
      : userPrefs.reminderOffsetsDays || DEFAULT_REMINDER_OFFSETS;

  for (const warranty of warranties) {
    const autoRemind =
      config?.reminderAutoEnabled === false
        ? false
        : warranty?.autoRemind === false
          ? false
          : warranty?.autoRemind === true
            ? true
            : userPrefs.autoRemind;

    const expiryDate = String(
      warranty?.expiryDate || warranty?.computedExpiryDate || ''
    ).slice(0, 10);
    if (!expiryDate) continue;

    const { daysRemaining } = evaluateWarrantyStatus(expiryDate, now);
    const offsets =
      Array.isArray(warranty?.reminderOffsetsDays) &&
      warranty.reminderOffsetsDays.length > 0
        ? warranty.reminderOffsetsDays
        : defaultOffsets;

    const customDates = Array.from(
      new Set([
        ...(Array.isArray(config?.reminderCustomDates)
          ? config.reminderCustomDates
          : []),
        ...sanitizeCustomDates(
          warranty?.customReminderDates ?? warranty?.customReminderDate
        ),
      ])
    ).sort();

    for (const offset of offsets) {
      const milestoneKey = `offset:${offset}`;
      const scheduledDate = addDaysToIso(expiryDate, -offset);
      const sent = sentSet.has(`${warranty.id}::${milestoneKey}`);
      if (daysRemaining < 0 && !sent) continue;
      upcoming.push({
        warrantyId: warranty.id,
        productName: warranty.productName,
        brand: warranty.brand,
        expiryDate,
        scheduledDate,
        milestoneKey,
        label: offset === 0 ? 'On expiry day' : `${offset}d before expiry`,
        autoRemind,
        sent,
        dueNow: autoRemind && !sent && daysRemaining >= 0 && daysRemaining <= offset,
      });
    }

    for (const customDate of customDates) {
      const milestoneKey = `date:${customDate}`;
      const sent = sentSet.has(`${warranty.id}::${milestoneKey}`);
      const daysSince = diffDaysUtc(todayIso, customDate);
      if (daysSince > 7 && !sent) continue;
      upcoming.push({
        warrantyId: warranty.id,
        productName: warranty.productName,
        brand: warranty.brand,
        expiryDate,
        scheduledDate: customDate,
        milestoneKey,
        label: `Custom (${customDate})`,
        autoRemind,
        sent,
        dueNow:
          autoRemind &&
          !sent &&
          daysSince !== null &&
          daysSince >= 0 &&
          daysSince <= 7,
      });
    }
  }

  return upcoming
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))
    .slice(0, 40);
}

/**
 * Background & on-demand warranty reminder dispatcher with persistent deduplication.
 */
export function createReminderScheduler({
  dbStore,
  mailer,
  getConfig = getServerConfig,
  copyGenerator = generateReminderEmailCopy,
  nowProvider = () => new Date(),
} = {}) {
  let timer = null;
  let running = false;
  let lastSweepAt = null;
  let lastSummary = null;

  async function runSweep({ ownerEmail = null } = {}) {
    if (running) {
      return {
        alreadyRunning: true,
        summary: lastSummary || {
          checkedWarranties: 0,
          sent: 0,
          skipped: 0,
          failed: 0,
        },
        results: [],
      };
    }

    running = true;
    const now = nowProvider();
    const config = getConfig();
    const results = [];
    const summary = {
      checkedWarranties: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
    };

    try {
      let users = [];
      if (ownerEmail) {
        const single = await dbStore.findUserByEmail(ownerEmail);
        if (single) users = [dbStore.toPublicUser(single)];
      } else if (dbStore.listAllUsers) {
        users = await dbStore.listAllUsers();
      }

      for (const user of users) {
        const warranties = await dbStore.listWarranties(user.email);
        for (const warranty of warranties) {
          summary.checkedWarranties += 1;
          const { due } = findDueMilestones({ warranty, user, config, now });
          if (due.length === 0) continue;

          for (const milestone of due) {
            const alreadySent = await dbStore.hasSentReminder({
              ownerEmail: user.email,
              warrantyId: warranty.id,
              milestoneKey: milestone.milestoneKey,
            });

            if (alreadySent) {
              summary.skipped += 1;
              results.push({
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                status: 'skipped',
                reason: 'Already sent for this milestone',
              });
              continue;
            }

            if (!user.email) {
              summary.skipped += 1;
              await dbStore.recordReminderAttempt({
                userId: user.id,
                ownerEmail: user.email,
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                triggerType: milestone.triggerType,
                status: 'skipped',
                recipient: '',
                error: 'User has no verified email address',
              });
              continue;
            }

            const copy = await copyGenerator({
              user,
              warranty,
              daysRemaining: milestone.daysRemaining,
              triggerLabel: milestone.triggerLabel,
              config,
            });

            if (!mailer?.sendWarrantyReminderEmail) {
              const errMsg = 'Warranty reminder mailer unavailable.';
              console.error('[reminderScheduler] Delivery failed:', {
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                recipient: user.email,
                error: errMsg,
              });
              summary.failed += 1;
              await dbStore.recordReminderAttempt({
                userId: user.id,
                ownerEmail: user.email,
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                triggerType: milestone.triggerType,
                status: 'failed',
                recipient: user.email,
                subject: copy.subject,
                aiGenerated: copy.aiGenerated,
                error: errMsg,
              });
              results.push({
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                status: 'failed',
                error: errMsg,
              });
              continue;
            }

            try {
              await mailer.sendWarrantyReminderEmail(
                {
                  toEmail: user.email,
                  userName: [user.fname, user.lname].filter(Boolean).join(' '),
                  warranty: { ...warranty, daysRemaining: milestone.daysRemaining },
                  copy,
                },
                config
              );

              summary.sent += 1;
              await dbStore.recordReminderAttempt({
                userId: user.id,
                ownerEmail: user.email,
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                triggerType: milestone.triggerType,
                status: 'sent',
                recipient: user.email,
                subject: copy.subject,
                aiGenerated: copy.aiGenerated,
              });
              results.push({
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                status: 'sent',
                recipient: user.email,
                subject: copy.subject,
                aiGenerated: copy.aiGenerated,
              });
            } catch (err) {
              const errMsg = err?.message || 'Brevo delivery failed';
              console.error('[reminderScheduler] Delivery failed:', {
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                recipient: user.email,
                code: err?.code || '',
                brevoCode: err?.brevoCode || '',
                statusCode: err?.statusCode || '',
                error: errMsg,
              });
              summary.failed += 1;
              await dbStore.recordReminderAttempt({
                userId: user.id,
                ownerEmail: user.email,
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                triggerType: milestone.triggerType,
                status: 'failed',
                recipient: user.email,
                subject: copy.subject,
                aiGenerated: copy.aiGenerated,
                error: errMsg,
              });
              results.push({
                warrantyId: warranty.id,
                productName: warranty.productName,
                milestoneKey: milestone.milestoneKey,
                status: 'failed',
                recipient: user.email,
                error: errMsg,
              });
            }
          }
        }
      }

      lastSweepAt = now.toISOString();
      lastSummary = summary;
      console.log(
        `[reminder-scheduler] Sweep complete: checked=${summary.checkedWarranties}, sent=${summary.sent}, skipped=${summary.skipped}, failed=${summary.failed}`
      );
      return { alreadyRunning: false, summary, results };
    } finally {
      running = false;
    }
  }

  async function getScheduledForUser(ownerEmail) {
    const user = await dbStore.findUserByEmail(ownerEmail);
    const warranties = await dbStore.listWarranties(ownerEmail);
    const sentLogs = await dbStore.listReminderLogs(ownerEmail, 100);
    return buildScheduledPreview({
      warranties,
      user,
      sentLogs,
      config: getConfig(),
      now: nowProvider(),
    });
  }

  function start({ runInitialSweep = true } = {}) {
    if (timer) return;
    const config = getConfig();
    const intervalMs = config.reminderCheckIntervalMs || 900_000;
    timer = setInterval(() => {
      runSweep().catch((err) => {
        console.error('[reminder-scheduler] Interval error:', err.message);
      });
    }, intervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    if (runInitialSweep) {
      const bootTimer = setTimeout(() => {
        runSweep().catch((err) => {
          console.error('[reminder-scheduler] Initial sweep error:', err.message);
        });
      }, 2000);
      if (typeof bootTimer.unref === 'function') {
        bootTimer.unref();
      }
    }
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getStatus() {
    const config = getConfig();
    return {
      active: Boolean(timer),
      autoEnabled: config.reminderAutoEnabled !== false,
      running,
      intervalMs: config.reminderCheckIntervalMs || 900_000,
      reminderOffsetsDays: config.reminderOffsetsDays || [30, 7, 1, 0],
      reminderCustomDates: config.reminderCustomDates || [],
      aiEnabled: Boolean(config.aiApiKey),
      lastSweepAt,
      lastSummary,
    };
  }

  return {
    start,
    stop,
    runSweep,
    getScheduledForUser,
    getStatus,
  };
}
