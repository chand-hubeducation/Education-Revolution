-- Education Revolution Institute (ERI) — Cloudflare D1 / SQLite Schema Migration
-- Safe and idempotent: preserves all existing student, admission, payment, and CMS records.

CREATE TABLE IF NOT EXISTS auth_accounts (
  uid TEXT PRIMARY KEY,
  student_id TEXT UNIQUE,
  full_name TEXT NOT NULL,
  phone_e164 TEXT UNIQUE,
  country_code TEXT,
  email TEXT UNIQUE,
  password_hash TEXT,
  role TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  branch_scope TEXT NOT NULL DEFAULT 'none',
  curriculum TEXT NOT NULL,
  class_id TEXT,
  subject TEXT,
  batch_id TEXT,
  academic_session TEXT,
  learning_mode TEXT,
  guardian_name TEXT,
  country TEXT,
  registration_method TEXT,
  phone_verified INTEGER NOT NULL DEFAULT 0,
  email_verified INTEGER NOT NULL DEFAULT 0,
  admission_status TEXT NOT NULL,
  account_status TEXT NOT NULL DEFAULT 'active',
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS otp_challenges (
  challenge_id TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  verified INTEGER NOT NULL DEFAULT 0,
  verification_token TEXT,
  used INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS public_enquiries (
  enquiry_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  student_name TEXT NOT NULL,
  phone_e164 TEXT,
  phone_raw TEXT NOT NULL,
  country_code TEXT,
  email TEXT,
  program TEXT NOT NULL,
  board TEXT,
  message TEXT,
  branch_name TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  study_mode TEXT NOT NULL,
  admission_status TEXT NOT NULL DEFAULT 'New Enquiry',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admission_applications (
  application_id TEXT PRIMARY KEY,
  student_id TEXT,
  uid TEXT,
  full_name TEXT NOT NULL,
  phone_e164 TEXT,
  country_code TEXT,
  email TEXT,
  guardian_name TEXT,
  class_id TEXT,
  subject TEXT,
  board TEXT,
  message TEXT,
  branch_id TEXT NOT NULL,
  batch_id TEXT,
  academic_session TEXT,
  learning_mode TEXT,
  registration_method TEXT NOT NULL,
  phone_verified INTEGER NOT NULL DEFAULT 0,
  email_verified INTEGER NOT NULL DEFAULT 0,
  admission_status TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  student_id TEXT PRIMARY KEY,
  uid TEXT UNIQUE,
  roll_no TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone_e164 TEXT,
  country_code TEXT,
  email TEXT,
  guardian_name TEXT,
  class_id TEXT NOT NULL,
  subject TEXT,
  branch_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  academic_session TEXT NOT NULL,
  curriculum TEXT NOT NULL,
  registration_method TEXT,
  phone_verified INTEGER NOT NULL DEFAULT 0,
  email_verified INTEGER NOT NULL DEFAULT 0,
  admission_status TEXT NOT NULL,
  account_status TEXT NOT NULL DEFAULT 'active',
  fee_status TEXT NOT NULL DEFAULT 'Unpaid',
  fee_amount INTEGER NOT NULL DEFAULT 2500,
  fee_paid INTEGER NOT NULL DEFAULT 0,
  fee_due INTEGER NOT NULL DEFAULT 2500,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  notification_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL,
  student_name TEXT NOT NULL,
  phone_number TEXT,
  country_code TEXT,
  email TEXT,
  registration_type TEXT NOT NULL,
  selected_course TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  verification_status TEXT NOT NULL,
  admission_status TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  application_id TEXT,
  student_id TEXT,
  email_alert_status TEXT NOT NULL DEFAULT 'not_configured',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  log_id TEXT PRIMARY KEY,
  actor_uid TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_path TEXT NOT NULL,
  branch_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_orders (
  order_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  student_id TEXT,
  amount_paise INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  receipt TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  payment_id TEXT,
  signature_verified INTEGER NOT NULL DEFAULT 0,
  webhook_event TEXT,
  notes_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  hits_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS site_branches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  address TEXT NOT NULL,
  timings TEXT NOT NULL,
  maps_url TEXT NOT NULL,
  phone TEXT NOT NULL,
  badge TEXT NOT NULL,
  accessibility_note TEXT NOT NULL DEFAULT '',
  rating_label TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_contact (
  id TEXT PRIMARY KEY,
  phone_primary TEXT NOT NULL,
  whatsapp_number TEXT NOT NULL,
  email TEXT NOT NULL,
  instagram_url TEXT NOT NULL DEFAULT '',
  youtube_url TEXT NOT NULL DEFAULT '',
  facebook_url TEXT NOT NULL DEFAULT '',
  telegram_url TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_posters (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  badge TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  cta_label TEXT NOT NULL,
  cta_action TEXT NOT NULL DEFAULT 'scroll_enquiry',
  cta_target TEXT NOT NULL DEFAULT '',
  accent TEXT NOT NULL DEFAULT 'navy',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_courses (
  id TEXT PRIMARY KEY,
  tag TEXT NOT NULL,
  tag_color TEXT NOT NULL DEFAULT 'blue',
  title TEXT NOT NULL,
  boards TEXT NOT NULL,
  highlights_json TEXT NOT NULL,
  fee_summary TEXT NOT NULL,
  overview TEXT NOT NULL,
  schedule_note TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_teachers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  subjects TEXT NOT NULL,
  experience TEXT NOT NULL,
  bio TEXT NOT NULL,
  photo_url TEXT NOT NULL DEFAULT '',
  intro_notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_videos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subject TEXT NOT NULL,
  class_level TEXT NOT NULL,
  teacher_name TEXT NOT NULL,
  duration TEXT NOT NULL,
  thumbnail_url TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  key_topics_json TEXT NOT NULL,
  is_featured_preview INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  date_label TEXT NOT NULL,
  body TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT 'Enquire Now',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sample_test_questions (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  class_level TEXT NOT NULL,
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL,
  correct_idx INTEGER NOT NULL,
  explanation TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sample_test_attempts (
  attempt_id TEXT PRIMARY KEY,
  student_name TEXT NOT NULL,
  class_level TEXT NOT NULL,
  score INTEGER NOT NULL,
  max_score INTEGER NOT NULL,
  percentage INTEGER NOT NULL,
  answers_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_phone_purpose ON otp_challenges (phone_e164, purpose, created_at);
CREATE INDEX IF NOT EXISTS idx_admissions_branch_status ON admission_applications (branch_id, admission_status, created_at);
CREATE INDEX IF NOT EXISTS idx_students_branch ON students (branch_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_notifications_branch ON notifications (branch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payment_orders_uid ON payment_orders (uid, created_at);
