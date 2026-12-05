# MediVault Mobile App API (`/api/app`)

The REST API used by the Flutter app (`medivault-flutter`). It runs in the same Express server as the Super Admin console (`/api/*`) and shares its MongoDB database, so users, records, sessions and support tickets created in the app appear in the admin console.

Response field names match the Flutter models in `lib/core/models/` (`MedicalRecord`, `MedicineItem`, `AppointmentItem`, `InsurancePolicy`, `EmergencyProfile`, `FamilyMember`). **All ids are strings** (MongoDB ObjectIds, or slugs such as `vikram` for family members).

## Conventions

| Topic | Rule |
|---|---|
| Base URL | `{SERVER}/api/app` |
| Auth | `Authorization: Bearer <accessToken>` on every route except `/meta`, `/auth/*`, and the public pages |
| Tokens | Access token: JWT, 15 min. Refresh token: opaque, 60 days, **rotated on every refresh** (store the new one each time). |
| Errors | `{ "error": "message", "code"?: "...", ...extra }` with HTTP 400/401/403/404/409/413/429/500 |
| Auth error codes | `TOKEN_EXPIRED` → call `/auth/refresh`; `TOKEN_INVALID` / `SESSION_REVOKED` → sign the user out; `ACCOUNT_SUSPENDED` (403) |
| Family vault (caregiver) | Send `X-Vault-Owner: <ownerUserId>` to act on another user's vault you were granted (view / manage). Without it, requests act on your own vault. |
| Family member scope | `memberId` query or body field (`all` or omitted = every member you can see) |
| Dates / times | Dates `YYYY-MM-DD`, times `HH:mm` (24 h; `9:00` is accepted and stored as `09:00`), in the user's time zone (`settings.timezone`, default `Asia/Kolkata`) |
| App field values | `FamilyMember.age` is always an int (`0` when unknown). `MedicalRecord.type` is `PDF` or `Image`; a record with no file uses the app's default `PDF` and has `hasFile: false`. |
| Paging | `?page=1&limit=50` on list routes; responses name the list (`records`, `events`, `notifications` ...) and paged ones add `page, limit, total` |
| Destructive deletes | Deleting a record, member, medicine or policy needs `?confirm=true` |
| Uploads | `multipart/form-data`, PDF/JPEG/PNG, checked by file signature, encrypted at rest (AES-256-GCM), size and storage-quota limits from `/meta` |

## Sign-in flow

1. `POST /auth/otp/request` `{ "phone": "9876543210" }` or `{ "email": "..." }` → `{ sent, channel, destination, expiresInSec, resendAfterSec }` (in development also `devCode`).
2. `POST /auth/otp/verify` `{ phone|email, code, name?, device: { name, platform, appVersion, deviceId }, pushToken? }` → `{ accessToken, refreshToken, tokenType, expiresIn, sessionId, refreshExpiresAt, user, isNewUser }`. The account is created on first sign-in, with a "Self" family member.
3. On `TOKEN_EXPIRED`: `POST /auth/refresh` `{ refreshToken }` → new token pair.
4. `PUT /auth/push-token` `{ pushToken }` after the FCM token changes. `POST /auth/logout` ends this device's session.

## Route reference

