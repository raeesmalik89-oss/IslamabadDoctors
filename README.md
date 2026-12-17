# 🏥 DocBook Islamabad — Doctor Booking for Islamabad

> Find PMDC-verified doctors by specialty, sector and hospital, then book a real time slot with SMS reminders.

See **[AUDIT.md](AUDIT.md)** for the security and reliability audit and the design rationale.

## Architecture

```
Browser (index / doctors / appointments / staff .html + js/*.js + sw.js)
   │  HTTPS, JSON, Bearer access token (memory) + httpOnly refresh cookie
   ▼
DocBook API  (server/: Node 20+, TypeScript, Express 5)
   │  auth (phone OTP, staff password + SMS 2FA), RBAC, booking, outbox SMS worker
   ▼
PostgreSQL 14+  (exclusion constraint = no double-booking, encrypted visit reasons, audit log)
```

## Quick start (local)

```bash
cd server
cp .env.example .env            # fill DATABASE_URL and the three secrets (openssl rand -base64 48)
npm ci
npm run migrate
npm run seed:demo               # demo clinic in F-8, a doctor, staff logins (prints password)
npm run import:legacy           # imports ../doctors.json as UNLISTED doctors
npm run dev                     # API on :8080 (SMS codes are printed to the console)

# in another terminal, from the repo root
python3 -m http.server 8000     # open http://localhost:8000
```

Tests (need a throwaway Postgres database; it is wiped):

```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/docbook_test npm test
```

## Project structure

```
├── index.html, doctors.html          Patient pages (no inline JS → strict CSP)
├── appointments.html                 Patient: my appointments
├── staff.html                        Clinic desk for doctors and receptionists
├── js/                               ES modules: api client, safe DOM, booking, phone parser
├── css/app.css                       New components (on top of style.css)
├── sw.js                             Offline/low-bandwidth caching (public data only)
├── _headers, vercel.json             Security headers (CSP, HSTS…)
├── firestore.rules                   Deny-all lockdown for the retired Firebase project
└── server/
    ├── migrations/                   SQL schema + Islamabad reference data
    ├── src/                          API (auth, routes, services, outbox worker, SMS)
    ├── scripts/                      migrate, seed-demo, import-legacy
    └── test/                         Phone unit tests + real-Postgres integration tests
```

## Main API endpoints

| Method | Path | Who |
|---|---|---|
| GET | `/v1/reference` | public: sectors, hospitals, specialties |
| GET | `/v1/doctors?q&specialty&sector&hospital&gender&maxFee&openToday&sort&page` | public |
| GET | `/v1/doctors/:id` | public |
| GET | `/v1/practices/:id/availability?days=14`, `/v1/practices/:id/slots?date=YYYY-MM-DD` | public, never cached |
| POST | `/auth/otp/request`, `/auth/otp/verify`, `/auth/staff/login`, `/auth/refresh`, `/auth/logout` | — |
| POST | `/v1/appointments` (header `Idempotency-Key`) | patient |
| GET | `/v1/appointments/mine`, `/v1/appointments/staff?date=` | patient / staff |
| PATCH | `/v1/appointments/:id/status` | scoped by role |
| * | `/v1/manage/...` clinics, doctors (+ PMDC verify), staff users, practices, hours, closures, audit | super_admin / clinic_admin |

## Admin console and onboarding doctors

`admin.html` (super_admin only, password + SMS code) is where doctors go live:
edit the profile and PMDC number, attach clinics (fee, slot length), set weekly hours,
tick that the PMDC number was checked on the PMDC register, then **Verify & list**.
Public SEO pages refresh about two minutes later.

```bash
# create your own admin account (password typed hidden)
read -s -p "Admin password: " PW; echo
ADMIN_NAME="Your Name" ADMIN_EMAIL=you@example.com ADMIN_PHONE=03xxxxxxxxx ADMIN_PASSWORD="$PW" \
  DATABASE_URL="$(cat ~/.docbook-db)" DATABASE_SSL=true npm run create-admin

# remove demo data: dry run first, then apply
DATABASE_URL="$(cat ~/.docbook-db)" DATABASE_SSL=true npm run remove-demo
DATABASE_URL="$(cat ~/.docbook-db)" DATABASE_SSL=true npm run remove-demo -- --yes
```

