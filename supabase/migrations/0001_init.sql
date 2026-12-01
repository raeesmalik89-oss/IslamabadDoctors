-- ════════════════════════════════════════════════════════════════
-- DocBook — core schema (profiles, doctors, availability, bookings,
-- reviews, subscriptions, payments) with Row-Level Security.
-- Run in Supabase SQL editor, or `supabase db push`.
-- ════════════════════════════════════════════════════════════════

create extension if not exists "pgcrypto";

-- ── Enums ───────────────────────────────────────────────────────
create type user_role        as enum ('patient', 'doctor', 'admin');
create type appointment_type as enum ('in_person', 'video');
create type appointment_status as enum ('pending_payment', 'confirmed', 'completed', 'cancelled', 'no_show');
create type payment_status   as enum ('unpaid', 'paid', 'refunded', 'failed');
create type sub_plan         as enum ('free', 'featured');
create type sub_status       as enum ('active', 'past_due', 'cancelled');

-- ════════════════════════════════════════════════════════════════
-- PROFILES  (1-1 with auth.users)
-- ════════════════════════════════════════════════════════════════
create table profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  role        user_role   not null default 'patient',
  full_name   text        not null default '',
  phone       text,
  avatar_url  text,
  created_at  timestamptz not null default now()
);

-- Auto-create a profile whenever a new auth user signs up.
-- Role + name are passed through raw_user_meta_data at sign-up time.
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into profiles (id, role, full_name, phone)
  values (
    new.id,
    coalesce((new.raw_user_meta_data->>'role')::user_role, 'patient'),
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    new.raw_user_meta_data->>'phone'
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ════════════════════════════════════════════════════════════════
-- DOCTORS
-- ════════════════════════════════════════════════════════════════
create table doctors (
  id               bigint generated always as identity primary key,
  profile_id       uuid references profiles(id) on delete set null,  -- set when a doctor claims their listing
  slug             text unique not null,
  name             text not null,
  specialty        text not null,
  qualification    text default '',
  experience       int  default 0,
  fee              int  default 0,                 -- in-person consultation fee (PKR)
  online_fee       int,                            -- video consult fee; null = not offered
  rating           numeric(2,1) default 0,
  reviews_count    int  default 0,
  area             text default '',
  clinic           text default '',
  address          text default '',
  phone            text default '',
  gender           text default '',
  bio              text default '',
  photo            text default '',
  source           text default 'Verified',
  languages        text[] default '{English,Urdu}',
  verified         boolean default true,
  accepting_online boolean default false,
  is_featured      boolean default false,
  featured_until   timestamptz,
  created_at       timestamptz not null default now()
);

create index doctors_specialty_idx on doctors (lower(specialty));
create index doctors_area_idx      on doctors (lower(area));
create index doctors_featured_idx  on doctors (is_featured, rating desc);

-- ════════════════════════════════════════════════════════════════
-- AVAILABILITY  (recurring weekly working hours → slots generated from these)
-- ════════════════════════════════════════════════════════════════
create table doctor_availability (
  id            bigint generated always as identity primary key,
  doctor_id     bigint not null references doctors(id) on delete cascade,
  weekday       int    not null check (weekday between 0 and 6),  -- 0 = Sunday
  start_time    time   not null,
  end_time      time   not null,
  slot_minutes  int    not null default 20,
  type          appointment_type not null default 'in_person',
  active        boolean default true,
  check (end_time > start_time)
);
create index availability_doctor_idx on doctor_availability (doctor_id, weekday);

-- ════════════════════════════════════════════════════════════════
-- APPOINTMENTS
-- ════════════════════════════════════════════════════════════════
create table appointments (
  id             bigint generated always as identity primary key,
  doctor_id      bigint not null references doctors(id) on delete cascade,
  patient_id     uuid   not null references profiles(id) on delete cascade,
  slot_start     timestamptz not null,
  slot_end       timestamptz not null,
  type           appointment_type not null default 'in_person',
  status         appointment_status not null default 'pending_payment',
  fee            int not null default 0,
  commission     int not null default 0,     -- platform cut (PKR)
  payment_status payment_status not null default 'unpaid',
  payment_ref    text,
  patient_name   text not null default '',
  patient_phone  text not null default '',
  notes          text default '',
  created_at     timestamptz not null default now(),
  -- a slot can only be held once per doctor (prevents double-booking)
  unique (doctor_id, slot_start)
);
create index appointments_patient_idx on appointments (patient_id, slot_start desc);
create index appointments_doctor_idx  on appointments (doctor_id, slot_start desc);

-- ════════════════════════════════════════════════════════════════
-- REVIEWS
-- ════════════════════════════════════════════════════════════════
create table reviews (
  id             bigint generated always as identity primary key,
  doctor_id      bigint not null references doctors(id) on delete cascade,
  patient_id     uuid   not null references profiles(id) on delete cascade,
  appointment_id bigint references appointments(id) on delete set null,
  rating         int not null check (rating between 1 and 5),
  comment        text default '',
  created_at     timestamptz not null default now(),
  unique (appointment_id)
);
create index reviews_doctor_idx on reviews (doctor_id);

-- Recompute a doctor's rating + review count when reviews change.
create or replace function refresh_doctor_rating()
returns trigger language plpgsql security definer set search_path = public as $$
declare d_id bigint;
begin
  d_id := coalesce(new.doctor_id, old.doctor_id);
  update doctors set
    rating = coalesce((select round(avg(rating)::numeric, 1) from reviews where doctor_id = d_id), 0),
    reviews_count = (select count(*) from reviews where doctor_id = d_id)
  where id = d_id;
  return null;
end;
$$;
create trigger reviews_rating_sync
  after insert or update or delete on reviews
  for each row execute function refresh_doctor_rating();

-- ════════════════════════════════════════════════════════════════
-- SUBSCRIPTIONS  (doctor "Featured" plan — recurring revenue)
-- ════════════════════════════════════════════════════════════════
create table subscriptions (
  id                 bigint generated always as identity primary key,
  doctor_id          bigint not null references doctors(id) on delete cascade,
  plan               sub_plan not null default 'free',
  status             sub_status not null default 'active',
  price_pkr          int not null default 0,
  current_period_end timestamptz,
  payment_ref        text,
  created_at         timestamptz not null default now()
);
create index subscriptions_doctor_idx on subscriptions (doctor_id);

-- ════════════════════════════════════════════════════════════════
-- PAYMENTS  (ledger — appointment fees + subscription charges)
-- ════════════════════════════════════════════════════════════════
create table payments (
  id              bigint generated always as identity primary key,
  user_id         uuid references profiles(id) on delete set null,
  appointment_id  bigint references appointments(id) on delete set null,
  subscription_id bigint references subscriptions(id) on delete set null,
  kind            text not null,                    -- 'appointment' | 'subscription'
  amount_pkr      int not null,
  provider        text not null default 'safepay',
  provider_ref    text,
  status          payment_status not null default 'unpaid',
  created_at      timestamptz not null default now()
);
create index payments_user_idx on payments (user_id, created_at desc);

-- ════════════════════════════════════════════════════════════════
-- HELPERS
-- ════════════════════════════════════════════════════════════════
create or replace function is_doctor_owner(d_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from doctors where id = d_id and profile_id = auth.uid());
$$;

create or replace function current_role_is(r user_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = r);
$$;

-- ════════════════════════════════════════════════════════════════
-- ROW-LEVEL SECURITY
-- ════════════════════════════════════════════════════════════════
alter table profiles            enable row level security;
alter table doctors             enable row level security;
alter table doctor_availability enable row level security;
alter table appointments        enable row level security;
alter table reviews             enable row level security;
alter table subscriptions       enable row level security;
alter table payments            enable row level security;

-- profiles: everyone reads own; updates own
create policy profiles_select_own on profiles for select using (id = auth.uid());
create policy profiles_update_own on profiles for update using (id = auth.uid());

-- doctors: public read; owner (claimed) can update; authenticated doctor can insert their own
create policy doctors_public_read on doctors for select using (true);
create policy doctors_owner_update on doctors for update
  using (profile_id = auth.uid()) with check (profile_id = auth.uid());
create policy doctors_owner_insert on doctors for insert
  with check (profile_id = auth.uid() and current_role_is('doctor'));

-- availability: public read; owner manages
create policy avail_public_read on doctor_availability for select using (true);
create policy avail_owner_all on doctor_availability for all
  using (is_doctor_owner(doctor_id)) with check (is_doctor_owner(doctor_id));

-- appointments: patient sees own; owning doctor sees theirs
create policy appt_patient_read on appointments for select using (patient_id = auth.uid());
create policy appt_doctor_read  on appointments for select using (is_doctor_owner(doctor_id));
create policy appt_patient_insert on appointments for insert with check (patient_id = auth.uid());
create policy appt_patient_update on appointments for update using (patient_id = auth.uid());
create policy appt_doctor_update  on appointments for update using (is_doctor_owner(doctor_id));

-- reviews: public read; patient writes own (for an appointment they had)
create policy reviews_public_read on reviews for select using (true);
create policy reviews_patient_insert on reviews for insert with check (patient_id = auth.uid());
create policy reviews_patient_update on reviews for update using (patient_id = auth.uid());

-- subscriptions: owning doctor reads; writes happen via service role (webhooks)
create policy subs_owner_read on subscriptions for select using (is_doctor_owner(doctor_id));

-- payments: owner reads own; writes via service role
create policy payments_owner_read on payments for select using (user_id = auth.uid());
