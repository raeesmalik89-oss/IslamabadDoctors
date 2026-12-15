-- DocBook Islamabad — initial production schema (PostgreSQL 14+)
--
-- Design principles
--  * The database, not the application, is the last line of defence for
--    correctness: double-booking, invalid phone numbers, orphaned rows and
--    impossible state transitions are rejected by constraints.
--  * All instants are timestamptz (stored UTC). "Clinic days" are computed in
--    Asia/Karachi so a 9am slot is 9am in Islamabad regardless of server TZ.
--  * Patient free-text (reason for visit) is stored encrypted (bytea). The DB
--    never sees plaintext medical notes.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS btree_gist; -- uuid "=" inside GiST exclusion constraints
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy name search ("Shehryar" ~ "Sheharyar")
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email

-- ─────────────────────────────────────────────────────────────── enums ──
CREATE TYPE user_role          AS ENUM ('patient', 'doctor', 'clinic_admin', 'super_admin');
CREATE TYPE gender_t           AS ENUM ('male', 'female');
CREATE TYPE appointment_status AS ENUM ('pending', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show');
CREATE TYPE otp_purpose        AS ENUM ('patient_login', 'staff_mfa');

-- Range type over time-of-day, used to stop overlapping weekly hours.
CREATE TYPE timerange AS RANGE (subtype = time);

-- ──────────────────────────────────────────────────── reference data ──
CREATE TABLE sectors (
  id          smallserial PRIMARY KEY,
  code        text NOT NULL UNIQUE,          -- 'F-8', 'G-9', 'Blue Area', 'DHA Phase 2'
  name        text NOT NULL,
  zone        text NOT NULL,                 -- 'E', 'F', 'G', 'H', 'I', 'Commercial', 'Housing Society', 'Suburb'
  sort_order  smallint NOT NULL DEFAULT 0
);

CREATE TABLE hospitals (
  id          smallserial PRIMARY KEY,
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  name        text NOT NULL,
  short_name  text NOT NULL,
  sector_id   smallint REFERENCES sectors(id),
  address     text,
  is_public   boolean NOT NULL DEFAULT false
);

CREATE TABLE specialties (
  id       smallserial PRIMARY KEY,
  slug     text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  name     text NOT NULL UNIQUE,
  name_ur  text
);

-- ─────────────────────────────────────────────────────────── identity ──
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role           user_role NOT NULL,
  full_name      text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 100),
  phone_e164     text UNIQUE CHECK (phone_e164 ~ '^\+92[0-9]{9,11}$'),
  email          citext UNIQUE,
  password_hash  text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- Anyone who can see other people's medical data must have a password
  -- AND a phone for the second factor.
  CONSTRAINT staff_need_credentials CHECK (
    role = 'patient' OR (password_hash IS NOT NULL AND phone_e164 IS NOT NULL AND email IS NOT NULL)
  ),
  CONSTRAINT patient_needs_phone CHECK (role <> 'patient' OR phone_e164 IS NOT NULL)
);

CREATE TABLE otp_challenges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose      otp_purpose NOT NULL,
  phone_e164   text NOT NULL,
  user_id      uuid REFERENCES users(id) ON DELETE CASCADE,  -- set for staff_mfa
  code_hash    bytea NOT NULL,
  attempts     smallint NOT NULL DEFAULT 0,
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_by_phone_recent ON otp_challenges (phone_e164, created_at DESC);

CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id    uuid NOT NULL,                -- all rotations of one login share a family
  token_hash   bytea NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  replaced_by  uuid REFERENCES refresh_tokens(id),
  user_agent   text,
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_by_family ON refresh_tokens (family_id) WHERE revoked_at IS NULL;
CREATE INDEX refresh_by_user   ON refresh_tokens (user_id)   WHERE revoked_at IS NULL;

-- ─────────────────────────────────────────────────── clinics & doctors ──
CREATE TABLE clinics (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),
  hospital_id  smallint REFERENCES hospitals(id),
  sector_id    smallint NOT NULL REFERENCES sectors(id),
  address      text NOT NULL CHECK (char_length(address) <= 300),
  phone_e164   text CHECK (phone_e164 ~ '^\+92[0-9]{9,11}$'),
  lat          numeric(9,6) CHECK (lat BETWEEN 33.4 AND 33.9),   -- Islamabad Capital Territory bounds
  lng          numeric(9,6) CHECK (lng BETWEEN 72.7 AND 73.4),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinics_by_sector   ON clinics (sector_id)   WHERE is_active;
CREATE INDEX clinics_by_hospital ON clinics (hospital_id) WHERE is_active;

-- Which clinic(s) a clinic_admin may manage. Scoping lives here, not in the JWT,
-- so removing an admin takes effect on the next request.
CREATE TABLE clinic_admins (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  clinic_id  uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, clinic_id)
);
CREATE INDEX clinic_admins_by_clinic ON clinic_admins (clinic_id);

