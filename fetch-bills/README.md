# Warranzy — Fetch Bills Module

Standalone modular Gmail warranty bill fetcher and structured extractor for **Warranzy**.

## Features
- **Targeted Gmail Query (`server/services/warrantyFilter.js`):** Queries Gmail using warranty-focused terms (`warranty`, `"warranty period"`, `"months warranty"`, `"years warranty"`, `"serial number"`, `"model no"`, `invoice`/`bill`/`receipt`/`order`) excluding promotions and social tabs.
- **Noise Rejection:** Filters out newsletters, digests, food/ticket receipts, and trading/bank statements without explicit warranty coverage.
- **Warranty-Only Extraction (`server/services/warrantyExtractor.js`):** Strips HTML, promotional banners, and legal disclaimers, returning strictly `productName`, `brand`, `category`, `purchaseDate`, `warrantyDurationMonths`, `expiryDate`, `computedExpiryDate`, `invoiceNumber`, `orderId`, `serialOrModel`, `sourceDate`, `status` (`active`, `expiring_soon`, `expired`), and `daysRemaining`.
- **Gmail OAuth (`gmail.readonly`):** Connects directly via Google Identity Services using `VITE_GOOGLE_CLIENT_ID`, plus a built-in **Test Sample Inbox** and **Paste Email** tester.

## Running Locally

```bash
cd fetch-bills
npm install
cp .env.example .env   # Set VITE_GOOGLE_CLIENT_ID
npm run server         # Express API on http://localhost:4001
npm run dev            # Vite UI on http://localhost:5174
```

## Tests & Build

```bash
npm test
npm run build
```
