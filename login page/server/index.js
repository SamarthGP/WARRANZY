import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Always load .env from project root before reading config or registering routes
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { createApp } = await import('./app.js');
const { getServerConfig } = await import('./config.js');
const { isConfiguredGoogleClientId } = await import('./services/googleAuthService.js');

const config = getServerConfig();

if (config.smsOtpMode === 'live' && (!config.brevoApiKey || !config.brevoSmsSender)) {
  console.error(
    '[auth-server] CONFIGURATION ERROR: SMS_OTP_MODE=live requires BREVO_API_KEY and BREVO_SMS_SENDER in .env. Will not fall back to mock mode.'
  );
}

const app = createApp();

await app.locals.dbStore?.deduplicateWarranties?.();

app.listen(config.port, () => {
  const emailStatus =
    config.brevoApiKey && config.brevoSenderEmail
      ? 'Brevo Email configured'
      : 'Brevo email env vars missing';
  const smsStatus =
    config.smsOtpMode === 'mock'
      ? 'SMS OTP: MOCK'
      : config.brevoApiKey && config.brevoSmsSender
        ? `SMS OTP: LIVE (sender: ${config.brevoSmsSender})`
        : 'SMS OTP: LIVE (MISSING BREVO_API_KEY or BREVO_SMS_SENDER)';
  const googleStatus = isConfiguredGoogleClientId(config.googleClientId)
    ? `Google OAuth: configured (len=${config.googleClientId.length}, suffix=${config.googleClientId.slice(-26)})`
    : 'Google OAuth: NOT configured';
  const aiStatus = config.aiApiKey
    ? `AI: configured (model=${config.aiModel || (config.aiApiKey.startsWith('sk-') ? 'gpt-4o-mini' : 'gemini-3.5-flash-lite')}, len=${config.aiApiKey.length})`
    : 'AI: disabled (deterministic fallback)';
  app.locals.reminderScheduler?.start({ runInitialSweep: true });
  const schedulerStatus = app.locals.reminderScheduler?.getStatus();
  const schedulerNote = schedulerStatus?.active
    ? `Reminders: AUTO (${Math.round(schedulerStatus.intervalMs / 60000)}m)`
    : 'Reminders: OFF';

  console.log(
    `[auth-server] Listening on http://localhost:${config.port} · ${emailStatus} · ${smsStatus} · ${googleStatus} · ${aiStatus} · ${schedulerNote}`
  );
});
