-- ERI LMS Hierarchy & Access Visibility Columns (Strictly Additive)

ALTER TABLE study_materials_v2 ADD COLUMN topic TEXT DEFAULT '';
ALTER TABLE study_materials_v2 ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'enrolled';
ALTER TABLE video_lectures_v2 ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'enrolled';

CREATE TABLE IF NOT EXISTS access_grants (
  grant_id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  feature_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TEXT,
  granted_by_uid TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_grants_uid ON access_grants(user_uid, status);
