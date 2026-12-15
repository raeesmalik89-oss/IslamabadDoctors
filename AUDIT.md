# DocBook Islamabad — Production Audit & Upgrade (Dec 2026)

Audited commit `3d4bfcb` of `raeesmalik89-oss/IslamabadDoctors`. The code was a static site (HTML + vanilla JS) on GitHub Pages, with bookings sent to Formspree, an admin panel on Firebase, and doctor data scraped every 6 hours. The upgrade on branch `production-upgrade` replaces the data and booking layer with a Node.js/TypeScript API on PostgreSQL and rebuilds the patient-facing JavaScript.

## 1. Findings in the original code

### Critical: security and patient data

| # | Where | Problem | Impact |
|---|-------|---------|--------|
| C1 | `admin.js` `adminSetupAccount`, `onAuthStateChanged` | Any Firebase Auth user counts as admin, and the login page has a "create account" button. The Firebase `apiKey` is public (which is normal), so anyone can sign up through the REST API. | Whether outsiders can read every booking depends only on Firestore rules, which are not in the repo. The client code assumes broad access. |
| C2 | `db.js` `dbGetDoctors → dbSeedDoctors` | When the collection is empty, an **anonymous visitor's browser** batch-writes the `doctors` collection. That only works if the rules allow public writes. | Anyone could deface, replace or delete the whole directory. |
| C3 | `admin.js` local mode | If the Firebase CDN fails to load, *any* email plus any password of 6+ characters logs in and sets `sessionStorage.adminLoggedIn = 'true'`. | A fake admin session is one blocked script away. |
| C4 | `app.js`, `admin.js`: every `innerHTML = \`…${d.name}…\`` | **Stored XSS.** Scraped names and bios, and patient-typed `patientName` and `reason`, are inserted as HTML. In the admin bookings table, a patient who types `<img src=x onerror=…>` as the reason runs code in the admin's session. `onclick="adminWaNotify(${JSON.stringify(b)})"` breaks out of its attribute when the data contains `"`. | Admin session takeover, and exfiltration of every booking. |
| C5 | `whatsapp.js`, `app.js` | Patient name, phone and **reason for visit** go to Formspree (a US third party) and into `wa.me?text=` URLs, which end up in browser history and WhatsApp servers. | Medical information leaves your control without consent. |
| C6 | — | No encryption, access control, audit trail or retention policy for medical free text. | You cannot answer "who saw this patient's data?" |

### High: correctness bugs patients hit today

