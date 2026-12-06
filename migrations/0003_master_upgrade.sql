-- Education Revolution Institute (ERI) — Master Multi-Branch Upgrade Migration
-- Strictly additive & preserves all existing auth, student, admission, payment, and CMS records.

-- 1. Account & onboarding security extensions
ALTER TABLE auth_accounts ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

-- 2. Expanded Enquiry & Admission lead fields
ALTER TABLE public_enquiries ADD COLUMN guardian_name TEXT;
ALTER TABLE public_enquiries ADD COLUMN district TEXT;
ALTER TABLE public_enquiries ADD COLUMN state TEXT;
ALTER TABLE public_enquiries ADD COLUMN city TEXT;
ALTER TABLE public_enquiries ADD COLUMN country TEXT;
ALTER TABLE public_enquiries ADD COLUMN subjects_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE public_enquiries ADD COLUMN follow_up_date TEXT;
ALTER TABLE public_enquiries ADD COLUMN follow_up_notes TEXT;
ALTER TABLE public_enquiries ADD COLUMN assigned_to_uid TEXT;
ALTER TABLE public_enquiries ADD COLUMN converted_student_id TEXT;
ALTER TABLE public_enquiries ADD COLUMN updated_at TEXT;

ALTER TABLE admission_applications ADD COLUMN district TEXT;
ALTER TABLE admission_applications ADD COLUMN state TEXT;
ALTER TABLE admission_applications ADD COLUMN city TEXT;
ALTER TABLE admission_applications ADD COLUMN country TEXT;
ALTER TABLE admission_applications ADD COLUMN subjects_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE admission_applications ADD COLUMN follow_up_date TEXT;
ALTER TABLE admission_applications ADD COLUMN follow_up_notes TEXT;
ALTER TABLE admission_applications ADD COLUMN assigned_to_uid TEXT;

-- 3. Expanded Student profile, batch, fee plan & archive fields
ALTER TABLE students ADD COLUMN district TEXT;
ALTER TABLE students ADD COLUMN state TEXT;
ALTER TABLE students ADD COLUMN city TEXT;
ALTER TABLE students ADD COLUMN country TEXT DEFAULT 'India';
ALTER TABLE students ADD COLUMN board TEXT;
ALTER TABLE students ADD COLUMN subjects_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE students ADD COLUMN fee_plan_id TEXT;
ALTER TABLE students ADD COLUMN discount_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE students ADD COLUMN discount_reason TEXT;
ALTER TABLE students ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;

