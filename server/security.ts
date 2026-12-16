import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

export const PRIMARY_ADMIN_DIGITS = '7319785754';
export const PRIMARY_ADMIN_COUNTRY_CODE = '+91';
export const PRIMARY_ADMIN_E164 = '+917319785754';
export const BOOTSTRAP_ADMIN_EMAIL = 'educationrevolution90@gmail.com';

// Ephemeral fallback key if SESSION_SECRET is unset (never committed or written to .env.example)
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SESSION_SECRET;
}

export interface CountrySpec {
  code: string;
  name: string;
  minDigits: number;
  maxDigits: number;
  pattern?: RegExp;
}

export const SUPPORTED_COUNTRIES: CountrySpec[] = [
  { code: '+91', name: 'India', minDigits: 10, maxDigits: 10, pattern: /^[6-9]\d{9}$/ },
  { code: '+971', name: 'United Arab Emirates', minDigits: 9, maxDigits: 9 },
  { code: '+44', name: 'United Kingdom', minDigits: 10, maxDigits: 10 },
  { code: '+65', name: 'Singapore', minDigits: 8, maxDigits: 8 },
  { code: '+1', name: 'United States / Canada', minDigits: 10, maxDigits: 10 },
  { code: '+61', name: 'Australia', minDigits: 9, maxDigits: 9 },
  { code: '+966', name: 'Saudi Arabia', minDigits: 9, maxDigits: 9 },
  { code: '+974', name: 'Qatar', minDigits: 8, maxDigits: 8 },
  { code: '+60', name: 'Malaysia', minDigits: 9, maxDigits: 10 },
  { code: '+49', name: 'Germany', minDigits: 10, maxDigits: 12 },
];

export function normalizePhoneNumber(
  rawCountryCode: string | undefined,
  rawPhone: string
): { e164: string; countryCode: string; nationalNumber: string } {
  let cc = String(rawCountryCode || '+91').trim().replace(/\s+/g, '');
  if (!cc.startsWith('+')) {
    cc = `+${cc.replace(/[^\d]/g, '')}`;
  } else {
    cc = `+${cc.slice(1).replace(/[^\d]/g, '')}`;
  }
  if (!/^\+\d{1,4}$/.test(cc)) {
    throw new Error('Invalid country code format (expected e.g. +91, +971, +44).');
  }

  let digits = String(rawPhone || '').replace(/[^\d]/g, '');
  const ccDigits = cc.slice(1);
  const spec = SUPPORTED_COUNTRIES.find((c) => c.code === cc);
  const shouldStripPrefix = spec
    ? digits.length > spec.maxDigits && digits.startsWith(ccDigits)
    : digits.length > 10 && digits.startsWith(ccDigits) && digits.length - ccDigits.length >= 7;
  if (shouldStripPrefix) {
    digits = digits.slice(ccDigits.length);
  }
  if (digits.startsWith('0') && (spec ? digits.length > spec.maxDigits : digits.length > 8)) {
    digits = digits.replace(/^0+/, '');
  }
  if (spec) {
    if (digits.length < spec.minDigits || digits.length > spec.maxDigits) {
      throw new Error(
        `${spec.name} (${cc}) mobile numbers must contain ${
          spec.minDigits === spec.maxDigits ? spec.minDigits : `${spec.minDigits}–${spec.maxDigits}`
        } digits.`
      );
    }
    if (spec.pattern && !spec.pattern.test(digits)) {
      throw new Error(`Enter a valid ${spec.name} (${cc}) mobile number.`);
    }
  } else if (digits.length < 7 || digits.length > 14) {
    throw new Error('International mobile numbers must be 7 to 14 digits excluding country code.');
  }

  const e164 = `${cc}${digits}`;
  if (e164.length < 9 || e164.length > 16) {
    throw new Error('Normalized phone number must be valid E.164 format.');
  }

  return { e164, countryCode: cc, nationalNumber: digits };
}

export function validatePasswordStrength(password: string): {
  valid: boolean;
  message?: string;
} {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, message: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, message: 'Password must not exceed 128 characters.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one uppercase letter.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one lowercase letter.' };
  }
  if (!/\d/.test(password)) {
    return { valid: false, message: 'Password must contain at least one number.' };
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one special character (e.g., !@#$%).' };
  }
  return { valid: true };
}

