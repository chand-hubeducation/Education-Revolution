-- Education Revolution Institute (ERI) — Phase 2: Super Admin Role & Login History
-- Strictly additive migration. Preserves all existing 0001-0006 tables and student/LMS/CMS data.

CREATE TABLE IF NOT EXISTS login_history (
  event_id TEXT PRIMARY KEY,
  uid TEXT,
  identifier_masked TEXT,
  role TEXT,
  event_type TEXT NOT NULL,
  method TEXT NOT NULL,
  success INTEGER NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_history_uid ON login_history(uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_history_role ON login_history(role, created_at DESC);

-- Promote the primary root Super Admin identity without touching delegated admins or branch managers.
UPDATE auth_accounts
SET role = 'super_admin', permissions_json = '["*"]'
WHERE uid = 'admin_super_7319785754' AND role = 'admin';