### Meta and account
| Method | Path | Purpose |
|---|---|---|
| GET | `/meta` | Categories, relations, blood groups, medicine frequencies, vital types, nearby categories, upload limits, OTP settings (no auth). Record and nearby categories follow the admin's Platform settings |
| POST | `/auth/otp/request` · `/auth/otp/verify` · `/auth/refresh` · `/auth/logout` | OTP sign-in and sessions |
| PUT | `/auth/push-token` | Register the device's FCM token |
| GET / PATCH | `/me` | Profile (name, DOB, gender, blood group, allergies, conditions, city ...) |
| POST | `/me/contact` · `/me/contact/confirm` | Add or change email/phone with OTP verification |
| PUT / GET / DELETE | `/me/photo` | Profile photo |
| PUT | `/me/emergency-contacts` | Emergency contacts list |
| GET / PATCH | `/me/settings` | Notifications, quiet hours, time zone, language, privacy, app lock flags |
| GET | `/me/sessions` | Signed-in devices |
| DELETE | `/me/sessions/:sessionId` | Sign out one device |
| POST | `/me/sessions/revoke-others` | Sign out all other devices |
| GET | `/me/activity` | Access and activity log |
| GET | `/me/export` | Full data export (JSON) |
| POST / DELETE | `/me/deletion-request` | Request / cancel account deletion |
| POST | `/me/waitlist` | Join a feature waitlist |
| GET | `/home?memberId=` | Home dashboard: greeting, today's doses, upcoming appointments, recent records, alerts, stats |

### Family members
| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/family` | List / add members (plan limit enforced) |
| GET / PATCH | `/family/:memberId` | Member profile |
| DELETE | `/family/:memberId?confirm=true` | Remove a member (Self cannot be removed) |
| PUT / GET | `/family/:memberId/photo` | Member photo |

### Health records
| Method | Path | Purpose |
|---|---|---|
| GET | `/records` | List with filters: `memberId, category, q, bookmarked, important, archived, tags, doctor, facility, from, to, reviewStatus, sort, page, limit` |
| GET | `/records/recent` · `/records/stats` · `/records/tags` | Recent list, per-category counts and storage use, tag list |
| GET | `/records/lab-tests` · `/records/lab-trends?test=` | Lab test names and a test's values over time |
| GET | `/prescriptions` · `/lab-reports` · `/dental` | Category shortcuts (same filters as `/records`) |
| POST | `/records` | Upload (multipart `files[]`, plus `memberId`, `title?`, `category?`, `recordDate?`, `source`, `ocrMode=async\|sync`, `allowDuplicate`). Duplicate files → 409 `DUPLICATE_RECORD`. A password-protected PDF is saved with `passwordProtected: true` and no OCR until an unlocked copy is uploaded. |
| GET / PATCH | `/records/:id` | Detail / edit fields (edited fields are kept when OCR re-runs) |
| DELETE | `/records/:id?confirm=true` | Delete record and its files |
| POST | `/records/:id/confirm` | Accept OCR suggestions (`reviewStatus` → confirmed) |
| POST | `/records/:id/bookmark` · `/archive` · `/important` | Set with `{ value: true\|false }`, or toggle with an empty body |
| GET | `/records/:id/files/:fileId` | Stream a page (`?download=1` to download) |
| POST | `/records/:id/pages` | Add pages |
| PUT | `/records/:id/pages/order` | Reorder pages `{ fileIds: [...] }` |
| DELETE | `/records/:id/pages/:fileId` | Remove a page |
| POST | `/records/:id/versions` | Replace the file and keep the old one as a version |
| POST | `/records/:id/unlocked-copy` | Upload an unlocked copy of a password-protected PDF |
| POST | `/records/:id/ocr/retry` | Re-run OCR |
| PATCH | `/records/:id/ocr` | Edit extracted text / fields |
| PUT | `/records/:id/lab-results` | Replace lab result rows |
| POST | `/records/:id/medicines` | "Add to tracker": create medicines from prescription lines |

### Medicines and doses
| Method | Path | Purpose |
|---|---|---|
| GET | `/medicines?status=&memberId=` | List (active / paused / completed / stopped) |
| GET | `/medicines/today?date=` | Today's dose schedule with taken / missed / upcoming status |
| GET | `/medicines/adherence?days=` | Adherence percentage per medicine and member |
| POST | `/medicines` | Add (frequency, times, food timing, start/end date, stock, refill alert) |
| GET / PATCH | `/medicines/:id` | Detail / edit (reminders re-sync) |
| DELETE | `/medicines/:id?confirm=true` | Delete |
| POST | `/medicines/:id/stop` · `/complete` · `/resume` | Status changes |
| POST / GET / DELETE | `/medicines/:id/doses` | Log taken / skipped dose, history, undo |
| POST | `/medicines/:id/toggle-taken` | App's checkbox: toggle today's dose at a time slot |
| POST | `/medicines/:id/refill` | Add stock |

### Appointments, vaccinations, vitals
| Method | Path | Purpose |
|---|---|---|
| GET | `/appointments?scope=upcoming\|past\|all` | List |
| POST | `/appointments` | Add (reminders 24 h and 2 h before by default, `reminderOffsetsMin`) |
| GET / PATCH / DELETE | `/appointments/:id` | Detail / edit / delete |
| POST | `/appointments/:id/status` | `completed`, `cancelled`, or `rescheduled` with new date/time |
| GET | `/vaccinations?status=` | List (due / overdue / given) |
| POST | `/vaccinations` | Add |
| GET / PATCH / DELETE | `/vaccinations/:id` | Detail / edit / delete |
| POST | `/vaccinations/:id/mark-given` | Record the dose given |
| GET | `/vitals/types` | Vital types and units |
| GET / POST | `/vitals` | List (`type`, `memberId`, `from`, `to`) / add a reading |
| DELETE | `/vitals/:id` | Delete a reading |

### Insurance
| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/insurance` | Policies (renewal reminders 30/7/1 days before expiry) |
| GET / PATCH | `/insurance/:id` | Detail / edit |
| DELETE | `/insurance/:id?confirm=true` | Delete |
| POST | `/insurance/:id/renew` | Record a renewal |
| POST | `/insurance/:id/documents` | Upload policy documents |
| GET / DELETE | `/insurance/:id/documents/:fileId` | Download / delete |
| GET / POST | `/insurance/:id/claims` | Claims |
| PATCH / DELETE | `/insurance/:id/claims/:claimId` | Update status / delete |
| POST | `/insurance/:id/claims/:claimId/documents` | Upload claim documents |
| GET | `/insurance/:id/claims/:claimId/documents/:fileId` | Download |