export type SecurityRole =
  | 'super_admin'
  | 'admin'
  | 'branch_manager'
  | 'teacher'
  | 'student'
  | 'international_student';

export function isSuperAdminRole(role: string | null | undefined): role is 'super_admin' {
  return role === 'super_admin';
}

export function isAnyAdminRole(role: string | null | undefined): role is 'super_admin' | 'admin' {
  return role === 'super_admin' || role === 'admin';
}

export function isAdminOrManagerRole(
  role: string | null | undefined
): role is 'super_admin' | 'admin' | 'branch_manager' {
  return role === 'super_admin' || role === 'admin' || role === 'branch_manager';
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

const DEFAULT_PERMISSIONS_BY_ROLE: Record<SecurityRole, string[]> = {
  super_admin: ['*'],
  admin: [
    'view_branch_students',
    'manage_enquiries',
    'manage_admissions',
    'create_students',
    'manage_batches',
    'manage_fees',
    'mark_attendance',
    'publish_announcements',
    'manage_materials',
    'manage_timetable',
    'view_branch_analytics',
    'manage_exams',
    'host_live_class',
    'generate_questions',
    'change_own_password',
  ],
  branch_manager: [
    'view_branch_students',
    'manage_enquiries',
    'manage_admissions',
    'create_students',
    'manage_batches',
    'manage_fees',
    'mark_attendance',
    'publish_announcements',
    'manage_materials',
    'manage_timetable',
    'view_branch_analytics',
    'change_own_password',
  ],
  teacher: [
    'view_assigned_students',
    'mark_attendance',
    'publish_announcements',
    'manage_materials',
    'host_live_class',
    'generate_questions',
    'change_own_password',
  ],
  student: ['view_self_profile', 'view_learning_portal', 'take_exams', 'change_own_password'],
  international_student: ['view_self_profile', 'view_learning_portal', 'take_exams', 'change_own_password'],
};

export function getDefaultPermissionsForRole(role: SecurityRole): string[] {
  return [...(DEFAULT_PERMISSIONS_BY_ROLE[role] || DEFAULT_PERMISSIONS_BY_ROLE.student)];
}

export function parsePermissions(permissionsJson: string | null | undefined, role: SecurityRole): string[] {
  if (role === 'super_admin') return ['*'];
  if (!permissionsJson) return getDefaultPermissionsForRole(role);
  try {
    const parsed = JSON.parse(permissionsJson) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      const cleaned = parsed.map((p) => String(p).trim()).filter(Boolean);
      if (cleaned.length > 0) return cleaned.filter((p) => p !== '*');
    }
  } catch {
    // fallback to role defaults
  }
  return getDefaultPermissionsForRole(role);
}

