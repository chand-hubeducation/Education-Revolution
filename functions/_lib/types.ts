export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{ success: boolean; meta: { changes?: number } & Record<string, unknown>; results?: T[] }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta: Record<string, unknown> }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<{ results?: T[]; success: boolean }>>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface CloudflareEnv {
  DB?: D1Database;
  ASSETS?: { fetch(request: Request | string): Promise<Response> };
  APP_URL?: string;
  SESSION_SECRET?: string;
  SESSION_TTL_HOURS?: string;
  GEMINI_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  CORS_ORIGIN?: string;

  // Email OTP & Alerts (Resend)
  RESEND_API_KEY?: string;
  NOTIFY_FROM_EMAIL?: string;
  ADMIN_ALERT_EMAIL?: string;

  // Bootstrap & Media Storage (Cloudflare Secrets & Optional R2 Bucket)
  ADMIN_BOOTSTRAP_KEY?: string;
  MEDIA_BUCKET?: {
    put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
    get(key: string, options?: { range?: { offset?: number; length?: number; suffix?: number } }): Promise<{
      body: ReadableStream | null;
      size: number;
      httpMetadata?: { contentType?: string };
      writeHttpMetadata?: (headers: Headers) => void;
    } | null>;
    delete(key: string): Promise<void>;
  };

  // Optional Razorpay Payments (Disabled by default)
  RAZORPAY_ENABLED?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;

  // Meta WhatsApp Business Cloud API
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;

  // LiveKit WebRTC Online Classes
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
}

export interface PagesEventContext<E = CloudflareEnv> {
  request: Request;
  env: E;
  params: Record<string, string | string[]>;
  waitUntil?: (promise: Promise<unknown>) => void;
  next?: () => Promise<Response>;
}

export type ServerRole = 'super_admin' | 'admin' | 'branch_manager' | 'teacher' | 'student' | 'international_student';
export type ServerBranchId = 'sobhan' | 'allalpatti' | 'online-global';
export type ServerBranchScope = 'all' | ServerBranchId | 'none';
export type AdmissionStatusValue =
  | 'New Enquiry'
  | 'OTP Verified'
  | 'Registration Completed'
  | 'Pending Approval'
  | 'Admitted'
  | 'Rejected'
  | 'Inactive';

export interface AuthAccountRow {
  uid: string;
  student_id: string | null;
  admission_number?: string | null;
  full_name: string;
  phone_e164: string | null;
  country_code: string | null;
  email: string | null;
  password_hash: string | null;
  role: ServerRole;
  branch_id: ServerBranchId;
  branch_scope: ServerBranchScope;
  permissions_json?: string | null;
  curriculum: 'cbse' | 'icse' | 'igcse' | 'a_level';
  class_id: string | null;
  subject: string | null;
  batch_id: string | null;
  academic_session: string | null;
  learning_mode: string | null;
  guardian_name: string | null;
  mother_name?: string | null;
  dob?: string | null;
  gender?: string | null;
  address?: string | null;
  admission_date?: string | null;
  assigned_teacher_uid?: string | null;
  qualification?: string | null;
  joining_date?: string | null;
  salary?: number | null;
  assigned_classes_json?: string | null;
  assigned_batches_json?: string | null;
  country: string | null;
  registration_method: string | null;
  phone_verified: number;
  email_verified: number;
  admission_status: AdmissionStatusValue;
  account_status: 'active' | 'suspended' | 'deactivated' | 'archived';
  activation_status?: 'pending_activation' | 'active' | 'suspended';
  activated_at?: string | null;
  archived_at?: string | null;
  deactivated_at?: string | null;
  status_reason?: string | null;
  status_updated_by_uid?: string | null;
  token_version: number;
  failed_login_attempts?: number;
  last_failed_login_at?: string | null;
  locked_until?: number | null;
  password_updated_at?: string | null;
  must_change_password?: number;
  created_at: string;
  updated_at: string;
}

export interface PasswordResetRequestRow {
  request_id: string;
  target_uid: string;
  requested_role: ServerRole;
  identifier_submitted: string;
  verification_note: string | null;
  status: 'pending' | 'token_issued' | 'completed' | 'rejected' | 'expired';
  token_hash: string | null;
  token_expires_at: number | null;
  approved_by_uid: string | null;
  rejection_reason: string | null;
  consumed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OtpChallengeRow {
  challenge_id: string;
  phone_e164: string;
  target_uid?: string | null;
  email?: string | null;
  ip_hash?: string | null;
  purpose:
    | 'admin_setup'
    | 'admin_reset'
    | 'student_register'
    | 'student_reset'
    | 'student_activate'
    | 'teacher_activate'
    | 'forgot_password';
  code_hash: string;
  provider: string;
  attempts: number;
  max_attempts: number;
  verified: number;
  verification_token: string | null;
  used: number;
  resend_available_at?: number | null;
  expires_at: number;
  created_at: number;
}

export interface NotificationRow {
  notification_id: string;
  idempotency_key: string;
  type:
    | 'new_enquiry'
    | 'indian_registration'
    | 'international_registration'
    | 'mobile_verified'
    | 'account_created'
    | 'password_reset_request'
    | 'teacher_onboarded';
  student_name: string;
  phone_number: string | null;
  country_code: string | null;
  email: string | null;
  registration_type: string;
  selected_course: string;
  branch_id: ServerBranchId;
  verification_status: string;
  admission_status: AdmissionStatusValue;
  read: number;
  application_id: string | null;
  student_id: string | null;
  email_alert_status: string;
  created_at: string;
  updated_at: string;
}

export interface IntegrationHealthServiceCheck {
  id:
    | 'database'
    | 'session'
    | 'firebaseAuth'
    | 'resend'
    | 'whatsapp'
    | 'livekit'
    | 'razorpay'
    | 'gemini';
  name: string;
  required: boolean;
  enabled: boolean;
  configured: boolean;
  operational: 'operational' | 'degraded' | 'disabled' | 'unconfigured';
  checkedAt: string;
  summary: string;
  detail?: string;
  latencyMs?: number;
}

export interface LoginHistoryRow {
  event_id: string;
  uid: string | null;
  identifier_masked: string | null;
  role: string | null;
  event_type: string;
  method: string;
  success: number;
  ip_address: string | null;
  user_agent: string | null;
  details: string | null;
  created_at: string;
}

export interface UserSessionRow {
  session_id: string;
  uid: string;
  role: string;
  token_version: number;
  auth_method: string;
  device_label: string;
  device_type: 'desktop' | 'mobile' | 'tablet' | 'unknown';
  browser: string;
  os: string;
  ip_address: string | null;
  user_agent: string | null;
  remember_me: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_by_uid: string | null;
  revoke_reason: string | null;
  full_name?: string | null;
  email?: string | null;
  branch_id?: string | null;
}

export interface PublicSessionItem {
  sessionId: string;
  uid: string;
  fullName?: string;
  emailMasked?: string | null;
  role: string;
  branchId?: string;
  authMethod: string;
  deviceLabel: string;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'unknown';
  browser: string;
  os: string;
  ipAddressMasked: string | null;
  rememberMe: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  status: 'active' | 'revoked' | 'expired';
  isCurrent: boolean;
}

