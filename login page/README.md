# Warranzy — Auth & Multi-Source Bill Warranty Tracker

Fullstack React/Vite + Express application for **Warranzy**, combining dual-channel OTP authentication (Brevo Email + Brevo/Mock SMS), Google Sign-In (`gmail.readonly` & profile location detection), multi-source warranty bill extraction, receipt preview/download, and Brevo expiry reminder alerts.

## Folder Structure

```text
.
├── .env.example                 # Environment template (copy to .env)
├── index.html                   # Vite HTML entrypoint
├── package.json                 # Scripts: dev, server, build, test, test:preflight
├── vite.config.js               # Vite config & /api proxy to :4000
├── server/
│   ├── index.js                 # Express startup (:4000) & dotenv bootstrap
│   ├── app.js                   # Express app factory, CORS, GET / & /api/health
│   ├── config.js                # Validated runtime config from .env
│   ├── otpService.test.js       # Unit & integration tests (node --test)
│   ├── preflightBillParser.test.js # Repeatable PDF/text/image parser pre-flight tests
│   ├── middleware/
│   │   ├── authMiddleware.js    # Bearer & query session token verification
│   │   └── rateLimiter.js       # Sliding-window OTP rate limiter
│   ├── per-bill-action/
│   │   ├── perBillRoutes.js     # Single-item routes (/:id read, create, edit, delete, receipt, reminder)
│   │   └── perBillService.js    # Single-bill enrich, validation, receipt attach & reminder helpers
│   ├── routes/
│   │   ├── authRoutes.js        # OTP send/verify, signup, login, /google, /me, /profile, /location
│   │   ├── reminderRoutes.js    # Automated schedule preferences, history & /run-now sweep
│   │   └── warrantyRoutes.js    # Collection/multi-source routes (list, Gmail scan, extract, forward, demo-seed)
│   ├── services/
│   │   ├── billParser.js        # Unified PDF, HTML/text, image OCR & partial extraction
│   │   ├── brevoMailer.js       # Brevo Email OTP, Transactional SMS & Expiry Reminder emails
│   │   ├── gmailWarrantyScanner.js # Gmail query + PDF/image attachment & phone/order filter
│   │   ├── googleAuthService.js # Google OAuth ID token verification
│   │   ├── merchantIntegrations.js # Official partner/OEM webhook adapter registry
│   │   ├── otpService.js        # CSPRNG OTP issuance, SHA-256 hashing & verification
│   │   ├── pdfTextService.js    # Lightweight FlateDecode PDF & PNG text chunk extractor
│   │   ├── phoneBillService.js  # Phone-linked bill normalization & warranty-only filter
│   │   ├── reminderCopyService.js # AI-optional + category-tailored reminder copy generator
│   │   ├── reminderScheduler.js # Background & on-demand expiry reminder dispatcher with deduplication
│   │   ├── scanJobManager.js    # Background & awaited Gmail scan job tracker
│   │   └── tokenService.js      # HMAC-SHA256 verification/session token signer
│   ├── store/
│   │   ├── dbStore.js           # Persistent JSON & binary receipt store (server/data/)
│   │   └── otpStore.js          # Pluggable OTP hash store with expired-entry pruning
│   └── utils/
│       ├── phoneUtils.js        # Country/local phone variant normalization & text matching
│       └── warrantyUtils.js     # Expiry calculation, urgency tiers & source types
└── src/
    ├── main.jsx                 # React root & styles
    ├── App.jsx                  # Auth / Dashboard session router
    ├── components/
    │   ├── auth/                # SignupForm, LoginForm, OtpVerificationInline, PasswordField, SocialAuthButtons
    │   └── warranty/            # WarranzyDashboard, ImportBillModal, ReminderModal, ProfileLocationModal
    ├── per-bill-action/
    │   ├── perBillApi.js        # Single-item CRUD, receipt URL & reminder toggle API client
    │   ├── WarrantyCard.jsx     # Single-warranty card UI (view/download bill, autoRemind toggle, edit, delete)
    │   ├── WarrantyFormModal.jsx # Add/Edit single-warranty item modal with receipt upload
    │   └── ReceiptPreviewModal.jsx # Single-bill image/PDF viewer & download modal
    ├── constants/
    │   └── countries.js         # Country dial codes (+91 default)
    ├── hooks/
    │   ├── useOtpChannel.js     # Reusable 6-digit OTP & cooldown controller
    │   └── useSignupForm.js     # Signup form reducer & submission state
    ├── services/
    │   ├── authApi.js           # Auth & profile API client
    │   ├── locationService.js   # Browser geolocation + BigDataCloud reverse geocoding
    │   └── warrantyApi.js       # Warranties, Gmail scan, extract/forward, reminders & receipts
    ├── styles/
    │   ├── auth.css             # Glassmorphic auth UI styles
    │   └── dashboard.css        # Dashboard, KPI cards, source pills & modals
    └── utils/
        ├── googleGsi.js         # Google Identity Services & Gmail readonly OAuth helpers
        ├── validation.js        # Name, email, phone & password validation
        └── warranty.js          # Date formatting, categories & status labels
```