### Emergency profile and sharing
| Method | Path | Purpose |
|---|---|---|
| GET | `/emergency` | Emergency profiles keyed by `memberId` |
| GET / PUT | `/emergency/:memberId` | Profile (blood group, allergies, conditions, medicines, contacts, doctor, notes, visibility) |
| POST | `/emergency/:memberId/link` | Create the QR/lock-screen link (`?rotate=true` to replace it) |
| DELETE | `/emergency/:memberId/link` | Disable the link |
| POST | `/shares/preview` | Preview exactly what a share would expose |
| POST | `/shares` | Create a time-limited share (`confirm: true` required; optional PIN; returns the URL once) |
| GET | `/shares?status=` · `/shares/:id` | List / detail with view count |
| POST | `/shares/:id/revoke` · `/shares/:id/extend` | Revoke / extend |
| GET | `/summary/:memberId` | Doctor-visit health summary (`?format=html` for a printable page) |
| GET | `/timeline` | Combined health timeline (records, doses, appointments, vaccinations, vitals) |

### Public pages (no auth, rate-limited)
| Method | Path | Purpose |
|---|---|---|
| GET | `/e/:token` · `/api/public/emergency/:token` | Emergency card (HTML / JSON); every view is logged |
| GET | `/s/:token` · `/api/public/shares/:token` | Shared records (HTML / JSON) |
| POST | `/s/:token/unlock` | Enter the share PIN |
| GET | `/s/:token/files/:recordId/:fileId` | View a shared file |

