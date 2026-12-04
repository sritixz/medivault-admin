# Branch `feature/end-to-end-integration`

Connects the server to the MediVault Flutter app and finishes the Super Admin console.
The companion app changes are on the same branch name in `medivault-flutter`.

## Mobile API (`/api/app`)
- Full API for the Flutter app: OTP sign-in with refresh tokens and device sessions, family
  members, records (multipart upload, duplicate check, OCR), sharing links with optional PIN,
  medicines and reminders, appointments, insurance, nearby care, notifications and settings,
  plans and payments webhook, offers, medicine orders, DPDP export and account deletion.
- Public share and emergency pages.
- API reference: `docs/MOBILE_API.md`.

## Admin API
- `GET /api/users/:id`: profile, family, signed-in devices and counts. Suspending an account signs
  it out of every device. `POST /api/users/:id/export` returns the real DPDP export.
- Break-glass record access re-checks the admin password; denied attempts are audited. The
  record list no longer returns document text.
- OCR retry re-reads stored documents for app uploads.
- New `/api/orders`: list medicine orders and move them requested → confirmed → dispatched →
  delivered (or cancelled), with an audit entry and a notification to the family.
- Dashboard stats add open orders and 14 days of upload counts.

## Admin console (`client/index.html`)
- Dashboard KPIs, upload chart and activity lists come from the API.
- All API text is HTML-escaped before it is shown.
- User drawer: family, devices with sign-out, suspend/reactivate, JSON export.
- Break-glass asks for the admin password and shows the record.
- New Medicine Orders tab, provider report review, working add-provider form, server-side
  search, real audit CSV export.

## Follow-up fixes
- Plans & Billing cards, the notification bell (failed OCR, new support cases, provider reports,
  waiting orders) and the chart period buttons (today / 7 / 30 days) use live data.
- Payment receipts open as a printable page that saves as PDF.
- Advisories take an expiry date. OCR triage shows the real job and can ask the family to upload
  an unlocked copy (`POST /api/ocr/:id/request-unlock`).
- The sign-in box no longer shows the seeded admin password; signing out reloads the page; a
  banner marks sample data when not signed in.
- The console still works when the CDN icon/chart scripts or browser storage are unavailable.
- `POST /api/providers` only accepts directory fields (new providers start unverified);
  `POST /api/ocr/simulate` is disabled in production.
- New end-to-end test covering the admin routes.

## Testing
- `cd server && npm test` without a database: 33 tests, 32 pass, 1 skipped (the end-to-end suite).
- With MongoDB 7.0 (`MONGO_URI_TEST=mongodb://127.0.0.1:27017/medivault_e2e_test npm test`):
  49 tests, 49 pass, including the new admin console test.
- Admin console checked in a browser against a seeded local server: sign-in, dashboard, billing,
  bell menu, chart periods, user drawer, orders tab, break-glass refusal and audit log.