| # | Where | Bug |
|---|-------|-----|
| H1 | `data.js` `areas` vs `doctors.json` | The dropdown values are `"F-8 Markaz"` and `"G-9 Markaz"`, but the doctor data uses `"F-8"` and `"G-9"`. **Filtering by area returns 0 doctors for almost every sector.** |
| H2 | `doctors.html` | Doesn't load `firebase-config.js`, `db.js` or `whatsapp.js`, and `dbAddBooking` is never called anywhere. **The admin dashboard's Bookings tab can never show a real booking.** |
| H3 | Booking flow | There are no slots, only a free-text "preferred time" request. Nothing stops 20 people requesting 5 pm with the same doctor, and nobody knows whether a time is free. |
| H4 | Success screen | Says **"Booking Confirmed!"** for an email nobody has read yet. Patients turn up for appointments that don't exist. |
| H5 | `openBooking(${d.id})` | Firestore IDs are strings, so `openBooking(abc123)` is a `ReferenceError` and booking silently does nothing for Firestore-sourced doctors. |
| H6 | `setMinDate`, `dbGetStats` | Use UTC dates. Between 00:00 and 05:00 PKT, "today" is yesterday. |
| H7 | `doctorCardHTML`, `openBooking` | `d.tags.slice` / `d.fee.toLocaleString` throw when a scraped record lacks those fields, and the whole list fails to render. |
| H8 | `handleLogin` / `handleRegister` | Show "Logged in successfully" / "Account created" while doing nothing. |
| H9 | `confirmDeleteDoctor('${id}', '${d.name}')` | Breaks on names with an apostrophe (e.g. D'Souza). |

### Trust and compliance
- The homepage claimed **"50K+ appointments"**, a **"4.8★ average rating"**, "Honest reviews from verified patients" and "All doctors are PMDC registered and thoroughly verified". None of these are backed by data or a process. The ratings and review counts in `doctors.json` were never collected from patients. For a healthcare site this is a consumer-protection risk and a trust killer once someone checks. The new pages show only live counts from the database.
- Scraped doctors (Marham, Oladoc, hospital sites) appeared as bookable without their consent, so bookings went to a clinic that never heard of DocBook. They are now imported **unlisted**. Also check each source site's terms before continuing to scrape it.
- `~$hammad_Raees_CV_Updated.docx` (a Word lock file) was committed. Removed.

### Performance
- Each page load fetched the full `doctors.json` and filtered client-side. That's fine at 30 doctors and unusable at thousands on 3G.
- `dbGetBookings` and `dbGetStats` download **every booking** to count them.

## 2. What the upgrade does

### Race conditions (two patients, same F-8 slot, same second)
A database rule enforces it. The application's "is it free?" check alone can't, because both requests can pass that check before either writes:

```sql
CONSTRAINT appt_no_double_booking EXCLUDE USING gist (doctor_id WITH =, slot WITH &&)
  WHERE (status IN ('pending','confirmed','checked_in'))
```
PostgreSQL lets exactly one overlapping insert commit. This holds **across every clinic the doctor works at**, so a doctor sitting at Shifa and at an F-8 clinic can't be booked into both at 5 pm. The test suite fires 25 concurrent bookings at one slot and asserts that exactly 1 succeeds. Run five times: 5/5 passes.

Pharmacy analogy: it's the controlled-drug register. Two pharmacists can both *see* one vial on the shelf, but only the first signature in the register dispenses it. The register is the source of truth, not what anyone saw on the shelf.

Supporting measures:
- **Idempotency keys.** If the network drops after the server committed and the app retries, the patient gets the original booking back instead of a duplicate (`UNIQUE(patient_id, idempotency_key)`).
- **Slot validation in SQL.** `available_slots()` is the single source of truth, so a client can't book 09:07 or a time outside clinic hours.
- **Anti-hoarding.** One active booking per patient per doctor per day, and at most 5 upcoming bookings in total.
- **Row locks plus a state machine on status changes.** A receptionist cancelling while the doctor checks the patient in gives one winner and one clean `409`.
- **Transactional outbox for SMS.** A booking and its reminder jobs commit together, so a gateway outage delays SMS but never loses them.

### Security and RBAC
| Role | Can |
|------|-----|
| patient | book; see and cancel **own** appointments only |
| doctor | own appointments; **the only role that sees the decrypted visit reason** (every read is audit-logged) |
| clinic_admin | own clinic(s) only: confirm, check in, cancel; manage fees, hours and leave; sees patient name and phone, **not** the medical reason |
| super_admin | clinics, PMDC verification, staff accounts, audit log; no medical reasons |

- Out-of-scope records return **404**, not 403, so appointment IDs can't be probed.
- Patients sign in with phone + SMS OTP: 6-digit CSPRNG code, HMAC-hashed, 5-minute TTL, 5 attempts, a 60 s per-phone cooldown under an advisory lock, and a 5/hour cap. SMS text is in WebOTP format, so Android Chrome autofills the code.
- **Staff use a password (scrypt) plus an SMS second factor.** The database rejects a staff account without both.
- 15-minute access JWT kept **in memory**. The refresh token is an httpOnly cookie, rotated on every use, with **reuse detection**: a replayed stolen token kills the whole login family. Writing the test for this surfaced a bug where the revocation was being rolled back; fixed and covered.
- Visit reasons are encrypted with **AES-256-GCM**, using the appointment ID as AAD. A database dump contains only ciphertext.
- Append-only `audit_log`: a trigger blocks UPDATE and DELETE.
- SQL injection: parameterised queries only, `ORDER BY` from a whitelist, `LIKE` input escaped, and every input validated with zod.
- XSS: the new frontend never turns data into HTML (`h()` builds text nodes and drops `javascript:` URLs). The rebuilt pages have no inline JS, so a strict `script-src 'self'` CSP can be enforced (see `_headers` / `vercel.json`).
- PII-redacting logs. Query strings are not logged, because search terms can be medical. SMS bodies never include the specialty or reason, since lock screens and shared family phones exist.
- Helmet, CORS allowlist, 32 kb body limit, rate limits, and query timeouts.

### Performance and scalability
- Indexes: GIN full-text and trigram on names (so "Sheharyar" finds "Shehryar"), partial indexes on listed doctors and active practices, plus composite indexes for patient history, the clinic day list and the doctor day list.
- **Measured** with 6,000 doctors and 12,000 practices: searches take 20–170 ms cold and 2–7 ms cached. The first "available today" design took 1,346 ms. It was replaced by an index-backed "clinic open later today" filter at 103 ms, and exact free slots load per doctor.
- Caching: an in-process LRU plus `Cache-Control: public, stale-while-revalidate` for **public directory data only**. Availability, appointments and auth are `no-store`. With more than one API instance, swap the LRU for Redis (same interface).

### Local UX
- Phone parser accepts `0300-1234567`, `+92 300 1234567`, `923001234567`, `0092…`, `300…` and **Urdu digits** `۰۳۰۰…`. It stores E.164 and validates Jazz, Zong, Ufone, Telenor and SCO prefixes. Islamabad landlines and UAN numbers are accepted for clinics, but OTP is refused for them.
- 39 sectors and areas (E-7 … I-16, Blue Area, DHA, Bahria, PWD, Gulberg Greens…), 7 hospitals (Shifa H-8, PIMS G-8, Maroof F-10, Ali Medical F-8, Kulsum Blue Area, Polyclinic G-6, CDA G-6), and specialties with Urdu names.
- Time zone is always `Asia/Karachi`. Typical evening clinic hours work out of the box.
- Low bandwidth: no Google Fonts or avatar CDN on the rebuilt pages (initials avatars instead), a service worker for offline search, a cached reference list, request timeouts and retries, an offline banner, and safe booking retries.
- Accessibility: native `<dialog>`, labelled controls, 44 px touch targets, reduced motion.

## 3. Tests
`server/test`: **45 tests, all passing**, against a real PostgreSQL 16. The race test is meaningless on a mock. They cover phone formats, the 25-way race, cross-clinic double-booking, idempotent retry, hoarding, off-grid slots, encryption at rest, RBAC (another patient, another clinic's admin, a patient self-confirming), reason visibility per role, the audit trail, the state machine, SMS content, cancellation freeing the slot, OTP lockout and cooldown, refresh-reuse revocation, CSRF, sector filtering, fuzzy search, SQL-injection input and cache headers.

A browser end-to-end run (Chrome, phone viewport) completed: search → slot → OTP sign-up → booking with an XSS payload as the reason → My Appointments → receptionist 2FA sign-in (sees "patient left a note", not the text) → doctor 2FA sign-in (sees the payload as plain text, no script executed) → confirm → confirmation SMS sent.

## 4. Deploy checklist
1. **Today:** `firebase deploy --only firestore:rules` with the included `firestore.rules` (deny all). Then, in the Firebase console, disable Email/Password sign-up or delete the project.
2. Create a PostgreSQL 14+ database (Neon, Supabase or Railway free tiers all work). Copy `server/.env.example` to `.env`, generate the secrets, then run `npm ci && npm run build && npm run migrate`.
3. Run the API (`npm start`) on Render, Railway or Fly. Set `CORS_ORIGINS` to your site's origin.
4. In the four rebuilt HTML pages and in `_headers` / `vercel.json`, change `http://localhost:8080` to the API origin.
5. Move the frontend to Netlify or Vercel, because GitHub Pages cannot send the security headers. Ideally put both on one domain (`docbook.pk` + `api.docbook.pk`) so the refresh cookie can stay `SameSite=Strict`.
6. `npm run import:legacy`, then verify each doctor's PMDC number (`POST /v1/manage/doctors/:id/verify`) and have the clinic set hours before the profile goes live.
7. Set `SMS_PROVIDER=twilio` or `http`, and point the `http` adapter at your aggregator. Its request shape lives in one class (`server/src/sms/provider.ts`).
8. Back up `FIELD_ENCRYPTION_KEY` offline. Losing it means losing every encrypted visit reason.

## 5. Not in this round (next)
- Payments: JazzCash, Easypaisa and Raast (the schema snapshots `fee_pkr`; payment state needs its own table and signed callbacks).
- A full super-admin UI (the API is ready; clinic staff already have `staff.html`).
- Migrating `register-doctor.html` off Formspree into a `doctor_applications` table.
- Retention policy (e.g. purge visit reasons N months after the visit), plus legal review against Pakistan's current data-protection rules.
- Moving the scraper off the commit-to-repo cron (it no longer feeds the live site).
