import express from 'express';
import { getServerConfig } from '../config.js';
import { createSessionMiddleware } from '../middleware/authMiddleware.js';
import { sanitizeReminderPreferences } from '../store/dbStore.js';

/**
 * Authenticated reminder schedule, delivery history,
 * and backend/admin sweep routes (`/api/reminders/*`).
 */
export function createReminderRouter({ dbStore, reminderScheduler }) {
  const router = express.Router();
  router.use(createSessionMiddleware());

  const handleGetSchedule = async (req, res) => {
    const config = getServerConfig();
    const user = await dbStore.findUserByEmail(req.userEmail);
    const preferences = sanitizeReminderPreferences({
      autoRemind: user?.reminderPreferences?.autoRemind !== false,
      reminderOffsetsDays: config.reminderOffsetsDays,
    });
    const history = await dbStore.listReminderLogs(req.userEmail, 50);
    const upcoming = reminderScheduler
      ? await reminderScheduler.getScheduledForUser(req.userEmail)
      : [];

    return res.json({
      success: true,
      schedule: {
        autoEnabled: config.reminderAutoEnabled,
        reminderOffsetsDays: config.reminderOffsetsDays,
        reminderCustomDates: config.reminderCustomDates,
        intervalMs: config.reminderCheckIntervalMs,
      },
      preferences,
      upcoming,
      history,
      scheduler: reminderScheduler ? reminderScheduler.getStatus() : { active: false },
    });
  };

  router.get('/preferences', handleGetSchedule);
  router.get('/schedule', handleGetSchedule);

  router.put('/preferences', async (req, res) => {
    const updatedUser = await dbStore.updateUserReminderPreferences(
      req.userEmail,
      req.body || {}
    );
    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: 'User profile not found.',
      });
    }

    const upcoming = reminderScheduler
      ? await reminderScheduler.getScheduledForUser(req.userEmail)
      : [];
    const history = await dbStore.listReminderLogs(req.userEmail, 50);

    return res.json({
      success: true,
      preferences: updatedUser.reminderPreferences,
      upcoming,
      history,
      message: 'Reminder preferences saved.',
    });
  });

  router.get('/history', async (req, res) => {
    const history = await dbStore.listReminderLogs(req.userEmail, 50);
    return res.json({ success: true, history });
  });

  router.post('/run-now', async (req, res) => {
    if (!reminderScheduler) {
      return res.status(503).json({
        success: false,
        message: 'Reminder scheduler unavailable.',
      });
    }

    const scopeAll = Boolean(req.body?.allUsers);
    const sweep = await reminderScheduler.runSweep({
      ownerEmail: scopeAll ? null : req.userEmail,
    });
    const history = await dbStore.listReminderLogs(req.userEmail, 50);
    const upcoming = await reminderScheduler.getScheduledForUser(req.userEmail);

    return res.status(200).json({
      success: true,
      ...sweep,
      upcoming,
      history,
      message: `Automated check finished: ${sweep.summary.sent} sent, ${sweep.summary.skipped} skipped, ${sweep.summary.failed} failed.`,
    });
  });

  return router;
}
