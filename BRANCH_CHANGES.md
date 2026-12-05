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

## Admin roles, billing and family services
- **Admin roles**: Super Admin, Support (can act on cases, orders, OCR, providers, loans) and Viewer
  (read-only, no audit log). Super Admins add admins (temporary password, changed at first sign-in),
  change roles, turn accounts off and reset them. Sign-in locks for 15 minutes after 5 wrong
  passwords. Optional two-factor sign-in with an authenticator app (RFC 6238 codes, each code once).
- **Billing**: GST tax invoice per payment (sequential number per financial year, CGST+SGST or IGST by
  place of supply; company details from `COMPANY_*`, `GST_SAC_CODE`, `GST_RATE_PCT`,
  `INVOICE_PREFIX`), full or partial refunds through Razorpay (a full refund moves the family to
  Free), and plan changes from the user drawer (complimentary months or back to Free).
- **Content**: advisories and offers can be edited, stopped (expired) and deleted; past-date items
  expire on their own. Providers can be edited and removed.
- **Support**: cases are conversations. Replies reach the family in the app and as a notification;
  internal notes stay internal. The app can reply (`POST /api/app/support/:id/messages`).
- **Health Fund and Emergency Health Loan** (app API `/health-fund`, `/loan-requests`): savings goal
  and entries; loan requests reviewed in the new **Health Loans** tab (submitted → in review →
  referred to a partner → approved, or declined), with the feature waitlist counts.
- **Paging**: users, records, orders, billing, audit log, cases and loans load in pages with "Load
  more" (audit export up to 1000 rows).

## Platform settings and storage (doc M22)
- New **Platform & Storage** tab. Notification templates: turn each type on or off, turn off its push,
  or change its push title and text (system and emergency-link messages cannot be turned off).
- Record categories: show or hide, and set the order the app shows them in (an empty list resets to
  the defaults; at least one must stay on). Nearby discovery: default radius, which place types show,
  and whether curated places show and how many.
- Storage and OCR health: bytes by purpose and storage driver, uploads in the last 24 hours, the
  biggest users, OCR job and record status, records waiting for review and recent failures.
- The app API reads these settings (`/meta`, `/records` categories, `/nearby`), and notifications
  follow the templates. Changes are written to the audit log (`UPDATE_PLATFORM_CONFIG`).

## Mobile app: remaining features and premium redesign
- New screens: profile (photo, health basics, emergency contacts, change phone or email with a code),
  notification inbox, activity log, lab trends, prescriptions, medicine detail (stock, refills,
  stop/complete/resume, dose history), appointment actions, insurance policy detail (renew,
  documents, claims), emergency QR, share detail (extend, access log), server search, health summary.
- Premium design: same brand colours and the same place for every feature; new typography,
  spacing, rounded cards with soft shadows, skeleton loading, illustrated empty and error states,
  bottom sheets, haptics, page transitions, pull to refresh and a Material 3 navigation bar.
- Hindi text for all new screens.

## Testing
- `cd server && npm test` without a database: 34 tests, 33 pass, 1 skipped (the end-to-end suite).
- With MongoDB 7.0 (`MONGO_URI_TEST=mongodb://127.0.0.1:27017/medivault_e2e_test npm test`):
  52 tests, 52 pass, including the admin console test, the test for roles, two-factor,
  invoices, refunds, content, support replies, Health Fund and loans, and the platform settings test.
- Admin console checked in a browser against a seeded local server: sign-in, dashboard, billing,
  bell menu, chart periods, user drawer, orders tab, break-glass refusal and audit log.