-- 4. Feature Flags & Visibility Rules (All 13 Institute Modules)
CREATE TABLE IF NOT EXISTS feature_flags (
  feature_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'free',
  enabled INTEGER NOT NULL DEFAULT 1,
  visibility_rules_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- 5. Batches & Capacity Management
CREATE TABLE IF NOT EXISTS batches (
  batch_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'CBSE',
  subjects_json TEXT NOT NULL DEFAULT '[]',
  teacher_uid TEXT,
  teacher_name TEXT,
  schedule_summary TEXT DEFAULT '',
  capacity INTEGER NOT NULL DEFAULT 40,
  archived INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 6. Fee Plans & Verified Ledger
CREATE TABLE IF NOT EXISTS fee_plans (
  plan_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'all',
  class_level TEXT NOT NULL DEFAULT 'All',
  frequency TEXT NOT NULL DEFAULT 'Monthly',
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  description TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fee_ledger (
  ledger_id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  student_uid TEXT,
  branch_id TEXT NOT NULL,
  plan_id TEXT,
  billing_label TEXT NOT NULL,
  base_amount INTEGER NOT NULL,
  discount_amount INTEGER NOT NULL DEFAULT 0,
  net_amount INTEGER NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  due_amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Unpaid',
  payment_method TEXT,
  receipt_no TEXT,
  verified_by_uid TEXT,
  paid_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 7. Academic Timetable & Live Online Classrooms + Multi-page Whiteboard
CREATE TABLE IF NOT EXISTS timetable_slots (
  slot_id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  class_level TEXT NOT NULL,
  subject TEXT NOT NULL,
  teacher_uid TEXT,
  teacher_name TEXT NOT NULL,
  day_of_week TEXT NOT NULL,
  start_time_ist TEXT NOT NULL,
  end_time_ist TEXT NOT NULL,
  room_or_link TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_classes (
  session_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  subject TEXT NOT NULL,
  teacher_uid TEXT,
  teacher_name TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  status TEXT NOT NULL DEFAULT 'scheduled',
  mode TEXT NOT NULL DEFAULT 'livekit',
  meeting_url TEXT DEFAULT '',
  room_name TEXT NOT NULL,
  simulation_id TEXT,
  published INTEGER NOT NULL DEFAULT 1,
  started_at TEXT,
  ended_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_class_attendance (
  attendance_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_uid TEXT NOT NULL,
  student_id TEXT,
  user_name TEXT NOT NULL,
  role TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  left_at TEXT,
  status TEXT NOT NULL DEFAULT 'Present'
);

CREATE TABLE IF NOT EXISTS live_class_messages (
  msg_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sender_uid TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  message_type TEXT NOT NULL DEFAULT 'chat',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_whiteboards (
  session_id TEXT PRIMARY KEY,
  pages_json TEXT NOT NULL,
  current_page INTEGER NOT NULL DEFAULT 0,
  snapshot_data_url TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- 8. Study Materials, Video Lectures, Assignments & Student Attendance
CREATE TABLE IF NOT EXISTS study_materials_v2 (
  material_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'all',
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  batch_id TEXT NOT NULL DEFAULT 'all',
  subject TEXT NOT NULL,
  chapter TEXT DEFAULT '',
  material_type TEXT NOT NULL DEFAULT 'PDF Notes',
  file_url TEXT NOT NULL DEFAULT '',
  file_data_url TEXT,
  mime_type TEXT,
  file_size_label TEXT DEFAULT '',
  pages_label TEXT DEFAULT '',
  preview_text TEXT DEFAULT '',
  teacher_uid TEXT,
  teacher_name TEXT,
  publish_status TEXT NOT NULL DEFAULT 'published',
  publish_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_lectures_v2 (
  video_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'all',
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  batch_id TEXT NOT NULL DEFAULT 'all',
  subject TEXT NOT NULL,
  chapter TEXT DEFAULT '',
  topic TEXT DEFAULT '',
  teacher_name TEXT NOT NULL,
  teacher_uid TEXT,
  duration TEXT NOT NULL DEFAULT '20:00',
  video_url TEXT NOT NULL DEFAULT '',
  thumbnail_url TEXT NOT NULL DEFAULT '',
  objectives_json TEXT NOT NULL DEFAULT '[]',
  notes_summary TEXT DEFAULT '',
  publish_status TEXT NOT NULL DEFAULT 'published',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_progress_v2 (
  progress_id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  video_id TEXT NOT NULL,
  progress_pct INTEGER NOT NULL DEFAULT 0,
  bookmarked INTEGER NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assignments_v2 (
  assignment_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  branch_id TEXT NOT NULL DEFAULT 'all',
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  batch_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  due_date TEXT NOT NULL,
  max_marks INTEGER NOT NULL DEFAULT 20,
  attachment_url TEXT DEFAULT '',
  author_uid TEXT NOT NULL,
  author_name TEXT NOT NULL,
  publish_status TEXT NOT NULL DEFAULT 'published',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assignment_submissions (
  submission_id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL,
  student_uid TEXT NOT NULL,
  student_id TEXT,
  student_name TEXT NOT NULL,
  submission_text TEXT DEFAULT '',
  attachment_url TEXT DEFAULT '',
  attachment_data_url TEXT,
  status TEXT NOT NULL DEFAULT 'submitted',
  marks_awarded INTEGER,
  teacher_feedback TEXT,
  graded_by_uid TEXT,
  submitted_at TEXT NOT NULL,
  graded_at TEXT
);

CREATE TABLE IF NOT EXISTS attendance_records (
  record_id TEXT PRIMARY KEY,
  date_key TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  student_uid TEXT,
  student_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Present',
  remarks TEXT DEFAULT '',
  marked_by_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(date_key, batch_id, student_id)
);

-- 9. Question Bank & Dual-Mode CBT Examination System
CREATE TABLE IF NOT EXISTS question_bank (
  question_id TEXT PRIMARY KEY,
  question_type TEXT NOT NULL DEFAULT 'mcq',
  subject TEXT NOT NULL,
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  chapter TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'Medium',
  marks REAL NOT NULL DEFAULT 1,
  negative_marks REAL NOT NULL DEFAULT 0,
  collection_tag TEXT DEFAULT '',
  prompt TEXT NOT NULL,
  diagram_url TEXT DEFAULT '',
  equation_latex TEXT DEFAULT '',
  options_json TEXT NOT NULL DEFAULT '[]',
  match_pairs_json TEXT NOT NULL DEFAULT '[]',
  correct_answer TEXT NOT NULL DEFAULT '',
  explanation TEXT DEFAULT '',
  rubric TEXT DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'approved',
  author_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exams (
  exam_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'practice',
  branch_id TEXT NOT NULL DEFAULT 'all',
  class_level TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  batch_id TEXT NOT NULL DEFAULT 'all',
  subject TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  total_marks REAL NOT NULL DEFAULT 20,
  negative_marking INTEGER NOT NULL DEFAULT 0,
  randomize_questions INTEGER NOT NULL DEFAULT 0,
  question_ids_json TEXT NOT NULL DEFAULT '[]',
  publish_status TEXT NOT NULL DEFAULT 'published',
  starts_at TEXT,
  ends_at TEXT,
  show_answers_after_close INTEGER NOT NULL DEFAULT 1,
  created_by_uid TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_attempts (
  attempt_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  student_uid TEXT NOT NULL,
  student_id TEXT,
  student_name TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress',
  question_order_json TEXT NOT NULL DEFAULT '[]',
  answers_json TEXT NOT NULL DEFAULT '{}',
  marked_review_json TEXT NOT NULL DEFAULT '[]',
  auto_score REAL NOT NULL DEFAULT 0,
  manual_score REAL NOT NULL DEFAULT 0,
  total_score REAL NOT NULL DEFAULT 0,
  max_score REAL NOT NULL DEFAULT 0,
  topic_breakdown_json TEXT NOT NULL DEFAULT '[]',
  integrity_count INTEGER NOT NULL DEFAULT 0,
  evaluation_status TEXT NOT NULL DEFAULT 'auto_graded',
  deadline_at INTEGER,
  started_at TEXT NOT NULL,
  submitted_at TEXT,
  graded_by_uid TEXT,
  graded_at TEXT
);

-- 10. Virtual Science & Mathematics Laboratory (56 Modules + Observations)
CREATE TABLE IF NOT EXISTS simulations_catalog (
  sim_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subject TEXT NOT NULL,
  class_range TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'All',
  topic TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'Beginner',
  mode TEXT NOT NULL DEFAULT '2D',
  engine_type TEXT NOT NULL,
  duration TEXT NOT NULL DEFAULT '15 min',
  description TEXT NOT NULL,
  formula TEXT NOT NULL DEFAULT '',
  instructions_json TEXT NOT NULL DEFAULT '[]',
  conclusion TEXT NOT NULL DEFAULT '',
  controls_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  published INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS simulation_observations (
  obs_id TEXT PRIMARY KEY,
  sim_id TEXT NOT NULL,
  user_uid TEXT NOT NULL,
  user_name TEXT NOT NULL,
  parameters_json TEXT NOT NULL DEFAULT '{}',
  observation_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 11. Announcements, Events, In-App Notifications & Full Public Homepage CMS
CREATE TABLE IF NOT EXISTS announcements_v2 (
  announcement_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  body TEXT NOT NULL,
  poster_url TEXT DEFAULT '',
  branch_id TEXT NOT NULL DEFAULT 'all',
  class_level TEXT NOT NULL DEFAULT 'All',
  batch_id TEXT NOT NULL DEFAULT 'all',
  audience TEXT NOT NULL DEFAULT 'all',
  pinned INTEGER NOT NULL DEFAULT 0,
  publish_status TEXT NOT NULL DEFAULT 'published',
  publish_at TEXT,
  event_date TEXT,
  expires_at TEXT,
  cta_label TEXT DEFAULT '',
  cta_url TEXT DEFAULT '',
  author_uid TEXT NOT NULL,
  author_name TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS in_app_notifications (
  notif_id TEXT PRIMARY KEY,
  target_uid TEXT NOT NULL,
  target_role TEXT,
  branch_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'announcement',
  link_route TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_cms_items (
  item_id TEXT PRIMARY KEY,
  section_type TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT DEFAULT '',
  body TEXT DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  image_url TEXT DEFAULT '',
  link_url TEXT DEFAULT '',
  published INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_section_visibility (
  section_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fee_ledger_student ON fee_ledger(student_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_attendance_batch_date ON attendance_records(batch_id, date_key);
CREATE INDEX IF NOT EXISTS idx_qbank_subject_class ON question_bank(subject, class_level, status);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_student ON exam_attempts(student_uid, exam_id);
CREATE INDEX IF NOT EXISTS idx_announcements_v2_branch ON announcements_v2(branch_id, publish_status, pinned);
CREATE INDEX IF NOT EXISTS idx_in_app_notif_target ON in_app_notifications(target_uid, is_read);
CREATE INDEX IF NOT EXISTS idx_site_cms_type ON site_cms_items(section_type, sort_order);