## Environment Setup (`.env.example`)

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Key environment variables:
- `PORT=4000` / `CLIENT_ORIGIN=http://localhost:5173`
- `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` — transactional email OTPs & expiry alert reminders.
- `BREVO_SMS_SENDER` & `SMS_OTP_MODE=mock|live` — `mock` logs 6-digit phone OTPs to the backend console for local testing; `live` delivers SMS via Brevo Transactional SMS.
- `OTP_HMAC_SECRET` — secret used for OTP hashing, session JWTs, and HMAC forwarding aliases.
- `GOOGLE_CLIENT_ID` & `VITE_GOOGLE_CLIENT_ID` — Web OAuth Client ID for Google Sign-In & Gmail API access.
- `REMINDER_AUTO_ENABLED`, `REMINDER_OFFSETS_DAYS`, `REMINDER_CUSTOM_DATES`, `REMINDER_CHECK_INTERVAL_MS` — developer-configured reminder schedule (defaults: `true`, `30,7,1,0` days before expiry, empty custom dates, `900000` ms / 15-minute interval).
- `GEMINI_API_KEY` (optional) — generates personalized warranty claim advice for reminder emails, with automatic fallback to category-tailored templates.

## Google OAuth & Gmail Scan Setup

1. Create an OAuth 2.0 **Web application** Client ID in Google Cloud Console and add `http://localhost:5173` under **Authorized JavaScript origins**.
2. Enable the **Gmail API** in your Google Cloud project and add `https://www.googleapis.com/auth/gmail.readonly` to your OAuth consent screen scopes.
3. Paste the Client ID into both `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID` in `.env`.

## Multi-Source Bill Ingestion & Tracking

- **Gmail Scan (`POST /api/warranties/scan-gmail`)**: Queries warranty-bearing invoices/orders in Gmail, extracts text from PDF and image attachments, optionally filters by linked phone number or order reference, and rejects non-warranty mail (food, tickets, newsletters, bank statements).
- **Forward-to-Warranzy (`GET /api/warranties/forwarding-info`, `POST /api/warranties/ingest/forwarded`)**: Provides a per-user HMAC forwarding alias (`bills+<token>@warranzy.app`) and webhook/UI ingestion for forwarded receipt emails.
- **Upload PDF/Image or Paste Text (`POST /api/warranties/extract-bill`)**: Drag-and-drop PDF/PNG/JPG/WEBP receipts or pasted text from any app/store; flags `warrantyFound`, returns partial extracted fields when terms are missing, and attaches uploaded files so cards offer **View / Download Bill**.
- **Phone-Linked Filter & Official Merchant Webhooks (`POST /api/warranties/fetch-phone-bills`, `/ingest/merchant`)**: Unifies Gmail, partner webhooks (`partner_webhook`, `oem_warranty_api`), imported `app_bill` records, and manual entries linked to the user's phone number with automatic deduplication.
- **Automated Expiry Reminders (`/api/reminders/schedule`, `/api/reminders/history`, `POST /api/reminders/run-now`)**: Scheduled background sweeps evaluate warranties against the backend-configured offsets (`REMINDER_OFFSETS_DAYS`) and custom dates (`REMINDER_CUSTOM_DATES`), deduplicate via `sentReminders`, and send personalized Brevo emails automatically to each user's email address. End users view upcoming scheduled reminder dates and delivery logs in the **Reminders** panel without manual email-sending buttons. Opt-in `POST /api/warranties/demo-seed` adds sample warranties for quick demos.

## Running, Tests & Build

```bash
npm run server          # Start Express backend on http://localhost:4000
npm run dev             # Start Vite frontend on http://localhost:5173
npm run test:preflight  # Run focused PDF/text/image parser pre-flight checks
npm test                # Run full backend & integration test suite
npm run build           # Build production Vite bundle into dist/
```