CREATE TABLE doctors (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  pmdc_number       text UNIQUE CHECK (pmdc_number ~ '^[0-9A-Z-]{3,20}$'),
  full_name         text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 120),
  gender            gender_t NOT NULL,
  specialty_id      smallint NOT NULL REFERENCES specialties(id),
  qualifications    text CHECK (char_length(qualifications) <= 200),
  experience_years  smallint CHECK (experience_years BETWEEN 0 AND 70),
  about             text CHECK (char_length(about) <= 2000),
  photo_url         text CHECK (photo_url ~ '^https://'),
  verified_at       timestamptz,           -- PMDC number checked by a super_admin
  is_listed         boolean NOT NULL DEFAULT false,
  legacy_source     text,                  -- 'Marham', 'Oladoc', 'Verified' … for imported rows
  search_doc        tsvector GENERATED ALWAYS AS (
                      to_tsvector('simple', coalesce(full_name, '') || ' ' || coalesce(qualifications, ''))
                    ) STORED,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- A doctor can only be publicly bookable once their PMDC registration is verified.
  CONSTRAINT listed_requires_verification CHECK (NOT is_listed OR verified_at IS NOT NULL)
);
CREATE INDEX doctors_search_fts  ON doctors USING gin (search_doc);
CREATE INDEX doctors_name_trgm   ON doctors USING gin (full_name gin_trgm_ops);
CREATE INDEX doctors_listed_spec ON doctors (specialty_id, gender) WHERE is_listed;

-- A doctor sitting at a clinic (many doctors sit at 2–3 places in Islamabad).
CREATE TABLE practices (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id             uuid NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  clinic_id             uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  fee_pkr               integer NOT NULL CHECK (fee_pkr BETWEEN 0 AND 100000),
  slot_minutes          smallint NOT NULL DEFAULT 15 CHECK (slot_minutes IN (10, 15, 20, 30, 45, 60)),
  booking_horizon_days  smallint NOT NULL DEFAULT 30 CHECK (booking_horizon_days BETWEEN 1 AND 90),
  auto_confirm          boolean NOT NULL DEFAULT false,  -- true: bookings are confirmed instantly, no receptionist step
  is_active             boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (doctor_id, clinic_id),
  UNIQUE (id, doctor_id, clinic_id)          -- target for the composite FK on appointments
);
CREATE INDEX practices_by_doctor ON practices (doctor_id) WHERE is_active;
CREATE INDEX practices_by_clinic ON practices (clinic_id) WHERE is_active;

-- Weekly opening hours per practice. weekday follows EXTRACT(DOW): 0 = Sunday.
CREATE TABLE practice_hours (
  id           bigserial PRIMARY KEY,
  practice_id  uuid NOT NULL REFERENCES practices(id) ON DELETE CASCADE,
  weekday      smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time   time NOT NULL,
  end_time     time NOT NULL,
  CHECK (end_time > start_time),
  CONSTRAINT no_overlapping_hours EXCLUDE USING gist (
    practice_id WITH =, weekday WITH =, timerange(start_time, end_time, '[)') WITH &&
  )
);
CREATE INDEX practice_hours_lookup ON practice_hours (practice_id, weekday, end_time);

-- Leave, Eid holidays, conferences.
CREATE TABLE practice_closures (
  id           bigserial PRIMARY KEY,
  practice_id  uuid NOT NULL REFERENCES practices(id) ON DELETE CASCADE,
  during       tstzrange NOT NULL CHECK (NOT isempty(during)),
  note         text CHECK (char_length(note) <= 200)
);
CREATE INDEX closures_by_practice ON practice_closures USING gist (practice_id, during);

-- ─────────────────────────────────────────────────────── appointments ──
CREATE TABLE appointments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  practice_id         uuid NOT NULL,
  doctor_id           uuid NOT NULL,
  clinic_id           uuid NOT NULL,
  patient_id          uuid NOT NULL REFERENCES users(id),
  slot                tstzrange NOT NULL CHECK (lower_inc(slot) AND NOT upper_inc(slot) AND NOT isempty(slot)),
  local_date          date NOT NULL,          -- clinic-local (Asia/Karachi) date, maintained by trigger
  status              appointment_status NOT NULL DEFAULT 'pending',
  fee_pkr             integer NOT NULL CHECK (fee_pkr >= 0),  -- fee snapshot at booking time
  reason_ciphertext   bytea,                  -- AES-256-GCM, see src/lib/crypto.ts
  idempotency_key     uuid NOT NULL,
  cancelled_by        uuid REFERENCES users(id),
  cancel_reason       text CHECK (char_length(cancel_reason) <= 200),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  -- doctor_id/clinic_id must agree with the practice row (no forged combos).
  CONSTRAINT appt_practice_fk FOREIGN KEY (practice_id, doctor_id, clinic_id)
    REFERENCES practices (id, doctor_id, clinic_id),

  -- Network drop + retry with the same key returns the original booking.
  CONSTRAINT appt_idempotency UNIQUE (patient_id, idempotency_key),

  -- THE race-condition fix: two active appointments for the same doctor can
  -- never overlap in time — across every clinic the doctor sits at. Checked
  -- atomically by PostgreSQL at insert/update time.
  CONSTRAINT appt_no_double_booking EXCLUDE USING gist (
    doctor_id WITH =, slot WITH &&
  ) WHERE (status IN ('pending', 'confirmed', 'checked_in'))
);

