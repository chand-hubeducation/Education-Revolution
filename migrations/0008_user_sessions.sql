-- Education Revolution Institute (ERI) — Phase 4: Independent Device Sessions
-- Strictly additive migration. Preserves all existing 0001-0007 tables and data.
-- Compatible with both local SQLite and Cloudflare D1.

CREATE TABLE IF NOT EXISTS user_sessions (
  session_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  role TEXT NOT NULL,
  token_version INTEGER NOT NULL,
  auth_method TEXT NOT NULL,
  device_label TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'desktop',
  browser TEXT NOT NULL DEFAULT 'Browser',
  os TEXT NOT NULL DEFAULT 'Unknown OS',
  ip_address TEXT,
  user_agent TEXT,
  remember_me INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by_uid TEXT,
  revoke_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_uid_active ON user_sessions(uid, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_created ON user_sessions(created_at DESC);