### Directory profiles (public information, no online booking)

A doctor is in one of three states, managed in `admin.html`:

| State | Patients see | How it gets there |
|---|---|---|
| Hidden | nothing | default after import |
| Directory only | profile, clinic phone, "Call clinic", "Is this you?" link; no booking, no copied bio | **Show in directory** or **Show all hidden doctors in directory** |
| Bookable | "Book appointment" with real slots | PMDC number checked → clinic hours → **Verify & list** |

Doctors or clinics use `claim.html` to claim, correct or remove a profile. Requests land in the
admin **Claims inbox**; call back to confirm identity first. A completed removal hides the profile
and blocks it from being re-added by bulk actions.

## SEO pages (built on every Cloudflare Pages deploy)

`seo/build.mjs` reads the public API and writes plain HTML pages that Google can index:
a profile per verified doctor (`/doctor/…/`), specialty and specialty + sector listings
(`/islamabad/gynecologist/f-8/`), hospital pages (`/islamabad/hospital/shifa/`), a directory
(`/islamabad/`), `sitemap.xml` and `robots.txt`, with schema.org structured data.
Pages exist only where at least one bookable doctor exists.

```bash
API_URL=http://localhost:8080 SITE_URL=http://localhost:8000 node seo/build.mjs   # output in dist/
cd dist && python3 -m http.server 8000
```

### Hosting: Cloudflare Pages

The site moved from Netlify because Netlify's free plan allows about 20 production deploys a
month (300 credits, 15 per deploy), and directory edits trigger rebuilds. Cloudflare Pages
allows 500 builds a month on its free plan.

| Setting | Value |
|---|---|
| Production branch | `main` |
| Build command | `node seo/build.mjs` |
| Build output directory | `dist` |
| Variable `SITE_URL` | the site address, e.g. `https://docbook-islamabad.pages.dev` (the build refuses to run without it) |
| Variable `API_URL` | `https://islamabaddoctors.onrender.com` |
| Variable `SKIP_DEPENDENCY_INSTALL` | `1` (the build uses Node built-ins only; skips installing the scraper's Python packages) |

Node 22 comes from `.node-version`. On Cloudflare, `/doctors.html` is served at `/doctors`, so the
build writes extensionless links, canonical URLs and sitemap entries (`PRETTY_URLS`), `_headers`
lists both forms, and the service worker stores redirect-free copies for offline use.

Pages refresh on every push to `main`, daily via `.github/workflows/rebuild-seo.yml` (needs the
`SITE_BUILD_HOOK` secret), and about two minutes after a doctor or clinic changes if the API has
`SITE_BUILD_HOOK_URL` set. Both hold the Cloudflare deploy hook URL, which is a secret.
The API's `CORS_ORIGINS` must include the site address.

## Data import (legacy)

`scraper.py` and the scheduled workflow still produce `doctors.json`, but the live site no longer reads it. `npm run import:legacy` loads it into PostgreSQL as **unlisted** profiles, which go live only after PMDC verification and clinic hours are set.

## 💼 Business Model

| Plan | Price | Features |
|------|-------|----------|
| Free Basic | PKR 0 / month | Profile listed, searchable, booking requests |
| Featured | PKR 2,000 / month | Top of search results, featured badge, homepage placement |

Doctors and clinics register via the [List Your Practice](https://raeesmalik89-oss.github.io/IslamabadDoctors/register-doctor.html) page. Registration requests are reviewed manually, and PMDC numbers verified, before publishing.

---

## 📬 Contact

**Developer:** Muhammad Raees  
**Email:** raees.malik89@gmail.com  
**WhatsApp:** +92-316-881-8693  
**LinkedIn:** [linkedin.com/in/muhammad-raees081489](https://linkedin.com/in/muhammad-raees081489)  
**GitHub:** [github.com/raeesmalik89-oss](https://github.com/raeesmalik89-oss)

---

## 📄 License

This project is open source and available under the [MIT License](LICENSE).

---

*Built with ❤️ for Islamabad — making quality healthcare accessible to everyone.*
