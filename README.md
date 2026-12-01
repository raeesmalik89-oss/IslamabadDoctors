# 🏥 DocBook — Advanced Doctor Booking Platform (Islamabad)

A revenue-ready, Oladoc-style healthcare marketplace: patient & doctor accounts,
real-time slot booking, online video consults, Safepay payments with a platform
commission, and a doctor dashboard with a **Featured** subscription.

Rebuilt from the original static GitHub Pages site onto **Next.js + Supabase**.

---

## 💰 How it makes money

| Stream | Mechanism | Where in code |
|--------|-----------|---------------|
| **Booking commission** | Platform keeps `PLATFORM_COMMISSION_PERCENT`% of every paid appointment | `src/app/doctors/actions.ts`, `src/lib/payments.ts` |
| **Featured subscriptions** | Doctors pay `FEATURED_PLAN_PRICE_PKR`/month to rank top | `src/app/dashboard/actions.ts` → `subscribeFeatured` |
| **Online consultations** | Video appointments at a separate `online_fee` | booking `type = 'video'` |
| *(next)* Lab tests / pharmacy / ads | Add as new order kinds in `confirmOrder` | `src/lib/payments.ts` |

Every payment flows through **Safepay** (cards + Easypaisa + JazzCash) and is
recorded in the `payments` ledger.

---

## 🧱 Tech stack

- **Next.js 15** (App Router, Server Components, Server Actions) + **TypeScript**
- **Supabase** — Postgres, Auth, Row-Level Security
- **Tailwind CSS v4**
- **Safepay** payments (with a built-in **stub mode** so you can demo end-to-end before you have merchant keys)
- Deploy on **Vercel**

---

## 🚀 Setup

### 1. Install
```bash
npm install
```

### 2. Create a Supabase project
1. Go to https://app.supabase.com → **New project**.
2. Open **SQL Editor** and run, in order:
   - `supabase/migrations/0001_init.sql`  (schema + RLS)
   - `supabase/seed.sql`                  (30 seeded Islamabad doctors + demo availability)
3. **Settings → API**: copy the Project URL, `anon` key, and `service_role` key.
4. **Authentication → Providers → Email**: for quick local testing, turn **off**
   "Confirm email" so sign-up logs you straight in.

> Regenerate the seed any time your `doctors.json` changes: `npm run seed:gen`.

### 3. Environment
```bash
cp .env.example .env.local
```
Fill in the Supabase values. Leave the `SAFEPAY_*` keys **blank** to run payments
in stub mode (simulated gateway — no real charge). Add them later to go live.

### 4. Run
```bash
npm run dev
```
Open http://localhost:3000.

---

## 🧪 Try the full flow

1. **Sign up as a patient** → search doctors → open a profile → pick a slot → *Reserve & pay*.
2. In stub mode you land on a simulated gateway → *Simulate successful payment* → appointment **confirmed**.
3. See it under **My Appointments**.
4. **Sign up as a doctor** (separate account) → create your listing → set **availability** → upgrade to **Featured** → manage your **appointment queue**.

---

## 🔑 Going live

| Step | What to do |
|------|-----------|
| **Payments** | Open a [Safepay](https://getsafepay.com) account, add `SAFEPAY_API_KEY` / `SAFEPAY_SECRET_KEY`, set the webhook to `/api/payments/safepay/webhook`. Verify the request shape in `src/lib/safepay.ts`. |
| **Email** | Re-enable email confirmation in Supabase; the `/auth/callback` route handles the link. |
| **Deploy** | Push to GitHub → import into Vercel → add the same env vars. Set `NEXT_PUBLIC_SITE_URL` to your domain. |
| **Data pipeline** | Keep the old `scraper.py`, but change its output step to **upsert into the Supabase `doctors` table** (via the service-role key) instead of writing `doctors.json`. Run it on the existing GitHub Actions cron. |
| **Verification** | Doctors self-list as `verified = false`; approve them (set `verified = true`) from Supabase or a future `/admin` page. |

---

## 🗺️ Roadmap (next increments)

- [ ] Admin panel (approve doctors, refunds, payouts, revenue dashboard)
- [ ] Real video calls (Daily.co / Agora) for online consults
- [ ] Automated SMS/WhatsApp reminders (reduce no-shows)
- [ ] Lab-test & pharmacy ordering (new commission streams)
- [ ] Doctor payout scheduling & statements
- [ ] Reviews gated to completed appointments

---

## 📁 Structure
```
src/
  app/
    page.tsx                  # homepage
    doctors/                  # search, profile, booking action
    appointments/             # patient bookings + pay + success
    dashboard/                # doctor: overview, availability, queue
    pricing/                  # doctor plans
    pay/stub/                 # simulated gateway (dev only)
    api/payments/safepay/     # live webhook
    auth/                     # login/signup actions + callback
  components/                 # Navbar, DoctorCard, BookingPanel, filters
  lib/                        # supabase clients, slots, payments, safepay, types
supabase/
  migrations/0001_init.sql    # schema + RLS
  seed.sql                    # generated from public/data/doctors.json
```

Built on the original DocBook Islamabad by Muhammad Raees.