-- One active appointment per patient per doctor per day (stops slot hoarding).
CREATE UNIQUE INDEX appt_one_per_patient_doctor_day
  ON appointments (patient_id, doctor_id, local_date)
  WHERE status IN ('pending', 'confirmed', 'checked_in');

CREATE INDEX appt_by_patient     ON appointments (patient_id, lower(slot) DESC);
CREATE INDEX appt_by_clinic_day  ON appointments (clinic_id, local_date, status);
CREATE INDEX appt_by_doctor_day  ON appointments (doctor_id, local_date, status);

CREATE FUNCTION appointments_set_local_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.local_date := (lower(NEW.slot) AT TIME ZONE 'Asia/Karachi')::date;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER appointments_local_date BEFORE INSERT OR UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION appointments_set_local_date();

-- Generic updated_at maintenance.
CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER users_touch     BEFORE UPDATE ON users     FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER clinics_touch   BEFORE UPDATE ON clinics   FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER doctors_touch   BEFORE UPDATE ON doctors   FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER practices_touch BEFORE UPDATE ON practices FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ───────────────────────────────────────────────── slot generation ──
-- Single source of truth for "which slots exist and are free on this day".
-- Used by the availability endpoint AND re-checked inside the booking
-- transaction, so a client can never book a slot outside clinic hours.
CREATE FUNCTION available_slots(p_practice uuid, p_day date)
RETURNS TABLE (slot_start timestamptz, slot_end timestamptz)
LANGUAGE sql STABLE AS $$
  WITH p AS (
    SELECT pr.id, pr.doctor_id, pr.slot_minutes, pr.booking_horizon_days
    FROM practices pr
    JOIN clinics c ON c.id = pr.clinic_id AND c.is_active
    JOIN doctors d ON d.id = pr.doctor_id AND d.is_listed
    WHERE pr.id = p_practice AND pr.is_active
      AND p_day BETWEEN (now() AT TIME ZONE 'Asia/Karachi')::date
                    AND (now() AT TIME ZONE 'Asia/Karachi')::date + pr.booking_horizon_days
  ),
  windows AS (
    SELECT (p_day + h.start_time) AT TIME ZONE 'Asia/Karachi' AS ws,
           (p_day + h.end_time)   AT TIME ZONE 'Asia/Karachi' AS we,
           p.slot_minutes, p.doctor_id
    FROM p JOIN practice_hours h ON h.practice_id = p.id
    WHERE h.weekday = EXTRACT(DOW FROM p_day)
  ),
  slots AS (
    SELECT tstzrange(s, s + make_interval(mins => w.slot_minutes), '[)') AS r, w.doctor_id
    FROM windows w,
         generate_series(w.ws, w.we - make_interval(mins => w.slot_minutes), make_interval(mins => w.slot_minutes)) AS s
  )
  SELECT lower(s.r), upper(s.r)
  FROM slots s
  WHERE lower(s.r) > now() + interval '15 minutes'
    AND NOT EXISTS (
      SELECT 1 FROM appointments a
      WHERE a.doctor_id = s.doctor_id
        AND a.status IN ('pending', 'confirmed', 'checked_in')
        AND a.slot && s.r)
    AND NOT EXISTS (
      SELECT 1 FROM practice_closures c
      WHERE c.practice_id = p_practice AND c.during && s.r)
  ORDER BY 1
$$;

-- ─────────────────────────────────────────── notifications outbox ──
-- Written in the same transaction as the booking, so an SMS is never lost
-- because the SMS gateway was down at the moment of booking.
CREATE TABLE outbox (
  id              bigserial PRIMARY KEY,
  kind            text NOT NULL,              -- 'sms.booking_received', 'sms.confirmed', 'sms.reminder', 'sms.cancelled'
  appointment_id  uuid REFERENCES appointments(id) ON DELETE CASCADE,
  payload         jsonb NOT NULL DEFAULT '{}',
  run_at          timestamptz NOT NULL DEFAULT now(),
  attempts        smallint NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  last_error      text,
  sent_at         timestamptz,
  cancelled_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_due    ON outbox (run_at) WHERE sent_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX outbox_by_appt ON outbox (appointment_id) WHERE sent_at IS NULL AND cancelled_at IS NULL;

-- ─────────────────────────────────────────────────────── audit log ──
-- Append-only record of who touched what. Required for any system holding
-- medical data: "who read this patient's visit reason?" must be answerable.
CREATE TABLE audit_log (
  id             bigserial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  actor_user_id  uuid,
  actor_role     user_role,
  action         text NOT NULL,
  entity_type    text NOT NULL,
  entity_id      text,
  ip             inet,
  meta           jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_by_entity ON audit_log (entity_type, entity_id, at DESC);
CREATE INDEX audit_by_actor  ON audit_log (actor_user_id, at DESC);

CREATE FUNCTION audit_log_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_is_append_only();
