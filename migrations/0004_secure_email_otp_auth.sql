-- Education Revolution Institute (ERI) — Secure Resend Email OTP Auth & Pre-Registration Migration
-- Strictly additive & preserves all existing active accounts, students, fees, and CMS records.

-- 1. Account pre-registration & first-time activation columns
ALTER TABLE auth_accounts ADD COLUMN admission_number TEXT;
ALTER TABLE auth_accounts ADD COLUMN activation_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE auth_accounts ADD COLUMN activated_at TEXT;

-- 2. Student admission number & activation lifecycle columns
ALTER TABLE students ADD COLUMN admission_number TEXT;
ALTER TABLE students ADD COLUMN activation_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE students ADD COLUMN activated_at TEXT;

-- 3. Enforce unique admission numbers when present
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_accounts_adm_no
  ON auth_accounts(admission_number)
  WHERE admission_number IS NOT NULL AND admission_number != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_students_adm_no
  ON students(admission_number)
  WHERE admission_number IS NOT NULL AND admission_number != '';

-- 4. Email OTP challenge tracking (Activation & Password Recovery ONLY)
ALTER TABLE otp_challenges ADD COLUMN target_uid TEXT;
ALTER TABLE otp_challenges ADD COLUMN email TEXT;
ALTER TABLE otp_challenges ADD COLUMN ip_hash TEXT;
ALTER TABLE otp_challenges ADD COLUMN resend_available_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_otp_phone_purpose
  ON otp_challenges(phone_e164, purpose, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_otp_token
  ON otp_challenges(verification_token);
