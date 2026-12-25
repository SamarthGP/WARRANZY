# Warranzy Repository Review Guidelines

- Express 5 backend (`login page/server/`) + React 18 / Vite frontend (`login page/src/`).
- Never expose server-side secrets (`BREVO_API_KEY`, `GEMINI_API_KEY`, `OTP_HMAC_SECRET`, `GOOGLE_CLIENT_ID` client secrets) or raw OTPs in client responses or `src/`.
- Warranty claim emails must always send from the authenticated user's own email (`user.email`), never a `@warranzy.app` system address.
- Keep local calendar date comparisons consistent between `server/utils/warrantyUtils.js` and `src/utils/warranty.js`.