### Search, notifications, reminders
| Method | Path | Purpose |
|---|---|---|
| GET | `/search?q=` | Search records, medicines, appointments, policies, members |
| GET / DELETE | `/search/recent` | Recent searches |
| GET | `/notifications` | Inbox `{ notifications, unread }` |
| POST | `/notifications/read` | Mark read (`{ ids }` or `{ all: true }`) |
| DELETE | `/notifications/:id` | Delete |
| GET / POST | `/reminders` | System and custom reminders |
| POST | `/reminders/:id/pause` · `/resume` · `/snooze` | Control a reminder |
| DELETE | `/reminders/:id` | Delete a custom reminder |
| GET | `/alerts` | Home alerts (low stock, overdue vaccines, expiring policies, pending reviews) |

### Nearby, offers, orders
| Method | Path | Purpose |
|---|---|---|
| GET | `/nearby?lat=&lng=` or `?address=` `&category=&q=&radius=` | Hospitals, clinics, labs, pharmacies, dentists ... (Google Places) |
| GET | `/nearby/categories` · `/nearby/geocode?address=` | Categories / address to coordinates. The default radius, place types and curated places come from the admin's Platform settings |
| GET | `/nearby/places/:placeId` | Place details (phone, hours, map link) |
| POST | `/nearby/report` | Report wrong place information (goes to admin providers queue) |
| GET | `/offers` · POST `/offers/:id/redeem` | Health offers |
| GET / POST | `/medicine-orders` | Medicine order requests (from prescriptions) |
| POST | `/medicine-orders/:id/cancel` | Cancel |

### Plans, caregivers, support
| Method | Path | Purpose |
|---|---|---|
| GET | `/plans` | Current plan, member/storage limits, prices |
| POST | `/plans/checkout` | Create a Razorpay order (`preview` driver in development) |
| POST | `/plans/confirm` | Verify the payment signature and upgrade |
| POST | `/plans/downgrade` | Downgrade at period end |
| POST | `/payments/razorpay/webhook` | Razorpay webhook (signature checked) |
| GET / POST | `/caregivers` | Grants you gave (invite by phone/email, `view` or `manage`, optional member list) |
| PATCH / DELETE | `/caregivers/:id` | Change / revoke a grant |
| GET | `/caregivers/received` | Vaults shared with you |
| POST | `/caregivers/received/:id/accept` · `/decline` | Respond to an invite |
| GET / POST | `/support` · GET `/support/:id` | Support cases. Each case has `messages` (the description first, then replies; internal notes are never sent) and `awaitingReply` |
| POST | `/support/:id/messages` | Family reply `{ body }`; reopens a resolved case |

### Health Fund and Emergency Health Loan
| Method | Path | Purpose |
|---|---|---|
| GET | `/health-fund` | `{ fund: { goalInr, monthlyTargetInr, balanceInr, depositedInr, withdrawnInr, thisMonthInr, progressPct, entries[] } }` |
| PUT | `/health-fund/goal` | `{ goalInr, monthlyTargetInr? }` |
| POST | `/health-fund/entries` | `{ kind: deposit\|withdrawal, amountInr, note?, memberId?, date? }`; a withdrawal cannot exceed the balance |
| DELETE | `/health-fund/entries/:entryId` | Remove an entry |
| GET | `/loan-requests` | The family's loan requests (`submitted → in_review → referred → approved`, or `declined` / `withdrawn`) |
| POST | `/loan-requests` | Owner only. `{ memberId, amountInr (5,000–50,00,000), purpose, hospital?, treatmentDate?, monthlyIncomeInr?, contactPhone, consentToShare: true }`; at most 3 open |
| POST | `/loan-requests/:id/withdraw` | Withdraw an open request |

The admin console reviews requests under **Health Loans** (`/api/loans`) and refers them to a lending
partner; the family is notified at each step. MediVault itself does not lend or hold money.

## Integrations and drivers

Every integration has a development driver, so the server runs with no keys. Set these in `server/.env` (see `.env.example`).