export function computeLockoutDurationMs(failedAttempts: number): number {
  if (failedAttempts < 5) return 0;
  if (failedAttempts === 5) return 30 * 1000;
  if (failedAttempts === 6) return 60 * 1000;
  if (failedAttempts === 7) return 5 * 60 * 1000;
  return 15 * 60 * 1000;
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function generateResetToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function needsPasswordRehash(hash: string | null | undefined): boolean {
  return !hash || !hash.startsWith('$pbkdf2-sha256$');
}

export async function hashPassword(password: string): Promise<string> {
  const iterations = 100000;
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const toB64Url = (buf: Buffer) =>
    buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `$pbkdf2-sha256$${iterations}$${toB64Url(salt)}$${toB64Url(derived)}`;
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (!password || !hash) return false;
  if (hash.startsWith('$pbkdf2-sha256$')) {
    const parts = hash.split('$');
    if (parts.length !== 5) return false;
    const iterations = Number(parts[2]);
    if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 100000) {
      return false;
    }
    const pad = (s: string) => s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    const salt = Buffer.from(pad(parts[3]), 'base64');
    const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
    const computedB64 = derived
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const a = Buffer.from(computedB64, 'utf8');
    const b = Buffer.from(parts[4], 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
    return bcrypt.compare(password, hash);
  }
  return false;
}

export interface SessionTokenPayload {
  uid: string;
  role: SecurityRole;
  branchId: 'sobhan' | 'allalpatti' | 'online-global';
  branchScope: 'all' | 'sobhan' | 'allalpatti' | 'online-global' | 'none';
  tokenVersion: number;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function signSessionToken(
  claims: Omit<SessionTokenPayload, 'iat' | 'exp'>,
  ttlSeconds?: number
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const envHours = Number(process.env.SESSION_TTL_HOURS || 24);
  const resolvedTtl = ttlSeconds ?? Math.max(1, Math.min(168, envHours)) * 3600;
  const payload: SessionTokenPayload = {
    ...claims,
    iat: nowSec,
    exp: nowSec + resolvedTtl,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'ERI-SESSION' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest();
  return `${data}.${base64UrlEncode(sig)}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const data = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(crypto.createHmac('sha256', getSessionSecret()).update(data).digest());
    const a = Buffer.from(expectedSig, 'utf8');
    const b = Buffer.from(sigB64, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(base64UrlDecode(payloadB64)) as SessionTokenPayload;
    if (!payload.uid || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function hashOtpCode(challengeId: string, otp: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${challengeId}:${otp.trim()}`)
    .digest('hex');
}

export function verifyOtpHash(challengeId: string, otp: string, storedHash: string): boolean {
  const computed = hashOtpCode(challengeId, otp);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(storedHash, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class SlidingWindowRateLimiter {
  private hits = new Map<string, number[]>();

  check(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - windowMs;
    const existing = (this.hits.get(key) || []).filter((ts) => ts > cutoff);
    if (existing.length >= maxRequests) {
      const oldest = existing[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.hits.set(key, existing);
      return { allowed: false, retryAfterSec };
    }
    existing.push(now);
    this.hits.set(key, existing);
    return { allowed: true, retryAfterSec: 0 };
  }

  reset(keyPrefix?: string) {
    if (!keyPrefix) {
      this.hits.clear();
      return;
    }
    for (const k of this.hits.keys()) {
      if (k.startsWith(keyPrefix)) this.hits.delete(k);
    }
  }
}

export function isEmailOtpConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.NOTIFY_FROM_EMAIL?.trim());
}

export function isEmailNotificationConfigured(): boolean {
  return Boolean(
    process.env.RESEND_API_KEY?.trim() &&
      process.env.NOTIFY_FROM_EMAIL?.trim() &&
      process.env.ADMIN_ALERT_EMAIL?.trim()
  );
}

export function maskEmailAddress(email: string | null | undefined): string {
  if (!email) return '';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendResendEmail(params: {
  to: string[];
  subject: string;
  text: string;
  html?: string;
}): Promise<{ status: 'sent' | 'failed' | 'not_configured'; id?: string; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.NOTIFY_FROM_EMAIL?.trim();
  if (!apiKey || !from || params.to.length === 0) {
    return { status: 'not_configured', error: 'RESEND_API_KEY, NOTIFY_FROM_EMAIL, or recipient email is unset.' };
  }
  try {
    const payload: Record<string, unknown> = {
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
    };
    if (params.html) {
      payload.html = params.html;
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string; error?: { message?: string } };
    if (!res.ok || !json.id) {
      return {
        status: 'failed',
        error: json.message || json.error?.message || `Resend returned HTTP ${res.status}`,
      };
    }
    return { status: 'sent', id: json.id };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : 'Resend network error' };
  }
}

export async function sendOtpEmail(params: {
  toEmail: string;
  recipientName: string;
  otpCode: string;
  purpose: 'activation' | 'password_recovery';
  roleLabel?: string;
}): Promise<{ status: 'sent' | 'failed' | 'not_configured'; id?: string; error?: string }> {
  const safeName = params.recipientName?.trim() || 'ERI Member';
  const roleDesc = params.roleLabel ? ` (${params.roleLabel})` : '';
  const isActivation = params.purpose === 'activation';
  const actionHeading = isActivation
    ? 'First-Time Account Activation Code'
    : 'Password Recovery Verification Code';
  const subject = isActivation
    ? `[ERI] Your Account Activation OTP: ${params.otpCode}`
    : `[ERI] Your Password Recovery OTP: ${params.otpCode}`;
  const intro = isActivation
    ? `Use this 6-digit verification code to activate your Education Revolution Institute portal account${roleDesc} and create your personal password.`
    : `We received a request to reset the password for your Education Revolution Institute account${roleDesc}. Enter this 6-digit code to continue.`;

  const text = [
    `Hello ${safeName},`,
    '',
    intro,
    '',
    `Verification Code: ${params.otpCode}`,
    'Expires in: 5 minutes',
    '',
    'Security Notice: Never share this code with anyone, including ERI staff or administrators. If you did not request this, you can safely ignore this email.',
    '',
    'Education Revolution Institute (Darbhanga & Online)',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #102a43; color: #ffffff; padding: 20px 24px;">
        <p style="margin: 0; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.85;">Education Revolution Institute</p>
        <h1 style="margin: 6px 0 0; font-size: 18px; font-weight: 700;">${escapeHtmlText(actionHeading)}</h1>
      </div>
      <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <p style="margin-top: 0;">Hello <strong>${escapeHtmlText(safeName)}</strong>,</p>
        <p>${escapeHtmlText(intro)}</p>
        <div style="margin: 22px 0; padding: 16px; background: #f8fafc; border: 1px dashed #94a3b8; border-radius: 10px; text-align: center;">
          <p style="margin: 0 0 6px; font-size: 11px; font-weight: 600; color: #475569; text-transform: uppercase; letter-spacing: 0.08em;">6-Digit One-Time Password</p>
          <p style="margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 32px; font-weight: 800; letter-spacing: 0.25em; color: #0f172a;">${escapeHtmlText(params.otpCode)}</p>
          <p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">Valid for <strong>5 minutes</strong> · Single-use only</p>
        </div>
        <p style="font-size: 12px; color: #475569; background: #fffbeb; border-left: 3px solid #d97706; padding: 10px 12px; border-radius: 4px;">
          <strong>Security reminder:</strong> Never share this code with anyone. No ERI staff member or administrator will ever ask for your password or OTP.
        </p>
      </div>
    </div>
  `.trim();

  return sendResendEmail({
    to: [params.toEmail.trim()],
    subject,
    text,
    html,
  });
}

export async function sendPasswordChangedSecurityEmail(params: {
  toEmail: string;
  recipientName: string;
  purpose: 'activation' | 'password_reset' | 'password_change';
}): Promise<void> {
  const toEmail = params.toEmail?.trim();
  if (!toEmail || !isEmailOtpConfigured()) return;
  const safeName = params.recipientName?.trim() || 'ERI Member';
  const actionLabel =
    params.purpose === 'activation'
      ? 'account was activated and personal password set'
      : params.purpose === 'password_reset'
      ? 'password was reset via email OTP verification'
      : 'password was changed';
  const subject = '[ERI Security] Your portal password was updated';
  const text = `Hello ${safeName},\n\nYour Education Revolution Institute ${actionLabel} on ${new Date().toISOString()}.\nAll previous login sessions have been signed out for your protection.\n\nIf you did not authorize this change, contact your branch desk or email educationrevolution90@gmail.com immediately.`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #102a43; color: #ffffff; padding: 18px 24px;">
        <h2 style="margin: 0; font-size: 16px;">Education Revolution Institute — Security Alert</h2>
      </div>
      <div style="padding: 20px 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <p style="margin-top: 0;">Hello <strong>${escapeHtmlText(safeName)}</strong>,</p>
        <p>Your Education Revolution Institute ${escapeHtmlText(actionLabel)}. For your security, existing active sessions have been revoked.</p>
        <p style="font-size: 12px; color: #64748b;">If you did not perform this action, contact your branch office or email educationrevolution90@gmail.com immediately.</p>
      </div>
    </div>
  `.trim();
  await sendResendEmail({ to: [toEmail], subject, text, html });
}

export async function sendAdminAlertEmail(params: {
  subject: string;
  text: string;
}): Promise<'sent' | 'failed' | 'not_configured'> {
  if (!isEmailNotificationConfigured()) {
    return 'not_configured';
  }
  const res = await sendResendEmail({
    to: [process.env.ADMIN_ALERT_EMAIL!.trim()],
    subject: params.subject,
    text: params.text,
  });
  return res.status;
}

export function mintLiveKitToken(params: {
  roomName: string;
  identity: string;
  displayName: string;
  canPublish: boolean;
  roomAdmin: boolean;
  ttlSeconds?: number;
}): { token: string; url: string; roomName: string; identity: string; canPublish: boolean } {
  const url = process.env.LIVEKIT_URL?.trim();
  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  if (!url || !apiKey || !apiSecret) {
    throw new Error('LiveKit WebRTC credentials (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) are not configured.');
  }
  if (!/^wss?:\/\/|^https?:\/\//i.test(url)) {
    throw new Error('LIVEKIT_URL must start with wss:// or https://.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ttl = Math.max(300, Math.min(28800, params.ttlSeconds ?? 7200));
  const payload = {
    exp: nowSec + ttl,
    nbf: Math.max(0, nowSec - 5),
    iss: apiKey,
    sub: params.identity,
    name: params.displayName,
    video: {
      roomJoin: true,
      room: params.roomName,
      canPublish: params.canPublish,
      canSubscribe: true,
      canPublishData: true,
      roomAdmin: params.roomAdmin,
    },
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', apiSecret).update(data).digest();
  return {
    token: `${data}.${base64UrlEncode(sig)}`,
    url,
    roomName: params.roomName,
    identity: params.identity,
    canPublish: params.canPublish,
  };
}

export interface ExpressHealthServiceCheck {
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

export async function runExpressIntegrationsHealthCheck(options: {
  probeLive: boolean;
  firebaseProjectId: string;
  checkDatabase: () => { ok: boolean; detail: string; latencyMs: number };
}): Promise<{
  overall: 'healthy' | 'degraded';
  runtime: 'node-express';
  checkedAt: string;
  services: ExpressHealthServiceCheck[];
}> {
  const checkedAt = new Date().toISOString();
  const sessionSecretConfigured = Boolean(process.env.SESSION_SECRET?.trim() && process.env.SESSION_SECRET.trim().length >= 16);
  const resendHasKey = Boolean(process.env.RESEND_API_KEY?.trim());
  const resendComplete = isEmailNotificationConfigured();
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const waConfigured = Boolean(waToken && waPhoneId);
  const lkUrl = process.env.LIVEKIT_URL?.trim();
  const lkKey = process.env.LIVEKIT_API_KEY?.trim();
  const lkSecret = process.env.LIVEKIT_API_SECRET?.trim();
  const lkConfigured = Boolean(lkUrl && lkKey && lkSecret);
  const rzpEnabled = process.env.RAZORPAY_ENABLED === 'true';
  const rzpKeyId = process.env.RAZORPAY_KEY_ID?.trim();
  const rzpKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  const rzpConfigured = Boolean(rzpEnabled && rzpKeyId && rzpKeySecret);
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());

  const services: ExpressHealthServiceCheck[] = [];

  const dbCheck = options.checkDatabase();
  services.push({
    id: 'database',
    name: 'Persistent Database (SQLite / D1)',
    required: true,
    enabled: true,
    configured: dbCheck.ok,
    operational: dbCheck.ok ? 'operational' : 'degraded',
    checkedAt,
    summary: dbCheck.ok ? 'Connected & schema ready' : 'Database unavailable',
    detail: dbCheck.detail,
    latencyMs: dbCheck.latencyMs,
  });

  services.push({
    id: 'session',
    name: 'Session Signing (HMAC-SHA256)',
    required: true,
    enabled: true,
    configured: sessionSecretConfigured,
    operational: sessionSecretConfigured ? 'operational' : 'degraded',
    checkedAt,
    summary: sessionSecretConfigured
      ? 'SESSION_SECRET configured (>=16 chars)'
      : 'SESSION_SECRET unset (using ephemeral Express fallback; required on Cloudflare Pages)',
    detail: sessionSecretConfigured
      ? 'Persistent HMAC-SHA256 session tokens active.'
      : 'Set SESSION_SECRET (32+ random chars) in Cloudflare Pages environment secrets.',
  });

  let fbCheck: ExpressHealthServiceCheck = {
    id: 'firebaseAuth',
    name: 'Firebase Auth Verification',
    required: true,
    enabled: true,
    configured: Boolean(options.firebaseProjectId),
    operational: 'operational',
    checkedAt,
    summary: `Project ${options.firebaseProjectId} configured`,
  };
  if (options.probeLive) {
    const t0 = Date.now();
    try {
      const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
      const json = (await res.json().catch(() => ({}))) as { keys?: unknown[] };
      const latencyMs = Date.now() - t0;
      const count = Array.isArray(json.keys) ? json.keys.length : 0;
      fbCheck = {
        ...fbCheck,
        operational: res.ok && count > 0 ? 'operational' : 'degraded',
        summary: res.ok && count > 0 ? `JWKS reachable (${count} signing keys)` : `JWKS returned HTTP ${res.status}`,
        latencyMs,
      };
    } catch (err) {
      fbCheck = {
        ...fbCheck,
        operational: 'degraded',
        summary: 'JWKS probe failed',
        detail: err instanceof Error ? err.message : 'Unable to reach Google JWK endpoint.',
        latencyMs: Date.now() - t0,
      };
    }
  }
  services.push(fbCheck);

  let resendCheck: ExpressHealthServiceCheck = {
    id: 'resend',
    name: 'Resend Email Alerts',
    required: false,
    enabled: resendHasKey,
    configured: resendComplete,
    operational: resendComplete ? 'operational' : resendHasKey ? 'degraded' : 'unconfigured',
    checkedAt,
    summary: resendComplete
      ? 'API key, sender & admin alert recipient configured'
      : resendHasKey
      ? 'RESEND_API_KEY present, sender or admin recipient missing'
      : 'Resend secrets not set',
  };
  if (options.probeLive && resendHasKey) {
    const t0 = Date.now();
    try {
      const res = await fetch('https://api.resend.com/domains', {
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}` },
      });
      const json = (await res.json().catch(() => ({}))) as { data?: Array<{ status?: string }>; message?: string };
      const latencyMs = Date.now() - t0;
      if (res.ok && resendComplete) {
        const verifiedCount = (json.data || []).filter((d) => d.status === 'verified').length;
        resendCheck = {
          ...resendCheck,
          operational: 'operational',
          summary: `API authenticated (${verifiedCount} verified domain(s))`,
          latencyMs,
        };
      } else {
        resendCheck = {
          ...resendCheck,
          operational: 'degraded',
          summary: `API check returned HTTP ${res.status}`,
          detail: json.message || (!resendComplete ? 'NOTIFY_FROM_EMAIL or ADMIN_ALERT_EMAIL missing.' : undefined),
          latencyMs,
        };
      }
    } catch (err) {
      resendCheck = {
        ...resendCheck,
        operational: 'degraded',
        summary: 'Resend probe unreachable',
        detail: err instanceof Error ? err.message : 'Network error',
        latencyMs: Date.now() - t0,
      };
    }
  }
  services.push(resendCheck);

  let waCheck: ExpressHealthServiceCheck = {
    id: 'whatsapp',
    name: 'Meta WhatsApp Cloud API',
    required: false,
    enabled: waConfigured,
    configured: waConfigured,
    operational: waConfigured ? 'operational' : 'unconfigured',
    checkedAt,
    summary: waConfigured ? 'Access token & Phone Number ID configured' : 'WhatsApp secrets not set',
  };
  if (options.probeLive && waConfigured) {
    const t0 = Date.now();
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(waPhoneId!)}?fields=id,verified_name,display_phone_number`,
        { headers: { Authorization: `Bearer ${waToken}` } }
      );
      const json = (await res.json().catch(() => ({}))) as {
        id?: string;
        verified_name?: string;
        error?: { message?: string };
      };
      const latencyMs = Date.now() - t0;
      if (res.ok && json.id) {
        waCheck = {
          ...waCheck,
          operational: 'operational',
          summary: `Graph API verified (${json.verified_name || 'Connected'})`,
          latencyMs,
        };
      } else {
        waCheck = {
          ...waCheck,
          operational: 'degraded',
          summary: `Graph API returned HTTP ${res.status}`,
          detail: json.error?.message || 'Token or Phone Number ID rejected by Meta Graph API.',
          latencyMs,
        };
      }
    } catch (err) {
      waCheck = {
        ...waCheck,
        operational: 'degraded',
        summary: 'Meta Graph probe unreachable',
        detail: err instanceof Error ? err.message : 'Network error',
        latencyMs: Date.now() - t0,
      };
    }
  }
  services.push(waCheck);

  let lkCheck: ExpressHealthServiceCheck = {
    id: 'livekit',
    name: 'LiveKit WebRTC Classroom',
    required: false,
    enabled: lkConfigured,
    configured: lkConfigured,
    operational: lkConfigured ? 'operational' : 'unconfigured',
    checkedAt,
    summary: lkConfigured ? 'Room URL, API Key & Secret configured for HS256 token minting' : 'LiveKit credentials not set',
  };
  if (options.probeLive && lkConfigured) {
    const t0 = Date.now();
    try {
      const httpProbeUrl = lkUrl!.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://');
      const res = await fetch(httpProbeUrl, { method: 'HEAD' });
      lkCheck = {
        ...lkCheck,
        operational: res.status < 500 ? 'operational' : 'degraded',
        summary: `Host reachable (HTTP ${res.status}) & JWT signing ready`,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      lkCheck = {
        ...lkCheck,
        operational: 'degraded',
        summary: 'LiveKit host unreachable',
        detail: err instanceof Error ? err.message : 'Unable to reach LIVEKIT_URL host.',
        latencyMs: Date.now() - t0,
      };
    }
  }
  services.push(lkCheck);

  let rzpCheck: ExpressHealthServiceCheck = {
    id: 'razorpay',
    name: 'Razorpay Payments (Optional)',
    required: false,
    enabled: rzpEnabled,
    configured: rzpConfigured,
    operational: !rzpEnabled ? 'disabled' : rzpConfigured ? 'operational' : 'degraded',
    checkedAt,
    summary: !rzpEnabled
      ? 'Disabled by default (RAZORPAY_ENABLED != true)'
      : rzpConfigured
      ? 'Enabled & API keys configured'
      : 'RAZORPAY_ENABLED=true but RAZORPAY_KEY_ID / SECRET missing',
  };
  if (options.probeLive && rzpEnabled && rzpConfigured) {
    const t0 = Date.now();
    try {
      const auth = Buffer.from(`${rzpKeyId}:${rzpKeySecret}`).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/orders?count=1', {
        headers: { Authorization: `Basic ${auth}` },
      });
      rzpCheck = {
        ...rzpCheck,
        operational: res.ok ? 'operational' : 'degraded',
        summary: res.ok ? 'Razorpay REST API authenticated' : `Razorpay API returned HTTP ${res.status}`,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      rzpCheck = {
        ...rzpCheck,
        operational: 'degraded',
        summary: 'Razorpay probe unreachable',
        detail: err instanceof Error ? err.message : 'Network error',
        latencyMs: Date.now() - t0,
      };
    }
  }
  services.push(rzpCheck);

  let geminiCheck: ExpressHealthServiceCheck = {
    id: 'gemini',
    name: 'Gemini AI Assessment Engine',
    required: false,
    enabled: geminiConfigured,
    configured: geminiConfigured,
    operational: geminiConfigured ? 'operational' : 'unconfigured',
    checkedAt,
    summary: geminiConfigured ? 'GEMINI_API_KEY configured' : 'GEMINI_API_KEY not set',
  };
  if (options.probeLive && geminiConfigured) {
    const t0 = Date.now();
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${encodeURIComponent(
          process.env.GEMINI_API_KEY!.trim()
        )}`
      );
      geminiCheck = {
        ...geminiCheck,
        operational: res.ok ? 'operational' : 'degraded',
        summary: res.ok ? 'Gemini API reachable & key valid' : `Gemini API returned HTTP ${res.status}`,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      geminiCheck = {
        ...geminiCheck,
        operational: 'degraded',
        summary: 'Gemini probe unreachable',
        detail: err instanceof Error ? err.message : 'Network error',
        latencyMs: Date.now() - t0,
      };
    }
  }
  services.push(geminiCheck);

  const hasCriticalDegradation = services.some((s) => s.required && s.operational !== 'operational');
  const hasEnabledDegradation = services.some((s) => s.enabled && s.operational === 'degraded');

  return {
    overall: hasCriticalDegradation || hasEnabledDegradation ? 'degraded' : 'healthy',
    runtime: 'node-express',
    checkedAt,
    services,
  };
}

export function maskPhoneNumber(phone: string | null | undefined): string {
  if (!phone) return '';
  if (phone.length <= 6) return '***';
  return `${phone.slice(0, 3)}******${phone.slice(-4)}`;
}
