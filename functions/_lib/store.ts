import { randomHex } from './security';
import {
  AdmissionStatusValue,
  AuthAccountRow,
  D1Database,
  LoginHistoryRow,
  NotificationRow,
  OtpChallengeRow,
  PasswordResetRequestRow,
  ServerBranchId,
  ServerBranchScope,
  ServerRole,
  UserSessionRow,
} from './types';
import {
  BASELINE_QUESTION_BANK,
  buildTopicBreakdown,
  CbtQuestionType,
  gradeQuestionAnswer,
  GradingQuestionRow,
  MatchPair,
  normalizeDifficulty,
  normalizeQuestionType,
  parseMatchPairsString,
  parseQuestionCsvOrTsv,
  QuestionGradeOutcome,
  shuffleQuestionIds,
} from '../../shared/cbtEngine';
import { SIMULATIONS_BY_ID, VIRTUAL_LAB_56_SIMULATIONS } from '../../shared/simulationsCatalog';
import { findTimetableConflict, TimetableCandidate } from '../../shared/timetableUtils';
import { AnalyticsDateWindow } from '../../shared/analyticsUtils';
import { maskEmailForSession, maskSessionIp, parseDeviceInfo } from '../../shared/sessionUtils';

let initializedDbs = new WeakSet<object>();

export class EriD1Store {
  public readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  nowIso(): string {
    return new Date().toISOString();
  }

  generateId(prefix: string): string {
    return `${prefix}_${Date.now()}_${randomHex(4)}`;
  }

  async ensureReady(): Promise<void> {
    if (initializedDbs.has(this.db)) return;

    const ddlStatements = [
      `CREATE TABLE IF NOT EXISTS auth_accounts (uid TEXT PRIMARY KEY, student_id TEXT UNIQUE, full_name TEXT NOT NULL, phone_e164 TEXT UNIQUE, country_code TEXT, email TEXT UNIQUE, password_hash TEXT, role TEXT NOT NULL, branch_id TEXT NOT NULL, branch_scope TEXT NOT NULL DEFAULT 'none', curriculum TEXT NOT NULL, class_id TEXT, subject TEXT, batch_id TEXT, academic_session TEXT, learning_mode TEXT, guardian_name TEXT, country TEXT, registration_method TEXT, phone_verified INTEGER NOT NULL DEFAULT 0, email_verified INTEGER NOT NULL DEFAULT 0, admission_status TEXT NOT NULL, account_status TEXT NOT NULL DEFAULT 'active', token_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS otp_challenges (challenge_id TEXT PRIMARY KEY, phone_e164 TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL, provider TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5, verified INTEGER NOT NULL DEFAULT 0, verification_token TEXT, used INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS public_enquiries (enquiry_id TEXT PRIMARY KEY, idempotency_key TEXT UNIQUE, student_name TEXT NOT NULL, phone_e164 TEXT, phone_raw TEXT NOT NULL, country_code TEXT, email TEXT, program TEXT NOT NULL, board TEXT, message TEXT, branch_name TEXT NOT NULL, branch_id TEXT NOT NULL, study_mode TEXT NOT NULL, admission_status TEXT NOT NULL DEFAULT 'New Enquiry', created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS admission_applications (application_id TEXT PRIMARY KEY, student_id TEXT, uid TEXT, full_name TEXT NOT NULL, phone_e164 TEXT, country_code TEXT, email TEXT, guardian_name TEXT, class_id TEXT, subject TEXT, board TEXT, message TEXT, branch_id TEXT NOT NULL, batch_id TEXT, academic_session TEXT, learning_mode TEXT, registration_method TEXT NOT NULL, phone_verified INTEGER NOT NULL DEFAULT 0, email_verified INTEGER NOT NULL DEFAULT 0, admission_status TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS students (student_id TEXT PRIMARY KEY, uid TEXT UNIQUE, roll_no TEXT NOT NULL, full_name TEXT NOT NULL, phone_e164 TEXT, country_code TEXT, email TEXT, guardian_name TEXT, class_id TEXT NOT NULL, subject TEXT, branch_id TEXT NOT NULL, batch_id TEXT NOT NULL, academic_session TEXT NOT NULL, curriculum TEXT NOT NULL, registration_method TEXT, phone_verified INTEGER NOT NULL DEFAULT 0, email_verified INTEGER NOT NULL DEFAULT 0, admission_status TEXT NOT NULL, account_status TEXT NOT NULL DEFAULT 'active', fee_status TEXT NOT NULL DEFAULT 'Unpaid', fee_amount INTEGER NOT NULL DEFAULT 2500, fee_paid INTEGER NOT NULL DEFAULT 0, fee_due INTEGER NOT NULL DEFAULT 2500, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS notifications (notification_id TEXT PRIMARY KEY, idempotency_key TEXT UNIQUE NOT NULL, type TEXT NOT NULL, student_name TEXT NOT NULL, phone_number TEXT, country_code TEXT, email TEXT, registration_type TEXT NOT NULL, selected_course TEXT NOT NULL, branch_id TEXT NOT NULL, verification_status TEXT NOT NULL, admission_status TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, application_id TEXT, student_id TEXT, email_alert_status TEXT NOT NULL DEFAULT 'not_configured', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS audit_logs (log_id TEXT PRIMARY KEY, actor_uid TEXT NOT NULL, actor_role TEXT NOT NULL, action TEXT NOT NULL, target_path TEXT NOT NULL, branch_id TEXT, details TEXT, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS payment_orders (order_id TEXT PRIMARY KEY, uid TEXT NOT NULL, student_id TEXT, amount_paise INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'INR', receipt TEXT, status TEXT NOT NULL DEFAULT 'created', payment_id TEXT, signature_verified INTEGER NOT NULL DEFAULT 0, webhook_event TEXT, notes_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS rate_limits (bucket_key TEXT PRIMARY KEY, hits_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_branches (id TEXT PRIMARY KEY, name TEXT NOT NULL, short_name TEXT NOT NULL, address TEXT NOT NULL, timings TEXT NOT NULL, maps_url TEXT NOT NULL, phone TEXT NOT NULL, badge TEXT NOT NULL, accessibility_note TEXT NOT NULL DEFAULT '', rating_label TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_contact (id TEXT PRIMARY KEY, phone_primary TEXT NOT NULL, whatsapp_number TEXT NOT NULL, email TEXT NOT NULL, instagram_url TEXT NOT NULL DEFAULT '', youtube_url TEXT NOT NULL DEFAULT '', facebook_url TEXT NOT NULL DEFAULT '', telegram_url TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_posters (id TEXT PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT NOT NULL, badge TEXT NOT NULL, image_url TEXT NOT NULL DEFAULT '', cta_label TEXT NOT NULL, cta_action TEXT NOT NULL DEFAULT 'scroll_enquiry', cta_target TEXT NOT NULL DEFAULT '', accent TEXT NOT NULL DEFAULT 'navy', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_courses (id TEXT PRIMARY KEY, tag TEXT NOT NULL, tag_color TEXT NOT NULL DEFAULT 'blue', title TEXT NOT NULL, boards TEXT NOT NULL, highlights_json TEXT NOT NULL, fee_summary TEXT NOT NULL, overview TEXT NOT NULL, schedule_note TEXT NOT NULL, image_url TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_teachers (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, subjects TEXT NOT NULL, experience TEXT NOT NULL, bio TEXT NOT NULL, photo_url TEXT NOT NULL DEFAULT '', intro_notes TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_videos (id TEXT PRIMARY KEY, title TEXT NOT NULL, subject TEXT NOT NULL, class_level TEXT NOT NULL, teacher_name TEXT NOT NULL, duration TEXT NOT NULL, thumbnail_url TEXT NOT NULL DEFAULT '', description TEXT NOT NULL, key_topics_json TEXT NOT NULL, is_featured_preview INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_announcements (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, date_label TEXT NOT NULL, body TEXT NOT NULL, cta_label TEXT NOT NULL DEFAULT 'Enquire Now', created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS sample_test_questions (id TEXT PRIMARY KEY, subject TEXT NOT NULL, class_level TEXT NOT NULL, prompt TEXT NOT NULL, options_json TEXT NOT NULL, correct_idx INTEGER NOT NULL, explanation TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS sample_test_attempts (attempt_id TEXT PRIMARY KEY, student_name TEXT NOT NULL, class_level TEXT NOT NULL, score INTEGER NOT NULL, max_score INTEGER NOT NULL, percentage INTEGER NOT NULL, answers_json TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS password_reset_requests (request_id TEXT PRIMARY KEY, target_uid TEXT NOT NULL, requested_role TEXT NOT NULL, identifier_submitted TEXT NOT NULL, verification_note TEXT, status TEXT NOT NULL DEFAULT 'pending', token_hash TEXT, token_expires_at INTEGER, approved_by_uid TEXT, rejection_reason TEXT, consumed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS feature_flags (feature_key TEXT PRIMARY KEY, label TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'free', enabled INTEGER NOT NULL DEFAULT 1, visibility_rules_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS batches (batch_id TEXT PRIMARY KEY, name TEXT NOT NULL, branch_id TEXT NOT NULL, class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'CBSE', subjects_json TEXT NOT NULL DEFAULT '[]', teacher_uid TEXT, teacher_name TEXT, schedule_summary TEXT DEFAULT '', capacity INTEGER NOT NULL DEFAULT 40, archived INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS fee_plans (plan_id TEXT PRIMARY KEY, name TEXT NOT NULL, branch_id TEXT NOT NULL DEFAULT 'all', class_level TEXT NOT NULL DEFAULT 'All', frequency TEXT NOT NULL DEFAULT 'Monthly', amount INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'INR', description TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS fee_ledger (ledger_id TEXT PRIMARY KEY, student_id TEXT NOT NULL, student_uid TEXT, branch_id TEXT NOT NULL, plan_id TEXT, billing_label TEXT NOT NULL, base_amount INTEGER NOT NULL, discount_amount INTEGER NOT NULL DEFAULT 0, net_amount INTEGER NOT NULL, paid_amount INTEGER NOT NULL DEFAULT 0, due_amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'Unpaid', payment_method TEXT, receipt_no TEXT, verified_by_uid TEXT, paid_at TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS timetable_slots (slot_id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, batch_id TEXT NOT NULL, class_level TEXT NOT NULL, subject TEXT NOT NULL, teacher_uid TEXT, teacher_name TEXT NOT NULL, day_of_week TEXT NOT NULL, start_time_ist TEXT NOT NULL, end_time_ist TEXT NOT NULL, room_or_link TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS live_classes (session_id TEXT PRIMARY KEY, title TEXT NOT NULL, branch_id TEXT NOT NULL, batch_id TEXT NOT NULL, class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', subject TEXT NOT NULL, teacher_uid TEXT, teacher_name TEXT NOT NULL, scheduled_at TEXT NOT NULL, duration_minutes INTEGER NOT NULL DEFAULT 60, status TEXT NOT NULL DEFAULT 'scheduled', mode TEXT NOT NULL DEFAULT 'livekit', meeting_url TEXT DEFAULT '', room_name TEXT NOT NULL, simulation_id TEXT, published INTEGER NOT NULL DEFAULT 1, started_at TEXT, ended_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS live_class_attendance (attendance_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_uid TEXT NOT NULL, student_id TEXT, user_name TEXT NOT NULL, role TEXT NOT NULL, joined_at TEXT NOT NULL, left_at TEXT, status TEXT NOT NULL DEFAULT 'Present')`,
      `CREATE TABLE IF NOT EXISTS live_class_messages (msg_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, sender_uid TEXT NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, message_type TEXT NOT NULL DEFAULT 'chat', body TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS live_whiteboards (session_id TEXT PRIMARY KEY, pages_json TEXT NOT NULL, current_page INTEGER NOT NULL DEFAULT 0, snapshot_data_url TEXT, updated_by TEXT, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS study_materials_v2 (material_id TEXT PRIMARY KEY, title TEXT NOT NULL, branch_id TEXT NOT NULL DEFAULT 'all', class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', batch_id TEXT NOT NULL DEFAULT 'all', subject TEXT NOT NULL, chapter TEXT DEFAULT '', material_type TEXT NOT NULL DEFAULT 'PDF Notes', file_url TEXT NOT NULL DEFAULT '', file_data_url TEXT, mime_type TEXT, file_size_label TEXT DEFAULT '', pages_label TEXT DEFAULT '', preview_text TEXT DEFAULT '', teacher_uid TEXT, teacher_name TEXT, publish_status TEXT NOT NULL DEFAULT 'published', publish_at TEXT, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS video_lectures_v2 (video_id TEXT PRIMARY KEY, title TEXT NOT NULL, branch_id TEXT NOT NULL DEFAULT 'all', class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', batch_id TEXT NOT NULL DEFAULT 'all', subject TEXT NOT NULL, chapter TEXT DEFAULT '', topic TEXT DEFAULT '', teacher_name TEXT NOT NULL, teacher_uid TEXT, duration TEXT NOT NULL DEFAULT '20:00', video_url TEXT NOT NULL DEFAULT '', thumbnail_url TEXT NOT NULL DEFAULT '', objectives_json TEXT NOT NULL DEFAULT '[]', notes_summary TEXT DEFAULT '', publish_status TEXT NOT NULL DEFAULT 'published', archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS video_progress_v2 (progress_id TEXT PRIMARY KEY, user_uid TEXT NOT NULL, video_id TEXT NOT NULL, progress_pct INTEGER NOT NULL DEFAULT 0, bookmarked INTEGER NOT NULL DEFAULT 0, notes TEXT DEFAULT '', updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS assignments_v2 (assignment_id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', branch_id TEXT NOT NULL DEFAULT 'all', class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', batch_id TEXT NOT NULL, subject TEXT NOT NULL, due_date TEXT NOT NULL, max_marks INTEGER NOT NULL DEFAULT 20, attachment_url TEXT DEFAULT '', author_uid TEXT NOT NULL, author_name TEXT NOT NULL, publish_status TEXT NOT NULL DEFAULT 'published', archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS assignment_submissions (submission_id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, student_uid TEXT NOT NULL, student_id TEXT, student_name TEXT NOT NULL, submission_text TEXT DEFAULT '', attachment_url TEXT DEFAULT '', attachment_data_url TEXT, status TEXT NOT NULL DEFAULT 'submitted', marks_awarded INTEGER, teacher_feedback TEXT, graded_by_uid TEXT, submitted_at TEXT NOT NULL, graded_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS attendance_records (record_id TEXT PRIMARY KEY, date_key TEXT NOT NULL, branch_id TEXT NOT NULL, batch_id TEXT NOT NULL, student_id TEXT NOT NULL, student_uid TEXT, student_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Present', remarks TEXT DEFAULT '', marked_by_uid TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(date_key, batch_id, student_id))`,
      `CREATE TABLE IF NOT EXISTS question_bank (question_id TEXT PRIMARY KEY, question_type TEXT NOT NULL DEFAULT 'mcq', subject TEXT NOT NULL, class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', chapter TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '', difficulty TEXT NOT NULL DEFAULT 'Medium', marks REAL NOT NULL DEFAULT 1, negative_marks REAL NOT NULL DEFAULT 0, collection_tag TEXT DEFAULT '', prompt TEXT NOT NULL, diagram_url TEXT DEFAULT '', equation_latex TEXT DEFAULT '', options_json TEXT NOT NULL DEFAULT '[]', match_pairs_json TEXT NOT NULL DEFAULT '[]', correct_answer TEXT NOT NULL DEFAULT '', explanation TEXT DEFAULT '', rubric TEXT DEFAULT '', source TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL DEFAULT 'approved', author_uid TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS exams (exam_id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'practice', branch_id TEXT NOT NULL DEFAULT 'all', class_level TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', batch_id TEXT NOT NULL DEFAULT 'all', subject TEXT NOT NULL, duration_minutes INTEGER NOT NULL DEFAULT 30, total_marks REAL NOT NULL DEFAULT 20, negative_marking INTEGER NOT NULL DEFAULT 0, randomize_questions INTEGER NOT NULL DEFAULT 0, question_ids_json TEXT NOT NULL DEFAULT '[]', publish_status TEXT NOT NULL DEFAULT 'published', starts_at TEXT, ends_at TEXT, show_answers_after_close INTEGER NOT NULL DEFAULT 1, created_by_uid TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS exam_attempts (attempt_id TEXT PRIMARY KEY, exam_id TEXT NOT NULL, student_uid TEXT NOT NULL, student_id TEXT, student_name TEXT NOT NULL, branch_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'in_progress', question_order_json TEXT NOT NULL DEFAULT '[]', answers_json TEXT NOT NULL DEFAULT '{}', marked_review_json TEXT NOT NULL DEFAULT '[]', auto_score REAL NOT NULL DEFAULT 0, manual_score REAL NOT NULL DEFAULT 0, total_score REAL NOT NULL DEFAULT 0, max_score REAL NOT NULL DEFAULT 0, topic_breakdown_json TEXT NOT NULL DEFAULT '[]', integrity_count INTEGER NOT NULL DEFAULT 0, evaluation_status TEXT NOT NULL DEFAULT 'auto_graded', deadline_at INTEGER, started_at TEXT NOT NULL, submitted_at TEXT, graded_by_uid TEXT, graded_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS simulations_catalog (sim_id TEXT PRIMARY KEY, title TEXT NOT NULL, subject TEXT NOT NULL, class_range TEXT NOT NULL, board TEXT NOT NULL DEFAULT 'All', topic TEXT NOT NULL DEFAULT '', difficulty TEXT NOT NULL DEFAULT 'Beginner', mode TEXT NOT NULL DEFAULT '2D', engine_type TEXT NOT NULL, duration TEXT NOT NULL DEFAULT '15 min', description TEXT NOT NULL, formula TEXT NOT NULL DEFAULT '', instructions_json TEXT NOT NULL DEFAULT '[]', conclusion TEXT NOT NULL DEFAULT '', controls_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, published INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS simulation_observations (obs_id TEXT PRIMARY KEY, sim_id TEXT NOT NULL, user_uid TEXT NOT NULL, user_name TEXT NOT NULL, parameters_json TEXT NOT NULL DEFAULT '{}', observation_text TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS announcements_v2 (announcement_id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'General', body TEXT NOT NULL, poster_url TEXT DEFAULT '', branch_id TEXT NOT NULL DEFAULT 'all', class_level TEXT NOT NULL DEFAULT 'All', batch_id TEXT NOT NULL DEFAULT 'all', audience TEXT NOT NULL DEFAULT 'all', pinned INTEGER NOT NULL DEFAULT 0, publish_status TEXT NOT NULL DEFAULT 'published', publish_at TEXT, event_date TEXT, expires_at TEXT, cta_label TEXT DEFAULT '', cta_url TEXT DEFAULT '', author_uid TEXT NOT NULL, author_name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS in_app_notifications (notif_id TEXT PRIMARY KEY, target_uid TEXT NOT NULL, target_role TEXT, branch_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'announcement', link_route TEXT, is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_cms_items (item_id TEXT PRIMARY KEY, section_type TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT DEFAULT '', body TEXT DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}', image_url TEXT DEFAULT '', link_url TEXT DEFAULT '', published INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS site_section_visibility (section_key TEXT PRIMARY KEY, label TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS fee_transactions (tx_id TEXT PRIMARY KEY, ledger_id TEXT NOT NULL, student_id TEXT NOT NULL, student_uid TEXT, branch_id TEXT NOT NULL, amount INTEGER NOT NULL, payment_method TEXT NOT NULL, reference_no TEXT, idempotency_key TEXT UNIQUE, receipt_id TEXT NOT NULL, receipt_no TEXT NOT NULL, recorded_by_uid TEXT NOT NULL, notes TEXT, paid_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS receipts (receipt_id TEXT PRIMARY KEY, receipt_no TEXT UNIQUE NOT NULL, tx_id TEXT UNIQUE NOT NULL, ledger_id TEXT NOT NULL, student_id TEXT NOT NULL, student_uid TEXT, student_name TEXT NOT NULL, admission_number TEXT, class_id TEXT, batch_id TEXT, branch_id TEXT NOT NULL, billing_label TEXT NOT NULL, amount_paid INTEGER NOT NULL, total_net INTEGER NOT NULL, balance_after INTEGER NOT NULL, payment_method TEXT NOT NULL, issued_by_uid TEXT NOT NULL, issued_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS access_grants (grant_id TEXT PRIMARY KEY, user_uid TEXT NOT NULL, feature_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', expires_at TEXT, granted_by_uid TEXT, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS login_history (event_id TEXT PRIMARY KEY, uid TEXT, identifier_masked TEXT, role TEXT, event_type TEXT NOT NULL, method TEXT NOT NULL, success INTEGER NOT NULL, ip_address TEXT, user_agent TEXT, details TEXT, created_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_login_history_uid ON login_history(uid, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_login_history_role ON login_history(role, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS user_sessions (session_id TEXT PRIMARY KEY, uid TEXT NOT NULL, role TEXT NOT NULL, token_version INTEGER NOT NULL, auth_method TEXT NOT NULL, device_label TEXT NOT NULL, device_type TEXT NOT NULL DEFAULT 'desktop', browser TEXT NOT NULL DEFAULT 'Browser', os TEXT NOT NULL DEFAULT 'Unknown OS', ip_address TEXT, user_agent TEXT, remember_me INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, revoked_by_uid TEXT, revoke_reason TEXT)`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_uid_active ON user_sessions(uid, revoked_at, expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_created ON user_sessions(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_access_grants_uid ON access_grants(user_uid, status)`,
      `CREATE INDEX IF NOT EXISTS idx_pwr_target_uid ON password_reset_requests(target_uid)`,
      `CREATE INDEX IF NOT EXISTS idx_pwr_status ON password_reset_requests(status)`,
      `CREATE INDEX IF NOT EXISTS idx_pwr_token_hash ON password_reset_requests(token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_fee_ledger_student ON fee_ledger(student_id, branch_id)`,
      `CREATE INDEX IF NOT EXISTS idx_fee_tx_student ON fee_transactions(student_id, branch_id, paid_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_receipts_student ON receipts(student_id, branch_id, issued_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_batch_date ON attendance_records(batch_id, date_key)`,
      `CREATE INDEX IF NOT EXISTS idx_qbank_subject_class ON question_bank(subject, class_level, status)`,
      `CREATE INDEX IF NOT EXISTS idx_exam_attempts_student ON exam_attempts(student_uid, exam_id)`,
      `CREATE INDEX IF NOT EXISTS idx_announcements_v2_branch ON announcements_v2(branch_id, publish_status, pinned)`,
      `CREATE INDEX IF NOT EXISTS idx_in_app_notif_target ON in_app_notifications(target_uid, is_read)`,
      `CREATE INDEX IF NOT EXISTS idx_site_cms_type ON site_cms_items(section_type, sort_order)`,
    ];

    await this.db.batch(ddlStatements.map((sql) => this.db.prepare(sql)));
    await this.ensureColumn('auth_accounts', 'permissions_json', "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn('auth_accounts', 'failed_login_attempts', 'INTEGER NOT NULL DEFAULT 0');
    await this.ensureColumn('auth_accounts', 'last_failed_login_at', 'TEXT');
    await this.ensureColumn('auth_accounts', 'locked_until', 'INTEGER');
    await this.ensureColumn('auth_accounts', 'password_updated_at', 'TEXT');
    await this.ensureColumn('auth_accounts', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
    await this.ensureColumn('auth_accounts', 'admission_number', 'TEXT');
    await this.ensureColumn('auth_accounts', 'activation_status', "TEXT NOT NULL DEFAULT 'active'");
    await this.ensureColumn('auth_accounts', 'activated_at', 'TEXT');
    await this.ensureColumn('public_enquiries', 'guardian_name', 'TEXT');
    await this.ensureColumn('public_enquiries', 'district', 'TEXT');
    await this.ensureColumn('public_enquiries', 'state', 'TEXT');
    await this.ensureColumn('public_enquiries', 'city', 'TEXT');
    await this.ensureColumn('public_enquiries', 'country', 'TEXT');
    await this.ensureColumn('public_enquiries', 'subjects_json', "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn('public_enquiries', 'follow_up_date', 'TEXT');
    await this.ensureColumn('public_enquiries', 'follow_up_notes', 'TEXT');
    await this.ensureColumn('public_enquiries', 'assigned_to_uid', 'TEXT');
    await this.ensureColumn('public_enquiries', 'converted_student_id', 'TEXT');
    await this.ensureColumn('public_enquiries', 'updated_at', 'TEXT');
    await this.ensureColumn('admission_applications', 'district', 'TEXT');
    await this.ensureColumn('admission_applications', 'state', 'TEXT');
    await this.ensureColumn('admission_applications', 'city', 'TEXT');
    await this.ensureColumn('admission_applications', 'country', 'TEXT');
    await this.ensureColumn('admission_applications', 'subjects_json', "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn('admission_applications', 'follow_up_date', 'TEXT');
    await this.ensureColumn('admission_applications', 'follow_up_notes', 'TEXT');
    await this.ensureColumn('admission_applications', 'assigned_to_uid', 'TEXT');
    await this.ensureColumn('students', 'district', 'TEXT');
    await this.ensureColumn('students', 'state', 'TEXT');
    await this.ensureColumn('students', 'city', 'TEXT');
    await this.ensureColumn('students', 'country', "TEXT DEFAULT 'India'");
    await this.ensureColumn('students', 'board', 'TEXT');
    await this.ensureColumn('students', 'subjects_json', "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn('students', 'fee_plan_id', 'TEXT');
    await this.ensureColumn('students', 'discount_amount', 'INTEGER NOT NULL DEFAULT 0');
    await this.ensureColumn('students', 'discount_reason', 'TEXT');
    await this.ensureColumn('students', 'archived', 'INTEGER NOT NULL DEFAULT 0');
    await this.ensureColumn('students', 'admission_number', 'TEXT');
    await this.ensureColumn('students', 'activation_status', "TEXT NOT NULL DEFAULT 'active'");
    await this.ensureColumn('students', 'activated_at', 'TEXT');
    await this.ensureColumn('auth_accounts', 'mother_name', 'TEXT');
    await this.ensureColumn('auth_accounts', 'dob', 'TEXT');
    await this.ensureColumn('auth_accounts', 'gender', 'TEXT');
    await this.ensureColumn('auth_accounts', 'address', 'TEXT');
    await this.ensureColumn('auth_accounts', 'admission_date', 'TEXT');
    await this.ensureColumn('auth_accounts', 'assigned_teacher_uid', 'TEXT');
    await this.ensureColumn('auth_accounts', 'qualification', 'TEXT');
    await this.ensureColumn('auth_accounts', 'joining_date', 'TEXT');
    await this.ensureColumn('auth_accounts', 'salary', 'INTEGER');
    await this.ensureColumn('auth_accounts', 'assigned_classes_json', "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn('auth_accounts', 'assigned_batches_json', "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn('auth_accounts', 'archived_at', 'TEXT');
    await this.ensureColumn('auth_accounts', 'deactivated_at', 'TEXT');
    await this.ensureColumn('auth_accounts', 'status_reason', 'TEXT');
    await this.ensureColumn('auth_accounts', 'status_updated_by_uid', 'TEXT');
    await this.ensureColumn('admission_applications', 'mother_name', 'TEXT');
    await this.ensureColumn('admission_applications', 'dob', 'TEXT');
    await this.ensureColumn('admission_applications', 'gender', 'TEXT');
    await this.ensureColumn('admission_applications', 'address', 'TEXT');
    await this.ensureColumn('admission_applications', 'admission_date', 'TEXT');
    await this.ensureColumn('admission_applications', 'assigned_teacher_uid', 'TEXT');
    await this.ensureColumn('students', 'mother_name', 'TEXT');
    await this.ensureColumn('students', 'dob', 'TEXT');
    await this.ensureColumn('students', 'gender', 'TEXT');
    await this.ensureColumn('students', 'address', 'TEXT');
    await this.ensureColumn('students', 'admission_date', 'TEXT');
    await this.ensureColumn('students', 'assigned_teacher_uid', 'TEXT');
    await this.ensureColumn('fee_ledger', 'due_date', 'TEXT');
    await this.ensureColumn('otp_challenges', 'target_uid', 'TEXT');
    await this.ensureColumn('otp_challenges', 'email', 'TEXT');
    await this.ensureColumn('otp_challenges', 'ip_hash', 'TEXT');
    await this.ensureColumn('otp_challenges', 'resend_available_at', 'INTEGER');
    await this.ensureColumn('exam_attempts', 'manual_grades_json', "TEXT NOT NULL DEFAULT '{}'");
    await this.ensureColumn('study_materials_v2', 'topic', "TEXT DEFAULT ''");
    await this.ensureColumn('study_materials_v2', 'access_mode', "TEXT NOT NULL DEFAULT 'enrolled'");
    await this.ensureColumn('study_materials_v2', 'thumbnail_url', "TEXT DEFAULT ''");
    await this.ensureColumn('video_lectures_v2', 'access_mode', "TEXT NOT NULL DEFAULT 'enrolled'");
    await this.db.batch([
      this.db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_study_materials_status_branch ON study_materials_v2(archived, publish_status, branch_id)`
      ),
      this.db.prepare(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_accounts_adm_no ON auth_accounts(admission_number) WHERE admission_number IS NOT NULL AND admission_number != ''`
      ),
      this.db.prepare(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_students_adm_no ON students(admission_number) WHERE admission_number IS NOT NULL AND admission_number != ''`
      ),
      this.db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_otp_phone_purpose ON otp_challenges(phone_e164, purpose, created_at DESC)`
      ),
      this.db.prepare(`CREATE INDEX IF NOT EXISTS idx_otp_token ON otp_challenges(verification_token)`),
      this.db.prepare(`CREATE INDEX IF NOT EXISTS idx_auth_accounts_role_status ON auth_accounts(role, account_status)`),
    ]);
    await this.seedPublicSiteDefaults();
    await this.db
      .prepare("UPDATE auth_accounts SET role = 'super_admin', permissions_json = '[\"*\"]' WHERE uid = 'admin_super_7319785754' AND role = 'admin'")
      .run();
    initializedDbs.add(this.db);
  }

  private async ensureColumn(tableName: string, columnName: string, columnDef: string): Promise<void> {
    const res = await this.db.prepare(`PRAGMA table_info(${tableName})`).all<{ name: string }>();
    if (!res.results.some((c) => c.name === columnName)) {
      await this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
    }
  }

  private async seedPublicSiteDefaults(): Promise<void> {
    const now = this.nowIso();

    const branchRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_branches').first<{ cnt: number }>();
    if (!branchRow || Number(branchRow.cnt) === 0) {
      await this.db.batch([
        this.db
          .prepare(
            `INSERT OR IGNORE INTO site_branches (
              id, name, short_name, address, timings, maps_url, phone, badge, accessibility_note, rating_label, sort_order, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            'sobhan',
            'Sobhan Branch',
            'Sobhan (Deeh Tola), Darbhanga',
            'Sobhan (Deeh Tola), Darbhanga, Bihar, India (846005)',
            'Mon–Thu & Sat: 5:00 AM – 10:00 PM • Fri: Open 24 Hours',
            'https://maps.app.goo.gl/HMUZv9h1hhWWo5X5A',
            '+91 7319785754',
            'Headquarters • Est. 2020',
            '3-min drive from Manihas Kansi • Wheelchair-accessible entrance & parking',
            '4.2★ (5 Google Reviews)',
            1,
            now
          ),
        this.db
          .prepare(
            `INSERT OR IGNORE INTO site_branches (
              id, name, short_name, address, timings, maps_url, phone, badge, accessibility_note, rating_label, sort_order, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            'allalpatti',
            'Allalpatti Branch',
            'Allalpatti, Darbhanga',
            'Allalpatti, near Paras Hospital wali gali, Darbhanga, Bihar, India',
            'Mon–Sat: 6:00 AM – 8:00 PM IST',
            'https://www.google.com/maps/search/?api=1&query=Allalpatti+near+Paras+Hospital+wali+gali+Darbhanga+Bihar+India',
            '+91 7319785754',
            'Darbhanga Smart Wing',
            'Smart digital board classrooms near Paras Hospital wali gali',
            '',
            2,
            now
          ),
      ]);
    }

    const contactRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_contact').first<{ cnt: number }>();
    if (!contactRow || Number(contactRow.cnt) === 0) {
      await this.db
        .prepare(
          `INSERT OR IGNORE INTO site_contact (
            id, phone_primary, whatsapp_number, email, instagram_url, youtube_url, facebook_url, telegram_url, updated_at
          ) VALUES ('default', ?, ?, ?, '', '', '', '', ?)`
        )
        .bind('+91 7319785754', '917319785754', 'educationrevolution90@gmail.com', now)
        .run();
    }

    const posterRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_posters').first<{ cnt: number }>();
    if (!posterRow || Number(posterRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO site_posters (
        id, title, subtitle, badge, image_url, cta_label, cta_action, cta_target, accent, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind(
          'poster-respiration',
          'Respiration in Human — Class X 2027',
          'Concept-driven visual Biology lecture & board exam mastery by Chand Sir.',
          'Featured Batch • Class X 2027',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.30.17_PM_4b420b76.jpeg',
          'Watch Preview',
          'open_video_preview',
          'vid-respiration',
          'navy',
          1,
          now
        ),
        this.db.prepare(sql).bind(
          'poster-crash-course',
          'CBSE 2027 Class 10 Crash Course',
          'Science & Mathematics focused revision, NCERT drills, and weekly CBT practice tests.',
          'CBSE 2027 Prep',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          'Explore Course',
          'open_course',
          'course-crash-10',
          'blue',
          2,
          now
        ),
        this.db.prepare(sql).bind(
          'poster-bio-11-12',
          'Class 11–12 Biology Wing',
          'Concepts, anatomical diagrams, smart board models & rigorous Board preparation.',
          'Senior Secondary',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          'Explore Biology',
          'open_course',
          'course-bio-11-12',
          'emerald',
          3,
          now
        ),
        this.db.prepare(sql).bind(
          'poster-foundation',
          'Classes 4–10 Foundation Courses',
          'Build a strong conceptual base in Maths, Science, Social Science & English (CBSE | ICSE).',
          'Strong Foundation',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          'Explore Foundation',
          'open_course',
          'course-found-4-10',
          'teal',
          4,
          now
        ),
        this.db.prepare(sql).bind(
          'poster-batches',
          'Special Small Batches',
          'Small batch size, personal doubt clearing & regular assessment at Sobhan & Allalpatti.',
          '2026–27 Admissions',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.26.55_PM_a4a27543.jpeg',
          'Enquire Now',
          'scroll_enquiry',
          'Class 10 CBSE 2027 Crash Course',
          'violet',
          5,
          now
        ),
        this.db.prepare(sql).bind(
          'poster-announcements',
          'Admissions Open • 2026–27 Session',
          'Enroll in Sobhan (Deeh Tola), Allalpatti, or Online Global classes. Verify via OTP & register today.',
          'Admission Open',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          'Register Now',
          'navigate_login',
          'login',
          'amber',
          6,
          now
        ),
      ]);
    }

    const courseRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_courses').first<{ cnt: number }>();
    if (!courseRow || Number(courseRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO site_courses (
        id, tag, tag_color, title, boards, highlights_json, fee_summary, overview, schedule_note, image_url, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind(
          'course-found-4-10',
          'Classes 4–10',
          'blue',
          'Foundation Program',
          'CBSE | ICSE',
          JSON.stringify(['Mathematics, Science', 'Social Science, English', 'Weekly Chapter Assessments']),
          'Contact branch desk for current batch fee',
          'Structured multi-subject academic mentoring for Classes 4 to 10 building deep NCERT and ICSE conceptual clarity with smart board visual lessons.',
          'Offline batches at Sobhan (Deeh Tola) & Allalpatti + Online Digital Portal access',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          1,
          now
        ),
        this.db.prepare(sql).bind(
          'course-bio-11-12',
          'Class 11–12',
          'green',
          'Biology',
          'CBSE | Board & NEET Base',
          JSON.stringify(['Concepts & Diagrams', 'Board Preparation', 'Human Physiology & Genetics']),
          'Contact branch desk for current batch fee',
          'Dedicated senior secondary Biology program led by Chand Sir covering NCERT line-by-line mastery, interactive human anatomy diagrams, and timed MCQ evaluation.',
          'Available at Sobhan & Allalpatti Branches + Digital Learning Notes & Videos',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          2,
          now
        ),
        this.db.prepare(sql).bind(
          'course-crash-10',
          'Class 10',
          'amber',
          'CBSE 2027 Crash Course',
          'CBSE 2027 Board Focus',
          JSON.stringify(['Science & Mathematics', 'Revision & Practice', 'Sample Paper & CBT Drills']),
          'Contact branch desk for current batch fee',
          'Targeted Class 10 board exam preparation focusing on high-weightage Science (including Respiration in Human & Life Processes) and Mathematics problem-solving.',
          'Morning & Evening batches across Darbhanga campuses with recorded video support',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.30.17_PM_4b420b76.jpeg',
          3,
          now
        ),
      ]);
    }

    const teacherRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_teachers').first<{ cnt: number }>();
    if (!teacherRow || Number(teacherRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO site_teachers (
        id, name, role, subjects, experience, bio, photo_url, intro_notes, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind(
          'teacher-chand',
          'Chand Sir',
          'Founder & Lead Biology Educator',
          'Biology (Classes 11–12) • Class 10 Science',
          'Since 2020 at ERI Darbhanga',
          'Founder of Education Revolution Institute specializing in visual Human Physiology, Genetics, and NCERT Board Biology with interactive smart-board instruction.',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.26.55_PM_a4a27543.jpeg',
          'Focuses on visual diagram mastery—such as Human Heart double circulation and Respiratory pathways—so students retain mechanisms without rote memorization.',
          1,
          now
        ),
        this.db.prepare(sql).bind(
          'teacher-yusuf',
          'Yusuf sir',
          'Senior Faculty — Foundation & Mathematics',
          'Mathematics & Social Science (Classes 4–10)',
          'Foundation & Board Specialist',
          'Dedicated foundation mentor guiding Classes 4–10 CBSE and ICSE students through clear step-by-step Mathematics and interactive map-based learning.',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          'Combines smart-board map illustrations and structured algebra/trigonometry practice sheets for steady score improvement.',
          2,
          now
        ),
      ]);
    }

    const videoRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_videos').first<{ cnt: number }>();
    if (!videoRow || Number(videoRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO site_videos (
        id, title, subject, class_level, teacher_name, duration, thumbnail_url, description, key_topics_json, is_featured_preview, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind(
          'vid-respiration',
          'Respiration in Human — Class X 2027 Preview',
          'Biology / Science',
          'Class 10',
          'Chand Sir',
          '18:40',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.30.17_PM_4b420b76.jpeg',
          'Visual breakdown of human respiratory tract, alveoli gas exchange, aerobic vs anaerobic respiration, and ATP yield for Class X 2027 board preparation.',
          JSON.stringify(['Nasal cavity to Alveoli pathway', 'Cellular respiration & ATP', 'Board exam diagram questions']),
          1,
          1,
          now
        ),
        this.db.prepare(sql).bind(
          'vid-heart',
          'Human Heart Structure & Four Chambers — Smart Board Class',
          'Biology',
          'Class 10–12',
          'Chand Sir',
          '24:15',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          'Recorded smart-board classroom session covering Right & Left Atrium, Ventricles, Tricuspid/Mitral/Semilunar valves, Aorta, and Pulmonary circulation.',
          JSON.stringify(['Four heart chambers & septum', 'Tricuspid & Mitral valve flow', 'Pulmonary vs Systemic circuit']),
          1,
          2,
          now
        ),
        this.db.prepare(sql).bind(
          'vid-india-geo',
          'India Geography & Foundation Classroom Session',
          'Social Science & Foundation',
          'Classes 4–10',
          'Yusuf sir',
          '21:10',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          'Interactive map-based smart board classroom session helping foundation students visualize Indian states, physical features, and key board map points.',
          JSON.stringify(['Interactive India political & physical map', 'Board exam map-marking accuracy', 'Small-batch student Q&A']),
          0,
          3,
          now
        ),
      ]);
    }

    const annRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_announcements').first<{ cnt: number }>();
    if (!annRow || Number(annRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO site_announcements (id, title, category, date_label, body, cta_label, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind(
          'ann-site-1',
          'Admissions Open for 2026–27 Academic Session',
          'Admissions Notice',
          'Sobhan & Allalpatti',
          'New batches open for Classes 4–10 Foundation (CBSE/ICSE), Class 11–12 Biology, and Class 10 CBSE 2027 Crash Course. Submit an enquiry or register online.',
          'Enquire Now',
          now
        ),
        this.db.prepare(sql).bind(
          'ann-site-2',
          'Sobhan Campus Rated 4.2★ on Google Reviews',
          'Verified Institute Rating',
          '4.2 / 5 (5 Reviews)',
          'Located at Sobhan (Deeh Tola), Darbhanga (846005) — roughly a 3-minute drive from Manihas Kansi, with wheelchair-accessible entrance & parking.',
          'View on Maps',
          now
        ),
        this.db.prepare(sql).bind(
          'ann-site-3',
          'Allalpatti Branch — Smart Classroom Wing Active',
          'Branch Update',
          'Near Paras Hospital wali gali',
          'Students in central Darbhanga can attend offline smart-board sessions at Allalpatti near Paras Hospital wali gali alongside full Digital Portal access.',
          'Register Today',
          now
        ),
      ]);
    }

    const qRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM sample_test_questions').first<{ cnt: number }>();
    if (!qRow || Number(qRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO sample_test_questions (
        id, subject, class_level, prompt, options_json, correct_idx, explanation, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind(
          'sq-1',
          'Biology',
          'Class 10–12',
          'Which valve prevents backflow of oxygenated blood from the Left Ventricle into the Left Atrium?',
          JSON.stringify(['Tricuspid valve', 'Mitral (Bicuspid) valve', 'Pulmonary semilunar valve', 'Sinoatrial valve']),
          1,
          'The Mitral (Bicuspid) valve sits between the left atrium and left ventricle and prevents backflow during ventricular systole.',
          1
        ),
        this.db.prepare(sql).bind(
          'sq-2',
          'Biology',
          'Class 10',
          'Where does aerobic breakdown of pyruvate into CO₂, water, and maximum ATP take place in human cells?',
          JSON.stringify(['Cytoplasm', 'Alveoli', 'Mitochondria', 'Golgi apparatus']),
          2,
          'Pyruvate enters mitochondria for the Krebs cycle and oxidative phosphorylation, generating high ATP in aerobic respiration.',
          2
        ),
        this.db.prepare(sql).bind(
          'sq-3',
          'Mathematics',
          'Class 10',
          'If sin θ = 3/5 for an acute angle θ, what is the value of cos θ?',
          JSON.stringify(['4/5', '3/4', '5/4', '2/5']),
          0,
          'Using sin²θ + cos²θ = 1, cos θ = √(1 − 9/25) = √(16/25) = 4/5.',
          3
        ),
        this.db.prepare(sql).bind(
          'sq-4',
          'Science (Physics)',
          'Class 10',
          'A 12 V battery is connected across a 4 Ω resistor. What current flows through the resistor according to Ohm’s Law?',
          JSON.stringify(['0.33 A', '3 A', '8 A', '48 A']),
          1,
          'By Ohm’s Law I = V / R = 12 V / 4 Ω = 3 A.',
          4
        ),
        this.db.prepare(sql).bind(
          'sq-5',
          'Biology',
          'Class 10–12',
          'Which blood vessel carries oxygenated blood from the lungs back to the Left Atrium of the human heart?',
          JSON.stringify(['Pulmonary artery', 'Superior vena cava', 'Pulmonary vein', 'Aorta']),
          2,
          'Pulmonary veins are the only veins carrying oxygenated blood, returning it from the lungs to the left atrium.',
          5
        ),
      ]);
    }

    const flagRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM feature_flags').first<{ cnt: number }>();
    if (!flagRow || Number(flagRow.cnt) === 0) {
      const defaultRules = JSON.stringify({ classes: [], boards: [], branches: [], batches: [] });
      const sql = `INSERT OR IGNORE INTO feature_flags (
        feature_key, label, mode, enabled, visibility_rules_json, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'system_seed', ?)`;
      const defaultFlags: Array<[string, string, string, number]> = [
        ['enquiries_admissions', 'Enquiries & Admissions Pipeline', 'free', 1],
        ['student_portal', 'Indian Student Portal', 'free', 1],
        ['teacher_portal', 'Teacher Academic Workspace', 'free', 1],
        ['international_portal', 'International Student Wing', 'paid', 1],
        ['fee_management', 'Fees, Plans & Payment Ledger', 'free', 1],
        ['notes', 'Study Notes & PDF Materials', 'free', 1],
        ['tests', 'Online CBT Exam & Practice Engine', 'paid', 1],
        ['live', 'Live Online Classroom & Whiteboard', 'paid', 1],
        ['labs', 'Virtual Science & Math Lab (56 Sims)', 'free', 1],
        ['videos', 'Recorded Video Lectures', 'paid', 1],
        ['recordings', 'Class Recordings & Replay Archive', 'paid', 1],
        ['announcements_events', 'Announcements & Events Scheduler', 'free', 1],
        ['analytics_reports', 'Analytics & Exportable Reports', 'free', 1],
      ];
      await this.db.batch(
        defaultFlags.map(([key, label, mode, enabled]) =>
          this.db.prepare(sql).bind(key, label, mode, enabled, defaultRules, now)
        )
      );
    }

    const batchRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM batches').first<{ cnt: number }>();
    if (!batchRow || Number(batchRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO batches (
        batch_id, name, branch_id, class_level, board, subjects_json, teacher_name, schedule_summary, capacity, archived, published, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind('batch-sobhan-bio12', 'Batch-2026', 'sobhan', 'Class 12', 'CBSE', JSON.stringify(['Biology', 'Chemistry']), 'Chand Sir', 'Mon–Sat • 04:00 PM IST', 45, now, now),
        this.db.prepare(sql).bind('batch-sobhan-found', 'Foundation-Batch-A', 'sobhan', 'Class 10', 'CBSE', JSON.stringify(['Mathematics', 'Science', 'Social Science']), 'Yusuf sir', 'Mon–Sat • 05:30 PM IST', 40, now, now),
        this.db.prepare(sql).bind('batch-allal-found', 'Allalpatti-Smart-10', 'allalpatti', 'Class 10', 'CBSE', JSON.stringify(['Mathematics', 'Science']), 'Chand Sir', 'Mon–Sat • 06:30 AM IST', 40, now, now),
        this.db.prepare(sql).bind('batch-global-igcse', 'IGCSE-Global', 'online-global', 'IGCSE Year 10', 'IGCSE', JSON.stringify(['Biology', 'Mathematics', 'Physics', 'Chemistry']), 'Chand Sir', 'Tue/Thu/Sat • 05:00 PM GST', 35, now, now),
      ]);
    }

    const planRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM fee_plans').first<{ cnt: number }>();
    if (!planRow || Number(planRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO fee_plans (
        plan_id, name, branch_id, class_level, frequency, amount, currency, description, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sql).bind('plan-found-monthly', 'Classes 4–10 Foundation Monthly', 'all', 'Class 4–10', 'Monthly', 1500, 'INR', 'Monthly offline/hybrid tuition + PDF study pack', now, now),
        this.db.prepare(sql).bind('plan-bio-monthly', 'Class 11–12 Biology Monthly', 'all', 'Class 11–12', 'Monthly', 2500, 'INR', 'Senior secondary Biology classes, diagrams & CBT drills', now, now),
        this.db.prepare(sql).bind('plan-crash-quarterly', 'Class 10 Board Crash Course Quarterly', 'all', 'Class 10', 'Quarterly', 4800, 'INR', 'Full revision + weekly CBT assessments', now, now),
        this.db.prepare(sql).bind('plan-bio-annual', 'Class 11–12 Annual Scholar Plan', 'all', 'Class 11–12', 'Annual', 24000, 'INR', 'Full academic session with discount', now, now),
        this.db.prepare(sql).bind('plan-igcse-monthly', 'International IGCSE / A-Level Online', 'online-global', 'IGCSE', 'Monthly', 6500, 'INR', 'Live 1:1/small-group online classes + 3D Labs', now, now),
      ]);
    }

    const visRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_section_visibility').first<{ cnt: number }>();
    if (!visRow || Number(visRow.cnt) === 0) {
      const sql = `INSERT OR IGNORE INTO site_section_visibility (section_key, label, visible, sort_order, updated_at)
        VALUES (?, ?, 1, ?, ?)`;
      const sections: Array<[string, string, number]> = [
        ['posters', 'Featured Posters & Banners', 1],
        ['courses', 'Programs & Courses', 2],
        ['teachers', 'Faculty Showcase', 3],
        ['videos', 'Video Lecture Previews', 4],
        ['sample_test', 'Live Sample CBT Quiz', 5],
        ['announcements', 'Announcements & Events', 6],
        ['testimonials', 'Student & Parent Testimonials', 7],
        ['gallery', 'Campus Photo Gallery', 8],
        ['faqs', 'Frequently Asked Questions', 9],
        ['important_links', 'Important Links & Resources', 10],
        ['branches', 'Campus Branches & Maps', 11],
      ];
      await this.db.batch(
        sections.map(([k, label, order]) => this.db.prepare(sql).bind(k, label, order, now))
      );
    }

    const annV2Row = await this.db.prepare('SELECT COUNT(*) AS cnt FROM announcements_v2').first<{ cnt: number }>();
    if (!annV2Row || Number(annV2Row.cnt) === 0) {
      const sqlAnnV2 = `INSERT OR IGNORE INTO announcements_v2 (
        announcement_id, title, category, body, poster_url, branch_id, class_level, batch_id, audience,
        pinned, publish_status, publish_at, event_date, expires_at, cta_label, cta_url, author_uid, author_name, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, '', ?, ?, 'all', ?, ?, 'published', ?, ?, NULL, ?, '', 'system_seed', 'ERI Academic Desk', 0, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sqlAnnV2).bind(
          'ann-v2-admissions',
          '2026–27 Offline & Online Batches Enrolling Now',
          'Admissions',
          'Fresh batches for Classes 4–10 Foundation (CBSE/ICSE) and Class 11–12 Biology at Sobhan Branch & Allalpatti Branch.',
          'all',
          'All',
          'all',
          1,
          now,
          '2026-12-15',
          'Enquire Now',
          now,
          now
        ),
        this.db.prepare(sqlAnnV2).bind(
          'ann-v2-cbt-lab',
          '56 Interactive Virtual Science & Math Labs Now Open',
          'Academic Event',
          'Students across all batches can now explore 3D molecules, ray optics, DNA double helix, and calculus visualizers.',
          'all',
          'All',
          'student',
          0,
          now,
          '2026-12-20',
          'Open Labs',
          now,
          now
        ),
      ]);
    }

    const cmsRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM site_cms_items').first<{ cnt: number }>();
    if (!cmsRow || Number(cmsRow.cnt) === 0) {
      const sqlCms = `INSERT OR IGNORE INTO site_cms_items (
        item_id, section_type, title, subtitle, body, meta_json, image_url, link_url, published, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`;
      await this.db.batch([
        this.db.prepare(sqlCms).bind(
          'cms-faq-1',
          'faq',
          'Which boards and classes does Education Revolution Institute cover?',
          'Academic Programs',
          'We offer offline classes in Darbhanga (Sobhan & Allalpatti branches) for Classes 4–10 (CBSE & ICSE) and Classes 11–12 Biology, plus live Global Online IGCSE batches.',
          '{}',
          '',
          '',
          1,
          now,
          now
        ),
        this.db.prepare(sqlCms).bind(
          'cms-faq-2',
          'faq',
          'Do registered students get access to Digital Notes, CBT Exams, and Virtual Labs?',
          'Digital Learning Portal',
          'Yes. Active students sign in with their registered mobile number and password to access CBT practice tests, PDF study materials, live whiteboard classrooms, and 56 STEM labs.',
          '{}',
          '',
          '',
          2,
          now,
          now
        ),
        this.db.prepare(sqlCms).bind(
          'cms-gallery-1',
          'gallery',
          'Human Heart Smart Board Class — Darbhanga',
          'Visual Biology Mentoring',
          'Live interactive smart board demonstration by Chand Sir covering four chambers, valves, and double circulation.',
          '{}',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          '',
          1,
          now,
          now
        ),
        this.db.prepare(sqlCms).bind(
          'cms-gallery-2',
          'gallery',
          'Interactive India Map & Foundation Session',
          'Classes 4–10 Foundation Wing',
          'Small-batch map-based conceptual learning led by Yusuf sir.',
          '{}',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          '',
          2,
          now,
          now
        ),
        this.db.prepare(sqlCms).bind(
          'cms-link-1',
          'important_link',
          'Try Free Sample CBT Assessment',
          'Instant Server Evaluation',
          'Test Biology and Mathematics readiness directly on our public portal before registering.',
          '{}',
          '',
          '#sample-test',
          1,
          now,
          now
        ),
        this.db.prepare(sqlCms).bind(
          'cms-link-2',
          'important_link',
          'Sobhan Branch Directions (Google Maps)',
          'Darbhanga HQ • 846005',
          'Located at Sobhan (Deeh Tola), 3-minute drive from Manihas Kansi.',
          '{}',
          '',
          'https://maps.app.goo.gl/HMUZv9h1hhWWo5X5A',
          2,
          now,
          now
        ),
      ]);
    }

    const qbRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM question_bank').first<{ cnt: number }>();
    if (!qbRow || Number(qbRow.cnt) === 0) {
      const qbSql = `INSERT OR IGNORE INTO question_bank (
        question_id, question_type, subject, class_level, board, chapter, topic, difficulty,
        marks, negative_marks, collection_tag, prompt, diagram_url, equation_latex,
        options_json, match_pairs_json, correct_answer, explanation, rubric,
        source, status, author_uid, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 'system_seed', ?, ?)`;
      await this.db.batch(
        BASELINE_QUESTION_BANK.map((q) =>
          this.db
            .prepare(qbSql)
            .bind(
              q.questionId,
              q.questionType,
              q.subject,
              q.classLevel,
              q.board,
              q.chapter,
              q.topic,
              q.difficulty,
              q.marks,
              q.negativeMarks,
              q.collectionTag,
              q.prompt,
              q.diagramUrl,
              q.equationLatex,
              JSON.stringify(q.options),
              JSON.stringify(q.matchPairs),
              q.correctAnswer,
              q.explanation,
              q.rubric,
              q.source,
              now,
              now
            )
        )
      );
    }

    const examRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM exams').first<{ cnt: number }>();
    if (!examRow || Number(examRow.cnt) === 0) {
      const examSql = `INSERT OR IGNORE INTO exams (
        exam_id, title, mode, branch_id, class_level, board, batch_id, subject,
        duration_minutes, total_marks, negative_marking, randomize_questions, question_ids_json,
        publish_status, starts_at, ends_at, show_answers_after_close, created_by_uid, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, 'system_seed', 0, ?, ?)`;
      const practiceIds = BASELINE_QUESTION_BANK.map((q) => q.questionId);
      const practiceTotal = BASELINE_QUESTION_BANK.reduce((acc, q) => acc + q.marks, 0);
      const liveQuestions = BASELINE_QUESTION_BANK.slice(0, 6);
      const liveIds = liveQuestions.map((q) => q.questionId);
      const liveTotal = liveQuestions.reduce((acc, q) => acc + q.marks, 0);
      await this.db.batch([
        this.db
          .prepare(examSql)
          .bind(
            'exam-practice-core',
            'Integrated Science & Math — 6-Type CBT Practice Arena',
            'practice',
            'all',
            'Class 10–12',
            'All',
            'all',
            'Science & Mathematics',
            30,
            practiceTotal,
            0,
            0,
            JSON.stringify(practiceIds),
            null,
            null,
            1,
            now,
            now
          ),
        this.db
          .prepare(examSql)
          .bind(
            'exam-live-bio-chem',
            'Weekly Board & NEET Assessment — Timed CBT',
            'live_test',
            'all',
            'Class 12',
            'CBSE',
            'all',
            'Biology & Science',
            20,
            liveTotal,
            1,
            1,
            JSON.stringify(liveIds),
            null,
            null,
            1,
            now,
            now
          ),
      ]);
    }

    const lcRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM live_classes').first<{ cnt: number }>();
    if (!lcRow || Number(lcRow.cnt) === 0) {
      const lcSql = `INSERT OR IGNORE INTO live_classes (
        session_id, title, branch_id, batch_id, class_level, board, subject,
        teacher_uid, teacher_name, scheduled_at, duration_minutes, status, mode,
        meeting_url, room_name, simulation_id, published, started_at, ended_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`;
      const upcomingIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const tomorrowIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await this.db.batch([
        this.db.prepare(lcSql).bind(
          'lc-bio-sobhan-1',
          'Human Heart, Double Circulation & Smart-Board Practicum',
          'sobhan',
          'Class 12 Science A',
          'Class 12',
          'CBSE',
          'Biology',
          null,
          'Chand Sir',
          upcomingIso,
          60,
          'live',
          'livekit',
          '',
          'eri-bio-class12-sobhan',
          'sim-8',
          now,
          null,
          now,
          now
        ),
        this.db.prepare(lcSql).bind(
          'lc-math-allalpatti-2',
          'Trigonometry Identities & Solenoid Lab Problem Solving',
          'allalpatti',
          'Class 10 Foundation B',
          'Class 10',
          'CBSE',
          'Mathematics',
          null,
          'Yusuf Sir',
          tomorrowIso,
          60,
          'scheduled',
          'livekit',
          '',
          'eri-math-class10-allalpatti',
          'sim-1',
          null,
          null,
          now,
          now
        ),
      ]);
    }

    const ttRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM timetable_slots').first<{ cnt: number }>();
    if (!ttRow || Number(ttRow.cnt) === 0) {
      const ttSql = `INSERT OR IGNORE INTO timetable_slots (
        slot_id, branch_id, batch_id, class_level, subject, teacher_uid, teacher_name,
        day_of_week, start_time_ist, end_time_ist, room_or_link, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`;
      await this.db.batch([
        this.db.prepare(ttSql).bind(
          'tt-sobhan-bio-1',
          'sobhan',
          'Class 12 Science A',
          'Class 12',
          'Biology',
          null,
          'Chand Sir',
          'Monday / Wednesday / Friday',
          '07:30 AM',
          '09:00 AM',
          'Sobhan Smart Room 1',
          now,
          now
        ),
        this.db.prepare(ttSql).bind(
          'tt-allalpatti-math-2',
          'allalpatti',
          'Class 10 Foundation B',
          'Class 10',
          'Mathematics',
          null,
          'Yusuf Sir',
          'Tuesday / Thursday / Saturday',
          '04:00 PM',
          '05:30 PM',
          'Allalpatti Hall 2',
          now,
          now
        ),
        this.db.prepare(ttSql).bind(
          'tt-online-igcse-3',
          'online-global',
          'IGCSE Coordinated Science',
          'IGCSE Year 10',
          'Biology & Chemistry',
          null,
          'Chand Sir',
          'Monday / Thursday',
          '06:30 PM IST (05:00 PM GST)',
          '08:00 PM IST',
          'LiveKit Global Studio',
          now,
          now
        ),
      ]);
    }

    const matRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM study_materials_v2').first<{ cnt: number }>();
    if (!matRow || Number(matRow.cnt) === 0) {
      const matSql = `INSERT OR IGNORE INTO study_materials_v2 (
        material_id, title, branch_id, class_level, board, batch_id, subject, chapter,
        material_type, file_url, file_data_url, mime_type, file_size_label, pages_label,
        preview_text, teacher_uid, teacher_name, publish_status, publish_at, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, 0, ?, ?)`;
      await this.db.batch([
        this.db.prepare(matSql).bind(
          'mat-1',
          'Cellular Respiration & ATP Pathway Mindmap',
          'all',
          'Class 12',
          'CBSE',
          'all',
          'Biology',
          'Respiration in Plants',
          'JPG Diagram',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.30.17_PM_4b420b76.jpeg',
          null,
          'image/jpeg',
          '1.8 MB',
          '1 High-Res Chart',
          'Complete breakdown of Glycolysis (2 ATP net), Link Reaction, Krebs Cycle, and Electron Transport Chain oxidative phosphorylation across mitochondrial cristae.',
          null,
          'Chand Sir',
          now,
          now,
          now
        ),
        this.db.prepare(matSql).bind(
          'mat-2',
          'Double Circulation & Cardiac Cycle Illustrated Notes',
          'all',
          'Class 12',
          'CBSE',
          'all',
          'Biology',
          'Body Fluids & Circulation',
          'PDF Notes',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          null,
          'application/pdf',
          '2.4 MB',
          '14 Pages',
          'Covers SA Node pacemaker depolarization, Tricuspid/Mitral valve closure (S1 Lub), Semilunar closure (S2 Dub), and ECG P-QRS-T wave correlations.',
          null,
          'Chand Sir',
          now,
          now,
          now
        ),
        this.db.prepare(matSql).bind(
          'mat-3',
          'Trigonometry Identities & Heights Worksheet',
          'all',
          'Class 10',
          'CBSE',
          'all',
          'Mathematics',
          'Introduction to Trigonometry',
          'Worksheet',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          null,
          'application/pdf',
          '1.1 MB',
          '8 Pages',
          'Graded CBSE/BSEB board numericals on complementary angles, sin²θ + cos²θ = 1 identities, and angle of elevation/depression word problems.',
          null,
          'Yusuf Sir',
          now,
          now,
          now
        ),
        this.db.prepare(matSql).bind(
          'mat-4',
          'IGCSE 0620 Chemical Bonding & VSEPR Past Paper Guide',
          'online-global',
          'IGCSE Year 10',
          'IGCSE',
          'all',
          'Chemistry',
          'Chemical Bonding',
          'PDF Notes',
          '',
          null,
          'application/pdf',
          '3.1 MB',
          '18 Pages',
          'Dot-and-cross diagrams, ionic lattice enthalpy, tetrahedral vs bent molecular geometries (CH₄ 109.5°, NH₃ 107°, H₂O 104.5°), and Paper 4 marking scheme keywords.',
          null,
          'Chand Sir',
          now,
          now,
          now
        ),
      ]);
    }

    const vidRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM video_lectures_v2').first<{ cnt: number }>();
    if (!vidRow || Number(vidRow.cnt) === 0) {
      const vidSql = `INSERT OR IGNORE INTO video_lectures_v2 (
        video_id, title, branch_id, class_level, board, batch_id, subject, chapter, topic,
        teacher_name, teacher_uid, duration, video_url, thumbnail_url, objectives_json, notes_summary,
        publish_status, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 0, ?, ?)`;
      await this.db.batch([
        this.db.prepare(vidSql).bind(
          'vid-1',
          'Human Heart, Double Circulation & Valve Mechanics',
          'all',
          'Class 12',
          'CBSE',
          'all',
          'Biology',
          'Body Fluids & Circulation',
          'Cardiac Cycle',
          'Chand Sir',
          null,
          '32:40',
          '',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg',
          JSON.stringify([
            'Trace deoxygenated blood through right atrium and pulmonary artery',
            'Distinguish S1 (AV valves) and S2 (Semilunar valves) heart sounds',
            'Read standard ECG P, QRS, and T waveform intervals',
          ]),
          'Double circulation prevents mixing of oxygenated and deoxygenated blood, maintaining high systemic pressure.',
          now,
          now
        ),
        this.db.prepare(vidSql).bind(
          'vid-2',
          'Aerobic vs Anaerobic Cellular Respiration Pathways',
          'all',
          'Class 10',
          'CBSE',
          'all',
          'Biology',
          'Life Processes',
          'Cellular Respiration',
          'Chand Sir',
          null,
          '26:15',
          '',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.30.17_PM_4b420b76.jpeg',
          JSON.stringify([
            'Compare pyruvate fate in yeast, muscle cells, and mitochondria',
            'Calculate ATP yield across glycolysis and Krebs cycle',
          ]),
          'Pyruvate breakdown in oxygen-rich mitochondria produces 36–38 ATP, CO₂, and H₂O.',
          now,
          now
        ),
        this.db.prepare(vidSql).bind(
          'vid-3',
          'Interactive Classroom: Board Science & Foundation Problem Solving',
          'allalpatti',
          'Class 10',
          'CBSE',
          'all',
          'Physics',
          'Electricity & Magnetism',
          'Solenoid & Circuits',
          'Yusuf Sir',
          null,
          '41:10',
          '',
          '/assets/aistudio/classroom_pic__1__4faab833.png',
          JSON.stringify([
            'Apply right-hand thumb rule to straight conductors and solenoids',
            'Solve mixed series-parallel resistance networks cleanly',
          ]),
          'Magnetic flux density inside a solenoid scales linearly with turn density n and current I.',
          now,
          now
        ),
        this.db.prepare(vidSql).bind(
          'vid-4',
          'IGCSE Coordinated Science: Cellular Ultrastructure & Membrane Transport',
          'online-global',
          'IGCSE Year 10',
          'IGCSE',
          'all',
          'Biology',
          'Cells & Transport',
          'Cell Organelles',
          'Chand Sir',
          null,
          '29:50',
          '',
          '/assets/aistudio/WhatsApp_Image_2026-12-01_at_7.26.55_PM_a4a27543.jpeg',
          JSON.stringify([
            'Compare diffusion, osmosis, and active transport with Paper 4 terminology',
            'Identify prokaryotic vs eukaryotic organelle adaptations',
          ]),
          'Active transport requires carrier proteins and ATP against a concentration gradient.',
          now,
          now
        ),
      ]);
    }

    const asgRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM assignments_v2').first<{ cnt: number }>();
    if (!asgRow || Number(asgRow.cnt) === 0) {
      const asgSql = `INSERT OR IGNORE INTO assignments_v2 (
        assignment_id, title, description, branch_id, class_level, board, batch_id, subject,
        due_date, max_marks, attachment_url, author_uid, author_name, publish_status, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system_seed', ?, 'published', 0, ?, ?)`;
      const due5 = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
      await this.db.batch([
        this.db.prepare(asgSql).bind(
          'asg-bio-heart-1',
          'Double Circulation Flowsheet & ECG Annotation Sheet',
          'Draw and label the 4 cardiac chambers, bicuspid/tricuspid valves, and explain S1/S2 sounds in 150 words.',
          'sobhan',
          'Class 12',
          'CBSE',
          'all',
          'Biology',
          due5,
          20,
          '',
          'Chand Sir',
          now,
          now
        ),
        this.db.prepare(asgSql).bind(
          'asg-math-trig-2',
          'CBSE Class 10 Trigonometry Proof Practice (10 Numericals)',
          'Solve all identity proofs showing step-by-step substitutions for sin²θ + cos²θ = 1 and sec²θ − tan²θ = 1.',
          'allalpatti',
          'Class 10',
          'CBSE',
          'all',
          'Mathematics',
          due5,
          25,
          '',
          'Yusuf Sir',
          now,
          now
        ),
      ]);
    }

    const simRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM simulations_catalog').first<{ cnt: number }>();
    if (!simRow || Number(simRow.cnt) < VIRTUAL_LAB_56_SIMULATIONS.length) {
      await this.seedSimulationsCatalog(now);
    }
  }

  async generateStudentId(): Promise<string> {
    const year = new Date().getFullYear();
    const stuRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM students').first<{ cnt: number }>();
    const accRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM auth_accounts').first<{ cnt: number }>();
    const seq = 2000 + Number(stuRow?.cnt || 0) + Number(accRow?.cnt || 0) + 1;
    return `ERI-${year}-${seq}-${randomHex(2).toUpperCase()}`;
  }

  async generateAdmissionNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const stuRow = await this.db.prepare('SELECT COUNT(*) AS cnt FROM students').first<{ cnt: number }>();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const seq = 1000 + Number(stuRow?.cnt || 0) + attempt + 1;
      const candidate = `ERI-ADM-${year}-${seq}-${randomHex(2).toUpperCase()}`;
      if (!(await this.isAdmissionNumberTaken(candidate))) {
        return candidate;
      }
    }
    return `ERI-ADM-${year}-${Date.now().toString(36).toUpperCase()}`;
  }

  async getAccountByUid(uid: string): Promise<AuthAccountRow | null> {
    return this.db.prepare('SELECT * FROM auth_accounts WHERE uid = ?').bind(uid).first<AuthAccountRow>();
  }

  async getAccountByPhone(phoneE164: string): Promise<AuthAccountRow | null> {
    return this.db.prepare('SELECT * FROM auth_accounts WHERE phone_e164 = ?').bind(phoneE164).first<AuthAccountRow>();
  }

  async getAccountByEmail(email: string): Promise<AuthAccountRow | null> {
    return this.db
      .prepare('SELECT * FROM auth_accounts WHERE LOWER(email) = LOWER(?)')
      .bind(email.trim())
      .first<AuthAccountRow>();
  }

  async getAccountByAdmissionNumber(admissionNumber: string): Promise<AuthAccountRow | null> {
    const cleaned = admissionNumber.trim();
    if (!cleaned) return null;
    const acc = await this.db
      .prepare('SELECT * FROM auth_accounts WHERE LOWER(admission_number) = LOWER(?) OR LOWER(student_id) = LOWER(?)')
      .bind(cleaned, cleaned)
      .first<AuthAccountRow>();
    if (acc) return acc;
    const stu = await this.db
      .prepare('SELECT uid FROM students WHERE LOWER(admission_number) = LOWER(?) OR LOWER(student_id) = LOWER(?)')
      .bind(cleaned, cleaned)
      .first<{ uid?: string | null }>();
    return stu?.uid ? this.getAccountByUid(String(stu.uid)) : null;
  }

  async resolveAccountByLoginIdentifier(
    rawIdentifier: string,
    countryCode = '+91',
    normalizePhoneFn?: (cc: string, raw: string) => { e164: string; countryCode: string }
  ): Promise<AuthAccountRow | null> {
    const cleaned = rawIdentifier.trim();
    if (!cleaned) return null;

    if (cleaned.includes('@')) {
      return this.getAccountByEmail(cleaned.toLowerCase());
    }

    const byIdOrAdm = await this.getAccountByAdmissionNumber(cleaned);
    if (byIdOrAdm) return byIdOrAdm;

    const rollRes = await this.db
      .prepare(
        `SELECT uid FROM students
         WHERE LOWER(roll_no) = LOWER(?) AND COALESCE(archived, 0) = 0 AND uid IS NOT NULL AND uid != ''
         LIMIT 2`
      )
      .bind(cleaned)
      .all<{ uid: string }>();
    const rollMatches = rollRes.results || [];
    if (rollMatches.length === 1 && rollMatches[0]?.uid) {
      return this.getAccountByUid(String(rollMatches[0].uid));
    }

    if (normalizePhoneFn) {
      try {
        const normalized = normalizePhoneFn(countryCode, cleaned);
        return this.getAccountByPhone(normalized.e164);
      } catch {
        return null;
      }
    }
    return null;
  }

  async isStudentIdTaken(studentId: string): Promise<boolean> {
    const cleaned = studentId.trim();
    if (!cleaned) return false;
    const accHit = await this.db
      .prepare('SELECT uid FROM auth_accounts WHERE LOWER(student_id) = LOWER(?)')
      .bind(cleaned)
      .first<{ uid: string }>();
    if (accHit) return true;
    const stuHit = await this.db
      .prepare('SELECT student_id FROM students WHERE LOWER(student_id) = LOWER(?)')
      .bind(cleaned)
      .first<{ student_id: string }>();
    return Boolean(stuHit);
  }

  async isAdmissionNumberTaken(admissionNumber: string): Promise<boolean> {
    const cleaned = admissionNumber.trim();
    if (!cleaned) return false;
    const accHit = await this.db
      .prepare('SELECT uid FROM auth_accounts WHERE LOWER(admission_number) = LOWER(?) OR LOWER(student_id) = LOWER(?)')
      .bind(cleaned, cleaned)
      .first<{ uid: string }>();
    if (accHit) return true;
    const stuHit = await this.db
      .prepare('SELECT student_id FROM students WHERE LOWER(admission_number) = LOWER(?) OR LOWER(student_id) = LOWER(?)')
      .bind(cleaned, cleaned)
      .first<{ student_id: string }>();
    return Boolean(stuHit);
  }

  async hasInitializedAdmin(primaryAdminE164: string): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT uid FROM auth_accounts WHERE role IN ('super_admin', 'admin') AND phone_e164 = ? AND password_hash IS NOT NULL")
      .bind(primaryAdminE164)
      .first<{ uid: string }>();
    return Boolean(row);
  }

  async writeAuditLog(params: {
    actorUid: string;
    actorRole: string;
    action: string;
    targetPath: string;
    branchId?: string | null;
    details?: string | null;
  }): Promise<string> {
    const logId = this.generateId('audit');
    await this.db
      .prepare(
        `INSERT INTO audit_logs (log_id, actor_uid, actor_role, action, target_path, branch_id, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        logId,
        params.actorUid,
        params.actorRole,
        params.action,
        params.targetPath,
        params.branchId ?? null,
        params.details ?? null,
        this.nowIso()
      )
      .run();
    return logId;
  }

  async recordLoginHistory(params: {
    uid?: string | null;
    identifierMasked?: string | null;
    role?: string | null;
    eventType: string;
    method: string;
    success: boolean;
    ipAddress?: string | null;
    userAgent?: string | null;
    details?: string | null;
  }): Promise<string> {
    const eventId = this.generateId('lhist');
    await this.db
      .prepare(
        `INSERT INTO login_history (
          event_id, uid, identifier_masked, role, event_type, method, success,
          ip_address, user_agent, details, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        eventId,
        params.uid ?? null,
        params.identifierMasked ? String(params.identifierMasked).slice(0, 120) : null,
        params.role ?? null,
        String(params.eventType || 'LOGIN').slice(0, 64),
        String(params.method || 'password').slice(0, 48),
        params.success ? 1 : 0,
        params.ipAddress ? String(params.ipAddress).slice(0, 128) : null,
        params.userAgent ? String(params.userAgent).slice(0, 240) : null,
        params.details ? String(params.details).slice(0, 300) : null,
        this.nowIso()
      )
      .run();
    return eventId;
  }

  async listLoginHistory(filters?: { limit?: number; role?: string; uid?: string; success?: 'all' | 'true' | 'false' }) {
    const limit = Math.max(1, Math.min(250, Math.round(Number(filters?.limit || 100))));
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (filters?.uid && filters.uid.trim()) {
      conds.push('uid = ?');
      args.push(filters.uid.trim());
    }
    if (filters?.role && filters.role !== 'all') {
      conds.push('role = ?');
      args.push(filters.role);
    }
    if (filters?.success === 'true') {
      conds.push('success = 1');
    } else if (filters?.success === 'false') {
      conds.push('success = 0');
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT * FROM login_history ${whereClause} ORDER BY created_at DESC LIMIT ?`
    );
    const res = await stmt.bind(...args, limit).all<LoginHistoryRow>();
    return (res.results || []).map((r) => ({
      eventId: r.event_id,
      uid: r.uid,
      identifierMasked: r.identifier_masked,
      role: r.role,
      eventType: r.event_type,
      method: r.method,
      success: Number(r.success) === 1,
      ipAddress: r.ip_address,
      userAgent: r.user_agent,
      details: r.details,
      createdAt: r.created_at,
    }));
  }

  private mapSessionRow(r: UserSessionRow, currentSessionId?: string | null, includeUserMeta = false) {
    const nowIso = this.nowIso();
    const status: 'active' | 'revoked' | 'expired' = r.revoked_at
      ? 'revoked'
      : r.expires_at <= nowIso
      ? 'expired'
      : 'active';
    return {
      sessionId: r.session_id,
      uid: r.uid,
      ...(includeUserMeta
        ? {
            fullName: r.full_name || r.uid,
            emailMasked: maskEmailForSession(r.email),
            branchId: r.branch_id || undefined,
          }
        : {}),
      role: r.role,
      authMethod: r.auth_method,
      deviceLabel: r.device_label,
      deviceType: r.device_type || 'unknown',
      browser: r.browser,
      os: r.os,
      ipAddressMasked: maskSessionIp(r.ip_address),
      rememberMe: Number(r.remember_me) === 1,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at || null,
      revokeReason: r.revoke_reason || null,
      status,
      isCurrent: Boolean(currentSessionId && r.session_id === currentSessionId),
    };
  }

  async createUserSession(input: {
    uid: string;
    role: string;
    tokenVersion: number;
    authMethod: string;
    ipAddress?: string | null;
    userAgent?: string | null;
    rememberMe: boolean;
    ttlSeconds: number;
  }): Promise<{ sessionId: string; expiresAt: string }> {
    const sessionId = `sess_${randomHex(16)}`;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(60, input.ttlSeconds) * 1000).toISOString();
    const device = parseDeviceInfo(input.userAgent);
    const safeIp = maskSessionIp(input.ipAddress) || (input.ipAddress ? String(input.ipAddress).slice(0, 128) : null);

    await this.db
      .prepare(
        `INSERT INTO user_sessions (
          session_id, uid, role, token_version, auth_method,
          device_label, device_type, browser, os,
          ip_address, user_agent, remember_me,
          created_at, last_seen_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        sessionId,
        input.uid,
        input.role,
        input.tokenVersion,
        String(input.authMethod || 'password').slice(0, 48),
        device.deviceLabel,
        device.deviceType,
        device.browser,
        device.os,
        safeIp,
        device.sanitizedUserAgent,
        input.rememberMe ? 1 : 0,
        createdAt,
        createdAt,
        expiresAt
      )
      .run();
    return { sessionId, expiresAt };
  }

  async getUserSessionById(sessionId: string): Promise<UserSessionRow | null> {
    return this.db
      .prepare('SELECT * FROM user_sessions WHERE session_id = ?')
      .bind(sessionId)
      .first<UserSessionRow>();
  }

  async touchUserSession(sessionId: string, minIntervalMs = 60_000): Promise<void> {
    const row = await this.db
      .prepare('SELECT last_seen_at FROM user_sessions WHERE session_id = ? AND revoked_at IS NULL')
      .bind(sessionId)
      .first<{ last_seen_at: string }>();
    if (!row) return;
    const lastMs = Date.parse(row.last_seen_at);
    const nowMs = Date.now();
    if (Number.isFinite(lastMs) && nowMs - lastMs < minIntervalMs) return;
    await this.db
      .prepare('UPDATE user_sessions SET last_seen_at = ? WHERE session_id = ? AND revoked_at IS NULL')
      .bind(new Date(nowMs).toISOString(), sessionId)
      .run();
  }

  async revokeUserSessionById(
    sessionId: string,
    opts?: { uid?: string; revokedByUid?: string | null; reason?: string }
  ): Promise<{ revoked: boolean; session: UserSessionRow | null }> {
    const existing = await this.getUserSessionById(sessionId);
    if (!existing) return { revoked: false, session: null };
    if (opts?.uid && existing.uid !== opts.uid) return { revoked: false, session: null };
    if (existing.revoked_at) return { revoked: false, session: existing };
    const now = this.nowIso();
    const reason = String(opts?.reason || 'revoked').slice(0, 64);
    const info = await this.db
      .prepare(
        `UPDATE user_sessions
         SET revoked_at = ?, revoked_by_uid = ?, revoke_reason = ?
         WHERE session_id = ? AND revoked_at IS NULL`
      )
      .bind(now, opts?.revokedByUid ?? null, reason, sessionId)
      .run();
    const updated = await this.getUserSessionById(sessionId);
    return { revoked: Number(info.meta?.changes ?? 0) > 0, session: updated };
  }

  async revokeAllUserSessions(
    uid: string,
    opts?: { revokedByUid?: string | null; reason?: string }
  ): Promise<number> {
    const now = this.nowIso();
    const reason = String(opts?.reason || 'logout_all').slice(0, 64);
    const info = await this.db
      .prepare(
        `UPDATE user_sessions
         SET revoked_at = ?, revoked_by_uid = ?, revoke_reason = ?
         WHERE uid = ? AND revoked_at IS NULL`
      )
      .bind(now, opts?.revokedByUid ?? null, reason, uid)
      .run();
    return Number(info.meta?.changes ?? 0);
  }

  async listUserSessions(uid: string, currentSessionId?: string | null, includeRevoked = false) {
    const nowIso = this.nowIso();
    const stmt = includeRevoked
      ? this.db.prepare('SELECT * FROM user_sessions WHERE uid = ? ORDER BY last_seen_at DESC LIMIT 100').bind(uid)
      : this.db
          .prepare(
            'SELECT * FROM user_sessions WHERE uid = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 100'
          )
          .bind(uid, nowIso);
    const res = await stmt.all<UserSessionRow>();
    return (res.results || []).map((r) => this.mapSessionRow(r, currentSessionId, false));
  }

  async listAdminSessions(
    filters?: { uid?: string; role?: string; includeRevoked?: boolean; limit?: number },
    currentSessionId?: string | null
  ) {
    const limit = Math.max(1, Math.min(250, Math.round(Number(filters?.limit || 100))));
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (!filters?.includeRevoked) {
      conds.push('s.revoked_at IS NULL');
      conds.push('s.expires_at > ?');
      args.push(this.nowIso());
    }
    if (filters?.uid && filters.uid.trim()) {
      conds.push('s.uid = ?');
      args.push(filters.uid.trim());
    }
    if (filters?.role && filters.role !== 'all') {
      conds.push('s.role = ?');
      args.push(filters.role.trim());
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await this.db
      .prepare(
        `SELECT s.*, a.full_name, a.email, a.branch_id
         FROM user_sessions s
         LEFT JOIN auth_accounts a ON a.uid = s.uid
         ${whereClause}
         ORDER BY s.last_seen_at DESC
         LIMIT ?`
      )
      .bind(...args, limit)
      .all<UserSessionRow>();
    return (res.results || []).map((r) => this.mapSessionRow(r, currentSessionId, true));
  }

  async createNotificationIdempotent(input: {
    idempotencyKey: string;
    type: NotificationRow['type'];
    studentName: string;
    phoneNumber?: string | null;
    countryCode?: string | null;
    email?: string | null;
    registrationType: string;
    selectedCourse: string;
    branchId: ServerBranchId;
    verificationStatus: string;
    admissionStatus: AdmissionStatusValue;
    applicationId?: string | null;
    studentId?: string | null;
    emailAlertStatus?: string;
  }): Promise<{ created: boolean; notification: NotificationRow }> {
    const existing = await this.db
      .prepare('SELECT * FROM notifications WHERE idempotency_key = ?')
      .bind(input.idempotencyKey)
      .first<NotificationRow>();
    if (existing) {
      return { created: false, notification: existing };
    }
    const now = this.nowIso();
    const id = this.generateId('notif');
    await this.db
      .prepare(
        `INSERT INTO notifications (
          notification_id, idempotency_key, type, student_name, phone_number, country_code, email,
          registration_type, selected_course, branch_id, verification_status, admission_status,
          read, application_id, student_id, email_alert_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        input.idempotencyKey,
        input.type,
        input.studentName,
        input.phoneNumber ?? null,
        input.countryCode ?? null,
        input.email ?? null,
        input.registrationType,
        input.selectedCourse,
        input.branchId,
        input.verificationStatus,
        input.admissionStatus,
        input.applicationId ?? null,
        input.studentId ?? null,
        input.emailAlertStatus || 'not_configured',
        now,
        now
      )
      .run();
    const createdRow = (await this.db
      .prepare('SELECT * FROM notifications WHERE notification_id = ?')
      .bind(id)
      .first<NotificationRow>())!;
    return { created: true, notification: createdRow };
  }

  async getLatestOtpCooldownRemaining(phoneE164: string, purpose: OtpChallengeRow['purpose']): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT created_at, resend_available_at FROM otp_challenges
         WHERE phone_e164 = ? AND purpose = ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .bind(phoneE164, purpose)
      .first<{ created_at: number; resend_available_at?: number | null }>();
    if (!row) return 0;
    const availableAt = row.resend_available_at || row.created_at + 60 * 1000;
    const remainingMs = availableAt - Date.now();
    return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
  }

  async insertOtpChallenge(row: OtpChallengeRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO otp_challenges (
          challenge_id, phone_e164, target_uid, email, ip_hash, purpose, code_hash, provider,
          attempts, max_attempts, verified, verification_token, used, resend_available_at, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.challenge_id,
        row.phone_e164,
        row.target_uid ?? null,
        row.email ?? null,
        row.ip_hash ?? null,
        row.purpose,
        row.code_hash,
        row.provider,
        row.attempts,
        row.max_attempts,
        row.verified,
        row.verification_token,
        row.used,
        row.resend_available_at ?? row.created_at + 60 * 1000,
        row.expires_at,
        row.created_at
      )
      .run();
  }

  async invalidateAndInsertEmailOtp(row: OtpChallengeRow): Promise<void> {
    await this.db.batch([
      this.db
        .prepare('UPDATE otp_challenges SET used = 1 WHERE phone_e164 = ? AND purpose = ? AND used = 0')
        .bind(row.phone_e164, row.purpose),
      this.db
        .prepare(
          `INSERT INTO otp_challenges (
            challenge_id, phone_e164, target_uid, email, ip_hash, purpose, code_hash, provider,
            attempts, max_attempts, verified, verification_token, used, resend_available_at, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          row.challenge_id,
          row.phone_e164,
          row.target_uid ?? null,
          row.email ?? null,
          row.ip_hash ?? null,
          row.purpose,
          row.code_hash,
          row.provider,
          row.attempts,
          row.max_attempts,
          row.verified,
          row.verification_token,
          row.used,
          row.resend_available_at ?? row.created_at + 60 * 1000,
          row.expires_at,
          row.created_at
        ),
    ]);
  }

  async getOtpChallenge(challengeId: string): Promise<OtpChallengeRow | null> {
    return this.db
      .prepare('SELECT * FROM otp_challenges WHERE challenge_id = ?')
      .bind(challengeId)
      .first<OtpChallengeRow>();
  }

  async verifyEmailOtpChallenge(params: {
    challengeId: string;
    phoneE164: string;
    allowedPurposes: OtpChallengeRow['purpose'][];
    verifyOtpFn: (challengeId: string, storedHash: string) => Promise<boolean>;
    verificationToken: string;
  }): Promise<
    | { ok: true; challenge: OtpChallengeRow }
    | { ok: false; error: string; status: number }
  > {
    const challenge = await this.getOtpChallenge(params.challengeId);
    if (
      !challenge ||
      challenge.phone_e164 !== params.phoneE164 ||
      !params.allowedPurposes.includes(challenge.purpose)
    ) {
      return { ok: false, error: 'Invalid or expired verification code.', status: 400 };
    }
    if (challenge.used) {
      return { ok: false, error: 'This verification code has already been used. Request a new code.', status: 400 };
    }
    if (challenge.verified) {
      return {
        ok: false,
        error: 'This verification code has already been verified. Request a new code if needed.',
        status: 400,
      };
    }
    if (Date.now() > challenge.expires_at) {
      return { ok: false, error: 'This verification code has expired. Request a new code.', status: 400 };
    }
    if (challenge.attempts >= challenge.max_attempts) {
      return {
        ok: false,
        error: 'Maximum OTP verification attempts exceeded. Please request a new code.',
        status: 429,
      };
    }

    const matched = await params.verifyOtpFn(challenge.challenge_id, challenge.code_hash);
    if (!matched) {
      const nextAttempts = challenge.attempts + 1;
      await this.db
        .prepare('UPDATE otp_challenges SET attempts = ? WHERE challenge_id = ?')
        .bind(nextAttempts, challenge.challenge_id)
        .run();
      const left = Math.max(0, challenge.max_attempts - nextAttempts);
      return {
        ok: false,
        error:
          left > 0
            ? `Incorrect verification code. ${left} attempt${left === 1 ? '' : 's'} remaining.`
            : 'Maximum OTP verification attempts exceeded. Please request a new code.',
        status: left > 0 ? 400 : 429,
      };
    }

    await this.db
      .prepare('UPDATE otp_challenges SET verified = 1, verification_token = ? WHERE challenge_id = ?')
      .bind(params.verificationToken, challenge.challenge_id)
      .run();
    const fresh = (await this.getOtpChallenge(challenge.challenge_id))!;
    return { ok: true, challenge: fresh };
  }

  async consumeVerificationToken(
    token: string,
    phoneE164: string,
    allowedPurposes: OtpChallengeRow['purpose'] | OtpChallengeRow['purpose'][]
  ): Promise<OtpChallengeRow | null> {
    const purposes = Array.isArray(allowedPurposes) ? allowedPurposes : [allowedPurposes];
    const row = await this.db
      .prepare(
        `SELECT * FROM otp_challenges
         WHERE verification_token = ? AND phone_e164 = ? AND verified = 1 AND used = 0`
      )
      .bind(token, phoneE164)
      .first<OtpChallengeRow>();
    if (!row || !purposes.includes(row.purpose)) return null;
    if (Date.now() > row.expires_at + 10 * 60 * 1000) return null;
    const res = await this.db
      .prepare('UPDATE otp_challenges SET used = 1 WHERE challenge_id = ? AND used = 0')
      .bind(row.challenge_id)
      .run();
    if (res.meta?.changes === 0) return null;
    return row;
  }

  async listNotifications(branchScope: ServerBranchScope): Promise<NotificationRow[]> {
    if (branchScope === 'all') {
      const res = await this.db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100').all<NotificationRow>();
      return res.results;
    }
    const res = await this.db
      .prepare('SELECT * FROM notifications WHERE branch_id = ? ORDER BY created_at DESC LIMIT 100')
      .bind(branchScope)
      .all<NotificationRow>();
    return res.results;
  }

  async listAdmissions(branchScope: ServerBranchScope, statusFilter?: string) {
    if (branchScope === 'all') {
      if (statusFilter && statusFilter !== 'All') {
        return (
          await this.db
            .prepare('SELECT * FROM admission_applications WHERE admission_status = ? ORDER BY created_at DESC LIMIT 150')
            .bind(statusFilter)
            .all()
        ).results;
      }
      return (
        await this.db.prepare('SELECT * FROM admission_applications ORDER BY created_at DESC LIMIT 150').all()
      ).results;
    }
    if (statusFilter && statusFilter !== 'All') {
      return (
        await this.db
          .prepare(
            'SELECT * FROM admission_applications WHERE branch_id = ? AND admission_status = ? ORDER BY created_at DESC LIMIT 150'
          )
          .bind(branchScope, statusFilter)
          .all()
      ).results;
    }
    return (
      await this.db
        .prepare('SELECT * FROM admission_applications WHERE branch_id = ? ORDER BY created_at DESC LIMIT 150')
        .bind(branchScope)
        .all()
    ).results;
  }

  async listStudents(branchScope: ServerBranchScope, includeArchived = false) {
    const archiveClause = includeArchived ? '' : 'AND COALESCE(archived, 0) = 0';
    if (branchScope === 'all') {
      return (
        await this.db
          .prepare(`SELECT * FROM students WHERE 1=1 ${archiveClause} ORDER BY updated_at DESC LIMIT 300`)
          .all()
      ).results;
    }
    return (
      await this.db
        .prepare(`SELECT * FROM students WHERE branch_id = ? ${archiveClause} ORDER BY updated_at DESC LIMIT 300`)
        .bind(branchScope)
        .all()
    ).results;
  }

  private parseStringList(raw: unknown): string[] {
    if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(String(raw));
      return Array.isArray(parsed) ? parsed.map((x) => String(x).trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  async listTeacherScopedStudents(
    teacherUid: string,
    branchId: ServerBranchId,
    role: string,
    branchScope?: ServerBranchScope
  ) {
    const scope: ServerBranchScope =
      role === 'super_admin' || role === 'admin' || branchScope === 'all' ? 'all' : branchId;
    const allStudents = (await this.listStudents(scope, false)) as Array<Record<string, unknown>>;
    const allBatches = await this.listBatches(scope, false);
    if (role !== 'teacher') {
      return { students: allStudents, batches: allBatches, hasExplicitScope: false };
    }
    const acc = await this.getAccountByUid(teacherUid);
    const assignedClasses = new Set(this.parseStringList(acc?.assigned_classes_json).map((c) => c.toLowerCase()));
    const assignedBatches = new Set(this.parseStringList(acc?.assigned_batches_json).map((b) => b.toLowerCase()));
    for (const b of allBatches) {
      if (b.teacherUid === teacherUid) {
        assignedBatches.add(b.name.toLowerCase());
        assignedBatches.add(b.batchId.toLowerCase());
      }
    }
    const hasStudentDirect = allStudents.some((s) => s.assigned_teacher_uid && String(s.assigned_teacher_uid) === teacherUid);
    const hasExplicitScope = assignedClasses.size > 0 || assignedBatches.size > 0 || hasStudentDirect;
    if (!hasExplicitScope) {
      return { students: allStudents, batches: allBatches, hasExplicitScope: false };
    }
    const scopedStudents = allStudents.filter((s) => {
      const sBatch = String(s.batch_id || '').toLowerCase();
      const sClass = String(s.class_id || '').toLowerCase();
      const sTeacher = s.assigned_teacher_uid ? String(s.assigned_teacher_uid) : '';
      return (
        sTeacher === teacherUid ||
        (sBatch && assignedBatches.has(sBatch)) ||
        (sClass && assignedClasses.has(sClass))
      );
    });
    const scopedBatches = allBatches.filter(
      (b) =>
        b.teacherUid === teacherUid ||
        assignedBatches.has(b.name.toLowerCase()) ||
        assignedBatches.has(b.batchId.toLowerCase()) ||
        assignedClasses.has(b.classLevel.toLowerCase())
    );
    return { students: scopedStudents, batches: scopedBatches, hasExplicitScope: true };
  }

  async listEnquiries(branchScope: ServerBranchScope, statusFilter?: string) {
    const conditions: string[] = [];
    const args: string[] = [];
    if (branchScope !== 'all') {
      conditions.push('branch_id = ?');
      args.push(branchScope);
    }
    if (statusFilter && statusFilter !== 'All') {
      conditions.push('admission_status = ?');
      args.push(statusFilter);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM public_enquiries ${whereClause} ORDER BY created_at DESC LIMIT 300`);
    const rows = (args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()).results;

    const phoneCounts = new Map<string, number>();
    const emailCounts = new Map<string, number>();
    for (const r of rows) {
      const p = r.phone_e164 ? String(r.phone_e164) : '';
      const e = r.email ? String(r.email).toLowerCase() : '';
      if (p) phoneCounts.set(p, (phoneCounts.get(p) || 0) + 1);
      if (e) emailCounts.set(e, (emailCounts.get(e) || 0) + 1);
    }

    return rows.map((r) => {
      let subjects: string[] = [];
      try {
        subjects = JSON.parse(String(r.subjects_json || '[]')) as string[];
      } catch {
        subjects = [];
      }
      const p = r.phone_e164 ? String(r.phone_e164) : '';
      const e = r.email ? String(r.email).toLowerCase() : '';
      const dupCount = Math.max(p ? phoneCounts.get(p) || 0 : 0, e ? emailCounts.get(e) || 0 : 0);
      return {
        enquiryId: String(r.enquiry_id),
        studentName: String(r.student_name),
        guardianName: r.guardian_name ? String(r.guardian_name) : null,
        phone: String(r.phone_e164 || r.phone_raw || ''),
        countryCode: r.country_code ? String(r.country_code) : '+91',
        email: r.email ? String(r.email) : null,
        program: String(r.program),
        board: r.board ? String(r.board) : null,
        district: r.district ? String(r.district) : null,
        state: r.state ? String(r.state) : null,
        city: r.city ? String(r.city) : null,
        country: r.country ? String(r.country) : null,
        subjects,
        message: r.message ? String(r.message) : null,
        branchName: String(r.branch_name),
        branchId: String(r.branch_id) as ServerBranchId,
        studyMode: String(r.study_mode),
        admissionStatus: String(r.admission_status || 'New'),
        followUpDate: r.follow_up_date ? String(r.follow_up_date) : null,
        followUpNotes: r.follow_up_notes ? String(r.follow_up_notes) : null,
        assignedToUid: r.assigned_to_uid ? String(r.assigned_to_uid) : null,
        convertedStudentId: r.converted_student_id ? String(r.converted_student_id) : null,
        duplicateDetected: dupCount > 1,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at || r.created_at),
      };
    });
  }

  async listBatches(branchScope: ServerBranchScope, includeArchived = false) {
    const conditions: string[] = [];
    const args: string[] = [];
    if (branchScope !== 'all') {
      conditions.push('branch_id = ?');
      args.push(branchScope);
    }
    if (!includeArchived) {
      conditions.push('COALESCE(archived, 0) = 0');
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM batches ${whereClause} ORDER BY created_at DESC LIMIT 200`);
    const rows = (args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()).results;

    const countRows = (
      await this.db
        .prepare(
          "SELECT batch_id, branch_id, COUNT(*) AS cnt FROM students WHERE COALESCE(archived, 0) = 0 AND admission_status != 'Rejected' GROUP BY batch_id, branch_id"
        )
        .all<{ batch_id: string; branch_id: string; cnt: number }>()
    ).results;
    const countMap = new Map<string, number>();
    for (const c of countRows) {
      countMap.set(`${c.branch_id}::${c.batch_id}`, Number(c.cnt || 0));
    }

    return rows.map((b) => {
      let subjects: string[] = [];
      try {
        subjects = JSON.parse(String(b.subjects_json || '[]')) as string[];
      } catch {
        subjects = [];
      }
      const capacity = Number(b.capacity || 40);
      const enrolledCount = countMap.get(`${b.branch_id}::${b.name}`) || 0;
      return {
        batchId: String(b.batch_id),
        name: String(b.name),
        branchId: String(b.branch_id) as ServerBranchId,
        classLevel: String(b.class_level),
        board: String(b.board || 'CBSE'),
        subjects,
        teacherUid: b.teacher_uid ? String(b.teacher_uid) : null,
        teacherName: b.teacher_name ? String(b.teacher_name) : null,
        scheduleSummary: String(b.schedule_summary || ''),
        capacity,
        enrolledCount,
        seatsRemaining: Math.max(0, capacity - enrolledCount),
        isFull: enrolledCount >= capacity,
        archived: Boolean(b.archived),
        published: Boolean(b.published),
      };
    });
  }

  async listFeePlans(branchScope: ServerBranchScope = 'all', activeOnly = false) {
    const conditions: string[] = [];
    const args: string[] = [];
    if (branchScope !== 'all') {
      conditions.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(branchScope);
    }
    if (activeOnly) {
      conditions.push('active = 1');
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM fee_plans ${whereClause} ORDER BY amount ASC, name ASC`);
    const rows = (args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()).results;
    return rows.map((r) => ({
      planId: String(r.plan_id),
      name: String(r.name),
      branchId: String(r.branch_id) as ServerBranchId | 'all',
      classLevel: String(r.class_level),
      frequency: String(r.frequency) as 'Monthly' | 'Quarterly' | 'Half-yearly' | 'Annual' | 'Custom',
      amount: Number(r.amount || 0),
      currency: String(r.currency || 'INR'),
      description: String(r.description || ''),
      active: Boolean(r.active),
    }));
  }

  async listFeeLedger(branchScope: ServerBranchScope, studentId?: string, statusFilter?: string) {
    const todayKey = this.nowIso().slice(0, 10);
    const conditions: string[] = [];
    const args: string[] = [];
    if (branchScope !== 'all') {
      conditions.push('l.branch_id = ?');
      args.push(branchScope);
    }
    if (studentId) {
      conditions.push('l.student_id = ?');
      args.push(studentId);
    }
    if (statusFilter && statusFilter !== 'All') {
      if (statusFilter === 'Overdue') {
        conditions.push("l.due_amount > 0 AND l.due_date IS NOT NULL AND l.due_date != '' AND l.due_date < ?");
        args.push(todayKey);
      } else {
        conditions.push('l.status = ?');
        args.push(statusFilter);
      }
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT l.*, s.full_name AS student_name, s.roll_no AS roll_no, s.class_id AS class_level, s.batch_id AS batch_name
       FROM fee_ledger l
       LEFT JOIN students s ON s.student_id = l.student_id
       ${whereClause}
       ORDER BY l.created_at DESC LIMIT 400`
    );
    const rows = (args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()).results;

    const entries = rows.map((r) => {
      const dueAmount = Number(r.due_amount || 0);
      const dueDate = r.due_date ? String(r.due_date) : null;
      const baseStatus = String(r.status || 'Unpaid') as 'Paid' | 'Partial' | 'Unpaid';
      const isOverdue = Boolean(dueAmount > 0 && dueDate && dueDate < todayKey);
      const effectiveStatus = (isOverdue ? 'Overdue' : baseStatus) as 'Paid' | 'Partial' | 'Unpaid' | 'Overdue';
      return {
        ledgerId: String(r.ledger_id),
        studentId: String(r.student_id),
        studentUid: r.student_uid ? String(r.student_uid) : null,
        studentName: r.student_name ? String(r.student_name) : String(r.student_id),
        rollNo: r.roll_no ? String(r.roll_no) : String(r.student_id),
        classLevel: r.class_level ? String(r.class_level) : '',
        batchName: r.batch_name ? String(r.batch_name) : '',
        branchId: String(r.branch_id) as ServerBranchId,
        planId: r.plan_id ? String(r.plan_id) : null,
        billingLabel: String(r.billing_label),
        baseAmount: Number(r.base_amount || 0),
        discountAmount: Number(r.discount_amount || 0),
        netAmount: Number(r.net_amount || 0),
        paidAmount: Number(r.paid_amount || 0),
        dueAmount,
        dueDate,
        isOverdue,
        status: effectiveStatus,
        paymentMethod: r.payment_method ? String(r.payment_method) : null,
        receiptNo: r.receipt_no ? String(r.receipt_no) : null,
        verifiedByUid: r.verified_by_uid ? String(r.verified_by_uid) : null,
        paidAt: r.paid_at ? String(r.paid_at) : null,
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      };
    });

    const summary = entries.reduce(
      (acc, e) => {
        acc.totalBase += e.baseAmount;
        acc.totalDiscount += e.discountAmount;
        acc.totalNet += e.netAmount;
        acc.totalCollected += e.paidAmount;
        acc.totalDue += e.dueAmount;
        if (e.isOverdue) {
          acc.overdueCount += 1;
          acc.overdueAmount += e.dueAmount;
        }
        return acc;
      },
      { totalBase: 0, totalDiscount: 0, totalNet: 0, totalCollected: 0, totalDue: 0, overdueCount: 0, overdueAmount: 0 }
    );
    return { entries, summary };
  }

  async hasFeeTransactionIdempotencyKey(idempotencyKey: string) {
    const clean = idempotencyKey.trim();
    if (!clean) return null;
    const row = await this.db
      .prepare('SELECT * FROM fee_transactions WHERE idempotency_key = ? LIMIT 1')
      .bind(clean)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const receipt = await this.getFeeReceipt(String(row.receipt_no));
    return {
      transaction: {
        txId: String(row.tx_id),
        ledgerId: String(row.ledger_id),
        studentId: String(row.student_id),
        studentUid: row.student_uid ? String(row.student_uid) : null,
        branchId: String(row.branch_id) as ServerBranchId,
        amount: Number(row.amount || 0),
        paymentMethod: String(row.payment_method),
        referenceNo: row.reference_no ? String(row.reference_no) : null,
        idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
        receiptId: String(row.receipt_id),
        receiptNo: String(row.receipt_no),
        recordedByUid: String(row.recorded_by_uid),
        notes: row.notes ? String(row.notes) : null,
        paidAt: String(row.paid_at),
        createdAt: String(row.created_at),
      },
      receipt,
    };
  }

  async recordFeeTransactionAndReceipt(input: {
    ledgerId: string;
    studentId: string;
    studentUid?: string | null;
    branchId: ServerBranchId;
    amount: number;
    paymentMethod: string;
    referenceNo?: string | null;
    idempotencyKey?: string | null;
    preferredReceiptNo?: string | null;
    recordedByUid: string;
    notes?: string | null;
    paidAt: string;
    billingLabel: string;
    totalNet: number;
    balanceAfter: number;
  }) {
    const cleanIdem = input.idempotencyKey?.trim() || null;
    if (cleanIdem) {
      const existingIdem = await this.hasFeeTransactionIdempotencyKey(cleanIdem);
      if (existingIdem) {
        return { ...existingIdem, deduplicated: true };
      }
    }

    const stu = await this.db
      .prepare('SELECT full_name, admission_number, roll_no, class_id, batch_id, uid FROM students WHERE student_id = ?')
      .bind(input.studentId)
      .first<{
        full_name: string;
        admission_number: string | null;
        roll_no: string | null;
        class_id: string | null;
        batch_id: string | null;
        uid: string | null;
      }>();

    const txId = this.generateId('ftx');
    const receiptId = this.generateId('rcp');
    let receiptNo =
      input.preferredReceiptNo?.trim() ||
      `#ERI-${new Date().getFullYear()}-${randomHex(3).toUpperCase()}`;
    const existingReceipt = await this.db.prepare('SELECT receipt_id FROM receipts WHERE receipt_no = ?').bind(receiptNo).first();
    if (existingReceipt) {
      receiptNo = `#ERI-${new Date().getFullYear()}-${randomHex(3).toUpperCase()}`;
    }

    const now = this.nowIso();
    const safeAmount = Math.max(0, Math.round(input.amount));
    const safeMethod = (input.paymentMethod || 'Cash / Counter').slice(0, 60);
    const safeNotes = input.notes ? String(input.notes).slice(0, 400) : null;
    const studentUid = input.studentUid ?? stu?.uid ?? null;

    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO fee_transactions (
            tx_id, ledger_id, student_id, student_uid, branch_id, amount, payment_method,
            reference_no, idempotency_key, receipt_id, receipt_no, recorded_by_uid, notes, paid_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          txId,
          input.ledgerId,
          input.studentId,
          studentUid,
          input.branchId,
          safeAmount,
          safeMethod,
          input.referenceNo?.trim() ? input.referenceNo.trim().slice(0, 80) : null,
          cleanIdem,
          receiptId,
          receiptNo,
          input.recordedByUid,
          safeNotes,
          input.paidAt,
          now
        ),
      this.db
        .prepare(
          `INSERT INTO receipts (
            receipt_id, receipt_no, tx_id, ledger_id, student_id, student_uid, student_name,
            admission_number, class_id, batch_id, branch_id, billing_label, amount_paid,
            total_net, balance_after, payment_method, issued_by_uid, issued_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          receiptId,
          receiptNo,
          txId,
          input.ledgerId,
          input.studentId,
          studentUid,
          stu?.full_name || input.studentId,
          stu?.admission_number || stu?.roll_no || input.studentId,
          stu?.class_id || '',
          stu?.batch_id || '',
          input.branchId,
          input.billingLabel,
          safeAmount,
          Math.max(0, Math.round(input.totalNet)),
          Math.max(0, Math.round(input.balanceAfter)),
          safeMethod,
          input.recordedByUid,
          input.paidAt
        ),
    ]);

    return {
      deduplicated: false,
      transaction: {
        txId,
        ledgerId: input.ledgerId,
        studentId: input.studentId,
        studentUid,
        branchId: input.branchId,
        amount: safeAmount,
        paymentMethod: safeMethod,
        referenceNo: input.referenceNo?.trim() || null,
        idempotencyKey: cleanIdem,
        receiptId,
        receiptNo,
        recordedByUid: input.recordedByUid,
        notes: safeNotes,
        paidAt: input.paidAt,
        createdAt: now,
      },
      receipt: await this.getFeeReceipt(receiptNo),
    };
  }

  async listFeeTransactions(params: { branchScope: ServerBranchScope; studentId?: string; from?: string; to?: string }) {
    const conditions: string[] = [];
    const args: string[] = [];
    if (params.branchScope !== 'all') {
      conditions.push('t.branch_id = ?');
      args.push(params.branchScope);
    }
    if (params.studentId) {
      conditions.push('t.student_id = ?');
      args.push(params.studentId);
    }
    if (params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)) {
      conditions.push('substr(t.paid_at, 1, 10) >= ?');
      args.push(params.from);
    }
    if (params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)) {
      conditions.push('substr(t.paid_at, 1, 10) <= ?');
      args.push(params.to);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT t.*, s.full_name AS student_name, s.roll_no AS roll_no, s.admission_number AS admission_number,
              s.class_id AS class_level, s.batch_id AS batch_id, l.billing_label AS billing_label
       FROM fee_transactions t
       LEFT JOIN students s ON s.student_id = t.student_id
       LEFT JOIN fee_ledger l ON l.ledger_id = t.ledger_id
       ${whereClause}
       ORDER BY t.paid_at DESC, t.created_at DESC LIMIT 500`
    );
    const rows = (args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()).results;

    const transactions = rows.map((r) => ({
      txId: String(r.tx_id),
      ledgerId: String(r.ledger_id),
      studentId: String(r.student_id),
      studentUid: r.student_uid ? String(r.student_uid) : null,
      studentName: r.student_name ? String(r.student_name) : String(r.student_id),
      rollNo: r.roll_no ? String(r.roll_no) : String(r.student_id),
      admissionNumber: r.admission_number ? String(r.admission_number) : null,
      classLevel: r.class_level ? String(r.class_level) : '',
      batchId: r.batch_id ? String(r.batch_id) : '',
      branchId: String(r.branch_id) as ServerBranchId,
      billingLabel: r.billing_label ? String(r.billing_label) : 'Fee Payment',
      amount: Number(r.amount || 0),
      paymentMethod: String(r.payment_method),
      referenceNo: r.reference_no ? String(r.reference_no) : null,
      receiptId: String(r.receipt_id),
      receiptNo: String(r.receipt_no),
      recordedByUid: String(r.recorded_by_uid),
      notes: r.notes ? String(r.notes) : null,
      paidAt: String(r.paid_at),
      createdAt: String(r.created_at),
    }));

    const totalAmount = transactions.reduce((sum, tx) => sum + tx.amount, 0);
    return { transactions, totalAmount };
  }

  async getFeeReceipt(receiptNoOrId: string) {
    const clean = receiptNoOrId.trim();
    if (!clean) return null;
    const row = await this.db
      .prepare('SELECT * FROM receipts WHERE receipt_no = ? OR receipt_id = ? LIMIT 1')
      .bind(clean, clean)
      .first<Record<string, unknown>>();
    if (row) {
      return {
        receiptId: String(row.receipt_id),
        receiptNo: String(row.receipt_no),
        txId: String(row.tx_id),
        ledgerId: String(row.ledger_id),
        studentId: String(row.student_id),
        studentUid: row.student_uid ? String(row.student_uid) : null,
        studentName: String(row.student_name),
        admissionNumber: row.admission_number ? String(row.admission_number) : null,
        classLevel: row.class_id ? String(row.class_id) : '',
        batchId: row.batch_id ? String(row.batch_id) : '',
        branchId: String(row.branch_id) as ServerBranchId,
        billingLabel: String(row.billing_label),
        amountPaid: Number(row.amount_paid || 0),
        totalNet: Number(row.total_net || 0),
        balanceAfter: Number(row.balance_after || 0),
        paymentMethod: String(row.payment_method || 'Cash / Counter'),
        issuedByUid: String(row.issued_by_uid),
        issuedAt: String(row.issued_at),
      };
    }

    const legacy = await this.db
      .prepare(
        `SELECT l.*, s.full_name AS student_name, s.admission_number AS admission_number, s.roll_no AS roll_no,
                s.class_id AS class_level, s.batch_id AS batch_id
         FROM fee_ledger l
         LEFT JOIN students s ON s.student_id = l.student_id
         WHERE l.receipt_no = ? OR l.ledger_id = ? LIMIT 1`
      )
      .bind(clean, clean)
      .first<Record<string, unknown>>();
    if (!legacy) return null;
    return {
      receiptId: String(legacy.ledger_id),
      receiptNo: String(legacy.receipt_no || legacy.ledger_id),
      txId: String(legacy.ledger_id),
      ledgerId: String(legacy.ledger_id),
      studentId: String(legacy.student_id),
      studentUid: legacy.student_uid ? String(legacy.student_uid) : null,
      studentName: String(legacy.student_name || legacy.student_id),
      admissionNumber: String(legacy.admission_number || legacy.roll_no || legacy.student_id),
      classLevel: legacy.class_level ? String(legacy.class_level) : '',
      batchId: legacy.batch_id ? String(legacy.batch_id) : '',
      branchId: String(legacy.branch_id) as ServerBranchId,
      billingLabel: String(legacy.billing_label),
      amountPaid: Number(legacy.paid_amount || 0),
      totalNet: Number(legacy.net_amount || 0),
      balanceAfter: Number(legacy.due_amount || 0),
      paymentMethod: String(legacy.payment_method || 'Cash / Counter'),
      issuedByUid: String(legacy.verified_by_uid || 'admin'),
      issuedAt: String(legacy.paid_at || legacy.created_at),
    };
  }

  async getFeeReport(params: { branchScope: ServerBranchScope; from?: string; to?: string }) {
    const [txRes, ledgerRes] = await Promise.all([
      this.listFeeTransactions(params),
      this.listFeeLedger(params.branchScope),
    ]);

    const dailyMap = new Map<string, { date: string; amount: number; count: number }>();
    const monthlyMap = new Map<string, { month: string; amount: number; count: number }>();
    const branchTxMap = new Map<string, { collected: number; count: number }>();

    for (const tx of txRes.transactions) {
      const dateKey = tx.paidAt.slice(0, 10);
      const monthKey = tx.paidAt.slice(0, 7);
      const d = dailyMap.get(dateKey) || { date: dateKey, amount: 0, count: 0 };
      d.amount += tx.amount;
      d.count += 1;
      dailyMap.set(dateKey, d);

      const m = monthlyMap.get(monthKey) || { month: monthKey, amount: 0, count: 0 };
      m.amount += tx.amount;
      m.count += 1;
      monthlyMap.set(monthKey, m);

      const b = branchTxMap.get(tx.branchId) || { collected: 0, count: 0 };
      b.collected += tx.amount;
      b.count += 1;
      branchTxMap.set(tx.branchId, b);
    }

    const branchList: ServerBranchId[] =
      params.branchScope === 'all'
        ? ['sobhan', 'allalpatti', 'online-global']
        : params.branchScope === 'none'
          ? []
          : [params.branchScope];
    const branchBreakdown = branchList.map((branchId) => {
      const branchLedger = ledgerRes.entries.filter((e) => e.branchId === branchId);
      const txStats = branchTxMap.get(branchId) || { collected: 0, count: 0 };
      return {
        branchId,
        collected: txStats.collected,
        pendingDue: branchLedger.reduce((s, e) => s + e.dueAmount, 0),
        overdueCount: branchLedger.filter((e) => e.isOverdue).length,
        transactionCount: txStats.count,
      };
    });

    const overdueInvoices = ledgerRes.entries.filter((e) => e.isOverdue);

    return {
      filters: {
        branchId: params.branchScope,
        from: params.from || null,
        to: params.to || null,
      },
      totals: {
        totalCollectedInRange: txRes.totalAmount,
        transactionCount: txRes.transactions.length,
        totalNetBilled: ledgerRes.summary.totalNet,
        totalCollectedAllTime: ledgerRes.summary.totalCollected,
        totalPendingDue: ledgerRes.summary.totalDue,
        overdueCount: ledgerRes.summary.overdueCount,
        overdueAmount: ledgerRes.summary.overdueAmount,
      },
      dailyCollections: Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date)),
      monthlyCollections: Array.from(monthlyMap.values()).sort((a, b) => b.month.localeCompare(a.month)),
      branchBreakdown,
      overdueInvoices,
      transactions: txRes.transactions,
    };
  }

  async recalculateStudentFees(studentId: string) {
    const agg = await this.db
      .prepare(
        `SELECT COUNT(*) AS cnt,
                COALESCE(SUM(net_amount), 0) AS total_net,
                COALESCE(SUM(paid_amount), 0) AS total_paid,
                COALESCE(SUM(due_amount), 0) AS total_due
         FROM fee_ledger WHERE student_id = ?`
      )
      .bind(studentId)
      .first<{ cnt: number; total_net: number; total_paid: number; total_due: number }>();
    if (!agg || Number(agg.cnt) === 0) return null;
    const totalNet = Number(agg.total_net || 0);
    const totalPaid = Number(agg.total_paid || 0);
    const totalDue = Math.max(0, Number(agg.total_due || 0));
    const feeStatus: 'Paid' | 'Partial' | 'Unpaid' =
      totalDue === 0 ? 'Paid' : totalPaid > 0 ? 'Partial' : 'Unpaid';
    await this.db
      .prepare(
        `UPDATE students
         SET fee_amount = ?, fee_paid = ?, fee_due = ?, fee_status = ?, updated_at = ?
         WHERE student_id = ?`
      )
      .bind(totalNet, totalPaid, totalDue, feeStatus, this.nowIso(), studentId)
      .run();
    return { feeAmount: totalNet, feePaid: totalPaid, feeDue: totalDue, feeStatus };
  }

  async listAuditLogs(branchScope: ServerBranchScope) {
    if (branchScope === 'all') {
      return (await this.db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100').all()).results;
    }
    return (
      await this.db
        .prepare('SELECT * FROM audit_logs WHERE branch_id = ? OR branch_id IS NULL ORDER BY created_at DESC LIMIT 100')
        .bind(branchScope)
        .all()
    ).results;
  }

  async recordFailedLogin(uid: string, attempts: number, lockedUntil: number | null): Promise<void> {
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE auth_accounts
         SET failed_login_attempts = ?, last_failed_login_at = ?, locked_until = ?, updated_at = ?
         WHERE uid = ?`
      )
      .bind(attempts, now, lockedUntil, now, uid)
      .run();
  }

  async clearFailedLogins(uid: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE auth_accounts
         SET failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL
         WHERE uid = ?`
      )
      .bind(uid)
      .run();
  }

  async rotateSessionTokenVersion(uid: string): Promise<number> {
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE auth_accounts
         SET token_version = COALESCE(token_version, 1) + 1, updated_at = ?
         WHERE uid = ?`
      )
      .bind(now, uid)
      .run();
    const row = await this.db
      .prepare('SELECT token_version FROM auth_accounts WHERE uid = ?')
      .bind(uid)
      .first<{ token_version: number }>();
    return Number(row?.token_version || 1);
  }

  async markEmailVerifiedFromFirebase(uid: string): Promise<void> {
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE auth_accounts
         SET email_verified = 1,
             activation_status = CASE WHEN activation_status = 'pending_activation' THEN 'active' ELSE activation_status END,
             activated_at = COALESCE(activated_at, ?),
             updated_at = ?
         WHERE uid = ?`
      )
      .bind(now, now, uid)
      .run();
    await this.db
      .prepare('UPDATE students SET email_verified = 1, updated_at = ? WHERE uid = ?')
      .bind(now, uid)
      .run();
  }

  async upgradePasswordHash(uid: string, newArgonHash: string): Promise<void> {
    const now = this.nowIso();
    await this.db
      .prepare('UPDATE auth_accounts SET password_hash = ?, password_updated_at = ?, updated_at = ? WHERE uid = ?')
      .bind(newArgonHash, now, now, uid)
      .run();
  }

  async listTeachers(branchScope: ServerBranchScope, options?: { includeArchived?: boolean }): Promise<AuthAccountRow[]> {
    const includeArchived = options?.includeArchived !== false;
    const statusClause = includeArchived ? '' : " AND account_status != 'archived'";
    if (branchScope === 'all') {
      return (
        await this.db
          .prepare(`SELECT * FROM auth_accounts WHERE role = 'teacher'${statusClause} ORDER BY created_at DESC LIMIT 200`)
          .all<AuthAccountRow>()
      ).results;
    }
    return (
      await this.db
        .prepare(
          `SELECT * FROM auth_accounts WHERE role = 'teacher' AND branch_id = ?${statusClause} ORDER BY created_at DESC LIMIT 200`
        )
        .bind(branchScope)
        .all<AuthAccountRow>()
    ).results;
  }

  async countActiveSessionsByUid(uids: string[]): Promise<Record<string, number>> {
    const cleanUids = Array.from(new Set(uids.map((u) => String(u || '').trim()).filter(Boolean)));
    if (cleanUids.length === 0) return {};
    const placeholders = cleanUids.map(() => '?').join(', ');
    const nowIso = this.nowIso();
    const res = await this.db
      .prepare(
        `SELECT uid, COUNT(*) AS cnt
         FROM user_sessions
         WHERE uid IN (${placeholders}) AND revoked_at IS NULL AND expires_at > ?
         GROUP BY uid`
      )
      .bind(...cleanUids, nowIso)
      .all<{ uid: string; cnt: number }>();
    const map: Record<string, number> = {};
    for (const r of res.results || []) {
      map[String(r.uid)] = Number(r.cnt || 0);
    }
    return map;
  }

  async getTeacherActivitySummary(uid: string) {
    const countQuery = async (sql: string, ...args: Array<string | number>): Promise<number> => {
      try {
        const row = await this.db.prepare(sql).bind(...args).first<{ cnt?: number }>();
        return Number(row?.cnt || 0);
      } catch {
        return 0;
      }
    };
    const nowIso = this.nowIso();
    const [
      assignedStudents,
      attendanceMarked,
      assignmentsCreated,
      materialsUploaded,
      videosUploaded,
      examsCreated,
      liveClassesHosted,
      announcementsPublished,
      activeSessions,
      totalSessions,
    ] = await Promise.all([
      countQuery('SELECT COUNT(*) AS cnt FROM students WHERE assigned_teacher_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM attendance_records WHERE marked_by_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM assignments_v2 WHERE author_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM study_materials_v2 WHERE teacher_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM video_lectures_v2 WHERE teacher_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM exams WHERE created_by_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM live_classes WHERE teacher_uid = ?', uid),
      countQuery('SELECT COUNT(*) AS cnt FROM announcements_v2 WHERE author_uid = ?', uid),
      countQuery(
        'SELECT COUNT(*) AS cnt FROM user_sessions WHERE uid = ? AND revoked_at IS NULL AND expires_at > ?',
        uid,
        nowIso
      ),
      countQuery('SELECT COUNT(*) AS cnt FROM user_sessions WHERE uid = ?', uid),
    ]);
    return {
      assignedStudents,
      attendanceMarked,
      assignmentsCreated,
      materialsUploaded,
      videosUploaded,
      examsCreated,
      liveClassesHosted,
      announcementsPublished,
      activeSessions,
      totalSessions,
    };
  }

  async createPasswordResetRequest(input: {
    targetUid: string;
    requestedRole: ServerRole;
    identifierSubmitted: string;
    verificationNote?: string | null;
    status?: PasswordResetRequestRow['status'];
    tokenHash?: string | null;
    tokenExpiresAt?: number | null;
    approvedByUid?: string | null;
  }): Promise<PasswordResetRequestRow> {
    const requestId = this.generateId('pwr');
    const now = this.nowIso();
    await this.db
      .prepare(
        `INSERT INTO password_reset_requests (
          request_id, target_uid, requested_role, identifier_submitted, verification_note,
          status, token_hash, token_expires_at, approved_by_uid, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        requestId,
        input.targetUid,
        input.requestedRole,
        input.identifierSubmitted,
        input.verificationNote ?? null,
        input.status || 'pending',
        input.tokenHash ?? null,
        input.tokenExpiresAt ?? null,
        input.approvedByUid ?? null,
        now,
        now
      )
      .run();
    return (await this.getPasswordResetRequest(requestId))!;
  }

  async getPasswordResetRequest(requestId: string): Promise<PasswordResetRequestRow | null> {
    return this.db
      .prepare('SELECT * FROM password_reset_requests WHERE request_id = ?')
      .bind(requestId)
      .first<PasswordResetRequestRow>();
  }

  async getPasswordResetRequestByTokenHash(tokenHash: string): Promise<PasswordResetRequestRow | null> {
    return this.db
      .prepare("SELECT * FROM password_reset_requests WHERE token_hash = ? AND status = 'token_issued'")
      .bind(tokenHash)
      .first<PasswordResetRequestRow>();
  }

  async listPasswordResetRequests(branchScope: ServerBranchScope) {
    const baseSelect = `
      SELECT
        r.request_id, r.target_uid, r.requested_role, r.identifier_submitted, r.verification_note,
        r.status, r.token_expires_at, r.approved_by_uid, r.rejection_reason, r.consumed_at,
        r.created_at, r.updated_at,
        a.full_name, a.student_id, a.role AS account_role, a.branch_id, a.class_id,
        a.phone_e164, a.email, a.account_status, a.admission_status
      FROM password_reset_requests r
      JOIN auth_accounts a ON a.uid = r.target_uid
    `;
    if (branchScope === 'all') {
      return (await this.db.prepare(`${baseSelect} ORDER BY r.created_at DESC LIMIT 120`).all()).results;
    }
    return (
      await this.db.prepare(`${baseSelect} WHERE a.branch_id = ? ORDER BY r.created_at DESC LIMIT 120`).bind(branchScope).all()
    ).results;
  }

  async approvePasswordResetRequest(requestId: string, approvedByUid: string, tokenHash: string, expiresAt: number): Promise<void> {
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE password_reset_requests
         SET status = 'token_issued', approved_by_uid = ?, token_hash = ?, token_expires_at = ?, updated_at = ?
         WHERE request_id = ?`
      )
      .bind(approvedByUid, tokenHash, expiresAt, now, requestId)
      .run();
  }

  async rejectPasswordResetRequest(requestId: string, approvedByUid: string, reason: string): Promise<void> {
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE password_reset_requests
         SET status = 'rejected', approved_by_uid = ?, rejection_reason = ?, token_hash = NULL, token_expires_at = NULL, updated_at = ?
         WHERE request_id = ?`
      )
      .bind(approvedByUid, reason, now, requestId)
      .run();
  }

  async completePasswordResetRequest(requestId: string): Promise<boolean> {
    const now = this.nowIso();
    const res = await this.db
      .prepare(
        `UPDATE password_reset_requests
         SET status = 'completed', token_hash = NULL, token_expires_at = NULL, consumed_at = ?, updated_at = ?
         WHERE request_id = ? AND status = 'token_issued'`
      )
      .bind(now, now, requestId)
      .run();
    return Number((res as { meta?: { changes?: number } }).meta?.changes || 0) === 1;
  }

  async getPublicSiteData() {
    const branchesRes = await this.db
      .prepare('SELECT * FROM site_branches ORDER BY sort_order ASC, id ASC')
      .all<Record<string, unknown>>();
    const contact = (await this.db
      .prepare("SELECT * FROM site_contact WHERE id = 'default'")
      .first<Record<string, unknown>>()) || {
      id: 'default',
      phone_primary: '+91 7319785754',
      whatsapp_number: '917319785754',
      email: 'educationrevolution90@gmail.com',
      instagram_url: '',
      youtube_url: '',
      facebook_url: '',
      telegram_url: '',
    };
    const postersRes = await this.db
      .prepare('SELECT * FROM site_posters ORDER BY sort_order ASC, created_at DESC')
      .all<Record<string, unknown>>();
    const coursesRes = await this.db
      .prepare('SELECT * FROM site_courses ORDER BY sort_order ASC, created_at DESC')
      .all<Record<string, unknown>>();
    const teachersRes = await this.db
      .prepare('SELECT * FROM site_teachers ORDER BY sort_order ASC, created_at DESC')
      .all<Record<string, unknown>>();
    const videosRes = await this.db
      .prepare('SELECT * FROM site_videos ORDER BY sort_order ASC, created_at DESC')
      .all<Record<string, unknown>>();
    const announcementsRes = await this.db
      .prepare('SELECT * FROM site_announcements ORDER BY created_at DESC')
      .all<Record<string, unknown>>();
    const sampleQuestionsRes = await this.db
      .prepare('SELECT id, subject, class_level, prompt, options_json, sort_order FROM sample_test_questions ORDER BY sort_order ASC')
      .all<Record<string, unknown>>();

    const now = this.nowIso();
    const scheduledNoticeRes = await this.db
      .prepare(
        `SELECT * FROM announcements_v2
         WHERE archived = 0
           AND publish_status = 'published'
           AND audience IN ('all', 'public', 'student')
           AND (publish_at IS NULL OR publish_at = '' OR publish_at <= ?)
           AND (expires_at IS NULL OR expires_at = '' OR expires_at >= ?)
         ORDER BY pinned DESC, created_at DESC LIMIT 20`
      )
      .bind(now, now)
      .all<Record<string, unknown>>();

    const cmsRes = await this.db
      .prepare('SELECT * FROM site_cms_items WHERE published = 1 ORDER BY sort_order ASC, created_at DESC')
      .all<Record<string, unknown>>();

    const visRes = await this.db
      .prepare('SELECT * FROM site_section_visibility ORDER BY sort_order ASC')
      .all<Record<string, unknown>>();

    return {
      branches: branchesRes.results.map((b) => ({
        id: b.id,
        name: b.name,
        shortName: b.short_name,
        address: b.address,
        timings: b.timings,
        mapsUrl: b.maps_url,
        phone: b.phone,
        badge: b.badge,
        accessibilityNote: b.accessibility_note,
        ratingLabel: b.rating_label,
      })),
      contact: {
        phonePrimary: contact.phone_primary,
        whatsappNumber: contact.whatsapp_number,
        email: contact.email,
        instagramUrl: contact.instagram_url,
        youtubeUrl: contact.youtube_url,
        facebookUrl: contact.facebook_url,
        telegramUrl: contact.telegram_url,
      },
      posters: postersRes.results.map((p) => ({
        id: p.id,
        title: p.title,
        subtitle: p.subtitle,
        badge: p.badge,
        imageUrl: p.image_url,
        ctaLabel: p.cta_label,
        ctaAction: p.cta_action,
        ctaTarget: p.cta_target,
        accent: p.accent,
        sortOrder: p.sort_order,
      })),
      courses: coursesRes.results.map((c) => ({
        id: c.id,
        tag: c.tag,
        tagColor: c.tag_color,
        title: c.title,
        boards: c.boards,
        highlights: JSON.parse(String(c.highlights_json || '[]')) as string[],
        feeSummary: c.fee_summary,
        overview: c.overview,
        scheduleNote: c.schedule_note,
        imageUrl: c.image_url,
        sortOrder: c.sort_order,
      })),
      teachers: teachersRes.results.map((t) => ({
        id: t.id,
        name: t.name,
        role: t.role,
        subjects: t.subjects,
        experience: t.experience,
        bio: t.bio,
        photoUrl: t.photo_url,
        introNotes: t.intro_notes,
        sortOrder: t.sort_order,
      })),
      videos: videosRes.results.map((v) => ({
        id: v.id,
        title: v.title,
        subject: v.subject,
        classLevel: v.class_level,
        teacherName: v.teacher_name,
        duration: v.duration,
        thumbnailUrl: v.thumbnail_url,
        description: v.description,
        keyTopics: JSON.parse(String(v.key_topics_json || '[]')) as string[],
        isFeaturedPreview: Boolean(v.is_featured_preview),
        sortOrder: v.sort_order,
      })),
      announcements: announcementsRes.results.map((a) => ({
        id: a.id,
        title: a.title,
        category: a.category,
        dateLabel: a.date_label,
        body: a.body,
        ctaLabel: a.cta_label,
      })),
      sampleTestQuestions: sampleQuestionsRes.results.map((q) => ({
        id: q.id,
        subject: q.subject,
        classLevel: q.class_level,
        prompt: q.prompt,
        options: JSON.parse(String(q.options_json || '[]')) as string[],
      })),
      scheduledNotices: (scheduledNoticeRes.results || []).map((r) => this.mapAnnouncementV2Row(r, now)),
      cmsItems: (cmsRes.results || []).map((r) => this.mapSiteCmsItemRow(r)),
      sectionVisibility: (visRes.results || []).map((v) => ({
        sectionKey: String(v.section_key),
        label: String(v.label || ''),
        visible: Boolean(v.visible),
        sortOrder: Number(v.sort_order || 0),
        updatedAt: String(v.updated_at || ''),
      })),
    };
  }

  async getSampleTestQuestionsWithAnswers() {
    const res = await this.db
      .prepare('SELECT * FROM sample_test_questions ORDER BY sort_order ASC')
      .all<{
        id: string;
        subject: string;
        class_level: string;
        prompt: string;
        options_json: string;
        correct_idx: number;
        explanation: string;
        sort_order: number;
      }>();
    return res.results;
  }

  async listFeatureFlags() {
    const res = await this.db.prepare('SELECT * FROM feature_flags ORDER BY feature_key ASC').all<Record<string, unknown>>();
    return res.results.map((r) => {
      let rules = { classes: [] as string[], boards: [] as string[], branches: [] as string[], batches: [] as string[] };
      try {
        const parsed = JSON.parse(String(r.visibility_rules_json || '{}')) as Record<string, unknown>;
        rules = {
          classes: Array.isArray(parsed.classes) ? parsed.classes.map(String) : [],
          boards: Array.isArray(parsed.boards) ? parsed.boards.map(String) : [],
          branches: Array.isArray(parsed.branches) ? parsed.branches.map(String) : [],
          batches: Array.isArray(parsed.batches) ? parsed.batches.map(String) : [],
        };
      } catch {
        // default empty
      }
      return {
        featureKey: String(r.feature_key),
        label: String(r.label),
        mode: (r.mode === 'paid' || r.mode === 'locked' ? r.mode : 'free') as 'free' | 'paid' | 'locked',
        enabled: Boolean(r.enabled),
        visibilityRules: rules,
        updatedBy: r.updated_by ? String(r.updated_by) : null,
        updatedAt: String(r.updated_at || ''),
      };
    });
  }

  async upsertFeatureFlag(input: {
    featureKey: string;
    label?: string;
    mode: 'free' | 'paid' | 'locked';
    enabled: boolean;
    visibilityRules?: { classes?: string[]; boards?: string[]; branches?: string[]; batches?: string[] };
    updatedBy: string;
  }) {
    const now = this.nowIso();
    const existing = await this.db
      .prepare('SELECT * FROM feature_flags WHERE feature_key = ?')
      .bind(input.featureKey)
      .first<Record<string, unknown>>();
    const label = input.label?.trim() || (existing ? String(existing.label) : input.featureKey);
    const rulesJson = JSON.stringify({
      classes: Array.isArray(input.visibilityRules?.classes) ? input.visibilityRules!.classes : [],
      boards: Array.isArray(input.visibilityRules?.boards) ? input.visibilityRules!.boards : [],
      branches: Array.isArray(input.visibilityRules?.branches) ? input.visibilityRules!.branches : [],
      batches: Array.isArray(input.visibilityRules?.batches) ? input.visibilityRules!.batches : [],
    });
    await this.db
      .prepare(
        `INSERT INTO feature_flags (feature_key, label, mode, enabled, visibility_rules_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(feature_key) DO UPDATE SET
           label = excluded.label,
           mode = excluded.mode,
           enabled = excluded.enabled,
           visibility_rules_json = excluded.visibility_rules_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .bind(input.featureKey, label, input.mode, input.enabled ? 1 : 0, rulesJson, input.updatedBy, now)
      .run();
    return this.listFeatureFlags();
  }

  async listStaff(branchScope: ServerBranchScope): Promise<AuthAccountRow[]> {
    if (branchScope === 'all') {
      return (
        await this.db
          .prepare("SELECT * FROM auth_accounts WHERE role IN ('admin', 'branch_manager', 'teacher') ORDER BY created_at DESC LIMIT 200")
          .all<AuthAccountRow>()
      ).results;
    }
    return (
      await this.db
        .prepare(
          "SELECT * FROM auth_accounts WHERE role IN ('admin', 'branch_manager', 'teacher') AND branch_id = ? ORDER BY created_at DESC LIMIT 200"
        )
        .bind(branchScope)
        .all<AuthAccountRow>()
    ).results;
  }

  async exportSafeDatabaseBackup() {
    const safeAccounts = (
      await this.db
        .prepare(
          `SELECT uid, student_id, admission_number, full_name, phone_e164, country_code, email, role, branch_id, branch_scope,
                  curriculum, class_id, subject, batch_id, academic_session, learning_mode, guardian_name,
                  country, registration_method, phone_verified, email_verified, admission_status,
                  account_status, activation_status, activated_at, must_change_password, created_at, updated_at
           FROM auth_accounts ORDER BY created_at DESC`
        )
        .all<Record<string, unknown>>()
    ).results;

    const safeTables = [
      'site_branches',
      'site_contact',
      'site_posters',
      'site_courses',
      'site_teachers',
      'site_videos',
      'site_announcements',
      'site_cms_items',
      'site_section_visibility',
      'feature_flags',
      'batches',
      'fee_plans',
      'fee_ledger',
      'fee_transactions',
      'receipts',
      'students',
      'admission_applications',
      'public_enquiries',
      'timetable_slots',
      'live_classes',
      'study_materials_v2',
      'video_lectures_v2',
      'assignments_v2',
      'assignment_submissions',
      'attendance_records',
      'question_bank',
      'exams',
      'exam_attempts',
      'simulations_catalog',
      'simulation_observations',
      'announcements_v2',
      'notifications',
      'audit_logs',
    ] as const;

    const tables: Record<string, unknown[]> = {
      auth_accounts_sanitized: safeAccounts,
    };
    for (const table of safeTables) {
      const res = await this.db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>();
      tables[table] = res.results;
    }

    return {
      schemaVersion: '0004_secure_email_otp_auth',
      exportedAt: this.nowIso(),
      secretFieldsOmitted: ['password_hash', 'token_hash', 'code_hash', 'otp_challenges'],
      tables,
    };
  }

  private evaluateFeatureFlagForStudent(
    flag: {
      featureKey: string;
      label: string;
      mode: 'free' | 'paid' | 'locked';
      enabled: boolean;
      visibilityRules: { classes: string[]; boards: string[]; branches: string[]; batches: string[] };
    },
    ctx: { classId: string; board: string; curriculum: string; branchId: string; batchId: string; batchName: string }
  ) {
    if (!flag.enabled || flag.mode === 'locked') {
      return {
        featureKey: flag.featureKey,
        label: flag.label,
        mode: flag.mode,
        enabled: flag.enabled,
        visibleToStudent: false,
        effectiveMode: 'locked' as const,
        reason: 'Disabled or locked by Institute Admin',
      };
    }

    const norm = (s: string) => s.trim().toLowerCase();
    const matchesAny = (allowed: string[], values: string[]): boolean => {
      if (!allowed || allowed.length === 0) return true;
      const candidates = values.map(norm).filter(Boolean);
      if (candidates.length === 0) return false;
      return allowed.some((rule) => {
        const nr = norm(rule);
        return candidates.some((c) => c === nr || c.includes(nr) || nr.includes(c));
      });
    };

    const classOk = matchesAny(flag.visibilityRules.classes, [ctx.classId]);
    const boardOk = matchesAny(flag.visibilityRules.boards, [ctx.board, ctx.curriculum]);
    const branchOk = matchesAny(flag.visibilityRules.branches, [ctx.branchId]);
    const batchOk = matchesAny(flag.visibilityRules.batches, [ctx.batchId, ctx.batchName]);

    if (!classOk || !boardOk || !branchOk || !batchOk) {
      const failedDim = !classOk ? 'Class' : !boardOk ? 'Board' : !branchOk ? 'Branch' : 'Batch';
      return {
        featureKey: flag.featureKey,
        label: flag.label,
        mode: flag.mode,
        enabled: flag.enabled,
        visibleToStudent: false,
        effectiveMode: 'locked' as const,
        reason: `Restricted by ${failedDim} visibility rule`,
      };
    }

    return {
      featureKey: flag.featureKey,
      label: flag.label,
      mode: flag.mode,
      enabled: flag.enabled,
      visibleToStudent: true,
      effectiveMode: flag.mode,
      reason: flag.mode === 'paid' ? 'Paid / Pro access' : 'Free access',
    };
  }

  async getAdminAnalytics(
    branchScope: ServerBranchScope,
    filterBranch?: ServerBranchId | 'all',
    dateWindow?: AnalyticsDateWindow
  ) {
    const effectiveBranch: ServerBranchScope =
      branchScope !== 'all' ? branchScope : filterBranch && filterBranch !== 'all' ? filterBranch : 'all';
    const hasRange = Boolean(dateWindow?.from && dateWindow?.to);
    const rangeFrom = dateWindow?.from || null;
    const rangeTo = dateWindow?.to || null;

    const studentWhere =
      effectiveBranch === 'all' ? 'WHERE COALESCE(archived, 0) = 0' : 'WHERE COALESCE(archived, 0) = 0 AND branch_id = ?';
    const studentArgs = effectiveBranch === 'all' ? [] : [effectiveBranch];

    const stuStmt = this.db.prepare(
      `SELECT student_id, branch_id, account_status, admission_status, fee_status FROM students ${studentWhere}`
    );
    const studentRows = (
      studentArgs.length
        ? await stuStmt.bind(...studentArgs).all<{
            student_id: string;
            branch_id: ServerBranchId;
            account_status: string;
            admission_status: string;
            fee_status: string;
          }>()
        : await stuStmt.all<{
            student_id: string;
            branch_id: ServerBranchId;
            account_status: string;
            admission_status: string;
            fee_status: string;
          }>()
    ).results;

    const totalStudents = studentRows.length;
    const activeStudents = studentRows.filter(
      (s) => s.account_status === 'active' && s.admission_status !== 'Inactive' && s.admission_status !== 'Rejected'
    ).length;
    const paidCount = studentRows.filter((s) => s.fee_status === 'Paid').length;
    const partialCount = studentRows.filter((s) => s.fee_status === 'Partial').length;
    const unpaidCount = studentRows.filter((s) => s.fee_status === 'Unpaid').length;

    const admArgs = [...studentArgs, ...(hasRange ? [rangeFrom!, rangeTo!] : [])];
    const admStmt = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM admission_applications
       WHERE admission_status IN ('Pending Approval', 'OTP Verified', 'Registration Completed')
       ${effectiveBranch === 'all' ? '' : 'AND branch_id = ?'}
       ${hasRange ? 'AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?' : ''}`
    );
    const admRow = admArgs.length
      ? await admStmt.bind(...admArgs).first<{ cnt: number }>()
      : await admStmt.first<{ cnt: number }>();

    const enqConds: string[] = [];
    const enqArgs: string[] = [];
    if (effectiveBranch !== 'all') {
      enqConds.push('branch_id = ?');
      enqArgs.push(effectiveBranch);
    }
    if (hasRange) {
      enqConds.push('substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?');
      enqArgs.push(rangeFrom!, rangeTo!);
    }
    const enqWhere = enqConds.length ? `WHERE ${enqConds.join(' AND ')}` : '';
    const enqStmt = this.db.prepare(
      `SELECT admission_status, COUNT(*) AS cnt FROM public_enquiries
       ${enqWhere}
       GROUP BY admission_status`
    );
    const enqRows = (
      enqArgs.length
        ? await enqStmt.bind(...enqArgs).all<{ admission_status: string; cnt: number }>()
        : await enqStmt.all<{ admission_status: string; cnt: number }>()
    ).results;

    const openEnquiriesByStatus: Record<string, number> = {};
    let newEnquiries = 0;
    for (const r of enqRows) {
      const st = String(r.admission_status || 'New');
      const cnt = Number(r.cnt || 0);
      openEnquiriesByStatus[st] = cnt;
      if (st === 'New' || st === 'New Enquiry') newEnquiries += cnt;
    }

    const batches = await this.listBatches(effectiveBranch, false);
    const totalBatches = batches.length;

    const feeRangeConds: string[] = [];
    const feeRangeArgs: string[] = [];
    if (effectiveBranch !== 'all') {
      feeRangeConds.push('branch_id = ?');
      feeRangeArgs.push(effectiveBranch);
    }
    if (hasRange) {
      feeRangeConds.push('substr(COALESCE(paid_at, created_at), 1, 10) >= ? AND substr(COALESCE(paid_at, created_at), 1, 10) <= ?');
      feeRangeArgs.push(rangeFrom!, rangeTo!);
    }
    const feeWhere = effectiveBranch === 'all' ? '' : 'WHERE branch_id = ?';
    const feeRangeWhere = feeRangeConds.length ? `WHERE ${feeRangeConds.join(' AND ')}` : '';
    const feeStmt = this.db.prepare(
      `SELECT COALESCE(SUM(paid_amount), 0) AS total_collected,
              COALESCE(SUM(due_amount), 0) AS total_due,
              COALESCE(SUM(discount_amount), 0) AS total_discount,
              COALESCE(SUM(net_amount), 0) AS total_net
       FROM fee_ledger ${feeRangeWhere}`
    );
    const feeAgg = feeRangeArgs.length
      ? await feeStmt.bind(...feeRangeArgs).first<{
          total_collected: number;
          total_due: number;
          total_discount: number;
          total_net: number;
        }>()
      : await feeStmt.first<{
          total_collected: number;
          total_due: number;
          total_discount: number;
          total_net: number;
        }>();

    const branchesToInclude: ServerBranchId[] =
      effectiveBranch === 'all' ? ['sobhan', 'allalpatti', 'online-global'] : [effectiveBranch as ServerBranchId];
    const branchNames: Record<ServerBranchId, string> = {
      sobhan: 'Sobhan Branch (Deeh Tola)',
      allalpatti: 'Allalpatti Branch',
      'online-global': 'Global Online Wing',
    };

    const ledgerBranchStmt = this.db.prepare(
      `SELECT branch_id, COALESCE(SUM(paid_amount), 0) AS collected, COALESCE(SUM(due_amount), 0) AS due
       FROM fee_ledger ${feeRangeWhere} GROUP BY branch_id`
    );
    const ledgerByBranchRows = (
      feeRangeArgs.length
        ? await ledgerBranchStmt.bind(...feeRangeArgs).all<{ branch_id: string; collected: number; due: number }>()
        : await ledgerBranchStmt.all<{ branch_id: string; collected: number; due: number }>()
    ).results;
    const ledgerByBranch = new Map(ledgerByBranchRows.map((r) => [r.branch_id, r]));

    const branchBreakdown = branchesToInclude.map((bid) => {
      const bStudents = studentRows.filter((s) => s.branch_id === bid).length;
      const bBatches = batches.filter((b) => b.branchId === bid);
      const totalCapacity = bBatches.reduce((acc, b) => acc + Number(b.capacity || 0), 0);
      const occupancyPct = totalCapacity > 0 ? Math.min(100, Math.round((bStudents / totalCapacity) * 100)) : 0;
      const feeRow = ledgerByBranch.get(bid);
      return {
        branchId: bid,
        branchName: branchNames[bid],
        studentCount: bStudents,
        batchCount: bBatches.length,
        totalCapacity,
        occupancyPct,
        collectedFee: Number(feeRow?.collected || 0),
        dueFee: Number(feeRow?.due || 0),
      };
    });

    const monthlyStmt = this.db.prepare(
      `SELECT substr(COALESCE(paid_at, created_at), 1, 7) AS month_key,
              COALESCE(SUM(paid_amount), 0) AS collected,
              COALESCE(SUM(net_amount), 0) AS billed
       FROM fee_ledger
       ${feeWhere}
       GROUP BY month_key`
    );
    const monthlyRows = (
      studentArgs.length
        ? await monthlyStmt.bind(...studentArgs).all<{ month_key: string; collected: number; billed: number }>()
        : await monthlyStmt.all<{ month_key: string; collected: number; billed: number }>()
    ).results;
    const monthlyMap = new Map(monthlyRows.map((m) => [m.month_key, m]));

    const nowDate = new Date();
    const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthlyRevenue: Array<{ monthKey: string; label: string; collected: number; billed: number }> = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const d = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - offset, 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const match = monthlyMap.get(key);
      monthlyRevenue.push({
        monthKey: key,
        label: monthLabels[d.getUTCMonth()],
        collected: Number(match?.collected || 0),
        billed: Number(match?.billed || 0),
      });
    }

    const liveWhere =
      effectiveBranch === 'all'
        ? "WHERE status IN ('scheduled', 'live') AND published = 1"
        : "WHERE status IN ('scheduled', 'live') AND published = 1 AND (branch_id = 'all' OR branch_id = ?)";
    const liveStmt = this.db.prepare(
      `SELECT session_id, title, branch_id, batch_id, class_level, subject, teacher_name, scheduled_at, duration_minutes, status, mode
       FROM live_classes ${liveWhere}
       ORDER BY scheduled_at ASC LIMIT 5`
    );
    const upcomingLiveClasses = (
      studentArgs.length
        ? await liveStmt.bind(...studentArgs).all<Record<string, unknown>>()
        : await liveStmt.all<Record<string, unknown>>()
    ).results;

    const examWhere =
      effectiveBranch === 'all'
        ? "WHERE COALESCE(archived, 0) = 0 AND publish_status = 'published'"
        : "WHERE COALESCE(archived, 0) = 0 AND publish_status = 'published' AND (branch_id = 'all' OR branch_id = ?)";
    const examStmt = this.db.prepare(
      `SELECT exam_id, title, mode, branch_id, class_level, subject, duration_minutes, total_marks, starts_at, ends_at
       FROM exams ${examWhere}
       ORDER BY created_at DESC LIMIT 5`
    );
    const upcomingExams = (
      studentArgs.length
        ? await examStmt.bind(...studentArgs).all<Record<string, unknown>>()
        : await examStmt.all<Record<string, unknown>>()
    ).results;

    const attConds: string[] = [];
    const attArgs: string[] = [];
    if (effectiveBranch !== 'all') {
      attConds.push('branch_id = ?');
      attArgs.push(effectiveBranch);
    }
    if (hasRange) {
      attConds.push('date_key >= ? AND date_key <= ?');
      attArgs.push(rangeFrom!, rangeTo!);
    }
    const attWhere = attConds.length ? `WHERE ${attConds.join(' AND ')}` : '';
    const attStmt = this.db.prepare(
      `SELECT COUNT(*) AS total_marked,
              SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END) AS present_cnt,
              SUM(CASE WHEN status = 'Late' THEN 1 ELSE 0 END) AS late_cnt,
              SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END) AS absent_cnt
       FROM attendance_records ${attWhere}`
    );
    const attAgg = attArgs.length
      ? await attStmt.bind(...attArgs).first<{
          total_marked: number;
          present_cnt: number | null;
          late_cnt: number | null;
          absent_cnt: number | null;
        }>()
      : await attStmt.first<{
          total_marked: number;
          present_cnt: number | null;
          late_cnt: number | null;
          absent_cnt: number | null;
        }>();
    const totalMarked = Number(attAgg?.total_marked || 0);
    const presentCnt = Number(attAgg?.present_cnt || 0);
    const lateCnt = Number(attAgg?.late_cnt || 0);
    const absentCnt = Number(attAgg?.absent_cnt || 0);

    const payConds = ['l.paid_amount > 0'];
    const payArgs: string[] = [];
    if (effectiveBranch !== 'all') {
      payConds.push('l.branch_id = ?');
      payArgs.push(effectiveBranch);
    }
    if (hasRange) {
      payConds.push('substr(COALESCE(l.paid_at, l.created_at), 1, 10) >= ? AND substr(COALESCE(l.paid_at, l.created_at), 1, 10) <= ?');
      payArgs.push(rangeFrom!, rangeTo!);
    }
    const payStmt = this.db.prepare(
      `SELECT l.ledger_id, l.student_id, s.full_name AS student_name, l.branch_id, l.billing_label,
              l.paid_amount, l.due_amount, l.status, l.payment_method, l.receipt_no, l.paid_at, l.created_at
       FROM fee_ledger l
       LEFT JOIN students s ON s.student_id = l.student_id
       WHERE ${payConds.join(' AND ')}
       ORDER BY COALESCE(l.paid_at, l.updated_at) DESC LIMIT 6`
    );
    const recentPayments = (
      payArgs.length
        ? await payStmt.bind(...payArgs).all<Record<string, unknown>>()
        : await payStmt.all<Record<string, unknown>>()
    ).results;

    return {
      scope: effectiveBranch,
      range: {
        preset: dateWindow?.preset || 'all',
        from: rangeFrom,
        to: rangeTo,
      },
      counts: {
        totalStudents,
        activeStudents,
        pendingApprovals: Number(admRow?.cnt || 0),
        newEnquiries,
        totalBatches,
        openEnquiriesByStatus,
      },
      feeTotals: {
        totalCollected: Number(feeAgg?.total_collected || 0),
        totalDue: Number(feeAgg?.total_due || 0),
        totalDiscount: Number(feeAgg?.total_discount || 0),
        totalNet: Number(feeAgg?.total_net || 0),
        paidCount,
        partialCount,
        unpaidCount,
      },
      branchBreakdown,
      monthlyRevenue,
      upcomingLiveClasses: upcomingLiveClasses.map((c) => ({
        sessionId: String(c.session_id),
        title: String(c.title),
        branchId: String(c.branch_id),
        batchId: String(c.batch_id),
        classLevel: String(c.class_level),
        subject: String(c.subject),
        teacherName: String(c.teacher_name),
        scheduledAt: String(c.scheduled_at),
        durationMinutes: Number(c.duration_minutes || 60),
        status: String(c.status),
        mode: String(c.mode),
      })),
      upcomingExams: upcomingExams.map((e) => ({
        examId: String(e.exam_id),
        title: String(e.title),
        mode: String(e.mode),
        branchId: String(e.branch_id),
        classLevel: String(e.class_level),
        subject: String(e.subject),
        durationMinutes: Number(e.duration_minutes || 30),
        totalMarks: Number(e.total_marks || 0),
        startsAt: e.starts_at ? String(e.starts_at) : null,
        endsAt: e.ends_at ? String(e.ends_at) : null,
      })),
      attendanceRate: {
        totalMarked,
        presentCount: presentCnt,
        lateCount: lateCnt,
        absentCount: absentCnt,
        ratePct: totalMarked > 0 ? Math.round(((presentCnt + lateCnt) / totalMarked) * 1000) / 10 : null,
      },
      recentPayments: recentPayments.map((p) => ({
        ledgerId: String(p.ledger_id),
        studentId: String(p.student_id),
        studentName: String(p.student_name || p.student_id),
        branchId: String(p.branch_id),
        billingLabel: String(p.billing_label),
        paidAmount: Number(p.paid_amount || 0),
        dueAmount: Number(p.due_amount || 0),
        status: String(p.status),
        paymentMethod: p.payment_method ? String(p.payment_method) : null,
        receiptNo: p.receipt_no ? String(p.receipt_no) : null,
        paidAt: p.paid_at ? String(p.paid_at) : String(p.created_at),
      })),
    };
  }

  async getTeacherDashboard(teacherUid: string, branchId: ServerBranchId, role: string, branchScope?: ServerBranchScope) {
    const acc = await this.getAccountByUid(teacherUid);
    const scope: ServerBranchScope =
      role === 'super_admin' || role === 'admin' || branchScope === 'all' ? 'all' : branchId;
    const { students: studentsRaw, batches } = await this.listTeacherScopedStudents(teacherUid, branchId, role, branchScope);

    // Strictly zero financial columns & zero credential hashes
    const students = studentsRaw.map((rec) => {
      let subjects: string[] = [];
      try {
        subjects = JSON.parse(String(rec.subjects_json || '[]')) as string[];
      } catch {
        subjects = [];
      }
      return {
        studentId: String(rec.student_id),
        uid: rec.uid ? String(rec.uid) : null,
        rollNo: String(rec.roll_no || rec.student_id),
        fullName: String(rec.full_name),
        classId: String(rec.class_id),
        subject: rec.subject ? String(rec.subject) : null,
        subjects,
        batchId: String(rec.batch_id || ''),
        branchId: String(rec.branch_id) as ServerBranchId,
        academicSession: String(rec.academic_session || '2026-27'),
        curriculum: String(rec.curriculum || 'cbse'),
        board: rec.board ? String(rec.board) : 'CBSE',
        admissionStatus: String(rec.admission_status),
        accountStatus: String(rec.account_status),
      };
    });

    const todayKey = this.nowIso().slice(0, 10);
    const scopeArgs = scope === 'all' ? [] : [scope];
    const attWhere = scope === 'all' ? '' : 'WHERE branch_id = ?';

    const batchAttStmt = this.db.prepare(
      `SELECT batch_id, COUNT(*) AS total_cnt,
              SUM(CASE WHEN status IN ('Present', 'Late') THEN 1 ELSE 0 END) AS attended_cnt
       FROM attendance_records ${attWhere} GROUP BY batch_id`
    );
    const batchAttRows = (
      scopeArgs.length
        ? await batchAttStmt.bind(...scopeArgs).all<{ batch_id: string; total_cnt: number; attended_cnt: number | null }>()
        : await batchAttStmt.all<{ batch_id: string; total_cnt: number; attended_cnt: number | null }>()
    ).results;
    const attByBatch = new Map(
      batchAttRows.map((a) => [
        String(a.batch_id),
        Number(a.total_cnt || 0) > 0
          ? Math.round((Number(a.attended_cnt || 0) / Number(a.total_cnt || 0)) * 1000) / 10
          : null,
      ])
    );

    const assignedBatches = batches.map((b) => {
      const enrolledCount = students.filter(
        (s) => s.branchId === b.branchId && (s.batchId === b.name || s.batchId === b.batchId)
      ).length;
      const rate = attByBatch.get(b.batchId) ?? attByBatch.get(b.name) ?? null;
      return {
        ...b,
        enrolledCount,
        seatsRemaining: Math.max(0, b.capacity - enrolledCount),
        attendanceRatePct: rate,
      };
    });

    const todayRecords = await this.listAttendanceRecords({ branchScope: scope, dateKey: todayKey });

    const liveWhere =
      scope === 'all'
        ? "WHERE status IN ('scheduled', 'live')"
        : "WHERE status IN ('scheduled', 'live') AND (branch_id = 'all' OR branch_id = ?)";
    const liveStmt = this.db.prepare(
      `SELECT session_id, title, branch_id, batch_id, class_level, subject, teacher_name, scheduled_at, duration_minutes, status, mode, room_name, meeting_url
       FROM live_classes ${liveWhere} ORDER BY scheduled_at ASC LIMIT 8`
    );
    const upcomingLiveClasses = (
      scopeArgs.length
        ? await liveStmt.bind(...scopeArgs).all<Record<string, unknown>>()
        : await liveStmt.all<Record<string, unknown>>()
    ).results;

    const asgWhere =
      scope === 'all'
        ? 'WHERE COALESCE(archived, 0) = 0'
        : "WHERE COALESCE(archived, 0) = 0 AND (branch_id = 'all' OR branch_id = ?)";
    const asgStmt = this.db.prepare(
      `SELECT assignment_id, title, description, branch_id, class_level, batch_id, subject, due_date, max_marks, author_name, publish_status
       FROM assignments_v2 ${asgWhere} ORDER BY created_at DESC LIMIT 15`
    );
    const assignments = (
      scopeArgs.length
        ? await asgStmt.bind(...scopeArgs).all<Record<string, unknown>>()
        : await asgStmt.all<Record<string, unknown>>()
    ).results;

    const examStmt = this.db.prepare(
      `SELECT exam_id, title, mode, branch_id, class_level, batch_id, subject, duration_minutes, total_marks, publish_status, starts_at, ends_at
       FROM exams ${asgWhere} ORDER BY created_at DESC LIMIT 15`
    );
    const exams = (
      scopeArgs.length
        ? await examStmt.bind(...scopeArgs).all<Record<string, unknown>>()
        : await examStmt.all<Record<string, unknown>>()
    ).results;

    const annStmt = this.db.prepare(
      `SELECT announcement_id, title, category, body, branch_id, class_level, batch_id, audience, pinned, event_date, author_name, created_at
       FROM announcements_v2 ${asgWhere} ORDER BY pinned DESC, created_at DESC LIMIT 10`
    );
    const announcements = (
      scopeArgs.length
        ? await annStmt.bind(...scopeArgs).all<Record<string, unknown>>()
        : await annStmt.all<Record<string, unknown>>()
    ).results;

    return {
      profile: acc
        ? {
            uid: acc.uid,
            displayName: acc.full_name,
            email: acc.email || '',
            phoneNumber: acc.phone_e164 || '',
            role: acc.role,
            branchId: acc.branch_id,
            branchScope: acc.branch_scope,
            subject: acc.subject || '',
            qualification: acc.qualification || '',
            joiningDate: acc.joining_date || '',
            assignedClasses: this.parseStringList(acc.assigned_classes_json),
            assignedBatches: this.parseStringList(acc.assigned_batches_json),
          }
        : null,
      assignedBatches,
      students,
      upcomingLiveClasses: upcomingLiveClasses.map((c) => ({
        sessionId: String(c.session_id),
        title: String(c.title),
        branchId: String(c.branch_id),
        batchId: String(c.batch_id),
        classLevel: String(c.class_level),
        subject: String(c.subject),
        teacherName: String(c.teacher_name),
        scheduledAt: String(c.scheduled_at),
        durationMinutes: Number(c.duration_minutes || 60),
        status: String(c.status),
        mode: String(c.mode),
        roomName: String(c.room_name || ''),
        meetingUrl: String(c.meeting_url || ''),
      })),
      assignments: assignments.map((a) => ({
        assignmentId: String(a.assignment_id),
        title: String(a.title),
        description: String(a.description || ''),
        branchId: String(a.branch_id),
        classLevel: String(a.class_level),
        batchId: String(a.batch_id),
        subject: String(a.subject),
        dueDate: String(a.due_date),
        maxMarks: Number(a.max_marks || 20),
        authorName: String(a.author_name),
        publishStatus: String(a.publish_status),
      })),
      exams: exams.map((e) => ({
        examId: String(e.exam_id),
        title: String(e.title),
        mode: String(e.mode),
        branchId: String(e.branch_id),
        classLevel: String(e.class_level),
        batchId: String(e.batch_id),
        subject: String(e.subject),
        durationMinutes: Number(e.duration_minutes || 30),
        totalMarks: Number(e.total_marks || 0),
        publishStatus: String(e.publish_status),
      })),
      attendanceToday: {
        dateKey: todayKey,
        records: todayRecords,
      },
      announcements: announcements.map((a) => ({
        id: String(a.announcement_id),
        title: String(a.title),
        category: String(a.category),
        body: String(a.body),
        branchId: String(a.branch_id),
        target: `${String(a.class_level)} • ${String(a.batch_id)}`,
        date: String(a.event_date || a.created_at).slice(0, 10),
        author: String(a.author_name),
        pinned: Boolean(a.pinned),
      })),
    };
  }

  async getStudentDashboard(identifier: string, byStudentId = false) {
    let acc: AuthAccountRow | null = null;
    let studentRow: Record<string, unknown> | null = null;

    if (byStudentId) {
      studentRow = await this.db
        .prepare('SELECT * FROM students WHERE student_id = ?')
        .bind(identifier)
        .first<Record<string, unknown>>();
      if (studentRow?.uid) {
        acc = await this.getAccountByUid(String(studentRow.uid));
      }
    } else {
      acc = await this.getAccountByUid(identifier);
      studentRow = await this.db
        .prepare('SELECT * FROM students WHERE uid = ?')
        .bind(identifier)
        .first<Record<string, unknown>>();
      if (!studentRow && acc?.student_id) {
        studentRow = await this.db
          .prepare('SELECT * FROM students WHERE student_id = ?')
          .bind(acc.student_id)
          .first<Record<string, unknown>>();
      }
    }

    if (!acc && !studentRow) return null;

    const studentId = String(studentRow?.student_id || acc?.student_id || '');
    const uid = String(acc?.uid || studentRow?.uid || '');
    const branchId = String(studentRow?.branch_id || acc?.branch_id || 'sobhan') as ServerBranchId;
    const classId = String(studentRow?.class_id || acc?.class_id || 'Class 12');
    const batchId = String(studentRow?.batch_id || acc?.batch_id || '');
    const curriculum = String(studentRow?.curriculum || acc?.curriculum || 'cbse');
    const board = String(studentRow?.board || curriculum.toUpperCase());

    let subjects: string[] = [];
    try {
      subjects = JSON.parse(String(studentRow?.subjects_json || '[]')) as string[];
    } catch {
      subjects = [];
    }
    if (subjects.length === 0) {
      const subjectFallback = String(acc?.subject || studentRow?.subject || '').trim();
      if (subjectFallback) {
        subjects = subjectFallback
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const batchRow = await this.db
      .prepare('SELECT * FROM batches WHERE branch_id = ? AND (batch_id = ? OR name = ?) AND COALESCE(archived, 0) = 0 LIMIT 1')
      .bind(branchId, batchId, batchId)
      .first<Record<string, unknown>>();
    const batchName = batchRow ? String(batchRow.name) : batchId;

    const ledgerRes = studentId
      ? await this.listFeeLedger('all', studentId)
      : { entries: [], summary: { totalBase: 0, totalDiscount: 0, totalNet: 0, totalCollected: 0, totalDue: 0 } };
    const latestPaidEntry = ledgerRes.entries.find((e) => e.receiptNo) || ledgerRes.entries[0] || null;
    const feeAmount =
      ledgerRes.entries.length > 0 ? ledgerRes.summary.totalNet : Number(studentRow?.fee_amount || 0);
    const feePaid =
      ledgerRes.entries.length > 0 ? ledgerRes.summary.totalCollected : Number(studentRow?.fee_paid || 0);
    const feeDue =
      ledgerRes.entries.length > 0 ? ledgerRes.summary.totalDue : Number(studentRow?.fee_due || 0);
    const feeStatus = (
      ledgerRes.entries.length > 0
        ? feeDue === 0
          ? 'Paid'
          : feePaid > 0
          ? 'Partial'
          : 'Unpaid'
        : String(studentRow?.fee_status || 'Unpaid')
    ) as 'Paid' | 'Partial' | 'Unpaid';

    const attRows = (
      await this.db
        .prepare(
          `SELECT * FROM attendance_records
           WHERE (student_id = ? OR (? != '' AND student_uid = ?))
           ORDER BY date_key DESC LIMIT 60`
        )
        .bind(studentId, uid, uid)
        .all<Record<string, unknown>>()
    ).results;

    const totalMarked = attRows.length;
    const presentCount = attRows.filter((r) => r.status === 'Present').length;
    const absentCount = attRows.filter((r) => r.status === 'Absent').length;
    const lateCount = attRows.filter((r) => r.status === 'Late').length;
    const excusedCount = attRows.filter((r) => r.status === 'Excused').length;

    const liveClasses = (
      await this.db
        .prepare(
          `SELECT * FROM live_classes
           WHERE published = 1 AND status IN ('scheduled', 'live')
             AND (branch_id = 'all' OR branch_id = ?)
           ORDER BY scheduled_at ASC LIMIT 8`
        )
        .bind(branchId)
        .all<Record<string, unknown>>()
    ).results;

    const timetable = (
      await this.db
        .prepare(
          `SELECT * FROM timetable_slots
           WHERE active = 1 AND branch_id = ?
           ORDER BY day_of_week ASC, start_time_ist ASC LIMIT 20`
        )
        .bind(branchId)
        .all<Record<string, unknown>>()
    ).results;

    const asgRows = (
      await this.db
        .prepare(
          `SELECT * FROM assignments_v2
           WHERE COALESCE(archived, 0) = 0 AND publish_status = 'published'
             AND (branch_id = 'all' OR branch_id = ?)
           ORDER BY created_at DESC LIMIT 15`
        )
        .bind(branchId)
        .all<Record<string, unknown>>()
    ).results;

    const subRows = uid
      ? (
          await this.db
            .prepare('SELECT * FROM assignment_submissions WHERE student_uid = ?')
            .bind(uid)
            .all<Record<string, unknown>>()
        ).results
      : [];
    const subMap = new Map(subRows.map((s) => [String(s.assignment_id), s]));

    const examRows = (
      await this.db
        .prepare(
          `SELECT * FROM exams
           WHERE COALESCE(archived, 0) = 0 AND publish_status = 'published'
             AND (branch_id = 'all' OR branch_id = ?)
           ORDER BY created_at DESC LIMIT 15`
        )
        .bind(branchId)
        .all<Record<string, unknown>>()
    ).results;

    const attemptRows = (
      await this.db
        .prepare(
          `SELECT a.*, e.title AS exam_title, e.subject AS exam_subject
           FROM exam_attempts a
           LEFT JOIN exams e ON e.exam_id = a.exam_id
           WHERE a.student_uid = ? OR (? != '' AND a.student_id = ?)
           ORDER BY a.started_at DESC LIMIT 10`
        )
        .bind(uid, studentId, studentId)
        .all<Record<string, unknown>>()
    ).results;

    const annRows = (
      await this.db
        .prepare(
          `SELECT * FROM announcements_v2
           WHERE COALESCE(archived, 0) = 0 AND publish_status = 'published'
             AND (branch_id = 'all' OR branch_id = ?)
           ORDER BY pinned DESC, created_at DESC LIMIT 10`
        )
        .bind(branchId)
        .all<Record<string, unknown>>()
    ).results;

    const studentCtx = {
      uid: uid || `anon_${studentId}`,
      role: (acc?.role || 'student') as ServerRole,
      branchId,
      branchScope: 'none' as ServerBranchScope,
    };
    const authorizedMaterials = uid ? await this.listStudyMaterials(studentCtx) : [];
    const authorizedVideos = uid ? await this.listVideoLectures(studentCtx) : [];
    const inAppNotifs = uid ? await this.listInAppNotifications(uid, false) : { notifications: [], unreadCount: 0 };

    const simRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM simulations_catalog WHERE enabled = 1 AND published = 1 AND COALESCE(archived, 0) = 0')
      .first<{ cnt: number }>();
    const vidProgRow = uid
      ? await this.db.prepare('SELECT COUNT(*) AS cnt FROM video_progress_v2 WHERE user_uid = ?').bind(uid).first<{ cnt: number }>()
      : { cnt: 0 };

    const flags = await this.listFeatureFlags();
    const effectiveFeatures = flags.map((f) =>
      this.evaluateFeatureFlagForStudent(f, {
        classId,
        board,
        curriculum,
        branchId,
        batchId,
        batchName,
      })
    );

    return {
      profile: {
        uid,
        studentId,
        rollNo: String(studentRow?.roll_no || studentId),
        displayName: String(acc?.full_name || studentRow?.full_name || 'Scholar'),
        email: acc?.email || (studentRow?.email ? String(studentRow.email) : ''),
        phoneNumber: acc?.phone_e164 || (studentRow?.phone_e164 ? String(studentRow.phone_e164) : ''),
        branchId,
        batchId,
        batchName,
        classId,
        board,
        curriculum,
        subject: acc?.subject || (studentRow?.subject ? String(studentRow.subject) : ''),
        subjects,
        academicSession: String(studentRow?.academic_session || acc?.academic_session || '2026-27'),
        admissionStatus: String(studentRow?.admission_status || acc?.admission_status || 'Pending Approval'),
        accountStatus: String(studentRow?.account_status || acc?.account_status || 'active'),
        guardianName: String(studentRow?.guardian_name || acc?.guardian_name || ''),
        district: studentRow?.district ? String(studentRow.district) : '',
        state: studentRow?.state ? String(studentRow.state) : '',
        city: studentRow?.city ? String(studentRow.city) : '',
        country: String(studentRow?.country || acc?.country || 'India'),
      },
      batch: batchRow
        ? {
            batchId: String(batchRow.batch_id),
            name: String(batchRow.name),
            teacherName: batchRow.teacher_name ? String(batchRow.teacher_name) : null,
            scheduleSummary: String(batchRow.schedule_summary || ''),
            classLevel: String(batchRow.class_level),
            board: String(batchRow.board),
          }
        : null,
      feeSummary: {
        feeAmount,
        feePaid,
        feeDue,
        feeStatus,
        latestReceiptNo: latestPaidEntry?.receiptNo || null,
        lastPaidDate: latestPaidEntry?.paidAt || null,
        entries: ledgerRes.entries.slice(0, 20),
      },
      attendanceSummary: {
        totalMarked,
        presentCount,
        absentCount,
        lateCount,
        excusedCount,
        attendancePct:
          totalMarked > 0 ? Math.round(((presentCount + lateCount) / totalMarked) * 1000) / 10 : null,
        recentRecords: attRows.map((r) => ({
          recordId: String(r.record_id),
          dateKey: String(r.date_key),
          batchId: String(r.batch_id),
          status: String(r.status),
          remarks: String(r.remarks || ''),
        })),
      },
      upcomingLiveClasses: liveClasses.map((c) => ({
        sessionId: String(c.session_id),
        title: String(c.title),
        branchId: String(c.branch_id),
        batchId: String(c.batch_id),
        classLevel: String(c.class_level),
        subject: String(c.subject),
        teacherName: String(c.teacher_name),
        scheduledAt: String(c.scheduled_at),
        durationMinutes: Number(c.duration_minutes || 60),
        status: String(c.status),
        mode: String(c.mode),
        roomName: String(c.room_name || ''),
        meetingUrl: String(c.meeting_url || ''),
      })),
      timetable: timetable.map((t) => ({
        slotId: String(t.slot_id),
        batchId: String(t.batch_id),
        classLevel: String(t.class_level),
        subject: String(t.subject),
        teacherName: String(t.teacher_name),
        dayOfWeek: String(t.day_of_week),
        startTimeIst: String(t.start_time_ist),
        endTimeIst: String(t.end_time_ist),
        roomOrLink: String(t.room_or_link || ''),
      })),
      assignments: asgRows.map((a) => {
        const sub = subMap.get(String(a.assignment_id));
        return {
          assignmentId: String(a.assignment_id),
          title: String(a.title),
          description: String(a.description || ''),
          subject: String(a.subject),
          batchId: String(a.batch_id),
          dueDate: String(a.due_date),
          maxMarks: Number(a.max_marks || 20),
          authorName: String(a.author_name),
          submissionStatus: sub ? String(sub.status) : 'pending',
          marksAwarded: sub?.marks_awarded != null ? Number(sub.marks_awarded) : null,
        };
      }),
      exams: examRows.map((e) => ({
        examId: String(e.exam_id),
        title: String(e.title),
        mode: String(e.mode),
        subject: String(e.subject),
        classLevel: String(e.class_level),
        durationMinutes: Number(e.duration_minutes || 30),
        totalMarks: Number(e.total_marks || 0),
        startsAt: e.starts_at ? String(e.starts_at) : null,
        endsAt: e.ends_at ? String(e.ends_at) : null,
      })),
      recentAttempts: attemptRows.map((a) => ({
        attemptId: String(a.attempt_id),
        examId: String(a.exam_id),
        examTitle: String(a.exam_title || a.exam_id),
        subject: String(a.exam_subject || ''),
        mode: String(a.mode),
        status: String(a.status),
        totalScore: Number(a.total_score || 0),
        maxScore: Number(a.max_score || 0),
        submittedAt: a.submitted_at ? String(a.submitted_at) : null,
      })),
      announcements: annRows.map((a) => ({
        id: String(a.announcement_id),
        title: String(a.title),
        category: String(a.category),
        body: String(a.body),
        target: `${String(a.class_level)} • ${String(a.batch_id)}`,
        date: String(a.event_date || a.created_at).slice(0, 10),
        author: String(a.author_name),
        pinned: Boolean(a.pinned),
      })),
      videoLectures: authorizedVideos.slice(0, 12).map((v) => ({
        videoId: v.videoId,
        title: v.title,
        subject: v.subject,
        classLevel: v.classLevel,
        board: v.board,
        chapter: v.chapter,
        topic: v.topic,
        teacherName: v.teacherName,
        duration: v.duration,
        thumbnailUrl: v.thumbnailUrl,
        videoUrl: v.videoUrl,
        accessMode: v.accessMode,
        progressPct: v.progressPct,
        bookmarked: v.bookmarked,
      })),
      studyNotes: authorizedMaterials.slice(0, 12).map((m) => ({
        materialId: m.materialId,
        title: m.title,
        subject: m.subject,
        classLevel: m.classLevel,
        board: m.board,
        chapter: m.chapter,
        topic: m.topic,
        materialType: m.materialType,
        fileSizeLabel: m.fileSizeLabel,
        pagesLabel: m.pagesLabel,
        fileUrl: m.fileUrl,
        teacherName: m.teacherName,
        accessMode: m.accessMode,
      })),
      notifications: {
        unreadCount: inAppNotifs.unreadCount,
        items: inAppNotifs.notifications.slice(0, 10),
      },
      resourceCounts: {
        materialsCount: authorizedMaterials.length,
        videosCount: authorizedVideos.length,
        simulationsCount: Number(simRow?.cnt || 0),
        videoProgressCount: Number(vidProgRow?.cnt || 0),
      },
      effectiveFeatures,
    };
  }

  async listAttendanceRecords(params: { branchScope: ServerBranchScope; batchId?: string; dateKey?: string }) {
    const conditions: string[] = [];
    const args: string[] = [];
    if (params.branchScope !== 'all') {
      conditions.push('branch_id = ?');
      args.push(params.branchScope);
    }
    if (params.batchId && params.batchId !== 'all') {
      conditions.push('batch_id = ?');
      args.push(params.batchId);
    }
    if (params.dateKey) {
      conditions.push('date_key = ?');
      args.push(params.dateKey);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT * FROM attendance_records ${whereClause} ORDER BY date_key DESC, student_name ASC LIMIT 500`
    );
    const rows = (
      args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()
    ).results;
    return rows.map((r) => ({
      recordId: String(r.record_id),
      dateKey: String(r.date_key),
      branchId: String(r.branch_id) as ServerBranchId,
      batchId: String(r.batch_id),
      studentId: String(r.student_id),
      studentUid: r.student_uid ? String(r.student_uid) : null,
      studentName: String(r.student_name),
      status: String(r.status) as 'Present' | 'Absent' | 'Late' | 'Excused',
      remarks: String(r.remarks || ''),
      markedByUid: String(r.marked_by_uid),
      updatedAt: String(r.updated_at),
    }));
  }

  async upsertAttendanceRecords(input: {
    dateKey: string;
    branchId: ServerBranchId;
    batchId: string;
    markedByUid: string;
    records: Array<{
      studentId: string;
      studentUid?: string | null;
      studentName: string;
      status: 'Present' | 'Absent' | 'Late' | 'Excused';
      remarks?: string;
    }>;
  }) {
    const now = this.nowIso();
    const existingRes = await this.db
      .prepare('SELECT student_id, status FROM attendance_records WHERE date_key = ? AND batch_id = ?')
      .bind(input.dateKey, input.batchId)
      .all<{ student_id: string; status: string }>();
    const existingMap = new Map(existingRes.results.map((r) => [String(r.student_id), String(r.status)]));
    const edits: Array<{ studentId: string; studentName: string; previousStatus: string; newStatus: string }> = [];

    const sql = `INSERT INTO attendance_records (
      record_id, date_key, branch_id, batch_id, student_id, student_uid, student_name, status, remarks, marked_by_uid, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date_key, batch_id, student_id) DO UPDATE SET
      branch_id = excluded.branch_id,
      student_uid = COALESCE(excluded.student_uid, attendance_records.student_uid),
      student_name = excluded.student_name,
      status = excluded.status,
      remarks = excluded.remarks,
      marked_by_uid = excluded.marked_by_uid,
      updated_at = excluded.updated_at`;

    for (const rec of input.records) {
      const prevStatus = existingMap.get(rec.studentId);
      if (prevStatus && prevStatus !== rec.status) {
        edits.push({
          studentId: rec.studentId,
          studentName: rec.studentName,
          previousStatus: prevStatus,
          newStatus: rec.status,
        });
      }
    }

    if (input.records.length > 0) {
      await this.db.batch(
        input.records.map((rec) =>
          this.db
            .prepare(sql)
            .bind(
              this.generateId('att'),
              input.dateKey,
              input.branchId,
              input.batchId,
              rec.studentId,
              rec.studentUid ?? null,
              rec.studentName,
              rec.status,
              rec.remarks || '',
              input.markedByUid,
              now,
              now
            )
        )
      );
    }

    const saved = await this.listAttendanceRecords({
      branchScope: input.branchId,
      batchId: input.batchId,
      dateKey: input.dateKey,
    });
    const total = saved.length;
    const present = saved.filter((r) => r.status === 'Present').length;
    const absent = saved.filter((r) => r.status === 'Absent').length;
    const late = saved.filter((r) => r.status === 'Late').length;
    const excused = saved.filter((r) => r.status === 'Excused').length;

    return {
      dateKey: input.dateKey,
      batchId: input.batchId,
      records: saved,
      edits,
      summary: {
        total,
        present,
        absent,
        late,
        excused,
        ratePct: total > 0 ? Math.round(((present + late) / total) * 1000) / 10 : null,
      },
    };
  }

  async getAttendanceReport(params: {
    branchScope: ServerBranchScope;
    batchId?: string;
    from?: string;
    to?: string;
    month?: string;
    allowedStudentIds?: Set<string> | null;
  }) {
    const resolvedFrom =
      params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)
        ? params.from
        : params.month && /^\d{4}-\d{2}$/.test(params.month)
        ? `${params.month}-01`
        : null;
    const resolvedTo =
      params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)
        ? params.to
        : params.month && /^\d{4}-\d{2}$/.test(params.month)
        ? `${params.month}-31`
        : null;

    const conditions: string[] = [];
    const args: string[] = [];
    if (params.branchScope !== 'all') {
      conditions.push('branch_id = ?');
      args.push(params.branchScope);
    }
    if (params.batchId && params.batchId !== 'all') {
      conditions.push('batch_id = ?');
      args.push(params.batchId);
    }
    if (resolvedFrom) {
      conditions.push('date_key >= ?');
      args.push(resolvedFrom);
    }
    if (resolvedTo) {
      conditions.push('date_key <= ?');
      args.push(resolvedTo);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT * FROM attendance_records ${whereClause} ORDER BY date_key DESC, student_name ASC LIMIT 2000`
    );
    const rawRows = (args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()).results;

    const mapped = rawRows
      .filter((r) => !params.allowedStudentIds || params.allowedStudentIds.has(String(r.student_id)))
      .map((r) => ({
        recordId: String(r.record_id),
        dateKey: String(r.date_key),
        branchId: String(r.branch_id) as ServerBranchId,
        batchId: String(r.batch_id),
        studentId: String(r.student_id),
        studentUid: r.student_uid ? String(r.student_uid) : null,
        studentName: String(r.student_name),
        status: String(r.status) as 'Present' | 'Absent' | 'Late' | 'Excused',
        remarks: String(r.remarks || ''),
        markedByUid: String(r.marked_by_uid),
        updatedAt: String(r.updated_at),
      }));

    const studentMap = new Map<
      string,
      {
        studentId: string;
        studentName: string;
        batchId: string;
        branchId: ServerBranchId;
        totalMarked: number;
        present: number;
        absent: number;
        late: number;
        excused: number;
      }
    >();

    for (const r of mapped) {
      const cur = studentMap.get(r.studentId) || {
        studentId: r.studentId,
        studentName: r.studentName,
        batchId: r.batchId,
        branchId: r.branchId,
        totalMarked: 0,
        present: 0,
        absent: 0,
        late: 0,
        excused: 0,
      };
      cur.totalMarked += 1;
      if (r.status === 'Present') cur.present += 1;
      else if (r.status === 'Absent') cur.absent += 1;
      else if (r.status === 'Late') cur.late += 1;
      else if (r.status === 'Excused') cur.excused += 1;
      studentMap.set(r.studentId, cur);
    }

    const studentSummary = Array.from(studentMap.values())
      .map((s) => ({
        ...s,
        attendancePct: s.totalMarked > 0 ? Math.round(((s.present + s.late) / s.totalMarked) * 1000) / 10 : 0,
      }))
      .sort((a, b) => a.studentName.localeCompare(b.studentName));

    const totalRecords = mapped.length;
    const present = mapped.filter((r) => r.status === 'Present').length;
    const absent = mapped.filter((r) => r.status === 'Absent').length;
    const late = mapped.filter((r) => r.status === 'Late').length;
    const excused = mapped.filter((r) => r.status === 'Excused').length;

    return {
      filters: {
        branchId: params.branchScope,
        batchId: params.batchId || 'all',
        from: resolvedFrom,
        to: resolvedTo,
        month: params.month || null,
      },
      records: mapped,
      studentSummary,
      summary: {
        totalRecords,
        totalStudents: studentSummary.length,
        present,
        absent,
        late,
        excused,
        overallPct: totalRecords > 0 ? Math.round(((present + late) / totalRecords) * 1000) / 10 : null,
      },
    };
  }

  // =========================================================================
  // PHASE 4: QUESTION BANK (6 TYPES + CSV/TSV) & DUAL-MODE CBT ENGINE (D1)
  // =========================================================================

  private mapQuestionBankRow(r: Record<string, unknown>, includeKey = true) {
    let options: string[] = [];
    let matchPairs: MatchPair[] = [];
    try {
      options = JSON.parse(String(r.options_json || '[]')) as string[];
    } catch {
      options = [];
    }
    try {
      matchPairs = JSON.parse(String(r.match_pairs_json || '[]')) as MatchPair[];
    } catch {
      matchPairs = [];
    }
    return {
      questionId: String(r.question_id),
      questionType: normalizeQuestionType(String(r.question_type || 'mcq')),
      subject: String(r.subject || 'Science'),
      classLevel: String(r.class_level || 'Class 12'),
      board: String(r.board || 'All'),
      chapter: String(r.chapter || ''),
      topic: String(r.topic || ''),
      difficulty: normalizeDifficulty(String(r.difficulty || 'Medium')),
      marks: Number(r.marks || 1),
      negativeMarks: Number(r.negative_marks || 0),
      collectionTag: String(r.collection_tag || ''),
      prompt: String(r.prompt || ''),
      diagramUrl: String(r.diagram_url || ''),
      equationLatex: String(r.equation_latex || ''),
      options,
      matchPairs,
      ...(includeKey
        ? {
            correctAnswer: String(r.correct_answer || ''),
            explanation: String(r.explanation || ''),
            rubric: String(r.rubric || ''),
          }
        : {}),
      source: (String(r.source || 'manual') as 'manual' | 'csv_import' | 'ai_generated'),
      status: (String(r.status || 'approved') as 'approved' | 'draft' | 'archived'),
      authorUid: String(r.author_uid || 'system_seed'),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  async listQuestionBank(filters?: {
    subject?: string;
    classLevel?: string;
    board?: string;
    questionType?: string;
    difficulty?: string;
    collectionTag?: string;
    status?: string;
    search?: string;
  }) {
    const conds: string[] = [];
    const args: string[] = [];

    if (filters?.status && filters.status !== 'all') {
      conds.push('status = ?');
      args.push(filters.status);
    } else {
      conds.push("status != 'archived'");
    }
    if (filters?.subject && filters.subject.toLowerCase() !== 'all') {
      conds.push('LOWER(subject) LIKE ?');
      args.push(`%${filters.subject.trim().toLowerCase()}%`);
    }
    if (filters?.classLevel && filters.classLevel.toLowerCase() !== 'all') {
      conds.push('LOWER(class_level) LIKE ?');
      args.push(`%${filters.classLevel.trim().toLowerCase()}%`);
    }
    if (filters?.board && filters.board.toLowerCase() !== 'all') {
      conds.push("(board = 'All' OR LOWER(board) = ?)");
      args.push(filters.board.trim().toLowerCase());
    }
    if (filters?.questionType && filters.questionType.toLowerCase() !== 'all') {
      conds.push('question_type = ?');
      args.push(normalizeQuestionType(filters.questionType));
    }
    if (filters?.difficulty && filters.difficulty.toLowerCase() !== 'all') {
      conds.push('difficulty = ?');
      args.push(normalizeDifficulty(filters.difficulty));
    }
    if (filters?.collectionTag && filters.collectionTag.trim()) {
      conds.push('LOWER(collection_tag) LIKE ?');
      args.push(`%${filters.collectionTag.trim().toLowerCase()}%`);
    }
    if (filters?.search && filters.search.trim()) {
      const term = `%${filters.search.trim().toLowerCase()}%`;
      conds.push('(LOWER(prompt) LIKE ? OR LOWER(topic) LIKE ? OR LOWER(chapter) LIKE ?)');
      args.push(term, term, term);
    }

    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM question_bank ${whereClause} ORDER BY created_at DESC LIMIT 500`);
    const rows = (
      args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()
    ).results;
    return rows.map((r) => this.mapQuestionBankRow(r, true));
  }

  async getQuestionBankByIds(ids: string[], includeKey = true) {
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = (
      await this.db
        .prepare(`SELECT * FROM question_bank WHERE question_id IN (${placeholders})`)
        .bind(...ids)
        .all<Record<string, unknown>>()
    ).results;
    const rowMap = new Map(rows.map((r) => [String(r.question_id), this.mapQuestionBankRow(r, includeKey)]));
    return ids.map((id) => rowMap.get(id)).filter((q): q is ReturnType<EriD1Store['mapQuestionBankRow']> => Boolean(q));
  }

  async createQuestionBankItem(
    input: {
      questionType?: string;
      subject: string;
      classLevel: string;
      board?: string;
      chapter?: string;
      topic?: string;
      difficulty?: string;
      marks?: number;
      negativeMarks?: number;
      collectionTag?: string;
      prompt: string;
      diagramUrl?: string;
      equationLatex?: string;
      options?: string[];
      matchPairs?: MatchPair[] | string;
      correctAnswer?: string | number;
      explanation?: string;
      rubric?: string;
      source?: 'manual' | 'csv_import' | 'ai_generated';
      status?: 'approved' | 'draft' | 'archived';
    },
    authorUid: string
  ) {
    const qType = normalizeQuestionType(input.questionType);
    const prompt = String(input.prompt || '').trim();
    if (!prompt) throw new Error('Question prompt is required.');

    let options = Array.isArray(input.options) ? input.options.map((o) => String(o).trim()).filter(Boolean) : [];
    if (qType === 'true_false' && options.length === 0) {
      options = ['True', 'False'];
    }
    const matchPairs: MatchPair[] = Array.isArray(input.matchPairs)
      ? input.matchPairs
          .map((p) => ({ left: String(p.left || '').trim(), right: String(p.right || '').trim() }))
          .filter((p) => p.left && p.right)
      : typeof input.matchPairs === 'string'
      ? parseMatchPairsString(input.matchPairs)
      : [];

    const marks = Math.max(0.5, Math.min(100, Number(input.marks || 1)));
    const negativeMarks = Math.max(0, Math.min(50, Number(input.negativeMarks || 0)));
    const questionId = this.generateId('qb');
    const now = this.nowIso();

    await this.db
      .prepare(
        `INSERT INTO question_bank (
          question_id, question_type, subject, class_level, board, chapter, topic, difficulty,
          marks, negative_marks, collection_tag, prompt, diagram_url, equation_latex,
          options_json, match_pairs_json, correct_answer, explanation, rubric,
          source, status, author_uid, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        questionId,
        qType,
        String(input.subject || 'Science').trim().slice(0, 80),
        String(input.classLevel || 'Class 12').trim().slice(0, 40),
        String(input.board || 'All').trim().slice(0, 40),
        String(input.chapter || '').trim().slice(0, 140),
        String(input.topic || input.subject || 'General').trim().slice(0, 120),
        normalizeDifficulty(input.difficulty),
        marks,
        negativeMarks,
        String(input.collectionTag || '').trim().slice(0, 80),
        prompt.slice(0, 4000),
        String(input.diagramUrl || '').trim().slice(0, 500),
        String(input.equationLatex || '').trim().slice(0, 600),
        JSON.stringify(options),
        JSON.stringify(matchPairs),
        input.correctAnswer !== undefined && input.correctAnswer !== null ? String(input.correctAnswer).trim().slice(0, 1000) : '',
        String(input.explanation || '').trim().slice(0, 2000),
        String(input.rubric || '').trim().slice(0, 1500),
        input.source || 'manual',
        input.status === 'draft' || input.status === 'archived' ? input.status : 'approved',
        authorUid,
        now,
        now
      )
      .run();

    const row = (await this.db.prepare('SELECT * FROM question_bank WHERE question_id = ?').bind(questionId).first<Record<string, unknown>>())!;
    return this.mapQuestionBankRow(row, true);
  }

  async importQuestionBankBulk(rawTextOrItems: string | Array<Record<string, unknown>>, authorUid: string) {
    let parsedQuestions: Array<Record<string, unknown>> = [];
    let errors: string[] = [];

    if (typeof rawTextOrItems === 'string') {
      const res = parseQuestionCsvOrTsv(rawTextOrItems);
      parsedQuestions = res.questions as unknown as Array<Record<string, unknown>>;
      errors = res.errors;
    } else if (Array.isArray(rawTextOrItems)) {
      parsedQuestions = rawTextOrItems;
    }

    const created: Array<ReturnType<EriD1Store['mapQuestionBankRow']>> = [];
    for (let i = 0; i < parsedQuestions.length; i += 1) {
      const item = parsedQuestions[i];
      try {
        const saved = await this.createQuestionBankItem(
          {
            questionType: String(item.questionType || item.type || 'mcq'),
            subject: String(item.subject || 'Science'),
            classLevel: String(item.classLevel || 'Class 12'),
            board: String(item.board || 'All'),
            chapter: String(item.chapter || ''),
            topic: String(item.topic || item.subject || 'General'),
            difficulty: String(item.difficulty || 'Medium'),
            marks: Number(item.marks || 1),
            negativeMarks: Number(item.negativeMarks || 0),
            collectionTag: String(item.collectionTag || ''),
            prompt: String(item.prompt || ''),
            diagramUrl: String(item.diagramUrl || ''),
            equationLatex: String(item.equationLatex || ''),
            options: Array.isArray(item.options) ? (item.options as string[]) : undefined,
            matchPairs: item.matchPairs as MatchPair[] | string | undefined,
            correctAnswer:
              item.correctAnswer !== undefined
                ? String(item.correctAnswer)
                : item.correctIdx !== undefined
                ? String(item.correctIdx)
                : '',
            explanation: String(item.explanation || ''),
            rubric: String(item.rubric || ''),
            source: (item.source === 'ai_generated' ? 'ai_generated' : 'csv_import'),
            status: item.status === 'draft' ? 'draft' : 'approved',
          },
          authorUid
        );
        created.push(saved);
      } catch (err) {
        errors.push(`Item ${i + 1}: ${err instanceof Error ? err.message : 'Invalid question format'}`);
      }
    }

    return {
      importedCount: created.length,
      errors,
      questions: created,
    };
  }

  async updateQuestionBankItem(questionId: string, patch: Record<string, unknown>) {
    const existing = await this.db
      .prepare('SELECT * FROM question_bank WHERE question_id = ?')
      .bind(questionId)
      .first<Record<string, unknown>>();
    if (!existing) return null;

    const nextType = patch.questionType !== undefined ? normalizeQuestionType(String(patch.questionType)) : String(existing.question_type);
    const nextSubject = patch.subject !== undefined ? String(patch.subject).trim() : String(existing.subject);
    const nextClass = patch.classLevel !== undefined ? String(patch.classLevel).trim() : String(existing.class_level);
    const nextBoard = patch.board !== undefined ? String(patch.board).trim() : String(existing.board);
    const nextChapter = patch.chapter !== undefined ? String(patch.chapter).trim() : String(existing.chapter);
    const nextTopic = patch.topic !== undefined ? String(patch.topic).trim() : String(existing.topic);
    const nextDifficulty = patch.difficulty !== undefined ? normalizeDifficulty(String(patch.difficulty)) : String(existing.difficulty);
    const nextMarks = patch.marks !== undefined ? Math.max(0.5, Number(patch.marks) || 1) : Number(existing.marks);
    const nextNeg = patch.negativeMarks !== undefined ? Math.max(0, Number(patch.negativeMarks) || 0) : Number(existing.negative_marks);
    const nextTag = patch.collectionTag !== undefined ? String(patch.collectionTag).trim() : String(existing.collection_tag);
    const nextPrompt = patch.prompt !== undefined ? String(patch.prompt).trim() : String(existing.prompt);
    const nextDiagram = patch.diagramUrl !== undefined ? String(patch.diagramUrl).trim() : String(existing.diagram_url);
    const nextLatex = patch.equationLatex !== undefined ? String(patch.equationLatex).trim() : String(existing.equation_latex);
    const nextOptionsJson =
      patch.options !== undefined && Array.isArray(patch.options)
        ? JSON.stringify(patch.options.map((o) => String(o).trim()).filter(Boolean))
        : String(existing.options_json);
    const nextMatchPairsJson =
      patch.matchPairs !== undefined
        ? JSON.stringify(
            Array.isArray(patch.matchPairs)
              ? patch.matchPairs
              : typeof patch.matchPairs === 'string'
              ? parseMatchPairsString(patch.matchPairs)
              : []
          )
        : String(existing.match_pairs_json);
    const nextAnswer = patch.correctAnswer !== undefined ? String(patch.correctAnswer).trim() : String(existing.correct_answer);
    const nextExplanation = patch.explanation !== undefined ? String(patch.explanation).trim() : String(existing.explanation);
    const nextRubric = patch.rubric !== undefined ? String(patch.rubric).trim() : String(existing.rubric);
    const nextStatus =
      patch.status === 'draft' || patch.status === 'archived' || patch.status === 'approved'
        ? patch.status
        : String(existing.status);
    const now = this.nowIso();

    await this.db
      .prepare(
        `UPDATE question_bank
         SET question_type = ?, subject = ?, class_level = ?, board = ?, chapter = ?, topic = ?,
             difficulty = ?, marks = ?, negative_marks = ?, collection_tag = ?, prompt = ?,
             diagram_url = ?, equation_latex = ?, options_json = ?, match_pairs_json = ?,
             correct_answer = ?, explanation = ?, rubric = ?, status = ?, updated_at = ?
         WHERE question_id = ?`
      )
      .bind(
        nextType,
        nextSubject,
        nextClass,
        nextBoard,
        nextChapter,
        nextTopic,
        nextDifficulty,
        nextMarks,
        nextNeg,
        nextTag,
        nextPrompt,
        nextDiagram,
        nextLatex,
        nextOptionsJson,
        nextMatchPairsJson,
        nextAnswer,
        nextExplanation,
        nextRubric,
        nextStatus,
        now,
        questionId
      )
      .run();

    const updated = (await this.db.prepare('SELECT * FROM question_bank WHERE question_id = ?').bind(questionId).first<Record<string, unknown>>())!;
    return this.mapQuestionBankRow(updated, true);
  }

  async deleteQuestionBankItem(questionId: string) {
    const res = await this.db.prepare('DELETE FROM question_bank WHERE question_id = ?').bind(questionId).run();
    return Number(res.meta?.changes || 0) > 0;
  }

  private mapExamRow(r: Record<string, unknown>) {
    let questionIds: string[] = [];
    try {
      questionIds = JSON.parse(String(r.question_ids_json || '[]')) as string[];
    } catch {
      questionIds = [];
    }
    return {
      examId: String(r.exam_id),
      title: String(r.title),
      mode: (r.mode === 'live_test' ? 'live_test' : 'practice') as 'live_test' | 'practice',
      branchId: String(r.branch_id || 'all') as ServerBranchId | 'all',
      classLevel: String(r.class_level || 'Class 12'),
      board: String(r.board || 'All'),
      batchId: String(r.batch_id || 'all'),
      subject: String(r.subject || 'Science'),
      durationMinutes: Number(r.duration_minutes || 30),
      totalMarks: Number(r.total_marks || 0),
      negativeMarking: Boolean(r.negative_marking),
      randomizeQuestions: Boolean(r.randomize_questions),
      questionIds,
      questionCount: questionIds.length,
      publishStatus: (r.publish_status === 'draft' ? 'draft' : 'published') as 'published' | 'draft',
      startsAt: r.starts_at ? String(r.starts_at) : null,
      endsAt: r.ends_at ? String(r.ends_at) : null,
      showAnswersAfterClose: Boolean(r.show_answers_after_close),
      createdByUid: String(r.created_by_uid || 'system_seed'),
      archived: Boolean(r.archived),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  async listExams(ctx: {
    role: ServerRole;
    branchId: ServerBranchId;
    branchScope: ServerBranchScope;
    mode?: string;
    subject?: string;
  }) {
    const isStaff =
      ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.role === 'branch_manager' || ctx.role === 'teacher';
    const scope = ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.branchScope === 'all' ? 'all' : ctx.branchId;

    const conds = ['COALESCE(archived, 0) = 0'];
    const args: string[] = [];
    if (!isStaff) {
      conds.push("publish_status = 'published'");
    }
    if (scope !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(scope);
    }
    if (ctx.mode && ctx.mode !== 'all') {
      conds.push('mode = ?');
      args.push(ctx.mode === 'live_test' ? 'live_test' : 'practice');
    }
    if (ctx.subject && ctx.subject.toLowerCase() !== 'all') {
      conds.push('LOWER(subject) LIKE ?');
      args.push(`%${ctx.subject.trim().toLowerCase()}%`);
    }
    const stmt = this.db.prepare(`SELECT * FROM exams WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`);
    const rows = (
      args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()
    ).results;
    return rows.map((r) => this.mapExamRow(r));
  }

  async createExam(
    input: {
      title: string;
      mode?: 'live_test' | 'practice';
      branchId?: string;
      classLevel?: string;
      board?: string;
      batchId?: string;
      subject?: string;
      durationMinutes?: number;
      totalMarks?: number;
      negativeMarking?: boolean;
      randomizeQuestions?: boolean;
      questionIds: string[];
      publishStatus?: 'published' | 'draft';
      startsAt?: string | null;
      endsAt?: string | null;
      showAnswersAfterClose?: boolean;
    },
    createdByUid: string
  ) {
    const title = String(input.title || '').trim();
    if (!title) throw new Error('Exam title is required.');
    const questionIds = Array.isArray(input.questionIds)
      ? Array.from(new Set(input.questionIds.map((id) => String(id).trim()).filter(Boolean)))
      : [];
    if (questionIds.length === 0) throw new Error('Select at least one question for the exam.');

    const selectedQuestions = await this.getQuestionBankByIds(questionIds, true);
    if (selectedQuestions.length === 0) throw new Error('None of the selected question IDs exist in Question Bank.');

    const computedTotal = selectedQuestions.reduce((acc, q) => acc + Number(q.marks || 1), 0);
    const totalMarks = input.totalMarks && Number(input.totalMarks) > 0 ? Number(input.totalMarks) : computedTotal;
    const branchId =
      input.branchId && input.branchId !== 'all'
        ? input.branchId === 'allalpatti' || input.branchId === 'online-global' || input.branchId === 'sobhan'
          ? input.branchId
          : 'all'
        : 'all';

    const examId = this.generateId('exam');
    const now = this.nowIso();

    await this.db
      .prepare(
        `INSERT INTO exams (
          exam_id, title, mode, branch_id, class_level, board, batch_id, subject,
          duration_minutes, total_marks, negative_marking, randomize_questions, question_ids_json,
          publish_status, starts_at, ends_at, show_answers_after_close, created_by_uid, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(
        examId,
        title.slice(0, 180),
        input.mode === 'live_test' ? 'live_test' : 'practice',
        branchId,
        String(input.classLevel || 'Class 12').slice(0, 40),
        String(input.board || 'All').slice(0, 40),
        String(input.batchId || 'all').slice(0, 64),
        String(input.subject || 'Science').slice(0, 80),
        Math.max(1, Math.min(300, Math.round(Number(input.durationMinutes || 30)))),
        totalMarks,
        input.negativeMarking ? 1 : 0,
        input.randomizeQuestions ? 1 : 0,
        JSON.stringify(selectedQuestions.map((q) => q.questionId)),
        input.publishStatus === 'draft' ? 'draft' : 'published',
        input.startsAt ? String(input.startsAt) : null,
        input.endsAt ? String(input.endsAt) : null,
        input.showAnswersAfterClose === false ? 0 : 1,
        createdByUid,
        now,
        now
      )
      .run();

    const row = (await this.db.prepare('SELECT * FROM exams WHERE exam_id = ?').bind(examId).first<Record<string, unknown>>())!;
    return this.mapExamRow(row);
  }

  async updateExam(examId: string, patch: Record<string, unknown>) {
    const existing = await this.db.prepare('SELECT * FROM exams WHERE exam_id = ?').bind(examId).first<Record<string, unknown>>();
    if (!existing) return null;

    const questionIds = Array.isArray(patch.questionIds)
      ? Array.from(new Set(patch.questionIds.map((id) => String(id).trim()).filter(Boolean)))
      : (JSON.parse(String(existing.question_ids_json || '[]')) as string[]);
    const qs = await this.getQuestionBankByIds(questionIds, true);
    const totalMarks =
      patch.totalMarks !== undefined && Number(patch.totalMarks) > 0
        ? Number(patch.totalMarks)
        : qs.length > 0
        ? qs.reduce((acc, q) => acc + q.marks, 0)
        : Number(existing.total_marks || 0);

    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE exams
         SET title = COALESCE(?, title),
             mode = COALESCE(?, mode),
             branch_id = COALESCE(?, branch_id),
             class_level = COALESCE(?, class_level),
             board = COALESCE(?, board),
             batch_id = COALESCE(?, batch_id),
             subject = COALESCE(?, subject),
             duration_minutes = COALESCE(?, duration_minutes),
             total_marks = ?,
             negative_marking = COALESCE(?, negative_marking),
             randomize_questions = COALESCE(?, randomize_questions),
             question_ids_json = ?,
             publish_status = COALESCE(?, publish_status),
             starts_at = ?,
             ends_at = ?,
             show_answers_after_close = COALESCE(?, show_answers_after_close),
             archived = COALESCE(?, archived),
             updated_at = ?
         WHERE exam_id = ?`
      )
      .bind(
        patch.title !== undefined ? String(patch.title).trim().slice(0, 180) : null,
        patch.mode === 'live_test' ? 'live_test' : patch.mode === 'practice' ? 'practice' : null,
        patch.branchId !== undefined ? String(patch.branchId) : null,
        patch.classLevel !== undefined ? String(patch.classLevel) : null,
        patch.board !== undefined ? String(patch.board) : null,
        patch.batchId !== undefined ? String(patch.batchId) : null,
        patch.subject !== undefined ? String(patch.subject) : null,
        patch.durationMinutes !== undefined ? Math.max(1, Math.round(Number(patch.durationMinutes) || 30)) : null,
        totalMarks,
        patch.negativeMarking !== undefined ? (patch.negativeMarking ? 1 : 0) : null,
        patch.randomizeQuestions !== undefined ? (patch.randomizeQuestions ? 1 : 0) : null,
        JSON.stringify(questionIds),
        patch.publishStatus === 'draft' ? 'draft' : patch.publishStatus === 'published' ? 'published' : null,
        patch.startsAt === undefined ? (existing.starts_at ? String(existing.starts_at) : null) : patch.startsAt ? String(patch.startsAt) : null,
        patch.endsAt === undefined ? (existing.ends_at ? String(existing.ends_at) : null) : patch.endsAt ? String(patch.endsAt) : null,
        patch.showAnswersAfterClose !== undefined ? (patch.showAnswersAfterClose ? 1 : 0) : null,
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : null,
        now,
        examId
      )
      .run();

    const row = (await this.db.prepare('SELECT * FROM exams WHERE exam_id = ?').bind(examId).first<Record<string, unknown>>())!;
    return this.mapExamRow(row);
  }

  async deleteExam(examId: string) {
    const res = await this.db.prepare('DELETE FROM exams WHERE exam_id = ?').bind(examId).run();
    return Number(res.meta?.changes || 0) > 0;
  }

  private mapExamAttemptRow(r: Record<string, unknown>, examTitle?: string, examSubject?: string) {
    let questionOrder: string[] = [];
    let answers: Record<string, unknown> = {};
    let markedReview: string[] = [];
    let topicBreakdown: Array<Record<string, unknown>> = [];
    try {
      questionOrder = JSON.parse(String(r.question_order_json || '[]')) as string[];
    } catch {
      questionOrder = [];
    }
    try {
      answers = JSON.parse(String(r.answers_json || '{}')) as Record<string, unknown>;
    } catch {
      answers = {};
    }
    try {
      markedReview = JSON.parse(String(r.marked_review_json || '[]')) as string[];
    } catch {
      markedReview = [];
    }
    try {
      topicBreakdown = JSON.parse(String(r.topic_breakdown_json || '[]')) as Array<Record<string, unknown>>;
    } catch {
      topicBreakdown = [];
    }
    return {
      attemptId: String(r.attempt_id),
      examId: String(r.exam_id),
      ...(examTitle || r.exam_title ? { examTitle: String(examTitle || r.exam_title) } : {}),
      ...(examSubject || r.exam_subject ? { examSubject: String(examSubject || r.exam_subject) } : {}),
      studentUid: String(r.student_uid),
      studentId: r.student_id ? String(r.student_id) : null,
      studentName: String(r.student_name || 'Scholar'),
      branchId: String(r.branch_id || 'sobhan') as ServerBranchId,
      mode: (r.mode === 'live_test' ? 'live_test' : 'practice') as 'live_test' | 'practice',
      status: (String(r.status || 'in_progress') as 'in_progress' | 'submitted' | 'auto_submitted'),
      questionOrder,
      answers,
      markedReview,
      autoScore: Number(r.auto_score || 0),
      manualScore: Number(r.manual_score || 0),
      totalScore: Number(r.total_score || 0),
      maxScore: Number(r.max_score || 0),
      topicBreakdown,
      integrityCount: Number(r.integrity_count || 0),
      evaluationStatus: (String(r.evaluation_status || 'auto_graded') as 'auto_graded' | 'pending_review' | 'graded'),
      deadlineAt: r.deadline_at ? Number(r.deadline_at) : null,
      startedAt: String(r.started_at || ''),
      submittedAt: r.submitted_at ? String(r.submitted_at) : null,
      gradedByUid: r.graded_by_uid ? String(r.graded_by_uid) : null,
      gradedAt: r.graded_at ? String(r.graded_at) : null,
    };
  }

  async startExamAttempt(
    examId: string,
    userCtx: { uid: string; studentId?: string | null; displayName: string; role: ServerRole; branchId: ServerBranchId }
  ) {
    const examRow = await this.db
      .prepare('SELECT * FROM exams WHERE exam_id = ? AND COALESCE(archived, 0) = 0')
      .bind(examId)
      .first<Record<string, unknown>>();
    if (!examRow) {
      throw Object.assign(new Error('Exam not found.'), { statusCode: 404 });
    }
    const exam = this.mapExamRow(examRow);
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    if (!isStaff) {
      if (exam.publishStatus !== 'published') {
        throw Object.assign(new Error('This exam is currently in draft mode.'), { statusCode: 403 });
      }
      if (exam.branchId !== 'all' && exam.branchId !== userCtx.branchId) {
        throw Object.assign(new Error('This exam is not assigned to your branch.'), { statusCode: 403 });
      }
      const nowMs = Date.now();
      if (exam.mode === 'live_test' && exam.startsAt && nowMs < Date.parse(exam.startsAt)) {
        throw Object.assign(new Error(`Live test starts at ${exam.startsAt}.`), { statusCode: 403 });
      }
      if (exam.mode === 'live_test' && exam.endsAt && nowMs > Date.parse(exam.endsAt)) {
        throw Object.assign(new Error('The live test window has closed.'), { statusCode: 403 });
      }
    }

    const inProgress = await this.db
      .prepare("SELECT * FROM exam_attempts WHERE exam_id = ? AND student_uid = ? AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1")
      .bind(examId, userCtx.uid)
      .first<Record<string, unknown>>();

    if (inProgress) {
      const attempt = this.mapExamAttemptRow(inProgress, exam.title, exam.subject);
      const questions = await this.getQuestionBankByIds(attempt.questionOrder, false);
      return {
        attempt,
        exam,
        questions,
        answerKeyHidden: exam.mode === 'live_test',
      };
    }

    if (exam.mode === 'live_test' && !isStaff) {
      const priorSubmitted = await this.db
        .prepare("SELECT attempt_id FROM exam_attempts WHERE exam_id = ? AND student_uid = ? AND status != 'in_progress' LIMIT 1")
        .bind(examId, userCtx.uid)
        .first<{ attempt_id: string }>();
      if (priorSubmitted) {
        throw Object.assign(new Error('You have already submitted this Live Test.'), { statusCode: 409 });
      }
    }

    const orderedIds = exam.randomizeQuestions ? shuffleQuestionIds(exam.questionIds) : [...exam.questionIds];
    const questionsFull = await this.getQuestionBankByIds(orderedIds, true);
    const maxScore = questionsFull.reduce((acc, q) => acc + Number(q.marks || 1), 0);
    const attemptId = this.generateId('attp');
    const now = this.nowIso();
    const deadlineAt = Date.now() + exam.durationMinutes * 60 * 1000;

    await this.db
      .prepare(
        `INSERT INTO exam_attempts (
          attempt_id, exam_id, student_uid, student_id, student_name, branch_id, mode, status,
          question_order_json, answers_json, marked_review_json, auto_score, manual_score,
          total_score, max_score, topic_breakdown_json, integrity_count, evaluation_status,
          deadline_at, started_at, manual_grades_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'in_progress', ?, '{}', '[]', 0, 0, 0, ?, '[]', 0, 'auto_graded', ?, ?, '{}')`
      )
      .bind(
        attemptId,
        exam.examId,
        userCtx.uid,
        userCtx.studentId || null,
        userCtx.displayName || 'Scholar',
        userCtx.branchId,
        exam.mode,
        JSON.stringify(orderedIds),
        maxScore,
        deadlineAt,
        now
      )
      .run();

    const createdRow = (await this.db
      .prepare('SELECT * FROM exam_attempts WHERE attempt_id = ?')
      .bind(attemptId)
      .first<Record<string, unknown>>())!;
    return {
      attempt: this.mapExamAttemptRow(createdRow, exam.title, exam.subject),
      exam,
      questions: await this.getQuestionBankByIds(orderedIds, false),
      answerKeyHidden: exam.mode === 'live_test',
    };
  }

  async checkPracticeQuestion(
    attemptId: string,
    userCtx: { uid: string; role: ServerRole },
    questionId: string,
    answer: unknown
  ) {
    const attemptRow = await this.db
      .prepare('SELECT * FROM exam_attempts WHERE attempt_id = ?')
      .bind(attemptId)
      .first<Record<string, unknown>>();
    if (!attemptRow) {
      throw Object.assign(new Error('Exam attempt not found.'), { statusCode: 404 });
    }
    const isStaff = userCtx.role === 'super_admin' || userCtx.role === 'admin' || userCtx.role === 'teacher';
    if (!isStaff && String(attemptRow.student_uid) !== userCtx.uid) {
      throw Object.assign(new Error('Access denied to this exam attempt.'), { statusCode: 403 });
    }
    if (String(attemptRow.mode) === 'live_test') {
      throw Object.assign(new Error('Instant Answer Check is disabled during Live Test mode.'), { statusCode: 403 });
    }

    const qRow = await this.db
      .prepare('SELECT * FROM question_bank WHERE question_id = ?')
      .bind(questionId)
      .first<Record<string, unknown>>();
    if (!qRow) {
      throw Object.assign(new Error('Question not found.'), { statusCode: 404 });
    }
    const q = this.mapQuestionBankRow(qRow, true);
    const gradingRow: GradingQuestionRow = {
      questionId: q.questionId,
      questionType: q.questionType,
      subject: q.subject,
      topic: q.topic,
      marks: q.marks,
      negativeMarks: q.negativeMarks,
      options: q.options,
      matchPairs: q.matchPairs,
      correctAnswer: q.correctAnswer || '',
      explanation: q.explanation || '',
      rubric: q.rubric || '',
    };
    const outcome = gradeQuestionAnswer(gradingRow, answer, false);

    let curAnswers: Record<string, unknown> = {};
    try {
      curAnswers = JSON.parse(String(attemptRow.answers_json || '{}')) as Record<string, unknown>;
    } catch {
      curAnswers = {};
    }
    curAnswers[questionId] = answer;
    await this.db
      .prepare('UPDATE exam_attempts SET answers_json = ? WHERE attempt_id = ?')
      .bind(JSON.stringify(curAnswers), attemptId)
      .run();

    return {
      questionId: q.questionId,
      answered: outcome.answered,
      requiresManual: outcome.requiresManual,
      isCorrect: outcome.isCorrect,
      marksEarned: outcome.marksEarned,
      maxMarks: outcome.maxMarks,
      correctAnswer: q.correctAnswer || '',
      explanation: q.explanation || '',
    };
  }

  private isAnswerKeyHiddenForStudent(exam: ReturnType<EriD1Store['mapExamRow']>): boolean {
    if (exam.mode !== 'live_test') return false;
    if (!exam.showAnswersAfterClose) return true;
    if (exam.endsAt && Date.parse(exam.endsAt) > Date.now()) return true;
    return false;
  }

  async submitExamAttempt(
    attemptId: string,
    userCtx: { uid: string; role: ServerRole },
    payload: {
      answers?: Record<string, unknown>;
      markedReview?: string[];
      integrityCount?: number;
      autoSubmitted?: boolean;
    }
  ) {
    const attemptRow = await this.db
      .prepare('SELECT * FROM exam_attempts WHERE attempt_id = ?')
      .bind(attemptId)
      .first<Record<string, unknown>>();
    if (!attemptRow) {
      throw Object.assign(new Error('Exam attempt not found.'), { statusCode: 404 });
    }
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    if (!isStaff && String(attemptRow.student_uid) !== userCtx.uid) {
      throw Object.assign(new Error('Unauthorized attempt submission.'), { statusCode: 403 });
    }

    const examRow = await this.db
      .prepare('SELECT * FROM exams WHERE exam_id = ?')
      .bind(String(attemptRow.exam_id))
      .first<Record<string, unknown>>();
    if (!examRow) {
      throw Object.assign(new Error('Parent exam not found.'), { statusCode: 404 });
    }
    const exam = this.mapExamRow(examRow);
    const hideKey = !isStaff && this.isAnswerKeyHiddenForStudent(exam);

    const questionOrder = JSON.parse(String(attemptRow.question_order_json || '[]')) as string[];
    const questionsFull = await this.getQuestionBankByIds(questionOrder, true);
    const submittedAnswers =
      payload.answers && typeof payload.answers === 'object'
        ? payload.answers
        : (JSON.parse(String(attemptRow.answers_json || '{}')) as Record<string, unknown>);
    const markedReview = Array.isArray(payload.markedReview)
      ? payload.markedReview.map(String)
      : (JSON.parse(String(attemptRow.marked_review_json || '[]')) as string[]);

    const outcomes: QuestionGradeOutcome[] = questionsFull.map((q) =>
      gradeQuestionAnswer(
        {
          questionId: q.questionId,
          questionType: q.questionType,
          subject: q.subject,
          topic: q.topic,
          marks: q.marks,
          negativeMarks: q.negativeMarks,
          options: q.options,
          matchPairs: q.matchPairs,
          correctAnswer: q.correctAnswer || '',
          explanation: q.explanation || '',
          rubric: q.rubric || '',
        },
        submittedAnswers[q.questionId],
        exam.negativeMarking
      )
    );

    const autoScore =
      Math.round(
        outcomes.filter((o) => !o.requiresManual).reduce((acc, o) => acc + o.marksEarned, 0) * 100
      ) / 100;
    const manualScore = Number(attemptRow.manual_score || 0);
    const totalScore = Math.round((autoScore + manualScore) * 100) / 100;
    const maxScore = Math.round(outcomes.reduce((acc, o) => acc + o.maxMarks, 0) * 100) / 100;
    const hasManual = outcomes.some((o) => o.requiresManual);
    const topicBreakdown = buildTopicBreakdown(outcomes);
    const evaluationStatus =
      String(attemptRow.evaluation_status) === 'graded'
        ? 'graded'
        : hasManual
        ? 'pending_review'
        : 'auto_graded';
    const nextStatus =
      String(attemptRow.status) !== 'in_progress'
        ? String(attemptRow.status)
        : payload.autoSubmitted || (attemptRow.deadline_at && Date.now() > Number(attemptRow.deadline_at))
        ? 'auto_submitted'
        : 'submitted';
    const now = this.nowIso();

    if (String(attemptRow.status) === 'in_progress') {
      await this.db
        .prepare(
          `UPDATE exam_attempts
           SET status = ?, answers_json = ?, marked_review_json = ?, auto_score = ?,
               total_score = ?, max_score = ?, topic_breakdown_json = ?, integrity_count = ?,
               evaluation_status = ?, submitted_at = ?
           WHERE attempt_id = ?`
        )
        .bind(
          nextStatus,
          JSON.stringify(submittedAnswers),
          JSON.stringify(markedReview),
          autoScore,
          totalScore,
          maxScore,
          JSON.stringify(topicBreakdown),
          Math.max(0, Number(payload.integrityCount || attemptRow.integrity_count || 0)),
          evaluationStatus,
          now,
          attemptId
        )
        .run();
    }

    const updatedRow = (await this.db
      .prepare('SELECT * FROM exam_attempts WHERE attempt_id = ?')
      .bind(attemptId)
      .first<Record<string, unknown>>())!;
    const attempt = this.mapExamAttemptRow(updatedRow, exam.title, exam.subject);

    return {
      attempt,
      exam,
      answerKeyHidden: hideKey,
      questionResults: questionsFull.map((q, idx) => {
        const out = outcomes[idx];
        return {
          questionId: q.questionId,
          questionType: q.questionType,
          topic: q.topic,
          prompt: q.prompt,
          options: q.options,
          matchPairs: q.matchPairs,
          submittedAnswer: submittedAnswers[q.questionId] ?? null,
          requiresManual: out.requiresManual,
          isCorrect: hideKey ? null : out.isCorrect,
          marksEarned: out.marksEarned,
          maxMarks: out.maxMarks,
          ...(hideKey
            ? {}
            : {
                correctAnswer: q.correctAnswer || '',
                explanation: q.explanation || '',
                rubric: q.rubric || '',
              }),
        };
      }),
    };
  }

  async listExamAttempts(
    userCtx: { uid: string; role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: { examId?: string; studentUid?: string; evaluationStatus?: string }
  ) {
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    const conds: string[] = [];
    const args: string[] = [];

    if (!isStaff) {
      conds.push('a.student_uid = ?');
      args.push(userCtx.uid);
    } else {
      const scope =
        userCtx.role === 'super_admin' || userCtx.role === 'admin' || userCtx.branchScope === 'all'
          ? 'all'
          : userCtx.branchId;
      if (scope !== 'all') {
        conds.push('a.branch_id = ?');
        args.push(scope);
      }
      if (filters?.studentUid) {
        conds.push('a.student_uid = ?');
        args.push(filters.studentUid);
      }
    }

    if (filters?.examId) {
      conds.push('a.exam_id = ?');
      args.push(filters.examId);
    }
    if (filters?.evaluationStatus && filters.evaluationStatus !== 'all') {
      conds.push('a.evaluation_status = ?');
      args.push(filters.evaluationStatus);
    }

    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT a.*, e.title AS exam_title, e.subject AS exam_subject
       FROM exam_attempts a
       LEFT JOIN exams e ON e.exam_id = a.exam_id
       ${whereClause}
       ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 250`
    );
    const rows = (
      args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>()
    ).results;
    return rows.map((r) => this.mapExamAttemptRow(r));
  }

  async getAttemptReviewDetails(
    attemptId: string,
    userCtx: { uid: string; role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope }
  ) {
    const row = await this.db
      .prepare(
        `SELECT a.*, e.title AS exam_title, e.subject AS exam_subject
         FROM exam_attempts a
         LEFT JOIN exams e ON e.exam_id = a.exam_id
         WHERE a.attempt_id = ?`
      )
      .bind(attemptId)
      .first<Record<string, unknown>>();
    if (!row) return null;

    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    if (!isStaff && String(row.student_uid) !== userCtx.uid) {
      throw Object.assign(new Error('Access denied to exam attempt review.'), { statusCode: 403 });
    }
    if (
      isStaff &&
      userCtx.role !== 'super_admin' &&
      userCtx.role !== 'admin' &&
      userCtx.branchScope !== 'all' &&
      String(row.branch_id) !== userCtx.branchId
    ) {
      throw Object.assign(new Error('Cross-branch exam attempt access denied.'), { statusCode: 403 });
    }

    const examRow = await this.db
      .prepare('SELECT * FROM exams WHERE exam_id = ?')
      .bind(String(row.exam_id))
      .first<Record<string, unknown>>();
    const exam = examRow ? this.mapExamRow(examRow) : null;
    const hideKey = !isStaff && exam ? this.isAnswerKeyHiddenForStudent(exam) : false;

    const attempt = this.mapExamAttemptRow(row);
    const questions = await this.getQuestionBankByIds(attempt.questionOrder, !hideKey);
    let manualGrades: Record<string, { marks: number; feedback?: string }> = {};
    try {
      manualGrades = JSON.parse(String(row.manual_grades_json || '{}')) as Record<
        string,
        { marks: number; feedback?: string }
      >;
    } catch {
      manualGrades = {};
    }

    return {
      attempt,
      exam,
      questions,
      manualGrades,
      answerKeyHidden: hideKey,
    };
  }

  async gradeExamAttempt(
    attemptId: string,
    graderCtx: { uid: string; role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    grades: Record<string, { marks: number; feedback?: string }>
  ) {
    const row = await this.db
      .prepare('SELECT * FROM exam_attempts WHERE attempt_id = ?')
      .bind(attemptId)
      .first<Record<string, unknown>>();
    if (!row) {
      throw Object.assign(new Error('Exam attempt not found.'), { statusCode: 404 });
    }
    const scope =
      graderCtx.role === 'super_admin' || graderCtx.role === 'admin' || graderCtx.branchScope === 'all'
        ? 'all'
        : graderCtx.branchId;
    if (scope !== 'all' && String(row.branch_id) !== scope) {
      throw Object.assign(new Error('Cross-branch exam grading denied.'), { statusCode: 403 });
    }

    const examRow = await this.db
      .prepare('SELECT * FROM exams WHERE exam_id = ?')
      .bind(String(row.exam_id))
      .first<Record<string, unknown>>();
    const exam = examRow ? this.mapExamRow(examRow) : null;

    const attempt = this.mapExamAttemptRow(row, exam?.title, exam?.subject);
    const questions = await this.getQuestionBankByIds(attempt.questionOrder, true);
    let existingGrades: Record<string, { marks: number; feedback?: string }> = {};
    try {
      existingGrades = JSON.parse(String(row.manual_grades_json || '{}')) as Record<
        string,
        { marks: number; feedback?: string }
      >;
    } catch {
      existingGrades = {};
    }

    const mergedGrades: Record<string, { marks: number; feedback?: string }> = { ...existingGrades };
    for (const [qId, g] of Object.entries(grades || {})) {
      const q = questions.find((item) => item.questionId === qId);
      if (!q) continue;
      const clamped = Math.max(0, Math.min(q.marks, Number(g.marks || 0)));
      mergedGrades[qId] = {
        marks: Math.round(clamped * 100) / 100,
        feedback: g.feedback ? String(g.feedback).trim().slice(0, 600) : '',
      };
    }

    const outcomes: QuestionGradeOutcome[] = questions.map((q) => {
      const base = gradeQuestionAnswer(
        {
          questionId: q.questionId,
          questionType: q.questionType,
          subject: q.subject,
          topic: q.topic,
          marks: q.marks,
          negativeMarks: q.negativeMarks,
          options: q.options,
          matchPairs: q.matchPairs,
          correctAnswer: q.correctAnswer || '',
          explanation: q.explanation || '',
          rubric: q.rubric || '',
        },
        attempt.answers[q.questionId],
        Boolean(exam?.negativeMarking)
      );
      if (base.requiresManual && mergedGrades[q.questionId]) {
        const awarded = mergedGrades[q.questionId].marks;
        return {
          ...base,
          requiresManual: false,
          isCorrect: awarded >= q.marks * 0.5,
          marksEarned: awarded,
        };
      }
      return base;
    });

    const autoScore =
      Math.round(
        outcomes
          .filter((o) => !mergedGrades[o.questionId] && !o.requiresManual)
          .reduce((acc, o) => acc + o.marksEarned, 0) * 100
      ) / 100;
    const manualScore =
      Math.round(Object.values(mergedGrades).reduce((acc, g) => acc + Number(g.marks || 0), 0) * 100) / 100;
    const totalScore = Math.round((autoScore + manualScore) * 100) / 100;
    const topicBreakdown = buildTopicBreakdown(outcomes);
    const now = this.nowIso();

    await this.db
      .prepare(
        `UPDATE exam_attempts
         SET auto_score = ?, manual_score = ?, total_score = ?, topic_breakdown_json = ?,
             manual_grades_json = ?, evaluation_status = 'graded', graded_by_uid = ?, graded_at = ?
         WHERE attempt_id = ?`
      )
      .bind(
        autoScore,
        manualScore,
        totalScore,
        JSON.stringify(topicBreakdown),
        JSON.stringify(mergedGrades),
        graderCtx.uid,
        now,
        attemptId
      )
      .run();

    const updatedRow = (await this.db
      .prepare(
        `SELECT a.*, e.title AS exam_title, e.subject AS exam_subject
         FROM exam_attempts a LEFT JOIN exams e ON e.exam_id = a.exam_id WHERE a.attempt_id = ?`
      )
      .bind(attemptId)
      .first<Record<string, unknown>>())!;

    return {
      attempt: this.mapExamAttemptRow(updatedRow),
      manualGrades: mergedGrades,
    };
  }

  // =========================================================================
  // PHASE 5: LIVE CLASSES, MULTI-PAGE WHITEBOARD, TIMETABLE, LMS & ASSIGNMENTS
  // =========================================================================

  private mapLiveClassRow(r: Record<string, unknown>) {
    return {
      sessionId: String(r.session_id),
      title: String(r.title || ''),
      branchId: String(r.branch_id || 'sobhan') as ServerBranchId | 'all',
      batchId: String(r.batch_id || 'all'),
      classLevel: String(r.class_level || 'Class 12'),
      board: String(r.board || 'All'),
      subject: String(r.subject || 'Science'),
      teacherUid: r.teacher_uid ? String(r.teacher_uid) : null,
      teacherName: String(r.teacher_name || 'ERI Faculty'),
      scheduledAt: String(r.scheduled_at || ''),
      durationMinutes: Number(r.duration_minutes || 60),
      status: (String(r.status || 'scheduled') as 'scheduled' | 'live' | 'ended'),
      mode: (String(r.mode || 'livekit') as 'livekit' | 'external' | 'whiteboard_only'),
      meetingUrl: String(r.meeting_url || ''),
      roomName: String(r.room_name || ''),
      simulationId: r.simulation_id ? String(r.simulation_id) : null,
      published: Number(r.published ?? 1) === 1,
      startedAt: r.started_at ? String(r.started_at) : null,
      endedAt: r.ended_at ? String(r.ended_at) : null,
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  async listLiveClasses(
    ctx: { role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: { status?: string; subject?: string }
  ) {
    const isStaff =
      ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.role === 'branch_manager' || ctx.role === 'teacher';
    const conds: string[] = [];
    const args: string[] = [];
    if (!isStaff) {
      conds.push('published = 1');
    }
    const scope = ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.branchScope === 'all' ? 'all' : ctx.branchId;
    if (scope !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(scope);
    }
    if (filters?.status && filters.status.toLowerCase() !== 'all') {
      conds.push('status = ?');
      args.push(filters.status);
    }
    if (filters?.subject && filters.subject.toLowerCase() !== 'all') {
      conds.push('LOWER(subject) LIKE ?');
      args.push(`%${filters.subject.trim().toLowerCase()}%`);
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(
      `SELECT * FROM live_classes ${whereClause} ORDER BY CASE WHEN status = 'live' THEN 0 WHEN status = 'scheduled' THEN 1 ELSE 2 END, scheduled_at ASC`
    );
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapLiveClassRow(r));
  }

  async getLiveClassById(sessionId: string) {
    const row = await this.db
      .prepare('SELECT * FROM live_classes WHERE session_id = ?')
      .bind(sessionId)
      .first<Record<string, unknown>>();
    return row ? this.mapLiveClassRow(row) : null;
  }

  async createLiveClass(
    input: {
      title: string;
      branchId: ServerBranchId | 'all';
      batchId: string;
      classLevel: string;
      board: string;
      subject: string;
      teacherUid?: string | null;
      teacherName: string;
      scheduledAt: string;
      durationMinutes: number;
      status?: 'scheduled' | 'live' | 'ended';
      mode?: 'livekit' | 'external' | 'whiteboard_only';
      meetingUrl?: string;
      simulationId?: string | null;
      published?: boolean;
    },
    fallbackTeacherUid: string
  ) {
    const sessionId = this.generateId('lc');
    const now = this.nowIso();
    const status = input.status || 'scheduled';
    const slug = `${input.subject}-${input.classLevel}-${sessionId.slice(-6)}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-');
    const roomName = `eri-${slug}`;
    await this.db
      .prepare(
        `INSERT INTO live_classes (
          session_id, title, branch_id, batch_id, class_level, board, subject,
          teacher_uid, teacher_name, scheduled_at, duration_minutes, status, mode,
          meeting_url, room_name, simulation_id, published, started_at, ended_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        sessionId,
        input.title.trim().slice(0, 200),
        input.branchId,
        input.batchId.trim().slice(0, 80) || 'all',
        input.classLevel.trim().slice(0, 40) || 'Class 12',
        input.board.trim().slice(0, 40) || 'All',
        input.subject.trim().slice(0, 60) || 'Science',
        input.teacherUid ?? fallbackTeacherUid,
        input.teacherName.trim().slice(0, 100),
        input.scheduledAt || now,
        Math.max(10, Math.min(300, Math.round(Number(input.durationMinutes || 60)))),
        status,
        input.mode || 'livekit',
        String(input.meetingUrl || '').trim().slice(0, 500),
        roomName,
        input.simulationId ?? null,
        input.published === false ? 0 : 1,
        status === 'live' ? now : null,
        status === 'ended' ? now : null,
        now,
        now
      )
      .run();
    return (await this.getLiveClassById(sessionId))!;
  }

  async updateLiveClass(
    sessionId: string,
    patch: Partial<{
      title: string;
      branchId: ServerBranchId | 'all';
      batchId: string;
      classLevel: string;
      board: string;
      subject: string;
      scheduledAt: string;
      durationMinutes: number;
      status: 'scheduled' | 'live' | 'ended';
      mode: 'livekit' | 'external' | 'whiteboard_only';
      meetingUrl: string;
      simulationId: string | null;
      published: boolean;
    }>
  ) {
    const existing = await this.getLiveClassById(sessionId);
    if (!existing) return null;
    const now = this.nowIso();
    const nextStatus = patch.status || existing.status;
    const startedAt =
      nextStatus === 'live' && !existing.startedAt ? now : existing.startedAt;
    const endedAt =
      nextStatus === 'ended' ? existing.endedAt || now : nextStatus === 'live' ? null : existing.endedAt;

    await this.db
      .prepare(
        `UPDATE live_classes
         SET title = ?, branch_id = ?, batch_id = ?, class_level = ?, board = ?, subject = ?,
             scheduled_at = ?, duration_minutes = ?, status = ?, mode = ?, meeting_url = ?,
             simulation_id = ?, published = ?, started_at = ?, ended_at = ?, updated_at = ?
         WHERE session_id = ?`
      )
      .bind(
        patch.title !== undefined ? patch.title.trim().slice(0, 200) : existing.title,
        patch.branchId ?? existing.branchId,
        patch.batchId !== undefined ? patch.batchId.trim().slice(0, 80) : existing.batchId,
        patch.classLevel !== undefined ? patch.classLevel.trim().slice(0, 40) : existing.classLevel,
        patch.board !== undefined ? patch.board.trim().slice(0, 40) : existing.board,
        patch.subject !== undefined ? patch.subject.trim().slice(0, 60) : existing.subject,
        patch.scheduledAt ?? existing.scheduledAt,
        patch.durationMinutes !== undefined
          ? Math.max(10, Math.min(300, Math.round(Number(patch.durationMinutes))))
          : existing.durationMinutes,
        nextStatus,
        patch.mode ?? existing.mode,
        patch.meetingUrl !== undefined ? patch.meetingUrl.trim().slice(0, 500) : existing.meetingUrl,
        patch.simulationId !== undefined ? patch.simulationId : existing.simulationId,
        patch.published !== undefined ? (patch.published ? 1 : 0) : existing.published ? 1 : 0,
        startedAt,
        endedAt,
        now,
        sessionId
      )
      .run();
    return this.getLiveClassById(sessionId);
  }

  async deleteLiveClass(sessionId: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM live_classes WHERE session_id = ?').bind(sessionId).run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async getWhiteboard(sessionId: string) {
    const row = await this.db
      .prepare('SELECT * FROM live_whiteboards WHERE session_id = ?')
      .bind(sessionId)
      .first<Record<string, unknown>>();
    if (!row) {
      return {
        sessionId,
        pages: [{ pageId: 'page-1', title: 'Page 1', background: 'white' as const, strokes: [] }],
        currentPage: 0,
        snapshotDataUrl: null,
        updatedBy: null,
        updatedAt: this.nowIso(),
      };
    }
    let pages: Array<{ pageId: string; title: string; background: 'white' | 'graph' | 'lined' | 'black'; strokes: unknown[] }> = [];
    try {
      pages = JSON.parse(String(row.pages_json || '[]')) as typeof pages;
    } catch {
      pages = [];
    }
    if (pages.length === 0) {
      pages = [{ pageId: 'page-1', title: 'Page 1', background: 'white', strokes: [] }];
    }
    return {
      sessionId,
      pages,
      currentPage: Math.max(0, Math.min(pages.length - 1, Number(row.current_page || 0))),
      snapshotDataUrl: row.snapshot_data_url ? String(row.snapshot_data_url) : null,
      updatedBy: row.updated_by ? String(row.updated_by) : null,
      updatedAt: String(row.updated_at || this.nowIso()),
    };
  }

  async saveWhiteboard(
    sessionId: string,
    pages: Array<{ pageId: string; title: string; background: string; strokes: unknown[] }>,
    currentPage: number,
    snapshotDataUrl: string | null | undefined,
    updatedBy: string
  ) {
    const safePages = Array.isArray(pages) && pages.length > 0
      ? pages.slice(0, 40)
      : [{ pageId: 'page-1', title: 'Page 1', background: 'white', strokes: [] }];
    const clampedPage = Math.max(0, Math.min(safePages.length - 1, Math.round(Number(currentPage || 0))));
    const safeSnap =
      snapshotDataUrl && /^data:image\/(png|jpeg|webp);base64,/i.test(snapshotDataUrl) && snapshotDataUrl.length < 1_500_000
        ? snapshotDataUrl
        : null;
    const now = this.nowIso();
    await this.db
      .prepare(
        `INSERT INTO live_whiteboards (session_id, pages_json, current_page, snapshot_data_url, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           pages_json = excluded.pages_json,
           current_page = excluded.current_page,
           snapshot_data_url = COALESCE(excluded.snapshot_data_url, live_whiteboards.snapshot_data_url),
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .bind(sessionId, JSON.stringify(safePages), clampedPage, safeSnap, updatedBy, now)
      .run();
    return this.getWhiteboard(sessionId);
  }

  async listLiveMessages(sessionId: string) {
    const res = await this.db
      .prepare('SELECT * FROM live_class_messages WHERE session_id = ? ORDER BY created_at ASC LIMIT 200')
      .bind(sessionId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      msgId: String(r.msg_id),
      sessionId: String(r.session_id),
      senderUid: String(r.sender_uid),
      senderName: String(r.sender_name),
      senderRole: String(r.sender_role),
      messageType: (String(r.message_type || 'chat') as 'chat' | 'hand_raise' | 'system'),
      body: String(r.body || ''),
      createdAt: String(r.created_at || ''),
    }));
  }

  async postLiveMessage(
    sessionId: string,
    input: { senderUid: string; senderName: string; senderRole: string; messageType?: 'chat' | 'hand_raise' | 'system'; body: string }
  ) {
    const msgId = this.generateId('lcmsg');
    const now = this.nowIso();
    const mType = input.messageType || 'chat';
    await this.db
      .prepare(
        `INSERT INTO live_class_messages (msg_id, session_id, sender_uid, sender_name, sender_role, message_type, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(msgId, sessionId, input.senderUid, input.senderName.slice(0, 120), input.senderRole, mType, input.body.trim().slice(0, 1000), now)
      .run();
    return {
      msgId,
      sessionId,
      senderUid: input.senderUid,
      senderName: input.senderName,
      senderRole: input.senderRole,
      messageType: mType,
      body: input.body.trim().slice(0, 1000),
      createdAt: now,
    };
  }

  async listLiveAttendance(sessionId: string) {
    const res = await this.db
      .prepare('SELECT * FROM live_class_attendance WHERE session_id = ? ORDER BY joined_at ASC LIMIT 300')
      .bind(sessionId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      attendanceId: String(r.attendance_id),
      sessionId: String(r.session_id),
      userUid: String(r.user_uid),
      studentId: r.student_id ? String(r.student_id) : null,
      userName: String(r.user_name),
      role: String(r.role),
      joinedAt: String(r.joined_at),
      leftAt: r.left_at ? String(r.left_at) : null,
      status: String(r.status || 'Present'),
    }));
  }

  async recordLiveAttendance(
    sessionId: string,
    input: { userUid: string; studentId?: string | null; userName: string; role: string; status?: string }
  ) {
    const existing = await this.db
      .prepare('SELECT attendance_id, joined_at FROM live_class_attendance WHERE session_id = ? AND user_uid = ? LIMIT 1')
      .bind(sessionId, input.userUid)
      .first<{ attendance_id: string; joined_at: string }>();
    const now = this.nowIso();
    if (existing) {
      await this.db
        .prepare('UPDATE live_class_attendance SET status = ? WHERE attendance_id = ?')
        .bind(input.status || 'Present', existing.attendance_id)
        .run();
      return {
        attendanceId: existing.attendance_id,
        sessionId,
        userUid: input.userUid,
        studentId: input.studentId ?? null,
        userName: input.userName,
        role: input.role,
        joinedAt: existing.joined_at,
        leftAt: null,
        status: input.status || 'Present',
      };
    }
    const attendanceId = this.generateId('lcatt');
    await this.db
      .prepare(
        `INSERT INTO live_class_attendance (attendance_id, session_id, user_uid, student_id, user_name, role, joined_at, left_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .bind(attendanceId, sessionId, input.userUid, input.studentId ?? null, input.userName.slice(0, 120), input.role, now, input.status || 'Present')
      .run();
    return {
      attendanceId,
      sessionId,
      userUid: input.userUid,
      studentId: input.studentId ?? null,
      userName: input.userName,
      role: input.role,
      joinedAt: now,
      leftAt: null,
      status: input.status || 'Present',
    };
  }

  private mapTimetableRow(r: Record<string, unknown>) {
    return {
      slotId: String(r.slot_id),
      branchId: String(r.branch_id || 'sobhan') as ServerBranchId | 'all',
      batchId: String(r.batch_id || ''),
      classLevel: String(r.class_level || ''),
      subject: String(r.subject || ''),
      teacherUid: r.teacher_uid ? String(r.teacher_uid) : null,
      teacherName: String(r.teacher_name || ''),
      dayOfWeek: String(r.day_of_week || ''),
      startTimeIst: String(r.start_time_ist || ''),
      endTimeIst: String(r.end_time_ist || ''),
      roomOrLink: String(r.room_or_link || ''),
      active: Number(r.active ?? 1) === 1,
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  async listTimetableSlots(
    ctx: { role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: { branchId?: string; batchId?: string; classLevel?: string }
  ) {
    const conds = ['active = 1'];
    const args: string[] = [];
    const scope = ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.branchScope === 'all' ? 'all' : ctx.branchId;
    if (scope !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(scope);
    } else if (filters?.branchId && filters.branchId !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(filters.branchId);
    }
    if (filters?.batchId && filters.batchId !== 'all') {
      conds.push('batch_id = ?');
      args.push(filters.batchId);
    }
    if (filters?.classLevel && filters.classLevel.toLowerCase() !== 'all') {
      conds.push('LOWER(class_level) LIKE ?');
      args.push(`%${filters.classLevel.trim().toLowerCase()}%`);
    }
    const stmt = this.db.prepare(`SELECT * FROM timetable_slots WHERE ${conds.join(' AND ')} ORDER BY created_at ASC LIMIT 200`);
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapTimetableRow(r));
  }

  async getTimetableSlot(slotId: string) {
    const row = await this.db
      .prepare('SELECT * FROM timetable_slots WHERE slot_id = ?')
      .bind(slotId)
      .first<Record<string, unknown>>();
    return row ? this.mapTimetableRow(row) : null;
  }

  async checkTimetableSlotConflict(candidate: TimetableCandidate) {
    const res = await this.db
      .prepare('SELECT * FROM timetable_slots WHERE active = 1 LIMIT 500')
      .all<Record<string, unknown>>();
    const existing = (res.results || []).map((r) => this.mapTimetableRow(r));
    return findTimetableConflict(candidate, existing);
  }

  async createTimetableSlot(input: {
    branchId: ServerBranchId | 'all';
    batchId: string;
    classLevel: string;
    subject: string;
    teacherUid?: string | null;
    teacherName: string;
    dayOfWeek: string;
    startTimeIst: string;
    endTimeIst: string;
    roomOrLink?: string;
  }) {
    const slotId = this.generateId('tt');
    const now = this.nowIso();
    await this.db
      .prepare(
        `INSERT INTO timetable_slots (
          slot_id, branch_id, batch_id, class_level, subject, teacher_uid, teacher_name,
          day_of_week, start_time_ist, end_time_ist, room_or_link, active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .bind(
        slotId,
        input.branchId,
        input.batchId.trim().slice(0, 80),
        input.classLevel.trim().slice(0, 40),
        input.subject.trim().slice(0, 80),
        input.teacherUid ?? null,
        input.teacherName.trim().slice(0, 100),
        input.dayOfWeek.trim().slice(0, 80),
        input.startTimeIst.trim().slice(0, 40),
        input.endTimeIst.trim().slice(0, 40),
        String(input.roomOrLink || '').trim().slice(0, 200),
        now,
        now
      )
      .run();
    const row = (await this.db.prepare('SELECT * FROM timetable_slots WHERE slot_id = ?').bind(slotId).first<Record<string, unknown>>())!;
    return this.mapTimetableRow(row);
  }

  async updateTimetableSlot(
    slotId: string,
    patch: Partial<{
      batchId: string;
      classLevel: string;
      subject: string;
      teacherName: string;
      dayOfWeek: string;
      startTimeIst: string;
      endTimeIst: string;
      roomOrLink: string;
      active: boolean;
    }>
  ) {
    const existingRow = await this.db
      .prepare('SELECT * FROM timetable_slots WHERE slot_id = ?')
      .bind(slotId)
      .first<Record<string, unknown>>();
    if (!existingRow) return null;
    const existing = this.mapTimetableRow(existingRow);
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE timetable_slots
         SET batch_id = ?, class_level = ?, subject = ?, teacher_name = ?,
             day_of_week = ?, start_time_ist = ?, end_time_ist = ?, room_or_link = ?,
             active = ?, updated_at = ?
         WHERE slot_id = ?`
      )
      .bind(
        patch.batchId ?? existing.batchId,
        patch.classLevel ?? existing.classLevel,
        patch.subject ?? existing.subject,
        patch.teacherName ?? existing.teacherName,
        patch.dayOfWeek ?? existing.dayOfWeek,
        patch.startTimeIst ?? existing.startTimeIst,
        patch.endTimeIst ?? existing.endTimeIst,
        patch.roomOrLink ?? existing.roomOrLink,
        patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active ? 1 : 0,
        now,
        slotId
      )
      .run();
    const updated = (await this.db.prepare('SELECT * FROM timetable_slots WHERE slot_id = ?').bind(slotId).first<Record<string, unknown>>())!;
    return this.mapTimetableRow(updated);
  }

  async deleteTimetableSlot(slotId: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM timetable_slots WHERE slot_id = ?').bind(slotId).run();
    return Number(res.meta?.changes || 0) > 0;
  }

  private normalizeLmsAccessMode(raw: unknown): 'free' | 'enrolled' | 'paid' {
    const val = String(raw || '').toLowerCase().trim();
    if (val === 'free') return 'free';
    if (val === 'paid') return 'paid';
    return 'enrolled';
  }

  private async getStudentLmsEntitlement(uid: string): Promise<{ isAdmitted: boolean; hasPaidAccess: boolean; batchId: string }> {
    const stu = await this.db
      .prepare('SELECT admission_status, fee_status, batch_id FROM students WHERE uid = ? LIMIT 1')
      .bind(uid)
      .first<{ admission_status?: string; fee_status?: string; batch_id?: string }>();
    const acc = await this.db
      .prepare('SELECT admission_status, batch_id FROM auth_accounts WHERE uid = ? LIMIT 1')
      .bind(uid)
      .first<{ admission_status?: string; batch_id?: string }>();
    const grantsRes = await this.db
      .prepare("SELECT feature_key, expires_at FROM access_grants WHERE user_uid = ? AND status = 'active'")
      .bind(uid)
      .all<{ feature_key?: string; expires_at?: string | null }>();
    const now = Date.now();
    const hasGrant = (grantsRes.results || []).some((g) => !g.expires_at || Date.parse(g.expires_at) > now);
    const isAdmitted =
      String(stu?.admission_status || acc?.admission_status || 'Admitted') === 'Admitted';
    const hasPaidAccess = isAdmitted && (String(stu?.fee_status || '') === 'Paid' || hasGrant);
    return {
      isAdmitted,
      hasPaidAccess,
      batchId: String(stu?.batch_id || acc?.batch_id || ''),
    };
  }

  private mapStudyMaterialRow(r: Record<string, unknown>) {
    return {
      materialId: String(r.material_id),
      title: String(r.title || ''),
      branchId: String(r.branch_id || 'all') as ServerBranchId | 'all',
      classLevel: String(r.class_level || ''),
      board: String(r.board || 'All'),
      batchId: String(r.batch_id || 'all'),
      subject: String(r.subject || ''),
      chapter: String(r.chapter || ''),
      topic: String(r.topic || ''),
      materialType: (String(r.material_type || 'PDF Notes') as 'PDF Notes' | 'JPG Diagram' | 'Worksheet'),
      fileUrl: String(r.file_url || ''),
      thumbnailUrl: String(r.thumbnail_url || ''),
      fileDataUrl: r.file_data_url ? String(r.file_data_url) : null,
      mimeType: r.mime_type ? String(r.mime_type) : null,
      fileSizeLabel: String(r.file_size_label || ''),
      pagesLabel: String(r.pages_label || ''),
      previewText: String(r.preview_text || ''),
      teacherUid: r.teacher_uid ? String(r.teacher_uid) : null,
      teacherName: String(r.teacher_name || 'ERI Faculty'),
      publishStatus: (String(r.publish_status || 'published') as 'published' | 'draft'),
      accessMode: this.normalizeLmsAccessMode(r.access_mode),
      archived: Number(r.archived ?? 0) === 1,
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  async getStudyMaterialById(materialId: string) {
    const row = await this.db
      .prepare('SELECT * FROM study_materials_v2 WHERE material_id = ?')
      .bind(materialId)
      .first<Record<string, unknown>>();
    return row ? this.mapStudyMaterialRow(row) : null;
  }

  async getStudyMaterialsByFileUrl(fileUrl: string) {
    const clean = String(fileUrl || '').trim();
    if (!clean) return [];
    const res = await this.db
      .prepare('SELECT * FROM study_materials_v2 WHERE file_url = ?')
      .bind(clean)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapStudyMaterialRow(r));
  }

  async countMaterialsReferencingMediaUrl(mediaUrl: string): Promise<number> {
    const clean = String(mediaUrl || '').trim();
    if (!clean) return 0;
    const row = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM study_materials_v2 WHERE file_url = ? OR thumbnail_url = ?')
      .bind(clean, clean)
      .first<{ cnt: number }>();
    return Number(row?.cnt || 0);
  }

  async listStudyMaterials(
    ctx: { uid?: string; role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: {
      classLevel?: string;
      board?: string;
      subject?: string;
      chapter?: string;
      topic?: string;
      materialType?: string;
      search?: string;
      publishStatus?: 'published' | 'draft';
      includeArchived?: boolean;
      archivedOnly?: boolean;
    }
  ) {
    const isStaff =
      ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.role === 'branch_manager' || ctx.role === 'teacher';
    const conds: string[] = [];
    const args: string[] = [];
    if (isStaff && filters?.archivedOnly) {
      conds.push('COALESCE(archived, 0) = 1');
    } else if (!(isStaff && filters?.includeArchived)) {
      conds.push('COALESCE(archived, 0) = 0');
    }
    if (!isStaff) {
      conds.push("publish_status = 'published'");
    } else if (filters?.publishStatus === 'published' || filters?.publishStatus === 'draft') {
      conds.push('publish_status = ?');
      args.push(filters.publishStatus);
    }
    const scope = ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.branchScope === 'all' ? 'all' : ctx.branchId;
    if (scope !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(scope);
    }
    if (filters?.classLevel && !filters.classLevel.toLowerCase().startsWith('all')) {
      conds.push('LOWER(class_level) LIKE ?');
      args.push(`%${filters.classLevel.trim().toLowerCase()}%`);
    }
    if (filters?.board && !filters.board.toLowerCase().startsWith('all')) {
      conds.push("(LOWER(board) = 'all' OR LOWER(board) LIKE ?)");
      args.push(`%${filters.board.trim().toLowerCase()}%`);
    }
    if (filters?.subject && !filters.subject.toLowerCase().startsWith('all')) {
      conds.push('LOWER(subject) LIKE ?');
      args.push(`%${filters.subject.trim().toLowerCase()}%`);
    }
    if (filters?.chapter && !filters.chapter.toLowerCase().startsWith('all')) {
      conds.push('LOWER(chapter) LIKE ?');
      args.push(`%${filters.chapter.trim().toLowerCase()}%`);
    }
    if (filters?.topic && !filters.topic.toLowerCase().startsWith('all')) {
      conds.push('LOWER(topic) LIKE ?');
      args.push(`%${filters.topic.trim().toLowerCase()}%`);
    }
    if (filters?.materialType && !filters.materialType.toLowerCase().startsWith('all')) {
      conds.push('material_type = ?');
      args.push(filters.materialType);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      conds.push('(LOWER(title) LIKE ? OR LOWER(subject) LIKE ? OR LOWER(chapter) LIKE ? OR LOWER(topic) LIKE ? OR LOWER(teacher_name) LIKE ?)');
      args.push(q, q, q, q, q);
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM study_materials_v2 ${whereClause} ORDER BY created_at DESC LIMIT 250`);
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    const items = (res.results || []).map((r) => this.mapStudyMaterialRow(r));
    if (isStaff || !ctx.uid) return items;

    const ent = await this.getStudentLmsEntitlement(ctx.uid);
    return items.filter((item) => {
      if (item.batchId !== 'all' && item.batchId && ent.batchId && item.batchId !== ent.batchId) {
        return false;
      }
      if (item.accessMode === 'free') return true;
      if (item.accessMode === 'paid') return ent.hasPaidAccess;
      return ent.isAdmitted;
    });
  }

  async createStudyMaterial(
    input: {
      title: string;
      branchId?: ServerBranchId | 'all';
      classLevel: string;
      board?: string;
      batchId?: string;
      subject: string;
      chapter?: string;
      topic?: string;
      materialType: 'PDF Notes' | 'JPG Diagram' | 'Worksheet';
      fileUrl?: string;
      thumbnailUrl?: string;
      fileDataUrl?: string | null;
      mimeType?: string | null;
      fileSizeLabel?: string;
      pagesLabel?: string;
      previewText?: string;
      publishStatus?: 'published' | 'draft';
      accessMode?: 'free' | 'enrolled' | 'paid';
    },
    teacherUid: string,
    teacherName: string
  ) {
    const materialId = this.generateId('mat');
    const now = this.nowIso();
    const safeDataUrl =
      input.fileDataUrl &&
      /^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(input.fileDataUrl) &&
      input.fileDataUrl.length <= 2_800_000
        ? input.fileDataUrl
        : null;
    await this.db
      .prepare(
        `INSERT INTO study_materials_v2 (
          material_id, title, branch_id, class_level, board, batch_id, subject, chapter, topic,
          material_type, file_url, thumbnail_url, file_data_url, mime_type, file_size_label, pages_label,
          preview_text, teacher_uid, teacher_name, publish_status, access_mode, publish_at, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(
        materialId,
        input.title.trim().slice(0, 200),
        input.branchId || 'all',
        input.classLevel.trim().slice(0, 40) || 'Class 12',
        String(input.board || 'All').trim().slice(0, 40),
        String(input.batchId || 'all').trim().slice(0, 64),
        input.subject.trim().slice(0, 60) || 'Biology',
        String(input.chapter || '').trim().slice(0, 120),
        String(input.topic || '').trim().slice(0, 120),
        input.materialType || 'PDF Notes',
        String(input.fileUrl || '').trim().slice(0, 500),
        String(input.thumbnailUrl || '').trim().slice(0, 500),
        safeDataUrl,
        input.mimeType || (input.materialType === 'JPG Diagram' ? 'image/jpeg' : 'application/pdf'),
        String(input.fileSizeLabel || '1.4 MB').slice(0, 32),
        String(input.pagesLabel || '12 Pages').slice(0, 40),
        String(input.previewText || '').trim().slice(0, 2000),
        teacherUid,
        teacherName.slice(0, 100),
        input.publishStatus === 'draft' ? 'draft' : 'published',
        this.normalizeLmsAccessMode(input.accessMode),
        now,
        now,
        now
      )
      .run();
    const row = (await this.db.prepare('SELECT * FROM study_materials_v2 WHERE material_id = ?').bind(materialId).first<Record<string, unknown>>())!;
    return this.mapStudyMaterialRow(row);
  }

  async updateStudyMaterial(
    materialId: string,
    patch: Partial<{
      title: string;
      branchId: ServerBranchId | 'all';
      batchId: string;
      classLevel: string;
      board: string;
      subject: string;
      chapter: string;
      topic: string;
      materialType: 'PDF Notes' | 'JPG Diagram' | 'Worksheet';
      fileUrl: string;
      thumbnailUrl: string;
      fileDataUrl: string | null;
      mimeType: string | null;
      fileSizeLabel: string;
      pagesLabel: string;
      previewText: string;
      teacherName: string;
      publishStatus: 'published' | 'draft';
      accessMode: 'free' | 'enrolled' | 'paid';
    }>
  ) {
    const row = await this.db
      .prepare('SELECT * FROM study_materials_v2 WHERE material_id = ?')
      .bind(materialId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const existing = this.mapStudyMaterialRow(row);
    const now = this.nowIso();
    const nextDataUrl =
      patch.fileDataUrl === undefined
        ? existing.fileDataUrl
        : patch.fileDataUrl &&
          /^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(patch.fileDataUrl) &&
          patch.fileDataUrl.length <= 2_800_000
        ? patch.fileDataUrl
        : null;
    await this.db
      .prepare(
        `UPDATE study_materials_v2
         SET title = ?, branch_id = ?, batch_id = ?, class_level = ?, board = ?, subject = ?,
             chapter = ?, topic = ?, material_type = ?, file_url = ?, thumbnail_url = ?,
             file_data_url = ?, mime_type = ?, file_size_label = ?, pages_label = ?,
             preview_text = ?, teacher_name = ?, publish_status = ?, access_mode = ?, updated_at = ?
         WHERE material_id = ?`
      )
      .bind(
        patch.title !== undefined ? String(patch.title).trim().slice(0, 200) || existing.title : existing.title,
        patch.branchId ?? existing.branchId,
        patch.batchId !== undefined ? String(patch.batchId).trim().slice(0, 64) || 'all' : existing.batchId,
        patch.classLevel !== undefined ? String(patch.classLevel).trim().slice(0, 40) || existing.classLevel : existing.classLevel,
        patch.board !== undefined ? String(patch.board).trim().slice(0, 40) || 'All' : existing.board,
        patch.subject !== undefined ? String(patch.subject).trim().slice(0, 60) || existing.subject : existing.subject,
        patch.chapter !== undefined ? String(patch.chapter).trim().slice(0, 120) : existing.chapter,
        patch.topic !== undefined ? String(patch.topic).trim().slice(0, 120) : existing.topic,
        patch.materialType ?? existing.materialType,
        patch.fileUrl !== undefined ? String(patch.fileUrl).trim().slice(0, 500) : existing.fileUrl,
        patch.thumbnailUrl !== undefined ? String(patch.thumbnailUrl).trim().slice(0, 500) : existing.thumbnailUrl,
        nextDataUrl,
        patch.mimeType !== undefined ? patch.mimeType : existing.mimeType,
        patch.fileSizeLabel !== undefined ? String(patch.fileSizeLabel).trim().slice(0, 32) : existing.fileSizeLabel,
        patch.pagesLabel !== undefined ? String(patch.pagesLabel).trim().slice(0, 40) : existing.pagesLabel,
        patch.previewText !== undefined ? String(patch.previewText).trim().slice(0, 2000) : existing.previewText,
        patch.teacherName !== undefined ? String(patch.teacherName).trim().slice(0, 100) || existing.teacherName : existing.teacherName,
        patch.publishStatus === 'draft' || patch.publishStatus === 'published' ? patch.publishStatus : existing.publishStatus,
        patch.accessMode ? this.normalizeLmsAccessMode(patch.accessMode) : existing.accessMode,
        now,
        materialId
      )
      .run();
    const updated = (await this.db.prepare('SELECT * FROM study_materials_v2 WHERE material_id = ?').bind(materialId).first<Record<string, unknown>>())!;
    return this.mapStudyMaterialRow(updated);
  }

  async deleteStudyMaterial(materialId: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE study_materials_v2 SET archived = 1, updated_at = ? WHERE material_id = ?')
      .bind(this.nowIso(), materialId)
      .run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async restoreStudyMaterial(materialId: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE study_materials_v2 SET archived = 0, updated_at = ? WHERE material_id = ? AND COALESCE(archived, 0) = 1')
      .bind(this.nowIso(), materialId)
      .run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async permanentlyDeleteStudyMaterial(materialId: string): Promise<{ deleted: boolean; fileUrl: string; thumbnailUrl: string }> {
    const existing = await this.getStudyMaterialById(materialId);
    if (!existing) return { deleted: false, fileUrl: '', thumbnailUrl: '' };
    const res = await this.db
      .prepare('DELETE FROM study_materials_v2 WHERE material_id = ?')
      .bind(materialId)
      .run();
    return {
      deleted: Number(res.meta?.changes || 0) > 0,
      fileUrl: existing.fileUrl,
      thumbnailUrl: existing.thumbnailUrl,
    };
  }

  private mapVideoLectureRow(r: Record<string, unknown>, prog?: { progress_pct?: number; bookmarked?: number; notes?: string }) {
    let objectives: string[] = [];
    try {
      objectives = JSON.parse(String(r.objectives_json || '[]')) as string[];
    } catch {
      objectives = [];
    }
    return {
      videoId: String(r.video_id),
      title: String(r.title || ''),
      branchId: String(r.branch_id || 'all') as ServerBranchId | 'all',
      classLevel: String(r.class_level || ''),
      board: String(r.board || 'All'),
      batchId: String(r.batch_id || 'all'),
      subject: String(r.subject || ''),
      chapter: String(r.chapter || ''),
      topic: String(r.topic || ''),
      teacherName: String(r.teacher_name || 'ERI Faculty'),
      teacherUid: r.teacher_uid ? String(r.teacher_uid) : null,
      duration: String(r.duration || '25:00'),
      videoUrl: String(r.video_url || ''),
      thumbnailUrl: String(r.thumbnail_url || '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg'),
      objectives,
      notesSummary: String(r.notes_summary || ''),
      publishStatus: (String(r.publish_status || 'published') as 'published' | 'draft'),
      accessMode: this.normalizeLmsAccessMode(r.access_mode),
      archived: Number(r.archived ?? 0) === 1,
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
      progressPct: Number(prog?.progress_pct ?? 0),
      bookmarked: Number(prog?.bookmarked ?? 0) === 1,
      studentNotes: String(prog?.notes || ''),
    };
  }

  async listVideoLectures(
    userCtx: { uid: string; role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: {
      classLevel?: string;
      subject?: string;
      chapter?: string;
      topic?: string;
      board?: string;
      search?: string;
      publishStatus?: 'published' | 'draft';
      includeArchived?: boolean;
      archivedOnly?: boolean;
    }
  ) {
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    const conds: string[] = [];
    const args: string[] = [];
    if (isStaff && filters?.archivedOnly) {
      conds.push('COALESCE(archived, 0) = 1');
    } else if (!(isStaff && filters?.includeArchived)) {
      conds.push('COALESCE(archived, 0) = 0');
    }
    if (!isStaff) {
      conds.push("publish_status = 'published'");
    } else if (filters?.publishStatus === 'published' || filters?.publishStatus === 'draft') {
      conds.push('publish_status = ?');
      args.push(filters.publishStatus);
    }
    const scope =
      userCtx.role === 'super_admin' || userCtx.role === 'admin' || userCtx.branchScope === 'all'
        ? 'all'
        : userCtx.branchId;
    if (scope !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(scope);
    }
    if (filters?.classLevel && !filters.classLevel.toLowerCase().startsWith('all')) {
      conds.push('LOWER(class_level) LIKE ?');
      args.push(`%${filters.classLevel.trim().toLowerCase()}%`);
    }
    if (filters?.subject && !filters.subject.toLowerCase().startsWith('all')) {
      conds.push('LOWER(subject) LIKE ?');
      args.push(`%${filters.subject.trim().toLowerCase()}%`);
    }
    if (filters?.chapter && !filters.chapter.toLowerCase().startsWith('all')) {
      conds.push('LOWER(chapter) LIKE ?');
      args.push(`%${filters.chapter.trim().toLowerCase()}%`);
    }
    if (filters?.topic && !filters.topic.toLowerCase().startsWith('all')) {
      conds.push('LOWER(topic) LIKE ?');
      args.push(`%${filters.topic.trim().toLowerCase()}%`);
    }
    if (filters?.board && !filters.board.toLowerCase().startsWith('all')) {
      conds.push('LOWER(board) LIKE ?');
      args.push(`%${filters.board.trim().toLowerCase()}%`);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      conds.push('(LOWER(title) LIKE ? OR LOWER(chapter) LIKE ? OR LOWER(topic) LIKE ? OR LOWER(teacher_name) LIKE ?)');
      args.push(q, q, q, q);
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM video_lectures_v2 ${whereClause} ORDER BY created_at DESC LIMIT 200`);
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    const progRes = await this.db
      .prepare('SELECT video_id, progress_pct, bookmarked, notes FROM video_progress_v2 WHERE user_uid = ?')
      .bind(userCtx.uid)
      .all<{ video_id: string; progress_pct: number; bookmarked: number; notes: string }>();
    const progMap = new Map((progRes.results || []).map((p) => [p.video_id, p]));
    const items = (res.results || []).map((r) => this.mapVideoLectureRow(r, progMap.get(String(r.video_id))));
    if (isStaff) return items;

    const ent = await this.getStudentLmsEntitlement(userCtx.uid);
    return items.filter((item) => {
      if (item.batchId !== 'all' && item.batchId && ent.batchId && item.batchId !== ent.batchId) {
        return false;
      }
      if (item.accessMode === 'free') return true;
      if (item.accessMode === 'paid') return ent.hasPaidAccess;
      return ent.isAdmitted;
    });
  }

  async getVideoLectureById(videoId: string, userUid?: string) {
    const row = await this.db
      .prepare('SELECT * FROM video_lectures_v2 WHERE video_id = ?')
      .bind(videoId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const prog = userUid
      ? ((await this.db
          .prepare('SELECT video_id, progress_pct, bookmarked, notes FROM video_progress_v2 WHERE user_uid = ? AND video_id = ? LIMIT 1')
          .bind(userUid, videoId)
          .first<{ progress_pct: number; bookmarked: number; notes: string }>()) || undefined)
      : undefined;
    return this.mapVideoLectureRow(row, prog);
  }

  async createVideoLecture(
    input: {
      title: string;
      branchId?: ServerBranchId | 'all';
      classLevel: string;
      board?: string;
      batchId?: string;
      subject: string;
      chapter?: string;
      topic?: string;
      teacherName?: string;
      duration?: string;
      videoUrl?: string;
      thumbnailUrl?: string;
      objectives?: string[];
      notesSummary?: string;
      publishStatus?: 'published' | 'draft';
      accessMode?: 'free' | 'enrolled' | 'paid';
    },
    teacherUid: string,
    defaultTeacherName: string
  ) {
    const videoId = this.generateId('vid');
    const now = this.nowIso();
    await this.db
      .prepare(
        `INSERT INTO video_lectures_v2 (
          video_id, title, branch_id, class_level, board, batch_id, subject, chapter, topic,
          teacher_name, teacher_uid, duration, video_url, thumbnail_url, objectives_json, notes_summary,
          publish_status, access_mode, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(
        videoId,
        input.title.trim().slice(0, 200),
        input.branchId || 'all',
        input.classLevel.trim().slice(0, 40) || 'Class 12',
        String(input.board || 'All').trim().slice(0, 40),
        String(input.batchId || 'all').trim().slice(0, 64),
        input.subject.trim().slice(0, 60) || 'Biology',
        String(input.chapter || '').trim().slice(0, 120),
        String(input.topic || '').trim().slice(0, 120),
        (input.teacherName || defaultTeacherName).trim().slice(0, 100),
        teacherUid,
        String(input.duration || '25:00').trim().slice(0, 20),
        String(input.videoUrl || '').trim().slice(0, 500),
        String(input.thumbnailUrl || '/assets/aistudio/WhatsApp_Image_2026-12-01_at_8.21.35_PM_9cee7c0e.jpeg').trim().slice(0, 500),
        JSON.stringify(Array.isArray(input.objectives) ? input.objectives.map(String).slice(0, 10) : []),
        String(input.notesSummary || '').trim().slice(0, 1500),
        input.publishStatus === 'draft' ? 'draft' : 'published',
        this.normalizeLmsAccessMode(input.accessMode),
        now,
        now
      )
      .run();
    const row = (await this.db.prepare('SELECT * FROM video_lectures_v2 WHERE video_id = ?').bind(videoId).first<Record<string, unknown>>())!;
    return this.mapVideoLectureRow(row);
  }

  async updateVideoLecture(
    videoId: string,
    patch: Partial<{
      title: string;
      branchId: ServerBranchId | 'all';
      batchId: string;
      classLevel: string;
      board: string;
      subject: string;
      chapter: string;
      topic: string;
      teacherName: string;
      duration: string;
      videoUrl: string;
      thumbnailUrl: string;
      objectives: string[];
      notesSummary: string;
      publishStatus: 'published' | 'draft';
      accessMode: 'free' | 'enrolled' | 'paid';
      archived: boolean;
    }>
  ) {
    const row = await this.db
      .prepare('SELECT * FROM video_lectures_v2 WHERE video_id = ?')
      .bind(videoId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const existing = this.mapVideoLectureRow(row);
    const now = this.nowIso();
    const nextTitle = patch.title !== undefined ? String(patch.title).trim().slice(0, 200) || existing.title : existing.title;
    const nextBranchId = patch.branchId ?? existing.branchId;
    const nextBatchId = patch.batchId !== undefined ? String(patch.batchId).trim().slice(0, 64) || 'all' : existing.batchId;
    const nextClassLevel = patch.classLevel !== undefined ? String(patch.classLevel).trim().slice(0, 40) || existing.classLevel : existing.classLevel;
    const nextBoard = patch.board !== undefined ? String(patch.board).trim().slice(0, 40) || 'All' : existing.board;
    const nextSubject = patch.subject !== undefined ? String(patch.subject).trim().slice(0, 60) || existing.subject : existing.subject;
    const nextChapter = patch.chapter !== undefined ? String(patch.chapter).trim().slice(0, 120) : existing.chapter;
    const nextTopic = patch.topic !== undefined ? String(patch.topic).trim().slice(0, 120) : existing.topic;
    const nextTeacherName = patch.teacherName !== undefined ? String(patch.teacherName).trim().slice(0, 100) || existing.teacherName : existing.teacherName;
    const nextDuration = patch.duration !== undefined ? String(patch.duration).trim().slice(0, 20) || existing.duration : existing.duration;
    const nextVideoUrl = patch.videoUrl !== undefined ? String(patch.videoUrl).trim().slice(0, 500) : existing.videoUrl;
    const nextThumbnailUrl = patch.thumbnailUrl !== undefined ? String(patch.thumbnailUrl).trim().slice(0, 500) : existing.thumbnailUrl;
    const nextObjectives = Array.isArray(patch.objectives)
      ? patch.objectives.map((o) => String(o).trim()).filter(Boolean).slice(0, 10)
      : existing.objectives;
    const nextSummary = patch.notesSummary !== undefined ? String(patch.notesSummary).trim().slice(0, 1500) : existing.notesSummary;
    const nextPublishStatus =
      patch.publishStatus === 'draft' || patch.publishStatus === 'published'
        ? patch.publishStatus
        : existing.publishStatus;
    const nextAccessMode = patch.accessMode ? this.normalizeLmsAccessMode(patch.accessMode) : existing.accessMode;
    const nextArchived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0;

    await this.db
      .prepare(
        `UPDATE video_lectures_v2
         SET title = ?, branch_id = ?, batch_id = ?, class_level = ?, board = ?, subject = ?, chapter = ?, topic = ?,
             teacher_name = ?, duration = ?, video_url = ?, thumbnail_url = ?, objectives_json = ?, notes_summary = ?,
             publish_status = ?, access_mode = ?, archived = ?, updated_at = ?
         WHERE video_id = ?`
      )
      .bind(
        nextTitle,
        nextBranchId,
        nextBatchId,
        nextClassLevel,
        nextBoard,
        nextSubject,
        nextChapter,
        nextTopic,
        nextTeacherName,
        nextDuration,
        nextVideoUrl,
        nextThumbnailUrl,
        JSON.stringify(nextObjectives),
        nextSummary,
        nextPublishStatus,
        nextAccessMode,
        nextArchived,
        now,
        videoId
      )
      .run();
    const updated = (await this.db.prepare('SELECT * FROM video_lectures_v2 WHERE video_id = ?').bind(videoId).first<Record<string, unknown>>())!;
    return this.mapVideoLectureRow(updated);
  }

  async deleteVideoLecture(videoId: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE video_lectures_v2 SET archived = 1, updated_at = ? WHERE video_id = ?')
      .bind(this.nowIso(), videoId)
      .run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async restoreVideoLecture(videoId: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE video_lectures_v2 SET archived = 0, updated_at = ? WHERE video_id = ? AND COALESCE(archived, 0) = 1')
      .bind(this.nowIso(), videoId)
      .run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async upsertVideoProgress(
    userUid: string,
    videoId: string,
    input: { progressPct?: number; bookmarked?: boolean; notes?: string }
  ) {
    const existing = await this.db
      .prepare('SELECT * FROM video_progress_v2 WHERE user_uid = ? AND video_id = ? LIMIT 1')
      .bind(userUid, videoId)
      .first<Record<string, unknown>>();
    const now = this.nowIso();
    const nextPct =
      input.progressPct !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(input.progressPct))))
        : Number(existing?.progress_pct ?? 0);
    const nextBook =
      input.bookmarked !== undefined ? (input.bookmarked ? 1 : 0) : Number(existing?.bookmarked ?? 0);
    const nextNotes =
      input.notes !== undefined ? String(input.notes).slice(0, 2000) : String(existing?.notes || '');

    if (existing) {
      await this.db
        .prepare('UPDATE video_progress_v2 SET progress_pct = ?, bookmarked = ?, notes = ?, updated_at = ? WHERE progress_id = ?')
        .bind(nextPct, nextBook, nextNotes, now, String(existing.progress_id))
        .run();
    } else {
      const progressId = this.generateId('vprog');
      await this.db
        .prepare(
          `INSERT INTO video_progress_v2 (progress_id, user_uid, video_id, progress_pct, bookmarked, notes, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(progressId, userUid, videoId, nextPct, nextBook, nextNotes, now)
        .run();
    }
    return {
      videoId,
      progressPct: nextPct,
      bookmarked: nextBook === 1,
      notes: nextNotes,
      updatedAt: now,
    };
  }

  private mapAssignmentRow(r: Record<string, unknown>) {
    return {
      assignmentId: String(r.assignment_id),
      title: String(r.title || ''),
      description: String(r.description || ''),
      branchId: String(r.branch_id || 'all') as ServerBranchId | 'all',
      classLevel: String(r.class_level || ''),
      board: String(r.board || 'All'),
      batchId: String(r.batch_id || 'all'),
      subject: String(r.subject || ''),
      dueDate: String(r.due_date || ''),
      maxMarks: Number(r.max_marks || 20),
      attachmentUrl: String(r.attachment_url || ''),
      authorUid: String(r.author_uid || ''),
      authorName: String(r.author_name || 'ERI Faculty'),
      publishStatus: (String(r.publish_status || 'published') as 'published' | 'draft'),
      archived: Number(r.archived ?? 0) === 1,
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapAssignmentSubmissionRow(r: Record<string, unknown>) {
    return {
      submissionId: String(r.submission_id),
      assignmentId: String(r.assignment_id),
      studentUid: String(r.student_uid),
      studentId: r.student_id ? String(r.student_id) : null,
      studentName: String(r.student_name || ''),
      submissionText: String(r.submission_text || ''),
      attachmentUrl: String(r.attachment_url || ''),
      attachmentDataUrl: r.attachment_data_url ? String(r.attachment_data_url) : null,
      status: (String(r.status || 'submitted') as 'submitted' | 'graded'),
      marksAwarded: r.marks_awarded !== null && r.marks_awarded !== undefined ? Number(r.marks_awarded) : null,
      teacherFeedback: r.teacher_feedback ? String(r.teacher_feedback) : null,
      gradedByUid: r.graded_by_uid ? String(r.graded_by_uid) : null,
      submittedAt: String(r.submitted_at || ''),
      gradedAt: r.graded_at ? String(r.graded_at) : null,
    };
  }

  async listAssignments(
    userCtx: { uid: string; role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: { subject?: string; batchId?: string }
  ) {
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    const conds = ['COALESCE(archived, 0) = 0'];
    const args: string[] = [];
    if (!isStaff) {
      conds.push("publish_status = 'published'");
    }
    const scope =
      userCtx.role === 'super_admin' || userCtx.role === 'admin' || userCtx.branchScope === 'all'
        ? 'all'
        : userCtx.branchId;
    if (scope !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(scope);
    }
    if (filters?.subject && !filters.subject.toLowerCase().startsWith('all')) {
      conds.push('LOWER(subject) LIKE ?');
      args.push(`%${filters.subject.trim().toLowerCase()}%`);
    }
    if (filters?.batchId && !filters.batchId.toLowerCase().startsWith('all')) {
      conds.push("(batch_id = 'all' OR batch_id = ?)");
      args.push(filters.batchId);
    }
    const stmt = this.db.prepare(`SELECT * FROM assignments_v2 WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`);
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    const rows = res.results || [];

    if (isStaff) {
      const countsRes = await this.db
        .prepare(
          `SELECT assignment_id, COUNT(*) AS sub_cnt,
                  SUM(CASE WHEN status = 'graded' THEN 1 ELSE 0 END) AS graded_cnt
           FROM assignment_submissions GROUP BY assignment_id`
        )
        .all<{ assignment_id: string; sub_cnt: number; graded_cnt: number }>();
      const countMap = new Map((countsRes.results || []).map((c) => [c.assignment_id, c]));
      return rows.map((r) => {
        const base = this.mapAssignmentRow(r);
        const c = countMap.get(base.assignmentId);
        return {
          ...base,
          submissionCount: Number(c?.sub_cnt || 0),
          gradedCount: Number(c?.graded_cnt || 0),
        };
      });
    }

    const subsRes = await this.db
      .prepare('SELECT * FROM assignment_submissions WHERE student_uid = ?')
      .bind(userCtx.uid)
      .all<Record<string, unknown>>();
    const subMap = new Map((subsRes.results || []).map((s) => [String(s.assignment_id), this.mapAssignmentSubmissionRow(s)]));
    return rows.map((r) => {
      const base = this.mapAssignmentRow(r);
      return {
        ...base,
        mySubmission: subMap.get(base.assignmentId) || null,
      };
    });
  }

  async createAssignment(
    input: {
      title: string;
      description?: string;
      branchId?: ServerBranchId | 'all';
      classLevel: string;
      board?: string;
      batchId?: string;
      subject: string;
      dueDate: string;
      maxMarks?: number;
      attachmentUrl?: string;
      publishStatus?: 'published' | 'draft';
    },
    authorUid: string,
    authorName: string
  ) {
    const assignmentId = this.generateId('asg');
    const now = this.nowIso();
    await this.db
      .prepare(
        `INSERT INTO assignments_v2 (
          assignment_id, title, description, branch_id, class_level, board, batch_id, subject,
          due_date, max_marks, attachment_url, author_uid, author_name, publish_status, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(
        assignmentId,
        input.title.trim().slice(0, 200),
        String(input.description || '').trim().slice(0, 2000),
        input.branchId || 'all',
        input.classLevel.trim().slice(0, 40) || 'Class 12',
        String(input.board || 'All').trim().slice(0, 40),
        String(input.batchId || 'all').trim().slice(0, 64),
        input.subject.trim().slice(0, 60) || 'Science',
        input.dueDate || new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
        Math.max(1, Math.min(200, Math.round(Number(input.maxMarks ?? 20)))),
        String(input.attachmentUrl || '').trim().slice(0, 500),
        authorUid,
        authorName.slice(0, 100),
        input.publishStatus === 'draft' ? 'draft' : 'published',
        now,
        now
      )
      .run();
    const row = (await this.db.prepare('SELECT * FROM assignments_v2 WHERE assignment_id = ?').bind(assignmentId).first<Record<string, unknown>>())!;
    return { ...this.mapAssignmentRow(row), submissionCount: 0, gradedCount: 0 };
  }

  async deleteAssignment(assignmentId: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE assignments_v2 SET archived = 1, updated_at = ? WHERE assignment_id = ?')
      .bind(this.nowIso(), assignmentId)
      .run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async listAssignmentSubmissions(
    assignmentId: string,
    userCtx: { uid: string; role: ServerRole }
  ) {
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    const res = isStaff
      ? await this.db
          .prepare('SELECT * FROM assignment_submissions WHERE assignment_id = ? ORDER BY submitted_at DESC')
          .bind(assignmentId)
          .all<Record<string, unknown>>()
      : await this.db
          .prepare('SELECT * FROM assignment_submissions WHERE assignment_id = ? AND student_uid = ?')
          .bind(assignmentId, userCtx.uid)
          .all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapAssignmentSubmissionRow(r));
  }

  async submitAssignment(
    assignmentId: string,
    userCtx: { uid: string; studentId?: string | null; displayName: string },
    input: { submissionText: string; attachmentUrl?: string; attachmentDataUrl?: string | null }
  ) {
    const asgRow = await this.db
      .prepare('SELECT assignment_id FROM assignments_v2 WHERE assignment_id = ? AND COALESCE(archived, 0) = 0')
      .bind(assignmentId)
      .first();
    if (!asgRow) {
      throw Object.assign(new Error('Assignment not found.'), { statusCode: 404 });
    }
    const existing = await this.db
      .prepare('SELECT submission_id FROM assignment_submissions WHERE assignment_id = ? AND student_uid = ? LIMIT 1')
      .bind(assignmentId, userCtx.uid)
      .first<{ submission_id: string }>();
    const now = this.nowIso();
    const safeDataUrl =
      input.attachmentDataUrl &&
      /^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(input.attachmentDataUrl) &&
      input.attachmentDataUrl.length <= 2_500_000
        ? input.attachmentDataUrl
        : null;
    if (existing) {
      await this.db
        .prepare(
          `UPDATE assignment_submissions
           SET submission_text = ?, attachment_url = ?, attachment_data_url = COALESCE(?, attachment_data_url),
               status = 'submitted', submitted_at = ?
           WHERE submission_id = ?`
        )
        .bind(
          input.submissionText.trim().slice(0, 4000),
          String(input.attachmentUrl || '').trim().slice(0, 500),
          safeDataUrl,
          now,
          existing.submission_id
        )
        .run();
      const updated = (await this.db
        .prepare('SELECT * FROM assignment_submissions WHERE submission_id = ?')
        .bind(existing.submission_id)
        .first<Record<string, unknown>>())!;
      return this.mapAssignmentSubmissionRow(updated);
    }
    const submissionId = this.generateId('asub');
    await this.db
      .prepare(
        `INSERT INTO assignment_submissions (
          submission_id, assignment_id, student_uid, student_id, student_name,
          submission_text, attachment_url, attachment_data_url, status, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)`
      )
      .bind(
        submissionId,
        assignmentId,
        userCtx.uid,
        userCtx.studentId ?? null,
        userCtx.displayName.slice(0, 120),
        input.submissionText.trim().slice(0, 4000),
        String(input.attachmentUrl || '').trim().slice(0, 500),
        safeDataUrl,
        now
      )
      .run();
    const row = (await this.db
      .prepare('SELECT * FROM assignment_submissions WHERE submission_id = ?')
      .bind(submissionId)
      .first<Record<string, unknown>>())!;
    return this.mapAssignmentSubmissionRow(row);
  }

  async gradeAssignmentSubmission(
    submissionId: string,
    graderCtx: { uid: string },
    input: { marksAwarded: number; teacherFeedback?: string }
  ) {
    const sub = await this.db
      .prepare('SELECT * FROM assignment_submissions WHERE submission_id = ?')
      .bind(submissionId)
      .first<Record<string, unknown>>();
    if (!sub) {
      throw Object.assign(new Error('Submission not found.'), { statusCode: 404 });
    }
    const asg = await this.db
      .prepare('SELECT max_marks FROM assignments_v2 WHERE assignment_id = ?')
      .bind(String(sub.assignment_id))
      .first<{ max_marks: number }>();
    const maxMarks = Number(asg?.max_marks || 20);
    const clampedMarks = Math.max(0, Math.min(maxMarks, Math.round(Number(input.marksAwarded || 0))));
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE assignment_submissions
         SET marks_awarded = ?, teacher_feedback = ?, status = 'graded', graded_by_uid = ?, graded_at = ?
         WHERE submission_id = ?`
      )
      .bind(clampedMarks, String(input.teacherFeedback || '').trim().slice(0, 1000), graderCtx.uid, now, submissionId)
      .run();
    const updated = (await this.db
      .prepare('SELECT * FROM assignment_submissions WHERE submission_id = ?')
      .bind(submissionId)
      .first<Record<string, unknown>>())!;
    return this.mapAssignmentSubmissionRow(updated);
  }

  // =========================================================================
  // PHASE 6: 56 VIRTUAL SCIENCE & MATHEMATICS LAB SIMULATIONS
  // =========================================================================

  private async seedSimulationsCatalog(now: string) {
    const sql = `INSERT OR IGNORE INTO simulations_catalog (
      sim_id, title, subject, class_range, board, topic, difficulty, mode, engine_type,
      duration, description, formula, instructions_json, conclusion, controls_json,
      enabled, published, archived, sort_order, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?)`;
    await this.db.batch(
      VIRTUAL_LAB_56_SIMULATIONS.map((s) =>
        this.db
          .prepare(sql)
          .bind(
            s.simulationId,
            s.title,
            s.subject,
            s.classRange,
            s.board,
            s.topic,
            s.difficulty,
            s.mode,
            s.engineType,
            s.duration,
            s.description,
            s.formula,
            JSON.stringify(s.instructions),
            s.conclusion,
            JSON.stringify(s.controls),
            s.sortOrder,
            now
          )
      )
    );
  }

  private resolveSimulationIdAlias(simId: string): string {
    const legacyMap: Record<string, string> = {
      'sim-1': 'sim-phy-01',
      'sim-2': 'sim-phy-02',
      'sim-3': 'sim-phy-03',
      'sim-4': 'sim-phy-04',
      'sim-5': 'sim-che-01',
      'sim-6': 'sim-che-02',
      'sim-7': 'sim-che-03',
      'sim-8': 'sim-bio-02',
      'sim-9': 'sim-bio-01',
      'sim-10': 'sim-bio-03',
    };
    return legacyMap[simId] || simId;
  }

  private mapSimulationRow(r: Record<string, unknown>) {
    const simId = String(r.sim_id);
    const catalogSpec = SIMULATIONS_BY_ID.get(simId);
    const subject = String(r.subject || 'Physics') as 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics';
    let instructions: string[] = [];
    let controls: Array<{
      key: string;
      label: string;
      min: number;
      max: number;
      step: number;
      defaultValue: number;
      unit: string;
    }> = [];
    try {
      instructions = JSON.parse(String(r.instructions_json || '[]')) as string[];
    } catch {
      instructions = catalogSpec?.instructions || [];
    }
    try {
      controls = JSON.parse(String(r.controls_json || '[]')) as typeof controls;
    } catch {
      controls = catalogSpec?.controls || [];
    }
    const rawEngine = String(r.engine_type || 'canvas_2d');
    const [engineType, encodedRenderer] = rawEngine.includes(':') ? rawEngine.split(':') : [rawEngine, ''];
    const fallbackRenderer =
      subject === 'Chemistry'
        ? 'h2o'
        : subject === 'Biology'
        ? 'cell'
        : subject === 'Mathematics'
        ? 'quadratic_graph'
        : 'solenoid';
    return {
      simulationId: simId,
      id: simId,
      title: String(r.title || ''),
      subject,
      classRange: String(r.class_range || 'Class 10–12'),
      board: String(r.board || 'All'),
      curriculum: (String(r.board || 'All') as 'CBSE' | 'IGCSE' | 'All'),
      topic: String(r.topic || ''),
      difficulty: (String(r.difficulty || 'Beginner') as 'Beginner' | 'Intermediate' | 'Advanced'),
      mode: (String(r.mode || '2D') as '2D' | '3D' | 'Planned'),
      engineType: engineType || 'canvas_2d',
      rendererKey: catalogSpec?.rendererKey || encodedRenderer || fallbackRenderer,
      simPreset: catalogSpec?.rendererKey || encodedRenderer || fallbackRenderer,
      duration: String(r.duration || '15 min'),
      description: String(r.description || ''),
      formula: String(r.formula || ''),
      instructions: instructions.length > 0 ? instructions : catalogSpec?.instructions || [],
      conclusion: String(r.conclusion || catalogSpec?.conclusion || ''),
      controls: controls.length > 0 ? controls : catalogSpec?.controls || [],
      enabled: Number(r.enabled ?? 1) === 1,
      published: Number(r.published ?? 1) === 1,
      archived: Number(r.archived ?? 0) === 1,
      sortOrder: Number(r.sort_order ?? 99),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private async ensureSimulationsCatalogSynced() {
    const row = await this.db.prepare('SELECT COUNT(*) AS cnt FROM simulations_catalog').first<{ cnt: number }>();
    if (!row || Number(row.cnt) < VIRTUAL_LAB_56_SIMULATIONS.length) {
      await this.seedSimulationsCatalog(this.nowIso());
    }
  }

  async listSimulations(
    ctx: { role: ServerRole; uid: string },
    filters?: { subject?: string; classRange?: string; board?: string; mode?: string; difficulty?: string; search?: string }
  ) {
    await this.ensureSimulationsCatalogSynced();
    const isStaff =
      ctx.role === 'super_admin' || ctx.role === 'admin' || ctx.role === 'branch_manager' || ctx.role === 'teacher';
    const conds = ['COALESCE(archived, 0) = 0'];
    const args: string[] = [];
    if (!isStaff) {
      conds.push('enabled = 1 AND published = 1');
    }
    if (filters?.subject && filters.subject.toLowerCase() !== 'all') {
      conds.push('subject = ?');
      args.push(filters.subject);
    }
    if (filters?.board && filters.board.toLowerCase() !== 'all') {
      conds.push("(board = 'All' OR LOWER(board) = LOWER(?))");
      args.push(filters.board);
    }
    if (filters?.mode && filters.mode.toLowerCase() !== 'all') {
      conds.push('mode = ?');
      args.push(filters.mode);
    }
    if (filters?.difficulty && filters.difficulty.toLowerCase() !== 'all') {
      conds.push('difficulty = ?');
      args.push(filters.difficulty);
    }
    if (filters?.classRange && filters.classRange.toLowerCase() !== 'all') {
      conds.push('LOWER(class_range) LIKE ?');
      args.push(`%${filters.classRange.trim().toLowerCase()}%`);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      conds.push('(LOWER(title) LIKE ? OR LOWER(topic) LIKE ? OR LOWER(description) LIKE ? OR LOWER(formula) LIKE ?)');
      args.push(q, q, q, q);
    }
    const stmt = this.db.prepare(`SELECT * FROM simulations_catalog WHERE ${conds.join(' AND ')} ORDER BY sort_order ASC, title ASC`);
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    const simulations = (res.results || []).map((r) => this.mapSimulationRow(r));
    const obsRow = await this.db
      .prepare('SELECT COUNT(DISTINCT sim_id) AS cnt FROM simulation_observations WHERE user_uid = ?')
      .bind(ctx.uid)
      .first<{ cnt: number }>();
    return {
      simulations,
      stats: {
        total: simulations.length,
        physics: simulations.filter((s) => s.subject === 'Physics').length,
        chemistry: simulations.filter((s) => s.subject === 'Chemistry').length,
        biology: simulations.filter((s) => s.subject === 'Biology').length,
        mathematics: simulations.filter((s) => s.subject === 'Mathematics').length,
      },
      myObservedModulesCount: Number(obsRow?.cnt || 0),
    };
  }

  async getSimulationById(simulationId: string) {
    await this.ensureSimulationsCatalogSynced();
    const resolvedId = this.resolveSimulationIdAlias(simulationId);
    const row = await this.db
      .prepare('SELECT * FROM simulations_catalog WHERE sim_id = ? AND COALESCE(archived, 0) = 0')
      .bind(resolvedId)
      .first<Record<string, unknown>>();
    return row ? this.mapSimulationRow(row) : null;
  }

  async createSimulation(input: {
    title: string;
    subject: 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics';
    classRange: string;
    board?: string;
    topic?: string;
    difficulty?: 'Beginner' | 'Intermediate' | 'Advanced';
    mode?: '2D' | '3D';
    engineType?: string;
    rendererKey?: string;
    duration?: string;
    description: string;
    formula?: string;
    instructions?: string[];
    conclusion?: string;
    controls?: Array<{ key: string; label: string; min: number; max: number; step: number; defaultValue: number; unit: string }>;
  }) {
    const simId = this.generateId('sim');
    const now = this.nowIso();
    const fallbackRenderer =
      input.subject === 'Chemistry'
        ? 'h2o'
        : input.subject === 'Biology'
        ? 'cell'
        : input.subject === 'Mathematics'
        ? 'quadratic_graph'
        : 'solenoid';
    const baseEngine = input.engineType || (input.mode === '3D' ? 'three_js' : 'canvas_2d');
    const storedEngine = input.rendererKey ? `${baseEngine}:${input.rendererKey}` : `${baseEngine}:${fallbackRenderer}`;
    await this.db
      .prepare(
        `INSERT INTO simulations_catalog (
          sim_id, title, subject, class_range, board, topic, difficulty, mode, engine_type,
          duration, description, formula, instructions_json, conclusion, controls_json,
          enabled, published, archived, sort_order, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, 90, ?)`
      )
      .bind(
        simId,
        input.title.trim().slice(0, 180),
        input.subject,
        String(input.classRange || 'Class 10–12').slice(0, 40),
        String(input.board || 'All').slice(0, 40),
        String(input.topic || input.subject).slice(0, 80),
        input.difficulty || 'Intermediate',
        input.mode === '3D' ? '3D' : '2D',
        storedEngine,
        String(input.duration || '15 min').slice(0, 30),
        String(input.description || '').trim().slice(0, 600),
        String(input.formula || '').trim().slice(0, 200),
        JSON.stringify(
          Array.isArray(input.instructions) && input.instructions.length > 0
            ? input.instructions
            : [
                'Adjust interactive laboratory parameters using sliders.',
                'Inspect diagram / 3D geometry updates in real time.',
                'Record quantitative findings into your Lab Notebook.',
              ]
        ),
        String(input.conclusion || 'Record and compare simulated parameter measurements against theoretical predictions.').slice(0, 600),
        JSON.stringify(
          Array.isArray(input.controls) && input.controls.length > 0
            ? input.controls
            : [{ key: 'param1', label: 'Primary Parameter', min: 1, max: 100, step: 5, defaultValue: 50, unit: 'u' }]
        ),
        now
      )
      .run();
    return (await this.getSimulationById(simId))!;
  }

  async updateSimulation(
    simulationId: string,
    patch: Partial<{
      enabled: boolean;
      published: boolean;
      archived: boolean;
      title: string;
      description: string;
      formula: string;
    }>
  ) {
    await this.ensureSimulationsCatalogSynced();
    const resolvedId = this.resolveSimulationIdAlias(simulationId);
    const existing = await this.getSimulationById(resolvedId);
    if (!existing) return null;
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE simulations_catalog
         SET enabled = ?, published = ?, archived = ?, title = ?, description = ?, formula = ?, updated_at = ?
         WHERE sim_id = ?`
      )
      .bind(
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.published !== undefined ? (patch.published ? 1 : 0) : existing.published ? 1 : 0,
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0,
        patch.title !== undefined ? patch.title.trim().slice(0, 180) : existing.title,
        patch.description !== undefined ? patch.description.trim().slice(0, 600) : existing.description,
        patch.formula !== undefined ? patch.formula.trim().slice(0, 200) : existing.formula,
        now,
        resolvedId
      )
      .run();
    return (await this.getSimulationById(resolvedId))!;
  }

  async listSimulationObservations(
    userCtx: { uid: string; role: ServerRole },
    simulationId?: string
  ) {
    const isStaff =
      userCtx.role === 'super_admin' ||
      userCtx.role === 'admin' ||
      userCtx.role === 'branch_manager' ||
      userCtx.role === 'teacher';
    const conds: string[] = [];
    const args: string[] = [];
    if (simulationId) {
      conds.push('sim_id = ?');
      args.push(this.resolveSimulationIdAlias(simulationId));
    }
    if (!isStaff) {
      conds.push('user_uid = ?');
      args.push(userCtx.uid);
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM simulation_observations ${whereClause} ORDER BY created_at DESC LIMIT 120`);
    const res = args.length ? await stmt.bind(...args).all<Record<string, unknown>>() : await stmt.all<Record<string, unknown>>();
    return (res.results || []).map((r) => {
      let parameters: Record<string, number | string> = {};
      try {
        parameters = JSON.parse(String(r.parameters_json || '{}')) as Record<string, number | string>;
      } catch {
        parameters = {};
      }
      return {
        obsId: String(r.obs_id),
        simulationId: String(r.sim_id),
        userUid: String(r.user_uid),
        userName: String(r.user_name || 'Scholar'),
        parameters,
        observationText: String(r.observation_text || ''),
        createdAt: String(r.created_at || ''),
      };
    });
  }

  async saveSimulationObservation(
    simulationId: string,
    userCtx: { uid: string; displayName: string },
    input: { observationText: string; parameters?: Record<string, number | string> }
  ) {
    const resolvedId = this.resolveSimulationIdAlias(simulationId);
    const sim = await this.getSimulationById(resolvedId);
    if (!sim) {
      throw Object.assign(new Error('Simulation module not found.'), { statusCode: 404 });
    }
    const obsId = this.generateId('simobs');
    const now = this.nowIso();
    const safeText = input.observationText.trim().slice(0, 1500);
    const safeParams = input.parameters && typeof input.parameters === 'object' ? input.parameters : {};
    await this.db
      .prepare(
        `INSERT INTO simulation_observations (obs_id, sim_id, user_uid, user_name, parameters_json, observation_text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(obsId, resolvedId, userCtx.uid, userCtx.displayName.slice(0, 120), JSON.stringify(safeParams), safeText, now)
      .run();
    return {
      obsId,
      simulationId: resolvedId,
      userUid: userCtx.uid,
      userName: userCtx.displayName,
      parameters: safeParams,
      observationText: safeText,
      createdAt: now,
    };
  }

  // =========================================================================
  // PHASE 7: ANNOUNCEMENTS SCHEDULER, IN-APP NOTIFICATIONS & HOMEPAGE CMS
  // =========================================================================

  private isSafePublicOrAssetUrl(raw: string | undefined | null): boolean {
    if (!raw || !raw.trim()) return true;
    const val = raw.trim();
    if (val.startsWith('/') || val.startsWith('#')) return !val.startsWith('//');
    try {
      const u = new URL(val);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      return false;
    }
  }

  private buildWhatsAppShareText(title: string, category: string, branchId: string, eventDate: string | null, body: string): string {
    const branchLabel = branchId === 'all' ? 'All ERI Branches' : branchId.toUpperCase();
    const parts = [
      `*Education Revolution Institute — ${category}*`,
      `*${title}*`,
      eventDate ? `Date: ${eventDate}` : null,
      `Branch: ${branchLabel}`,
      '',
      body,
    ].filter(Boolean);
    return parts.join('\n');
  }

  private mapAnnouncementV2Row(r: Record<string, unknown>, nowIso: string) {
    const pubStatus = String(r.publish_status || 'published') === 'draft' ? ('draft' as const) : ('published' as const);
    const pubAt = r.publish_at ? String(r.publish_at) : null;
    const expAt = r.expires_at ? String(r.expires_at) : null;
    let scheduleState: 'active' | 'scheduled' | 'expired' | 'draft' = 'active';
    if (pubStatus === 'draft') scheduleState = 'draft';
    else if (pubAt && pubAt > nowIso) scheduleState = 'scheduled';
    else if (expAt && expAt < nowIso) scheduleState = 'expired';
    const title = String(r.title || '');
    const category = String(r.category || 'General');
    const branchId = String(r.branch_id || 'all');
    const eventDate = r.event_date ? String(r.event_date) : null;
    const body = String(r.body || '');

    return {
      announcementId: String(r.announcement_id),
      title,
      category,
      body,
      posterUrl: String(r.poster_url || ''),
      branchId,
      classLevel: String(r.class_level || 'All'),
      batchId: String(r.batch_id || 'all'),
      audience: String(r.audience || 'all') as 'all' | 'student' | 'teacher' | 'public',
      pinned: Boolean(r.pinned),
      publishStatus: pubStatus,
      publishAt: pubAt,
      eventDate,
      expiresAt: expAt,
      ctaLabel: String(r.cta_label || ''),
      ctaUrl: String(r.cta_url || ''),
      authorUid: String(r.author_uid || ''),
      authorName: String(r.author_name || 'ERI Faculty'),
      scheduleState,
      whatsappShareText: this.buildWhatsAppShareText(title, category, branchId, eventDate, body),
      archived: Boolean(r.archived),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapSiteCmsItemRow(r: Record<string, unknown>) {
    let meta: Record<string, string | number | boolean> = {};
    try {
      meta = JSON.parse(String(r.meta_json || '{}')) as Record<string, string | number | boolean>;
    } catch {
      meta = {};
    }
    return {
      itemId: String(r.item_id),
      sectionType: String(r.section_type || 'faq') as 'testimonial' | 'event' | 'gallery' | 'faq' | 'important_link',
      title: String(r.title || ''),
      subtitle: String(r.subtitle || ''),
      body: String(r.body || ''),
      meta,
      imageUrl: String(r.image_url || ''),
      linkUrl: String(r.link_url || ''),
      published: Boolean(r.published),
      sortOrder: Number(r.sort_order || 0),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  async listAnnouncementsV2(
    viewer: { uid: string; role: ServerRole; branchId?: string },
    filters?: { includeScheduled?: boolean; category?: string; branchId?: string }
  ) {
    const now = this.nowIso();
    const isStaff =
      viewer.role === 'super_admin' ||
      viewer.role === 'admin' ||
      viewer.role === 'branch_manager' ||
      viewer.role === 'teacher';
    const wantScheduled = isStaff && Boolean(filters?.includeScheduled);

    const conds: string[] = ['archived = 0'];
    const args: string[] = [];

    if (!wantScheduled) {
      conds.push("publish_status = 'published'");
      conds.push("(publish_at IS NULL OR publish_at = '' OR publish_at <= ?)");
      args.push(now);
      conds.push("(expires_at IS NULL OR expires_at = '' OR expires_at >= ?)");
      args.push(now);
    }

    if (filters?.category && filters.category !== 'All') {
      conds.push('category = ?');
      args.push(filters.category);
    }

    if (filters?.branchId && filters.branchId !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(filters.branchId);
    } else if (!isStaff && viewer.branchId && viewer.branchId !== 'all') {
      conds.push("(branch_id = 'all' OR branch_id = ?)");
      args.push(viewer.branchId);
    }

    if (!isStaff) {
      const targetAudiences =
        viewer.role === 'international_student' || viewer.role === 'student'
          ? "('all', 'public', 'student')"
          : "('all', 'public')";
      conds.push(`audience IN ${targetAudiences}`);
    }

    const stmt = this.db.prepare(
      `SELECT * FROM announcements_v2 WHERE ${conds.join(' AND ')} ORDER BY pinned DESC, created_at DESC`
    );
    const res = args.length
      ? await stmt.bind(...args).all<Record<string, unknown>>()
      : await stmt.all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapAnnouncementV2Row(r, now));
  }

  private async dispatchInAppNotificationsForAnnouncement(ann: {
    title: string;
    body: string;
    category: string;
    branchId: string;
    audience: string;
    authorUid: string;
  }) {
    const now = this.nowIso();
    const usersRes = await this.db
      .prepare("SELECT uid, role, branch_id, email FROM auth_accounts WHERE account_status = 'active'")
      .all<{ uid: string; role: string; branch_id: string; email?: string | null }>();

    const stmts = [];
    const recipientEmails: string[] = [];

    for (const u of usersRes.results || []) {
      if (u.uid === ann.authorUid) continue;
      if (ann.branchId !== 'all' && u.branch_id !== ann.branchId && u.role !== 'super_admin' && u.role !== 'admin') continue;
      if (ann.audience === 'student' && u.role !== 'student' && u.role !== 'international_student') continue;
      if (ann.audience === 'teacher' && u.role !== 'teacher') continue;

      const notifId = this.generateId('notif_inapp');
      const linkRoute =
        u.role === 'teacher'
          ? 'teacher'
          : u.role === 'super_admin' || u.role === 'admin' || u.role === 'branch_manager'
          ? 'admin'
          : 'student';
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO in_app_notifications (notif_id, target_uid, target_role, branch_id, title, body, category, link_route, is_read, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .bind(
            notifId,
            u.uid,
            u.role,
            ann.branchId,
            ann.title.slice(0, 180),
            ann.body.slice(0, 500),
            ann.category.toLowerCase().includes('event') ? 'event' : 'announcement',
            linkRoute,
            now
          )
      );
      if (u.email && u.email.includes('@')) {
        recipientEmails.push(u.email.trim());
      }
    }

    if (stmts.length > 0) {
      await this.db.batch(stmts);
    }

    return { notifiedCount: stmts.length, recipientEmails };
  }

  async createAnnouncementV2(
    actor: { uid: string; displayName: string },
    input: {
      title: string;
      category?: string;
      body: string;
      posterUrl?: string;
      branchId?: string;
      classLevel?: string;
      batchId?: string;
      audience?: 'all' | 'student' | 'teacher' | 'public';
      pinned?: boolean;
      publishStatus?: 'published' | 'draft';
      publishAt?: string | null;
      eventDate?: string | null;
      expiresAt?: string | null;
      ctaLabel?: string;
      ctaUrl?: string;
    }
  ) {
    if (!input.title?.trim() || !input.body?.trim()) {
      throw Object.assign(new Error('Announcement title and message body are required.'), { statusCode: 400 });
    }
    if (!this.isSafePublicOrAssetUrl(input.posterUrl) || !this.isSafePublicOrAssetUrl(input.ctaUrl)) {
      throw Object.assign(new Error('Invalid URL protocol in announcement attachment or link.'), { statusCode: 400 });
    }
    const announcementId = this.generateId('annv2');
    const now = this.nowIso();
    const publishStatus = input.publishStatus === 'draft' ? 'draft' : 'published';
    const branchId = String(input.branchId || 'all');
    const audience = input.audience || 'all';
    const category = String(input.category || 'Institute Notice').slice(0, 60);
    const publishAt = input.publishAt ? String(input.publishAt).trim() : null;
    const eventDate = input.eventDate ? String(input.eventDate).trim() : null;
    const expiresAt = input.expiresAt ? String(input.expiresAt).trim() : null;

    await this.db
      .prepare(
        `INSERT INTO announcements_v2 (
          announcement_id, title, category, body, poster_url, branch_id, class_level, batch_id, audience,
          pinned, publish_status, publish_at, event_date, expires_at, cta_label, cta_url,
          author_uid, author_name, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(
        announcementId,
        input.title.trim().slice(0, 180),
        category,
        input.body.trim().slice(0, 3000),
        String(input.posterUrl || '').trim(),
        branchId,
        String(input.classLevel || 'All'),
        String(input.batchId || 'all'),
        audience,
        input.pinned ? 1 : 0,
        publishStatus,
        publishAt,
        eventDate,
        expiresAt,
        String(input.ctaLabel || '').trim().slice(0, 60),
        String(input.ctaUrl || '').trim().slice(0, 300),
        actor.uid,
        actor.displayName.slice(0, 120),
        now,
        now
      )
      .run();

    const isLiveNow = publishStatus === 'published' && (!publishAt || publishAt <= now) && (!expiresAt || expiresAt >= now);
    const dispatch = isLiveNow
      ? await this.dispatchInAppNotificationsForAnnouncement({
          title: input.title.trim(),
          body: input.body.trim(),
          category,
          branchId,
          audience,
          authorUid: actor.uid,
        })
      : { notifiedCount: 0, recipientEmails: [] as string[] };

    const row = await this.db
      .prepare('SELECT * FROM announcements_v2 WHERE announcement_id = ?')
      .bind(announcementId)
      .first<Record<string, unknown>>();
    const announcement = this.mapAnnouncementV2Row(row!, now);
    return {
      announcement,
      notifiedCount: dispatch.notifiedCount,
      recipientEmails: dispatch.recipientEmails,
      whatsappShareText: announcement.whatsappShareText,
    };
  }

  async updateAnnouncementV2(
    announcementId: string,
    patch: Partial<{
      title: string;
      category: string;
      body: string;
      branchId: string;
      audience: 'all' | 'student' | 'teacher' | 'public';
      pinned: boolean;
      publishStatus: 'published' | 'draft';
      publishAt: string | null;
      eventDate: string | null;
      expiresAt: string | null;
    }>
  ) {
    const existing = await this.db
      .prepare('SELECT * FROM announcements_v2 WHERE announcement_id = ? AND archived = 0')
      .bind(announcementId)
      .first<Record<string, unknown>>();
    if (!existing) return null;

    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE announcements_v2
         SET title = ?, category = ?, body = ?, branch_id = ?, audience = ?,
             pinned = ?, publish_status = ?, publish_at = ?, event_date = ?, expires_at = ?, updated_at = ?
         WHERE announcement_id = ?`
      )
      .bind(
        patch.title !== undefined ? patch.title.trim().slice(0, 180) : String(existing.title),
        patch.category !== undefined ? patch.category.trim().slice(0, 60) : String(existing.category),
        patch.body !== undefined ? patch.body.trim().slice(0, 3000) : String(existing.body),
        patch.branchId !== undefined ? patch.branchId : String(existing.branch_id),
        patch.audience !== undefined ? patch.audience : String(existing.audience),
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : Number(existing.pinned),
        patch.publishStatus !== undefined ? patch.publishStatus : String(existing.publish_status),
        patch.publishAt !== undefined ? patch.publishAt : (existing.publish_at as string | null),
        patch.eventDate !== undefined ? patch.eventDate : (existing.event_date as string | null),
        patch.expiresAt !== undefined ? patch.expiresAt : (existing.expires_at as string | null),
        now,
        announcementId
      )
      .run();

    const updated = await this.db
      .prepare('SELECT * FROM announcements_v2 WHERE announcement_id = ?')
      .bind(announcementId)
      .first<Record<string, unknown>>();
    return this.mapAnnouncementV2Row(updated!, now);
  }

  async deleteAnnouncementV2(announcementId: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE announcements_v2 SET archived = 1, updated_at = ? WHERE announcement_id = ?')
      .bind(this.nowIso(), announcementId)
      .run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async listInAppNotifications(uid: string, unreadOnly = false) {
    const sql = unreadOnly
      ? 'SELECT * FROM in_app_notifications WHERE target_uid = ? AND is_read = 0 ORDER BY created_at DESC LIMIT 60'
      : 'SELECT * FROM in_app_notifications WHERE target_uid = ? ORDER BY created_at DESC LIMIT 60';
    const res = await this.db.prepare(sql).bind(uid).all<Record<string, unknown>>();
    const unreadRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM in_app_notifications WHERE target_uid = ? AND is_read = 0')
      .bind(uid)
      .first<{ cnt: number }>();

    return {
      notifications: (res.results || []).map((r) => ({
        notifId: String(r.notif_id),
        targetUid: String(r.target_uid),
        targetRole: r.target_role ? String(r.target_role) : null,
        branchId: r.branch_id ? String(r.branch_id) : null,
        title: String(r.title || ''),
        body: String(r.body || ''),
        category: String(r.category || 'announcement'),
        linkRoute: r.link_route ? String(r.link_route) : null,
        isRead: Boolean(r.is_read),
        createdAt: String(r.created_at || ''),
      })),
      unreadCount: Number(unreadRow?.cnt || 0),
    };
  }

  async markInAppNotificationsRead(uid: string, notifIds?: string[] | 'all') {
    if (Array.isArray(notifIds) && notifIds.length > 0) {
      await this.db.batch(
        notifIds.map((id) =>
          this.db
            .prepare('UPDATE in_app_notifications SET is_read = 1 WHERE target_uid = ? AND notif_id = ?')
            .bind(uid, String(id))
        )
      );
    } else {
      await this.db.prepare('UPDATE in_app_notifications SET is_read = 1 WHERE target_uid = ?').bind(uid).run();
    }
    const unreadRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM in_app_notifications WHERE target_uid = ? AND is_read = 0')
      .bind(uid)
      .first<{ cnt: number }>();
    return { updated: true, unreadCount: Number(unreadRow?.cnt || 0) };
  }

  async listSiteCmsItems(sectionType?: string, includeDrafts = false) {
    const conds: string[] = [];
    const args: string[] = [];
    if (sectionType && sectionType !== 'all') {
      conds.push('section_type = ?');
      args.push(sectionType);
    }
    if (!includeDrafts) {
      conds.push('published = 1');
    }
    const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = this.db.prepare(`SELECT * FROM site_cms_items ${whereClause} ORDER BY sort_order ASC, created_at DESC`);
    const res = args.length
      ? await stmt.bind(...args).all<Record<string, unknown>>()
      : await stmt.all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapSiteCmsItemRow(r));
  }

  async createSiteCmsItem(input: {
    sectionType: 'testimonial' | 'event' | 'gallery' | 'faq' | 'important_link';
    title: string;
    subtitle?: string;
    body?: string;
    meta?: Record<string, string | number | boolean>;
    imageUrl?: string;
    linkUrl?: string;
    published?: boolean;
    sortOrder?: number;
  }) {
    if (!input.title?.trim()) {
      throw Object.assign(new Error('CMS item title is required.'), { statusCode: 400 });
    }
    if (!this.isSafePublicOrAssetUrl(input.imageUrl) || !this.isSafePublicOrAssetUrl(input.linkUrl)) {
      throw Object.assign(new Error('Invalid image or destination URL.'), { statusCode: 400 });
    }
    const allowedTypes = ['testimonial', 'event', 'gallery', 'faq', 'important_link'];
    if (!allowedTypes.includes(input.sectionType)) {
      throw Object.assign(new Error('Invalid CMS sectionType.'), { statusCode: 400 });
    }
    const itemId = this.generateId('cms');
    const now = this.nowIso();
    await this.db
      .prepare(
        `INSERT INTO site_cms_items (
          item_id, section_type, title, subtitle, body, meta_json, image_url, link_url, published, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        itemId,
        input.sectionType,
        input.title.trim().slice(0, 180),
        String(input.subtitle || '').trim().slice(0, 180),
        String(input.body || '').trim().slice(0, 2000),
        JSON.stringify(input.meta || {}),
        String(input.imageUrl || '').trim().slice(0, 400),
        String(input.linkUrl || '').trim().slice(0, 400),
        input.published === false ? 0 : 1,
        Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 10,
        now,
        now
      )
      .run();
    const row = await this.db
      .prepare('SELECT * FROM site_cms_items WHERE item_id = ?')
      .bind(itemId)
      .first<Record<string, unknown>>();
    return this.mapSiteCmsItemRow(row!);
  }

  async updateSiteCmsItem(
    itemId: string,
    patch: Partial<{
      title: string;
      subtitle: string;
      body: string;
      imageUrl: string;
      linkUrl: string;
      published: boolean;
      sortOrder: number;
      meta: Record<string, string | number | boolean>;
    }>
  ) {
    const existing = await this.db
      .prepare('SELECT * FROM site_cms_items WHERE item_id = ?')
      .bind(itemId)
      .first<Record<string, unknown>>();
    if (!existing) return null;
    if (!this.isSafePublicOrAssetUrl(patch.imageUrl) || !this.isSafePublicOrAssetUrl(patch.linkUrl)) {
      throw Object.assign(new Error('Invalid image or destination URL.'), { statusCode: 400 });
    }
    const now = this.nowIso();
    await this.db
      .prepare(
        `UPDATE site_cms_items
         SET title = ?, subtitle = ?, body = ?, meta_json = ?, image_url = ?, link_url = ?, published = ?, sort_order = ?, updated_at = ?
         WHERE item_id = ?`
      )
      .bind(
        patch.title !== undefined ? patch.title.trim().slice(0, 180) : String(existing.title),
        patch.subtitle !== undefined ? patch.subtitle.trim().slice(0, 180) : String(existing.subtitle),
        patch.body !== undefined ? patch.body.trim().slice(0, 2000) : String(existing.body),
        patch.meta !== undefined ? JSON.stringify(patch.meta) : String(existing.meta_json || '{}'),
        patch.imageUrl !== undefined ? patch.imageUrl.trim().slice(0, 400) : String(existing.image_url),
        patch.linkUrl !== undefined ? patch.linkUrl.trim().slice(0, 400) : String(existing.link_url),
        patch.published !== undefined ? (patch.published ? 1 : 0) : Number(existing.published),
        patch.sortOrder !== undefined ? Number(patch.sortOrder) : Number(existing.sort_order),
        now,
        itemId
      )
      .run();
    const row = await this.db
      .prepare('SELECT * FROM site_cms_items WHERE item_id = ?')
      .bind(itemId)
      .first<Record<string, unknown>>();
    return this.mapSiteCmsItemRow(row!);
  }

  async deleteSiteCmsItem(itemId: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM site_cms_items WHERE item_id = ?').bind(itemId).run();
    return Number(res.meta?.changes || 0) > 0;
  }

  async listSiteSectionVisibility() {
    const res = await this.db
      .prepare('SELECT * FROM site_section_visibility ORDER BY sort_order ASC')
      .all<Record<string, unknown>>();
    return (res.results || []).map((v) => ({
      sectionKey: String(v.section_key),
      label: String(v.label || ''),
      visible: Boolean(v.visible),
      sortOrder: Number(v.sort_order || 0),
      updatedAt: String(v.updated_at || ''),
    }));
  }

  async updateSiteSectionVisibility(
    sections: Array<{ sectionKey: string; visible: boolean; sortOrder?: number; label?: string }>
  ) {
    const now = this.nowIso();
    await this.db.batch(
      sections.map((s) =>
        this.db
          .prepare(
            `UPDATE site_section_visibility
             SET visible = ?, sort_order = COALESCE(?, sort_order), label = COALESCE(?, label), updated_at = ?
             WHERE section_key = ?`
          )
          .bind(
            s.visible ? 1 : 0,
            s.sortOrder !== undefined ? Number(s.sortOrder) : null,
            s.label ? s.label.trim().slice(0, 120) : null,
            now,
            String(s.sectionKey)
          )
      )
    );
    return this.listSiteSectionVisibility();
  }

  // =========================================================================
  // PHASE 8: DATE-FILTERED ANALYTICS & CSV EXPORTS (ROLE-SCOPED)
  // =========================================================================

  async getAnalyticsOverview(
    viewer: { role: ServerRole; branchId: ServerBranchId; branchScope: ServerBranchScope },
    filters?: { from?: string; to?: string; branchId?: string }
  ) {
    const isTeacher = viewer.role === 'teacher';
    const isRestrictedManager = viewer.role === 'branch_manager' && viewer.branchScope !== 'all';

    if (
      isRestrictedManager &&
      filters?.branchId &&
      filters.branchId !== 'all' &&
      filters.branchId !== viewer.branchId
    ) {
      throw Object.assign(new Error('Branch Manager analytics access is restricted to your assigned branch.'), {
        statusCode: 403,
      });
    }

    const effectiveBranch = isRestrictedManager
      ? viewer.branchId
      : isTeacher
      ? filters?.branchId && filters.branchId !== 'all'
        ? filters.branchId
        : viewer.branchId || 'all'
      : filters?.branchId && filters.branchId !== 'all'
      ? filters.branchId
      : 'all';

    const today = new Date();
    const defaultTo = today.toISOString().slice(0, 10);
    const defaultFrom = new Date(today.getTime() - 30 * 86400000).toISOString().slice(0, 10);
    const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(filters?.from || '') ? filters!.from! : defaultFrom;
    const toDate = /^\d{4}-\d{2}-\d{2}$/.test(filters?.to || '') ? filters!.to! : defaultTo;
    const fromIso = `${fromDate}T00:00:00.000Z`;
    const toIso = `${toDate}T23:59:59.999Z`;

    const branchCond = effectiveBranch === 'all' ? '' : ' AND branch_id = ?';
    const branchArg = effectiveBranch === 'all' ? [] : [effectiveBranch];

    const attRes = await this.db
      .prepare(
        `SELECT date_key, branch_id, batch_id, student_id, student_name, status
         FROM attendance_records
         WHERE date_key >= ? AND date_key <= ?${branchCond}
         ORDER BY date_key DESC, student_name ASC
         LIMIT 500`
      )
      .bind(fromDate, toDate, ...branchArg)
      .all<Record<string, unknown>>();
    const attRows = attRes.results || [];

    const presentCount = attRows.filter((r) => r.status === 'Present').length;
    const absentCount = attRows.filter((r) => r.status === 'Absent').length;
    const lateCount = attRows.filter((r) => r.status === 'Late').length;
    const attendanceRatePct =
      attRows.length > 0 ? Math.round(((presentCount + lateCount) / attRows.length) * 100) : 0;

    const examRes = await this.db
      .prepare(
        `SELECT attempt_id, exam_id, student_id, student_uid, student_name, branch_id, mode, total_score, max_score, submitted_at, started_at
         FROM exam_attempts
         WHERE status IN ('submitted', 'graded', 'evaluated')
           AND COALESCE(submitted_at, started_at) >= ? AND COALESCE(submitted_at, started_at) <= ?${branchCond}
         ORDER BY COALESCE(submitted_at, started_at) DESC
         LIMIT 500`
      )
      .bind(fromIso, toIso, ...branchArg)
      .all<Record<string, unknown>>();
    const examRows = examRes.results || [];

    const examPcts = examRows.map((e) => {
      const total = Number(e.total_score || 0);
      const max = Number(e.max_score || 0);
      return max > 0 ? Math.round((total / max) * 100) : 0;
    });
    const avgExamPct =
      examPcts.length > 0 ? Math.round(examPcts.reduce((a, b) => a + b, 0) / examPcts.length) : 0;

    const stuStmt = this.db.prepare(
      `SELECT student_id, uid, full_name, batch_id, branch_id, class_id
       FROM students
       WHERE COALESCE(archived, 0) = 0${effectiveBranch === 'all' ? '' : ' AND branch_id = ?'}
       ORDER BY full_name ASC
       LIMIT 300`
    );
    const stuRes = branchArg.length
      ? await stuStmt.bind(...branchArg).all<Record<string, unknown>>()
      : await stuStmt.all<Record<string, unknown>>();
    const studentsRows = stuRes.results || [];

    const vidRes = await this.db
      .prepare(
        `SELECT user_uid, progress_pct FROM video_progress_v2
         WHERE updated_at >= ? AND updated_at <= ?`
      )
      .bind(fromIso, toIso)
      .all<{ user_uid: string; progress_pct: number }>();
    const vidRows = vidRes.results || [];

    const videoByUid = new Map<string, number[]>();
    for (const v of vidRows) {
      const list = videoByUid.get(v.user_uid) || [];
      list.push(Number(v.progress_pct || 0));
      videoByUid.set(v.user_uid, list);
    }
    const allVidVals = vidRows.map((v) => Number(v.progress_pct || 0));
    const avgVideoCompletionPct =
      allVidVals.length > 0 ? Math.round(allVidVals.reduce((a, b) => a + b, 0) / allVidVals.length) : 0;

    const obsRow = await this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM simulation_observations WHERE created_at >= ? AND created_at <= ?`)
      .bind(fromIso, toIso)
      .first<{ cnt: number }>();

    const liveStmt = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM live_classes_v2
       WHERE COALESCE(archived, 0) = 0 AND status IN ('scheduled', 'live')${
         effectiveBranch === 'all' ? '' : " AND (branch_id = 'all' OR branch_id = ?)"
       }`
    );
    const liveRow = branchArg.length
      ? await liveStmt.bind(...branchArg).first<{ cnt: number }>()
      : await liveStmt.first<{ cnt: number }>();

    const studentRiskRoster = studentsRows.map((s) => {
      const sid = String(s.student_id);
      const suid = s.uid ? String(s.uid) : '';
      const sAtt = attRows.filter((a) => String(a.student_id) === sid);
      const sPresent = sAtt.filter((a) => a.status === 'Present' || a.status === 'Late').length;
      const attPct = sAtt.length > 0 ? Math.round((sPresent / sAtt.length) * 100) : null;

      const sEx = examRows.filter((e) => String(e.student_id || '') === sid || (suid && String(e.student_uid) === suid));
      const avgExPct =
        sEx.length > 0
          ? Math.round(
              sEx.reduce((acc, e) => {
                const m = Number(e.max_score || 0);
                return acc + (m > 0 ? (Number(e.total_score || 0) / m) * 100 : 0);
              }, 0) / sEx.length
            )
          : null;

      const sVid = suid ? videoByUid.get(suid) || [] : [];
      const vidPct = sVid.length > 0 ? Math.round(sVid.reduce((a, b) => a + b, 0) / sVid.length) : null;

      const attRisk = attPct !== null ? Math.max(0, 100 - attPct) : 0;
      const examRisk = avgExPct !== null ? Math.max(0, 100 - avgExPct) : 0;
      const vidRisk = vidPct !== null ? Math.max(0, 100 - vidPct) : 0;
      const riskScore =
        attPct === null && avgExPct === null && vidPct === null
          ? 0
          : Math.round(attRisk * 0.45 + examRisk * 0.35 + vidRisk * 0.2);
      const riskLevel: 'Critical' | 'Moderate' | 'On Track' =
        riskScore >= 60 ? 'Critical' : riskScore >= 30 ? 'Moderate' : 'On Track';

      return {
        studentId: sid,
        fullName: String(s.full_name || 'Scholar'),
        batchId: String(s.batch_id || 'Unassigned'),
        branchId: String(s.branch_id || effectiveBranch),
        classId: String(s.class_id || 'Class'),
        attendancePct: attPct,
        avgExamPct: avgExPct,
        videoPct: vidPct,
        riskScore,
        riskLevel,
      };
    });

    const batchIds = Array.from(
      new Set([
        ...attRows.map((a) => String(a.batch_id || 'Unassigned')),
        ...studentsRows.map((s) => String(s.batch_id || 'Unassigned')),
      ])
    ).filter(Boolean);

    const batchMetrics = batchIds.map((bid) => {
      const bAtt = attRows.filter((a) => String(a.batch_id) === bid);
      const bPres = bAtt.filter((a) => a.status === 'Present' || a.status === 'Late').length;
      const bStudents = studentRiskRoster.filter((s) => s.batchId === bid);
      const examVals = bStudents.map((s) => s.avgExamPct).filter((v): v is number => v !== null);
      return {
        batchId: bid,
        branchId: String(bStudents[0]?.branchId || bAtt[0]?.branch_id || effectiveBranch),
        attendanceCount: bAtt.length,
        attendanceRatePct: bAtt.length > 0 ? Math.round((bPres / bAtt.length) * 100) : 0,
        avgExamPct: examVals.length > 0 ? Math.round(examVals.reduce((a, b) => a + b, 0) / examVals.length) : 0,
        riskCount: bStudents.filter((s) => s.riskLevel !== 'On Track').length,
      };
    });

    const exportsBase: {
      attendanceRows: Array<{
        dateKey: string;
        branchId: string;
        batchId: string;
        studentId: string;
        studentName: string;
        status: string;
      }>;
      examRows: Array<{
        attemptId: string;
        examId: string;
        studentId: string;
        studentName: string;
        branchId: string;
        mode: string;
        totalScore: number;
        maxScore: number;
        percentage: number;
        submittedAt: string;
      }>;
      feeRows?: Array<{
        ledgerId: string;
        studentId: string;
        branchId: string;
        billingLabel: string;
        netAmount: number;
        paidAmount: number;
        dueAmount: number;
        status: string;
        receiptNo: string;
        createdAt: string;
      }>;
    } = {
      attendanceRows: attRows.map((r) => ({
        dateKey: String(r.date_key),
        branchId: String(r.branch_id),
        batchId: String(r.batch_id),
        studentId: String(r.student_id),
        studentName: String(r.student_name),
        status: String(r.status),
      })),
      examRows: examRows.map((e) => {
        const totalScore = Number(e.total_score || 0);
        const maxScore = Number(e.max_score || 0);
        return {
          attemptId: String(e.attempt_id),
          examId: String(e.exam_id),
          studentId: String(e.student_id || e.student_uid),
          studentName: String(e.student_name),
          branchId: String(e.branch_id),
          mode: String(e.mode),
          totalScore,
          maxScore,
          percentage: maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0,
          submittedAt: String(e.submitted_at || e.started_at || ''),
        };
      }),
    };

    let financialSummary: {
      totalBilled: number;
      totalCollected: number;
      totalDue: number;
      receiptCount: number;
    } | null = null;

    // Strict Teacher Zero-Financial Privacy
    if (!isTeacher) {
      const ledgerRes = await this.db
        .prepare(
          `SELECT ledger_id, student_id, branch_id, billing_label, net_amount, paid_amount, due_amount, status, receipt_no, created_at
           FROM fee_ledger
           WHERE COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) <= ?${branchCond}
           ORDER BY created_at DESC
           LIMIT 500`
        )
        .bind(fromIso, toIso, ...branchArg)
        .all<Record<string, unknown>>();
      const ledgerRows = ledgerRes.results || [];

      financialSummary = {
        totalBilled: ledgerRows.reduce((a, r) => a + Number(r.net_amount || 0), 0),
        totalCollected: ledgerRows.reduce((a, r) => a + Number(r.paid_amount || 0), 0),
        totalDue: ledgerRows.reduce((a, r) => a + Number(r.due_amount || 0), 0),
        receiptCount: ledgerRows.filter((r) => Boolean(r.receipt_no)).length,
      };
      exportsBase.feeRows = ledgerRows.map((r) => ({
        ledgerId: String(r.ledger_id),
        studentId: String(r.student_id),
        branchId: String(r.branch_id),
        billingLabel: String(r.billing_label),
        netAmount: Number(r.net_amount || 0),
        paidAmount: Number(r.paid_amount || 0),
        dueAmount: Number(r.due_amount || 0),
        status: String(r.status),
        receiptNo: String(r.receipt_no || ''),
        createdAt: String(r.created_at),
      }));
    }

    return {
      range: { from: fromDate, to: toDate, branchId: effectiveBranch },
      roleView: isTeacher ? ('academic_only' as const) : ('financial_and_academic' as const),
      summary: {
        attendanceTotal: attRows.length,
        presentCount,
        absentCount,
        lateCount,
        attendanceRatePct,
        examAttemptCount: examRows.length,
        avgExamPct,
        activeVideoLearners: videoByUid.size,
        avgVideoCompletionPct,
        labObservationsCount: Number(obsRow?.cnt || 0),
        activeLiveSessionsCount: Number(liveRow?.cnt || 0),
      },
      financialSummary,
      batchMetrics,
      studentRiskRoster,
      exports: exportsBase,
    };
  }
}
