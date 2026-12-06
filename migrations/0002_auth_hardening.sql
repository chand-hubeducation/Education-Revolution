-- Education Revolution Institute (ERI) — Strict Password Privacy & Auth Hardening Migration
-- Preserves all existing user, student, admission, payment, and CMS records.

ALTER TABLE auth_accounts ADD COLUMN permissions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE auth_accounts ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_accounts ADD COLUMN last_failed_login_at TEXT;
ALTER TABLE auth_accounts ADD COLUMN locked_until INTEGER;
ALTER TABLE auth_accounts ADD COLUMN password_updated_at TEXT;

CREATE TABLE IF NOT EXISTS password_reset_requests (
  request_id TEXT PRIMARY KEY,
  target_uid TEXT NOT NULL,
  requested_role TEXT NOT NULL,
  identifier_submitted TEXT NOT NULL,
  verification_note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  token_hash TEXT,
  token_expires_at INTEGER,
  approved_by_uid TEXT,
  rejection_reason TEXT,
  consumed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pwr_target_uid ON password_reset_requests(target_uid);
CREATE INDEX IF NOT EXISTS idx_pwr_status ON password_reset_requests(status);
CREATE INDEX IF NOT EXISTS idx_pwr_token_hash ON password_reset_requests(token_hash);