| Feature | Env | Dev driver | Production driver |
|---|---|---|---|
| Email OTP | `EMAIL_DRIVER` | `console` (logs the code) | `smtp` |
| SMS OTP | `SMS_DRIVER` | `console` | `plivo` (DLT template for India) |
| File storage | `STORAGE_DRIVER` | `local` (`server/uploads`, encrypted) | `s3` (`npm install @aws-sdk/client-s3`) |
| OCR | `OCR_DRIVER` | `mock` | `google_vision` |
| Nearby | `GOOGLE_MAPS_API_KEY` | mock places | Google Places API (New) + Geocoding |
| Push | `PUSH_DRIVER` | `console` | `fcm` (HTTP v1, service account) |
| Payments | `PAYMENTS_DRIVER` | `preview` (no charge) | `razorpay` |

In production (`NODE_ENV=production`) the server refuses to start without `APP_JWT_SECRET`, `FILE_ENCRYPTION_KEY` and `PUBLIC_BASE_URL`, and the OTP `devCode` / `OTP_DEMO_CODE` are disabled.

## Running

```bash
cd server
cp .env.example .env
npm install
npm run migrate   # only for a database created before the mobile API
npm run seed      # demo data matching the Flutter mock data (user +91 98765 43210)
npm run dev
npm test          # unit, HTTP smoke and Flutter contract tests (no database needed)
```

### Flutter contract test

`test/contract.test.js` reads the Flutter app's Dart source (model fields in `lib/core/models/`, sample data in `lib/core/data/mock_data.dart`, the emergency fallback in `lib/providers/app_state.dart`) and checks that:

- every model field is in the API response with the matching type;
- the seeded demo data (`src/demoData.js`) serializes to the same values as `MockData`;
- the payloads each screen builds (add member, medicine, appointment, record; update record; emergency profile; plan; reminders; profile name) pass the API's validation;
- the demo documents pass the Mongoose schemas.

It uses `../medivault-flutter` next to this repo (or `FLUTTER_REPO`) when present and fails if `test/fixtures/flutter-contract.json` is out of date; otherwise it uses that fixture. After changing the app's models or mock data, run `node test/flutterContract.js` to refresh the fixture.

Deliberate differences: ids are strings, and the demo appointment is dated 2026-12-20 (the mock's 2026-11-10 is in the past).

With `OTP_DEMO_CODE=123456` in `.env` (development only), the demo user can sign in with the same code the Flutter mock login uses.

### End-to-end test

`test/e2e.test.js` runs the real app against a real MongoDB. It seeds the demo data, signs in with OTP and exercises every feature group the way the app's screens do (family, records with upload/OCR/encryption/duplicates/pages/versions, medicines and doses, appointments, insurance and claims, vaccinations, vitals, emergency card, shares, home, timeline, summary, search, reminders and the scheduler, notifications, nearby, plans, caregivers, support, orders, export, logout). It is skipped unless `MONGO_URI_TEST` is set; the database name must contain `test` because it is dropped before and after.

```bash
MONGO_URI_TEST=mongodb://127.0.0.1:27017/medivault_e2e_test npm test
```

Note: `POST /auth/otp/verify` answers `201` when it creates the account and `200` otherwise.

## Flutter app status

The app on branch `feature/end-to-end-integration` uses every route above: sign-in and sessions,
vault, records, family, medicines, appointments, insurance, emergency, sharing, nearby, offers and
orders, plans with Razorpay, push token registration, signed-in devices, caregivers (with
`X-Vault-Owner`), support conversations, reminders, vitals, vaccinations, Health Fund and loan
requests, settings (including `language`), export and deletion. It also covers the profile (photo,
emergency contacts, contact change), notification inbox, activity log, lab trends, prescriptions,
medicine detail and dose history, appointment status, insurance renewals/documents/claims, the
emergency QR link, share extend and access log, timeline and health summary, and server search.

Notifications follow the admin's templates: a type turned off is not sent, and a type can have its
push turned off or its push title and text changed.

Push `data` carries `notificationId`, `type` and, for reminders, `reminderId`, `refModel`, `refId`,
`scheduledAt` for deep links. Lock-screen text is generic; the full text comes from `GET /notifications`.
