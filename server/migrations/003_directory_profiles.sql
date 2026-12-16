-- Directory profiles: doctors shown publicly from public information, WITHOUT online booking,
-- until they claim the profile. Bookable listing (is_listed) still requires PMDC verification.
--
--   hidden     : NOT is_listed AND NOT in_directory
--   directory  : in_directory AND NOT is_listed   → visible, "Call clinic", no slots
--   bookable   : is_listed (PMDC verified)         → visible, online booking

ALTER TABLE doctors
  ADD COLUMN in_directory boolean NOT NULL DEFAULT false,
  -- A doctor who asked to be removed is never re-added by a bulk action.
  ADD COLUMN directory_opt_out boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT directory_respects_opt_out CHECK (NOT (in_directory AND directory_opt_out));

CREATE INDEX doctors_public_spec ON doctors (specialty_id, gender) WHERE is_listed OR in_directory;

CREATE TYPE claim_kind   AS ENUM ('claim', 'correct', 'remove');
CREATE TYPE claim_status AS ENUM ('pending', 'done', 'rejected');

-- "Is this you? Claim, correct or remove this profile." Submitted without an account.
CREATE TABLE profile_claims (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id     uuid NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  kind          claim_kind NOT NULL,
  requester     text NOT NULL CHECK (char_length(requester) BETWEEN 2 AND 100),
  relation      text NOT NULL CHECK (relation IN ('doctor', 'clinic_staff', 'other')),
  phone_e164    text NOT NULL CHECK (phone_e164 ~ '^\+92[0-9]{9,11}$'),
  pmdc_number   text CHECK (pmdc_number ~ '^[0-9A-Z-]{3,20}$'),
  message       text CHECK (char_length(message) <= 1000),
  status        claim_status NOT NULL DEFAULT 'pending',
  resolved_by   uuid REFERENCES users(id),
  resolved_at   timestamptz,
  ip            inet,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX claims_pending ON profile_claims (created_at) WHERE status = 'pending';
CREATE INDEX claims_by_doctor ON profile_claims (doctor_id, created_at DESC);
