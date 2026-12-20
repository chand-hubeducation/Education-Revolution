import {
  BOOTSTRAP_ADMIN_EMAIL,
  checkEdgeRateLimit,
  computeLockoutDurationMs,
  DEFAULT_FIREBASE_PROJECT_ID,
  escapeHtmlText,
  generateCsrfToken,
  generateResetToken,
  getConfiguredSessionSecret,
  getDefaultPermissionsForRole,
  hashOtpCode,
  hashPasswordPbkdf2,
  isAdminOrManagerRole,
  isAnyAdminRole,
  isEmailNotificationConfigured,
  isEmailOtpConfigured,
  isSuperAdminRole,
  maskEmailAddress,
  maskPhoneNumber,
  mintLiveKitToken,
  needsPasswordRehash,
  normalizePhoneNumber,
  parsePermissions,
  PRIMARY_ADMIN_E164,
  randomHex,
  randomOtpCode,
  runLiveIntegrationsHealthCheck,
  sendAdminAlertEmail,
  sendOtpEmail,
  sendPasswordChangedSecurityEmail,
  sendResendEmail,
  sha256Hex,
  signSessionToken,
  timingSafeEqualStr,
  validatePasswordStrength,
  VerifiedFirebaseToken,
  verifyFirebaseIdToken,
  verifyOtpHash,
  verifyPasswordHash,
  verifyRazorpayHmacHex,
  verifySessionToken,
} from '../_lib/security';
import { EriD1Store } from '../_lib/store';
import {
  AdmissionStatusValue,
  AuthAccountRow,
  CloudflareEnv,
  PagesEventContext,
  ServerBranchId,
  ServerBranchScope,
  ServerRole,
} from '../_lib/types';
import { validateTimetableTimes } from '../../shared/timetableUtils';
import { resolveAnalyticsDateWindow } from '../../shared/analyticsUtils';
import { computeSessionTtlSeconds, isMultiDeviceRole } from '../../shared/sessionUtils';
import {
  isBlockedAccountStatus,
  resolveTeacherLifecycleAction,
  sanitizeTeacherPermissions,
  TEACHER_PERMISSION_CATALOG,
} from '../../shared/teacherPermissions';
import { canActorManageVideo, isSafeVideoUrl } from '../../shared/videoUtils';
import {
  canActorManageMaterial,
  extractMediaKeyFromMaterialUrl,
  hasValidPdfHeader,
  isSafeMaterialDataUrl,
  isSafeMaterialUrl,
  isSafeThumbnailUrl,
  isValidPdfDataUrl,
  MAX_PDF_UPLOAD_BYTES,
  MAX_THUMBNAIL_UPLOAD_BYTES,
  sanitizeDownloadFilename,
} from '../../shared/notesUtils';

interface AuthenticatedContext {
  uid: string;
  studentId?: string | null;
  email?: string;
  emailVerified: boolean;
  phoneNumber?: string;
  phoneVerified: boolean;
  role: ServerRole;
  permissions: string[];
  branchId: ServerBranchId;
  branchScope: ServerBranchScope;
  displayName: string;
  accountStatus: 'active' | 'suspended' | 'deactivated' | 'archived';
  admissionStatus: AdmissionStatusValue;
  authSource: 'firebase' | 'eri_session';
  sessionId?: string;
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string | string[]>
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (Array.isArray(v)) {
        for (const item of v) {
          headers.append(k, item);
        }
      } else {
        headers.set(k, v);
      }
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  const parts = header.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isOriginAllowedForCookieMutation(req: Request, env: CloudflareEnv): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    const reqUrl = new URL(req.url);
    const forwardedHost = req.headers.get('x-forwarded-host') || req.headers.get('host') || reqUrl.host;
    if (parsedOrigin.host === forwardedHost) return true;
    if (env.CORS_ORIGIN) {
      const allowed = env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
      if (allowed.includes(origin)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function ensureHttpsForPasswordAuth(req: Request): Response | null {
  const url = new URL(req.url);
  const xfProto = req.headers.get('x-forwarded-proto')?.toLowerCase();
  const hostHeader = (req.headers.get('x-forwarded-host') || req.headers.get('host') || url.hostname)
    .split(':')[0]
    .toLowerCase();
  const isLocalHost =
    hostHeader === 'localhost' || hostHeader === '127.0.0.1' || hostHeader === '[::1]' || hostHeader === '::1';
  if (isLocalHost) return null;
  if (xfProto === 'http' || url.protocol !== 'https:') {
    return jsonResponse({ error: 'Passwords must be submitted over HTTPS.' }, 403);
  }
  return null;
}

function buildSessionCookieHeaders(
  req: Request,
  env: CloudflareEnv,
  token: string,
  csrfToken = generateCsrfToken(),
  ttlSecondsOverride?: number | null
): { headers: string[]; csrfToken: string } {
  const url = new URL(req.url);
  const isHttps = url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
  const defaultTtl = Math.max(1, Math.min(168, Number(env.SESSION_TTL_HOURS || 24))) * 3600;
  const maxAgePart =
    ttlSecondsOverride === null
      ? ''
      : `; Max-Age=${
          ttlSecondsOverride ? Math.max(3600, Math.min(7 * 24 * 3600, ttlSecondsOverride)) : defaultTtl
        }`;
  const suffix = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  return {
    csrfToken,
    headers: [
      `eri_session=${encodeURIComponent(token)}; Path=/; HttpOnly${maxAgePart}; ${suffix}`,
      `eri_csrf=${encodeURIComponent(csrfToken)}; Path=/${maxAgePart}; ${suffix}`,
    ],
  };
}

function buildCsrfOnlyCookieHeader(req: Request, env: CloudflareEnv, csrfToken = generateCsrfToken()): { header: string; csrfToken: string } {
  const url = new URL(req.url);
  const isHttps = url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
  const ttlSec = Math.max(1, Math.min(168, Number(env.SESSION_TTL_HOURS || 24))) * 3600;
  const suffix = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  return {
    csrfToken,
    header: `eri_csrf=${encodeURIComponent(csrfToken)}; Path=/; Max-Age=${ttlSec}; ${suffix}`,
  };
}

function buildClearCookieHeaders(req: Request): string[] {
  const url = new URL(req.url);
  const isHttps = url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
  const suffix = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  return [
    `eri_session=; Path=/; HttpOnly; Max-Age=0; ${suffix}`,
    `eri_csrf=; Path=/; Max-Age=0; ${suffix}`,
  ];
}

function toSafeBranch(raw: string | undefined): ServerBranchId {
  const val = String(raw || '').toLowerCase();
  if (val.includes('allalpatti')) return 'allalpatti';
  if (val.includes('online') || val.includes('global') || val.includes('igcse')) return 'online-global';
  return 'sobhan';
}

function getUserAgent(req: Request): string {
  return String(req.headers.get('user-agent') || '').slice(0, 240);
}

function maskIdentifierForLog(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    return maskEmailAddress(trimmed.toLowerCase());
  }
  const digits = trimmed.replace(/[^\d+]/g, '');
  if (digits.length >= 6) {
    return maskPhoneNumber(digits);
  }
  return trimmed.length <= 2 ? '***' : `${trimmed.slice(0, 2)}***`;
}

function isSafePublicUrlOrAssetPath(raw: string): boolean {
  const val = raw.trim();
  if (!val) return true;
  if (val.startsWith('/assets/') || val.startsWith('/uploads/') || val.startsWith('/api/media/')) {
    return !val.includes('..');
  }
  if (/^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(val)) {
    return val.length <= 2 * 1024 * 1024;
  }
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const CF_ALLOWED_MEDIA_SPECS: Record<string, { ext: string; folder: 'videos' | 'materials' | 'thumbnails'; maxBytes: number }> = {
  'video/mp4': { ext: 'mp4', folder: 'videos', maxBytes: 500 * 1024 * 1024 },
  'video/webm': { ext: 'webm', folder: 'videos', maxBytes: 500 * 1024 * 1024 },
  'video/quicktime': { ext: 'mov', folder: 'videos', maxBytes: 500 * 1024 * 1024 },
  'image/jpeg': { ext: 'jpg', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'image/jpg': { ext: 'jpg', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'image/png': { ext: 'png', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'image/webp': { ext: 'webp', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'application/pdf': { ext: 'pdf', folder: 'materials', maxBytes: 25 * 1024 * 1024 },
};

const CF_MEDIA_EXT_TO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

function resolveCfMediaSpec(rawMime: string, rawFileName: string, requestedFolder?: string) {
  const cleanMime = rawMime.split(';')[0].trim().toLowerCase();
  const cleanName = String(rawFileName || '').trim();
  const nameExt = cleanName.includes('.') ? cleanName.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  if (nameExt && ['svg', 'html', 'htm', 'js', 'mjs', 'cjs', 'exe', 'sh', 'php'].includes(nameExt)) {
    return null;
  }
  const spec = CF_ALLOWED_MEDIA_SPECS[cleanMime];
  if (!spec) return null;
  if (nameExt) {
    const extMime = CF_MEDIA_EXT_TO_MIME[nameExt];
    if (!extMime) return null;
    if (extMime.split('/')[0] !== cleanMime.split('/')[0]) return null;
  }
  const folder: 'videos' | 'materials' | 'thumbnails' =
    requestedFolder === 'videos' || requestedFolder === 'materials' || requestedFolder === 'thumbnails'
      ? requestedFolder
      : spec.folder;
  return { mime: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime, ext: spec.ext, folder, maxBytes: spec.maxBytes };
}

function parseCfHttpByteRange(
  rangeHeader: string | null | undefined,
  totalSize?: number
): { kind: 'none' } | { kind: 'invalid' } | { kind: 'range'; start?: number; end?: number; suffix?: number } {
  if (!rangeHeader) return { kind: 'none' };
  const raw = rangeHeader.trim();
  if (!raw.startsWith('bytes=') || raw.includes(',')) return { kind: 'invalid' };
  const spec = raw.slice('bytes='.length).trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return { kind: 'invalid' };
  const startPart = spec.slice(0, dashIdx).trim();
  const endPart = spec.slice(dashIdx + 1).trim();
  if (!startPart && !endPart) return { kind: 'invalid' };
  if (totalSize !== undefined && totalSize <= 0) return { kind: 'invalid' };

  if (!startPart) {
    const suffixLen = Number(endPart);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return { kind: 'invalid' };
    if (totalSize !== undefined) {
      const start = Math.max(0, totalSize - suffixLen);
      return { kind: 'range', start, end: totalSize - 1 };
    }
    return { kind: 'range', suffix: suffixLen };
  }
  const start = Number(startPart);
  const end = endPart ? Number(endPart) : undefined;
  if (!Number.isInteger(start) || start < 0 || (end !== undefined && (!Number.isInteger(end) || start > end))) {
    return { kind: 'invalid' };
  }
  if (totalSize !== undefined) {
    if (start >= totalSize) return { kind: 'invalid' };
    return { kind: 'range', start, end: Math.min(end ?? totalSize - 1, totalSize - 1) };
  }
  return { kind: 'range', start, end };
}

function sanitizeValidatedImageDataUrl(dataUrl: string): string {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Only PNG, JPEG, or WEBP base64 image uploads are permitted.');
  }
  if (match[2].length === 0 || match[2].length > 1024 * 1024) {
    throw new Error('Uploaded image must be under 750 KB for Cloudflare D1 storage or hosted via https URL.');
  }
  return dataUrl;
}

function parseStringJsonArray(raw: string | null | undefined, max = 30): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x).trim()).filter(Boolean).slice(0, max) : [];
  } catch {
    return [];
  }
}

function sanitizeAccount(acc: AuthAccountRow) {
  const activationStatus = acc.activation_status || (acc.password_hash ? 'active' : 'pending_activation');
  return {
    uid: acc.uid,
    studentId: acc.student_id,
    admissionNumber: acc.admission_number || acc.student_id || '',
    displayName: acc.full_name,
    email: acc.email || '',
    phoneNumber: acc.phone_e164 || '',
    countryCode: acc.country_code || '+91',
    role: acc.role,
    permissions: parsePermissions(acc.permissions_json, acc.role),
    branchId: acc.branch_id,
    branchScope: acc.branch_scope,
    curriculum: acc.curriculum,
    classId: acc.class_id || '',
    subject: acc.subject || '',
    batchId: acc.batch_id || '',
    academicSession: acc.academic_session || '2026-27',
    learningMode: acc.learning_mode || '',
    guardianName: acc.guardian_name || '',
    motherName: acc.mother_name || '',
    dob: acc.dob || '',
    gender: acc.gender || '',
    address: acc.address || '',
    admissionDate: acc.admission_date || '',
    assignedTeacherUid: acc.assigned_teacher_uid || null,
    qualification: acc.qualification || '',
    joiningDate: acc.joining_date || '',
    assignedClasses: parseStringJsonArray(acc.assigned_classes_json),
    assignedBatches: parseStringJsonArray(acc.assigned_batches_json),
    country: acc.country || 'India',
    registrationMethod: acc.registration_method || '',
    phoneVerified: Boolean(acc.phone_verified),
    emailVerified: Boolean(acc.email_verified),
    admissionStatus: acc.admission_status,
    accountStatus: acc.account_status,
    activationStatus,
    activatedAt: acc.activated_at || null,
    mustChangePassword: Boolean(acc.must_change_password),
    enrollmentStatus:
      acc.admission_status === 'Admitted'
        ? 'enrolled'
        : isBlockedAccountStatus(acc.account_status) || acc.admission_status === 'Inactive'
        ? 'suspended'
        : 'pending_review',
    timezone: acc.branch_id === 'online-global' ? 'GST' : 'IST',
  };
}

function sanitizeStaffAccountForAdmin(acc: AuthAccountRow, activeSessionCount?: number) {
  return {
    ...sanitizeAccount(acc),
    salary: typeof acc.salary === 'number' ? acc.salary : null,
    hasPasswordSet: Boolean(acc.password_hash),
    passwordUpdatedAt: acc.password_updated_at || null,
    archivedAt: acc.archived_at || null,
    deactivatedAt: acc.deactivated_at || null,
    statusReason: acc.status_reason || null,
    statusUpdatedByUid: acc.status_updated_by_uid || null,
    ...(typeof activeSessionCount === 'number' ? { activeSessionCount } : {}),
  };
}

function getClientIp(req: Request): string {
  return (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'edge-client'
  );
}

async function readJsonBody<T = Record<string, unknown>>(req: Request): Promise<T> {
  const text = await req.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

async function resolveRequestAuth(
  req: Request,
  env: CloudflareEnv,
  store: EriD1Store | null
): Promise<{
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  ctx?: AuthenticatedContext;
  decoded?: VerifiedFirebaseToken;
}> {
  const authHeader = req.headers.get('authorization') || '';
  let token = '';
  let usedCookie = false;

  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookieTok = parseCookie(req.headers.get('cookie'), 'eri_session');
    if (cookieTok) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        if (!isOriginAllowedForCookieMutation(req, env)) {
          return { ok: false, status: 403, error: 'Cross-origin cookie mutation rejected.' };
        }
        const csrfCookie = parseCookie(req.headers.get('cookie'), 'eri_csrf') || '';
        const csrfHeader = req.headers.get('x-csrf-token') || '';
        if (csrfCookie.length < 16 || !timingSafeEqualStr(csrfCookie, csrfHeader)) {
          return { ok: false, status: 403, error: 'Invalid or missing CSRF token.' };
        }
      }
      token = cookieTok;
      usedCookie = true;
    }
  }

  if (!token) {
    return { ok: false, status: 401, error: 'Missing authentication token.' };
  }

  const sessionPayload = await verifySessionToken(env, token);
  if (sessionPayload) {
    if (!store) {
      return { ok: false, status: 503, error: 'Database binding (DB) is not configured on Cloudflare Pages.' };
    }
    const account = await store.getAccountByUid(sessionPayload.uid);
    if (!account) {
      return { ok: false, status: 401, error: 'Session account no longer exists.' };
    }
    if (account.token_version !== sessionPayload.tokenVersion) {
      const isMulti = isMultiDeviceRole(account.role);
      return {
        ok: false,
        status: 401,
        code: isMulti ? 'SESSION_REVOKED' : 'SESSION_REPLACED',
        error: isMulti
          ? 'Your session has been revoked or invalidated. Please sign in again.'
          : 'Session expired or replaced by a new device. Please sign in again.',
      };
    }
    if (isBlockedAccountStatus(account.account_status) || account.admission_status === 'Inactive') {
      return { ok: false, status: 403, error: 'Account is suspended, deactivated, or archived.' };
    }
    if (sessionPayload.sid) {
      const sessionRow = await store.getUserSessionById(sessionPayload.sid);
      if (!sessionRow || sessionRow.uid !== account.uid) {
        return {
          ok: false,
          status: 401,
          code: 'SESSION_REVOKED',
          error: 'Session is invalid or has been revoked. Please sign in again.',
        };
      }
      if (sessionRow.revoked_at) {
        return {
          ok: false,
          status: 401,
          code: 'SESSION_REVOKED',
          error: 'This session has been revoked. Please sign in again.',
        };
      }
      if (sessionRow.expires_at <= store.nowIso()) {
        return {
          ok: false,
          status: 401,
          code: 'SESSION_EXPIRED',
          error: 'Your session has expired. Please sign in again.',
        };
      }
      await store.touchUserSession(sessionPayload.sid);
    }
    return {
      ok: true,
      status: 200,
      ctx: {
        uid: account.uid,
        studentId: account.student_id || null,
        email: account.email || undefined,
        emailVerified: Boolean(account.email_verified),
        phoneNumber: account.phone_e164 || undefined,
        phoneVerified: Boolean(account.phone_verified),
        role: account.role,
        permissions: parsePermissions(account.permissions_json, account.role),
        branchId: account.branch_id,
        branchScope: account.branch_scope,
        displayName: account.full_name,
        accountStatus: account.account_status,
        admissionStatus: account.admission_status,
        authSource: 'eri_session',
        sessionId: sessionPayload.sid,
      },
    };
  }

  if (usedCookie) {
    return { ok: false, status: 401, error: 'Invalid or expired ERI session cookie.' };
  }

  try {
    const projectId = env.FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_PROJECT_ID;
    const decoded = await verifyFirebaseIdToken(token, projectId);
    if (!decoded.email_verified) {
      return { ok: false, status: 403, error: 'Verified email authentication required.' };
    }

    const existingAcc = store
      ? (await store.getAccountByUid(decoded.uid)) ||
        (decoded.email ? await store.getAccountByEmail(decoded.email) : null)
      : null;

    if (existingAcc && (isBlockedAccountStatus(existingAcc.account_status) || existingAcc.admission_status === 'Inactive')) {
      return { ok: false, status: 403, error: 'Account is suspended, deactivated, or archived.' };
    }

    const isBootstrapAdmin = Boolean(decoded.email_verified) && decoded.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;
    const resolvedRole: ServerRole =
      isBootstrapAdmin && (!existingAcc || isAnyAdminRole(existingAcc.role))
        ? 'super_admin'
        : existingAcc?.role || 'student';
    const resolvedBranchId: ServerBranchId = existingAcc?.branch_id || 'sobhan';
    const resolvedBranchScope: ServerBranchScope =
      resolvedRole === 'super_admin' ? 'all' : existingAcc?.branch_scope || 'none';

    return {
      ok: true,
      status: 200,
      decoded,
      ctx: {
        uid: existingAcc?.uid || decoded.uid,
        studentId: existingAcc?.student_id || null,
        email: decoded.email,
        emailVerified: Boolean(decoded.email_verified),
        phoneNumber: decoded.phone_number,
        phoneVerified: Boolean(existingAcc?.phone_verified),
        role: resolvedRole,
        permissions: parsePermissions(existingAcc?.permissions_json, resolvedRole),
        branchId: resolvedBranchId,
        branchScope: resolvedBranchScope,
        displayName: existingAcc?.full_name || String(decoded.name || decoded.email || 'ERI User'),
        accountStatus: existingAcc?.account_status || 'active',
        admissionStatus: existingAcc?.admission_status || 'Pending Approval',
        authSource: 'firebase',
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.',
    };
  }
}

async function rateLimitOrRespond(
  req: Request,
  env: CloudflareEnv,
  scope: string,
  max: number,
  windowMs: number
): Promise<Response | null> {
  const res = await checkEdgeRateLimit(env.DB, `${scope}:${getClientIp(req)}`, max, windowMs);
  if (!res.allowed) {
    return jsonResponse(
      {
        error: `Too many requests. Please try again in ${res.retryAfterSec} seconds.`,
        retryAfterSec: res.retryAfterSec,
      },
      429,
      { 'Retry-After': String(res.retryAfterSec) }
    );
  }
  return null;
}

export async function onRequest(context: PagesEventContext<CloudflareEnv>): Promise<Response> {
  const { request: req, env } = context;
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  let store: EriD1Store | null = null;
  if (env.DB) {
    store = new EriD1Store(env.DB);
  }

  const requireDb = async (): Promise<EriD1Store> => {
    if (!store) {
      throw new Error(
        'Cloudflare D1 database binding "DB" is not configured. Bind your D1 database as DB in Cloudflare Workers/Pages settings.'
      );
    }
    await store.ensureReady();
    return store;
  };

  try {
    // =========================================================================
    // HEALTH & CAPABILITIES (Works even before DB check if static probe)
    // =========================================================================

    if (method === 'GET' && path === '/api/health') {
      const firebaseProjectId = env.FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_PROJECT_ID;
      let dbConnected = false;
      if (store) {
        try {
          await store.ensureReady();
          await store.db.prepare('SELECT 1 AS ok').first();
          dbConnected = true;
        } catch {
          dbConnected = false;
        }
      }
      return jsonResponse({
        status: dbConnected ? 'ok' : 'degraded',
        service: 'eri-edtech-api',
        runtime: 'cloudflare-pages-functions',
        firebaseProjectId,
        databaseConnected: dbConnected,
        sessionSecretConfigured: Boolean(getConfiguredSessionSecret(env)),
      });
    }

    if (method === 'GET' && path === '/api/auth/capabilities') {
      const razorpayEnabled = Boolean(
        env.RAZORPAY_ENABLED === 'true' && env.RAZORPAY_KEY_ID?.trim() && env.RAZORPAY_KEY_SECRET?.trim()
      );
      return jsonResponse({
        emailOtpEnabled: true,
        emailOtpConfigured: isEmailOtpConfigured(env),
        emailOtpPurposeOnly: ['activation', 'password_recovery'],
        publicStudentSelfRegistrationDisabled: true,
        adminAssistedResetEnabled: true,
        emailVerificationEnabled: true,
        emailNotificationsConfigured: isEmailNotificationConfigured(env),
        razorpayEnabled,
        livekitEnabled: Boolean(
          env.LIVEKIT_URL?.trim() && env.LIVEKIT_API_KEY?.trim() && env.LIVEKIT_API_SECRET?.trim()
        ),
      });
    }

    if (method === 'GET' && path === '/api/auth/csrf') {
      const existing = parseCookie(req.headers.get('cookie'), 'eri_csrf');
      if (existing && existing.length >= 16) {
        return jsonResponse({ csrfToken: existing });
      }
      const csrf = buildCsrfOnlyCookieHeader(req, env);
      return jsonResponse({ csrfToken: csrf.csrfToken }, 200, { 'Set-Cookie': csrf.header });
    }

    // Initialize D1 schema idempotently for DB-backed routes
    if (store) {
      await store.ensureReady();
    }

    const requireAuth = async (): Promise<{ ctx: AuthenticatedContext } | Response> => {
      const resolved = await resolveRequestAuth(req, env, store);
      if (!resolved.ok || !resolved.ctx) {
        return jsonResponse(
          { error: resolved.error || 'Unauthorized', ...(resolved.code ? { code: resolved.code } : {}) },
          resolved.status
        );
      }
      return { ctx: resolved.ctx };
    };

    const requireSuperAdmin = async (): Promise<{ ctx: AuthenticatedContext } | Response> => {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (!isSuperAdminRole(auth.ctx.role)) {
        return jsonResponse({ error: 'Super Administrator privileges required.' }, 403);
      }
      return auth;
    };

    const requireAdmin = async (): Promise<{ ctx: AuthenticatedContext } | Response> => {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (!isAnyAdminRole(auth.ctx.role)) {
        return jsonResponse({ error: 'Administrator privileges required.' }, 403);
      }
      return auth;
    };

    const requireAdminOrManager = async (): Promise<{ ctx: AuthenticatedContext } | Response> => {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (!isAdminOrManagerRole(auth.ctx.role)) {
        return jsonResponse({ error: 'Administrator or Branch Manager privileges required.' }, 403);
      }
      return auth;
    };

    const requireStaffOrAdmin = async (): Promise<{ ctx: AuthenticatedContext } | Response> => {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (!isAdminOrManagerRole(auth.ctx.role) && auth.ctx.role !== 'teacher') {
        return jsonResponse({ error: 'Staff or Administrator privileges required.' }, 403);
      }
      return auth;
    };

    const hasPermission = (ctx: AuthenticatedContext | undefined, permission: string): boolean => {
      if (!ctx) return false;
      if (isAnyAdminRole(ctx.role) || ctx.permissions.includes('*')) return true;
      return ctx.permissions.includes(permission);
    };

    // =========================================================================
    // INTEGRATION STATUS & ADMIN LIVE INTEGRATION HEALTH DASHBOARD
    // =========================================================================

    if (method === 'GET' && path === '/api/integrations/status') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const razorpayEnabled = env.RAZORPAY_ENABLED === 'true';
      return jsonResponse({
        geminiConfigured: Boolean(env.GEMINI_API_KEY?.trim()),
        razorpayConfigured: Boolean(
          razorpayEnabled && env.RAZORPAY_KEY_ID?.trim() && env.RAZORPAY_KEY_SECRET?.trim()
        ),
        razorpayEnabled,
        razorpayWebhookConfigured: Boolean(razorpayEnabled && env.RAZORPAY_WEBHOOK_SECRET?.trim()),
        whatsappConfigured: Boolean(env.WHATSAPP_ACCESS_TOKEN?.trim() && env.WHATSAPP_PHONE_NUMBER_ID?.trim()),
        livekitConfigured: Boolean(
          env.LIVEKIT_URL?.trim() && env.LIVEKIT_API_KEY?.trim() && env.LIVEKIT_API_SECRET?.trim()
        ),
        emailOtpEnabled: true,
        emailOtpConfigured: isEmailOtpConfigured(env),
        emailNotificationsConfigured: isEmailNotificationConfigured(env),
      });
    }

    if (
      (method === 'GET' && path === '/api/admin/integrations/health') ||
      (method === 'POST' && path === '/api/admin/integrations/health/probe')
    ) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const probeLive = method === 'POST' || url.searchParams.get('live') === 'true';
      const report = await runLiveIntegrationsHealthCheck(env, {
        probeLive,
        checkDatabase: async () => {
          const t0 = Date.now();
          if (!store) {
            return {
              ok: false,
              detail: 'Cloudflare D1 binding "DB" is not attached.',
              latencyMs: Date.now() - t0,
            };
          }
          try {
            const row = await store.db.prepare('SELECT COUNT(*) AS cnt FROM auth_accounts').first<{ cnt: number }>();
            return {
              ok: true,
              detail: `D1 query succeeded (${Number(row?.cnt || 0)} auth account(s)).`,
              latencyMs: Date.now() - t0,
            };
          } catch (err) {
            return {
              ok: false,
              detail: err instanceof Error ? err.message : 'D1 query failed',
              latencyMs: Date.now() - t0,
            };
          }
        },
      });
      if (probeLive && store) {
        await store.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'ADMIN_INTEGRATION_HEALTH_PROBE',
          targetPath: 'admin/integrations/health',
          branchId: 'all',
          details: `Overall: ${report.overall}`,
        });
      }
      return jsonResponse(report);
    }

    if (method === 'POST' && path === '/api/admin/email/test') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const recipient = env.ADMIN_ALERT_EMAIL?.trim();
      if (!isEmailNotificationConfigured(env) || !recipient) {
        return jsonResponse(
          { error: 'Resend email alerts are not fully configured (RESEND_API_KEY, NOTIFY_FROM_EMAIL, ADMIN_ALERT_EMAIL).' },
          503
        );
      }
      const res = await sendResendEmail(env, {
        to: [recipient],
        subject: '[ERI] Integration Health Verification Email',
        text: `Verified Resend delivery from Education Revolution Institute backend at ${new Date().toISOString()}. Triggered by ${auth.ctx.uid}.`,
      });
      if (res.status !== 'sent' || !res.id) {
        return jsonResponse({ sent: false, error: res.error || 'Resend rejected the test email.' }, 502);
      }
      return jsonResponse({ sent: true, messageId: res.id });
    }

    // =========================================================================
    // SESSION & AUTHENTICATION
    // =========================================================================

    if (method === 'GET' && path === '/api/auth/session') {
      const resolved = await resolveRequestAuth(req, env, store);
      if (!resolved.ok || !resolved.ctx) {
        return jsonResponse(
          { authenticated: false, error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
          resolved.status || 401
        );
      }
      const acc = store ? await store.getAccountByUid(resolved.ctx.uid) : null;
      return jsonResponse({
        authenticated: true,
        sessionId: resolved.ctx.sessionId || null,
        user: acc
          ? sanitizeAccount(acc)
          : {
              uid: resolved.ctx.uid,
              displayName: resolved.ctx.displayName,
              email: resolved.ctx.email || '',
              emailVerified: resolved.ctx.emailVerified,
              role: resolved.ctx.role,
              permissions: resolved.ctx.permissions,
              branchId: resolved.ctx.branchId,
              branchScope: resolved.ctx.branchScope,
              accountStatus: resolved.ctx.accountStatus,
              admissionStatus: resolved.ctx.admissionStatus,
            },
      });
    }

    if (method === 'POST' && path === '/api/auth/logout') {
      const resolved = await resolveRequestAuth(req, env, store);
      const body = await readJsonBody<{ revokeAll?: boolean }>(req).catch(() => ({} as { revokeAll?: boolean }));
      const revokeAll = Boolean(resolved.ok && resolved.ctx && body.revokeAll === true && store);
      let singleRevoked = false;
      if (resolved.ok && resolved.ctx && store) {
        if (body.revokeAll === true) {
          await store.db
            .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
            .bind(store.nowIso(), resolved.ctx.uid)
            .run();
          const count = await store.revokeAllUserSessions(resolved.ctx.uid, {
            revokedByUid: resolved.ctx.uid,
            reason: 'logout_all',
          });
          await store.recordLoginHistory({
            uid: resolved.ctx.uid,
            identifierMasked: maskIdentifierForLog(resolved.ctx.email || resolved.ctx.phoneNumber || resolved.ctx.uid),
            role: resolved.ctx.role,
            eventType: 'SESSION_REVOKED_ALL',
            method: 'session',
            success: true,
            ipAddress: getClientIp(req),
            userAgent: getUserAgent(req),
            details: `Revoked all active sessions via logout (${count} device record(s)).`,
          });
          await store.writeAuditLog({
            actorUid: resolved.ctx.uid,
            actorRole: resolved.ctx.role,
            action: 'SESSION_REVOKED_ALL',
            targetPath: `users/${resolved.ctx.uid}`,
            branchId: resolved.ctx.branchId,
            details: `Revoked all active sessions across devices (${count} record(s)).`,
          });
        } else if (resolved.ctx.sessionId) {
          const result = await store.revokeUserSessionById(resolved.ctx.sessionId, {
            uid: resolved.ctx.uid,
            revokedByUid: resolved.ctx.uid,
            reason: 'logout',
          });
          singleRevoked = result.revoked;
          await store.recordLoginHistory({
            uid: resolved.ctx.uid,
            identifierMasked: maskIdentifierForLog(resolved.ctx.email || resolved.ctx.phoneNumber || resolved.ctx.uid),
            role: resolved.ctx.role,
            eventType: 'SESSION_LOGOUT',
            method: 'session',
            success: true,
            ipAddress: getClientIp(req),
            userAgent: getUserAgent(req),
            details: `Signed out current device (${result.session?.device_label || 'device'}).`,
          });
          await store.writeAuditLog({
            actorUid: resolved.ctx.uid,
            actorRole: resolved.ctx.role,
            action: 'SESSION_LOGOUT',
            targetPath: `sessions/${resolved.ctx.sessionId}`,
            branchId: resolved.ctx.branchId,
            details: `Revoked current device session (${result.session?.device_label || 'device'}).`,
          });
        }
      }
      return jsonResponse(
        { loggedOut: true, sessionsRevoked: Boolean(resolved.ok && resolved.ctx && (revokeAll || singleRevoked)) },
        200,
        { 'Set-Cookie': buildClearCookieHeaders(req) }
      );
    }

    if (method === 'POST' && path === '/api/auth/logout-all') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      await dbStore.db
        .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
        .bind(dbStore.nowIso(), auth.ctx.uid)
        .run();
      const revokedCount = await dbStore.revokeAllUserSessions(auth.ctx.uid, {
        revokedByUid: auth.ctx.uid,
        reason: 'logout_all',
      });
      await dbStore.recordLoginHistory({
        uid: auth.ctx.uid,
        identifierMasked: maskIdentifierForLog(auth.ctx.email || auth.ctx.phoneNumber || auth.ctx.uid),
        role: auth.ctx.role,
        eventType: 'SESSION_REVOKED_ALL',
        method: 'session',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: `Logged out all devices (${revokedCount} active session record(s) revoked).`,
      });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SESSION_REVOKED_ALL',
        targetPath: `users/${auth.ctx.uid}`,
        branchId: auth.ctx.branchId,
        details: `Logged out all devices and invalidated prior session tokens (${revokedCount} record(s)).`,
      });
      return jsonResponse(
        { loggedOut: true, sessionsRevoked: true, revokedCount },
        200,
        { 'Set-Cookie': buildClearCookieHeaders(req) }
      );
    }

    if (method === 'GET' && path === '/api/auth/sessions') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const includeRevoked = url.searchParams.get('includeRevoked') === 'true';
      const sessions = await dbStore.listUserSessions(auth.ctx.uid, auth.ctx.sessionId, includeRevoked);
      return jsonResponse({
        sessions,
        total: sessions.length,
        currentSessionId: auth.ctx.sessionId || null,
      });
    }

    if (method === 'POST' && /^\/api\/auth\/sessions\/[^/]+\/revoke$/.test(path)) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const match = path.match(/^\/api\/auth\/sessions\/([^/]+)\/revoke$/);
      const sessionId = match ? decodeURIComponent(match[1]).trim() : '';
      if (!sessionId || !sessionId.startsWith('sess_')) {
        return jsonResponse({ error: 'Invalid session identifier.' }, 400);
      }
      const existing = await dbStore.getUserSessionById(sessionId);
      if (!existing || existing.uid !== auth.ctx.uid) {
        return jsonResponse({ error: 'Active session not found.' }, 404);
      }
      const result = await dbStore.revokeUserSessionById(sessionId, {
        uid: auth.ctx.uid,
        revokedByUid: auth.ctx.uid,
        reason: sessionId === auth.ctx.sessionId ? 'logout' : 'user_revoked',
      });
      if (result.revoked) {
        await dbStore.recordLoginHistory({
          uid: auth.ctx.uid,
          identifierMasked: maskIdentifierForLog(auth.ctx.email || auth.ctx.phoneNumber || auth.ctx.uid),
          role: auth.ctx.role,
          eventType: 'SESSION_REVOKED',
          method: 'session',
          success: true,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: `Revoked own session (${result.session?.device_label || 'device'}).`,
        });
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'SESSION_REVOKED',
          targetPath: `sessions/${sessionId}`,
          branchId: auth.ctx.branchId,
          details: `User revoked own device session (${result.session?.device_label || 'device'}).`,
        });
      }
      const isCurrent = Boolean(auth.ctx.sessionId && sessionId === auth.ctx.sessionId);
      return jsonResponse(
        {
          revoked: result.revoked,
          alreadyRevoked: Boolean(existing.revoked_at),
          isCurrent,
        },
        200,
        isCurrent ? { 'Set-Cookie': buildClearCookieHeaders(req) } : undefined
      );
    }

    if (method === 'GET' && path === '/api/admin/security/sessions') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = url.searchParams.get('uid')?.trim() || undefined;
      const role = (url.searchParams.get('role') || 'all').trim();
      const includeRevoked = url.searchParams.get('includeRevoked') === 'true';
      const limit = Number(url.searchParams.get('limit') || 100);
      const sessions = await dbStore.listAdminSessions(
        { uid, role, includeRevoked, limit },
        auth.ctx.sessionId
      );
      return jsonResponse({
        sessions,
        total: sessions.length,
        currentSessionId: auth.ctx.sessionId || null,
      });
    }

    if (method === 'POST' && path === '/api/admin/security/sessions/revoke-all') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<{ uid?: string }>(req).catch(() => ({} as { uid?: string }));
      const targetUidRaw = typeof body.uid === 'string' ? body.uid.trim() : '';
      const targetUid = targetUidRaw || auth.ctx.uid;
      const targetAcc = await dbStore.getAccountByUid(targetUid);
      if (!targetAcc) {
        return jsonResponse({ error: 'Target account not found.' }, 404);
      }
      await dbStore.db
        .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
        .bind(dbStore.nowIso(), targetUid)
        .run();
      const revokedCount = await dbStore.revokeAllUserSessions(targetUid, {
        revokedByUid: auth.ctx.uid,
        reason: targetUid === auth.ctx.uid ? 'logout_all' : 'admin_revoked_all',
      });
      await dbStore.recordLoginHistory({
        uid: targetUid,
        identifierMasked: maskIdentifierForLog(targetAcc.email || targetAcc.phone_e164 || targetUid),
        role: targetAcc.role,
        eventType: 'SESSION_REVOKED_ALL',
        method: 'admin_security',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: `Revoked all sessions (${revokedCount} active record(s)) by Super Admin.`,
      });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SESSION_REVOKED_ALL',
        targetPath: `users/${targetUid}`,
        branchId: 'all',
        details: `Super Admin revoked all sessions for ${targetAcc.role} (${revokedCount} record(s)).`,
      });
      const isCurrentUser = targetUid === auth.ctx.uid;
      return jsonResponse(
        {
          revoked: true,
          sessionsRevoked: true,
          targetUid,
          revokedCount,
          isCurrentUser,
        },
        200,
        isCurrentUser ? { 'Set-Cookie': buildClearCookieHeaders(req) } : undefined
      );
    }

    if (method === 'POST' && /^\/api\/admin\/security\/sessions\/[^/]+\/revoke$/.test(path)) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const match = path.match(/^\/api\/admin\/security\/sessions\/([^/]+)\/revoke$/);
      const sessionId = match ? decodeURIComponent(match[1]).trim() : '';
      if (!sessionId || !sessionId.startsWith('sess_')) {
        return jsonResponse({ error: 'Invalid session identifier.' }, 400);
      }
      const existing = await dbStore.getUserSessionById(sessionId);
      if (!existing) {
        return jsonResponse({ error: 'Session not found.' }, 404);
      }
      const result = await dbStore.revokeUserSessionById(sessionId, {
        revokedByUid: auth.ctx.uid,
        reason: 'admin_revoked',
      });
      if (result.revoked) {
        const targetAcc = await dbStore.getAccountByUid(existing.uid);
        await dbStore.recordLoginHistory({
          uid: existing.uid,
          identifierMasked: maskIdentifierForLog(targetAcc?.email || targetAcc?.phone_e164 || existing.uid),
          role: existing.role,
          eventType: 'SESSION_REVOKED_BY_ADMIN',
          method: 'admin_security',
          success: true,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: `Super Admin revoked session (${existing.device_label}).`,
        });
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'SESSION_REVOKED_BY_ADMIN',
          targetPath: `sessions/${sessionId}`,
          branchId: 'all',
          details: `Super Admin revoked ${existing.role} session on ${existing.device_label}.`,
        });
      }
      const isCurrent = Boolean(auth.ctx.sessionId && sessionId === auth.ctx.sessionId);
      return jsonResponse(
        {
          revoked: result.revoked,
          alreadyRevoked: Boolean(existing.revoked_at),
          isCurrent,
        },
        200,
        isCurrent ? { 'Set-Cookie': buildClearCookieHeaders(req) } : undefined
      );
    }

    if (method === 'POST' && path === '/api/auth/firebase-exchange') {
      const limited = await rateLimitOrRespond(req, env, 'firebase_exchange', 20, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const ipAddress = getClientIp(req);
      const userAgent = getUserAgent(req);
      const body = await readJsonBody<{ idToken?: string; rememberMe?: boolean }>(req).catch(
        () => ({} as { idToken?: string; rememberMe?: boolean })
      );
      const authHeader = req.headers.get('authorization') || '';
      const bodyToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
      const rawIdToken = bodyToken || bearerToken;
      if (!rawIdToken) {
        return jsonResponse({ error: 'Firebase ID token is required.' }, 400);
      }

      let decoded: VerifiedFirebaseToken;
      try {
        const projectId = env.FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_PROJECT_ID;
        decoded = await verifyFirebaseIdToken(rawIdToken, projectId);
      } catch (err) {
        await dbStore.recordLoginHistory({
          uid: null,
          identifierMasked: null,
          role: null,
          eventType: 'FIREBASE_EXCHANGE_FAILED',
          method: 'firebase_google',
          success: false,
          ipAddress,
          userAgent,
          details: 'Invalid or expired Firebase ID token.',
        });
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.' },
          401
        );
      }

      if (!decoded.email_verified || !decoded.email) {
        await dbStore.recordLoginHistory({
          uid: decoded.uid,
          identifierMasked: maskIdentifierForLog(decoded.email),
          role: null,
          eventType: 'FIREBASE_EXCHANGE_FAILED',
          method: 'firebase_google',
          success: false,
          ipAddress,
          userAgent,
          details: 'Verified email required for Firebase session exchange.',
        });
        return jsonResponse({ error: 'Verified email authentication required.' }, 403);
      }

      const cleanEmail = decoded.email.toLowerCase();
      const existingAcc = (await dbStore.getAccountByUid(decoded.uid)) || (await dbStore.getAccountByEmail(cleanEmail));
      const isBootstrapAdmin = cleanEmail === BOOTSTRAP_ADMIN_EMAIL;

      if (!existingAcc) {
        await dbStore.recordLoginHistory({
          uid: decoded.uid,
          identifierMasked: maskIdentifierForLog(cleanEmail),
          role: isBootstrapAdmin ? 'super_admin' : 'student',
          eventType: 'FIREBASE_EXCHANGE_DENIED',
          method: 'firebase_google',
          success: false,
          ipAddress,
          userAgent,
          details: isBootstrapAdmin
            ? 'Super Admin Google identity verified but account setup is not initialized yet.'
            : 'No active ERI account matches verified Google email.',
        });
        return jsonResponse(
          {
            error: isBootstrapAdmin
              ? 'Super Admin account setup has not been completed yet.'
              : 'No active ERI account is registered for this email address. Public student self-registration is disabled.',
            code: isBootstrapAdmin ? 'ADMIN_SETUP_REQUIRED' : 'ACCOUNT_NOT_REGISTERED',
          },
          403
        );
      }

      if (
        isBlockedAccountStatus(existingAcc.account_status) ||
        existingAcc.admission_status === 'Inactive' ||
        existingAcc.admission_status === 'Rejected'
      ) {
        await dbStore.recordLoginHistory({
          uid: existingAcc.uid,
          identifierMasked: maskIdentifierForLog(cleanEmail),
          role: existingAcc.role,
          eventType: 'FIREBASE_EXCHANGE_BLOCKED',
          method: 'firebase_google',
          success: false,
          ipAddress,
          userAgent,
          details: `Blocked Firebase login for ${existingAcc.account_status}/${existingAcc.admission_status} account.`,
        });
        return jsonResponse(
          { error: 'This account is suspended or inactive. Contact institute administration.' },
          403
        );
      }

      const resolvedRole: ServerRole =
        isBootstrapAdmin && isAnyAdminRole(existingAcc.role) ? 'super_admin' : existingAcc.role;
      const effectiveScope: ServerBranchScope =
        resolvedRole === 'super_admin'
          ? 'all'
          : resolvedRole === 'admin'
          ? existingAcc.branch_scope
          : resolvedRole === 'branch_manager'
          ? existingAcc.branch_id
          : resolvedRole === 'teacher'
          ? existingAcc.branch_scope
          : 'none';

      const shouldRemember = body.rememberMe !== false;
      if (!existingAcc.email_verified || existingAcc.activation_status === 'pending_activation') {
        await dbStore.markEmailVerifiedFromFirebase(existingAcc.uid);
      }
      await dbStore.clearFailedLogins(existingAcc.uid);
      const isMulti = isMultiDeviceRole(resolvedRole);
      const tokenVersion = isMulti
        ? Number(((await dbStore.getAccountByUid(existingAcc.uid)) || existingAcc).token_version || 1)
        : await dbStore.rotateSessionTokenVersion(existingAcc.uid);
      const freshAcc = (await dbStore.getAccountByUid(existingAcc.uid)) || existingAcc;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(env.SESSION_TTL_HOURS || 24)
      );
      const sid = isMulti
        ? (
            await dbStore.createUserSession({
              uid: freshAcc.uid,
              role: resolvedRole,
              tokenVersion,
              authMethod: 'firebase_google',
              ipAddress,
              userAgent,
              rememberMe: shouldRemember,
              ttlSeconds: serverTtlSeconds,
            })
          ).sessionId
        : undefined;
      const token = await signSessionToken(
        env,
        {
          uid: freshAcc.uid,
          role: resolvedRole,
          branchId: freshAcc.branch_id,
          branchScope: effectiveScope,
          tokenVersion,
          ...(sid ? { sid } : {}),
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, cookieTtlSeconds);

      await dbStore.recordLoginHistory({
        uid: freshAcc.uid,
        identifierMasked: maskIdentifierForLog(cleanEmail),
        role: resolvedRole,
        eventType: 'FIREBASE_EXCHANGE_SUCCESS',
        method: 'firebase_google',
        success: true,
        ipAddress,
        userAgent,
        details: 'Exchanged verified Firebase ID token for signed single-device ERI session cookie.',
      });
      await dbStore.writeAuditLog({
        actorUid: freshAcc.uid,
        actorRole: resolvedRole,
        action: 'FIREBASE_SESSION_EXCHANGED',
        targetPath: `users/${freshAcc.uid}`,
        branchId: freshAcc.branch_id,
        details: `Verified Firebase session synced for ${maskEmailAddress(cleanEmail)}.`,
      });

      const userPayload = sanitizeAccount(freshAcc);
      userPayload.role = resolvedRole;
      return jsonResponse(
        {
          exchanged: true,
          token,
          csrfToken: cookies.csrfToken,
          user: userPayload,
        },
        200,
        { 'Set-Cookie': cookies.headers }
      );
    }

    // MODULE 1: SUPER ADMIN AUTH (+91 7319785754)
    if (method === 'GET' && path === '/api/auth/admin/status') {
      const dbStore = await requireDb();
      const initialized = await dbStore.hasInitializedAdmin(PRIMARY_ADMIN_E164);
      return jsonResponse({
        initialized,
        countryCode: '+91',
        maskedMobile: maskPhoneNumber(PRIMARY_ADMIN_E164),
        maskedAdminEmail: maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL),
        requiresVerification: true,
        methods: {
          emailOtp: isEmailOtpConfigured(env),
          bootstrapKey: Boolean(env.ADMIN_BOOTSTRAP_KEY?.trim()),
          googleBootstrap: true,
        },
      });
    }

    if (method === 'POST' && path === '/api/auth/admin/setup/request-otp') {
      const limited = await rateLimitOrRespond(req, env, 'admin_setup_otp', 5, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { email, phoneNumber, countryCode = '+91' } = await readJsonBody<{
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
      }>(req);

      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhoneRaw = String(phoneNumber || '').trim();
      if (!cleanEmail && !cleanPhoneRaw) {
        return jsonResponse(
          { error: 'Enter the authorized Super Admin Gmail address or mobile number.' },
          400
        );
      }
      if (cleanEmail && cleanEmail !== BOOTSTRAP_ADMIN_EMAIL) {
        return jsonResponse(
          { error: 'Initial setup verification is restricted to the authorized Super Admin Gmail account.' },
          403
        );
      }
      if (cleanPhoneRaw) {
        let normalizedE164 = '';
        try {
          normalizedE164 = normalizePhoneNumber(countryCode, cleanPhoneRaw).e164;
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'Invalid phone number.' }, 400);
        }
        if (normalizedE164 !== PRIMARY_ADMIN_E164) {
          return jsonResponse(
            { error: 'Initial setup verification is restricted to the authorized Super Admin number.' },
            403
          );
        }
      }
      if (await dbStore.hasInitializedAdmin(PRIMARY_ADMIN_E164)) {
        return jsonResponse(
          { error: 'Super Admin account is already initialized. Please sign in.' },
          409
        );
      }
      if (!isEmailOtpConfigured(env)) {
        return jsonResponse(
          {
            error:
              'Email OTP service (Resend) is not configured on the server. Set RESEND_API_KEY and NOTIFY_FROM_EMAIL, or use Continue with Google (educationrevolution90@gmail.com) or ADMIN_BOOTSTRAP_KEY.',
          },
          503
        );
      }

      const cooldown = await dbStore.getLatestOtpCooldownRemaining(PRIMARY_ADMIN_E164, 'admin_setup');
      if (cooldown > 0) {
        return jsonResponse(
          {
            error: `Please wait ${cooldown} seconds before requesting another setup OTP.`,
            retryAfterSec: cooldown,
          },
          429,
          { 'Retry-After': String(cooldown) }
        );
      }

      const challengeId = dbStore.generateId('otp_adm');
      const otpCode = randomOtpCode();
      const codeHash = await hashOtpCode(env, challengeId, otpCode);
      const nowMs = Date.now();
      const ipHash = (await sha256Hex(getClientIp(req))).slice(0, 24);

      await dbStore.invalidateAndInsertEmailOtp({
        challenge_id: challengeId,
        phone_e164: PRIMARY_ADMIN_E164,
        target_uid: 'admin_super_7319785754',
        email: BOOTSTRAP_ADMIN_EMAIL,
        ip_hash: ipHash,
        purpose: 'admin_setup',
        code_hash: codeHash,
        provider: 'resend',
        attempts: 0,
        max_attempts: 5,
        verified: 0,
        verification_token: null,
        used: 0,
        resend_available_at: nowMs + 60 * 1000,
        expires_at: nowMs + 5 * 60 * 1000,
        created_at: nowMs,
      });

      const delivery = await sendOtpEmail(env, {
        toEmail: BOOTSTRAP_ADMIN_EMAIL,
        recipientName: 'Chand Sir',
        otpCode,
        purpose: 'activation',
        roleLabel: 'Super Admin Setup',
      });
      if (delivery.status !== 'sent') {
        return jsonResponse(
          { error: delivery.error || 'Unable to send Super Admin setup OTP email via Resend.' },
          502
        );
      }

      await dbStore.writeAuditLog({
        actorUid: 'admin_super_7319785754',
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_SETUP_OTP_SENT',
        targetPath: 'admins/admin_super_7319785754',
        branchId: 'all',
        details: `Sent Super Admin bootstrap OTP to ${maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL)}.`,
      });

      return jsonResponse({
        sent: true,
        challengeId,
        maskedEmail: maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL),
        expiresInSeconds: 300,
        cooldownSeconds: 60,
      });
    }

    if (method === 'POST' && path === '/api/auth/admin/setup/verify-otp') {
      const limited = await rateLimitOrRespond(req, env, 'admin_setup_verify_otp', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { email, phoneNumber, countryCode = '+91', challengeId, otpCode } = await readJsonBody<{
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        challengeId?: string;
        otpCode?: string;
      }>(req);

      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhoneRaw = String(phoneNumber || '').trim();
      if (!cleanEmail && !cleanPhoneRaw) {
        return jsonResponse(
          { error: 'Enter the authorized Super Admin Gmail address or mobile number.' },
          400
        );
      }
      if (cleanEmail && cleanEmail !== BOOTSTRAP_ADMIN_EMAIL) {
        return jsonResponse(
          { error: 'Initial setup verification is restricted to the authorized Super Admin Gmail account.' },
          403
        );
      }
      if (cleanPhoneRaw) {
        let normalizedE164 = '';
        try {
          normalizedE164 = normalizePhoneNumber(countryCode, cleanPhoneRaw).e164;
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'Invalid phone number.' }, 400);
        }
        if (normalizedE164 !== PRIMARY_ADMIN_E164) {
          return jsonResponse(
            { error: 'Initial setup verification is restricted to the authorized Super Admin number.' },
            403
          );
        }
      }
      if (await dbStore.hasInitializedAdmin(PRIMARY_ADMIN_E164)) {
        return jsonResponse(
          { error: 'Super Admin account is already initialized. Please sign in.' },
          409
        );
      }
      const cleanChallengeId = String(challengeId || '').trim();
      const cleanOtp = String(otpCode || '').trim();
      if (!cleanChallengeId || !/^\d{6}$/.test(cleanOtp)) {
        return jsonResponse({ error: 'Enter a valid 6-digit verification code.' }, 400);
      }

      const setupToken = generateResetToken();
      const ver = await dbStore.verifyEmailOtpChallenge({
        challengeId: cleanChallengeId,
        phoneE164: PRIMARY_ADMIN_E164,
        allowedPurposes: ['admin_setup'],
        verifyOtpFn: (id, storedHash) => verifyOtpHash(env, id, cleanOtp, storedHash),
        verificationToken: setupToken,
      });
      if (!ver.ok) {
        await dbStore.recordLoginHistory({
          uid: 'admin_super_7319785754',
          identifierMasked: maskIdentifierForLog(cleanEmail || BOOTSTRAP_ADMIN_EMAIL),
          role: 'super_admin',
          eventType: 'SUPER_ADMIN_SETUP_OTP_FAILED',
          method: 'email_otp',
          success: false,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: 'Super Admin setup OTP verification failed.',
        });
        return jsonResponse({ error: ver.error }, ver.status);
      }

      await dbStore.writeAuditLog({
        actorUid: 'admin_super_7319785754',
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_SETUP_OTP_VERIFIED',
        targetPath: 'admins/admin_super_7319785754',
        branchId: 'all',
        details: `Verified Super Admin setup OTP sent to ${maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL)}.`,
      });
      await dbStore.recordLoginHistory({
        uid: 'admin_super_7319785754',
        identifierMasked: maskIdentifierForLog(BOOTSTRAP_ADMIN_EMAIL),
        role: 'super_admin',
        eventType: 'SUPER_ADMIN_SETUP_OTP_VERIFIED',
        method: 'email_otp',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: 'Verified 6-digit setup OTP; permanent password setup unlocked.',
      });

      return jsonResponse({
        verified: true,
        setupToken,
        maskedEmail: maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL),
        expiresInSeconds: 600,
      });
    }

    if (method === 'POST' && path === '/api/auth/admin/setup') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'admin_setup', 5, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const {
        email,
        phoneNumber,
        countryCode = '+91',
        fullName = 'Chand Sir',
        password,
        confirmPassword,
        setupToken,
        challengeId,
        otpCode,
        bootstrapKey,
        firebaseIdToken,
        rememberMe,
      } = await readJsonBody<{
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        fullName?: string;
        password?: string;
        confirmPassword?: string;
        setupToken?: string;
        challengeId?: string;
        otpCode?: string;
        bootstrapKey?: string;
        firebaseIdToken?: string;
        rememberMe?: boolean;
      }>(req);

      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhoneRaw = String(phoneNumber || '').trim();
      if (!cleanEmail && !cleanPhoneRaw) {
        return jsonResponse(
          { error: 'Enter the authorized Super Admin Gmail address or mobile number.' },
          400
        );
      }
      if (cleanEmail && cleanEmail !== BOOTSTRAP_ADMIN_EMAIL) {
        return jsonResponse(
          {
            error:
              'Public admin registration is disabled. Initial setup is restricted to the authorized Super Admin Gmail account.',
          },
          403
        );
      }
      if (cleanPhoneRaw) {
        let normalizedE164 = '';
        try {
          normalizedE164 = normalizePhoneNumber(countryCode, cleanPhoneRaw).e164;
        } catch (err) {
          return jsonResponse({ error: err instanceof Error ? err.message : 'Invalid phone number.' }, 400);
        }
        if (normalizedE164 !== PRIMARY_ADMIN_E164) {
          return jsonResponse(
            {
              error:
                'Public admin registration is disabled. Initial setup is restricted to the authorized Super Admin number.',
            },
            403
          );
        }
      }
      if (await dbStore.hasInitializedAdmin(PRIMARY_ADMIN_E164)) {
        return jsonResponse(
          { error: 'Super Admin account is already initialized. Please sign in.' },
          409
        );
      }

      let bootstrapMethod = '';
      const configuredKey = env.ADMIN_BOOTSTRAP_KEY?.trim() || '';
      if (bootstrapKey?.trim() && configuredKey) {
        if (timingSafeEqualStr(bootstrapKey.trim(), configuredKey)) {
          bootstrapMethod = 'bootstrap_key';
        }
      } else if (firebaseIdToken?.trim()) {
        try {
          const projectId = env.FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_PROJECT_ID;
          const decoded = await verifyFirebaseIdToken(firebaseIdToken.trim(), projectId);
          if (decoded.email_verified && decoded.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
            bootstrapMethod = 'google_bootstrap';
          }
        } catch {
          return jsonResponse({ error: 'Invalid or expired Google bootstrap token.' }, 403);
        }
      } else if (setupToken?.trim()) {
        const consumed = await dbStore.consumeVerificationToken(setupToken.trim(), PRIMARY_ADMIN_E164, 'admin_setup');
        if (!consumed) {
          return jsonResponse(
            { error: 'OTP verification session has expired or was already used. Request and verify a new code.' },
            400
          );
        }
        bootstrapMethod = 'email_otp';
      } else if (challengeId?.trim() && otpCode?.trim()) {
        if (!/^\d{6}$/.test(otpCode.trim())) {
          return jsonResponse({ error: 'Enter a valid 6-digit verification code.' }, 400);
        }
        const directToken = generateResetToken();
        const ver = await dbStore.verifyEmailOtpChallenge({
          challengeId: challengeId.trim(),
          phoneE164: PRIMARY_ADMIN_E164,
          allowedPurposes: ['admin_setup'],
          verifyOtpFn: (id, storedHash) => verifyOtpHash(env, id, otpCode.trim(), storedHash),
          verificationToken: directToken,
        });
        if (!ver.ok) {
          return jsonResponse({ error: ver.error }, ver.status);
        }
        const consumed = await dbStore.consumeVerificationToken(directToken, PRIMARY_ADMIN_E164, 'admin_setup');
        if (!consumed) {
          return jsonResponse({ error: 'Verification OTP could not be consumed. Request a new code.' }, 400);
        }
        bootstrapMethod = 'email_otp';
      }

      if (!bootstrapMethod) {
        return jsonResponse(
          {
            error:
              'Super Admin setup requires server verification: verify the 6-digit OTP sent to educationrevolution90@gmail.com, provide a verified Google bootstrap session, or enter the configured ADMIN_BOOTSTRAP_KEY.',
            code: 'ADMIN_BOOTSTRAP_VERIFICATION_REQUIRED',
          },
          403
        );
      }

      if (!password || password !== confirmPassword) {
        return jsonResponse({ error: 'Password and Confirm Password must match.' }, 400);
      }
      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      const hash = await hashPasswordPbkdf2(password);
      const now = dbStore.nowIso();
      const uid = 'admin_super_7319785754';
      const cleanName = String(fullName || 'Chand Sir').trim().slice(0, 120);

      const insertRes = await dbStore.db
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, registration_method,
            phone_verified, email_verified, admission_status, account_status, activation_status, activated_at,
            token_version, password_updated_at, created_at, updated_at
          )
          SELECT ?, NULL, ?, ?, '+91', ?, ?, 'super_admin', '["*"]', 'sobhan', 'all', 'cbse', ?, 0, 1, 'Admitted', 'active', 'active', ?, 1, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM auth_accounts WHERE role IN ('super_admin', 'admin') AND phone_e164 = ?
          )`
        )
        .bind(
          uid,
          cleanName,
          PRIMARY_ADMIN_E164,
          BOOTSTRAP_ADMIN_EMAIL,
          hash,
          `admin_bootstrap_${bootstrapMethod}`,
          now,
          now,
          now,
          now,
          PRIMARY_ADMIN_E164
        )
        .run();

      if (!insertRes.meta?.changes) {
        return jsonResponse(
          { error: 'Super Admin account is already initialized. Please sign in.' },
          409
        );
      }

      await dbStore.writeAuditLog({
        actorUid: uid,
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_INITIAL_SETUP',
        targetPath: `admins/${uid}`,
        branchId: 'all',
        details: `Primary Super Admin (${maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL)}) created PBKDF2-SHA256 credentials via ${bootstrapMethod}.`,
      });
      await dbStore.recordLoginHistory({
        uid,
        identifierMasked: maskIdentifierForLog(BOOTSTRAP_ADMIN_EMAIL),
        role: 'super_admin',
        eventType: 'SUPER_ADMIN_INITIAL_SETUP',
        method: bootstrapMethod,
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: `Initial Super Admin credentials configured via ${bootstrapMethod}.`,
      });

      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(env.SESSION_TTL_HOURS || 24)
      );
      const { sessionId: sid } = await dbStore.createUserSession({
        uid,
        role: 'super_admin',
        tokenVersion: 1,
        authMethod: bootstrapMethod,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        rememberMe: shouldRemember,
        ttlSeconds: serverTtlSeconds,
      });
      const token = await signSessionToken(
        env,
        {
          uid,
          role: 'super_admin',
          branchId: 'sobhan',
          branchScope: 'all',
          tokenVersion: 1,
          sid,
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, cookieTtlSeconds);
      const acc = (await dbStore.getAccountByUid(uid))!;
      return jsonResponse({ token, csrfToken: cookies.csrfToken, user: sanitizeAccount(acc) }, 201, {
        'Set-Cookie': cookies.headers,
      });
    }

    if (method === 'POST' && path === '/api/auth/admin/emergency-recover') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'admin_emergency_recover', 5, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const ipAddress = getClientIp(req);
      const userAgent = getUserAgent(req);

      const configuredKey = env.ADMIN_BOOTSTRAP_KEY?.trim() || '';
      if (!configuredKey) {
        return jsonResponse(
          { error: 'Server emergency recovery key (ADMIN_BOOTSTRAP_KEY) is not configured.' },
          503
        );
      }

      const { bootstrapKey, identifier, email, phoneNumber, countryCode = '+91', newPassword, confirmPassword } =
        await readJsonBody<{
          bootstrapKey?: string;
          identifier?: string;
          email?: string;
          phoneNumber?: string;
          countryCode?: string;
          newPassword?: string;
          confirmPassword?: string;
        }>(req);

      const rawId = String(identifier || email || phoneNumber || '').trim();
      if (!rawId) {
        return jsonResponse({ error: 'Authorized Super Admin email or mobile number is required.' }, 400);
      }
      const maskedId = maskIdentifierForLog(rawId);

      let identityMatches = false;
      if (rawId.includes('@')) {
        identityMatches = rawId.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;
      } else {
        try {
          identityMatches = normalizePhoneNumber(countryCode, rawId).e164 === PRIMARY_ADMIN_E164;
        } catch {
          identityMatches = false;
        }
      }

      if (!identityMatches) {
        await dbStore.recordLoginHistory({
          uid: null,
          identifierMasked: maskedId,
          role: 'super_admin',
          eventType: 'EMERGENCY_RECOVERY_FAILED',
          method: 'bootstrap_key',
          success: false,
          ipAddress,
          userAgent,
          details: 'Rejected emergency recovery for non-Super-Admin identity.',
        });
        return jsonResponse(
          { error: 'Emergency recovery is restricted to the authorized Super Admin identity.' },
          403
        );
      }

      if (!bootstrapKey?.trim() || !timingSafeEqualStr(bootstrapKey.trim(), configuredKey)) {
        await dbStore.recordLoginHistory({
          uid: 'admin_super_7319785754',
          identifierMasked: maskedId,
          role: 'super_admin',
          eventType: 'EMERGENCY_RECOVERY_FAILED',
          method: 'bootstrap_key',
          success: false,
          ipAddress,
          userAgent,
          details: 'Invalid ADMIN_BOOTSTRAP_KEY provided.',
        });
        await dbStore.writeAuditLog({
          actorUid: 'admin_super_7319785754',
          actorRole: 'super_admin',
          action: 'SUPER_ADMIN_EMERGENCY_RECOVERY_FAILED',
          targetPath: 'admins/admin_super_7319785754',
          branchId: 'all',
          details: 'Invalid server emergency recovery key.',
        });
        return jsonResponse({ error: 'Invalid server emergency recovery key.' }, 403);
      }

      const account =
        (await dbStore.getAccountByUid('admin_super_7319785754')) ||
        (await dbStore.getAccountByEmail(BOOTSTRAP_ADMIN_EMAIL)) ||
        (await dbStore.getAccountByPhone(PRIMARY_ADMIN_E164));

      if (!account || !isAnyAdminRole(account.role)) {
        return jsonResponse(
          { error: 'Super Admin account has not been initialized yet. Use First-Time Super Admin Setup.' },
          404
        );
      }

      if (!newPassword || newPassword !== confirmPassword) {
        return jsonResponse({ error: 'New password and confirmation must match.' }, 400);
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      const newHash = await hashPasswordPbkdf2(newPassword);
      const now = dbStore.nowIso();
      await dbStore.db
        .prepare(
          `UPDATE auth_accounts
           SET password_hash = ?, role = 'super_admin', permissions_json = '["*"]', branch_scope = 'all',
               activation_status = 'active', account_status = 'active', must_change_password = 0,
               failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
               password_updated_at = ?, token_version = token_version + 1, updated_at = ?
           WHERE uid = ?`
        )
        .bind(newHash, now, now, account.uid)
        .run();
      await dbStore.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'emergency_recover' });

      await dbStore.recordLoginHistory({
        uid: account.uid,
        identifierMasked: maskIdentifierForLog(account.email || account.phone_e164),
        role: 'super_admin',
        eventType: 'EMERGENCY_RECOVERY_SUCCESS',
        method: 'bootstrap_key',
        success: true,
        ipAddress,
        userAgent,
        details: 'Super Admin password reset via ADMIN_BOOTSTRAP_KEY; all prior sessions revoked.',
      });
      await dbStore.writeAuditLog({
        actorUid: account.uid,
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_EMERGENCY_RECOVERY',
        targetPath: `admins/${account.uid}`,
        branchId: 'all',
        details: 'Super Admin password reset via emergency recovery key; all active sessions invalidated.',
      });

      if (account.email) {
        const secPromise = sendPasswordChangedSecurityEmail(env, {
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'password_reset',
        }).catch(() => {});
        if (context.waitUntil) {
          context.waitUntil(secPromise);
        } else {
          await secPromise;
        }
      }

      return jsonResponse(
        {
          recovered: true,
          sessionsRevoked: true,
          role: 'super_admin',
          message: 'Super Admin password reset successfully and all prior sessions were logged out. You can now sign in.',
        },
        200,
        { 'Set-Cookie': buildClearCookieHeaders(req) }
      );
    }

    // Unified Mobile + Password Login (No OTP on normal sign-in)
    if (method === 'POST' && path === '/api/auth/login') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'unified_login', 20, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { phoneNumber, identifier, email, countryCode = '+91', password, roleHint, rememberMe } =
        await readJsonBody<{
          phoneNumber?: string;
          identifier?: string;
          email?: string;
          countryCode?: string;
          password?: string;
          roleHint?: ServerRole;
          rememberMe?: boolean;
        }>(req);

      const rawId = String(phoneNumber || identifier || email || '').trim();
      if (!rawId || !password) {
        return jsonResponse({ error: 'Registered mobile number, email address, or Student ID and password are required.' }, 400);
      }

      const ipAddress = getClientIp(req);
      const userAgent = getUserAgent(req);
      const maskedId = maskIdentifierForLog(rawId);

      const account = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'LOGIN_LOCKED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: `Account temporarily locked (${retryAfterSec}s remaining).`,
        });
        return jsonResponse(
          {
            error: `Account temporarily locked due to multiple failed attempts. Try again in ${retryAfterSec} seconds.`,
            retryAfterSec,
          },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }

      if (!account) {
        await dbStore.recordLoginHistory({
          uid: null,
          identifierMasked: maskedId,
          role: roleHint || null,
          eventType: 'LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Account not found.',
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }
      if (
        account.role === 'super_admin' &&
        (String(account.email || '').toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL || account.phone_e164 !== PRIMARY_ADMIN_E164)
      ) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Unauthorized super_admin identity mismatch.',
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }
      if (roleHint) {
        const roleOk =
          roleHint === 'admin' || roleHint === 'super_admin'
            ? isAdminOrManagerRole(account.role)
            : roleHint === 'student'
            ? account.role === 'student' || account.role === 'international_student'
            : account.role === roleHint;
        if (!roleOk) {
          await dbStore.recordLoginHistory({
            uid: account.uid,
            identifierMasked: maskedId,
            role: account.role,
            eventType: 'LOGIN_FAILED',
            method: 'password',
            success: false,
            ipAddress,
            userAgent,
            details: `Portal role mismatch (hint=${roleHint}).`,
          });
          return jsonResponse({ error: 'Invalid credentials.' }, 401);
        }
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'LOGIN_PENDING_ACTIVATION',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Account pending first-time activation.',
        });
        return jsonResponse(
          {
            error:
              'Your account is pre-registered and pending first-time activation. Verify your registered Gmail OTP to create your personal password.',
            code: 'ACCOUNT_PENDING_ACTIVATION',
            activationRequired: true,
          },
          403
        );
      }

      const valid = await verifyPasswordHash(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        await dbStore.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'LOGIN_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }

      if (
        isBlockedAccountStatus(account.account_status) ||
        String(account.account_status || '').toLowerCase() === 'inactive' ||
        account.admission_status === 'Inactive'
      ) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'LOGIN_SUSPENDED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Account is suspended or inactive.',
        });
        return jsonResponse({ error: 'This account is suspended or inactive. Contact institute administration.' }, 403);
      }
      if (account.admission_status === 'Rejected') {
        return jsonResponse({ error: 'Your admission application was marked Rejected. Contact the institute office.' }, 403);
      }
      if (
        !rawId.includes('@') &&
        (isAdminOrManagerRole(account.role) || account.role === 'teacher') &&
        !account.phone_verified
      ) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'LOGIN_PHONE_UNVERIFIED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Blocked mobile login for unverified phone number.',
        });
        return jsonResponse(
          {
            error: 'Your mobile number is not yet verified. Sign in with your registered email address and password.',
            code: 'PHONE_NOT_VERIFIED',
          },
          403
        );
      }

      await dbStore.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPasswordPbkdf2(password);
        await dbStore.upgradePasswordHash(account.uid, upgraded);
      }

      const isMulti = isMultiDeviceRole(account.role);
      const tokenVersion = isMulti
        ? Number(account.token_version || 1)
        : await dbStore.rotateSessionTokenVersion(account.uid);
      const freshAccount = (await dbStore.getAccountByUid(account.uid))!;
      const effectiveScope: ServerBranchScope =
        isAnyAdminRole(freshAccount.role)
          ? freshAccount.branch_scope
          : freshAccount.role === 'branch_manager'
          ? freshAccount.branch_id
          : freshAccount.role === 'teacher'
          ? freshAccount.branch_scope
          : 'none';
      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(env.SESSION_TTL_HOURS || 24)
      );
      const sid = isMulti
        ? (
            await dbStore.createUserSession({
              uid: freshAccount.uid,
              role: freshAccount.role,
              tokenVersion,
              authMethod: rawId.includes('@') ? 'email_password' : 'mobile_password',
              ipAddress,
              userAgent,
              rememberMe: shouldRemember,
              ttlSeconds: serverTtlSeconds,
            })
          ).sessionId
        : undefined;
      const token = await signSessionToken(
        env,
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: effectiveScope,
          tokenVersion,
          ...(sid ? { sid } : {}),
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, cookieTtlSeconds);
      await dbStore.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: freshAccount.role,
        action: 'LOGIN_PASSWORD_SUCCESS',
        targetPath: `users/${freshAccount.uid}`,
        branchId: effectiveScope === 'none' ? freshAccount.branch_id : effectiveScope,
      });
      await dbStore.recordLoginHistory({
        uid: freshAccount.uid,
        identifierMasked: maskedId,
        role: freshAccount.role,
        eventType: 'LOGIN_SUCCESS',
        method: 'password',
        success: true,
        ipAddress,
        userAgent,
        details: 'Password authentication succeeded.',
      });

      return jsonResponse({ token, csrfToken: cookies.csrfToken, user: sanitizeAccount(freshAccount) }, 200, {
        'Set-Cookie': cookies.headers,
      });
    }

    if (method === 'POST' && path === '/api/auth/admin/login') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'admin_login', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const ipAddress = getClientIp(req);
      const userAgent = getUserAgent(req);
      const { phoneNumber, identifier, email, countryCode = '+91', password, rememberMe } = await readJsonBody<{
        phoneNumber?: string;
        identifier?: string;
        email?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      }>(req);

      const rawId = String(identifier || email || phoneNumber || '').trim();
      if (!rawId || !password) {
        return jsonResponse({ error: 'Registered mobile number or email and password are required.' }, 400);
      }
      const maskedId = maskIdentifierForLog(rawId);
      let account: AuthAccountRow | null = null;
      if (rawId.includes('@')) {
        account = await dbStore.getAccountByEmail(rawId.toLowerCase());
      } else {
        try {
          const normalized = normalizePhoneNumber(countryCode, rawId);
          account = await dbStore.getAccountByPhone(normalized.e164);
        } catch {
          return jsonResponse({ error: 'Invalid credentials.' }, 401);
        }
      }

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'ADMIN_LOGIN_LOCKED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: `Admin account locked (${retryAfterSec}s remaining).`,
        });
        return jsonResponse(
          {
            error: `Account temporarily locked due to multiple failed attempts. Try again in ${retryAfterSec} seconds.`,
            retryAfterSec,
          },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }

      const superAdminIdentityInvalid =
        account?.role === 'super_admin' &&
        (String(account.email || '').toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL || account.phone_e164 !== PRIMARY_ADMIN_E164);
      if (!account || !isAdminOrManagerRole(account.role) || superAdminIdentityInvalid) {
        await dbStore.recordLoginHistory({
          uid: account?.uid || null,
          identifierMasked: maskedId,
          role: account?.role || 'admin',
          eventType: 'ADMIN_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: superAdminIdentityInvalid
            ? 'Unauthorized super_admin identity mismatch.'
            : 'Invalid admin credentials or unauthorized role.',
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return jsonResponse(
          {
            error:
              'Administrator/Manager account activation is pending. Complete First-Time Account Activation using your registered Gmail OTP.',
            code: 'ACCOUNT_PENDING_ACTIVATION',
            activationRequired: true,
          },
          403
        );
      }
      const valid = await verifyPasswordHash(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        await dbStore.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'ADMIN_LOGIN_FAILED',
          targetPath: `admins/${account.uid}`,
          branchId: account.branch_scope,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'ADMIN_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: `Invalid admin password attempt (${nextAttempts}).`,
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }
      if (
        isBlockedAccountStatus(account.account_status) ||
        String(account.account_status || '').toLowerCase() === 'inactive' ||
        account.admission_status === 'Inactive'
      ) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'ADMIN_LOGIN_SUSPENDED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Administrator account is suspended or inactive.',
        });
        return jsonResponse({ error: 'Administrator account is suspended or inactive.' }, 403);
      }
      if (!rawId.includes('@') && !account.phone_verified) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'ADMIN_LOGIN_PHONE_UNVERIFIED',
          method: 'password',
          success: false,
          ipAddress,
          userAgent,
          details: 'Blocked mobile login for unverified administrator phone number.',
        });
        return jsonResponse(
          {
            error: 'Your mobile number is not yet verified. Sign in with your registered email address and password.',
            code: 'PHONE_NOT_VERIFIED',
          },
          403
        );
      }

      await dbStore.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPasswordPbkdf2(password);
        await dbStore.upgradePasswordHash(account.uid, upgraded);
      }

      const tokenVersion = Number(account.token_version || 1);
      const freshAccount = (await dbStore.getAccountByUid(account.uid))!;
      const effectiveScope: ServerBranchScope =
        isAnyAdminRole(freshAccount.role) ? freshAccount.branch_scope : freshAccount.branch_id;
      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(env.SESSION_TTL_HOURS || 24)
      );
      const { sessionId: sid } = await dbStore.createUserSession({
        uid: freshAccount.uid,
        role: freshAccount.role,
        tokenVersion,
        authMethod: rawId.includes('@') ? 'email_password' : 'mobile_password',
        ipAddress,
        userAgent,
        rememberMe: shouldRemember,
        ttlSeconds: serverTtlSeconds,
      });
      const token = await signSessionToken(
        env,
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: effectiveScope,
          tokenVersion,
          sid,
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, cookieTtlSeconds);
      await dbStore.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: freshAccount.role,
        action: 'ADMIN_LOGIN_SUCCESS',
        targetPath: `admins/${freshAccount.uid}`,
        branchId: effectiveScope,
      });
      await dbStore.recordLoginHistory({
        uid: freshAccount.uid,
        identifierMasked: maskedId,
        role: freshAccount.role,
        eventType: 'ADMIN_LOGIN_SUCCESS',
        method: 'password',
        success: true,
        ipAddress,
        userAgent,
        details: `${freshAccount.role} signed in via Admin portal.`,
      });
      return jsonResponse({ token, csrfToken: cookies.csrfToken, user: sanitizeAccount(freshAccount) }, 200, {
        'Set-Cookie': cookies.headers,
      });
    }

    // Legacy SMS OTP endpoints are permanently disabled (410 Gone)
    if (
      method === 'POST' &&
      (path === '/api/auth/admin/forgot-password' ||
        path === '/api/auth/admin/reset-password' ||
        path === '/api/auth/student/send-otp' ||
        path === '/api/auth/student/verify-otp' ||
        path === '/api/auth/student/forgot-password' ||
        path === '/api/auth/student/reset-password')
    ) {
      return jsonResponse(
        {
          error:
            'SMS OTP is permanently disabled. Use Mobile + Password to sign in, First-Time Account Activation (/api/auth/activate/request-otp), or Email OTP Password Recovery (/api/auth/forgot-password/request-otp).',
          smsOtpDisabled: true,
        },
        410
      );
    }

    // TEACHER LOGIN (REGISTERED MOBILE OR EMAIL + SELF-CHOSEN ARGON2ID PASSWORD)
    if (method === 'POST' && path === '/api/auth/teacher/login') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'teacher_login', 15, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { identifier, email, phoneNumber, countryCode = '+91', password, rememberMe } = await readJsonBody<{
        identifier?: string;
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      }>(req);

      const rawId = String(phoneNumber || identifier || email || '').trim();
      if (!rawId || !password) {
        return jsonResponse({ error: 'Registered mobile number and password are required.' }, 400);
      }

      let account: AuthAccountRow | null = null;
      if (rawId.includes('@')) {
        account = await dbStore.getAccountByEmail(rawId.toLowerCase());
      } else {
        try {
          const normalized = normalizePhoneNumber(countryCode, rawId);
          account = await dbStore.getAccountByPhone(normalized.e164);
        } catch {
          return jsonResponse({ error: 'Invalid faculty credentials.' }, 401);
        }
      }

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        return jsonResponse(
          {
            error: `Account temporarily locked due to multiple failed attempts. Try again in ${retryAfterSec} seconds.`,
            retryAfterSec,
          },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }

      if (!account || account.role !== 'teacher') {
        return jsonResponse({ error: 'Invalid faculty credentials.' }, 401);
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return jsonResponse(
          {
            error:
              'Your faculty account is pending first-time activation. Verify the 6-digit Gmail OTP sent to your registered email to create your password.',
            code: 'ACCOUNT_PENDING_ACTIVATION',
            activationRequired: true,
          },
          403
        );
      }

      const valid = await verifyPasswordHash(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        await dbStore.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: 'teacher',
          action: 'TEACHER_LOGIN_FAILED',
          targetPath: `teachers/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskIdentifierForLog(rawId),
          role: 'teacher',
          eventType: 'TEACHER_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return jsonResponse({ error: 'Invalid faculty credentials.' }, 401);
      }

      if (
        isBlockedAccountStatus(account.account_status) ||
        String(account.account_status || '').toLowerCase() === 'inactive' ||
        account.admission_status === 'Inactive'
      ) {
        return jsonResponse({ error: 'Teacher account is suspended or inactive.' }, 403);
      }
      if (!rawId.includes('@') && !account.phone_verified) {
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskIdentifierForLog(rawId),
          role: 'teacher',
          eventType: 'TEACHER_LOGIN_PHONE_UNVERIFIED',
          method: 'password',
          success: false,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: 'Blocked mobile login for unverified teacher phone number.',
        });
        return jsonResponse(
          {
            error: 'Your mobile number is not yet verified. Sign in with your registered email address and password.',
            code: 'PHONE_NOT_VERIFIED',
          },
          403
        );
      }

      await dbStore.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPasswordPbkdf2(password);
        await dbStore.upgradePasswordHash(account.uid, upgraded);
      }

      const tokenVersion = Number(account.token_version || 1);
      const freshAccount = (await dbStore.getAccountByUid(account.uid))!;
      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(env.SESSION_TTL_HOURS || 24)
      );
      const { sessionId: sid } = await dbStore.createUserSession({
        uid: freshAccount.uid,
        role: 'teacher',
        tokenVersion,
        authMethod: rawId.includes('@') ? 'email_password' : 'mobile_password',
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        rememberMe: shouldRemember,
        ttlSeconds: serverTtlSeconds,
      });
      const token = await signSessionToken(
        env,
        {
          uid: freshAccount.uid,
          role: 'teacher',
          branchId: freshAccount.branch_id,
          branchScope: freshAccount.branch_scope,
          tokenVersion,
          sid,
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, cookieTtlSeconds);
      await dbStore.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: 'teacher',
        action: 'TEACHER_LOGIN_SUCCESS',
        targetPath: `teachers/${freshAccount.uid}`,
        branchId: freshAccount.branch_id,
      });
      await dbStore.recordLoginHistory({
        uid: freshAccount.uid,
        identifierMasked: maskIdentifierForLog(rawId),
        role: 'teacher',
        eventType: 'TEACHER_LOGIN_SUCCESS',
        method: 'password',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: 'Faculty portal sign-in succeeded.',
      });

      return jsonResponse({ token, csrfToken: cookies.csrfToken, user: sanitizeAccount(freshAccount) }, 200, {
        'Set-Cookie': cookies.headers,
      });
    }

    // MODULE 2: STUDENT PORTAL LOGIN & FIRST-TIME GMAIL OTP ACTIVATION
    // (Public self-registration is disabled; Admin pre-registers students)
    if (method === 'POST' && path === '/api/auth/student/register') {
      return jsonResponse(
        {
          error:
            'Public student self-registration is disabled. New students should submit an Admission Enquiry, and pre-registered students must use First-Time Account Activation with Gmail OTP.',
          code: 'SELF_REGISTRATION_DISABLED',
        },
        403
      );
    }

    if (method === 'POST' && path === '/api/auth/student/login') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'student_login', 15, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { phoneNumber, identifier, email, studentId, rollNo, countryCode = '+91', password, rememberMe } =
        await readJsonBody<{
          phoneNumber?: string;
          identifier?: string;
          email?: string;
          studentId?: string;
          rollNo?: string;
          countryCode?: string;
          password?: string;
          rememberMe?: boolean;
        }>(req);

      const rawId = String(identifier || phoneNumber || email || studentId || rollNo || '').trim();
      if (!rawId || !password) {
        return jsonResponse(
          { error: 'Registered mobile number, email address, or Student ID/Roll Number and password are required.' },
          400
        );
      }
      const maskedId = maskIdentifierForLog(rawId);
      const account = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        return jsonResponse(
          {
            error: `Too many failed sign-in attempts. Please wait ${retryAfterSec} seconds before retrying.`,
            retryAfterSec,
          },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }

      if (!account || (account.role !== 'student' && account.role !== 'international_student')) {
        await dbStore.recordLoginHistory({
          uid: account?.uid || null,
          identifierMasked: maskedId,
          role: 'student',
          eventType: 'STUDENT_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: 'Invalid student credentials.',
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return jsonResponse(
          {
            error:
              'Your account is pending first-time activation. Please verify your email OTP or use an admin-issued single-use activation link to create your personal password.',
            code: 'ACCOUNT_PENDING_ACTIVATION',
            activationRequired: true,
          },
          403
        );
      }

      const valid = await verifyPasswordHash(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        await dbStore.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'STUDENT_LOGIN_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        await dbStore.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'STUDENT_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }

      if (isBlockedAccountStatus(account.account_status) || account.admission_status === 'Inactive') {
        return jsonResponse(
          { error: 'Your student account is suspended or inactive. Contact Sobhan/Allalpatti administration.' },
          403
        );
      }
      if (account.admission_status === 'Rejected') {
        return jsonResponse(
          { error: 'Your admission application was marked Rejected. Contact the institute office for review.' },
          403
        );
      }

      await dbStore.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPasswordPbkdf2(password);
        await dbStore.upgradePasswordHash(account.uid, upgraded);
      }

      const newTokenVersion = await dbStore.rotateSessionTokenVersion(account.uid);
      const freshAccount = (await dbStore.getAccountByUid(account.uid))!;
      const shouldRemember = rememberMe !== false;
      const ttlSeconds = shouldRemember ? 7 * 24 * 3600 : null;
      const token = await signSessionToken(
        env,
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: 'none',
          tokenVersion: newTokenVersion,
        },
        ttlSeconds ?? undefined
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, ttlSeconds);
      await dbStore.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: freshAccount.role,
        action: 'STUDENT_LOGIN_MOBILE',
        targetPath: `users/${freshAccount.uid}`,
        branchId: freshAccount.branch_id,
      });
      await dbStore.recordLoginHistory({
        uid: freshAccount.uid,
        identifierMasked: maskedId,
        role: freshAccount.role,
        eventType: 'STUDENT_LOGIN_SUCCESS',
        method: 'password',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: 'Student portal sign-in succeeded.',
      });

      return jsonResponse({ token, csrfToken: cookies.csrfToken, user: sanitizeAccount(freshAccount) }, 200, {
        'Set-Cookie': cookies.headers,
      });
    }

    // FIRST-TIME ACCOUNT ACTIVATION & FORGOT PASSWORD VIA RESEND GMAIL OTP ONLY
    if (method === 'POST' && path === '/api/auth/activate/request-otp') {
      const limited = await rateLimitOrRespond(req, env, 'activate_request_otp', 8, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { phoneNumber, identifier, studentId, rollNo, countryCode = '+91', email } = await readJsonBody<{
        phoneNumber?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
        countryCode?: string;
        email?: string;
      }>(req);

      const rawId = String(identifier || phoneNumber || studentId || rollNo || email || '').trim();
      if (!rawId) {
        return jsonResponse({ error: 'Registered mobile number, email address, or Student ID is required.' }, 400);
      }
      if (!isEmailOtpConfigured(env)) {
        return jsonResponse(
          {
            error:
              'Email OTP service (Resend) is not configured on this server. Request a single-use activation link from the institute administrator.',
          },
          503
        );
      }

      const account = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const challengeKey = account?.phone_e164 || account?.email?.toLowerCase() || fallbackKey;
      const otpPurpose =
        account && (account.role === 'teacher' || account.role === 'branch_manager')
          ? 'teacher_activate'
          : 'student_activate';

      if (account) {
        const cooldown = await dbStore.getLatestOtpCooldownRemaining(challengeKey, otpPurpose);
        if (cooldown > 0) {
          return jsonResponse(
            {
              error: `Please wait ${cooldown} seconds before requesting another OTP code.`,
              retryAfterSec: cooldown,
            },
            429,
            { 'Retry-After': String(cooldown) }
          );
        }
      }

      const challengeId = dbStore.generateId('otp');
      let maskedEmail = '';
      const emailMatches =
        !email?.trim() || (account?.email && account.email.toLowerCase() === email.trim().toLowerCase());

      if (
        account &&
        account.email &&
        emailMatches &&
        account.activation_status === 'pending_activation' &&
        !account.password_hash &&
        account.account_status !== 'suspended' &&
        account.admission_status !== 'Inactive' &&
        account.admission_status !== 'Rejected'
      ) {
        const otpCode = randomOtpCode();
        const codeHash = await hashOtpCode(env, challengeId, otpCode);
        const nowMs = Date.now();
        const ipHash = (await sha256Hex(getClientIp(req))).slice(0, 24);

        await dbStore.invalidateAndInsertEmailOtp({
          challenge_id: challengeId,
          phone_e164: challengeKey,
          target_uid: account.uid,
          email: account.email,
          ip_hash: ipHash,
          purpose: otpPurpose,
          code_hash: codeHash,
          provider: 'resend',
          attempts: 0,
          max_attempts: 5,
          verified: 0,
          verification_token: null,
          used: 0,
          resend_available_at: nowMs + 60 * 1000,
          expires_at: nowMs + 5 * 60 * 1000,
          created_at: nowMs,
        });

        const delivery = await sendOtpEmail(env, {
          toEmail: account.email,
          recipientName: account.full_name,
          otpCode,
          purpose: 'activation',
          roleLabel:
            account.role === 'teacher'
              ? 'Teacher'
              : account.role === 'branch_manager'
              ? 'Branch Manager'
              : 'Student',
        });
        if (delivery.status !== 'sent') {
          return jsonResponse(
            { error: delivery.error || 'Unable to send activation OTP email via Resend. Please try again shortly.' },
            502
          );
        }

        maskedEmail = maskEmailAddress(account.email);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'ACTIVATION_OTP_SENT',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Sent Resend Email OTP to ${maskedEmail} for first-time account activation.`,
        });
      }

      return jsonResponse({
        sent: true,
        challengeId,
        maskedEmail: maskedEmail || undefined,
        expiresInSeconds: 300,
        cooldownSeconds: 60,
        message:
          'If this account matches a pre-registered profile pending activation, a 6-digit OTP has been sent to its registered email address.',
      });
    }

    if (method === 'POST' && path === '/api/auth/activate/verify-otp') {
      const limited = await rateLimitOrRespond(req, env, 'activate_verify_otp', 12, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { challengeId, phoneNumber, identifier, studentId, rollNo, email, countryCode = '+91', otpCode } =
        await readJsonBody<{
          challengeId?: string;
          phoneNumber?: string;
          identifier?: string;
          studentId?: string;
          rollNo?: string;
          email?: string;
          countryCode?: string;
          otpCode?: string;
        }>(req);

      const rawId = String(identifier || phoneNumber || studentId || rollNo || email || '').trim();
      if (!challengeId?.trim() || !rawId || !otpCode?.trim()) {
        return jsonResponse({ error: 'Challenge ID, account identifier, and 6-digit OTP code are required.' }, 400);
      }
      if (!/^\d{6}$/.test(otpCode.trim())) {
        return jsonResponse({ error: 'Enter a valid 6-digit verification code.' }, 400);
      }

      const accResolved = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = accResolved?.phone_e164 || accResolved?.email?.toLowerCase() || fallbackKey;
      const verificationToken = generateResetToken();

      const result = await dbStore.verifyEmailOtpChallenge({
        challengeId: challengeId.trim(),
        phoneE164: resolvedKey,
        allowedPurposes: ['student_activate', 'teacher_activate'],
        verifyOtpFn: (id, storedHash) => verifyOtpHash(env, id, otpCode.trim(), storedHash),
        verificationToken,
      });
      if (!result.ok) {
        return jsonResponse({ error: result.error }, result.status);
      }

      const targetAcc = result.challenge.target_uid ? await dbStore.getAccountByUid(result.challenge.target_uid) : null;
      return jsonResponse({
        verified: true,
        verificationToken,
        displayName: targetAcc?.full_name || undefined,
        role: targetAcc?.role || undefined,
      });
    }

    if (method === 'POST' && path === '/api/auth/activate/complete') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'activate_complete', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const {
        verificationToken,
        phoneNumber,
        identifier,
        studentId,
        rollNo,
        email,
        countryCode = '+91',
        password,
        confirmPassword,
        rememberMe,
      } = await readJsonBody<{
        verificationToken?: string;
        phoneNumber?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
        email?: string;
        countryCode?: string;
        password?: string;
        confirmPassword?: string;
        rememberMe?: boolean;
      }>(req);

      const rawId = String(identifier || phoneNumber || studentId || rollNo || email || '').trim();
      if (!verificationToken?.trim() || !rawId || !password) {
        return jsonResponse({ error: 'Verification token, account identifier, and new password are required.' }, 400);
      }
      if (confirmPassword !== undefined && password !== confirmPassword) {
        return jsonResponse({ error: 'Password and Confirm Password must match.' }, 400);
      }
      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      const accResolved = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = accResolved?.phone_e164 || accResolved?.email?.toLowerCase() || fallbackKey;

      const consumed = await dbStore.consumeVerificationToken(verificationToken.trim(), resolvedKey, [
        'student_activate',
        'teacher_activate',
      ]);
      if (!consumed) {
        return jsonResponse({ error: 'Activation token is invalid, expired, or has already been used.' }, 400);
      }

      const account =
        (consumed.target_uid ? await dbStore.getAccountByUid(consumed.target_uid) : null) ||
        accResolved;
      if (
        !account ||
        account.activation_status !== 'pending_activation' ||
        account.password_hash ||
        isBlockedAccountStatus(account.account_status) ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return jsonResponse({ error: 'This account is not eligible for first-time activation.' }, 403);
      }

      const hash = await hashPasswordPbkdf2(password);
      const now = dbStore.nowIso();
      const nextVersion = account.token_version + 1;

      const nextPhoneVerified =
        account.role === 'student' || account.role === 'international_student' ? 1 : account.phone_verified ? 1 : 0;
      const batchStmts = [
        dbStore.db
          .prepare(
            `UPDATE auth_accounts
             SET password_hash = ?, activation_status = 'active', activated_at = ?,
                 phone_verified = ?, email_verified = 1, must_change_password = 0,
                 failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
                 password_updated_at = ?, token_version = ?, updated_at = ?
             WHERE uid = ?`
          )
          .bind(hash, now, nextPhoneVerified, now, nextVersion, now, account.uid),
      ];
      if (account.student_id) {
        batchStmts.push(
          dbStore.db
            .prepare(
              `UPDATE students
               SET activation_status = 'active', activated_at = ?, phone_verified = 1, email_verified = 1, updated_at = ?
               WHERE student_id = ?`
            )
            .bind(now, now, account.student_id)
        );
      }
      await dbStore.db.batch(batchStmts);

      if (account.email) {
        const secPromise = sendPasswordChangedSecurityEmail(env, {
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'activation',
        }).catch(() => {});
        if (context.waitUntil) {
          context.waitUntil(secPromise);
        } else {
          await secPromise;
        }
      }

      await dbStore.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'ACCOUNT_ACTIVATED',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: 'First-time account activation completed via Resend Email OTP; PBKDF2-SHA256 password set by user.',
      });

      const freshAccount = (await dbStore.getAccountByUid(account.uid))!;
      const effectiveScope: ServerBranchScope =
        isAnyAdminRole(freshAccount.role)
          ? freshAccount.branch_scope
          : freshAccount.role === 'branch_manager'
          ? freshAccount.branch_id
          : freshAccount.role === 'teacher'
          ? freshAccount.branch_scope
          : 'none';
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        Boolean(rememberMe),
        Number(env.SESSION_TTL_HOURS || 24)
      );
      await dbStore.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'account_activated' });
      const sid = isMultiDeviceRole(freshAccount.role)
        ? (
            await dbStore.createUserSession({
              uid: freshAccount.uid,
              role: freshAccount.role,
              tokenVersion: freshAccount.token_version,
              authMethod: 'email_otp_activation',
              ipAddress: getClientIp(req),
              userAgent: getUserAgent(req),
              rememberMe: Boolean(rememberMe),
              ttlSeconds: serverTtlSeconds,
            })
          ).sessionId
        : undefined;
      const token = await signSessionToken(
        env,
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: effectiveScope,
          tokenVersion: freshAccount.token_version,
          ...(sid ? { sid } : {}),
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, cookieTtlSeconds);

      return jsonResponse(
        {
          activated: true,
          token,
          csrfToken: cookies.csrfToken,
          user: sanitizeAccount(freshAccount),
        },
        200,
        { 'Set-Cookie': cookies.headers }
      );
    }

    if (method === 'POST' && path === '/api/auth/forgot-password/request-otp') {
      const limited = await rateLimitOrRespond(req, env, 'forgot_pwd_request_otp', 8, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { phoneNumber, countryCode = '+91', email, identifier, studentId, rollNo } = await readJsonBody<{
        phoneNumber?: string;
        countryCode?: string;
        email?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
      }>(req);

      const rawId = String(phoneNumber || identifier || studentId || rollNo || email || '').trim();
      if (!rawId) {
        return jsonResponse({ error: 'Enter your registered mobile number, email address, or Student ID.' }, 400);
      }
      if (!isEmailOtpConfigured(env)) {
        return jsonResponse(
          { error: 'Email OTP delivery (Resend) is not configured on this server. Contact your branch administrator.' },
          503
        );
      }

      const account = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const challengeKey = account?.phone_e164 || account?.email?.toLowerCase() || fallbackKey;
      if (account) {
        const cooldown = await dbStore.getLatestOtpCooldownRemaining(challengeKey, 'forgot_password');
        if (cooldown > 0) {
          return jsonResponse(
            {
              error: `Please wait ${cooldown} seconds before requesting another recovery OTP.`,
              retryAfterSec: cooldown,
            },
            429,
            { 'Retry-After': String(cooldown) }
          );
        }
      }

      const challengeId = dbStore.generateId('otp_pwd');
      let maskedEmail = '';

      if (
        account &&
        account.email &&
        account.activation_status !== 'pending_activation' &&
        account.password_hash &&
        account.account_status === 'active' &&
        account.admission_status !== 'Inactive' &&
        account.admission_status !== 'Rejected'
      ) {
        const otpCode = randomOtpCode();
        const codeHash = await hashOtpCode(env, challengeId, otpCode);
        const nowMs = Date.now();
        const ipHash = (await sha256Hex(getClientIp(req))).slice(0, 24);

        await dbStore.invalidateAndInsertEmailOtp({
          challenge_id: challengeId,
          phone_e164: challengeKey,
          target_uid: account.uid,
          email: account.email,
          ip_hash: ipHash,
          purpose: 'forgot_password',
          code_hash: codeHash,
          provider: 'resend',
          attempts: 0,
          max_attempts: 5,
          verified: 0,
          verification_token: null,
          used: 0,
          resend_available_at: nowMs + 60 * 1000,
          expires_at: nowMs + 5 * 60 * 1000,
          created_at: nowMs,
        });

        const delivery = await sendOtpEmail(env, {
          toEmail: account.email,
          recipientName: account.full_name,
          otpCode,
          purpose: 'password_recovery',
          roleLabel:
            account.role === 'super_admin'
              ? 'Super Admin'
              : account.role === 'admin'
              ? 'Delegated Admin'
              : account.role === 'branch_manager'
              ? 'Branch Manager'
              : account.role === 'teacher'
              ? 'Teacher'
              : 'Student',
        });
        if (delivery.status !== 'sent') {
          return jsonResponse(
            { error: delivery.error || 'Unable to send password recovery email via Resend. Please try again shortly.' },
            502
          );
        }

        maskedEmail = maskEmailAddress(account.email);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'FORGOT_PASSWORD_OTP_SENT',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Sent password recovery Email OTP to ${maskedEmail}.`,
        });
      }

      return jsonResponse({
        sent: true,
        challengeId,
        maskedEmail: maskedEmail || undefined,
        expiresInSeconds: 300,
        cooldownSeconds: 60,
        message:
          'If an active account matches those details, a 6-digit password recovery code has been sent to the registered email address.',
      });
    }

    if (method === 'POST' && path === '/api/auth/forgot-password/verify-otp') {
      const limited = await rateLimitOrRespond(req, env, 'forgot_pwd_verify_otp', 12, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { challengeId, phoneNumber, countryCode = '+91', email, identifier, studentId, rollNo, otpCode } =
        await readJsonBody<{
          challengeId?: string;
          phoneNumber?: string;
          countryCode?: string;
          email?: string;
          identifier?: string;
          studentId?: string;
          rollNo?: string;
          otpCode?: string;
        }>(req);

      const rawId = String(phoneNumber || identifier || studentId || rollNo || email || '').trim();
      if (!challengeId?.trim() || !rawId || !otpCode?.trim()) {
        return jsonResponse({ error: 'Challenge ID, account identifier, and 6-digit OTP code are required.' }, 400);
      }
      if (!/^\d{6}$/.test(otpCode.trim())) {
        return jsonResponse({ error: 'Enter a valid 6-digit verification code.' }, 400);
      }

      const accResolved = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = accResolved?.phone_e164 || accResolved?.email?.toLowerCase() || fallbackKey;

      const resetToken = generateResetToken();
      const result = await dbStore.verifyEmailOtpChallenge({
        challengeId: challengeId.trim(),
        phoneE164: resolvedKey,
        allowedPurposes: ['forgot_password'],
        verifyOtpFn: (id, storedHash) => verifyOtpHash(env, id, otpCode.trim(), storedHash),
        verificationToken: resetToken,
      });
      if (!result.ok) {
        return jsonResponse({ error: result.error }, result.status);
      }

      return jsonResponse({
        verified: true,
        resetToken,
      });
    }

    if (method === 'POST' && path === '/api/auth/forgot-password/reset') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'forgot_pwd_reset', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { resetToken, phoneNumber, countryCode = '+91', email, identifier, studentId, rollNo, newPassword, confirmPassword } =
        await readJsonBody<{
          resetToken?: string;
          phoneNumber?: string;
          countryCode?: string;
          email?: string;
          identifier?: string;
          studentId?: string;
          rollNo?: string;
          newPassword?: string;
          confirmPassword?: string;
        }>(req);

      const rawId = String(phoneNumber || identifier || studentId || rollNo || email || '').trim();
      if (!resetToken?.trim() || !rawId || !newPassword) {
        return jsonResponse({ error: 'Reset token, account identifier, and new password are required.' }, 400);
      }
      if (confirmPassword !== undefined && newPassword !== confirmPassword) {
        return jsonResponse({ error: 'New password and confirmation must match.' }, 400);
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      const accResolved = await dbStore.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = accResolved?.phone_e164 || accResolved?.email?.toLowerCase() || fallbackKey;

      const consumed = await dbStore.consumeVerificationToken(resetToken.trim(), resolvedKey, 'forgot_password');
      if (!consumed) {
        return jsonResponse({ error: 'Password recovery token is invalid, expired, or has already been used.' }, 400);
      }

      const account = consumed.target_uid ? await dbStore.getAccountByUid(consumed.target_uid) : null;
      if (
        !account ||
        account.account_status !== 'active' ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return jsonResponse({ error: 'This account is not eligible for password recovery.' }, 403);
      }

      const newHash = await hashPasswordPbkdf2(newPassword);
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `UPDATE auth_accounts
           SET password_hash = ?, password_updated_at = ?, must_change_password = 0,
               failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
               token_version = token_version + 1, updated_at = ?
           WHERE uid = ?`
        )
        .bind(newHash, now, now, account.uid)
        .run();
      await dbStore.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'password_reset' });

      if (account.email) {
        const secPromise = sendPasswordChangedSecurityEmail(env, {
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'password_reset',
        }).catch(() => {});
        if (context.waitUntil) {
          context.waitUntil(secPromise);
        } else {
          await secPromise;
        }
      }

      await dbStore.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'FORGOT_PASSWORD_OTP_RESET',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: 'Password reset completed via Resend Email OTP; all prior sessions revoked.',
      });
      await dbStore.recordLoginHistory({
        uid: account.uid,
        identifierMasked: maskIdentifierForLog(account.email || account.phone_e164),
        role: account.role,
        eventType: 'PASSWORD_RESET_OTP',
        method: 'email_otp',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: 'Password reset via Email OTP; prior sessions revoked.',
      });

      return jsonResponse(
        {
          reset: true,
          sessionsRevoked: true,
          role: account.role,
          message:
            'Your new password has been saved securely and all prior sessions were logged out. You can now sign in.',
        },
        200,
        { 'Set-Cookie': buildClearCookieHeaders(req) }
      );
    }

    // SELF PASSWORD CHANGE & ADMIN-ASSISTED RECOVERY (ZERO PASSWORD VISIBILITY)
    if (method === 'POST' && path === '/api/auth/change-password') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const limited = await rateLimitOrRespond(req, env, 'change_password', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();

      const { currentPassword, newPassword, confirmPassword } = await readJsonBody<{
        currentPassword?: string;
        newPassword?: string;
        confirmPassword?: string;
      }>(req);

      if (!currentPassword || !newPassword || !confirmPassword) {
        return jsonResponse({ error: 'Current password, new password, and confirmation are required.' }, 400);
      }
      if (newPassword !== confirmPassword) {
        return jsonResponse({ error: 'New password and confirmation must match.' }, 400);
      }
      if (currentPassword === newPassword) {
        return jsonResponse({ error: 'New password must be different from your current password.' }, 400);
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      const account = await dbStore.getAccountByUid(auth.ctx.uid);
      if (!account || !account.password_hash) {
        return jsonResponse(
          { error: 'This account uses Google Sign-In or has not created a local password yet.' },
          400
        );
      }

      const matches = await verifyPasswordHash(currentPassword, account.password_hash);
      if (!matches) {
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'PASSWORD_CHANGE_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: 'Current password verification failed.',
        });
        return jsonResponse({ error: 'Current password is incorrect.' }, 401);
      }

      const newHash = await hashPasswordPbkdf2(newPassword);
      const now = dbStore.nowIso();
      const nextVersion = account.token_version + 1;
      await dbStore.db
        .prepare(
          `UPDATE auth_accounts
           SET password_hash = ?, password_updated_at = ?, must_change_password = 0, failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL, token_version = ?, updated_at = ?
           WHERE uid = ?`
        )
        .bind(newHash, now, nextVersion, now, account.uid)
        .run();
      await dbStore.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'password_changed' });
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        true,
        Number(env.SESSION_TTL_HOURS || 24)
      );
      const sid = isMultiDeviceRole(account.role)
        ? (
            await dbStore.createUserSession({
              uid: account.uid,
              role: account.role,
              tokenVersion: nextVersion,
              authMethod: 'password_change',
              ipAddress: getClientIp(req),
              userAgent: getUserAgent(req),
              rememberMe: true,
              ttlSeconds: serverTtlSeconds,
            })
          ).sessionId
        : undefined;
      const newToken = await signSessionToken(
        env,
        {
          uid: account.uid,
          role: account.role,
          branchId: account.branch_id,
          branchScope: account.branch_scope,
          tokenVersion: nextVersion,
          ...(sid ? { sid } : {}),
        },
        serverTtlSeconds
      );
      const cookies = buildSessionCookieHeaders(req, env, newToken, undefined, cookieTtlSeconds);

      await dbStore.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'PASSWORD_CHANGED',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: 'Password changed by owner; prior sessions revoked.',
      });
      await dbStore.recordLoginHistory({
        uid: account.uid,
        identifierMasked: maskIdentifierForLog(account.email || account.phone_e164),
        role: account.role,
        eventType: 'PASSWORD_CHANGED',
        method: 'password',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: 'Password changed by owner; prior sessions revoked.',
      });

      if (account.email) {
        const secPromise = sendPasswordChangedSecurityEmail(env, {
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'password_change',
        }).catch(() => {});
        if (context.waitUntil) {
          context.waitUntil(secPromise);
        } else {
          await secPromise;
        }
      }

      const updatedAcc = (await dbStore.getAccountByUid(account.uid))!;
      return jsonResponse(
        {
          updated: true,
          sessionsRevoked: true,
          token: newToken,
          csrfToken: cookies.csrfToken,
          user: sanitizeAccount(updatedAcc),
        },
        200,
        { 'Set-Cookie': cookies.headers }
      );
    }

    if (method === 'POST' && path === '/api/auth/password-reset/request') {
      const limited = await rateLimitOrRespond(req, env, 'pwr_request', 5, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();

      const { identifier, countryCode = '+91', note = '' } = await readJsonBody<{
        identifier?: string;
        countryCode?: string;
        note?: string;
      }>(req);

      const raw = String(identifier || '').trim();
      if (!raw || raw.length < 3) {
        return jsonResponse({ error: 'Enter your registered mobile number, email address, or Student ID.' }, 400);
      }

      const target = await dbStore.resolveAccountByLoginIdentifier(raw, countryCode, normalizePhoneNumber);

      if (
        target &&
        !isAnyAdminRole(target.role) &&
        target.account_status === 'active' &&
        target.admission_status !== 'Inactive' &&
        target.admission_status !== 'Rejected'
      ) {
        const cleanNote = String(note || '').trim().slice(0, 300) || null;
        const resetReq = await dbStore.createPasswordResetRequest({
          targetUid: target.uid,
          requestedRole: target.role,
          identifierSubmitted: raw.slice(0, 160),
          verificationNote: cleanNote,
          status: 'pending',
        });

        await sendAdminAlertEmail(env, {
          subject: `[ERI] Password Recovery Approval Requested: ${target.full_name}`,
          text: `User: ${target.full_name} (${target.role})\nBranch: ${target.branch_id}\nRequest ID: ${resetReq.request_id}\nVerify identity in the Admin Dashboard before issuing a single-use setup link.`,
        });

        await dbStore.createNotificationIdempotent({
          idempotencyKey: `pwr_${resetReq.request_id}`,
          type: 'password_reset_request',
          studentName: target.full_name,
          phoneNumber: target.phone_e164,
          countryCode: target.country_code,
          email: target.email,
          registrationType: target.role === 'teacher' ? 'Faculty Password Reset' : 'Student Password Reset',
          selectedCourse: target.class_id ? `${target.class_id} • Identity Check` : 'Account Recovery Request',
          branchId: target.branch_id,
          verificationStatus: 'Pending Admin Verification',
          admissionStatus: target.admission_status,
          studentId: target.student_id,
        });

        await dbStore.writeAuditLog({
          actorUid: target.uid,
          actorRole: target.role,
          action: 'PASSWORD_RESET_REQUESTED',
          targetPath: `passwordResetRequests/${resetReq.request_id}`,
          branchId: target.branch_id,
          details: 'Admin verification requested for password recovery.',
        });
      }

      // Strictly non-enumerating 200 response
      return jsonResponse({
        submitted: true,
        message:
          'If this account is eligible for portal recovery, your request has been sent to the institute administrator for identity verification.',
      });
    }

    if (method === 'POST' && path === '/api/auth/password-reset/complete') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'pwr_complete', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();

      const { resetToken, newPassword, confirmPassword } = await readJsonBody<{
        resetToken?: string;
        newPassword?: string;
        confirmPassword?: string;
      }>(req);

      if (!resetToken?.trim()) {
        return jsonResponse({ error: 'A single-use approval token is required.' }, 400);
      }
      if (!newPassword || newPassword !== confirmPassword) {
        return jsonResponse({ error: 'New password and confirmation must match.' }, 400);
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      const tokenHash = await sha256Hex(resetToken.trim());
      const resetReq = await dbStore.getPasswordResetRequestByTokenHash(tokenHash);
      if (!resetReq || !resetReq.token_expires_at || Date.now() > resetReq.token_expires_at) {
        return jsonResponse(
          { error: 'Recovery link or token is invalid, expired, or has already been used.' },
          400
        );
      }

      const account = await dbStore.getAccountByUid(resetReq.target_uid);
      if (
        !account ||
        isAnyAdminRole(account.role) ||
        isBlockedAccountStatus(account.account_status) ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return jsonResponse({ error: 'This account is not eligible for token-based password reset.' }, 403);
      }

      const newHash = await hashPasswordPbkdf2(newPassword);
      const now = dbStore.nowIso();

      const nextPhoneVerified =
        account.role === 'student' || account.role === 'international_student' ? 1 : account.phone_verified ? 1 : 0;
      const consumed = await dbStore.completePasswordResetRequest(resetReq.request_id);
      if (!consumed) {
        return jsonResponse(
          { error: 'Recovery link or token is invalid, expired, or has already been used.' },
          400
        );
      }
      const batchStmts = [
        dbStore.db
          .prepare(
            `UPDATE auth_accounts
             SET password_hash = ?, activation_status = 'active', activated_at = COALESCE(activated_at, ?),
                 phone_verified = ?, password_updated_at = ?, must_change_password = 0,
                 failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
                 token_version = token_version + 1, updated_at = ?
             WHERE uid = ?`
          )
          .bind(newHash, now, nextPhoneVerified, now, now, account.uid),
      ];
      if (account.student_id) {
        batchStmts.push(
          dbStore.db
            .prepare(
              `UPDATE students
               SET activation_status = 'active', activated_at = COALESCE(activated_at, ?),
                   phone_verified = 1, updated_at = ?
               WHERE student_id = ?`
            )
            .bind(now, now, account.student_id)
        );
      }
      await dbStore.db.batch(batchStmts);
      await dbStore.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'password_reset' });

      await dbStore.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'PASSWORD_RESET_COMPLETED',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: `Completed reset request ${resetReq.request_id}; prior sessions revoked.`,
      });

      return jsonResponse(
        {
          reset: true,
          sessionsRevoked: true,
          role: account.role,
          message: 'Your new password has been saved securely and all prior sessions were revoked. You can now sign in.',
        },
        200,
        { 'Set-Cookie': buildClearCookieHeaders(req) }
      );
    }

    // INTERNATIONAL STUDENT AUTH (NO OTP)
    if (method === 'POST' && path === '/api/auth/international/register') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'intl_register', 8, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const {
        method: regMethodInput,
        fullName,
        email,
        country = 'United Arab Emirates',
        countryCode = '+971',
        phoneNumber,
        classId,
        subject,
        learningMode = 'Live Interactive Online',
        password,
        confirmPassword,
        firebaseEmailIdToken,
      } = await readJsonBody<{
        method?: 'email' | 'international_mobile';
        fullName?: string;
        email?: string;
        country?: string;
        countryCode?: string;
        phoneNumber?: string;
        classId?: string;
        subject?: string;
        learningMode?: string;
        password?: string;
        confirmPassword?: string;
        firebaseEmailIdToken?: string;
      }>(req);

      if (!fullName?.trim() || !classId?.trim() || !subject?.trim()) {
        return jsonResponse({ error: 'Full name, course/class, and subject are required.' }, 400);
      }
      if (!password || password !== confirmPassword) {
        return jsonResponse({ error: 'Password and Confirm Password must match.' }, 400);
      }
      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return jsonResponse({ error: strength.message }, 400);
      }

      let normalizedPhone: { e164: string; countryCode: string } | null = null;
      if (phoneNumber?.trim()) {
        const resPhone = normalizePhoneNumber(countryCode, phoneNumber);
        normalizedPhone = { e164: resPhone.e164, countryCode: resPhone.countryCode };
      }

      const cleanEmail: string | null = email?.trim() ? email.trim().toLowerCase() : null;
      let uid = '';
      const phoneVerified = 0;
      let emailVerified = 0;
      const regMethod = regMethodInput === 'international_mobile' ? 'international_mobile' : 'international_email';

      if (regMethod === 'international_email') {
        if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          return jsonResponse({ error: 'A valid email address is required.' }, 400);
        }
        if (await dbStore.getAccountByEmail(cleanEmail)) {
          return jsonResponse({ error: 'This email address is already registered.' }, 409);
        }
        if (normalizedPhone && (await dbStore.getAccountByPhone(normalizedPhone.e164))) {
          return jsonResponse({ error: 'This mobile number is already registered.' }, 409);
        }
        if (firebaseEmailIdToken) {
          const projectId = env.FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_PROJECT_ID;
          const decoded = await verifyFirebaseIdToken(firebaseEmailIdToken, projectId);
          if (decoded.email?.toLowerCase() !== cleanEmail) {
            return jsonResponse({ error: 'Authenticated Firebase email does not match form email.' }, 400);
          }
          uid = decoded.uid;
          emailVerified = decoded.email_verified ? 1 : 0;
        } else {
          uid = dbStore.generateId('intl_u');
        }
      } else {
        if (!normalizedPhone) {
          return jsonResponse({ error: 'International mobile number and country code are required.' }, 400);
        }
        if (await dbStore.getAccountByPhone(normalizedPhone.e164)) {
          return jsonResponse({ error: 'This mobile number is already registered.' }, 409);
        }
        if (cleanEmail && (await dbStore.getAccountByEmail(cleanEmail))) {
          return jsonResponse({ error: 'This email address is already registered.' }, 409);
        }
        uid = dbStore.generateId('intl_m');
      }

      const hash = await hashPasswordPbkdf2(password);
      const studentId = await dbStore.generateStudentId();
      const applicationId = dbStore.generateId('app');
      const now = dbStore.nowIso();
      const cleanName = fullName.trim().slice(0, 120);
      const cleanClass = classId.trim().slice(0, 40);
      const cleanSubject = subject.trim().slice(0, 100);
      const curriculum = cleanClass.toLowerCase().includes('a-level') ? 'a_level' : 'igcse';
      const permsJson = JSON.stringify(getDefaultPermissionsForRole('international_student'));

      await dbStore.db.batch([
        dbStore.db
          .prepare(
            `INSERT INTO auth_accounts (
              uid, student_id, full_name, phone_e164, country_code, email, password_hash,
              role, permissions_json, branch_id, branch_scope, curriculum, class_id, subject, batch_id,
              academic_session, learning_mode, country, registration_method,
              phone_verified, email_verified, admission_status, account_status, token_version, password_updated_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'international_student', ?, 'online-global', 'none', ?, ?, ?, 'IGCSE-Global', '2026-27', ?, ?, ?, ?, ?, 'Pending Approval', 'active', 1, ?, ?, ?)`
          )
          .bind(
            uid,
            studentId,
            cleanName,
            normalizedPhone?.e164 ?? null,
            normalizedPhone?.countryCode ?? countryCode,
            cleanEmail,
            hash,
            permsJson,
            curriculum,
            cleanClass,
            cleanSubject,
            learningMode.slice(0, 80),
            country.slice(0, 80),
            regMethod,
            phoneVerified,
            emailVerified,
            now,
            now,
            now
          ),
        dbStore.db
          .prepare(
            `INSERT INTO admission_applications (
              application_id, student_id, uid, full_name, phone_e164, country_code, email,
              class_id, subject, branch_id, batch_id, academic_session, learning_mode,
              registration_method, phone_verified, email_verified, admission_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'online-global', 'IGCSE-Global', '2026-27', ?, ?, ?, ?, 'Pending Approval', ?, ?)`
          )
          .bind(
            applicationId,
            studentId,
            uid,
            cleanName,
            normalizedPhone?.e164 ?? null,
            normalizedPhone?.countryCode ?? countryCode,
            cleanEmail,
            cleanClass,
            cleanSubject,
            learningMode.slice(0, 80),
            regMethod,
            phoneVerified,
            emailVerified,
            now,
            now
          ),
        dbStore.db
          .prepare(
            `INSERT INTO students (
              student_id, uid, roll_no, full_name, phone_e164, country_code, email,
              class_id, subject, branch_id, batch_id, academic_session, curriculum,
              registration_method, phone_verified, email_verified, admission_status, account_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'online-global', 'IGCSE-Global', '2026-27', ?, ?, ?, ?, 'Pending Approval', 'active', ?, ?)`
          )
          .bind(
            studentId,
            uid,
            studentId,
            cleanName,
            normalizedPhone?.e164 ?? null,
            normalizedPhone?.countryCode ?? countryCode,
            cleanEmail,
            cleanClass,
            cleanSubject,
            curriculum,
            regMethod,
            phoneVerified,
            emailVerified,
            now,
            now
          ),
      ]);

      const idempKey =
        regMethod === 'international_email'
          ? `reg_intl_email_${cleanEmail}`
          : `reg_intl_phone_${normalizedPhone?.e164}`;
      const emailAlertStatus = await sendAdminAlertEmail(env, {
        subject: `[ERI] New International Student Registration: ${cleanName} (${country})`,
        text: `Student: ${cleanName}\nCountry: ${country}\nCourse: ${cleanClass} • ${cleanSubject}\nMethod: ${regMethod}\nBranch: online-global`,
      });

      await dbStore.createNotificationIdempotent({
        idempotencyKey: idempKey,
        type: 'international_registration',
        studentName: cleanName,
        phoneNumber: normalizedPhone?.e164 ?? null,
        countryCode: normalizedPhone?.countryCode ?? countryCode,
        email: cleanEmail,
        registrationType:
          regMethod === 'international_email' ? 'International Email Registration' : 'International Password Registration',
        selectedCourse: `${cleanClass} • ${cleanSubject}`,
        branchId: 'online-global',
        verificationStatus: emailVerified ? 'Email Verified' : 'Pending Admin Review',
        admissionStatus: 'Pending Approval',
        applicationId,
        studentId,
        emailAlertStatus,
      });

      await dbStore.writeAuditLog({
        actorUid: uid,
        actorRole: 'international_student',
        action: 'INTERNATIONAL_STUDENT_REGISTERED',
        targetPath: `students/${studentId}`,
        branchId: 'online-global',
        details: `${regMethod} registration (${country})`,
      });

      const token = await signSessionToken(env, {
        uid,
        role: 'international_student',
        branchId: 'online-global',
        branchScope: 'none',
        tokenVersion: 1,
      });
      const cookies = buildSessionCookieHeaders(req, env, token);

      const account = (await dbStore.getAccountByUid(uid))!;
      return jsonResponse(
        { token, csrfToken: cookies.csrfToken, studentId, applicationId, user: sanitizeAccount(account) },
        201,
        { 'Set-Cookie': cookies.headers }
      );
    }

    if (method === 'POST' && path === '/api/auth/international/login') {
      const httpsErr = ensureHttpsForPasswordAuth(req);
      if (httpsErr) return httpsErr;
      const limited = await rateLimitOrRespond(req, env, 'intl_login', 15, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { email, phoneNumber, countryCode = '+971', password, rememberMe } = await readJsonBody<{
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      }>(req);

      if (!password) {
        return jsonResponse({ error: 'Password is required.' }, 400);
      }
      let account: AuthAccountRow | null = null;
      if (email?.trim()) {
        account = await dbStore.getAccountByEmail(email.trim());
      } else if (phoneNumber?.trim()) {
        const normalized = normalizePhoneNumber(countryCode, phoneNumber);
        account = await dbStore.getAccountByPhone(normalized.e164);
      } else {
        return jsonResponse({ error: 'Enter your registered email or international mobile number.' }, 400);
      }

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        return jsonResponse(
          {
            error: `Too many failed sign-in attempts. Please wait ${retryAfterSec} seconds before retrying.`,
            retryAfterSec,
          },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }

      if (!account || account.role !== 'international_student') {
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return jsonResponse(
          {
            error:
              'Your account is pending first-time activation. Please verify your Gmail OTP via First-Time Account Activation to set your password.',
            code: 'ACCOUNT_PENDING_ACTIVATION',
            activationRequired: true,
          },
          403
        );
      }
      const valid = await verifyPasswordHash(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        await dbStore.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        await dbStore.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'INTERNATIONAL_LOGIN_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return jsonResponse({ error: 'Invalid credentials.' }, 401);
      }

      if (isBlockedAccountStatus(account.account_status) || account.admission_status === 'Inactive') {
        return jsonResponse({ error: 'Account is suspended, deactivated, or archived.' }, 403);
      }
      if (account.admission_status === 'Rejected') {
        return jsonResponse(
          { error: 'Your admission application was marked Rejected. Contact the institute office for review.' },
          403
        );
      }

      await dbStore.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPasswordPbkdf2(password);
        await dbStore.upgradePasswordHash(account.uid, upgraded);
      }

      const newTokenVersion = await dbStore.rotateSessionTokenVersion(account.uid);
      const freshAccount = (await dbStore.getAccountByUid(account.uid))!;
      const shouldRemember = rememberMe !== false;
      const ttlSeconds = shouldRemember ? 7 * 24 * 3600 : null;
      const token = await signSessionToken(
        env,
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: 'none',
          tokenVersion: newTokenVersion,
        },
        ttlSeconds ?? undefined
      );
      const cookies = buildSessionCookieHeaders(req, env, token, undefined, ttlSeconds);
      return jsonResponse({ token, csrfToken: cookies.csrfToken, user: sanitizeAccount(freshAccount) }, 200, {
        'Set-Cookie': cookies.headers,
      });
    }

    // =========================================================================
    // STUDENT SELF PROFILE & LEARNING ACCESS
    // =========================================================================

    if (method === 'GET' && path === '/api/student/me') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const acc = await dbStore.getAccountByUid(auth.ctx.uid);
      const studentRow = await dbStore.db.prepare('SELECT * FROM students WHERE uid = ?').bind(auth.ctx.uid).first();
      return jsonResponse({
        profile: acc ? sanitizeAccount(acc) : null,
        studentRecord: studentRow || null,
      });
    }

    if (method === 'GET' && path === '/api/student/learning-access') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const acc = await dbStore.getAccountByUid(auth.ctx.uid);
      const active =
        auth.ctx.accountStatus === 'active' &&
        auth.ctx.admissionStatus !== 'Inactive' &&
        auth.ctx.admissionStatus !== 'Rejected';
      return jsonResponse({
        authorized: active,
        uid: auth.ctx.uid,
        role: auth.ctx.role,
        branchId: auth.ctx.branchId,
        curriculum: acc?.curriculum || 'cbse',
        admissionStatus: auth.ctx.admissionStatus,
        unlockedModules: active
          ? [
              { id: 'videos', label: 'Video Lectures', route: 'videos' },
              { id: 'library', label: 'Study Notes', route: 'library' },
              { id: 'exam', label: 'Online Tests', route: 'exam' },
              {
                id: 'student',
                label: 'My Progress',
                route: auth.ctx.role === 'international_student' ? 'international' : 'student',
              },
            ]
          : [],
      });
    }

    // =========================================================================
    // PUBLIC HOMEPAGE CMS DATA, SAMPLE TEST & ENQUIRIES
    // =========================================================================

    if (method === 'GET' && (path === '/api/public/site-data' || path === '/api/site-data')) {
      const dbStore = await requireDb();
      return jsonResponse(await dbStore.getPublicSiteData());
    }

    if (method === 'POST' && path === '/api/public/sample-test/submit') {
      const limited = await rateLimitOrRespond(req, env, 'public_sample_test', 30, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const { studentName = 'Guest Scholar', classLevel = 'Class 10', answers } = await readJsonBody<{
        studentName?: string;
        classLevel?: string;
        answers?: Record<string, number>;
      }>(req);

      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        return jsonResponse({ error: 'Answers map is required to grade the sample test.' }, 400);
      }
      const questions = await dbStore.getSampleTestQuestionsWithAnswers();
      if (questions.length === 0) {
        return jsonResponse({ error: 'Sample test bank is temporarily empty.' }, 503);
      }

      let score = 0;
      const results = questions.map((q) => {
        const rawSel = answers[q.id];
        const selectedIdx = typeof rawSel === 'number' && Number.isInteger(rawSel) ? rawSel : -1;
        const isCorrect = selectedIdx === q.correct_idx;
        if (isCorrect) score += 1;
        return {
          id: q.id,
          subject: q.subject,
          prompt: q.prompt,
          options: JSON.parse(q.options_json || '[]') as string[],
          selectedIdx,
          correctIdx: q.correct_idx,
          isCorrect,
          explanation: q.explanation,
        };
      });

      const maxScore = questions.length;
      const percentage = Math.round((score / maxScore) * 100);
      const attemptId = dbStore.generateId('st_attempt');
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `INSERT INTO sample_test_attempts (
            attempt_id, student_name, class_level, score, max_score, percentage, answers_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          attemptId,
          String(studentName || 'Guest Scholar').trim().slice(0, 100) || 'Guest Scholar',
          String(classLevel || 'Class 10').trim().slice(0, 40),
          score,
          maxScore,
          percentage,
          JSON.stringify(answers),
          now
        )
        .run();

      return jsonResponse({ attemptId, score, maxScore, percentage, submittedAt: now, results }, 201);
    }

    if (method === 'POST' && path === '/api/enquiries') {
      const limited = await rateLimitOrRespond(req, env, 'public_enquiries', 10, 15 * 60 * 1000);
      if (limited) return limited;
      const dbStore = await requireDb();
      const {
        studentName,
        guardianName,
        phone,
        countryCode = '+91',
        email,
        program,
        board,
        otherBoard,
        district,
        state,
        city,
        country,
        subjects,
        message,
        branchName,
        studyMode = 'Offline Classroom',
        idempotencyKey,
      } = await readJsonBody<{
        studentName?: string;
        guardianName?: string;
        phone?: string;
        countryCode?: string;
        email?: string;
        program?: string;
        board?: string;
        otherBoard?: string;
        district?: string;
        state?: string;
        city?: string;
        country?: string;
        subjects?: string[];
        message?: string;
        branchName?: string;
        studyMode?: 'Offline Classroom' | 'Online / International';
        idempotencyKey?: string;
      }>(req);

      if (!studentName?.trim() || !phone?.trim() || phone.trim().length < 6) {
        return jsonResponse({ error: 'Student name and valid contact number are required.' }, 400);
      }

      let e164Phone: string | null = null;
      try {
        e164Phone = normalizePhoneNumber(countryCode, phone).e164;
      } catch {
        e164Phone = phone.trim().slice(0, 32);
      }

      const branchId = toSafeBranch(branchName);
      const cleanName = studentName.trim().slice(0, 120);
      const cleanGuardian = guardianName?.trim() ? guardianName.trim().slice(0, 120) : null;
      const cleanProgram = String(program || 'Classes 4–10 Foundation Program').slice(0, 120);
      const resolvedBoard =
        board?.trim() === 'Other' && otherBoard?.trim()
          ? otherBoard.trim()
          : board?.trim() || '';
      const cleanBoard = resolvedBoard ? resolvedBoard.slice(0, 60) : null;
      const cleanDistrict = district?.trim() ? district.trim().slice(0, 80) : null;
      const cleanState = state?.trim() ? state.trim().slice(0, 80) : null;
      const cleanCity = city?.trim() ? city.trim().slice(0, 80) : null;
      const cleanCountry = country?.trim() ? country.trim().slice(0, 80) : null;
      const cleanSubjects = Array.isArray(subjects)
        ? subjects.map((s) => String(s).trim()).filter(Boolean).slice(0, 15)
        : [];
      const subjectsJson = JSON.stringify(cleanSubjects);
      const cleanMessage = message?.trim() ? message.trim().slice(0, 600) : null;
      const cleanBranchName = String(branchName || 'Sobhan Branch').slice(0, 120);
      const cleanEmail = email?.trim() ? email.trim().toLowerCase().slice(0, 160) : null;
      const derivedKey =
        idempotencyKey?.trim() ||
        `enq_${cleanName.toLowerCase()}_${(e164Phone || phone).replace(/[^\d+]/g, '')}_${branchId}_${cleanProgram.toLowerCase().slice(0, 24)}`;

      const existing = await dbStore.db
        .prepare('SELECT * FROM public_enquiries WHERE idempotency_key = ?')
        .bind(derivedKey)
        .first<{ enquiry_id: string }>();

      if (existing) {
        return jsonResponse(
          {
            enquiryId: existing.enquiry_id,
            deduplicated: true,
            duplicateDetected: true,
            admissionStatus: 'New Enquiry',
          },
          200
        );
      }

      const dupRow = await dbStore.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM public_enquiries
           WHERE (phone_e164 IS NOT NULL AND phone_e164 = ?)
              OR (email IS NOT NULL AND LOWER(email) = ?)`
        )
        .bind(e164Phone || '', cleanEmail || '')
        .first<{ cnt: number }>();
      const dupStudentRow = await dbStore.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM students
           WHERE COALESCE(archived, 0) = 0
             AND ((phone_e164 IS NOT NULL AND phone_e164 = ?)
               OR (email IS NOT NULL AND LOWER(email) = ?))`
        )
        .bind(e164Phone || '', cleanEmail || '')
        .first<{ cnt: number }>();
      const existingEnquiryCount = Number(dupRow?.cnt || 0) + Number(dupStudentRow?.cnt || 0);
      const duplicateDetected = existingEnquiryCount > 0;

      const enquiryId = dbStore.generateId('enq');
      const applicationId = dbStore.generateId('app');
      const now = dbStore.nowIso();

      await dbStore.db.batch([
        dbStore.db
          .prepare(
            `INSERT INTO public_enquiries (
              enquiry_id, idempotency_key, student_name, guardian_name, phone_e164, phone_raw, country_code,
              email, program, board, district, state, city, country, subjects_json,
              message, branch_name, branch_id, study_mode, admission_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Enquiry', ?, ?)`
          )
          .bind(
            enquiryId,
            derivedKey,
            cleanName,
            cleanGuardian,
            e164Phone,
            phone.trim().slice(0, 32),
            countryCode,
            cleanEmail,
            cleanProgram,
            cleanBoard,
            cleanDistrict,
            cleanState,
            cleanCity,
            cleanCountry,
            subjectsJson,
            cleanMessage,
            cleanBranchName,
            branchId,
            studyMode === 'Online / International' ? 'Online / International' : 'Offline Classroom',
            now,
            now
          ),
        dbStore.db
          .prepare(
            `INSERT INTO admission_applications (
              application_id, student_id, uid, full_name, guardian_name, phone_e164, country_code, email,
              class_id, subject, board, district, state, city, country, subjects_json,
              message, branch_id, academic_session, learning_mode, registration_method,
              phone_verified, email_verified, admission_status, notes, created_at, updated_at
            ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-27', ?, 'public_enquiry', 0, 0, 'New Enquiry', ?, ?, ?)`
          )
          .bind(
            applicationId,
            cleanName,
            cleanGuardian,
            e164Phone,
            countryCode,
            cleanEmail,
            cleanProgram,
            cleanSubjects.length
              ? cleanSubjects.join(', ').slice(0, 120)
              : cleanBoard
              ? `${cleanProgram} (${cleanBoard})`
              : cleanProgram,
            cleanBoard,
            cleanDistrict,
            cleanState,
            cleanCity,
            cleanCountry,
            subjectsJson,
            cleanMessage,
            branchId,
            studyMode,
            cleanMessage,
            now,
            now
          ),
      ]);

      const emailAlertStatus = await sendAdminAlertEmail(env, {
        subject: `[ERI] New Admission Enquiry: ${cleanName} (${cleanBranchName})`,
        text: `Enquiry from ${cleanName}${cleanGuardian ? ` (Guardian: ${cleanGuardian})` : ''}\nPhone: ${e164Phone}\nProgram: ${cleanProgram}${
          cleanBoard ? `\nBoard: ${cleanBoard}` : ''
        }${cleanSubjects.length ? `\nSubjects: ${cleanSubjects.join(', ')}` : ''}\nBranch: ${cleanBranchName}\nStudy Mode: ${studyMode}${
          duplicateDetected ? '\nNote: Duplicate contact detected in records.' : ''
        }${cleanMessage ? `\nMessage: ${cleanMessage}` : ''}\nStatus: New Enquiry`,
      });

      const notif = await dbStore.createNotificationIdempotent({
        idempotencyKey: `notif_${derivedKey}`,
        type: 'new_enquiry',
        studentName: cleanName,
        phoneNumber: e164Phone,
        countryCode,
        email: cleanEmail,
        registrationType: 'Public Website Enquiry',
        selectedCourse: cleanBoard ? `${cleanProgram} • ${cleanBoard}` : cleanProgram,
        branchId,
        verificationStatus: duplicateDetected ? 'Duplicate Contact Flagged' : 'Enquiry Only (Unverified)',
        admissionStatus: 'New Enquiry',
        applicationId,
        emailAlertStatus,
      });

      return jsonResponse(
        {
          enquiryId,
          applicationId,
          notificationId: notif.notification.notification_id,
          duplicateDetected,
          existingEnquiryCount,
          admissionStatus: 'New Enquiry',
        },
        201
      );
    }

    // =========================================================================
    // ADMIN NOTIFICATIONS, ADMISSIONS, STUDENTS & AUDIT LOGS
    // =========================================================================

    if (method === 'GET' && path === '/api/admin/notifications') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      const notifications = await dbStore.listNotifications(scope);
      const admissions = (await dbStore.listAdmissions(scope)) as Array<{ admission_status: AdmissionStatusValue }>;
      const unreadCount = notifications.filter((n) => !n.read).length;
      const newEnquiriesCount = admissions.filter((a) => a.admission_status === 'New Enquiry').length;
      const newRegistrationsCount = admissions.filter(
        (a) =>
          a.admission_status === 'OTP Verified' ||
          a.admission_status === 'Registration Completed' ||
          a.admission_status === 'Pending Approval'
      ).length;
      const pendingApprovalsCount = admissions.filter(
        (a) =>
          a.admission_status === 'New Enquiry' ||
          a.admission_status === 'OTP Verified' ||
          a.admission_status === 'Registration Completed' ||
          a.admission_status === 'Pending Approval'
      ).length;

      return jsonResponse({
        notifications,
        counts: { unreadCount, newEnquiriesCount, newRegistrationsCount, pendingApprovalsCount },
      });
    }

    const notifReadMatch = path.match(/^\/api\/admin\/notifications\/([^/]+)\/read$/);
    if (method === 'PATCH' && notifReadMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(notifReadMatch[1]);
      const body = await readJsonBody<{ read?: boolean }>(req);
      const readFlag = body.read === false ? 0 : 1;
      const existing = await dbStore.db
        .prepare('SELECT branch_id FROM notifications WHERE notification_id = ?')
        .bind(id)
        .first<{ branch_id: ServerBranchId }>();
      if (!existing) {
        return jsonResponse({ error: 'Notification not found.' }, 404);
      }
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && existing.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch notification access denied.' }, 403);
      }
      await dbStore.db
        .prepare('UPDATE notifications SET read = ?, updated_at = ? WHERE notification_id = ?')
        .bind(readFlag, dbStore.nowIso(), id)
        .run();
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: readFlag ? 'NOTIFICATION_MARKED_READ' : 'NOTIFICATION_MARKED_UNREAD',
        targetPath: `notifications/${id}`,
        branchId: existing.branch_id,
      });
      return jsonResponse({ updated: true, read: Boolean(readFlag) });
    }

    if (method === 'GET' && path === '/api/admin/admissions') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      const statusFilter = url.searchParams.get('status') || undefined;
      return jsonResponse({ applications: await dbStore.listAdmissions(scope, statusFilter) });
    }

    const admActionMatch = path.match(/^\/api\/admin\/admissions\/([^/]+)\/(approve|convert|reject)$/);
    if (method === 'POST' && admActionMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(admActionMatch[1]);
      const action = admActionMatch[2];

      if (action === 'reject') {
        const body = await readJsonBody<{ reason?: string }>(req);
        const reason = String(body.reason || 'Rejected by administrator').slice(0, 300);
        const appRow = await dbStore.db
          .prepare('SELECT application_id, uid, student_id, branch_id FROM admission_applications WHERE application_id = ?')
          .bind(id)
          .first<{ application_id: string; uid: string | null; student_id: string | null; branch_id: ServerBranchId }>();
        if (!appRow) {
          return jsonResponse({ error: 'Admission application not found.' }, 404);
        }
        const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
        if (scope !== 'all' && scope !== 'none' && appRow.branch_id !== scope) {
          return jsonResponse({ error: 'Cross-branch admission access denied.' }, 403);
        }
        const now = dbStore.nowIso();
        const stmts = [
          dbStore.db
            .prepare(
              `UPDATE admission_applications SET admission_status = 'Rejected', notes = ?, updated_at = ? WHERE application_id = ?`
            )
            .bind(reason, now, id),
          dbStore.db
            .prepare(`UPDATE notifications SET admission_status = 'Rejected', read = 1, updated_at = ? WHERE application_id = ?`)
            .bind(now, id),
        ];
        if (appRow.uid) {
          stmts.push(
            dbStore.db
              .prepare(`UPDATE auth_accounts SET admission_status = 'Rejected', updated_at = ? WHERE uid = ?`)
              .bind(now, appRow.uid)
          );
        }
        if (appRow.student_id) {
          stmts.push(
            dbStore.db
              .prepare(`UPDATE students SET admission_status = 'Rejected', updated_at = ? WHERE student_id = ?`)
              .bind(now, appRow.student_id)
          );
        }
        await dbStore.db.batch(stmts);
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'ADMISSION_REJECTED',
          targetPath: `admissionApplications/${id}`,
          branchId: appRow.branch_id,
          details: reason,
        });
        return jsonResponse({ rejected: true, admissionStatus: 'Rejected' });
      }

      const body = await readJsonBody<{
        branchId?: string;
        classId?: string;
        batchId?: string;
        academicSession?: string;
      }>(req);

      const appRow = await dbStore.db
        .prepare('SELECT * FROM admission_applications WHERE application_id = ?')
        .bind(id)
        .first<{
          application_id: string;
          student_id: string | null;
          uid: string | null;
          full_name: string;
          phone_e164: string | null;
          country_code: string | null;
          email: string | null;
          guardian_name: string | null;
          class_id: string | null;
          subject: string | null;
          branch_id: ServerBranchId;
          batch_id: string | null;
          academic_session: string | null;
          registration_method: string;
          phone_verified: number;
          email_verified: number;
        }>();
      if (!appRow) {
        return jsonResponse({ error: 'Admission application not found.' }, 404);
      }
      const scope = auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && appRow.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch admission modification denied.' }, 403);
      }

      const nextBranch = body.branchId ? toSafeBranch(body.branchId) : appRow.branch_id;
      const nextClass = String(body.classId || appRow.class_id || 'Class 12').slice(0, 40);
      const nextBatch = String(body.batchId || appRow.batch_id || 'Bio-A').slice(0, 64);
      const nextSession = String(body.academicSession || appRow.academic_session || '2026-27').slice(0, 32);
      const studentId = appRow.student_id || (await dbStore.generateStudentId());
      const now = dbStore.nowIso();

      const existingStu = await dbStore.db
        .prepare('SELECT student_id FROM students WHERE student_id = ?')
        .bind(studentId)
        .first<{ student_id: string }>();

      const stmts = [
        dbStore.db
          .prepare(
            `UPDATE admission_applications
             SET student_id = ?, branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
                 admission_status = 'Admitted', updated_at = ?
             WHERE application_id = ?`
          )
          .bind(studentId, nextBranch, nextClass, nextBatch, nextSession, now, id),
        dbStore.db
          .prepare(
            `UPDATE notifications
             SET admission_status = 'Admitted', student_id = ?, read = 1, updated_at = ?
             WHERE application_id = ?`
          )
          .bind(studentId, now, id),
      ];

      if (appRow.uid) {
        stmts.push(
          dbStore.db
            .prepare(
              `UPDATE auth_accounts
               SET student_id = ?, branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
                   admission_status = 'Admitted', updated_at = ?
               WHERE uid = ?`
            )
            .bind(studentId, nextBranch, nextClass, nextBatch, nextSession, now, appRow.uid)
        );
      }
      if (existingStu) {
        stmts.push(
          dbStore.db
            .prepare(
              `UPDATE students
               SET branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
                   admission_status = 'Admitted', account_status = 'active', updated_at = ?
               WHERE student_id = ?`
            )
            .bind(nextBranch, nextClass, nextBatch, nextSession, now, studentId)
        );
      } else {
        stmts.push(
          dbStore.db
            .prepare(
              `INSERT INTO students (
                student_id, uid, roll_no, full_name, phone_e164, country_code, email, guardian_name,
                class_id, subject, branch_id, batch_id, academic_session, curriculum,
                registration_method, phone_verified, email_verified, admission_status, account_status, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Admitted', 'active', ?, ?)`
            )
            .bind(
              studentId,
              appRow.uid,
              studentId,
              appRow.full_name,
              appRow.phone_e164,
              appRow.country_code,
              appRow.email,
              appRow.guardian_name || 'Parent / Guardian',
              nextClass,
              appRow.subject || 'Science',
              nextBranch,
              nextBatch,
              nextSession,
              nextBranch === 'online-global' ? 'igcse' : 'cbse',
              appRow.registration_method,
              appRow.phone_verified,
              appRow.email_verified,
              now,
              now
            )
        );
      }
      await dbStore.db.batch(stmts);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ADMISSION_APPROVED',
        targetPath: `admissionApplications/${id}`,
        branchId: nextBranch,
        details: `Approved student ${studentId} into ${nextBranch} (${nextClass} / ${nextBatch}).`,
      });
      return jsonResponse({
        approved: true,
        applicationId: id,
        studentId,
        admissionStatus: 'Admitted',
        branchId: nextBranch,
        classId: nextClass,
        batchId: nextBatch,
        academicSession: nextSession,
      });
    }

    // ENQUIRY CRM MANAGEMENT
    if (method === 'GET' && path === '/api/admin/enquiries') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      const statusFilter = url.searchParams.get('status') || undefined;
      return jsonResponse({ enquiries: await dbStore.listEnquiries(scope, statusFilter) });
    }

    const enqConvertMatch = path.match(/^\/api\/admin\/enquiries\/([^/]+)\/convert$/);
    if (method === 'POST' && enqConvertMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(enqConvertMatch[1]);
      const enq = await dbStore.db
        .prepare('SELECT * FROM public_enquiries WHERE enquiry_id = ?')
        .bind(id)
        .first<Record<string, unknown>>();
      if (!enq) {
        return jsonResponse({ error: 'Enquiry not found.' }, 404);
      }
      const enqBranch = String(enq.branch_id) as ServerBranchId;
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && enqBranch !== scope) {
        return jsonResponse({ error: 'Cross-branch enquiry conversion denied.' }, 403);
      }

      const body = await readJsonBody<{
        branchId?: string;
        classId?: string;
        batchId?: string;
        academicSession?: string;
        board?: string;
      }>(req).catch(() => ({} as Record<string, string>));
      const nextBranch = body.branchId ? toSafeBranch(body.branchId) : enqBranch;
      if (auth.ctx.role === 'branch_manager' && nextBranch !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Branch managers cannot transfer converted students to another branch.' }, 403);
      }
      const nextClass = String(body.classId || enq.program || 'Class 10').slice(0, 40);
      const nextBatch = String(body.batchId || 'Alpha-A').slice(0, 64);
      const nextSession = String(body.academicSession || '2026-27').slice(0, 32);
      const nextBoard = String(body.board || enq.board || (nextBranch === 'online-global' ? 'IGCSE' : 'CBSE')).slice(0, 60);
      const studentId = enq.converted_student_id ? String(enq.converted_student_id) : await dbStore.generateStudentId();
      const now = dbStore.nowIso();

      let batchCapacityWarning: string | null = null;
      const batchMatch = await dbStore.db
        .prepare('SELECT batch_id, capacity FROM batches WHERE name = ? AND branch_id = ? AND COALESCE(archived, 0) = 0')
        .bind(nextBatch, nextBranch)
        .first<{ batch_id: string; capacity: number }>();
      if (batchMatch) {
        const cntRow = await dbStore.db
          .prepare("SELECT COUNT(*) AS cnt FROM students WHERE batch_id = ? AND branch_id = ? AND COALESCE(archived, 0) = 0 AND admission_status != 'Rejected'")
          .bind(nextBatch, nextBranch)
          .first<{ cnt: number }>();
        if (Number(cntRow?.cnt || 0) >= Number(batchMatch.capacity || 40)) {
          batchCapacityWarning = `Batch "${nextBatch}" has reached its configured capacity of ${batchMatch.capacity} seats.`;
        }
      }

      const existingStu = await dbStore.db
        .prepare('SELECT student_id FROM students WHERE student_id = ?')
        .bind(studentId)
        .first<{ student_id: string }>();

      const stmts = [];
      if (!existingStu) {
        stmts.push(
          dbStore.db
            .prepare(
              `INSERT INTO students (
                student_id, uid, roll_no, full_name, phone_e164, country_code, email, guardian_name,
                class_id, subject, board, district, state, city, country, subjects_json,
                branch_id, batch_id, academic_session, curriculum,
                registration_method, phone_verified, email_verified, admission_status, account_status, created_at, updated_at
              ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'enquiry_conversion', 0, 0, 'Admitted', 'active', ?, ?)`
            )
            .bind(
              studentId,
              studentId,
              String(enq.student_name),
              enq.phone_e164 ? String(enq.phone_e164) : null,
              enq.country_code ? String(enq.country_code) : '+91',
              enq.email ? String(enq.email) : null,
              enq.guardian_name ? String(enq.guardian_name) : 'Parent / Guardian',
              nextClass,
              nextBoard,
              nextBoard,
              enq.district ? String(enq.district) : null,
              enq.state ? String(enq.state) : null,
              enq.city ? String(enq.city) : null,
              enq.country ? String(enq.country) : 'India',
              String(enq.subjects_json || '[]'),
              nextBranch,
              nextBatch,
              nextSession,
              nextBranch === 'online-global' ? 'igcse' : 'cbse',
              now,
              now
            )
        );
      }
      stmts.push(
        dbStore.db
          .prepare(
            `UPDATE public_enquiries
             SET admission_status = 'Admission confirmed', converted_student_id = ?, branch_id = ?, updated_at = ?
             WHERE enquiry_id = ?`
          )
          .bind(studentId, nextBranch, now, id),
        dbStore.db
          .prepare(
            `UPDATE admission_applications
             SET student_id = ?, branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
                 admission_status = 'Admitted', updated_at = ?
             WHERE full_name = ? AND phone_e164 IS ? AND admission_status = 'New Enquiry'`
          )
          .bind(
            studentId,
            nextBranch,
            nextClass,
            nextBatch,
            nextSession,
            now,
            String(enq.student_name),
            enq.phone_e164 ? String(enq.phone_e164) : null
          )
      );
      await dbStore.db.batch(stmts);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ENQUIRY_CONVERTED_TO_ADMISSION',
        targetPath: `publicEnquiries/${id}`,
        branchId: nextBranch,
        details: `Converted enquiry ${id} to student ${studentId} (${nextClass} / ${nextBatch}).`,
      });
      return jsonResponse(
        {
          converted: true,
          enquiryId: id,
          studentId,
          admissionStatus: 'Admission confirmed',
          branchId: nextBranch,
          classId: nextClass,
          batchId: nextBatch,
          batchCapacityWarning,
        },
        201
      );
    }

    const enqItemMatch = path.match(/^\/api\/admin\/enquiries\/([^/]+)$/);
    if (method === 'PATCH' && enqItemMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(enqItemMatch[1]);
      const row = await dbStore.db
        .prepare('SELECT enquiry_id, branch_id FROM public_enquiries WHERE enquiry_id = ?')
        .bind(id)
        .first<{ enquiry_id: string; branch_id: ServerBranchId }>();
      if (!row) {
        return jsonResponse({ error: 'Enquiry not found.' }, 404);
      }
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && row.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch enquiry access denied.' }, 403);
      }

      const { admissionStatus, followUpDate, followUpNotes, assignedToUid, branchId } = await readJsonBody<{
        admissionStatus?: string;
        followUpDate?: string | null;
        followUpNotes?: string | null;
        assignedToUid?: string | null;
        branchId?: string;
      }>(req);

      const allowedStatuses = new Set([
        'New',
        'New Enquiry',
        'Contacted',
        'Follow-up',
        'Admission confirmed',
        'Not interested',
        'Rejected',
      ]);
      const nextStatus = admissionStatus && allowedStatuses.has(admissionStatus) ? admissionStatus : undefined;
      const nextBranch = branchId ? toSafeBranch(branchId) : row.branch_id;
      if (auth.ctx.role === 'branch_manager' && nextBranch !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Branch managers cannot transfer enquiries to another branch.' }, 403);
      }
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `UPDATE public_enquiries
           SET admission_status = COALESCE(?, admission_status),
               follow_up_date = ?,
               follow_up_notes = ?,
               assigned_to_uid = ?,
               branch_id = ?,
               updated_at = ?
           WHERE enquiry_id = ?`
        )
        .bind(
          nextStatus ?? null,
          followUpDate === undefined ? null : followUpDate ? String(followUpDate).slice(0, 40) : null,
          followUpNotes === undefined ? null : followUpNotes ? String(followUpNotes).slice(0, 600) : null,
          assignedToUid === undefined ? null : assignedToUid ? String(assignedToUid).slice(0, 80) : null,
          nextBranch,
          now,
          id
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ENQUIRY_CRM_UPDATED',
        targetPath: `publicEnquiries/${id}`,
        branchId: nextBranch,
        details: JSON.stringify({ admissionStatus: nextStatus, followUpDate }),
      });
      return jsonResponse({ updated: true, enquiryId: id, admissionStatus: nextStatus });
    }

    if (method === 'DELETE' && enqItemMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(enqItemMatch[1]);
      const row = await dbStore.db
        .prepare('SELECT enquiry_id, branch_id, student_name FROM public_enquiries WHERE enquiry_id = ?')
        .bind(id)
        .first<{ enquiry_id: string; branch_id: ServerBranchId; student_name: string }>();
      if (!row) {
        return jsonResponse({ error: 'Enquiry not found.' }, 404);
      }
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && row.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch enquiry deletion denied.' }, 403);
      }
      await dbStore.db.prepare('DELETE FROM public_enquiries WHERE enquiry_id = ?').bind(id).run();
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ENQUIRY_DELETED',
        targetPath: `publicEnquiries/${id}`,
        branchId: row.branch_id,
        details: `Deleted enquiry for ${row.student_name}`,
      });
      return jsonResponse({ deleted: true, enquiryId: id });
    }

    if (method === 'GET' && path === '/api/admin/students') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      const includeArchived = url.searchParams.get('includeArchived') === 'true';
      return jsonResponse({ students: await dbStore.listStudents(scope, includeArchived) });
    }

    if (method === 'POST' && path === '/api/admin/students') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (
        'password' in body ||
        'initialPassword' in body ||
        'temporaryPassword' in body ||
        'issueTemporaryPassword' in body
      ) {
        return jsonResponse(
          {
            error:
              'Administrators cannot create, view, or assign passwords for students. The student sets their own private password during First-Time Account Activation via Gmail OTP.',
          },
          400
        );
      }

      const fullName = String(body.fullName || '').trim();
      const guardianName = String(body.guardianName || 'Parent / Guardian').trim().slice(0, 120);
      const motherName = body.motherName ? String(body.motherName).trim().slice(0, 120) : null;
      const dob = body.dob ? String(body.dob).trim().slice(0, 32) : null;
      const gender = body.gender ? String(body.gender).trim().slice(0, 24) : null;
      const address = body.address ? String(body.address).trim().slice(0, 240) : null;
      const admissionDate = body.admissionDate
        ? String(body.admissionDate).trim().slice(0, 32)
        : dbStore.nowIso().slice(0, 10);
      const assignedTeacherUid = body.assignedTeacherUid ? String(body.assignedTeacherUid).trim().slice(0, 80) : null;
      const emailRaw = body.email ? String(body.email).trim().toLowerCase() : '';
      const phoneRaw = body.phoneNumber ? String(body.phoneNumber).trim() : '';
      const countryCode = String(body.countryCode || '+91');
      const requestedAdmNo = body.admissionNumber ? String(body.admissionNumber).trim().toUpperCase().slice(0, 48) : '';
      const requestedStudentId = body.studentId ? String(body.studentId).trim().toUpperCase().slice(0, 48) : '';
      const requestedRollNo = body.rollNo ? String(body.rollNo).trim().toUpperCase().slice(0, 48) : '';
      const requestedBranch = toSafeBranch(body.branchId ? String(body.branchId) : auth.ctx.branchId);
      const branchId = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : requestedBranch;
      const classId = String(body.classId || 'Class 10').trim().slice(0, 40);
      const batchId = String(body.batchId || 'Alpha-A').trim().slice(0, 64);
      const academicSession = String(body.academicSession || '2026-27').trim().slice(0, 32);
      const board = String(body.board || (branchId === 'online-global' ? 'IGCSE' : 'CBSE')).trim().slice(0, 60);
      const curriculum = String(body.curriculum || (branchId === 'online-global' ? 'igcse' : 'cbse')).toLowerCase() === 'igcse' ? 'igcse' : 'cbse';
      const district = body.district ? String(body.district).trim().slice(0, 80) : null;
      const state = body.state ? String(body.state).trim().slice(0, 80) : null;
      const city = body.city ? String(body.city).trim().slice(0, 80) : null;
      const country = body.country ? String(body.country).trim().slice(0, 80) : 'India';
      const subjects = Array.isArray(body.subjects)
        ? body.subjects.map((s) => String(s).trim()).filter(Boolean).slice(0, 15)
        : [];
      const feePlanId = body.feePlanId ? String(body.feePlanId).trim().slice(0, 80) : null;
      const requestedBase = body.feeAmount !== undefined ? Math.max(0, Math.round(Number(body.feeAmount) || 0)) : null;
      const discountAmount = Math.max(0, Math.round(Number(body.discountAmount || 0) || 0));
      const discountReason = body.discountReason ? String(body.discountReason).trim().slice(0, 160) : null;
      const initialPaid = Math.max(0, Math.round(Number(body.paidAmount || 0) || 0));

      if (!fullName) {
        return jsonResponse({ error: 'Student full name is required.' }, 400);
      }
      if (!phoneRaw || !emailRaw) {
        return jsonResponse(
          {
            error:
              'Registered mobile number and valid email address are required so the student can activate their account via Gmail OTP and sign in with mobile + password.',
          },
          400
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        return jsonResponse({ error: 'Enter a valid email address.' }, 400);
      }
      if (requestedAdmNo && !/^[A-Z0-9_-]{4,48}$/.test(requestedAdmNo)) {
        return jsonResponse(
          { error: 'Admission number must be 4–48 characters (letters, digits, hyphens, or underscores).' },
          400
        );
      }
      if (requestedStudentId && !/^[A-Z0-9_-]{4,48}$/.test(requestedStudentId)) {
        return jsonResponse(
          { error: 'Student ID must be 4–48 characters (letters, digits, hyphens, or underscores).' },
          400
        );
      }

      const norm = normalizePhoneNumber(countryCode, phoneRaw);
      const normalizedPhone = { e164: norm.e164, countryCode: norm.countryCode };

      if (await dbStore.getAccountByEmail(emailRaw)) {
        return jsonResponse({ error: 'An account with this email already exists.' }, 409);
      }
      if (await dbStore.getAccountByPhone(normalizedPhone.e164)) {
        return jsonResponse({ error: 'An account with this mobile number already exists.' }, 409);
      }
      if (requestedAdmNo && (await dbStore.isAdmissionNumberTaken(requestedAdmNo))) {
        return jsonResponse({ error: 'This admission number is already assigned to another student.' }, 409);
      }
      if (requestedStudentId && (await dbStore.isStudentIdTaken(requestedStudentId))) {
        return jsonResponse({ error: 'This Student ID is already assigned to another student.' }, 409);
      }

      let batchCapacityWarning: string | null = null;
      const batchMatch = await dbStore.db
        .prepare('SELECT capacity FROM batches WHERE name = ? AND branch_id = ? AND COALESCE(archived, 0) = 0')
        .bind(batchId, branchId)
        .first<{ capacity: number }>();
      if (batchMatch) {
        const cntRow = await dbStore.db
          .prepare("SELECT COUNT(*) AS cnt FROM students WHERE batch_id = ? AND branch_id = ? AND COALESCE(archived, 0) = 0 AND admission_status != 'Rejected'")
          .bind(batchId, branchId)
          .first<{ cnt: number }>();
        if (Number(cntRow?.cnt || 0) >= Number(batchMatch.capacity || 40)) {
          batchCapacityWarning = `Batch "${batchId}" has reached capacity (${batchMatch.capacity} seats).`;
        }
      }

      let resolvedFeeAmount = requestedBase ?? 2500;
      if (feePlanId && requestedBase === null) {
        const planRow = await dbStore.db
          .prepare('SELECT amount FROM fee_plans WHERE plan_id = ?')
          .bind(feePlanId)
          .first<{ amount: number }>();
        if (planRow) resolvedFeeAmount = Number(planRow.amount || 2500);
      }
      const netFee = Math.max(0, resolvedFeeAmount - discountAmount);
      const clampedPaid = Math.min(netFee, initialPaid);
      const dueFee = Math.max(0, netFee - clampedPaid);
      const feeStatus: 'Paid' | 'Partial' | 'Unpaid' =
        dueFee === 0 ? 'Paid' : clampedPaid > 0 ? 'Partial' : 'Unpaid';

      const studentId = requestedStudentId || (await dbStore.generateStudentId());
      const admissionNumber = requestedAdmNo || (await dbStore.generateAdmissionNumber());
      const rollNo = requestedRollNo || admissionNumber;
      const uid = dbStore.generateId('stu_u');
      const applicationId = dbStore.generateId('app');
      const now = dbStore.nowIso();
      const subjectDisplay = subjects.length ? subjects.join(', ').slice(0, 120) : board;
      const ledgerId = dbStore.generateId('fee');
      const receiptNo = clampedPaid > 0 ? `#ERI-${new Date().getFullYear()}-${randomHex(3).toUpperCase()}` : null;

      const stmts = [
        dbStore.db
          .prepare(
            `INSERT INTO auth_accounts (
              uid, student_id, admission_number, full_name, phone_e164, country_code, email, password_hash,
              role, permissions_json, branch_id, branch_scope, curriculum, class_id, subject, batch_id,
              academic_session, learning_mode, guardian_name, mother_name, dob, gender, address, admission_date, assigned_teacher_uid,
              country, registration_method,
              phone_verified, email_verified, admission_status, account_status, activation_status, activated_at,
              token_version, must_change_password, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'student', ?, ?, 'none', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_preregistered', 1, 0, 'Admitted', 'active', 'pending_activation', NULL, 1, 0, ?, ?)`
          )
          .bind(
            uid,
            studentId,
            admissionNumber,
            fullName.slice(0, 120),
            normalizedPhone.e164,
            normalizedPhone.countryCode,
            emailRaw,
            JSON.stringify(getDefaultPermissionsForRole('student')),
            branchId,
            curriculum,
            classId,
            subjectDisplay,
            batchId,
            academicSession,
            branchId === 'online-global' ? 'Online / International' : 'Offline Classroom',
            guardianName,
            motherName,
            dob,
            gender,
            address,
            admissionDate,
            assignedTeacherUid,
            country,
            now,
            now
          ),
        dbStore.db
          .prepare(
            `INSERT INTO students (
              student_id, admission_number, uid, roll_no, full_name, phone_e164, country_code, email, guardian_name,
              mother_name, dob, gender, address, admission_date, assigned_teacher_uid,
              class_id, subject, board, district, state, city, country, subjects_json,
              fee_plan_id, discount_amount, discount_reason, branch_id, batch_id, academic_session, curriculum,
              registration_method, phone_verified, email_verified, admission_status, account_status, activation_status, activated_at,
              fee_status, fee_amount, fee_paid, fee_due, archived, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_preregistered', 1, 0, 'Admitted', 'active', 'pending_activation', NULL, ?, ?, ?, ?, 0, ?, ?)`
          )
          .bind(
            studentId,
            admissionNumber,
            uid,
            rollNo,
            fullName.slice(0, 120),
            normalizedPhone.e164,
            normalizedPhone.countryCode,
            emailRaw,
            guardianName,
            motherName,
            dob,
            gender,
            address,
            admissionDate,
            assignedTeacherUid,
            classId,
            subjectDisplay,
            board,
            district,
            state,
            city,
            country,
            JSON.stringify(subjects),
            feePlanId,
            discountAmount,
            discountReason,
            branchId,
            batchId,
            academicSession,
            curriculum,
            feeStatus,
            netFee,
            clampedPaid,
            dueFee,
            now,
            now
          ),
        dbStore.db
          .prepare(
            `INSERT INTO admission_applications (
              application_id, student_id, uid, full_name, phone_e164, country_code, email, guardian_name,
              mother_name, dob, gender, address, admission_date, assigned_teacher_uid,
              class_id, subject, board, district, state, city, country, subjects_json,
              branch_id, batch_id, academic_session, learning_mode, registration_method,
              phone_verified, email_verified, admission_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_preregistered', 1, 0, 'Admitted', ?, ?)`
          )
          .bind(
            applicationId,
            studentId,
            uid,
            fullName.slice(0, 120),
            normalizedPhone.e164,
            normalizedPhone.countryCode,
            emailRaw,
            guardianName,
            motherName,
            dob,
            gender,
            address,
            admissionDate,
            assignedTeacherUid,
            classId,
            subjectDisplay,
            board,
            district,
            state,
            city,
            country,
            JSON.stringify(subjects),
            branchId,
            batchId,
            academicSession,
            branchId === 'online-global' ? 'Online / International' : 'Offline Classroom',
            now,
            now
          ),
      ];
      if (resolvedFeeAmount > 0 || clampedPaid > 0) {
        stmts.push(
          dbStore.db
            .prepare(
              `INSERT INTO fee_ledger (
                ledger_id, student_id, student_uid, branch_id, plan_id, billing_label,
                base_amount, discount_amount, net_amount, paid_amount, due_amount, due_date, status,
                payment_method, receipt_no, verified_by_uid, paid_at, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              ledgerId,
              studentId,
              uid,
              branchId,
              feePlanId,
              `Admission Tuition (${academicSession})`,
              resolvedFeeAmount,
              discountAmount,
              netFee,
              clampedPaid,
              dueFee,
              null,
              feeStatus,
              clampedPaid > 0 ? 'Cash / Counter' : null,
              receiptNo,
              auth.ctx.uid,
              clampedPaid > 0 ? now : null,
              discountReason || null,
              now,
              now
            )
        );
      }
      await dbStore.db.batch(stmts);
      if ((resolvedFeeAmount > 0 || clampedPaid > 0) && clampedPaid > 0) {
        await dbStore.recordFeeTransactionAndReceipt({
          ledgerId,
          studentId,
          studentUid: uid,
          branchId,
          amount: clampedPaid,
          paymentMethod: 'Cash / Counter',
          preferredReceiptNo: receiptNo,
          recordedByUid: auth.ctx.uid,
          notes: discountReason || 'Initial admission fee collection',
          paidAt: now,
          billingLabel: `Admission Tuition (${academicSession})`,
          totalNet: netFee,
          balanceAfter: dueFee,
        });
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDENT_PREREGISTERED',
        targetPath: `students/${studentId}`,
        branchId,
        details: `Pre-registered ${fullName.slice(0, 80)} (${admissionNumber}, pending_activation).`,
      });
      const createdStudent = await dbStore.db.prepare('SELECT * FROM students WHERE student_id = ?').bind(studentId).first();
      return jsonResponse(
        {
          created: true,
          studentId,
          admissionNumber,
          uid,
          student: createdStudent,
          activationStatus: 'pending_activation',
          batchCapacityWarning,
        },
        201
      );
    }

    const stuPatchMatch = path.match(/^\/api\/admin\/students\/([^/]+)$/);
    if (method === 'PATCH' && stuPatchMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(stuPatchMatch[1]);
      const stu = await dbStore.db
        .prepare('SELECT student_id, uid, branch_id, batch_id, archived FROM students WHERE student_id = ?')
        .bind(id)
        .first<{ student_id: string; uid: string | null; branch_id: ServerBranchId; batch_id: string; archived?: number }>();
      if (!stu) {
        return jsonResponse({ error: 'Student record not found.' }, 404);
      }
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && stu.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch student modification denied.' }, 403);
      }

      const {
        branchId,
        classId,
        batchId,
        academicSession,
        admissionStatus,
        accountStatus,
        guardianName,
        motherName,
        dob,
        gender,
        address,
        admissionDate,
        assignedTeacherUid,
        district,
        state,
        city,
        country,
        board,
        subjects,
        rollNo,
        archived,
      } = await readJsonBody<{
        branchId?: string;
        classId?: string;
        batchId?: string;
        academicSession?: string;
        admissionStatus?: AdmissionStatusValue;
        accountStatus?: 'active' | 'suspended';
        guardianName?: string;
        motherName?: string;
        dob?: string;
        gender?: string;
        address?: string;
        admissionDate?: string;
        assignedTeacherUid?: string | null;
        district?: string;
        state?: string;
        city?: string;
        country?: string;
        board?: string;
        subjects?: string[];
        rollNo?: string;
        archived?: boolean;
      }>(req);

      const nextBranch = branchId ? toSafeBranch(branchId) : stu.branch_id;
      if (auth.ctx.role === 'branch_manager' && nextBranch !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Branch managers cannot transfer students across branches.' }, 403);
      }
      const nextBatch = batchId ? batchId.slice(0, 64) : stu.batch_id;
      const nextArchived = typeof archived === 'boolean' ? (archived ? 1 : 0) : Number(stu.archived || 0);
      const nextAccountStatus =
        nextArchived === 1 ? 'suspended' : accountStatus === 'suspended' ? 'suspended' : 'active';
      const nextAdmissionStatus: AdmissionStatusValue =
        admissionStatus || (nextAccountStatus === 'suspended' ? 'Inactive' : 'Admitted');
      const now = dbStore.nowIso();

      let batchCapacityWarning: string | null = null;
      if (nextBatch !== stu.batch_id || nextBranch !== stu.branch_id) {
        const batchMatch = await dbStore.db
          .prepare('SELECT capacity FROM batches WHERE name = ? AND branch_id = ? AND COALESCE(archived, 0) = 0')
          .bind(nextBatch, nextBranch)
          .first<{ capacity: number }>();
        if (batchMatch) {
          const cntRow = await dbStore.db
            .prepare("SELECT COUNT(*) AS cnt FROM students WHERE batch_id = ? AND branch_id = ? AND COALESCE(archived, 0) = 0 AND admission_status != 'Rejected' AND student_id != ?")
            .bind(nextBatch, nextBranch, id)
            .first<{ cnt: number }>();
          if (Number(cntRow?.cnt || 0) >= Number(batchMatch.capacity || 40)) {
            batchCapacityWarning = `Batch "${nextBatch}" has reached its configured capacity (${batchMatch.capacity} seats).`;
          }
        }
      }

      const subjectsJson = Array.isArray(subjects)
        ? JSON.stringify(subjects.map((s) => String(s).trim()).filter(Boolean).slice(0, 15))
        : null;

      const stmts = [
        dbStore.db
          .prepare(
            `UPDATE students
             SET branch_id = ?,
                 class_id = COALESCE(?, class_id),
                 batch_id = COALESCE(?, batch_id),
                 academic_session = COALESCE(?, academic_session),
                 guardian_name = COALESCE(?, guardian_name),
                 mother_name = COALESCE(?, mother_name),
                 dob = COALESCE(?, dob),
                 gender = COALESCE(?, gender),
                 address = COALESCE(?, address),
                 admission_date = COALESCE(?, admission_date),
                 assigned_teacher_uid = CASE WHEN ? THEN ? ELSE assigned_teacher_uid END,
                 district = COALESCE(?, district),
                 state = COALESCE(?, state),
                 city = COALESCE(?, city),
                 country = COALESCE(?, country),
                 board = COALESCE(?, board),
                 subjects_json = COALESCE(?, subjects_json),
                 roll_no = COALESCE(?, roll_no),
                 admission_status = ?,
                 account_status = ?,
                 archived = ?,
                 updated_at = ?
             WHERE student_id = ?`
          )
          .bind(
            nextBranch,
            classId ? classId.slice(0, 40) : null,
            batchId ? batchId.slice(0, 64) : null,
            academicSession ? academicSession.slice(0, 32) : null,
            guardianName ? guardianName.slice(0, 120) : null,
            motherName ? motherName.slice(0, 120) : null,
            dob ? dob.slice(0, 32) : null,
            gender ? gender.slice(0, 24) : null,
            address ? address.slice(0, 240) : null,
            admissionDate ? admissionDate.slice(0, 32) : null,
            assignedTeacherUid !== undefined ? 1 : 0,
            assignedTeacherUid ? assignedTeacherUid.slice(0, 80) : null,
            district ? district.slice(0, 80) : null,
            state ? state.slice(0, 80) : null,
            city ? city.slice(0, 80) : null,
            country ? country.slice(0, 80) : null,
            board ? board.slice(0, 60) : null,
            subjectsJson,
            rollNo ? rollNo.trim().toUpperCase().slice(0, 48) : null,
            nextAdmissionStatus,
            nextAccountStatus,
            nextArchived,
            now,
            id
          ),
      ];
      if (stu.uid) {
        const bump = nextAccountStatus === 'suspended' || nextAdmissionStatus === 'Inactive' ? 1 : 0;
        stmts.push(
          dbStore.db
            .prepare(
              `UPDATE auth_accounts
               SET branch_id = ?,
                   class_id = COALESCE(?, class_id),
                   batch_id = COALESCE(?, batch_id),
                   academic_session = COALESCE(?, academic_session),
                   guardian_name = COALESCE(?, guardian_name),
                   mother_name = COALESCE(?, mother_name),
                   dob = COALESCE(?, dob),
                   gender = COALESCE(?, gender),
                   address = COALESCE(?, address),
                   admission_date = COALESCE(?, admission_date),
                   assigned_teacher_uid = CASE WHEN ? THEN ? ELSE assigned_teacher_uid END,
                   admission_status = ?,
                   account_status = ?,
                   token_version = token_version + ?,
                   updated_at = ?
               WHERE uid = ?`
            )
            .bind(
              nextBranch,
              classId ? classId.slice(0, 40) : null,
              batchId ? batchId.slice(0, 64) : null,
              academicSession ? academicSession.slice(0, 32) : null,
              guardianName ? guardianName.slice(0, 120) : null,
              motherName ? motherName.slice(0, 120) : null,
              dob ? dob.slice(0, 32) : null,
              gender ? gender.slice(0, 24) : null,
              address ? address.slice(0, 240) : null,
              admissionDate ? admissionDate.slice(0, 32) : null,
              assignedTeacherUid !== undefined ? 1 : 0,
              assignedTeacherUid ? assignedTeacherUid.slice(0, 80) : null,
              nextAdmissionStatus,
              nextAccountStatus,
              bump,
              now,
              stu.uid
            )
        );
      }
      await dbStore.db.batch(stmts);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: nextArchived ? 'STUDENT_ARCHIVED' : nextAccountStatus === 'suspended' ? 'STUDENT_DEACTIVATED' : 'STUDENT_PROFILE_UPDATED',
        targetPath: `students/${id}`,
        branchId: nextBranch,
        details: JSON.stringify({
          branchId: nextBranch,
          classId,
          batchId: nextBatch,
          admissionStatus: nextAdmissionStatus,
          accountStatus: nextAccountStatus,
          archived: nextArchived,
        }),
      });
      return jsonResponse({
        updated: true,
        studentId: id,
        admissionStatus: nextAdmissionStatus,
        accountStatus: nextAccountStatus,
        archived: Boolean(nextArchived),
        batchCapacityWarning,
      });
    }

    const stuActivationMatch = path.match(/^\/api\/admin\/students\/([^/]+)\/activation-token$/);
    if (method === 'POST' && stuActivationMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(stuActivationMatch[1]);
      const stu = await dbStore.db
        .prepare('SELECT student_id, uid, branch_id, full_name, archived FROM students WHERE student_id = ?')
        .bind(id)
        .first<{ student_id: string; uid: string | null; branch_id: ServerBranchId; full_name: string; archived?: number }>();
      if (!stu) {
        return jsonResponse({ error: 'Student record not found.' }, 404);
      }
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && stu.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch student activation token access denied.' }, 403);
      }
      const account = stu.uid ? await dbStore.getAccountByUid(stu.uid) : null;
      if (!account || isAnyAdminRole(account.role)) {
        return jsonResponse({ error: 'Student login account is not eligible for activation token issuance.' }, 403);
      }
      if (
        Number(stu.archived || 0) === 1 ||
        isBlockedAccountStatus(account.account_status) ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return jsonResponse(
          { error: 'Cannot issue an activation or setup link for a suspended, inactive, archived, or rejected student.' },
          403
        );
      }

      const rawToken = generateResetToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = Date.now() + 30 * 60 * 1000;
      const resetReq = await dbStore.createPasswordResetRequest({
        targetUid: account.uid,
        requestedRole: account.role,
        identifierSubmitted: stu.student_id,
        verificationNote: 'Admin-issued single-use first-time activation / setup token',
        status: 'token_issued',
        tokenHash,
        tokenExpiresAt: expiresAt,
        approvedByUid: auth.ctx.uid,
      });

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDENT_ACTIVATION_TOKEN_ISSUED',
        targetPath: `students/${id}`,
        branchId: stu.branch_id,
        details: `Issued single-use 30-min activation/setup token for ${stu.full_name} (${id}).`,
      });

      return jsonResponse({
        issued: true,
        requestId: resetReq.request_id,
        studentId: id,
        resetToken: rawToken,
        activationPath: `/#/login?resetToken=${encodeURIComponent(rawToken)}`,
        expiresAt,
      });
    }

    const stuTransferMatch = path.match(/^\/api\/admin\/students\/([^/]+)\/transfer$/);
    if (method === 'POST' && stuTransferMatch) {
      const auth = await requireAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(stuTransferMatch[1]);
      const { targetBranchId, targetBatchId, targetClassId, reason } = await readJsonBody<{
        targetBranchId?: string;
        targetBatchId?: string;
        targetClassId?: string;
        reason?: string;
      }>(req);
      const validBranches: ServerBranchId[] = ['sobhan', 'allalpatti', 'online-global'];
      const cleanTargetBranch = String(targetBranchId || '').trim() as ServerBranchId;
      if (!validBranches.includes(cleanTargetBranch)) {
        return jsonResponse({ error: 'Valid targetBranchId (sobhan, allalpatti, online-global) is required.' }, 400);
      }
      const stu = await dbStore.db
        .prepare('SELECT student_id, uid, branch_id, batch_id, class_id, full_name FROM students WHERE student_id = ?')
        .bind(id)
        .first<{
          student_id: string;
          uid: string | null;
          branch_id: ServerBranchId;
          batch_id: string;
          class_id: string;
          full_name: string;
        }>();
      if (!stu) {
        return jsonResponse({ error: 'Student record not found.' }, 404);
      }
      const nextBatch = targetBatchId?.trim() ? targetBatchId.trim().slice(0, 80) : stu.batch_id;
      const nextClass = targetClassId?.trim() ? targetClassId.trim().slice(0, 40) : stu.class_id;
      if (stu.branch_id === cleanTargetBranch && nextBatch === stu.batch_id && nextClass === stu.class_id) {
        return jsonResponse({ error: 'Student is already assigned to that branch and batch.' }, 400);
      }
      const now = dbStore.nowIso();
      const stmts = [
        dbStore.db
          .prepare('UPDATE students SET branch_id = ?, batch_id = ?, class_id = ?, updated_at = ? WHERE student_id = ?')
          .bind(cleanTargetBranch, nextBatch, nextClass, now, id),
      ];
      if (stu.uid) {
        stmts.push(
          dbStore.db
            .prepare(
              'UPDATE auth_accounts SET branch_id = ?, batch_id = ?, token_version = token_version + 1, updated_at = ? WHERE uid = ?'
            )
            .bind(cleanTargetBranch, nextBatch, now, stu.uid)
        );
      }
      await dbStore.db.batch(stmts);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDENT_BRANCH_TRANSFER',
        targetPath: `students/${id}`,
        branchId: cleanTargetBranch,
        details: JSON.stringify({
          fromBranchId: stu.branch_id,
          toBranchId: cleanTargetBranch,
          batchId: nextBatch,
          classId: nextClass,
          reason: reason ? String(reason).slice(0, 240) : 'Super-Admin branch transfer',
        }),
      });
      return jsonResponse({
        transferred: true,
        studentId: id,
        fromBranchId: stu.branch_id,
        toBranchId: cleanTargetBranch,
        batchId: nextBatch,
        classId: nextClass,
      });
    }

    if (method === 'DELETE' && stuPatchMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(stuPatchMatch[1]);
      const hardDelete = url.searchParams.get('hard') === 'true';
      const stu = await dbStore.db
        .prepare('SELECT student_id, uid, branch_id, full_name FROM students WHERE student_id = ?')
        .bind(id)
        .first<{ student_id: string; uid: string | null; branch_id: ServerBranchId; full_name: string }>();
      if (!stu) {
        return jsonResponse({ error: 'Student record not found.' }, 404);
      }
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;
      if (scope !== 'all' && scope !== 'none' && stu.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch student deletion denied.' }, 403);
      }
      if (hardDelete && !isAnyAdminRole(auth.ctx.role)) {
        return jsonResponse({ error: 'Permanent student deletion is restricted to Super Administrators.' }, 403);
      }
      const now = dbStore.nowIso();
      if (hardDelete) {
        const stmts = [
          dbStore.db.prepare('DELETE FROM fee_ledger WHERE student_id = ?').bind(id),
          dbStore.db.prepare('DELETE FROM admission_applications WHERE student_id = ?').bind(id),
          dbStore.db.prepare('DELETE FROM students WHERE student_id = ?').bind(id),
        ];
        if (stu.uid) {
          stmts.push(dbStore.db.prepare('DELETE FROM auth_accounts WHERE uid = ?').bind(stu.uid));
        }
        await dbStore.db.batch(stmts);
      } else {
        const stmts = [
          dbStore.db
            .prepare("UPDATE students SET archived = 1, account_status = 'suspended', admission_status = 'Inactive', updated_at = ? WHERE student_id = ?")
            .bind(now, id),
        ];
        if (stu.uid) {
          stmts.push(
            dbStore.db
              .prepare("UPDATE auth_accounts SET account_status = 'suspended', admission_status = 'Inactive', token_version = token_version + 1, updated_at = ? WHERE uid = ?")
              .bind(now, stu.uid)
          );
        }
        await dbStore.db.batch(stmts);
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: hardDelete ? 'STUDENT_HARD_DELETED' : 'STUDENT_ARCHIVED',
        targetPath: `students/${id}`,
        branchId: stu.branch_id,
        details: `${hardDelete ? 'Permanently deleted' : 'Archived'} student ${stu.full_name}`,
      });
      return jsonResponse({ deleted: true, archived: !hardDelete, studentId: id });
    }

    // BATCHES & CAPACITY MANAGEMENT
    if (method === 'GET' && path === '/api/batches') {
      const dbStore = await requireDb();
      const resolved = await resolveRequestAuth(req, env, store).catch(() => ({ ok: false as const, ctx: undefined }));
      const ctx = resolved.ok ? resolved.ctx : undefined;
      let scope: ServerBranchScope = 'all';
      const branchParam = url.searchParams.get('branchId');
      if (ctx?.role === 'branch_manager') {
        scope = ctx.branchId;
      } else if (branchParam && branchParam !== 'all') {
        scope = toSafeBranch(branchParam);
      }
      const includeArchived =
        url.searchParams.get('includeArchived') === 'true' && isAdminOrManagerRole(ctx?.role);
      return jsonResponse({ batches: await dbStore.listBatches(scope, includeArchived) });
    }

    if (method === 'POST' && path === '/api/batches') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        name,
        branchId,
        classLevel = 'Class 10',
        board = 'CBSE',
        subjects = [],
        teacherUid = null,
        teacherName = null,
        scheduleSummary = '',
        capacity = 40,
        published = true,
      } = await readJsonBody<{
        name?: string;
        branchId?: string;
        classLevel?: string;
        board?: string;
        subjects?: string[];
        teacherUid?: string | null;
        teacherName?: string | null;
        scheduleSummary?: string;
        capacity?: number;
        published?: boolean;
      }>(req);

      if (!name?.trim()) {
        return jsonResponse({ error: 'Batch name is required.' }, 400);
      }
      const targetBranch =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : toSafeBranch(branchId || auth.ctx.branchId);
      const cleanName = name.trim().slice(0, 64);
      const safeCapacity = Math.max(1, Math.min(500, Math.round(Number(capacity) || 40)));
      const batchId = dbStore.generateId('batch');
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `INSERT INTO batches (
            batch_id, name, branch_id, class_level, board, subjects_json,
            teacher_uid, teacher_name, schedule_summary, capacity, archived, published, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
        )
        .bind(
          batchId,
          cleanName,
          targetBranch,
          String(classLevel).trim().slice(0, 40),
          String(board).trim().slice(0, 60),
          JSON.stringify(Array.isArray(subjects) ? subjects.map((s) => String(s).trim()).filter(Boolean) : []),
          teacherUid ? String(teacherUid).slice(0, 80) : null,
          teacherName ? String(teacherName).slice(0, 120) : null,
          String(scheduleSummary || '').slice(0, 200),
          safeCapacity,
          published === false ? 0 : 1,
          now,
          now
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'BATCH_CREATED',
        targetPath: `batches/${batchId}`,
        branchId: targetBranch,
        details: `Created batch ${cleanName} (${classLevel}, capacity ${safeCapacity}).`,
      });
      const created = (await dbStore.listBatches(targetBranch, true)).find((b) => b.batchId === batchId);
      return jsonResponse({ created: true, batch: created }, 201);
    }

    const batchItemMatch = path.match(/^\/api\/batches\/([^/]+)$/);
    if (method === 'PATCH' && batchItemMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(batchItemMatch[1]);
      const existing = await dbStore.db
        .prepare('SELECT batch_id, name, branch_id FROM batches WHERE batch_id = ?')
        .bind(id)
        .first<{ batch_id: string; name: string; branch_id: ServerBranchId }>();
      if (!existing) {
        return jsonResponse({ error: 'Batch not found.' }, 404);
      }
      if (auth.ctx.role === 'branch_manager' && existing.branch_id !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Cross-branch batch modification denied.' }, 403);
      }
      const { name, classLevel, board, subjects, teacherUid, teacherName, scheduleSummary, capacity, archived, published } =
        await readJsonBody<{
          name?: string;
          classLevel?: string;
          board?: string;
          subjects?: string[];
          teacherUid?: string | null;
          teacherName?: string | null;
          scheduleSummary?: string;
          capacity?: number;
          archived?: boolean;
          published?: boolean;
        }>(req);
      const now = dbStore.nowIso();
      const cleanName = name?.trim() ? name.trim().slice(0, 64) : existing.name;

      await dbStore.db
        .prepare(
          `UPDATE batches
           SET name = ?,
               class_level = COALESCE(?, class_level),
               board = COALESCE(?, board),
               subjects_json = COALESCE(?, subjects_json),
               teacher_uid = COALESCE(?, teacher_uid),
               teacher_name = COALESCE(?, teacher_name),
               schedule_summary = COALESCE(?, schedule_summary),
               capacity = COALESCE(?, capacity),
               archived = COALESCE(?, archived),
               published = COALESCE(?, published),
               updated_at = ?
           WHERE batch_id = ?`
        )
        .bind(
          cleanName,
          classLevel ? classLevel.slice(0, 40) : null,
          board ? board.slice(0, 60) : null,
          Array.isArray(subjects) ? JSON.stringify(subjects.map((s) => String(s).trim()).filter(Boolean)) : null,
          teacherUid === undefined ? null : teacherUid ? String(teacherUid).slice(0, 80) : null,
          teacherName === undefined ? null : teacherName ? String(teacherName).slice(0, 120) : null,
          scheduleSummary !== undefined ? String(scheduleSummary).slice(0, 200) : null,
          capacity !== undefined ? Math.max(1, Math.min(500, Math.round(Number(capacity) || 40))) : null,
          typeof archived === 'boolean' ? (archived ? 1 : 0) : null,
          typeof published === 'boolean' ? (published ? 1 : 0) : null,
          now,
          id
        )
        .run();

      if (cleanName !== existing.name) {
        await dbStore.db
          .prepare('UPDATE students SET batch_id = ?, updated_at = ? WHERE batch_id = ? AND branch_id = ?')
          .bind(cleanName, now, existing.name, existing.branch_id)
          .run();
      }
      const updated = (await dbStore.listBatches(existing.branch_id, true)).find((b) => b.batchId === id);
      return jsonResponse({ updated: true, batch: updated });
    }

    if (method === 'DELETE' && batchItemMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(batchItemMatch[1]);
      const hardDelete = url.searchParams.get('hard') === 'true';
      const existing = await dbStore.db
        .prepare('SELECT batch_id, branch_id, name FROM batches WHERE batch_id = ?')
        .bind(id)
        .first<{ batch_id: string; branch_id: ServerBranchId; name: string }>();
      if (!existing) {
        return jsonResponse({ error: 'Batch not found.' }, 404);
      }
      if (auth.ctx.role === 'branch_manager' && existing.branch_id !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Cross-branch batch deletion denied.' }, 403);
      }
      if (hardDelete && !isAnyAdminRole(auth.ctx.role)) {
        return jsonResponse({ error: 'Permanent batch deletion requires Super Admin.' }, 403);
      }
      if (hardDelete) {
        await dbStore.db.prepare('DELETE FROM batches WHERE batch_id = ?').bind(id).run();
      } else {
        await dbStore.db
          .prepare('UPDATE batches SET archived = 1, published = 0, updated_at = ? WHERE batch_id = ?')
          .bind(dbStore.nowIso(), id)
          .run();
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: hardDelete ? 'BATCH_DELETED' : 'BATCH_ARCHIVED',
        targetPath: `batches/${id}`,
        branchId: existing.branch_id,
        details: `${hardDelete ? 'Deleted' : 'Archived'} batch ${existing.name}`,
      });
      return jsonResponse({ deleted: true, archived: !hardDelete, batchId: id });
    }

    // FEE PLANS & VERIFIED FEE LEDGER
    if (method === 'GET' && path === '/api/fees/plans') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const rawBranch = url.searchParams.get('branchId');
      const branchParam = rawBranch && rawBranch !== 'all' ? toSafeBranch(rawBranch) : 'all';
      const scope: ServerBranchScope =
        auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : branchParam;
      const activeOnly = url.searchParams.get('activeOnly') === 'true';
      return jsonResponse({ plans: await dbStore.listFeePlans(scope, activeOnly) });
    }

    if (method === 'POST' && path === '/api/fees/plans') {
      const auth = await requireAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        name,
        branchId = 'all',
        classLevel = 'All',
        frequency = 'Monthly',
        amount,
        currency = 'INR',
        description = '',
        active = true,
      } = await readJsonBody<{
        name?: string;
        branchId?: string;
        classLevel?: string;
        frequency?: 'Monthly' | 'Quarterly' | 'Half-yearly' | 'Annual' | 'Custom';
        amount?: number;
        currency?: string;
        description?: string;
        active?: boolean;
      }>(req);
      if (!name?.trim() || amount === undefined || Number(amount) < 0) {
        return jsonResponse({ error: 'Fee plan name and non-negative amount are required.' }, 400);
      }
      const validFreq = new Set(['Monthly', 'Quarterly', 'Half-yearly', 'Annual', 'Custom']);
      const safeFreq = validFreq.has(frequency) ? frequency : 'Monthly';
      const safeBranch = branchId === 'all' ? 'all' : toSafeBranch(branchId);
      const safeAmount = Math.round(Number(amount));
      const planId = dbStore.generateId('fplan');
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `INSERT INTO fee_plans (
            plan_id, name, branch_id, class_level, frequency, amount, currency, description, active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          planId,
          name.trim().slice(0, 120),
          safeBranch,
          String(classLevel).slice(0, 40),
          safeFreq,
          safeAmount,
          String(currency || 'INR').slice(0, 8).toUpperCase(),
          String(description || '').slice(0, 300),
          active === false ? 0 : 1,
          now,
          now
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'FEE_PLAN_CREATED',
        targetPath: `feePlans/${planId}`,
        branchId: safeBranch,
        details: `${name.trim()} (${safeFreq}) - ${safeAmount}`,
      });
      const created = (await dbStore.listFeePlans('all', false)).find((p) => p.planId === planId);
      return jsonResponse({ created: true, plan: created }, 201);
    }

    const feePlanMatch = path.match(/^\/api\/fees\/plans\/([^/]+)$/);
    if (method === 'PATCH' && feePlanMatch) {
      const auth = await requireAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(feePlanMatch[1]);
      const existing = await dbStore.db.prepare('SELECT plan_id FROM fee_plans WHERE plan_id = ?').bind(id).first();
      if (!existing) return jsonResponse({ error: 'Fee plan not found.' }, 404);
      const { name, branchId, classLevel, frequency, amount, currency, description, active } = await readJsonBody<{
        name?: string;
        branchId?: string;
        classLevel?: string;
        frequency?: string;
        amount?: number;
        currency?: string;
        description?: string;
        active?: boolean;
      }>(req);
      const validFreq = new Set(['Monthly', 'Quarterly', 'Half-yearly', 'Annual', 'Custom']);
      const safeFreq = frequency && validFreq.has(frequency) ? frequency : null;
      const safeBranch = branchId ? (branchId === 'all' ? 'all' : toSafeBranch(branchId)) : null;

      await dbStore.db
        .prepare(
          `UPDATE fee_plans
           SET name = COALESCE(?, name),
               branch_id = COALESCE(?, branch_id),
               class_level = COALESCE(?, class_level),
               frequency = COALESCE(?, frequency),
               amount = COALESCE(?, amount),
               currency = COALESCE(?, currency),
               description = COALESCE(?, description),
               active = COALESCE(?, active),
               updated_at = ?
           WHERE plan_id = ?`
        )
        .bind(
          name ? name.trim().slice(0, 120) : null,
          safeBranch,
          classLevel ? classLevel.slice(0, 40) : null,
          safeFreq,
          amount !== undefined ? Math.max(0, Math.round(Number(amount))) : null,
          currency ? currency.slice(0, 8).toUpperCase() : null,
          description !== undefined ? String(description).slice(0, 300) : null,
          typeof active === 'boolean' ? (active ? 1 : 0) : null,
          dbStore.nowIso(),
          id
        )
        .run();
      const updated = (await dbStore.listFeePlans('all', false)).find((p) => p.planId === id);
      return jsonResponse({ updated: true, plan: updated });
    }

    if (method === 'DELETE' && feePlanMatch) {
      const auth = await requireAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(feePlanMatch[1]);
      const existing = await dbStore.db
        .prepare('SELECT plan_id, name FROM fee_plans WHERE plan_id = ?')
        .bind(id)
        .first<{ plan_id: string; name: string }>();
      if (!existing) return jsonResponse({ error: 'Fee plan not found.' }, 404);
      await dbStore.db.prepare('DELETE FROM fee_plans WHERE plan_id = ?').bind(id).run();
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'FEE_PLAN_DELETED',
        targetPath: `feePlans/${id}`,
        branchId: 'all',
        details: `Deleted fee plan ${existing.name}`,
      });
      return jsonResponse({ deleted: true, planId: id });
    }

    if (method === 'GET' && path === '/api/fees/ledger') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher') {
        return jsonResponse({ error: 'Faculty accounts are not permitted to access financial ledgers.' }, 403);
      }
      const dbStore = await requireDb();
      if (auth.ctx.role === 'student' || auth.ctx.role === 'international_student') {
        const stu = await dbStore.db
          .prepare('SELECT student_id FROM students WHERE uid = ? OR student_id = ? LIMIT 1')
          .bind(auth.ctx.uid, auth.ctx.uid)
          .first<{ student_id: string }>();
        const requestedStu = (url.searchParams.get('studentId') || '').trim();
        if (requestedStu && (!stu || requestedStu !== stu.student_id)) {
          return jsonResponse({ error: 'Students may only access their own financial ledger.' }, 403);
        }
        if (!stu) {
          return jsonResponse({
            entries: [],
            summary: { totalBase: 0, totalDiscount: 0, totalNet: 0, totalCollected: 0, totalDue: 0, overdueCount: 0, overdueAmount: 0 },
          });
        }
        return jsonResponse(await dbStore.listFeeLedger('all', stu.student_id));
      }

      const rawBranch = url.searchParams.get('branchId');
      const scope: ServerBranchScope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : rawBranch && rawBranch !== 'all'
          ? toSafeBranch(rawBranch)
          : 'all';
      const studentId = url.searchParams.get('studentId') || undefined;
      const statusFilter = url.searchParams.get('status') || undefined;
      return jsonResponse(await dbStore.listFeeLedger(scope, studentId, statusFilter));
    }

    if (method === 'POST' && path === '/api/fees/ledger') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        studentId,
        planId = null,
        billingLabel = 'Monthly Tuition Fee',
        baseAmount,
        discountAmount = 0,
        paidAmount = 0,
        dueDate = null,
        paymentMethod,
        receiptNo,
        referenceNo,
        idempotencyKey,
        notes,
      } = await readJsonBody<{
        studentId?: string;
        planId?: string | null;
        billingLabel?: string;
        baseAmount?: number;
        discountAmount?: number;
        paidAmount?: number;
        dueDate?: string | null;
        paymentMethod?: string;
        receiptNo?: string;
        referenceNo?: string;
        idempotencyKey?: string;
        notes?: string;
      }>(req);

      if (!studentId?.trim()) {
        return jsonResponse({ error: 'studentId is required.' }, 400);
      }
      const cleanDueDate = dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(dueDate).trim()) ? String(dueDate).trim() : null;
      if (dueDate && !cleanDueDate) {
        return jsonResponse({ error: 'dueDate must be formatted as YYYY-MM-DD.' }, 400);
      }

      if (idempotencyKey?.trim()) {
        const existingIdem = await dbStore.hasFeeTransactionIdempotencyKey(idempotencyKey.trim());
        if (existingIdem) {
          const entry = (await dbStore.listFeeLedger('all', existingIdem.transaction.studentId)).entries.find(
            (e) => e.ledgerId === existingIdem.transaction.ledgerId
          );
          return jsonResponse({
            created: false,
            deduplicated: true,
            entry,
            transaction: existingIdem.transaction,
            receipt: existingIdem.receipt,
            studentFees: await dbStore.recalculateStudentFees(existingIdem.transaction.studentId),
          });
        }
      }

      const stu = await dbStore.db
        .prepare('SELECT student_id, uid, branch_id, full_name FROM students WHERE student_id = ?')
        .bind(studentId.trim())
        .first<{ student_id: string; uid: string | null; branch_id: ServerBranchId; full_name: string }>();
      if (!stu) return jsonResponse({ error: 'Student not found.' }, 404);
      if (auth.ctx.role === 'branch_manager' && stu.branch_id !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Cross-branch fee recording denied.' }, 403);
      }

      let resolvedBase = baseAmount !== undefined ? Math.max(0, Math.round(Number(baseAmount))) : 0;
      let resolvedLabel = String(billingLabel || 'Tuition Fee').trim().slice(0, 120);
      if (planId) {
        const plan = await dbStore.db
          .prepare('SELECT amount, name FROM fee_plans WHERE plan_id = ?')
          .bind(planId)
          .first<{ amount: number; name: string }>();
        if (plan) {
          if (baseAmount === undefined) resolvedBase = Number(plan.amount || 0);
          if (!billingLabel) resolvedLabel = plan.name;
        }
      }
      if (resolvedBase <= 0) {
        return jsonResponse({ error: 'A positive baseAmount or valid fee plan is required.' }, 400);
      }

      const safeDiscount = Math.min(resolvedBase, Math.max(0, Math.round(Number(discountAmount) || 0)));
      const netAmount = Math.max(0, resolvedBase - safeDiscount);
      const safePaid = Math.min(netAmount, Math.max(0, Math.round(Number(paidAmount) || 0)));
      const dueAmount = Math.max(0, netAmount - safePaid);
      const status: 'Paid' | 'Partial' | 'Unpaid' = dueAmount === 0 ? 'Paid' : safePaid > 0 ? 'Partial' : 'Unpaid';
      const finalReceipt =
        safePaid > 0
          ? receiptNo?.trim() || `#ERI-${new Date().getFullYear()}-${randomHex(3).toUpperCase()}`
          : null;
      const now = dbStore.nowIso();
      const ledgerId = dbStore.generateId('fee');

      await dbStore.db
        .prepare(
          `INSERT INTO fee_ledger (
            ledger_id, student_id, student_uid, branch_id, plan_id, billing_label,
            base_amount, discount_amount, net_amount, paid_amount, due_amount, due_date, status,
            payment_method, receipt_no, verified_by_uid, paid_at, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          ledgerId,
          stu.student_id,
          stu.uid,
          stu.branch_id,
          planId || null,
          resolvedLabel,
          resolvedBase,
          safeDiscount,
          netAmount,
          safePaid,
          dueAmount,
          cleanDueDate,
          status,
          safePaid > 0 ? String(paymentMethod || 'Cash / Counter').slice(0, 60) : null,
          finalReceipt,
          auth.ctx.uid,
          safePaid > 0 ? now : null,
          notes ? String(notes).slice(0, 400) : null,
          now,
          now
        )
        .run();

      const txResult =
        safePaid > 0
          ? await dbStore.recordFeeTransactionAndReceipt({
              ledgerId,
              studentId: stu.student_id,
              studentUid: stu.uid,
              branchId: stu.branch_id,
              amount: safePaid,
              paymentMethod: String(paymentMethod || 'Cash / Counter').slice(0, 60),
              referenceNo: referenceNo || null,
              idempotencyKey: idempotencyKey || null,
              preferredReceiptNo: finalReceipt,
              recordedByUid: auth.ctx.uid,
              notes: notes || null,
              paidAt: now,
              billingLabel: resolvedLabel,
              totalNet: netAmount,
              balanceAfter: dueAmount,
            })
          : null;

      const studentFees = await dbStore.recalculateStudentFees(stu.student_id);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'FEE_LEDGER_CREATED',
        targetPath: `feeLedger/${ledgerId}`,
        branchId: stu.branch_id,
        details: `${stu.student_id}: net=${netAmount}, paid=${safePaid}, due=${dueAmount} (${status})`,
      });
      const entry = (await dbStore.listFeeLedger(stu.branch_id, stu.student_id)).entries.find((e) => e.ledgerId === ledgerId);
      return jsonResponse(
        {
          created: true,
          entry,
          studentFees,
          transaction: txResult?.transaction || null,
          receipt: txResult?.receipt || null,
        },
        201
      );
    }

    const feeLedgerMatch = path.match(/^\/api\/fees\/ledger\/([^/]+)$/);
    if (method === 'PATCH' && feeLedgerMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(feeLedgerMatch[1]);
      const existing = await dbStore.db
        .prepare('SELECT * FROM fee_ledger WHERE ledger_id = ?')
        .bind(id)
        .first<{
          ledger_id: string;
          student_id: string;
          student_uid: string | null;
          branch_id: ServerBranchId;
          base_amount: number;
          discount_amount: number;
          paid_amount: number;
          due_date: string | null;
          billing_label: string;
          payment_method: string | null;
          receipt_no: string | null;
          notes: string | null;
        }>();
      if (!existing) return jsonResponse({ error: 'Fee ledger entry not found.' }, 404);
      if (auth.ctx.role === 'branch_manager' && existing.branch_id !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Cross-branch fee modification denied.' }, 403);
      }

      const {
        addPaymentAmount,
        paidAmount,
        discountAmount,
        dueDate,
        paymentMethod,
        receiptNo,
        referenceNo,
        idempotencyKey,
        notes,
        billingLabel,
      } = await readJsonBody<{
        addPaymentAmount?: number;
        paidAmount?: number;
        discountAmount?: number;
        dueDate?: string | null;
        paymentMethod?: string;
        receiptNo?: string;
        referenceNo?: string;
        idempotencyKey?: string;
        notes?: string;
        billingLabel?: string;
      }>(req);

      if (idempotencyKey?.trim()) {
        const existingIdem = await dbStore.hasFeeTransactionIdempotencyKey(idempotencyKey.trim());
        if (existingIdem) {
          const entry = (await dbStore.listFeeLedger(existing.branch_id, existing.student_id)).entries.find(
            (e) => e.ledgerId === id
          );
          return jsonResponse({
            updated: false,
            deduplicated: true,
            entry,
            studentFees: await dbStore.recalculateStudentFees(existing.student_id),
            transaction: existingIdem.transaction,
            receipt: existingIdem.receipt,
          });
        }
      }

      const nextDueDate =
        dueDate === undefined
          ? existing.due_date || null
          : dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(dueDate).trim())
          ? String(dueDate).trim()
          : null;
      if (dueDate !== undefined && dueDate !== null && dueDate !== '' && !nextDueDate) {
        return jsonResponse({ error: 'dueDate must be formatted as YYYY-MM-DD.' }, 400);
      }

      const nextDiscount =
        discountAmount !== undefined
          ? Math.min(existing.base_amount, Math.max(0, Math.round(Number(discountAmount))))
          : existing.discount_amount;
      const netAmount = Math.max(0, existing.base_amount - nextDiscount);
      const rawPaid =
        addPaymentAmount !== undefined
          ? existing.paid_amount + Math.max(0, Math.round(Number(addPaymentAmount)))
          : paidAmount !== undefined
          ? Math.max(0, Math.round(Number(paidAmount)))
          : existing.paid_amount;
      const safePaid = Math.min(netAmount, rawPaid);
      const deltaPaid = Math.max(0, safePaid - existing.paid_amount);
      const dueAmount = Math.max(0, netAmount - safePaid);
      const status: 'Paid' | 'Partial' | 'Unpaid' = dueAmount === 0 ? 'Paid' : safePaid > 0 ? 'Partial' : 'Unpaid';
      const nextReceipt =
        deltaPaid > 0
          ? receiptNo?.trim() || `#ERI-${new Date().getFullYear()}-${randomHex(3).toUpperCase()}`
          : safePaid > 0
          ? receiptNo?.trim() || existing.receipt_no || `#ERI-${new Date().getFullYear()}-${randomHex(3).toUpperCase()}`
          : null;
      const resolvedMethod = paymentMethod
        ? paymentMethod.slice(0, 60)
        : existing.payment_method || (safePaid > 0 ? 'Cash / Counter' : null);
      const resolvedLabel = billingLabel ? billingLabel.trim().slice(0, 120) : existing.billing_label;
      const now = dbStore.nowIso();

      const txResult =
        deltaPaid > 0
          ? await dbStore.recordFeeTransactionAndReceipt({
              ledgerId: id,
              studentId: existing.student_id,
              studentUid: existing.student_uid,
              branchId: existing.branch_id,
              amount: deltaPaid,
              paymentMethod: resolvedMethod || 'Cash / Counter',
              referenceNo: referenceNo || null,
              idempotencyKey: idempotencyKey || null,
              preferredReceiptNo: nextReceipt,
              recordedByUid: auth.ctx.uid,
              notes: notes !== undefined ? (notes ? String(notes).slice(0, 400) : null) : existing.notes,
              paidAt: now,
              billingLabel: resolvedLabel,
              totalNet: netAmount,
              balanceAfter: dueAmount,
            })
          : null;
      const ledgerReceipt = txResult?.receipt?.receiptNo || nextReceipt;

      await dbStore.db
        .prepare(
          `UPDATE fee_ledger
           SET billing_label = ?,
               discount_amount = ?,
               net_amount = ?,
               paid_amount = ?,
               due_amount = ?,
               due_date = ?,
               status = ?,
               payment_method = ?,
               receipt_no = ?,
               verified_by_uid = ?,
               paid_at = COALESCE(?, paid_at),
               notes = ?,
               updated_at = ?
           WHERE ledger_id = ?`
        )
        .bind(
          resolvedLabel,
          nextDiscount,
          netAmount,
          safePaid,
          dueAmount,
          nextDueDate,
          status,
          resolvedMethod,
          ledgerReceipt,
          auth.ctx.uid,
          safePaid > 0 ? now : null,
          notes !== undefined ? (notes ? String(notes).slice(0, 400) : null) : existing.notes,
          now,
          id
        )
        .run();
      const studentFees = await dbStore.recalculateStudentFees(existing.student_id);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'FEE_LEDGER_PAYMENT_RECORDED',
        targetPath: `feeLedger/${id}`,
        branchId: existing.branch_id,
        details: `${existing.student_id}: paid=${safePaid}/${netAmount}, due=${dueAmount} (${status})`,
      });
      const entry = (await dbStore.listFeeLedger(existing.branch_id, existing.student_id)).entries.find((e) => e.ledgerId === id);
      return jsonResponse({
        updated: true,
        entry,
        studentFees,
        transaction: txResult?.transaction || null,
        receipt: txResult?.receipt || null,
      });
    }

    if (method === 'DELETE' && feeLedgerMatch) {
      const auth = await requireAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(feeLedgerMatch[1]);
      const existing = await dbStore.db
        .prepare('SELECT ledger_id, student_id, branch_id FROM fee_ledger WHERE ledger_id = ?')
        .bind(id)
        .first<{ ledger_id: string; student_id: string; branch_id: ServerBranchId }>();
      if (!existing) return jsonResponse({ error: 'Fee ledger entry not found.' }, 404);
      await dbStore.db.prepare('DELETE FROM fee_ledger WHERE ledger_id = ?').bind(id).run();
      const studentFees = await dbStore.recalculateStudentFees(existing.student_id);
      if (!studentFees) {
        await dbStore.db
          .prepare("UPDATE students SET fee_amount = 0, fee_paid = 0, fee_due = 0, fee_status = 'Unpaid', updated_at = ? WHERE student_id = ?")
          .bind(dbStore.nowIso(), existing.student_id)
          .run();
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'FEE_LEDGER_DELETED',
        targetPath: `feeLedger/${id}`,
        branchId: existing.branch_id,
        details: `Removed fee ledger entry ${id} for ${existing.student_id}`,
      });
      return jsonResponse({
        deleted: true,
        ledgerId: id,
        studentFees: studentFees || { feeAmount: 0, feePaid: 0, feeDue: 0, feeStatus: 'Unpaid' },
      });
    }

    if (method === 'GET' && path === '/api/fees/transactions') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher') {
        return jsonResponse({ error: 'Faculty accounts are not permitted to access financial transactions.' }, 403);
      }
      const dbStore = await requireDb();
      const from = (url.searchParams.get('from') || '').trim() || undefined;
      const to = (url.searchParams.get('to') || '').trim() || undefined;
      if (auth.ctx.role === 'student' || auth.ctx.role === 'international_student') {
        const stu = await dbStore.db
          .prepare('SELECT student_id FROM students WHERE uid = ? OR student_id = ? LIMIT 1')
          .bind(auth.ctx.uid, auth.ctx.uid)
          .first<{ student_id: string }>();
        const requestedStu = (url.searchParams.get('studentId') || '').trim();
        if (requestedStu && (!stu || requestedStu !== stu.student_id)) {
          return jsonResponse({ error: 'Students may only access their own fee transactions.' }, 403);
        }
        if (!stu) {
          return jsonResponse({ transactions: [], totalAmount: 0 });
        }
        return jsonResponse(await dbStore.listFeeTransactions({ branchScope: 'all', studentId: stu.student_id, from, to }));
      }
      const requestedBranch = (url.searchParams.get('branchId') || '').trim();
      if (
        auth.ctx.role === 'branch_manager' &&
        requestedBranch &&
        requestedBranch !== 'all' &&
        requestedBranch !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Branch Manager financial access is restricted to your assigned branch.' }, 403);
      }
      const scope: ServerBranchScope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : requestedBranch && requestedBranch !== 'all'
          ? toSafeBranch(requestedBranch)
          : 'all';
      const studentId = (url.searchParams.get('studentId') || '').trim() || undefined;
      return jsonResponse(await dbStore.listFeeTransactions({ branchScope: scope, studentId, from, to }));
    }

    const feeReceiptMatch = path.match(/^\/api\/fees\/receipts\/([^/]+)$/);
    if (method === 'GET' && feeReceiptMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher') {
        return jsonResponse({ error: 'Faculty accounts are not permitted to access fee receipts.' }, 403);
      }
      const dbStore = await requireDb();
      const receiptNo = decodeURIComponent(feeReceiptMatch[1] || '').trim();
      const receipt = await dbStore.getFeeReceipt(receiptNo);
      if (!receipt) {
        return jsonResponse({ error: 'Receipt not found.' }, 404);
      }
      if (auth.ctx.role === 'student' || auth.ctx.role === 'international_student') {
        const stu = await dbStore.db
          .prepare('SELECT student_id FROM students WHERE uid = ? OR student_id = ? LIMIT 1')
          .bind(auth.ctx.uid, auth.ctx.uid)
          .first<{ student_id: string }>();
        const isOwner = Boolean(
          (stu && receipt.studentId === stu.student_id) ||
            (receipt.studentUid && receipt.studentUid === auth.ctx.uid)
        );
        if (!isOwner) {
          return jsonResponse({ error: 'Students may only view their own fee receipts.' }, 403);
        }
      } else if (auth.ctx.role === 'branch_manager' && receipt.branchId !== auth.ctx.branchId) {
        return jsonResponse({ error: 'Receipt belongs to another branch.' }, 403);
      }
      return jsonResponse({
        receipt,
        institute: {
          name: 'Education Revolution Institute',
          tagline: 'Shape Your Future Today',
          email: 'educationrevolution90@gmail.com',
          phone: '+91 7319785754',
        },
      });
    }

    if (method === 'GET' && path === '/api/fees/report') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const requestedBranch = (url.searchParams.get('branchId') || '').trim();
      if (
        auth.ctx.role === 'branch_manager' &&
        requestedBranch &&
        requestedBranch !== 'all' &&
        requestedBranch !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Branch Manager financial reports are restricted to your assigned branch.' }, 403);
      }
      const scope: ServerBranchScope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : requestedBranch && requestedBranch !== 'all'
          ? toSafeBranch(requestedBranch)
          : 'all';
      const from = (url.searchParams.get('from') || '').trim() || undefined;
      const to = (url.searchParams.get('to') || '').trim() || undefined;
      return jsonResponse(await dbStore.getFeeReport({ branchScope: scope, from, to }));
    }

    if (method === 'GET' && path === '/api/admin/audit-logs') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      return jsonResponse({ logs: await dbStore.listAuditLogs(scope) });
    }

    // ADMIN-ASSISTED PASSWORD RESET APPROVAL & TEACHER ONBOARDING (ZERO PASSWORD VISIBILITY)
    if (method === 'GET' && path === '/api/admin/password-resets') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      return jsonResponse({ requests: await dbStore.listPasswordResetRequests(scope) });
    }

    const pwrActionMatch = path.match(/^\/api\/admin\/password-resets\/([^/]+)\/(approve|reject)$/);
    if (method === 'POST' && pwrActionMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const requestId = decodeURIComponent(pwrActionMatch[1]);
      const action = pwrActionMatch[2];
      const resetReq = await dbStore.getPasswordResetRequest(requestId);
      if (!resetReq) {
        return jsonResponse({ error: 'Password reset request not found.' }, 404);
      }
      const targetAcc = await dbStore.getAccountByUid(resetReq.target_uid);
      const scope = auth.ctx.role === 'branch_manager' ? auth.ctx.branchId : auth.ctx.branchScope;

      if (action === 'reject') {
        if (targetAcc && scope !== 'all' && scope !== 'none' && targetAcc.branch_id !== scope) {
          return jsonResponse({ error: 'Cross-branch password reset access denied.' }, 403);
        }
        const body = await readJsonBody<{ reason?: string }>(req).catch(() => ({} as { reason?: string }));
        const reason = String(body.reason || 'Identity verification unsuccessful').slice(0, 300);
        await dbStore.rejectPasswordResetRequest(requestId, auth.ctx.uid, reason);
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'PASSWORD_RESET_REJECTED',
          targetPath: `passwordResetRequests/${requestId}`,
          branchId: targetAcc?.branch_id || 'all',
          details: reason,
        });
        return jsonResponse({ rejected: true, requestId });
      }

      if (
        !targetAcc ||
        isAnyAdminRole(targetAcc.role) ||
        (targetAcc.role === 'teacher' && auth.ctx.role !== 'super_admin') ||
        (auth.ctx.role === 'branch_manager' && targetAcc.role === 'branch_manager')
      ) {
        return jsonResponse(
          {
            error:
              targetAcc?.role === 'teacher'
                ? 'Only the Super Admin can issue password reset links for teacher accounts.'
                : 'Target account cannot be reset via branch recovery portal.',
          },
          403
        );
      }
      if (scope !== 'all' && scope !== 'none' && targetAcc.branch_id !== scope) {
        return jsonResponse({ error: 'Cross-branch password reset approval denied.' }, 403);
      }
      if (resetReq.status === 'completed' || resetReq.status === 'rejected') {
        return jsonResponse({ error: `Request is already ${resetReq.status}.` }, 409);
      }

      const rawToken = generateResetToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = Date.now() + 30 * 60 * 1000;
      await dbStore.approvePasswordResetRequest(requestId, auth.ctx.uid, tokenHash, expiresAt);

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'PASSWORD_RESET_APPROVED',
        targetPath: `passwordResetRequests/${requestId}`,
        branchId: targetAcc.branch_id,
        details: `Issued single-use 30-min recovery link for ${targetAcc.uid}.`,
      });

      return jsonResponse(
        {
          approved: true,
          requestId,
          resetToken: rawToken,
          resetPath: `/#/login?resetToken=${encodeURIComponent(rawToken)}`,
          expiresAt,
        },
        200,
        {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          Pragma: 'no-cache',
          'Referrer-Policy': 'no-referrer',
        }
      );
    }

    if (method === 'GET' && path === '/api/admin/teachers') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope =
        auth.ctx.role === 'branch_manager'
          ? auth.ctx.branchId
          : auth.ctx.branchScope === 'none'
          ? 'all'
          : auth.ctx.branchScope;
      const isSuper = isSuperAdminRole(auth.ctx.role);
      const includeArchivedParam = url.searchParams.get('includeArchived');
      const includeArchived = isSuper ? includeArchivedParam !== 'false' : false;
      const rows = await dbStore.listTeachers(scope, { includeArchived });
      const sessionCounts = isSuper ? await dbStore.countActiveSessionsByUid(rows.map((r) => r.uid)) : {};
      return jsonResponse({
        teachers: rows.map((row) =>
          sanitizeStaffAccountForAdmin(row, isSuper ? (sessionCounts[row.uid] || 0) : undefined)
        ),
        permissionCatalog: TEACHER_PERMISSION_CATALOG,
      });
    }

    const teacherDetailMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)$/);
    if (method === 'GET' && teacherDetailMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherDetailMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      const activity = await dbStore.getTeacherActivitySummary(uid);
      return jsonResponse({
        teacher: sanitizeStaffAccountForAdmin(existing, activity.activeSessions),
        activity,
        permissionCatalog: TEACHER_PERMISSION_CATALOG,
      });
    }

    if (method === 'POST' && path === '/api/admin/teachers') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (
        'password' in body ||
        'initialPassword' in body ||
        'temporaryPassword' in body ||
        'issueTemporaryPassword' in body
      ) {
        return jsonResponse(
          {
            error:
              'Administrators cannot view, choose, or assign passwords for teachers. The teacher sets their own private password during First-Time Account Activation via Gmail OTP.',
          },
          400
        );
      }
      if ('role' in body && String(body.role || '').trim().toLowerCase() !== 'teacher') {
        return jsonResponse({ error: 'Teacher creation endpoint can only create teacher accounts.' }, 403);
      }

      const fullName = String(body.fullName || '').trim();
      const emailRaw = body.email ? String(body.email).trim().toLowerCase() : '';
      const phoneRaw = body.phoneNumber ? String(body.phoneNumber).trim() : '';
      const countryCode = String(body.countryCode || '+91');
      const subject = String(body.subject || 'Biology / Science').trim().slice(0, 100);
      const qualification = body.qualification ? String(body.qualification).trim().slice(0, 120) : null;
      const joiningDate = body.joiningDate ? String(body.joiningDate).trim().slice(0, 32) : null;
      const salary =
        body.salary !== undefined && body.salary !== null && String(body.salary).trim() !== ''
          ? Math.max(0, Math.round(Number(body.salary) || 0))
          : null;
      const assignedClasses = Array.isArray(body.assignedClasses)
        ? body.assignedClasses.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
        : [];
      const assignedBatches = Array.isArray(body.assignedBatches)
        ? body.assignedBatches.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
        : [];
      const branchId = toSafeBranch(body.branchId ? String(body.branchId) : auth.ctx.branchId);
      const branchScopeRaw = body.branchScope ? String(body.branchScope) : branchId;
      const requestedScope: ServerBranchScope = branchScopeRaw === 'all' ? 'all' : branchId;

      if (!fullName) {
        return jsonResponse({ error: 'Faculty full name is required.' }, 400);
      }
      if (!phoneRaw || !emailRaw) {
        return jsonResponse(
          {
            error:
              'Faculty mobile number and valid email address are required for First-Time Account Activation via Gmail OTP.',
          },
          400
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        return jsonResponse({ error: 'Enter a valid faculty email address.' }, 400);
      }

      const norm = normalizePhoneNumber(countryCode, phoneRaw);
      const normalizedPhone = { e164: norm.e164, countryCode: norm.countryCode };

      if (await dbStore.getAccountByEmail(emailRaw)) {
        return jsonResponse({ error: 'An account with this email address already exists.' }, 409);
      }
      if (await dbStore.getAccountByPhone(normalizedPhone.e164)) {
        return jsonResponse({ error: 'An account with this mobile number already exists.' }, 409);
      }

      const finalPerms = sanitizeTeacherPermissions(body.permissions, { fallbackToDefaults: true });

      const uid = dbStore.generateId('tch_u');
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, subject,
            qualification, joining_date, salary, assigned_classes_json, assigned_batches_json,
            registration_method, phone_verified, email_verified, admission_status, account_status,
            activation_status, activated_at, token_version, must_change_password, created_at, updated_at
          ) VALUES (?, NULL, ?, ?, ?, ?, NULL, 'teacher', ?, ?, ?, 'cbse', ?, ?, ?, ?, ?, ?, 'admin_preregistered_teacher', 0, 0, 'Admitted', 'active', 'pending_activation', NULL, 1, 0, ?, ?)`
        )
        .bind(
          uid,
          fullName.slice(0, 120),
          normalizedPhone.e164,
          normalizedPhone.countryCode,
          emailRaw,
          JSON.stringify(finalPerms),
          branchId,
          requestedScope,
          subject,
          qualification,
          joiningDate,
          salary,
          JSON.stringify(assignedClasses),
          JSON.stringify(assignedBatches),
          now,
          now
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'TEACHER_PREREGISTERED',
        targetPath: `teachers/${uid}`,
        branchId,
        details: `Pre-registered teacher ${fullName.slice(0, 80)} (pending_activation via Email OTP).`,
      });

      const createdAcc = (await dbStore.getAccountByUid(uid))!;
      return jsonResponse(
        {
          created: true,
          teacher: sanitizeStaffAccountForAdmin(createdAcc, 0),
          activationStatus: 'pending_activation',
        },
        201
      );
    }

    const teacherPatchMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)$/);
    if (method === 'PATCH' && teacherPatchMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherPatchMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }

      const body = await readJsonBody<Record<string, unknown>>(req);
      if ('role' in body && String(body.role || '').trim().toLowerCase() !== 'teacher') {
        return jsonResponse({ error: 'Teacher role cannot be escalated or changed through this endpoint.' }, 403);
      }
      if ('password' in body || 'passwordHash' in body || 'temporaryPassword' in body) {
        return jsonResponse(
          { error: 'Administrators cannot directly set teacher passwords. Use the secure password reset link flow.' },
          400
        );
      }

      const {
        fullName,
        branchId,
        branchScope,
        subject,
        qualification,
        joiningDate,
        salary,
        assignedClasses,
        assignedBatches,
        permissions,
        accountStatus,
        statusReason,
      } = body as {
        fullName?: string;
        branchId?: string;
        branchScope?: ServerBranchScope;
        subject?: string;
        qualification?: string;
        joiningDate?: string;
        salary?: number | null;
        assignedClasses?: string[];
        assignedBatches?: string[];
        permissions?: string[];
        accountStatus?: 'active' | 'suspended' | 'deactivated' | 'archived';
        statusReason?: string;
      };

      const nextBranch = branchId ? toSafeBranch(branchId) : existing.branch_id;
      const nextScope: ServerBranchScope =
        branchScope === 'all'
          ? 'all'
          : branchScope
          ? toSafeBranch(branchScope)
          : existing.branch_scope;
      const validStatuses = new Set(['active', 'suspended', 'deactivated', 'archived']);
      const nextStatus =
        typeof accountStatus === 'string' && validStatuses.has(accountStatus)
          ? (accountStatus as AuthAccountRow['account_status'])
          : existing.account_status;
      const nextPermsJson = Array.isArray(permissions)
        ? JSON.stringify(sanitizeTeacherPermissions(permissions))
        : existing.permissions_json || JSON.stringify(sanitizeTeacherPermissions([], { fallbackToDefaults: true }));
      const nextClassesJson = Array.isArray(assignedClasses)
        ? JSON.stringify(assignedClasses.map((x) => String(x).trim()).filter(Boolean).slice(0, 20))
        : null;
      const nextBatchesJson = Array.isArray(assignedBatches)
        ? JSON.stringify(assignedBatches.map((x) => String(x).trim()).filter(Boolean).slice(0, 20))
        : null;
      const hasSalaryUpdate = salary !== undefined;
      const nextSalary =
        salary === null ? null : typeof salary === 'number' || typeof salary === 'string' ? Math.max(0, Math.round(Number(salary) || 0)) : null;
      const statusChanged = nextStatus !== existing.account_status;
      const bump = isBlockedAccountStatus(nextStatus) ? 1 : 0;
      const now = dbStore.nowIso();
      const cleanReason = typeof statusReason === 'string' ? statusReason.trim().slice(0, 240) : null;
      const nextArchivedAt =
        nextStatus === 'archived'
          ? existing.archived_at || now
          : nextStatus === 'active'
          ? null
          : existing.archived_at || null;
      const nextDeactivatedAt =
        nextStatus === 'deactivated'
          ? existing.deactivated_at || now
          : nextStatus === 'active'
          ? null
          : existing.deactivated_at || null;

      await dbStore.db
        .prepare(
          `UPDATE auth_accounts
           SET full_name = COALESCE(?, full_name),
               branch_id = ?, branch_scope = ?, subject = COALESCE(?, subject),
               qualification = COALESCE(?, qualification),
               joining_date = COALESCE(?, joining_date),
               salary = CASE WHEN ? THEN ? ELSE salary END,
               assigned_classes_json = COALESCE(?, assigned_classes_json),
               assigned_batches_json = COALESCE(?, assigned_batches_json),
               permissions_json = ?,
               account_status = ?,
               archived_at = ?,
               deactivated_at = ?,
               status_reason = COALESCE(?, status_reason),
               status_updated_by_uid = CASE WHEN ? THEN ? ELSE status_updated_by_uid END,
               token_version = token_version + ?, updated_at = ?
           WHERE uid = ?`
        )
        .bind(
          fullName ? fullName.trim().slice(0, 120) : null,
          nextBranch,
          nextScope,
          subject ? subject.slice(0, 100) : null,
          qualification ? qualification.slice(0, 120) : null,
          joiningDate ? joiningDate.slice(0, 32) : null,
          hasSalaryUpdate ? 1 : 0,
          nextSalary,
          nextClassesJson,
          nextBatchesJson,
          nextPermsJson,
          nextStatus,
          nextArchivedAt,
          nextDeactivatedAt,
          cleanReason,
          statusChanged ? 1 : 0,
          auth.ctx.uid,
          bump,
          now,
          uid
        )
        .run();
      if (bump > 0) {
        await dbStore.revokeAllUserSessions(uid, {
          revokedByUid: auth.ctx.uid,
          reason: `teacher_${nextStatus}`,
        });
      }

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action:
          nextStatus === 'suspended'
            ? 'TEACHER_SUSPENDED'
            : nextStatus === 'deactivated'
            ? 'TEACHER_DEACTIVATED'
            : nextStatus === 'archived'
            ? 'TEACHER_ARCHIVED'
            : 'TEACHER_UPDATED',
        targetPath: `teachers/${uid}`,
        branchId: nextBranch,
        details: `Updated teacher profile/assignments/permissions (${nextStatus})${cleanReason ? `: ${cleanReason}` : ''}.`,
      });

      const updated = (await dbStore.getAccountByUid(uid))!;
      const activeSessions = (await dbStore.countActiveSessionsByUid([uid]))[uid] || 0;
      return jsonResponse({
        updated: true,
        teacher: sanitizeStaffAccountForAdmin(updated, activeSessions),
      });
    }

    const teacherStatusMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)\/status$/);
    if (method === 'POST' && teacherStatusMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherStatusMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      const { action, reason } = await readJsonBody<{ action?: string; reason?: string }>(req);
      const transition = resolveTeacherLifecycleAction(action);
      if (!transition) {
        return jsonResponse(
          { error: 'Invalid lifecycle action. Allowed actions: activate, suspend, reactivate, deactivate, archive.' },
          400
        );
      }
      const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 240) : null;
      const now = dbStore.nowIso();
      const nextArchivedAt = transition.clearArchivedAt
        ? null
        : transition.setArchivedAt
        ? existing.archived_at || now
        : existing.archived_at || null;
      const nextDeactivatedAt = transition.clearArchivedAt
        ? null
        : transition.setDeactivatedAt
        ? existing.deactivated_at || now
        : existing.deactivated_at || null;
      const bump = transition.revokeSessions ? 1 : 0;

      await dbStore.db
        .prepare(
          `UPDATE auth_accounts
           SET account_status = ?,
               archived_at = ?,
               deactivated_at = ?,
               status_reason = ?,
               status_updated_by_uid = ?,
               token_version = token_version + ?,
               updated_at = ?
           WHERE uid = ?`
        )
        .bind(
          transition.nextStatus,
          nextArchivedAt,
          nextDeactivatedAt,
          cleanReason,
          auth.ctx.uid,
          bump,
          now,
          uid
        )
        .run();

      let sessionsRevoked = 0;
      if (transition.revokeSessions) {
        sessionsRevoked = await dbStore.revokeAllUserSessions(uid, {
          revokedByUid: auth.ctx.uid,
          reason: transition.auditAction.toLowerCase(),
        });
      }

      await dbStore.recordLoginHistory({
        uid,
        identifierMasked: existing.email || existing.phone_e164 || uid,
        role: 'teacher',
        eventType: transition.auditAction.toLowerCase(),
        method: 'super_admin_lifecycle',
        success: true,
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
        details: `${transition.auditAction}${cleanReason ? `: ${cleanReason}` : ''}${sessionsRevoked > 0 ? ` (${sessionsRevoked} session(s) revoked)` : ''}`,
      });

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: transition.auditAction,
        targetPath: `teachers/${uid}`,
        branchId: existing.branch_id,
        details: `Status changed ${existing.account_status} -> ${transition.nextStatus}${cleanReason ? ` | Reason: ${cleanReason}` : ''} | Historical records preserved.`,
      });

      const updated = (await dbStore.getAccountByUid(uid))!;
      const activeSessions = (await dbStore.countActiveSessionsByUid([uid]))[uid] || 0;
      return jsonResponse({
        updated: true,
        action: String(action).toLowerCase(),
        status: updated.account_status,
        sessionsRevoked,
        historyPreserved: true,
        teacher: sanitizeStaffAccountForAdmin(updated, activeSessions),
      });
    }

    const teacherResetMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)\/reset-password$/);
    if (method === 'POST' && teacherResetMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherResetMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      if (isBlockedAccountStatus(existing.account_status)) {
        return jsonResponse(
          { error: `Cannot issue a password reset link while teacher account is ${existing.account_status}. Reactivate the account first.` },
          409
        );
      }
      const body = await readJsonBody<Record<string, unknown>>(req);
      if ('password' in body || 'newPassword' in body || 'temporaryPassword' in body) {
        return jsonResponse(
          { error: 'Administrators cannot choose or set teacher passwords directly. Issue a single-use reset link instead.' },
          400
        );
      }

      const ttlMs = 30 * 60 * 1000;
      const expiresAt = Date.now() + ttlMs;
      const rawToken = generateResetToken();
      const tokenHash = await sha256Hex(rawToken);
      const note =
        typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 200)
          : 'Issued by Super Admin';

      const resetReq = await dbStore.createPasswordResetRequest({
        targetUid: existing.uid,
        requestedRole: 'teacher',
        identifierSubmitted: existing.email || existing.phone_e164 || existing.uid,
        verificationNote: note,
        status: 'token_issued',
        tokenHash,
        tokenExpiresAt: expiresAt,
        approvedByUid: auth.ctx.uid,
      });

      const resetPath = `/#/login?resetToken=${encodeURIComponent(rawToken)}`;
      let emailStatus: 'sent' | 'failed' | 'not_configured' | 'skipped_no_email' = 'skipped_no_email';
      let emailError: string | undefined;
      if (existing.email) {
        const appUrl = (env.APP_URL || '').replace(/\/$/, '');
        const fullLink = appUrl ? `${appUrl}${resetPath}` : resetPath;
        const safeName = escapeHtmlText(existing.full_name || 'Teacher');
        const safePath = escapeHtmlText(fullLink);
        try {
          const emailRes = await sendResendEmail(env, {
            to: [existing.email],
            subject: 'ERI Teacher Account — Secure Password Reset Link',
            text: `Hello ${existing.full_name},\n\nThe Super Admin issued a single-use password reset link for your Education Revolution Institute (ERI) Teacher account.\n\nLink: ${fullLink}\nThis link expires in 30 minutes and can be used only once.\n\nIf you did not request this, contact institute administration immediately.`,
            html: `<p>Hello <strong>${safeName}</strong>,</p><p>The Super Admin issued a single-use password reset link for your Education Revolution Institute (ERI) Teacher account.</p><p>This link expires in <strong>30 minutes</strong> and can only be used once.</p><p>Reset link: <code>${safePath}</code></p>`,
          });
          emailStatus = emailRes.status;
          if (emailRes.status === 'failed' && emailRes.error) {
            emailError = emailRes.error.slice(0, 200);
          }
        } catch (err) {
          emailStatus = 'failed';
          emailError = (err instanceof Error ? err.message : 'Email delivery error').slice(0, 200);
        }
      }
      const emailSent = emailStatus === 'sent';

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'TEACHER_PASSWORD_RESET_ISSUED',
        targetPath: `teachers/${uid}`,
        branchId: existing.branch_id,
        details: `Issued single-use 30m password reset request ${resetReq.request_id} (emailSent=${emailSent}, emailStatus=${emailStatus}).`,
      });

      return jsonResponse(
        {
          issued: true,
          requestId: resetReq.request_id,
          teacherUid: existing.uid,
          resetToken: rawToken,
          resetPath,
          expiresAt,
          emailSent,
          emailStatus,
          ...(emailError ? { emailError } : {}),
        },
        201,
        {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          Pragma: 'no-cache',
          'Referrer-Policy': 'no-referrer',
        }
      );
    }

    const teacherSessionsMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)\/sessions$/);
    if (method === 'GET' && teacherSessionsMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherSessionsMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      const includeRevoked = (url.searchParams.get('includeRevoked') || 'true') !== 'false';
      const sessions = await dbStore.listAdminSessions({
        uid,
        includeRevoked,
      });
      return jsonResponse({
        uid,
        sessions,
        total: sessions.length,
      });
    }

    const teacherRevokeAllMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)\/sessions\/revoke-all$/);
    if (method === 'POST' && teacherRevokeAllMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherRevokeAllMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      const now = dbStore.nowIso();
      await dbStore.db
        .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
        .bind(now, uid)
        .run();
      const revokedCount = await dbStore.revokeAllUserSessions(uid, {
        revokedByUid: auth.ctx.uid,
        reason: 'super_admin_teacher_revoke_all',
      });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'TEACHER_ALL_SESSIONS_REVOKED',
        targetPath: `teachers/${uid}/sessions`,
        branchId: existing.branch_id,
        details: `Revoked ${revokedCount} active session(s) for teacher ${uid}.`,
      });
      return jsonResponse({
        revoked: true,
        revokedCount,
        uid,
      });
    }

    const teacherRevokeOneMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)\/sessions\/([^/]+)\/revoke$/);
    if (method === 'POST' && teacherRevokeOneMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherRevokeOneMatch[1]);
      const sessionId = decodeURIComponent(teacherRevokeOneMatch[2]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      const targetSession = await dbStore.getUserSessionById(sessionId);
      if (!targetSession || targetSession.uid !== uid) {
        return jsonResponse({ error: 'Session not found for this teacher account.' }, 404);
      }
      const revoked = await dbStore.revokeUserSessionById(sessionId, {
        uid,
        revokedByUid: auth.ctx.uid,
        reason: 'super_admin_teacher_session_revoke',
      });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'TEACHER_SESSION_REVOKED',
        targetPath: `teachers/${uid}/sessions/${sessionId}`,
        branchId: existing.branch_id,
        details: `Revoked session ${sessionId} for teacher ${uid}.`,
      });
      return jsonResponse({
        revoked: Boolean(revoked),
        sessionId,
        uid,
      });
    }

    const teacherHistoryMatch = path.match(/^\/api\/admin\/teachers\/([^/]+)\/login-history$/);
    if (method === 'GET' && teacherHistoryMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(teacherHistoryMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (!existing || existing.role !== 'teacher') {
        return jsonResponse({ error: 'Teacher account not found.' }, 404);
      }
      const limit = Number(url.searchParams.get('limit') || 100);
      const successParam = url.searchParams.get('success') || 'all';
      const success = successParam === 'true' || successParam === 'false' ? successParam : 'all';
      const history = await dbStore.listLoginHistory({ limit, uid, role: 'teacher', success });
      return jsonResponse({
        uid,
        history,
        total: history.length,
      });
    }

    if (method === 'GET' && path === '/api/teacher/students') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'view_assigned_students')) {
        return jsonResponse({ error: 'Your account lacks view_assigned_students permission.' }, 403);
      }
      const dbStore = await requireDb();
      const { students: rows, batches: scopedBatches } = await dbStore.listTeacherScopedStudents(
        auth.ctx.uid,
        auth.ctx.branchId,
        auth.ctx.role,
        auth.ctx.branchScope
      );
      return jsonResponse({
        students: rows.map((r) => ({
          studentId: r.student_id,
          uid: r.uid || null,
          fullName: r.full_name,
          classId: r.class_id,
          subject: r.subject,
          branchId: r.branch_id,
          batchId: r.batch_id,
          academicSession: r.academic_session,
          curriculum: r.curriculum,
          admissionStatus: r.admission_status,
          accountStatus: r.account_status,
        })),
        assignedBatches: scopedBatches,
      });
    }

    // =========================================================================
    // PHASE 1: FEATURE FLAGS, VISIBILITY RULES, STAFF & SAFE DATABASE BACKUP
    // =========================================================================

    if (method === 'GET' && path === '/api/feature-flags') {
      const dbStore = await requireDb();
      return jsonResponse({ flags: await dbStore.listFeatureFlags() });
    }

    if (method === 'PUT' && path === '/api/admin/feature-flags') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<{
        featureKey?: string;
        label?: string;
        mode?: 'free' | 'paid' | 'locked';
        enabled?: boolean;
        visibilityRules?: { classes?: string[]; boards?: string[]; branches?: string[]; batches?: string[] };
        flags?: Array<{
          featureKey: string;
          label?: string;
          mode: 'free' | 'paid' | 'locked';
          enabled: boolean;
          visibilityRules?: { classes?: string[]; boards?: string[]; branches?: string[]; batches?: string[] };
        }>;
      }>(req);
      const items = Array.isArray(body.flags)
        ? body.flags
        : body.featureKey
        ? [
            {
              featureKey: body.featureKey,
              label: body.label,
              mode: body.mode || 'free',
              enabled: body.enabled !== false,
              visibilityRules: body.visibilityRules,
            },
          ]
        : [];
      if (items.length === 0) {
        return jsonResponse({ error: 'Provide featureKey or flags array.' }, 400);
      }
      let updatedFlags = await dbStore.listFeatureFlags();
      for (const item of items) {
        const mode = item.mode === 'paid' || item.mode === 'locked' ? item.mode : 'free';
        updatedFlags = await dbStore.upsertFeatureFlag({
          featureKey: String(item.featureKey).slice(0, 64),
          label: item.label ? String(item.label).slice(0, 120) : undefined,
          mode,
          enabled: Boolean(item.enabled),
          visibilityRules: item.visibilityRules,
          updatedBy: auth.ctx.uid,
        });
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'FEATURE_FLAGS_UPDATED',
        targetPath: 'feature_flags',
        branchId: 'all',
        details: `Updated ${items.map((i) => i.featureKey).join(', ')}`,
      });
      return jsonResponse({ updated: true, flags: updatedFlags });
    }

    if (method === 'GET' && path === '/api/admin/staff') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const scope = auth.ctx.branchScope === 'none' ? 'all' : auth.ctx.branchScope;
      const rows = await dbStore.listStaff(scope);
      return jsonResponse({
        staff: rows.map((row) => sanitizeStaffAccountForAdmin(row)),
      });
    }

    if (method === 'POST' && path === '/api/admin/staff') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (
        'password' in body ||
        'initialPassword' in body ||
        'temporaryPassword' in body ||
        'issueTemporaryPassword' in body
      ) {
        return jsonResponse(
          {
            error:
              'Administrators cannot choose, generate, or assign passwords for staff. Staff members create their own private password during First-Time Account Activation via Gmail OTP.',
          },
          400
        );
      }
      const roleRaw = String(body.role || 'branch_manager').trim();
      if (roleRaw === 'super_admin') {
        return jsonResponse(
          {
            error:
              'Public or delegated Super Admin creation is prohibited. Only one protected Super Admin identity is permitted.',
          },
          403
        );
      }
      const targetRole: ServerRole =
        roleRaw === 'admin' ? 'admin' : roleRaw === 'teacher' ? 'teacher' : 'branch_manager';
      const fullName = String(body.fullName || '').trim();
      const emailRaw = body.email ? String(body.email).trim().toLowerCase() : '';
      const phoneRaw = body.phoneNumber ? String(body.phoneNumber).trim() : '';
      const countryCode = String(body.countryCode || '+91');
      const subject = String(
        body.subject ||
          (targetRole === 'admin'
            ? 'Delegated Institute Admin'
            : targetRole === 'branch_manager'
            ? 'Branch Administration'
            : 'Science')
      ).slice(0, 100);
      const qualification = body.qualification ? String(body.qualification).trim().slice(0, 120) : null;
      const joiningDate = body.joiningDate ? String(body.joiningDate).trim().slice(0, 32) : null;
      const salary =
        body.salary !== undefined && body.salary !== null && String(body.salary).trim() !== ''
          ? Math.max(0, Math.round(Number(body.salary) || 0))
          : null;
      const assignedClasses = Array.isArray(body.assignedClasses)
        ? body.assignedClasses.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
        : [];
      const assignedBatches = Array.isArray(body.assignedBatches)
        ? body.assignedBatches.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
        : [];
      const branchId = toSafeBranch(body.branchId ? String(body.branchId) : 'sobhan');
      const effectiveScope: ServerBranchScope =
        targetRole === 'admin' && body.branchScope === 'all' ? 'all' : branchId;

      if (!fullName) {
        return jsonResponse({ error: 'Staff full name is required.' }, 400);
      }
      if (!phoneRaw || !emailRaw) {
        return jsonResponse(
          {
            error:
              'Staff mobile number and valid email address are required so they can activate their account via Gmail OTP and sign in with mobile + password.',
          },
          400
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        return jsonResponse({ error: 'Enter a valid email address.' }, 400);
      }

      const norm = normalizePhoneNumber(countryCode, phoneRaw);
      const normalizedPhone = { e164: norm.e164, countryCode: norm.countryCode };

      if (await dbStore.getAccountByEmail(emailRaw)) {
        return jsonResponse({ error: 'An account with this email already exists.' }, 409);
      }
      if (await dbStore.getAccountByPhone(normalizedPhone.e164)) {
        return jsonResponse({ error: 'An account with this mobile number already exists.' }, 409);
      }

      const defaultPerms = getDefaultPermissionsForRole(targetRole);
      const allowedSet = new Set(defaultPerms);
      const customPerms = Array.isArray(body.permissions)
        ? body.permissions.map((p) => String(p).trim()).filter((p) => allowedSet.has(p))
        : [];
      const finalPerms = customPerms.length > 0 ? customPerms : defaultPerms;

      const uid = dbStore.generateId(
        targetRole === 'admin' ? 'adm_u' : targetRole === 'branch_manager' ? 'mgr_u' : 'tch_u'
      );
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, subject,
            qualification, joining_date, salary, assigned_classes_json, assigned_batches_json,
            registration_method, phone_verified, email_verified, admission_status, account_status,
            activation_status, activated_at, token_version, must_change_password, created_at, updated_at
          ) VALUES (?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'cbse', ?, ?, ?, ?, ?, ?, 'admin_preregistered_staff', 0, 0, 'Admitted', 'active', 'pending_activation', NULL, 1, 0, ?, ?)`
        )
        .bind(
          uid,
          fullName.slice(0, 120),
          normalizedPhone.e164,
          normalizedPhone.countryCode,
          emailRaw,
          targetRole,
          JSON.stringify(finalPerms),
          branchId,
          effectiveScope,
          subject,
          qualification,
          joiningDate,
          salary,
          JSON.stringify(assignedClasses),
          JSON.stringify(assignedBatches),
          now,
          now
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STAFF_PREREGISTERED',
        targetPath: `staff/${uid}`,
        branchId,
        details: `Pre-registered ${targetRole} scoped to ${effectiveScope} (pending_activation).`,
      });
      const createdAcc = (await dbStore.getAccountByUid(uid))!;
      return jsonResponse(
        {
          created: true,
          staff: sanitizeStaffAccountForAdmin(createdAcc),
          activationStatus: 'pending_activation',
        },
        201
      );
    }

    const staffPatchMatch = path.match(/^\/api\/admin\/staff\/([^/]+)$/);
    if (method === 'PATCH' && staffPatchMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const uid = decodeURIComponent(staffPatchMatch[1]);
      const existing = await dbStore.getAccountByUid(uid);
      if (existing?.role === 'super_admin') {
        return jsonResponse(
          { error: 'The protected Super Admin account cannot be modified or suspended here.' },
          403
        );
      }
      if (!existing || (existing.role !== 'admin' && existing.role !== 'branch_manager' && existing.role !== 'teacher')) {
        return jsonResponse({ error: 'Staff account not found.' }, 404);
      }
      const {
        branchId,
        branchScope,
        permissions,
        accountStatus,
        subject,
        qualification,
        joiningDate,
        salary,
        assignedClasses,
        assignedBatches,
      } = await readJsonBody<{
        branchId?: string;
        branchScope?: ServerBranchScope;
        permissions?: string[];
        accountStatus?: 'active' | 'suspended';
        subject?: string;
        qualification?: string;
        joiningDate?: string;
        salary?: number | null;
        assignedClasses?: string[];
        assignedBatches?: string[];
      }>(req);
      const nextBranch = branchId ? toSafeBranch(branchId) : existing.branch_id;
      const nextScope: ServerBranchScope =
        existing.role === 'admin' && branchScope === 'all'
          ? 'all'
          : branchScope && branchScope !== 'all'
          ? toSafeBranch(branchScope)
          : existing.role === 'admin' && existing.branch_scope === 'all' && !branchId
          ? 'all'
          : nextBranch;
      const nextStatus =
        accountStatus === 'suspended' ? 'suspended' : accountStatus === 'active' ? 'active' : existing.account_status;
      const allowedSet = new Set(getDefaultPermissionsForRole(existing.role));
      const nextPermsJson = Array.isArray(permissions)
        ? JSON.stringify(permissions.map((p) => String(p).trim()).filter((p) => allowedSet.has(p)))
        : existing.permissions_json || JSON.stringify(getDefaultPermissionsForRole(existing.role));
      const nextClassesJson = Array.isArray(assignedClasses)
        ? JSON.stringify(assignedClasses.map((x) => String(x).trim()).filter(Boolean).slice(0, 20))
        : null;
      const nextBatchesJson = Array.isArray(assignedBatches)
        ? JSON.stringify(assignedBatches.map((x) => String(x).trim()).filter(Boolean).slice(0, 20))
        : null;
      const hasSalaryUpdate = salary !== undefined;
      const nextSalary =
        salary === null ? null : typeof salary === 'number' || typeof salary === 'string' ? Math.max(0, Math.round(Number(salary) || 0)) : null;
      const bump = nextStatus === 'suspended' ? 1 : 0;
      const now = dbStore.nowIso();

      await dbStore.db
        .prepare(
          `UPDATE auth_accounts
           SET branch_id = ?, branch_scope = ?, subject = COALESCE(?, subject),
               qualification = COALESCE(?, qualification),
               joining_date = COALESCE(?, joining_date),
               salary = CASE WHEN ? THEN ? ELSE salary END,
               assigned_classes_json = COALESCE(?, assigned_classes_json),
               assigned_batches_json = COALESCE(?, assigned_batches_json),
               permissions_json = ?,
               account_status = ?, token_version = token_version + ?, updated_at = ?
           WHERE uid = ?`
        )
        .bind(
          nextBranch,
          nextScope,
          subject ? subject.slice(0, 100) : null,
          qualification ? qualification.slice(0, 120) : null,
          joiningDate ? joiningDate.slice(0, 32) : null,
          hasSalaryUpdate ? 1 : 0,
          nextSalary,
          nextClassesJson,
          nextBatchesJson,
          nextPermsJson,
          nextStatus,
          bump,
          now,
          uid
        )
        .run();
      if (bump > 0) {
        await dbStore.revokeAllUserSessions(uid, { revokedByUid: auth.ctx.uid, reason: 'account_updated' });
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: nextStatus === 'suspended' ? 'STAFF_SUSPENDED' : 'STAFF_UPDATED',
        targetPath: `staff/${uid}`,
        branchId: nextBranch,
        details: `Updated ${existing.role} (${nextStatus}, branch: ${nextBranch}).`,
      });
      const updated = (await dbStore.getAccountByUid(uid))!;
      return jsonResponse({
        updated: true,
        staff: sanitizeStaffAccountForAdmin(updated),
      });
    }

    if (method === 'GET' && path === '/api/admin/security/login-history') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const limit = Number(url.searchParams.get('limit') || 100);
      const role = (url.searchParams.get('role') || 'all').trim();
      const uid = (url.searchParams.get('uid') || '').trim() || undefined;
      const successParam = url.searchParams.get('success') || 'all';
      const success = successParam === 'true' || successParam === 'false' ? successParam : 'all';
      const history = await dbStore.listLoginHistory({ limit, role, uid, success });
      return jsonResponse({
        history,
        total: history.length,
      });
    }

    if (method === 'GET' && path === '/api/admin/backup') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const backup = await dbStore.exportSafeDatabaseBackup();
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'DATABASE_BACKUP_EXPORTED',
        targetPath: 'admin/backup',
        branchId: 'all',
        details: `Exported safe JSON snapshot (${Object.keys(backup.tables).length} tables).`,
      });
      const dateStamp = new Date().toISOString().slice(0, 10);
      return jsonResponse(backup, 200, {
        'Content-Disposition': `attachment; filename="eri-backup-${dateStamp}.json"`,
      });
    }

    // =========================================================================
    // PHASE 3: ANALYTICS, ROLE WORKSPACES & REAL ATTENDANCE PERSISTENCE
    // =========================================================================

    if (method === 'GET' && path === '/api/admin/analytics') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const branchScope: ServerBranchScope =
        isAnyAdminRole(auth.ctx.role) || auth.ctx.branchScope === 'all' ? 'all' : auth.ctx.branchId;
      const rawFilter = (url.searchParams.get('branchId') || 'all').trim();
      const filterBranch: ServerBranchId | 'all' =
        rawFilter === 'sobhan' || rawFilter === 'allalpatti' || rawFilter === 'online-global'
          ? (rawFilter as ServerBranchId)
          : 'all';
      if (branchScope !== 'all' && filterBranch !== 'all' && filterBranch !== branchScope) {
        return jsonResponse({ error: 'Branch Manager analytics access is restricted to your assigned branch.' }, 403);
      }
      const dateCheck = resolveAnalyticsDateWindow({
        range: url.searchParams.get('range'),
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
      });
      if (dateCheck.ok === false) {
        return jsonResponse({ error: dateCheck.error }, 400);
      }
      return jsonResponse(await dbStore.getAdminAnalytics(branchScope, filterBranch, dateCheck.window));
    }

    if (method === 'GET' && path === '/api/teacher/dashboard') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'view_assigned_students')) {
        return jsonResponse({ error: 'Your account lacks view_assigned_students permission.' }, 403);
      }
      const dbStore = await requireDb();
      return jsonResponse(
        await dbStore.getTeacherDashboard(auth.ctx.uid, auth.ctx.branchId, auth.ctx.role, auth.ctx.branchScope)
      );
    }

    if (method === 'GET' && path === '/api/student/dashboard') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const requestedStudentId = (url.searchParams.get('studentId') || '').trim();
      const isAdminOrManager = isAdminOrManagerRole(auth.ctx.role);

      if (requestedStudentId && !isAdminOrManager) {
        const ownDash = await dbStore.getStudentDashboard(auth.ctx.uid, false);
        if (!ownDash || requestedStudentId !== ownDash.profile.studentId) {
          return jsonResponse({ error: 'Students can only access their own dashboard.' }, 403);
        }
        return jsonResponse(ownDash);
      }

      const useStudentId = Boolean(requestedStudentId && isAdminOrManager);
      const dashboard = await dbStore.getStudentDashboard(
        useStudentId ? requestedStudentId : auth.ctx.uid,
        useStudentId
      );
      if (!dashboard) {
        return jsonResponse({ error: 'Student dashboard profile not found.' }, 404);
      }
      if (
        auth.ctx.role === 'branch_manager' &&
        auth.ctx.branchScope !== 'all' &&
        dashboard.profile.branchId !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Branch Manager access is restricted to your assigned branch.' }, 403);
      }
      return jsonResponse(dashboard);
    }

    if (method === 'GET' && path === '/api/attendance') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'mark_attendance')) {
        return jsonResponse({ error: 'Your account lacks mark_attendance permission.' }, 403);
      }
      const dbStore = await requireDb();
      const branchScope: ServerBranchScope =
        isAnyAdminRole(auth.ctx.role) || auth.ctx.branchScope === 'all' ? 'all' : auth.ctx.branchId;
      const requestedBranch = (url.searchParams.get('branchId') || '').trim();
      if (
        branchScope !== 'all' &&
        requestedBranch &&
        requestedBranch !== 'all' &&
        requestedBranch !== branchScope
      ) {
        return jsonResponse({ error: 'Attendance access is restricted to your assigned branch.' }, 403);
      }
      const batchId = (url.searchParams.get('batchId') || '').trim() || undefined;
      const dateKey = (url.searchParams.get('dateKey') || '').trim() || undefined;
      const effectiveScope: ServerBranchScope =
        branchScope === 'all' &&
        (requestedBranch === 'sobhan' || requestedBranch === 'allalpatti' || requestedBranch === 'online-global')
          ? (requestedBranch as ServerBranchId)
          : branchScope;
      const records = await dbStore.listAttendanceRecords({ branchScope: effectiveScope, batchId, dateKey });
      const total = records.length;
      const present = records.filter((r) => r.status === 'Present').length;
      const absent = records.filter((r) => r.status === 'Absent').length;
      const late = records.filter((r) => r.status === 'Late').length;
      const excused = records.filter((r) => r.status === 'Excused').length;
      return jsonResponse({
        dateKey: dateKey || null,
        batchId: batchId || 'all',
        records,
        summary: {
          total,
          present,
          absent,
          late,
          excused,
          ratePct: total > 0 ? Math.round(((present + late) / total) * 1000) / 10 : null,
        },
      });
    }

    if (method === 'GET' && path === '/api/attendance/report') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'mark_attendance')) {
        return jsonResponse({ error: 'Your account lacks mark_attendance permission.' }, 403);
      }
      const dbStore = await requireDb();
      const branchScope: ServerBranchScope =
        isAnyAdminRole(auth.ctx.role) || auth.ctx.branchScope === 'all' ? 'all' : auth.ctx.branchId;
      const requestedBranch = (url.searchParams.get('branchId') || '').trim();
      if (
        branchScope !== 'all' &&
        requestedBranch &&
        requestedBranch !== 'all' &&
        requestedBranch !== branchScope
      ) {
        return jsonResponse({ error: 'Attendance report access is restricted to your assigned branch.' }, 403);
      }
      const effectiveScope: ServerBranchScope =
        branchScope === 'all' &&
        (requestedBranch === 'sobhan' || requestedBranch === 'allalpatti' || requestedBranch === 'online-global')
          ? (requestedBranch as ServerBranchId)
          : branchScope;
      const batchId = (url.searchParams.get('batchId') || '').trim() || undefined;
      const from = (url.searchParams.get('from') || '').trim() || undefined;
      const to = (url.searchParams.get('to') || '').trim() || undefined;
      const month = (url.searchParams.get('month') || '').trim() || undefined;

      let allowedStudentIds: Set<string> | null = null;
      if (auth.ctx.role === 'teacher') {
        const scoped = await dbStore.listTeacherScopedStudents(
          auth.ctx.uid,
          auth.ctx.branchId,
          auth.ctx.role,
          auth.ctx.branchScope
        );
        if (scoped.hasExplicitScope) {
          allowedStudentIds = new Set(scoped.students.map((s) => String(s.student_id)));
        }
      }

      return jsonResponse(
        await dbStore.getAttendanceReport({
          branchScope: effectiveScope,
          batchId,
          from,
          to,
          month,
          allowedStudentIds,
        })
      );
    }

    if (method === 'POST' && path === '/api/attendance') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'mark_attendance')) {
        return jsonResponse({ error: 'Your account lacks mark_attendance permission.' }, 403);
      }
      const dbStore = await requireDb();
      const body = await readJsonBody<{
        dateKey?: string;
        batchId?: string;
        branchId?: string;
        records?: Array<{
          studentId?: string;
          studentUid?: string | null;
          studentName?: string;
          status?: string;
          remarks?: string;
        }>;
      }>(req);
      const dateKey = String(body.dateKey || dbStore.nowIso().slice(0, 10)).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
        return jsonResponse({ error: 'dateKey must be formatted as YYYY-MM-DD.' }, 400);
      }
      const batchId = String(body.batchId || '').trim();
      if (!batchId) return jsonResponse({ error: 'batchId is required.' }, 400);
      const staffScope: ServerBranchScope =
        isAnyAdminRole(auth.ctx.role) || auth.ctx.branchScope === 'all' ? 'all' : auth.ctx.branchId;
      const requestedBranch = String(body.branchId || auth.ctx.branchId).trim();
      if (
        requestedBranch !== 'sobhan' &&
        requestedBranch !== 'allalpatti' &&
        requestedBranch !== 'online-global'
      ) {
        return jsonResponse({ error: 'Valid branchId is required.' }, 400);
      }
      const targetBranch = requestedBranch as ServerBranchId;
      if (staffScope !== 'all' && targetBranch !== staffScope) {
        return jsonResponse({ error: 'Cannot mark attendance for another branch.' }, 403);
      }
      if (!Array.isArray(body.records) || body.records.length === 0 || body.records.length > 200) {
        return jsonResponse({ error: 'Provide between 1 and 200 student attendance records.' }, 400);
      }

      const allowedStatuses = new Set(['Present', 'Absent', 'Late', 'Excused']);
      const normalizedRecords: Array<{
        studentId: string;
        studentUid: string | null;
        studentName: string;
        status: 'Present' | 'Absent' | 'Late' | 'Excused';
        remarks: string;
      }> = [];
      for (const r of body.records) {
        const studentId = String(r.studentId || '').trim();
        const studentName = String(r.studentName || '').trim();
        const status = String(r.status || '').trim();
        if (!studentId || !studentName) {
          return jsonResponse({ error: 'Each attendance record requires studentId and studentName.' }, 400);
        }
        if (!allowedStatuses.has(status)) {
          return jsonResponse({ error: `Invalid attendance status "${status}".` }, 400);
        }
        const stuRow = await dbStore.db
          .prepare('SELECT student_id, uid, branch_id FROM students WHERE student_id = ?')
          .bind(studentId)
          .first<{ student_id: string; uid: string | null; branch_id: string }>();
        if (stuRow && staffScope !== 'all' && stuRow.branch_id !== staffScope) {
          return jsonResponse({ error: `Student ${studentId} does not belong to your assigned branch.` }, 403);
        }
        normalizedRecords.push({
          studentId,
          studentUid: r.studentUid ?? stuRow?.uid ?? null,
          studentName,
          status: status as 'Present' | 'Absent' | 'Late' | 'Excused',
          remarks: r.remarks ? String(r.remarks).trim().slice(0, 200) : '',
        });
      }

      const saved = await dbStore.upsertAttendanceRecords({
        dateKey,
        branchId: targetBranch,
        batchId,
        markedByUid: auth.ctx.uid,
        records: normalizedRecords,
      });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ATTENDANCE_MARKED',
        targetPath: `attendance/${dateKey}/${batchId}`,
        branchId: targetBranch,
        details: `Marked ${normalizedRecords.length} student attendance records (${saved.summary.present} P, ${saved.summary.absent} A, ${saved.summary.late} L).`,
      });
      if (saved.edits.length > 0) {
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'ATTENDANCE_RECORD_EDITED',
          targetPath: `attendance/${dateKey}/${batchId}`,
          branchId: targetBranch,
          details: JSON.stringify({
            dateKey,
            batchId,
            edited: saved.edits.slice(0, 30),
          }),
        });
      }
      return jsonResponse({ saved: true, ...saved, editedCount: saved.edits.length });
    }

    // =========================================================================
    // ADMIN PUBLIC SITE & CONTENT CMS ROUTES
    // =========================================================================

    if (method === 'PUT' && path === '/api/admin/site-config/branches') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const { branches } = await readJsonBody<{
        branches?: Array<{
          id: string;
          name: string;
          shortName?: string;
          address: string;
          timings?: string;
          mapsUrl?: string;
          phone?: string;
          badge?: string;
          accessibilityNote?: string;
          ratingLabel?: string;
        }>;
      }>(req);

      if (!Array.isArray(branches) || branches.length === 0) {
        return jsonResponse({ error: 'At least one branch configuration is required.' }, 400);
      }
      for (const b of branches) {
        const mapsUrl = String(b.mapsUrl || '').trim();
        if (mapsUrl && !isSafePublicUrlOrAssetPath(mapsUrl)) {
          return jsonResponse({ error: 'Branch Google Maps link must be a valid http/https URL.' }, 400);
        }
      }

      const now = dbStore.nowIso();
      const sql = `INSERT INTO site_branches (
        id, name, short_name, address, timings, maps_url, phone, badge, accessibility_note, rating_label, sort_order, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        short_name = excluded.short_name,
        address = excluded.address,
        timings = excluded.timings,
        maps_url = excluded.maps_url,
        phone = excluded.phone,
        badge = excluded.badge,
        accessibility_note = excluded.accessibility_note,
        rating_label = excluded.rating_label,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at`;

      await dbStore.db.batch(
        branches.map((b, idx) => {
          const id =
            String(b.id || `branch_${idx + 1}`)
              .replace(/[^a-zA-Z0-9_-]/g, '')
              .slice(0, 40) || `branch_${idx + 1}`;
          return dbStore.db
            .prepare(sql)
            .bind(
              id,
              String(b.name || 'ERI Branch').trim().slice(0, 120),
              String(b.shortName || b.name || 'ERI Branch').trim().slice(0, 120),
              String(b.address || '').trim().slice(0, 260),
              String(b.timings || '').trim().slice(0, 140),
              String(b.mapsUrl || '').trim(),
              String(b.phone || '').trim().slice(0, 40),
              String(b.badge || '').trim().slice(0, 80),
              String(b.accessibilityNote || '').trim().slice(0, 200),
              String(b.ratingLabel || '').trim().slice(0, 80),
              idx + 1,
              now
            );
        })
      );

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SITE_BRANCHES_UPDATED',
        targetPath: 'siteConfig/branches',
        branchId: 'all',
        details: `Updated ${branches.length} branch records`,
      });
      return jsonResponse({ updated: true, branches: (await dbStore.getPublicSiteData()).branches });
    }

    if (method === 'PUT' && path === '/api/admin/site-config/contact') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        phonePrimary = '+91 7319785754',
        whatsappNumber = '917319785754',
        email = 'educationrevolution90@gmail.com',
        instagramUrl = '',
        youtubeUrl = '',
        facebookUrl = '',
        telegramUrl = '',
      } = await readJsonBody<Record<string, string>>(req);

      for (const urlVal of [instagramUrl, youtubeUrl, facebookUrl, telegramUrl]) {
        if (urlVal && !isSafePublicUrlOrAssetPath(urlVal)) {
          return jsonResponse({ error: 'Social URLs must use valid http:// or https:// links.' }, 400);
        }
      }

      const now = dbStore.nowIso();
      await dbStore.db
        .prepare(
          `INSERT INTO site_contact (
            id, phone_primary, whatsapp_number, email, instagram_url, youtube_url, facebook_url, telegram_url, updated_at
          ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            phone_primary = excluded.phone_primary,
            whatsapp_number = excluded.whatsapp_number,
            email = excluded.email,
            instagram_url = excluded.instagram_url,
            youtube_url = excluded.youtube_url,
            facebook_url = excluded.facebook_url,
            telegram_url = excluded.telegram_url,
            updated_at = excluded.updated_at`
        )
        .bind(
          String(phonePrimary).trim().slice(0, 40),
          String(whatsappNumber).replace(/[^\d]/g, '').slice(0, 20),
          String(email).trim().slice(0, 140),
          String(instagramUrl || '').trim().slice(0, 260),
          String(youtubeUrl || '').trim().slice(0, 260),
          String(facebookUrl || '').trim().slice(0, 260),
          String(telegramUrl || '').trim().slice(0, 260),
          now
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SITE_CONTACT_UPDATED',
        targetPath: 'siteConfig/contact',
        branchId: 'all',
      });
      return jsonResponse({ updated: true, contact: (await dbStore.getPublicSiteData()).contact });
    }

    if (method === 'POST' && path === '/api/admin/content/posters') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        id,
        title,
        subtitle = '',
        badge = 'ERI Update',
        imageUrl = '',
        imageBase64,
        ctaLabel = 'Enquire Now',
        ctaAction = 'scroll_enquiry',
        ctaTarget = '',
        accent = 'navy',
        sortOrder = 10,
      } = await readJsonBody<{
        id?: string;
        title?: string;
        subtitle?: string;
        badge?: string;
        imageUrl?: string;
        imageBase64?: string;
        ctaLabel?: string;
        ctaAction?: string;
        ctaTarget?: string;
        accent?: string;
        sortOrder?: number;
      }>(req);

      if (!title?.trim()) {
        return jsonResponse({ error: 'Poster title is required.' }, 400);
      }
      let resolvedImg = String(imageUrl || '').trim();
      if (imageBase64) {
        resolvedImg = sanitizeValidatedImageDataUrl(imageBase64);
      } else if (resolvedImg && !isSafePublicUrlOrAssetPath(resolvedImg)) {
        return jsonResponse({ error: 'Poster image URL must be an https URL or local /assets path.' }, 400);
      }

      const posterId = id?.trim() || dbStore.generateId('poster');
      await dbStore.db
        .prepare(
          `INSERT INTO site_posters (
            id, title, subtitle, badge, image_url, cta_label, cta_action, cta_target, accent, sort_order, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            subtitle = excluded.subtitle,
            badge = excluded.badge,
            image_url = excluded.image_url,
            cta_label = excluded.cta_label,
            cta_action = excluded.cta_action,
            cta_target = excluded.cta_target,
            accent = excluded.accent,
            sort_order = excluded.sort_order`
        )
        .bind(
          posterId,
          title.trim().slice(0, 120),
          String(subtitle).trim().slice(0, 240),
          String(badge).trim().slice(0, 60),
          resolvedImg,
          String(ctaLabel).trim().slice(0, 40) || 'Enquire Now',
          String(ctaAction).trim().slice(0, 40) || 'scroll_enquiry',
          String(ctaTarget).trim().slice(0, 120),
          String(accent).trim().slice(0, 24) || 'navy',
          Number(sortOrder) || 10,
          dbStore.nowIso()
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'POSTER_SAVED',
        targetPath: `sitePosters/${posterId}`,
        branchId: 'all',
        details: title.trim().slice(0, 80),
      });
      return jsonResponse({ saved: true, id: posterId, posters: (await dbStore.getPublicSiteData()).posters }, 201);
    }

    const posterDelMatch = path.match(/^\/api\/admin\/content\/posters\/([^/]+)$/);
    if (method === 'DELETE' && posterDelMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(posterDelMatch[1]);
      const res = await dbStore.db.prepare('DELETE FROM site_posters WHERE id = ?').bind(id).run();
      if (!res.meta.changes) return jsonResponse({ error: 'Poster not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'POSTER_DELETED',
        targetPath: `sitePosters/${id}`,
        branchId: 'all',
      });
      return jsonResponse({ deleted: true, posters: (await dbStore.getPublicSiteData()).posters });
    }

    if (method === 'POST' && path === '/api/admin/content/courses') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        id,
        tag = 'Classes 4–10',
        tagColor = 'blue',
        title,
        boards = 'CBSE | ICSE',
        highlights = [],
        feeSummary = 'Contact branch desk for current fee',
        overview = '',
        scheduleNote = 'Offline & Online batches available',
        imageUrl = '',
        sortOrder = 10,
      } = await readJsonBody<{
        id?: string;
        tag?: string;
        tagColor?: string;
        title?: string;
        boards?: string;
        highlights?: string[];
        feeSummary?: string;
        overview?: string;
        scheduleNote?: string;
        imageUrl?: string;
        sortOrder?: number;
      }>(req);

      if (!title?.trim()) return jsonResponse({ error: 'Course title is required.' }, 400);
      if (imageUrl && !isSafePublicUrlOrAssetPath(imageUrl)) {
        return jsonResponse({ error: 'Invalid course image path.' }, 400);
      }
      const courseId = id?.trim() || dbStore.generateId('course');
      const cleanHighlights = Array.isArray(highlights) ? highlights.map((h) => String(h).trim()).filter(Boolean) : [];
      await dbStore.db
        .prepare(
          `INSERT INTO site_courses (
            id, tag, tag_color, title, boards, highlights_json, fee_summary, overview, schedule_note, image_url, sort_order, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            tag = excluded.tag,
            tag_color = excluded.tag_color,
            title = excluded.title,
            boards = excluded.boards,
            highlights_json = excluded.highlights_json,
            fee_summary = excluded.fee_summary,
            overview = excluded.overview,
            schedule_note = excluded.schedule_note,
            image_url = excluded.image_url,
            sort_order = excluded.sort_order`
        )
        .bind(
          courseId,
          String(tag).trim().slice(0, 40),
          String(tagColor).trim().slice(0, 20),
          title.trim().slice(0, 120),
          String(boards).trim().slice(0, 80),
          JSON.stringify(cleanHighlights),
          String(feeSummary).trim().slice(0, 120),
          String(overview).trim().slice(0, 500),
          String(scheduleNote).trim().slice(0, 200),
          String(imageUrl || '').trim(),
          Number(sortOrder) || 10,
          dbStore.nowIso()
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'COURSE_SAVED',
        targetPath: `siteCourses/${courseId}`,
        branchId: 'all',
        details: title.trim().slice(0, 80),
      });
      return jsonResponse({ saved: true, id: courseId, courses: (await dbStore.getPublicSiteData()).courses }, 201);
    }

    const courseDelMatch = path.match(/^\/api\/admin\/content\/courses\/([^/]+)$/);
    if (method === 'DELETE' && courseDelMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(courseDelMatch[1]);
      const res = await dbStore.db.prepare('DELETE FROM site_courses WHERE id = ?').bind(id).run();
      if (!res.meta.changes) return jsonResponse({ error: 'Course not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'COURSE_DELETED',
        targetPath: `siteCourses/${id}`,
        branchId: 'all',
      });
      return jsonResponse({ deleted: true, courses: (await dbStore.getPublicSiteData()).courses });
    }

    if (method === 'POST' && path === '/api/admin/content/teachers') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        id,
        name,
        role = 'Senior Faculty',
        subjects = '',
        experience = '',
        bio = '',
        photoUrl = '',
        photoBase64,
        introNotes = '',
        sortOrder = 10,
      } = await readJsonBody<Record<string, string | number | undefined>>(req);

      if (!name || !String(name).trim()) {
        return jsonResponse({ error: 'Teacher name is required.' }, 400);
      }
      let resolvedPhoto = String(photoUrl || '').trim();
      if (photoBase64 && typeof photoBase64 === 'string') {
        resolvedPhoto = sanitizeValidatedImageDataUrl(photoBase64);
      } else if (resolvedPhoto && !isSafePublicUrlOrAssetPath(resolvedPhoto)) {
        return jsonResponse({ error: 'Invalid teacher photo URL.' }, 400);
      }

      const teacherId = (id ? String(id).trim() : '') || dbStore.generateId('teacher');
      await dbStore.db
        .prepare(
          `INSERT INTO site_teachers (
            id, name, role, subjects, experience, bio, photo_url, intro_notes, sort_order, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            role = excluded.role,
            subjects = excluded.subjects,
            experience = excluded.experience,
            bio = excluded.bio,
            photo_url = excluded.photo_url,
            intro_notes = excluded.intro_notes,
            sort_order = excluded.sort_order`
        )
        .bind(
          teacherId,
          String(name).trim().slice(0, 100),
          String(role).trim().slice(0, 120),
          String(subjects).trim().slice(0, 160),
          String(experience).trim().slice(0, 100),
          String(bio).trim().slice(0, 500),
          resolvedPhoto,
          String(introNotes).trim().slice(0, 400),
          Number(sortOrder) || 10,
          dbStore.nowIso()
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'TEACHER_SAVED',
        targetPath: `siteTeachers/${teacherId}`,
        branchId: 'all',
        details: String(name).trim(),
      });
      return jsonResponse({ saved: true, id: teacherId, teachers: (await dbStore.getPublicSiteData()).teachers }, 201);
    }

    const teacherDelMatch = path.match(/^\/api\/admin\/content\/teachers\/([^/]+)$/);
    if (method === 'DELETE' && teacherDelMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(teacherDelMatch[1]);
      const res = await dbStore.db.prepare('DELETE FROM site_teachers WHERE id = ?').bind(id).run();
      if (!res.meta.changes) return jsonResponse({ error: 'Teacher not found.' }, 404);
      return jsonResponse({ deleted: true, teachers: (await dbStore.getPublicSiteData()).teachers });
    }

    if (method === 'POST' && path === '/api/admin/content/videos') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        id,
        title,
        subject = 'Biology',
        classLevel = 'Class 10',
        teacherName = 'Chand Sir',
        duration = '20:00',
        thumbnailUrl = '/assets/aistudio/classroom_pic__1__4faab833.png',
        description = '',
        keyTopics = [],
        isFeaturedPreview = false,
        sortOrder = 10,
      } = await readJsonBody<{
        id?: string;
        title?: string;
        subject?: string;
        classLevel?: string;
        teacherName?: string;
        duration?: string;
        thumbnailUrl?: string;
        description?: string;
        keyTopics?: string[];
        isFeaturedPreview?: boolean;
        sortOrder?: number;
      }>(req);

      if (!title?.trim()) return jsonResponse({ error: 'Video title is required.' }, 400);
      if (thumbnailUrl && !isSafePublicUrlOrAssetPath(thumbnailUrl)) {
        return jsonResponse({ error: 'Invalid thumbnail URL.' }, 400);
      }
      const videoId = id?.trim() || dbStore.generateId('vid');
      const cleanTopics = Array.isArray(keyTopics) ? keyTopics.map((t) => String(t).trim()).filter(Boolean) : [];
      await dbStore.db
        .prepare(
          `INSERT INTO site_videos (
            id, title, subject, class_level, teacher_name, duration, thumbnail_url, description, key_topics_json, is_featured_preview, sort_order, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            subject = excluded.subject,
            class_level = excluded.class_level,
            teacher_name = excluded.teacher_name,
            duration = excluded.duration,
            thumbnail_url = excluded.thumbnail_url,
            description = excluded.description,
            key_topics_json = excluded.key_topics_json,
            is_featured_preview = excluded.is_featured_preview,
            sort_order = excluded.sort_order`
        )
        .bind(
          videoId,
          title.trim().slice(0, 140),
          String(subject).trim().slice(0, 60),
          String(classLevel).trim().slice(0, 40),
          String(teacherName).trim().slice(0, 80),
          String(duration).trim().slice(0, 20),
          String(thumbnailUrl).trim(),
          String(description).trim().slice(0, 500),
          JSON.stringify(cleanTopics),
          isFeaturedPreview ? 1 : 0,
          Number(sortOrder) || 10,
          dbStore.nowIso()
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'VIDEO_SAVED',
        targetPath: `siteVideos/${videoId}`,
        branchId: 'all',
        details: title.trim(),
      });
      return jsonResponse({ saved: true, id: videoId, videos: (await dbStore.getPublicSiteData()).videos }, 201);
    }

    const videoDelMatch = path.match(/^\/api\/admin\/content\/videos\/([^/]+)$/);
    if (method === 'DELETE' && videoDelMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(videoDelMatch[1]);
      const res = await dbStore.db.prepare('DELETE FROM site_videos WHERE id = ?').bind(id).run();
      if (!res.meta.changes) return jsonResponse({ error: 'Video not found.' }, 404);
      return jsonResponse({ deleted: true, videos: (await dbStore.getPublicSiteData()).videos });
    }

    if (method === 'POST' && path === '/api/admin/content/announcements') {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const {
        id,
        title,
        category = 'Institute Notice',
        dateLabel = '2026–27 Session',
        body,
        ctaLabel = 'Enquire Now',
      } = await readJsonBody<Record<string, string | undefined>>(req);
      if (!title?.trim() || !body?.trim()) {
        return jsonResponse({ error: 'Announcement title and body are required.' }, 400);
      }
      const annId = id?.trim() || dbStore.generateId('ann_site');
      await dbStore.db
        .prepare(
          `INSERT INTO site_announcements (id, title, category, date_label, body, cta_label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             category = excluded.category,
             date_label = excluded.date_label,
             body = excluded.body,
             cta_label = excluded.cta_label`
        )
        .bind(
          annId,
          title.trim().slice(0, 140),
          String(category).trim().slice(0, 60),
          String(dateLabel).trim().slice(0, 60),
          body.trim().slice(0, 500),
          String(ctaLabel).trim().slice(0, 40),
          dbStore.nowIso()
        )
        .run();

      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SITE_ANNOUNCEMENT_SAVED',
        targetPath: `siteAnnouncements/${annId}`,
        branchId: 'all',
        details: title.trim(),
      });
      return jsonResponse(
        { saved: true, id: annId, announcements: (await dbStore.getPublicSiteData()).announcements },
        201
      );
    }

    const annDelMatch = path.match(/^\/api\/admin\/content\/announcements\/([^/]+)$/);
    if (method === 'DELETE' && annDelMatch) {
      const auth = await requireSuperAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const id = decodeURIComponent(annDelMatch[1]);
      const res = await dbStore.db.prepare('DELETE FROM site_announcements WHERE id = ?').bind(id).run();
      if (!res.meta.changes) return jsonResponse({ error: 'Announcement not found.' }, 404);
      return jsonResponse({ deleted: true, announcements: (await dbStore.getPublicSiteData()).announcements });
    }

    // =========================================================================
    // LIVEKIT WEBRTC TOKEN MINTING (ONLINE CLASSES)
    // =========================================================================

    if (method === 'POST' && path === '/api/livekit/token') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (
        auth.ctx.accountStatus !== 'active' ||
        auth.ctx.admissionStatus === 'Inactive' ||
        auth.ctx.admissionStatus === 'Rejected'
      ) {
        return jsonResponse({ error: 'Active enrollment required to join LiveKit virtual classrooms.' }, 403);
      }

      const body = await readJsonBody<{ roomName?: string }>(req).catch(() => ({} as { roomName?: string }));
      const rawRoom = String(body.roomName || 'eri-live-classroom')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 64);
      const roomName = rawRoom || 'eri-live-classroom';
      const isHost = isAnyAdminRole(auth.ctx.role) || auth.ctx.role === 'teacher';

      try {
        const result = await mintLiveKitToken(env, {
          roomName,
          identity: auth.ctx.uid,
          displayName: auth.ctx.displayName,
          canPublish: isHost,
          roomAdmin: isHost,
        });
        if (store) {
          await store.writeAuditLog({
            actorUid: auth.ctx.uid,
            actorRole: auth.ctx.role,
            action: 'LIVEKIT_TOKEN_ISSUED',
            targetPath: `liveRooms/${roomName}`,
            branchId: auth.ctx.branchId,
            details: `canPublish=${isHost}`,
          });
        }
        return jsonResponse(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'LiveKit configuration unavailable.';
        return jsonResponse({ error: msg }, 503);
      }
    }

    // =========================================================================
    // WHATSAPP BUSINESS CLOUD API (ADMIN / STAFF ONLY)
    // =========================================================================

    if (method === 'POST' && path === '/api/whatsapp/dispatch') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const limited = await rateLimitOrRespond(req, env, 'whatsapp_dispatch', 30, 60 * 1000);
      if (limited) return limited;

      const token = env.WHATSAPP_ACCESS_TOKEN?.trim();
      const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
      if (!token || !phoneNumberId) {
        return jsonResponse(
          {
            error:
              'WhatsApp Business Cloud API credentials (WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID) are not configured. No message was delivered.',
          },
          503
        );
      }

      const { toPhone, message } = await readJsonBody<{ toPhone?: string; message?: string }>(req);
      const cleanDigits = String(toPhone || '').replace(/[^\d]/g, '');
      if (cleanDigits.length < 10 || cleanDigits.length > 15 || !message?.trim()) {
        return jsonResponse({ error: 'Valid recipient phone digits (10–15 digits) and message are required.' }, 400);
      }

      const waRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: cleanDigits,
          type: 'text',
          text: { body: message.trim().slice(0, 1024) },
        }),
      });
      const waJson = (await waRes.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string };
      };
      const messageId = waJson.messages?.[0]?.id;
      if (!waRes.ok || !messageId) {
        if (store) {
          await store.writeAuditLog({
            actorUid: auth.ctx.uid,
            actorRole: auth.ctx.role,
            action: 'WHATSAPP_DISPATCH_FAILED',
            targetPath: 'whatsapp/messages',
            branchId: auth.ctx.branchId,
            details: waJson.error?.message || `HTTP ${waRes.status}`,
          });
        }
        return jsonResponse(
          {
            dispatched: false,
            error: waJson.error?.message || `WhatsApp Cloud API rejected message (HTTP ${waRes.status}).`,
          },
          waRes.status >= 400 ? waRes.status : 502
        );
      }

      if (store) {
        await store.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'WHATSAPP_DISPATCH_CONFIRMED',
          targetPath: 'whatsapp/messages',
          branchId: auth.ctx.branchId,
          details: `messageId=${messageId}`,
        });
      }
      return jsonResponse({ dispatched: true, messageId });
    }

    // =========================================================================
    // RAZORPAY OPTIONAL PAYMENT GATEWAY (DISABLED BY DEFAULT)
    // =========================================================================

    if (method === 'POST' && path === '/api/payments/razorpay/create-order') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (env.RAZORPAY_ENABLED !== 'true') {
        return jsonResponse(
          {
            error:
              'Online Razorpay payments are currently disabled (RAZORPAY_ENABLED != "true"). Record offline/counter fees in Fee Management.',
          },
          503
        );
      }
      const keyId = env.RAZORPAY_KEY_ID?.trim();
      const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
      if (!keyId || !keySecret) {
        return jsonResponse({ error: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not configured.' }, 503);
      }

      const dbStore = await requireDb();
      const { amountInr, currency = 'INR', receipt, notes } = await readJsonBody<{
        amountInr?: number;
        currency?: string;
        receipt?: string;
        notes?: Record<string, string>;
      }>(req);

      const amount = Number(amountInr);
      if (!Number.isFinite(amount) || amount < 1 || amount > 500000) {
        return jsonResponse({ error: 'Payment amountInr must be between ₹1 and ₹5,00,000.' }, 400);
      }
      const amountPaise = Math.round(amount * 100);
      const safeCurrency = currency === 'USD' || currency === 'AED' || currency === 'GBP' ? currency : 'INR';
      const safeReceipt = String(receipt || `eri_rcpt_${Date.now()}`).slice(0, 40);

      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: safeCurrency,
          receipt: safeReceipt,
          notes: { ...(notes || {}), uid: auth.ctx.uid },
        }),
      });
      const orderJson = (await rzpRes.json().catch(() => ({}))) as {
        id?: string;
        amount?: number;
        currency?: string;
        error?: { description?: string };
      };
      if (!rzpRes.ok || !orderJson.id) {
        return jsonResponse(
          { error: orderJson.error?.description || `Razorpay order creation failed (HTTP ${rzpRes.status}).` },
          rzpRes.status >= 400 ? rzpRes.status : 502
        );
      }

      const now = dbStore.nowIso();
      await dbStore.db
        .prepare(
          `INSERT INTO payment_orders (
            order_id, uid, student_id, amount_paise, currency, receipt, status, notes_json, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, 'created', ?, ?, ?)`
        )
        .bind(orderJson.id, auth.ctx.uid, amountPaise, safeCurrency, safeReceipt, JSON.stringify(notes || {}), now, now)
        .run();

      return jsonResponse({
        order: { id: orderJson.id, amount: orderJson.amount ?? amountPaise, currency: orderJson.currency ?? safeCurrency },
        keyId,
      });
    }

    if (method === 'POST' && path === '/api/payments/razorpay/verify-signature') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (env.RAZORPAY_ENABLED !== 'true') {
        return jsonResponse({ error: 'Online Razorpay signature verification is currently disabled.' }, 503);
      }
      const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
      if (!keySecret) {
        return jsonResponse({ error: 'RAZORPAY_KEY_SECRET is not configured.' }, 503);
      }
      const dbStore = await requireDb();
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = await readJsonBody<{
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
      }>(req);

      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return jsonResponse({ error: 'Missing Razorpay payment verification fields.' }, 400);
      }
      const orderRow = await dbStore.db
        .prepare('SELECT order_id, uid FROM payment_orders WHERE order_id = ?')
        .bind(razorpay_order_id)
        .first<{ order_id: string; uid: string }>();
      if (orderRow && orderRow.uid !== auth.ctx.uid && !isAnyAdminRole(auth.ctx.role)) {
        return jsonResponse({ error: 'Unauthorized to verify another user payment order.' }, 403);
      }

      const valid = await verifyRazorpayHmacHex(
        `${razorpay_order_id}|${razorpay_payment_id}`,
        razorpay_signature,
        keySecret
      );
      if (!valid) {
        return jsonResponse({ verified: false, error: 'Invalid Razorpay payment signature.' }, 401);
      }

      if (orderRow) {
        await dbStore.db
          .prepare(
            `UPDATE payment_orders
             SET status = 'verified', payment_id = ?, signature_verified = 1, updated_at = ?
             WHERE order_id = ?`
          )
          .bind(razorpay_payment_id, dbStore.nowIso(), razorpay_order_id)
          .run();
      }
      return jsonResponse({ verified: true, orderId: razorpay_order_id, paymentId: razorpay_payment_id });
    }

    if (method === 'POST' && path === '/api/payments/razorpay/webhook') {
      if (env.RAZORPAY_ENABLED !== 'true') {
        return jsonResponse({ error: 'Online Razorpay webhooks are currently disabled.' }, 503);
      }
      const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
      if (!webhookSecret) {
        return jsonResponse({ error: 'RAZORPAY_WEBHOOK_SECRET is not configured.' }, 503);
      }
      const signature = req.headers.get('x-razorpay-signature') || '';
      const rawPayload = await req.text();
      if (!(await verifyRazorpayHmacHex(rawPayload, signature, webhookSecret))) {
        return jsonResponse({ error: 'Invalid Razorpay webhook signature.' }, 401);
      }
      const event = JSON.parse(rawPayload || '{}') as {
        event?: string;
        payload?: { payment?: { entity?: { id?: string; order_id?: string } } };
      };
      const orderId = event.payload?.payment?.entity?.order_id;
      const paymentId = event.payload?.payment?.entity?.id;
      if (store && orderId) {
        const nextStatus =
          event.event === 'payment.captured' || event.event === 'order.paid'
            ? 'paid'
            : event.event === 'payment.failed'
            ? 'failed'
            : 'webhook_received';
        await store.db
          .prepare(
            `UPDATE payment_orders
             SET status = ?, payment_id = COALESCE(?, payment_id), webhook_event = ?, updated_at = ?
             WHERE order_id = ?`
          )
          .bind(nextStatus, paymentId ?? null, event.event || 'unknown', store.nowIso(), orderId)
          .run();
      }
      return jsonResponse({ received: true, event: event.event || 'unknown' });
    }

    // =========================================================================
    // GEMINI AI ROUTES (CLOUDFLARE FETCH REST API — NO NODE DEPS)
    // =========================================================================

    if (method === 'POST' && path === '/api/ai/generate-questions') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (!hasPermission(auth.ctx, 'generate_questions')) {
        return jsonResponse({ error: 'Missing permission: generate_questions.' }, 403);
      }
      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return jsonResponse({ error: 'GEMINI_API_KEY is not configured in server secrets.' }, 503);
      }

      const {
        subject = 'Biology',
        classLevel = 'Class 12',
        topic = 'Molecular Inheritance',
        curriculum = 'CBSE',
        count = 5,
        fileBase64,
        fileMimeType,
        sourceNotes,
      } = await readJsonBody<{
        subject?: string;
        classLevel?: string;
        topic?: string;
        curriculum?: string;
        count?: number;
        fileBase64?: string;
        fileMimeType?: string;
        sourceNotes?: string;
      }>(req);

      const clampedCount = Math.min(Math.max(Number(count) || 5, 1), 12);
      const instructionPrompt = `You are a senior academic assessment author for Education Revolution Institute (${curriculum}, ${classLevel}, Subject: ${subject}).
Generate exactly ${clampedCount} high-quality exam questions focused on topic "${topic}".
Include a balanced mix of MCQs (4 distinct options and zero-indexed correctIdx 0..3) and 1-2 short subjective board-style questions (type: "subj" with a grading rubric).
Keep every prompt unambiguous, academically accurate, and suitable for teacher review before publishing.
${sourceNotes ? `Base questions on these syllabus notes:\n${sourceNotes.slice(0, 8000)}` : ''}`;

      const parts: Array<{ text: string } | { inline_data: { mime_type: string; data: string } }> = [];
      if (fileBase64 && fileMimeType) {
        parts.push({ inline_data: { mime_type: fileMimeType, data: fileBase64 } });
      }
      parts.push({ text: instructionPrompt });

      const aiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
          apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    type: { type: 'STRING' },
                    topic: { type: 'STRING' },
                    prompt: { type: 'STRING' },
                    options: { type: 'ARRAY', items: { type: 'STRING' } },
                    correctIdx: { type: 'INTEGER' },
                    rubric: { type: 'STRING' },
                  },
                  required: ['type', 'topic', 'prompt'],
                },
              },
            },
          }),
        }
      );
      const aiJson = (await aiRes.json().catch(() => ({}))) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        error?: { message?: string };
      };
      if (!aiRes.ok) {
        return jsonResponse(
          { error: 'Gemini question generation failed.', details: aiJson.error?.message || `HTTP ${aiRes.status}` },
          502
        );
      }
      const rawText = aiJson.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
      const parsed = JSON.parse(rawText.trim());
      return jsonResponse({ questions: Array.isArray(parsed) ? parsed : [] });
    }

    if (method === 'POST' && path === '/api/ai/adaptive-recommendations') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return jsonResponse({ error: 'GEMINI_API_KEY is not configured in server secrets.' }, 503);
      }

      const {
        studentName = 'Scholar',
        curriculum = 'CBSE',
        weakTopics = [],
        videoProgressSummary = [],
      } = await readJsonBody<{
        studentName?: string;
        curriculum?: string;
        weakTopics?: string[];
        videoProgressSummary?: Array<{ title: string; progressPct: number }>;
      }>(req);

      const prompt = `Analyze student ${studentName} (${curriculum}) learning signals:
Weak exam topics: ${weakTopics.length ? weakTopics.join(', ') : 'None flagged yet'}
Recent lecture completion: ${
        videoProgressSummary.length
          ? videoProgressSummary.map((v) => `${v.title}: ${v.progressPct}%`).join('; ')
          : 'No video logs yet'
      }
Provide 3 concrete, explainable study recommendations linking weak topics to revision actions, practice checkpoints, and science lab simulations.`;

      const aiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
          apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    topic: { type: 'STRING' },
                    reason: { type: 'STRING' },
                    nextAction: { type: 'STRING' },
                    priority: { type: 'STRING' },
                  },
                  required: ['topic', 'reason', 'nextAction', 'priority'],
                },
              },
            },
          }),
        }
      );
      const aiJson = (await aiRes.json().catch(() => ({}))) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        error?: { message?: string };
      };
      if (!aiRes.ok) {
        return jsonResponse(
          { error: 'Adaptive recommendation service failed.', details: aiJson.error?.message || `HTTP ${aiRes.status}` },
          502
        );
      }
      const rawText = aiJson.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
      const recommendations = JSON.parse(rawText.trim());
      return jsonResponse({ recommendations: Array.isArray(recommendations) ? recommendations : [] });
    }

    // =========================================================================
    // PHASE 4: 6-TYPE QUESTION BANK, BULK IMPORTER & DUAL-MODE CBT ENGINE
    // =========================================================================

    if (method === 'GET' && path === '/api/question-bank') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const sp = url.searchParams;
      const questions = await dbStore.listQuestionBank({
        subject: sp.get('subject') || undefined,
        classLevel: sp.get('classLevel') || undefined,
        board: sp.get('board') || undefined,
        questionType: sp.get('questionType') || undefined,
        difficulty: sp.get('difficulty') || undefined,
        collectionTag: sp.get('collectionTag') || undefined,
        status: sp.get('status') || undefined,
        search: sp.get('search') || undefined,
      });
      return jsonResponse({ questions });
    }

    if (method === 'POST' && path === '/api/question-bank') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<Record<string, unknown>>(req);
        if (!String(body.prompt || '').trim()) {
          return jsonResponse({ error: 'Question prompt is required.' }, 400);
        }
        if (body.diagramUrl && !isSafePublicUrlOrAssetPath(String(body.diagramUrl))) {
          return jsonResponse({ error: 'Invalid diagram URL.' }, 400);
        }
        const question = await dbStore.createQuestionBankItem(
          {
            questionType: String(body.questionType || 'mcq'),
            subject: String(body.subject || 'Science'),
            classLevel: String(body.classLevel || 'Class 10'),
            board: String(body.board || 'CBSE'),
            chapter: String(body.chapter || ''),
            topic: String(body.topic || 'Core Concepts'),
            difficulty: String(body.difficulty || 'Medium'),
            marks: Number(body.marks ?? 1),
            negativeMarks: Number(body.negativeMarks ?? 0.25),
            collectionTag: String(body.collectionTag || ''),
            prompt: String(body.prompt || ''),
            diagramUrl: String(body.diagramUrl || ''),
            equationLatex: String(body.equationLatex || ''),
            options: Array.isArray(body.options) ? body.options.map(String) : undefined,
            matchPairs: Array.isArray(body.matchPairs)
              ? (body.matchPairs as Array<{ left: string; right: string }>)
              : undefined,
            correctAnswer: String(body.correctAnswer || ''),
            explanation: String(body.explanation || ''),
            rubric: String(body.rubric || ''),
            source: (body.source as 'manual' | 'csv_import' | 'ai_generated') || 'manual',
            status: (body.status as 'approved' | 'draft' | 'archived') || 'approved',
          },
          auth.ctx.uid
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'QUESTION_CREATED',
          targetPath: `questionBank/${question.questionId}`,
          branchId: auth.ctx.branchId,
          details: `${question.questionType} (${question.subject})`,
        });
        return jsonResponse({ created: true, question }, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to create question.' }, sc);
      }
    }

    if (method === 'POST' && path === '/api/question-bank/import') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<{ csvText?: string; questions?: Array<Record<string, unknown>> }>(req);
        if (!body.csvText && (!Array.isArray(body.questions) || body.questions.length === 0)) {
          return jsonResponse({ error: 'Provide csvText (CSV/TSV) or a non-empty questions array.' }, 400);
        }
        const bulkInput: string | Array<Record<string, unknown>> = body.csvText
          ? String(body.csvText)
          : (body.questions || []).map((item) => ({
              questionType: String(item.questionType || item.type || 'mcq'),
              subject: String(item.subject || 'Science'),
              classLevel: String(item.classLevel || 'Class 10'),
              board: String(item.board || 'CBSE'),
              chapter: String(item.chapter || ''),
              topic: String(item.topic || 'Core Concepts'),
              difficulty: String(item.difficulty || 'Medium'),
              marks: item.marks !== undefined ? Number(item.marks) : 1,
              negativeMarks: item.negativeMarks !== undefined ? Number(item.negativeMarks) : 0.25,
              collectionTag: String(item.collectionTag || ''),
              prompt: String(item.prompt || ''),
              diagramUrl: String(item.diagramUrl || ''),
              equationLatex: String(item.equationLatex || ''),
              options: Array.isArray(item.options) ? item.options.map(String) : undefined,
              matchPairs: Array.isArray(item.matchPairs)
                ? (item.matchPairs as Array<{ left: string; right: string }>)
                : undefined,
              correctAnswer:
                item.correctAnswer !== undefined
                  ? String(item.correctAnswer)
                  : item.correctIdx !== undefined
                  ? String(item.correctIdx)
                  : '',
              explanation: String(item.explanation || ''),
              rubric: String(item.rubric || ''),
              source: (item.source as 'manual' | 'csv_import' | 'ai_generated') || 'csv_import',
              status: (item.status as 'approved' | 'draft' | 'archived') || 'approved',
            }));
        const result = await dbStore.importQuestionBankBulk(bulkInput, auth.ctx.uid);
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'QUESTION_BANK_BULK_IMPORTED',
          targetPath: 'questionBank/import',
          branchId: auth.ctx.branchId,
          details: `Imported ${result.importedCount} question(s); errors: ${result.errors.length}.`,
        });
        return jsonResponse(result, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Bulk import failed.' }, sc);
      }
    }

    const qBankItemMatch = path.match(/^\/api\/question-bank\/([^/]+)$/);
    if (method === 'PATCH' && qBankItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const questionId = decodeURIComponent(qBankItemMatch[1]);
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (body.diagramUrl && !isSafePublicUrlOrAssetPath(String(body.diagramUrl))) {
        return jsonResponse({ error: 'Invalid diagram URL.' }, 400);
      }
      const updated = await dbStore.updateQuestionBankItem(
        questionId,
        body as Parameters<EriD1Store['updateQuestionBankItem']>[1]
      );
      if (!updated) return jsonResponse({ error: 'Question not found.' }, 404);
      return jsonResponse({ updated: true, question: updated });
    }

    if (method === 'DELETE' && qBankItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const questionId = decodeURIComponent(qBankItemMatch[1]);
      const deleted = await dbStore.deleteQuestionBankItem(questionId);
      if (!deleted) return jsonResponse({ error: 'Question not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'QUESTION_DELETED',
        targetPath: `questionBank/${questionId}`,
        branchId: auth.ctx.branchId,
      });
      return jsonResponse({ deleted: true });
    }

    if (method === 'GET' && path === '/api/exams') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const mode = url.searchParams.get('mode') || undefined;
      const subject = url.searchParams.get('subject') || undefined;
      const exams = await dbStore.listExams({
        role: auth.ctx.role,
        branchId: auth.ctx.branchId,
        branchScope: auth.ctx.branchScope,
        mode,
        subject,
      });
      return jsonResponse({ exams });
    }

    if (method === 'POST' && path === '/api/exams') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_exams')) {
        return jsonResponse({ error: 'Your account lacks manage_exams permission.' }, 403);
      }
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<Record<string, unknown>>(req);
        const title = String(body.title || '').trim();
        if (!title) return jsonResponse({ error: 'Exam title is required.' }, 400);
        const requestedBranch = body.branchId ? String(body.branchId) : auth.ctx.branchId;
        if (
          auth.ctx.role === 'branch_manager' &&
          auth.ctx.branchScope !== 'all' &&
          requestedBranch !== auth.ctx.branchId
        ) {
          return jsonResponse({ error: 'Branch managers can only publish exams for their assigned branch.' }, 403);
        }
        const exam = await dbStore.createExam(
          {
            title,
            mode: body.mode === 'live_test' ? 'live_test' : 'practice',
            branchId: requestedBranch === 'all' ? 'all' : toSafeBranch(requestedBranch),
            classLevel: String(body.classLevel || 'Class 10'),
            board: String(body.board || 'CBSE'),
            batchId: String(body.batchId || 'all'),
            subject: String(body.subject || 'Science'),
            durationMinutes: Number(body.durationMinutes || 30),
            totalMarks: body.totalMarks !== undefined ? Number(body.totalMarks) : undefined,
            negativeMarking: Boolean(body.negativeMarking),
            randomizeQuestions: body.randomizeQuestions !== undefined ? Boolean(body.randomizeQuestions) : true,
            questionIds: Array.isArray(body.questionIds) ? body.questionIds.map(String) : [],
            publishStatus: body.publishStatus === 'draft' ? 'draft' : 'published',
            startsAt: body.startsAt ? String(body.startsAt) : null,
            endsAt: body.endsAt ? String(body.endsAt) : null,
            showAnswersAfterClose: body.showAnswersAfterClose !== undefined ? Boolean(body.showAnswersAfterClose) : true,
          },
          auth.ctx.uid
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'EXAM_CREATED',
          targetPath: `exams/${exam.examId}`,
          branchId: exam.branchId,
          details: `${exam.title} (${exam.mode})`,
        });
        return jsonResponse({ created: true, exam }, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to create exam.' }, sc);
      }
    }

    if (method === 'GET' && path === '/api/exams/attempts') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const sp = url.searchParams;
      const attempts = await dbStore.listExamAttempts(
        {
          uid: auth.ctx.uid,
          role: auth.ctx.role,
          branchId: auth.ctx.branchId,
          branchScope: auth.ctx.branchScope,
        },
        {
          examId: sp.get('examId') || undefined,
          studentUid: sp.get('studentUid') || undefined,
          evaluationStatus: sp.get('evaluationStatus') || undefined,
        }
      );
      return jsonResponse({ attempts });
    }

    const attemptCheckMatch = path.match(/^\/api\/exams\/attempts\/([^/]+)\/check$/);
    if (method === 'POST' && attemptCheckMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const attemptId = decodeURIComponent(attemptCheckMatch[1]);
        const { questionId, answer } = await readJsonBody<{ questionId?: string; answer?: unknown }>(req);
        if (!questionId) return jsonResponse({ error: 'questionId is required.' }, 400);
        const result = await dbStore.checkPracticeQuestion(
          attemptId,
          { uid: auth.ctx.uid, role: auth.ctx.role },
          questionId,
          answer
        );
        return jsonResponse(result);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Practice check failed.' }, sc);
      }
    }

    const attemptSubmitMatch = path.match(/^\/api\/exams\/attempts\/([^/]+)\/submit$/);
    if (method === 'POST' && attemptSubmitMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const attemptId = decodeURIComponent(attemptSubmitMatch[1]);
        const body = await readJsonBody<{
          answers?: Record<string, unknown>;
          markedReview?: string[];
          integrityCount?: number;
          autoSubmitted?: boolean;
        }>(req).catch(() => ({}));
        const result = await dbStore.submitExamAttempt(
          attemptId,
          { uid: auth.ctx.uid, role: auth.ctx.role },
          body || {}
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'EXAM_ATTEMPT_SUBMITTED',
          targetPath: `examAttempts/${attemptId}`,
          branchId: auth.ctx.branchId,
          details: `Score ${result.attempt.totalScore}/${result.attempt.maxScore} (${result.attempt.evaluationStatus})`,
        });
        return jsonResponse(result);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Submission failed.' }, sc);
      }
    }

    const attemptGradeMatch = path.match(/^\/api\/exams\/attempts\/([^/]+)\/grade$/);
    if (method === 'POST' && attemptGradeMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_exams')) {
        return jsonResponse({ error: 'Your account lacks manage_exams permission.' }, 403);
      }
      const dbStore = await requireDb();
      try {
        const attemptId = decodeURIComponent(attemptGradeMatch[1]);
        const { grades } = await readJsonBody<{ grades?: Record<string, { marks: number; feedback?: string }> }>(req);
        if (!grades || typeof grades !== 'object' || Object.keys(grades).length === 0) {
          return jsonResponse({ error: 'Provide subjective question grades map.' }, 400);
        }
        const result = await dbStore.gradeExamAttempt(
          attemptId,
          {
            uid: auth.ctx.uid,
            role: auth.ctx.role,
            branchId: auth.ctx.branchId,
            branchScope: auth.ctx.branchScope,
          },
          grades
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'EXAM_ATTEMPT_GRADED',
          targetPath: `examAttempts/${attemptId}`,
          branchId: auth.ctx.branchId,
          details: `Total updated to ${result.attempt.totalScore}/${result.attempt.maxScore}`,
        });
        return jsonResponse({ graded: true, ...result });
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to grade attempt.' }, sc);
      }
    }

    const attemptDetailMatch = path.match(/^\/api\/exams\/attempts\/([^/]+)$/);
    if (method === 'GET' && attemptDetailMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const attemptId = decodeURIComponent(attemptDetailMatch[1]);
        const details = await dbStore.getAttemptReviewDetails(attemptId, {
          uid: auth.ctx.uid,
          role: auth.ctx.role,
          branchId: auth.ctx.branchId,
          branchScope: auth.ctx.branchScope,
        });
        if (!details) return jsonResponse({ error: 'Exam attempt not found.' }, 404);
        return jsonResponse(details);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to fetch attempt report.' }, sc);
      }
    }

    const examStartMatch = path.match(/^\/api\/exams\/([^/]+)\/start$/);
    if (method === 'POST' && examStartMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const examId = decodeURIComponent(examStartMatch[1]);
        const result = await dbStore.startExamAttempt(examId, {
          uid: auth.ctx.uid,
          studentId: auth.ctx.studentId ?? null,
          displayName: auth.ctx.displayName,
          role: auth.ctx.role,
          branchId: auth.ctx.branchId,
        });
        return jsonResponse(result);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to start exam attempt.' }, sc);
      }
    }

    const examItemMatch = path.match(/^\/api\/exams\/([^/]+)$/);
    if (method === 'PATCH' && examItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_exams')) {
        return jsonResponse({ error: 'Your account lacks manage_exams permission.' }, 403);
      }
      const dbStore = await requireDb();
      const examId = decodeURIComponent(examItemMatch[1]);
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (
        auth.ctx.role === 'branch_manager' &&
        auth.ctx.branchScope !== 'all' &&
        body.branchId &&
        String(body.branchId) !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Cross-branch exam update denied.' }, 403);
      }
      const exam = await dbStore.updateExam(examId, body as Parameters<EriD1Store['updateExam']>[1]);
      if (!exam) return jsonResponse({ error: 'Exam not found.' }, 404);
      return jsonResponse({ updated: true, exam });
    }

    if (method === 'DELETE' && examItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const examId = decodeURIComponent(examItemMatch[1]);
      const deleted = await dbStore.deleteExam(examId);
      if (!deleted) return jsonResponse({ error: 'Exam not found.' }, 404);
      return jsonResponse({ deleted: true });
    }

    // =========================================================================
    // PHASE 5: LIVE CLASSES, WHITEBOARD, TIMETABLE, LMS & ASSIGNMENTS ROUTES
    // =========================================================================

    if (method === 'GET' && path === '/api/live-classes') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const sessions = await dbStore.listLiveClasses(
        { role: auth.ctx.role, branchId: auth.ctx.branchId, branchScope: auth.ctx.branchScope },
        {
          status: url.searchParams.get('status') || undefined,
          subject: url.searchParams.get('subject') || undefined,
        }
      );
      return jsonResponse({ sessions });
    }

    if (method === 'POST' && path === '/api/live-classes') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'host_live_class')) {
        return jsonResponse({ error: 'Your account lacks host_live_class permission.' }, 403);
      }
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<Record<string, unknown>>(req);
        const title = String(body.title || '').trim();
        if (!title) return jsonResponse({ error: 'Live class title is required.' }, 400);
        const requestedBranch = body.branchId ? String(body.branchId) : auth.ctx.branchId;
        if (
          auth.ctx.role === 'branch_manager' &&
          auth.ctx.branchScope !== 'all' &&
          requestedBranch !== auth.ctx.branchId
        ) {
          return jsonResponse({ error: 'Branch managers can only schedule classes in their branch.' }, 403);
        }
        const meetingUrl = String(body.meetingUrl || '').trim();
        if (meetingUrl && !isSafePublicUrlOrAssetPath(meetingUrl)) {
          return jsonResponse({ error: 'Invalid meeting URL.' }, 400);
        }
        const session = await dbStore.createLiveClass(
          {
            title,
            branchId: requestedBranch === 'all' ? 'all' : toSafeBranch(requestedBranch),
            batchId: String(body.batchId || 'all'),
            classLevel: String(body.classLevel || 'Class 12'),
            board: String(body.board || 'All'),
            subject: String(body.subject || 'Science'),
            teacherUid: body.teacherUid ? String(body.teacherUid) : auth.ctx.uid,
            teacherName: String(body.teacherName || auth.ctx.displayName || 'ERI Faculty'),
            scheduledAt: String(body.scheduledAt || new Date().toISOString()),
            durationMinutes: Number(body.durationMinutes || 60),
            status: body.status === 'live' || body.status === 'ended' ? body.status : 'scheduled',
            mode: body.mode === 'external' || body.mode === 'whiteboard_only' ? body.mode : 'livekit',
            meetingUrl,
            simulationId: body.simulationId ? String(body.simulationId) : null,
            published: body.published !== undefined ? Boolean(body.published) : true,
          },
          auth.ctx.uid
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'LIVE_CLASS_CREATED',
          targetPath: `liveClasses/${session.sessionId}`,
          branchId: session.branchId === 'all' ? auth.ctx.branchId : session.branchId,
          details: `${session.title} (${session.status})`,
        });
        return jsonResponse({ created: true, session }, 201);
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to create live class.' }, 400);
      }
    }

    const liveWbMatch = path.match(/^\/api\/live-classes\/([^/]+)\/whiteboard$/);
    if (method === 'GET' && liveWbMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const whiteboard = await dbStore.getWhiteboard(decodeURIComponent(liveWbMatch[1]));
      return jsonResponse({ whiteboard });
    }

    if (method === 'PUT' && liveWbMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'host_live_class')) {
        return jsonResponse({ error: 'Your account lacks host_live_class permission.' }, 403);
      }
      const dbStore = await requireDb();
      try {
        const sessionId = decodeURIComponent(liveWbMatch[1]);
        const body = await readJsonBody<{
          pages?: Array<{ pageId: string; title: string; background: string; strokes: unknown[] }>;
          currentPage?: number;
          snapshotDataUrl?: string | null;
        }>(req);
        const whiteboard = await dbStore.saveWhiteboard(
          sessionId,
          Array.isArray(body.pages) ? body.pages : [],
          Number(body.currentPage || 0),
          body.snapshotDataUrl,
          auth.ctx.uid
        );
        return jsonResponse({ saved: true, whiteboard });
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to save whiteboard.' }, 400);
      }
    }

    const liveMsgMatch = path.match(/^\/api\/live-classes\/([^/]+)\/messages$/);
    if (method === 'GET' && liveMsgMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const messages = await dbStore.listLiveMessages(decodeURIComponent(liveMsgMatch[1]));
      return jsonResponse({ messages });
    }

    if (method === 'POST' && liveMsgMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const sessionId = decodeURIComponent(liveMsgMatch[1]);
      const body = await readJsonBody<{ body?: string; messageType?: 'chat' | 'hand_raise' | 'system' }>(req);
      const text = String(body.body || '').trim();
      if (!text && body.messageType !== 'hand_raise') {
        return jsonResponse({ error: 'Message body is required.' }, 400);
      }
      const message = await dbStore.postLiveMessage(sessionId, {
        senderUid: auth.ctx.uid,
        senderName: auth.ctx.displayName,
        senderRole: auth.ctx.role,
        messageType: body.messageType || 'chat',
        body: text || `${auth.ctx.displayName} raised a hand for doubt clearance.`,
      });
      return jsonResponse({ created: true, message }, 201);
    }

    const liveAttMatch = path.match(/^\/api\/live-classes\/([^/]+)\/attendance$/);
    if (method === 'GET' && liveAttMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const attendance = await dbStore.listLiveAttendance(decodeURIComponent(liveAttMatch[1]));
      return jsonResponse({ attendance });
    }

    if (method === 'POST' && liveAttMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const sessionId = decodeURIComponent(liveAttMatch[1]);
      const body = await readJsonBody<{ status?: string }>(req).catch(() => ({} as { status?: string }));
      const attendance = await dbStore.recordLiveAttendance(sessionId, {
        userUid: auth.ctx.uid,
        studentId: auth.ctx.studentId ?? null,
        userName: auth.ctx.displayName,
        role: auth.ctx.role,
        status: body.status || 'Present',
      });
      return jsonResponse({ recorded: true, attendance }, 201);
    }

    const liveItemMatch = path.match(/^\/api\/live-classes\/([^/]+)$/);
    if (method === 'PATCH' && liveItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'host_live_class')) {
        return jsonResponse({ error: 'Your account lacks host_live_class permission.' }, 403);
      }
      const dbStore = await requireDb();
      const sessionId = decodeURIComponent(liveItemMatch[1]);
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (
        auth.ctx.role === 'branch_manager' &&
        auth.ctx.branchScope !== 'all' &&
        body.branchId &&
        String(body.branchId) !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Cross-branch live class update denied.' }, 403);
      }
      if (body.meetingUrl && !isSafePublicUrlOrAssetPath(String(body.meetingUrl))) {
        return jsonResponse({ error: 'Invalid meeting URL.' }, 400);
      }
      const patch = { ...body } as Record<string, unknown>;
      if (body.branchId) {
        patch.branchId = String(body.branchId) === 'all' ? 'all' : toSafeBranch(String(body.branchId));
      }
      const session = await dbStore.updateLiveClass(
        sessionId,
        patch as Parameters<EriD1Store['updateLiveClass']>[1]
      );
      if (!session) return jsonResponse({ error: 'Live class session not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'LIVE_CLASS_UPDATED',
        targetPath: `liveClasses/${session.sessionId}`,
        branchId: auth.ctx.branchId,
        details: `${session.title} -> ${session.status}`,
      });
      return jsonResponse({ updated: true, session });
    }

    if (method === 'DELETE' && liveItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const deleted = await dbStore.deleteLiveClass(decodeURIComponent(liveItemMatch[1]));
      if (!deleted) return jsonResponse({ error: 'Live class session not found.' }, 404);
      return jsonResponse({ deleted: true });
    }

    if (method === 'GET' && path === '/api/timetable') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const slots = await dbStore.listTimetableSlots(
        { role: auth.ctx.role, branchId: auth.ctx.branchId, branchScope: auth.ctx.branchScope },
        {
          branchId: url.searchParams.get('branchId') || undefined,
          batchId: url.searchParams.get('batchId') || undefined,
          classLevel: url.searchParams.get('classLevel') || undefined,
        }
      );
      return jsonResponse({ slots });
    }

    if (method === 'POST' && path === '/api/timetable') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      const batchId = String(body.batchId || '').trim();
      const subject = String(body.subject || '').trim();
      const dayOfWeek = String(body.dayOfWeek || '').trim();
      const startTimeIst = String(body.startTimeIst || '').trim();
      const endTimeIst = String(body.endTimeIst || '').trim();
      if (!batchId || !subject || !dayOfWeek || !startTimeIst || !endTimeIst) {
        return jsonResponse(
          { error: 'batchId, subject, dayOfWeek, startTimeIst, and endTimeIst are required.' },
          400
        );
      }
      const timeCheck = validateTimetableTimes(startTimeIst, endTimeIst);
      if (timeCheck.ok === false) {
        return jsonResponse({ error: timeCheck.error }, 400);
      }
      const requestedBranch = body.branchId ? String(body.branchId) : auth.ctx.branchId;
      if (
        auth.ctx.role === 'branch_manager' &&
        auth.ctx.branchScope !== 'all' &&
        requestedBranch !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Cross-branch timetable creation denied.' }, 403);
      }
      const targetBranch = requestedBranch === 'all' ? 'all' : toSafeBranch(requestedBranch);
      const teacherUid = body.teacherUid ? String(body.teacherUid) : auth.ctx.uid;
      const teacherName = String(body.teacherName || auth.ctx.displayName);
      const roomOrLink = String(body.roomOrLink || '').trim();
      const conflict = await dbStore.checkTimetableSlotConflict({
        branchId: targetBranch,
        batchId,
        teacherUid,
        teacherName,
        dayOfWeek,
        startTimeIst,
        endTimeIst,
        roomOrLink,
      });
      if (conflict) {
        return jsonResponse(
          {
            error: conflict.message,
            code: 'TIMETABLE_CONFLICT',
            conflictType: conflict.conflictType,
            conflictingSlot: conflict.conflictingSlot,
          },
          409
        );
      }
      const slot = await dbStore.createTimetableSlot({
        branchId: targetBranch,
        batchId,
        classLevel: String(body.classLevel || 'Class 12'),
        subject,
        teacherUid,
        teacherName,
        dayOfWeek,
        startTimeIst,
        endTimeIst,
        roomOrLink,
      });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'TIMETABLE_SLOT_CREATED',
        targetPath: `timetable/${slot.slotId}`,
        branchId: auth.ctx.branchId,
        details: `${slot.batchId} • ${slot.subject} (${slot.dayOfWeek})`,
      });
      return jsonResponse({ created: true, slot }, 201);
    }

    const timetableItemMatch = path.match(/^\/api\/timetable\/([^/]+)$/);
    if (method === 'PATCH' && timetableItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const slotId = decodeURIComponent(timetableItemMatch[1]);
      const existing = await dbStore.getTimetableSlot(slotId);
      if (!existing) return jsonResponse({ error: 'Timetable slot not found.' }, 404);
      if (
        auth.ctx.role === 'branch_manager' &&
        auth.ctx.branchScope !== 'all' &&
        existing.branchId !== 'all' &&
        existing.branchId !== auth.ctx.branchId
      ) {
        return jsonResponse({ error: 'Cross-branch timetable modification denied.' }, 403);
      }
      const body = await readJsonBody<Record<string, unknown>>(req);
      const patch = body as Parameters<EriD1Store['updateTimetableSlot']>[1];
      const nextActive = patch.active !== undefined ? Boolean(patch.active) : existing.active;
      const nextStart = patch.startTimeIst ?? existing.startTimeIst;
      const nextEnd = patch.endTimeIst ?? existing.endTimeIst;
      if (nextActive) {
        const timeCheck = validateTimetableTimes(nextStart, nextEnd);
        if (timeCheck.ok === false) {
          return jsonResponse({ error: timeCheck.error }, 400);
        }
        const conflict = await dbStore.checkTimetableSlotConflict({
          branchId: existing.branchId,
          batchId: patch.batchId ?? existing.batchId,
          teacherUid: existing.teacherUid,
          teacherName: patch.teacherName ?? existing.teacherName,
          dayOfWeek: patch.dayOfWeek ?? existing.dayOfWeek,
          startTimeIst: nextStart,
          endTimeIst: nextEnd,
          roomOrLink: patch.roomOrLink ?? existing.roomOrLink,
          excludeSlotId: existing.slotId,
        });
        if (conflict) {
          return jsonResponse(
            {
              error: conflict.message,
              code: 'TIMETABLE_CONFLICT',
              conflictType: conflict.conflictType,
              conflictingSlot: conflict.conflictingSlot,
            },
            409
          );
        }
      }
      const slot = await dbStore.updateTimetableSlot(slotId, patch);
      if (!slot) return jsonResponse({ error: 'Timetable slot not found.' }, 404);
      return jsonResponse({ updated: true, slot });
    }

    if (method === 'DELETE' && timetableItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const deleted = await dbStore.deleteTimetableSlot(decodeURIComponent(timetableItemMatch[1]));
      if (!deleted) return jsonResponse({ error: 'Timetable slot not found.' }, 404);
      return jsonResponse({ deleted: true });
    }

    if (method === 'POST' && path === '/api/media/upload') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (!env.MEDIA_BUCKET) {
        return jsonResponse(
          { error: 'Cloudflare R2 MEDIA_BUCKET binding is not configured on this deployment.', code: 'R2_NOT_BOUND' },
          503
        );
      }
      const dbStore = await requireDb();
      const ct = String(req.headers.get('content-type') || '').trim();
      const isMultipart = ct.toLowerCase().includes('multipart/form-data');

      if (isMultipart) {
        const lenHeader = Number(req.headers.get('content-length') || 0);
        if (lenHeader > 35 * 1024 * 1024) {
          return jsonResponse({ error: 'Multipart upload exceeds 35 MB limit. Stream raw binary for larger video files.' }, 413);
        }
        const form = await req.formData();
        const fileEntry = form.get('file');
        const folderField = typeof form.get('folder') === 'string' ? String(form.get('folder')) : '';
        if (!fileEntry || typeof fileEntry === 'string') {
          return jsonResponse({ error: 'Missing non-empty media file in multipart upload.' }, 400);
        }
        const f = fileEntry as File;
        if (f.size <= 0) {
          return jsonResponse({ error: 'Empty media file cannot be uploaded.' }, 400);
        }
        const spec = resolveCfMediaSpec(
          f.type || 'application/octet-stream',
          f.name,
          folderField || req.headers.get('x-media-folder') || undefined
        );
        if (!spec) {
          return jsonResponse(
            { error: 'Unsupported or unsafe media type. Allowed: MP4/WEBM/MOV (<=500MB), JPG/PNG/WEBP (<=5MB), PDF (<=25MB).' },
            400
          );
        }
        if (spec.folder === 'materials' && auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
          return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
        }
        if (f.size > spec.maxBytes) {
          return jsonResponse({ error: `File exceeds maximum allowed size (${Math.round(spec.maxBytes / (1024 * 1024))} MB).` }, 413);
        }
        const buf = await f.arrayBuffer();
        if (spec.mime === 'application/pdf' && !hasValidPdfHeader(new Uint8Array(buf))) {
          return jsonResponse(
            { error: 'Invalid PDF file content. Uploaded file does not start with a valid PDF header.' },
            400
          );
        }
        const filename = `${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}.${spec.ext}`;
        const key = `${spec.folder}/${filename}`;
        await env.MEDIA_BUCKET.put(key, buf, { httpMetadata: { contentType: spec.mime } });
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'MEDIA_UPLOADED',
          targetPath: `media/${key}`,
          branchId: auth.ctx.branchId,
          details: `${spec.mime} (${buf.byteLength} bytes)`,
        });
        return jsonResponse(
          {
            uploaded: true,
            key,
            url: `/api/media/${key}`,
            contentType: spec.mime,
            size: buf.byteLength,
          },
          201
        );
      }

      const rawNameHeader = req.headers.get('x-file-name');
      let rawFileName = '';
      try {
        rawFileName = rawNameHeader ? decodeURIComponent(rawNameHeader) : '';
      } catch {
        rawFileName = rawNameHeader || '';
      }
      const requestedFolder = req.headers.get('x-media-folder')?.trim() || undefined;
      const spec = resolveCfMediaSpec(ct, rawFileName, requestedFolder);
      if (!spec) {
        return jsonResponse(
          { error: 'Unsupported or unsafe media type. Allowed: MP4/WEBM/MOV (<=500MB), JPG/PNG/WEBP (<=5MB), PDF (<=25MB).' },
          400
        );
      }
      if (spec.folder === 'materials' && auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const contentLen = Number(req.headers.get('content-length') || 0);
      if (contentLen > spec.maxBytes) {
        return jsonResponse({ error: `File exceeds maximum allowed size (${Math.round(spec.maxBytes / (1024 * 1024))} MB).` }, 413);
      }
      const buf = await req.arrayBuffer();
      if (buf.byteLength === 0) {
        return jsonResponse({ error: 'Empty media file cannot be uploaded.' }, 400);
      }
      if (buf.byteLength > spec.maxBytes) {
        return jsonResponse({ error: `File exceeds maximum allowed size (${Math.round(spec.maxBytes / (1024 * 1024))} MB).` }, 413);
      }
      if (spec.mime === 'application/pdf' && !hasValidPdfHeader(new Uint8Array(buf))) {
        return jsonResponse(
          { error: 'Invalid PDF file content. Uploaded file does not start with a valid PDF header.' },
          400
        );
      }
      const filename = `${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}.${spec.ext}`;
      const key = `${spec.folder}/${filename}`;
      await env.MEDIA_BUCKET.put(key, buf, { httpMetadata: { contentType: spec.mime } });
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'MEDIA_UPLOADED',
        targetPath: `media/${key}`,
        branchId: auth.ctx.branchId,
        details: `${spec.mime} (${buf.byteLength} bytes)`,
      });
      return jsonResponse(
        {
          uploaded: true,
          key,
          url: `/api/media/${key}`,
          contentType: spec.mime,
          size: buf.byteLength,
        },
        201
      );
    }

    const mediaServeMatch = path.match(/^\/api\/media\/(videos|materials|thumbnails)\/([a-zA-Z0-9._-]+)$/);
    if (method === 'GET' && mediaServeMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      if (!env.MEDIA_BUCKET) {
        return jsonResponse(
          { error: 'Cloudflare R2 MEDIA_BUCKET binding is not configured on this deployment.', code: 'R2_NOT_BOUND' },
          503
        );
      }
      const folder = mediaServeMatch[1];
      const filename = mediaServeMatch[2];
      if (filename.includes('..')) {
        return jsonResponse({ error: 'Invalid media key.' }, 400);
      }
      if (folder === 'materials') {
        const dbStore = await requireDb();
        const isStaff = isAdminOrManagerRole(auth.ctx.role) || auth.ctx.role === 'teacher';
        const isGlobalAdmin =
          auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
        const owners = await dbStore.getStudyMaterialsByFileUrl(`/api/media/materials/${filename}`);
        if (!isStaff) {
          if (owners.length === 0) {
            return jsonResponse({ error: 'Media asset not found.' }, 404);
          }
          const allowedIds = new Set(
            (
              await dbStore.listStudyMaterials({
                uid: auth.ctx.uid,
                role: auth.ctx.role,
                branchId: auth.ctx.branchId,
                branchScope: auth.ctx.branchScope,
              })
            ).map((m) => m.materialId)
          );
          if (!owners.some((o) => allowedIds.has(o.materialId))) {
            return jsonResponse({ error: 'Media asset not found.' }, 404);
          }
        } else if (owners.length > 0 && !isGlobalAdmin) {
          const canViewAny = owners.some(
            (o) => o.branchId === 'all' || o.branchId === auth.ctx.branchId || o.teacherUid === auth.ctx.uid
          );
          if (!canViewAny) {
            return jsonResponse({ error: 'You do not have access to this branch document.' }, 403);
          }
        }
      }
      const key = `${folder}/${filename}`;
      const rangeHeader = req.headers.get('range');
      const preRange = parseCfHttpByteRange(rangeHeader);
      if (preRange.kind === 'invalid') {
        const headProbe = await env.MEDIA_BUCKET.get(key);
        if (!headProbe) return jsonResponse({ error: 'Media asset not found.' }, 404);
        await headProbe.body?.cancel?.();
        return new Response(JSON.stringify({ error: 'Requested range not satisfiable.' }), {
          status: 416,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes */${headProbe.size}`,
          },
        });
      }

      const r2Range =
        preRange.kind === 'range'
          ? preRange.suffix !== undefined
            ? { suffix: preRange.suffix }
            : {
                offset: preRange.start ?? 0,
                length: preRange.end !== undefined ? preRange.end - (preRange.start ?? 0) + 1 : undefined,
              }
          : undefined;
      const obj = await env.MEDIA_BUCKET.get(key, r2Range ? { range: r2Range } : undefined);
      if (!obj || !obj.body) {
        return jsonResponse({ error: 'Media asset not found.' }, 404);
      }

      const finalRange = parseCfHttpByteRange(rangeHeader, obj.size);
      if (finalRange.kind === 'invalid') {
        await obj.body.cancel?.();
        return new Response(JSON.stringify({ error: 'Requested range not satisfiable.' }), {
          status: 416,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes */${obj.size}`,
          },
        });
      }

      const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '';
      const headers = new Headers();
      obj.writeHttpMetadata?.(headers);
      if (!headers.get('content-type')) {
        headers.set('Content-Type', obj.httpMetadata?.contentType || CF_MEDIA_EXT_TO_MIME[ext] || 'application/octet-stream');
      }
      headers.set('Accept-Ranges', 'bytes');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Cache-Control', folder === 'materials' ? 'private, no-store' : 'private, max-age=3600');
      if (folder === 'materials') {
        const disposition = url.searchParams.get('download') === '1' ? 'attachment' : 'inline';
        headers.set('Content-Disposition', `${disposition}; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
      }

      if (finalRange.kind === 'range' && finalRange.start !== undefined && finalRange.end !== undefined) {
        headers.set('Content-Range', `bytes ${finalRange.start}-${finalRange.end}/${obj.size}`);
        headers.set('Content-Length', String(finalRange.end - finalRange.start + 1));
        return new Response(obj.body, { status: 206, headers });
      }

      headers.set('Content-Length', String(obj.size));
      return new Response(obj.body, { status: 200, headers });
    }

    if (method === 'GET' && path === '/api/materials/storage-status') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const configured = Boolean(env.MEDIA_BUCKET);
      return jsonResponse({
        backend: configured ? 'r2' : 'unconfigured',
        configured,
        maxPdfBytes: MAX_PDF_UPLOAD_BYTES,
        maxThumbnailBytes: MAX_THUMBNAIL_UPLOAD_BYTES,
        message: configured
          ? 'Cloudflare R2 document storage is configured.'
          : 'Cloudflare R2 storage binding is not configured on this deployment. Direct file uploads are disabled; configure R2 or link an authorized HTTPS PDF.',
      });
    }

    if (method === 'GET' && path === '/api/materials') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const rawStatus = url.searchParams.get('publishStatus') || undefined;
      const publishStatus = rawStatus === 'published' || rawStatus === 'draft' ? rawStatus : undefined;
      const includeArchived = url.searchParams.get('includeArchived') === 'true';
      const archivedOnly = url.searchParams.get('archivedOnly') === 'true';
      const materials = await dbStore.listStudyMaterials(
        { uid: auth.ctx.uid, role: auth.ctx.role, branchId: auth.ctx.branchId, branchScope: auth.ctx.branchScope },
        {
          classLevel: url.searchParams.get('classLevel') || undefined,
          board: url.searchParams.get('board') || undefined,
          subject: url.searchParams.get('subject') || undefined,
          chapter: url.searchParams.get('chapter') || undefined,
          topic: url.searchParams.get('topic') || undefined,
          materialType: url.searchParams.get('materialType') || undefined,
          search: url.searchParams.get('search') || undefined,
          publishStatus,
          includeArchived,
          archivedOnly,
        }
      );
      return jsonResponse({ materials });
    }

    const materialDownloadMatch = path.match(/^\/api\/materials\/([^/]+)\/download$/);
    if (method === 'GET' && materialDownloadMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const materialId = decodeURIComponent(materialDownloadMatch[1]).trim();
      const isStaff = isAdminOrManagerRole(auth.ctx.role) || auth.ctx.role === 'teacher';
      const isGlobalAdmin =
        auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
      const userCtx = {
        uid: auth.ctx.uid,
        role: auth.ctx.role,
        branchId: auth.ctx.branchId,
        branchScope: auth.ctx.branchScope,
      };
      let material = null;
      if (!isStaff) {
        material = (await dbStore.listStudyMaterials(userCtx)).find((m) => m.materialId === materialId) || null;
        if (!material) return jsonResponse({ error: 'Study material not found.' }, 404);
      } else {
        material = await dbStore.getStudyMaterialById(materialId);
        if (!material) return jsonResponse({ error: 'Study material not found.' }, 404);
        if (
          !isGlobalAdmin &&
          material.branchId !== 'all' &&
          material.branchId !== auth.ctx.branchId &&
          material.teacherUid !== auth.ctx.uid
        ) {
          return jsonResponse({ error: 'You do not have access to this branch document.' }, 403);
        }
      }

      const inlineParam = (url.searchParams.get('inline') || '').toLowerCase();
      const inline = inlineParam === '1' || inlineParam === 'true';
      const disposition = inline ? 'inline' : 'attachment';
      const downloadName = sanitizeDownloadFilename(material.title, material.mimeType, material.materialType);

      const mediaRef = extractMediaKeyFromMaterialUrl(material.fileUrl);
      if (mediaRef) {
        if (!env.MEDIA_BUCKET) {
          return jsonResponse(
            { error: 'Cloudflare R2 MEDIA_BUCKET binding is not configured on this deployment.', code: 'R2_NOT_BOUND' },
            503
          );
        }
        const obj = await env.MEDIA_BUCKET.get(mediaRef.key);
        if (!obj || !obj.body) {
          return jsonResponse({ error: 'Stored document file not found.' }, 404);
        }
        const ext = mediaRef.filename.includes('.') ? mediaRef.filename.split('.').pop()!.toLowerCase() : '';
        const headers = new Headers();
        obj.writeHttpMetadata?.(headers);
        if (!headers.get('content-type')) {
          headers.set(
            'Content-Type',
            obj.httpMetadata?.contentType || CF_MEDIA_EXT_TO_MIME[ext] || material.mimeType || 'application/octet-stream'
          );
        }
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Cache-Control', 'private, no-store');
        headers.set('Content-Length', String(obj.size));
        headers.set('Content-Disposition', `${disposition}; filename="${downloadName}"`);
        return new Response(obj.body, { status: 200, headers });
      }

      if (material.fileDataUrl && isSafeMaterialDataUrl(material.fileDataUrl)) {
        const match = material.fileDataUrl.match(/^data:([^;]+);base64,(.+)$/is);
        if (match) {
          const mime = match[1].toLowerCase();
          const binaryStr = atob(match[2].replace(/\s+/g, ''));
          const bytes = new Uint8Array(binaryStr.length);
          for (let i = 0; i < binaryStr.length; i += 1) {
            bytes[i] = binaryStr.charCodeAt(i);
          }
          return new Response(bytes, {
            status: 200,
            headers: {
              'Content-Type': mime,
              'Content-Length': String(bytes.byteLength),
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'private, no-store',
              'Content-Disposition': `${disposition}; filename="${downloadName}"`,
            },
          });
        }
      }

      if (material.fileUrl && isSafeMaterialUrl(material.fileUrl)) {
        if (/^https?:\/\//i.test(material.fileUrl) || material.fileUrl.startsWith('/assets/') || material.fileUrl.startsWith('/uploads/')) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: material.fileUrl,
              'Cache-Control': 'private, no-store',
            },
          });
        }
      }

      return jsonResponse({ error: 'No downloadable file is attached to this note.' }, 404);
    }

    const materialRestoreMatch = path.match(/^\/api\/materials\/([^/]+)\/restore$/);
    if (method === 'POST' && materialRestoreMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const materialId = decodeURIComponent(materialRestoreMatch[1]).trim();
      const existing = await dbStore.getStudyMaterialById(materialId);
      if (!existing) return jsonResponse({ error: 'Study material not found.' }, 404);
      if (!canActorManageMaterial(auth.ctx, existing)) {
        return jsonResponse({ error: 'You do not have permission to restore this study material.' }, 403);
      }
      if (!existing.archived) {
        return jsonResponse({ error: 'Study material is not archived.' }, 409);
      }
      const restored = await dbStore.restoreStudyMaterial(materialId);
      if (!restored) return jsonResponse({ error: 'Unable to restore study material.' }, 409);
      const material = await dbStore.getStudyMaterialById(materialId);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDY_MATERIAL_RESTORED',
        targetPath: `studyMaterials/${materialId}`,
        branchId: existing.branchId === 'all' ? auth.ctx.branchId : existing.branchId,
        details: existing.title,
      });
      return jsonResponse({ restored: true, material });
    }

    if (method === 'POST' && path === '/api/materials') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = String(body.title || '').trim();
      if (!title) return jsonResponse({ error: 'Material title is required.' }, 400);
      const fileUrl = String(body.fileUrl || '').trim();
      const thumbnailUrl = String(body.thumbnailUrl || '').trim();
      if (fileUrl && !isSafeMaterialUrl(fileUrl)) {
        return jsonResponse({ error: 'Invalid file URL.' }, 400);
      }
      if (thumbnailUrl && !isSafeThumbnailUrl(thumbnailUrl)) {
        return jsonResponse({ error: 'Invalid thumbnail URL.' }, 400);
      }
      const rawDataUrl = body.fileDataUrl ? String(body.fileDataUrl).trim() : '';
      if (rawDataUrl) {
        if (!isSafeMaterialDataUrl(rawDataUrl)) {
          return jsonResponse({ error: 'Invalid or oversized embedded document payload.' }, 400);
        }
        if (/^data:application\/pdf;base64,/i.test(rawDataUrl) && !isValidPdfDataUrl(rawDataUrl)) {
          return jsonResponse({ error: 'Invalid PDF file content. Embedded PDF header is invalid.' }, 400);
        }
      }
      const isGlobalAdmin =
        auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
      const requestedBranchRaw =
        body.branchId !== undefined && String(body.branchId).trim() ? String(body.branchId).trim() : '';
      let targetBranch: ServerBranchId | 'all';
      if (isGlobalAdmin) {
        targetBranch = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
      } else if (!requestedBranchRaw) {
        targetBranch = auth.ctx.branchId;
      } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== auth.ctx.branchId) {
        return jsonResponse({ error: 'You can only publish study materials for your assigned branch.' }, 403);
      } else {
        targetBranch = auth.ctx.branchId;
      }
      const material = await dbStore.createStudyMaterial(
        {
          title,
          branchId: targetBranch,
          classLevel: String(body.classLevel || 'Class 12'),
          board: String(body.board || 'All'),
          batchId: String(body.batchId || 'all'),
          subject: String(body.subject || 'Biology'),
          chapter: String(body.chapter || ''),
          topic: String(body.topic || ''),
          materialType:
            body.materialType === 'JPG Diagram' || body.materialType === 'Worksheet'
              ? body.materialType
              : 'PDF Notes',
          fileUrl,
          thumbnailUrl,
          fileDataUrl: rawDataUrl || null,
          mimeType: body.mimeType ? String(body.mimeType) : null,
          fileSizeLabel: String(body.fileSizeLabel || '1.4 MB'),
          pagesLabel: String(body.pagesLabel || '12 Pages'),
          previewText: String(body.previewText || ''),
          publishStatus: body.publishStatus === 'draft' ? 'draft' : 'published',
          accessMode: body.accessMode === 'free' || body.accessMode === 'paid' ? body.accessMode : 'enrolled',
        },
        auth.ctx.uid,
        body.teacherName ? String(body.teacherName).trim() || auth.ctx.displayName : auth.ctx.displayName
      );
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDY_MATERIAL_CREATED',
        targetPath: `studyMaterials/${material.materialId}`,
        branchId: material.branchId === 'all' ? auth.ctx.branchId : material.branchId,
        details: `${material.title} (${material.materialType}, ${material.publishStatus})`,
      });
      return jsonResponse({ created: true, material }, 201);
    }

    const materialItemMatch = path.match(/^\/api\/materials\/([^/]+)$/);
    if (method === 'GET' && materialItemMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const materialId = decodeURIComponent(materialItemMatch[1]).trim();
      const isStaff = isAdminOrManagerRole(auth.ctx.role) || auth.ctx.role === 'teacher';
      const isGlobalAdmin =
        auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
      if (!isStaff) {
        const authorized = (
          await dbStore.listStudyMaterials({
            uid: auth.ctx.uid,
            role: auth.ctx.role,
            branchId: auth.ctx.branchId,
            branchScope: auth.ctx.branchScope,
          })
        ).find((m) => m.materialId === materialId);
        if (!authorized) return jsonResponse({ error: 'Study material not found.' }, 404);
        return jsonResponse({ material: authorized });
      }
      const existing = await dbStore.getStudyMaterialById(materialId);
      if (!existing) return jsonResponse({ error: 'Study material not found.' }, 404);
      if (
        !isGlobalAdmin &&
        existing.branchId !== 'all' &&
        existing.branchId !== auth.ctx.branchId &&
        existing.teacherUid !== auth.ctx.uid
      ) {
        return jsonResponse({ error: 'You do not have access to this branch document.' }, 403);
      }
      return jsonResponse({ material: existing });
    }

    if (method === 'PATCH' && materialItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const materialId = decodeURIComponent(materialItemMatch[1]).trim();
      const existing = await dbStore.getStudyMaterialById(materialId);
      if (!existing) return jsonResponse({ error: 'Study material not found.' }, 404);
      if (!canActorManageMaterial(auth.ctx, existing)) {
        return jsonResponse({ error: 'You do not have permission to edit this study material.' }, 403);
      }
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (body.fileUrl !== undefined && String(body.fileUrl).trim() && !isSafeMaterialUrl(String(body.fileUrl))) {
        return jsonResponse({ error: 'Invalid file URL.' }, 400);
      }
      if (
        body.thumbnailUrl !== undefined &&
        String(body.thumbnailUrl).trim() &&
        !isSafeThumbnailUrl(String(body.thumbnailUrl))
      ) {
        return jsonResponse({ error: 'Invalid thumbnail URL.' }, 400);
      }
      if (body.fileDataUrl !== undefined && body.fileDataUrl !== null && String(body.fileDataUrl).trim()) {
        const nextRaw = String(body.fileDataUrl).trim();
        if (!isSafeMaterialDataUrl(nextRaw)) {
          return jsonResponse({ error: 'Invalid or oversized embedded document payload.' }, 400);
        }
        if (/^data:application\/pdf;base64,/i.test(nextRaw) && !isValidPdfDataUrl(nextRaw)) {
          return jsonResponse({ error: 'Invalid PDF file content. Embedded PDF header is invalid.' }, 400);
        }
      }
      const patch: Parameters<EriD1Store['updateStudyMaterial']>[1] = {};
      if (body.title !== undefined) {
        const nextTitle = String(body.title).trim();
        if (!nextTitle) return jsonResponse({ error: 'Material title cannot be empty.' }, 400);
        patch.title = nextTitle;
      }
      if (body.branchId !== undefined) {
        const isGlobalAdmin =
          auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
        const requestedBranchRaw = String(body.branchId).trim();
        if (isGlobalAdmin) {
          patch.branchId = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
        } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== auth.ctx.branchId) {
          return jsonResponse({ error: 'You cannot move a study material outside your assigned branch.' }, 403);
        } else {
          patch.branchId = auth.ctx.branchId;
        }
      }
      if (body.batchId !== undefined) patch.batchId = String(body.batchId);
      if (body.classLevel !== undefined) patch.classLevel = String(body.classLevel);
      if (body.board !== undefined) patch.board = String(body.board);
      if (body.subject !== undefined) patch.subject = String(body.subject);
      if (body.chapter !== undefined) patch.chapter = String(body.chapter);
      if (body.topic !== undefined) patch.topic = String(body.topic);
      if (body.materialType === 'PDF Notes' || body.materialType === 'JPG Diagram' || body.materialType === 'Worksheet') {
        patch.materialType = body.materialType;
      }
      if (body.fileUrl !== undefined) patch.fileUrl = String(body.fileUrl).trim();
      if (body.thumbnailUrl !== undefined) patch.thumbnailUrl = String(body.thumbnailUrl).trim();
      if (body.fileDataUrl !== undefined) patch.fileDataUrl = body.fileDataUrl ? String(body.fileDataUrl).trim() : null;
      if (body.mimeType !== undefined) patch.mimeType = body.mimeType ? String(body.mimeType) : null;
      if (body.fileSizeLabel !== undefined) patch.fileSizeLabel = String(body.fileSizeLabel);
      if (body.pagesLabel !== undefined) patch.pagesLabel = String(body.pagesLabel);
      if (body.previewText !== undefined) patch.previewText = String(body.previewText);
      if (body.teacherName !== undefined) patch.teacherName = String(body.teacherName);
      if (body.publishStatus === 'draft' || body.publishStatus === 'published') patch.publishStatus = body.publishStatus;
      if (body.accessMode === 'free' || body.accessMode === 'enrolled' || body.accessMode === 'paid') {
        patch.accessMode = body.accessMode;
      }
      const material = await dbStore.updateStudyMaterial(materialId, patch);
      if (!material) return jsonResponse({ error: 'Study material not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDY_MATERIAL_UPDATED',
        targetPath: `studyMaterials/${material.materialId}`,
        branchId: material.branchId === 'all' ? auth.ctx.branchId : material.branchId,
        details: `${material.title} (${material.publishStatus}, ${material.accessMode})`,
      });
      return jsonResponse({ updated: true, material });
    }

    if (method === 'DELETE' && materialItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const materialId = decodeURIComponent(materialItemMatch[1]).trim();
      const permanent = url.searchParams.get('permanent') === 'true';
      const existing = await dbStore.getStudyMaterialById(materialId);
      if (!existing) return jsonResponse({ error: 'Study material not found.' }, 404);

      if (permanent) {
        const isGlobalAdmin =
          auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
        if (!isGlobalAdmin) {
          return jsonResponse({ error: 'Only Super Admin or global Admin can permanently delete study materials.' }, 403);
        }
        const removed = await dbStore.permanentlyDeleteStudyMaterial(materialId);
        if (!removed.deleted) return jsonResponse({ error: 'Study material not found.' }, 404);
        if (env.MEDIA_BUCKET) {
          for (const candidateUrl of [removed.fileUrl, removed.thumbnailUrl]) {
            const ref = extractMediaKeyFromMaterialUrl(candidateUrl);
            if (ref && (await dbStore.countMaterialsReferencingMediaUrl(candidateUrl)) === 0) {
              try {
                await env.MEDIA_BUCKET.delete(ref.key);
              } catch {
                // ignore cleanup error after DB removal
              }
            }
          }
        }
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'STUDY_MATERIAL_DELETED',
          targetPath: `studyMaterials/${materialId}`,
          branchId: existing.branchId === 'all' ? auth.ctx.branchId : existing.branchId,
          details: `Permanent delete: ${existing.title}`,
        });
        return jsonResponse({ deleted: true, permanent: true });
      }

      if (!canActorManageMaterial(auth.ctx, existing)) {
        return jsonResponse({ error: 'You do not have permission to archive this study material.' }, 403);
      }
      const deleted = await dbStore.deleteStudyMaterial(materialId);
      if (!deleted) return jsonResponse({ error: 'Study material not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'STUDY_MATERIAL_ARCHIVED',
        targetPath: `studyMaterials/${materialId}`,
        branchId: existing.branchId === 'all' ? auth.ctx.branchId : existing.branchId,
        details: existing.title,
      });
      return jsonResponse({ deleted: true, archived: true });
    }

    if (method === 'GET' && path === '/api/videos') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const rawStatus = url.searchParams.get('publishStatus') || undefined;
      const publishStatus = rawStatus === 'published' || rawStatus === 'draft' ? rawStatus : undefined;
      const includeArchived = url.searchParams.get('includeArchived') === 'true';
      const archivedOnly = url.searchParams.get('archivedOnly') === 'true';
      const videos = await dbStore.listVideoLectures(
        {
          uid: auth.ctx.uid,
          role: auth.ctx.role,
          branchId: auth.ctx.branchId,
          branchScope: auth.ctx.branchScope,
        },
        {
          classLevel: url.searchParams.get('classLevel') || undefined,
          subject: url.searchParams.get('subject') || undefined,
          chapter: url.searchParams.get('chapter') || undefined,
          topic: url.searchParams.get('topic') || undefined,
          board: url.searchParams.get('board') || undefined,
          search: url.searchParams.get('search') || undefined,
          publishStatus,
          includeArchived,
          archivedOnly,
        }
      );
      return jsonResponse({ videos });
    }

    if (method === 'POST' && path === '/api/videos') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = String(body.title || '').trim();
      if (!title) return jsonResponse({ error: 'Video lecture title is required.' }, 400);
      const videoUrl = String(body.videoUrl || '').trim();
      const thumbnailUrl = String(body.thumbnailUrl || '').trim();
      if (videoUrl && !isSafeVideoUrl(videoUrl)) {
        return jsonResponse(
          { error: 'Invalid video URL. Use an uploaded /api/media/ file or safe HTTPS/HTTP URL.' },
          400
        );
      }
      if (thumbnailUrl && !isSafePublicUrlOrAssetPath(thumbnailUrl)) {
        return jsonResponse({ error: 'Invalid thumbnail URL.' }, 400);
      }
      const isGlobalAdmin =
        auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
      const requestedBranchRaw =
        body.branchId !== undefined && String(body.branchId).trim() ? String(body.branchId).trim() : '';
      let targetBranch: ServerBranchId | 'all';
      if (isGlobalAdmin) {
        targetBranch = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
      } else if (!requestedBranchRaw) {
        targetBranch = auth.ctx.branchId;
      } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== auth.ctx.branchId) {
        return jsonResponse({ error: 'You can only publish video lectures for your assigned branch.' }, 403);
      } else {
        targetBranch = auth.ctx.branchId;
      }
      const video = await dbStore.createVideoLecture(
        {
          title,
          branchId: targetBranch,
          classLevel: String(body.classLevel || 'Class 12'),
          board: String(body.board || 'All'),
          batchId: String(body.batchId || 'all'),
          subject: String(body.subject || 'Biology'),
          chapter: String(body.chapter || ''),
          topic: String(body.topic || ''),
          teacherName: body.teacherName ? String(body.teacherName) : auth.ctx.displayName,
          duration: String(body.duration || '25:00'),
          videoUrl,
          thumbnailUrl: thumbnailUrl || undefined,
          objectives: Array.isArray(body.objectives) ? body.objectives.map(String) : [],
          notesSummary: String(body.notesSummary || ''),
          publishStatus: body.publishStatus === 'draft' ? 'draft' : 'published',
          accessMode: body.accessMode === 'free' || body.accessMode === 'paid' ? body.accessMode : 'enrolled',
        },
        auth.ctx.uid,
        auth.ctx.displayName
      );
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'VIDEO_LECTURE_CREATED',
        targetPath: `videoLectures/${video.videoId}`,
        branchId: video.branchId === 'all' ? auth.ctx.branchId : video.branchId,
        details: `${video.title} (${video.publishStatus}, ${video.accessMode})`,
      });
      return jsonResponse({ created: true, video }, 201);
    }

    if (method === 'POST' && path === '/api/videos/progress') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<{
        videoId?: string;
        progressPct?: number;
        bookmarked?: boolean;
        notes?: string;
      }>(req);
      const videoId = String(body.videoId || '').trim();
      if (!videoId) return jsonResponse({ error: 'videoId is required.' }, 400);
      const existing = await dbStore.getVideoLectureById(videoId);
      const isStaff = isAdminOrManagerRole(auth.ctx.role) || auth.ctx.role === 'teacher';
      if (!existing || existing.archived || (!isStaff && existing.publishStatus !== 'published')) {
        return jsonResponse({ error: 'Video lecture not found.' }, 404);
      }
      const progress = await dbStore.upsertVideoProgress(auth.ctx.uid, videoId, {
        progressPct: body.progressPct,
        bookmarked: body.bookmarked,
        notes: body.notes,
      });
      return jsonResponse({ saved: true, progress });
    }

    const videoRestoreMatch = path.match(/^\/api\/videos\/([^/]+)\/restore$/);
    if (method === 'POST' && videoRestoreMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const videoId = decodeURIComponent(videoRestoreMatch[1]).trim();
      const existing = await dbStore.getVideoLectureById(videoId, auth.ctx.uid);
      if (!existing) return jsonResponse({ error: 'Video lecture not found.' }, 404);
      if (!canActorManageVideo(auth.ctx, existing)) {
        return jsonResponse({ error: 'You do not have permission to restore this video lecture.' }, 403);
      }
      if (!existing.archived) {
        return jsonResponse({ error: 'Video lecture is not archived.' }, 409);
      }
      const restored = await dbStore.restoreVideoLecture(videoId);
      if (!restored) return jsonResponse({ error: 'Unable to restore video lecture.' }, 409);
      const video = await dbStore.getVideoLectureById(videoId, auth.ctx.uid);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'VIDEO_LECTURE_RESTORED',
        targetPath: `videoLectures/${videoId}`,
        branchId: existing.branchId === 'all' ? auth.ctx.branchId : existing.branchId,
        details: existing.title,
      });
      return jsonResponse({ restored: true, video });
    }

    const videoDelMatch2 = path.match(/^\/api\/videos\/([^/]+)$/);
    if (method === 'GET' && videoDelMatch2) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const videoId = decodeURIComponent(videoDelMatch2[1]).trim();
      const isStaff = isAdminOrManagerRole(auth.ctx.role) || auth.ctx.role === 'teacher';
      const userCtx = {
        uid: auth.ctx.uid,
        role: auth.ctx.role,
        branchId: auth.ctx.branchId,
        branchScope: auth.ctx.branchScope,
      };
      if (!isStaff) {
        const authorized = (await dbStore.listVideoLectures(userCtx)).find((v) => v.videoId === videoId);
        if (!authorized) return jsonResponse({ error: 'Video lecture not found.' }, 404);
        return jsonResponse({ video: authorized });
      }
      const existing = await dbStore.getVideoLectureById(videoId, auth.ctx.uid);
      if (!existing) return jsonResponse({ error: 'Video lecture not found.' }, 404);
      const isGlobalAdmin =
        auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
      if (
        !isGlobalAdmin &&
        existing.branchId !== 'all' &&
        existing.branchId !== auth.ctx.branchId &&
        existing.teacherUid !== auth.ctx.uid
      ) {
        return jsonResponse({ error: 'You do not have access to this branch video lecture.' }, 403);
      }
      return jsonResponse({ video: existing });
    }

    if (method === 'PATCH' && videoDelMatch2) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const videoId = decodeURIComponent(videoDelMatch2[1]).trim();
      const existing = await dbStore.getVideoLectureById(videoId, auth.ctx.uid);
      if (!existing) return jsonResponse({ error: 'Video lecture not found.' }, 404);
      if (!canActorManageVideo(auth.ctx, existing)) {
        return jsonResponse({ error: 'You do not have permission to edit this video lecture.' }, 403);
      }
      const body = await readJsonBody<Record<string, unknown>>(req);
      if (body.videoUrl !== undefined && String(body.videoUrl).trim() && !isSafeVideoUrl(String(body.videoUrl))) {
        return jsonResponse(
          { error: 'Invalid video URL. Use an uploaded /api/media/ file or safe HTTPS/HTTP URL.' },
          400
        );
      }
      if (
        body.thumbnailUrl !== undefined &&
        String(body.thumbnailUrl).trim() &&
        !isSafePublicUrlOrAssetPath(String(body.thumbnailUrl))
      ) {
        return jsonResponse({ error: 'Invalid thumbnail URL.' }, 400);
      }
      const patch: Parameters<EriD1Store['updateVideoLecture']>[1] = {};
      if (body.title !== undefined) {
        const nextTitle = String(body.title).trim();
        if (!nextTitle) return jsonResponse({ error: 'Video lecture title cannot be empty.' }, 400);
        patch.title = nextTitle;
      }
      if (body.branchId !== undefined) {
        const isGlobalAdmin =
          auth.ctx.role === 'super_admin' || (auth.ctx.role === 'admin' && auth.ctx.branchScope === 'all');
        const requestedBranchRaw = String(body.branchId).trim();
        if (isGlobalAdmin) {
          patch.branchId = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
        } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== auth.ctx.branchId) {
          return jsonResponse({ error: 'You cannot move a video lecture outside your assigned branch.' }, 403);
        } else {
          patch.branchId = auth.ctx.branchId;
        }
      }
      if (body.batchId !== undefined) patch.batchId = String(body.batchId);
      if (body.classLevel !== undefined) patch.classLevel = String(body.classLevel);
      if (body.board !== undefined) patch.board = String(body.board);
      if (body.subject !== undefined) patch.subject = String(body.subject);
      if (body.chapter !== undefined) patch.chapter = String(body.chapter);
      if (body.topic !== undefined) patch.topic = String(body.topic);
      if (body.teacherName !== undefined) patch.teacherName = String(body.teacherName);
      if (body.duration !== undefined) patch.duration = String(body.duration);
      if (body.videoUrl !== undefined) patch.videoUrl = String(body.videoUrl).trim();
      if (body.thumbnailUrl !== undefined) patch.thumbnailUrl = String(body.thumbnailUrl).trim();
      if (Array.isArray(body.objectives)) patch.objectives = body.objectives.map(String);
      if (body.notesSummary !== undefined) patch.notesSummary = String(body.notesSummary);
      if (body.publishStatus === 'draft' || body.publishStatus === 'published') patch.publishStatus = body.publishStatus;
      if (body.accessMode === 'free' || body.accessMode === 'enrolled' || body.accessMode === 'paid') {
        patch.accessMode = body.accessMode;
      }
      const video = await dbStore.updateVideoLecture(videoId, patch);
      if (!video) return jsonResponse({ error: 'Video lecture not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'VIDEO_LECTURE_UPDATED',
        targetPath: `videoLectures/${video.videoId}`,
        branchId: video.branchId === 'all' ? auth.ctx.branchId : video.branchId,
        details: `${video.title} (${video.publishStatus}, ${video.accessMode})`,
      });
      return jsonResponse({ updated: true, video });
    }

    if (method === 'DELETE' && videoDelMatch2) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_materials')) {
        return jsonResponse({ error: 'Your account lacks manage_materials permission.' }, 403);
      }
      const dbStore = await requireDb();
      const videoId = decodeURIComponent(videoDelMatch2[1]).trim();
      const existing = await dbStore.getVideoLectureById(videoId, auth.ctx.uid);
      if (!existing) return jsonResponse({ error: 'Video lecture not found.' }, 404);
      if (!canActorManageVideo(auth.ctx, existing)) {
        return jsonResponse({ error: 'You do not have permission to archive this video lecture.' }, 403);
      }
      const deleted = await dbStore.deleteVideoLecture(videoId);
      if (!deleted) return jsonResponse({ error: 'Video lecture not found.' }, 404);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'VIDEO_LECTURE_ARCHIVED',
        targetPath: `videoLectures/${videoId}`,
        branchId: existing.branchId === 'all' ? auth.ctx.branchId : existing.branchId,
        details: existing.title,
      });
      return jsonResponse({ deleted: true, archived: true });
    }

    if (method === 'GET' && path === '/api/assignments') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const assignments = await dbStore.listAssignments(
        {
          uid: auth.ctx.uid,
          role: auth.ctx.role,
          branchId: auth.ctx.branchId,
          branchScope: auth.ctx.branchScope,
        },
        {
          subject: url.searchParams.get('subject') || undefined,
          batchId: url.searchParams.get('batchId') || undefined,
        }
      );
      return jsonResponse({ assignments });
    }

    if (method === 'POST' && path === '/api/assignments') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_assignments')) {
        return jsonResponse({ error: 'Your account lacks manage_assignments permission.' }, 403);
      }
      const dbStore = await requireDb();
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = String(body.title || '').trim();
      if (!title) return jsonResponse({ error: 'Assignment title is required.' }, 400);
      const attachmentUrl = String(body.attachmentUrl || '').trim();
      if (attachmentUrl && !isSafePublicUrlOrAssetPath(attachmentUrl)) {
        return jsonResponse({ error: 'Invalid attachment URL.' }, 400);
      }
      const requestedBranch = body.branchId ? String(body.branchId) : 'all';
      const assignment = await dbStore.createAssignment(
        {
          title,
          description: String(body.description || ''),
          branchId: requestedBranch === 'all' ? 'all' : toSafeBranch(requestedBranch),
          classLevel: String(body.classLevel || 'Class 12'),
          board: String(body.board || 'All'),
          batchId: String(body.batchId || 'all'),
          subject: String(body.subject || 'Science'),
          dueDate: String(body.dueDate || ''),
          maxMarks: body.maxMarks !== undefined ? Number(body.maxMarks) : 20,
          attachmentUrl,
          publishStatus: body.publishStatus === 'draft' ? 'draft' : 'published',
        },
        auth.ctx.uid,
        auth.ctx.displayName
      );
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ASSIGNMENT_CREATED',
        targetPath: `assignments/${assignment.assignmentId}`,
        branchId: auth.ctx.branchId,
        details: assignment.title,
      });
      return jsonResponse({ created: true, assignment }, 201);
    }

    const asgGradeMatch = path.match(/^\/api\/assignments\/submissions\/([^/]+)\/grade$/);
    if (method === 'POST' && asgGradeMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'manage_assignments')) {
        return jsonResponse({ error: 'Your account lacks manage_assignments permission.' }, 403);
      }
      const dbStore = await requireDb();
      try {
        const submissionId = decodeURIComponent(asgGradeMatch[1]);
        const body = await readJsonBody<{ marksAwarded?: number; teacherFeedback?: string }>(req);
        if (
          body.marksAwarded === undefined ||
          !Number.isFinite(Number(body.marksAwarded)) ||
          Number(body.marksAwarded) < 0
        ) {
          return jsonResponse({ error: 'Provide valid non-negative marksAwarded.' }, 400);
        }
        const submission = await dbStore.gradeAssignmentSubmission(
          submissionId,
          { uid: auth.ctx.uid },
          {
            marksAwarded: Number(body.marksAwarded),
            teacherFeedback: body.teacherFeedback ? String(body.teacherFeedback) : '',
          }
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'ASSIGNMENT_GRADED',
          targetPath: `assignmentSubmissions/${submission.submissionId}`,
          branchId: auth.ctx.branchId,
          details: `Awarded ${submission.marksAwarded}`,
        });
        return jsonResponse({ graded: true, submission });
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to grade submission.' }, sc);
      }
    }

    const asgSubsMatch = path.match(/^\/api\/assignments\/([^/]+)\/submissions$/);
    if (method === 'GET' && asgSubsMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const submissions = await dbStore.listAssignmentSubmissions(decodeURIComponent(asgSubsMatch[1]), {
        uid: auth.ctx.uid,
        role: auth.ctx.role,
      });
      return jsonResponse({ submissions });
    }

    const asgSubmitMatch = path.match(/^\/api\/assignments\/([^/]+)\/submit$/);
    if (method === 'POST' && asgSubmitMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const assignmentId = decodeURIComponent(asgSubmitMatch[1]);
        const body = await readJsonBody<{
          submissionText?: string;
          attachmentUrl?: string;
          attachmentDataUrl?: string | null;
        }>(req);
        const submissionText = String(body.submissionText || '').trim();
        const attachmentUrl = String(body.attachmentUrl || '').trim();
        if (attachmentUrl && !isSafePublicUrlOrAssetPath(attachmentUrl)) {
          return jsonResponse({ error: 'Invalid attachment URL.' }, 400);
        }
        if (!submissionText && !attachmentUrl && !body.attachmentDataUrl) {
          return jsonResponse({ error: 'Provide submission answer text or an attachment.' }, 400);
        }
        const submission = await dbStore.submitAssignment(
          assignmentId,
          { uid: auth.ctx.uid, studentId: auth.ctx.studentId ?? null, displayName: auth.ctx.displayName },
          {
            submissionText,
            attachmentUrl,
            attachmentDataUrl: body.attachmentDataUrl || null,
          }
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'ASSIGNMENT_SUBMITTED',
          targetPath: `assignments/${assignmentId}/submissions/${submission.submissionId}`,
          branchId: auth.ctx.branchId,
        });
        return jsonResponse({ submitted: true, submission }, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to submit assignment.' }, sc);
      }
    }

    const asgDelMatch = path.match(/^\/api\/assignments\/([^/]+)$/);
    if (method === 'DELETE' && asgDelMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const deleted = await dbStore.deleteAssignment(decodeURIComponent(asgDelMatch[1]));
      if (!deleted) return jsonResponse({ error: 'Assignment not found.' }, 404);
      return jsonResponse({ deleted: true });
    }

    // =========================================================================
    // PHASE 6: 56 VIRTUAL SCIENCE & MATHEMATICS LAB SIMULATIONS
    // =========================================================================

    if (method === 'GET' && path === '/api/simulations') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const sp = url.searchParams;
      const result = await dbStore.listSimulations(
        { role: auth.ctx.role, uid: auth.ctx.uid },
        {
          subject: sp.get('subject') || undefined,
          classRange: sp.get('classRange') || undefined,
          board: sp.get('board') || undefined,
          mode: sp.get('mode') || undefined,
          difficulty: sp.get('difficulty') || undefined,
          search: sp.get('search') || undefined,
        }
      );
      return jsonResponse(result);
    }

    if (method === 'POST' && path === '/api/simulations') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<{
          title?: string;
          subject?: 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics';
          classRange?: string;
          board?: string;
          topic?: string;
          difficulty?: 'Beginner' | 'Intermediate' | 'Advanced';
          mode?: '2D' | '3D';
          engineType?: string;
          rendererKey?: string;
          duration?: string;
          description?: string;
          formula?: string;
          instructions?: string[];
          conclusion?: string;
          controls?: Array<{
            key: string;
            label: string;
            min: number;
            max: number;
            step: number;
            defaultValue: number;
            unit: string;
          }>;
        }>(req);
        const title = String(body.title || '').trim();
        if (!title) {
          return jsonResponse({ error: 'Simulation title is required.' }, 400);
        }
        const subject = body.subject || 'Physics';
        if (!['Physics', 'Chemistry', 'Biology', 'Mathematics'].includes(subject)) {
          return jsonResponse({ error: 'Invalid simulation subject.' }, 400);
        }
        const simulation = await dbStore.createSimulation({
          title,
          subject,
          classRange: String(body.classRange || 'Class 10–12'),
          board: body.board,
          topic: body.topic,
          difficulty: body.difficulty,
          mode: body.mode,
          engineType: body.engineType,
          rendererKey: body.rendererKey,
          duration: body.duration,
          description: String(body.description || `Custom faculty ${subject} simulation.`),
          formula: body.formula,
          instructions: body.instructions,
          conclusion: body.conclusion,
          controls: body.controls,
        });
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'SIMULATION_CREATED',
          targetPath: `simulations/${simulation.simulationId}`,
          branchId: auth.ctx.branchId,
          details: simulation.title,
        });
        return jsonResponse({ created: true, simulation }, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to register simulation.' }, sc);
      }
    }

    if (method === 'GET' && path === '/api/simulations/observations') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const simulationId = url.searchParams.get('simulationId') || undefined;
      const observations = await dbStore.listSimulationObservations(
        { uid: auth.ctx.uid, role: auth.ctx.role },
        simulationId
      );
      return jsonResponse({ observations });
    }

    if (method === 'POST' && path === '/api/simulations/observations') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<{
          simulationId?: string;
          simId?: string;
          observationText?: string;
          parameters?: Record<string, number | string>;
        }>(req);
        const simulationId = String(body.simulationId || body.simId || '').trim();
        const observationText = String(body.observationText || '').trim();
        if (!simulationId || !observationText) {
          return jsonResponse({ error: 'simulationId and observationText are required.' }, 400);
        }
        const observation = await dbStore.saveSimulationObservation(
          simulationId,
          { uid: auth.ctx.uid, displayName: auth.ctx.displayName },
          { observationText, parameters: body.parameters }
        );
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'SIMULATION_OBSERVATION_SAVED',
          targetPath: `simulations/${observation.simulationId}/observations/${observation.obsId}`,
          branchId: auth.ctx.branchId,
        });
        return jsonResponse({ created: true, observation }, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to save lab observation.' }, sc);
      }
    }

    const simItemMatch = path.match(/^\/api\/simulations\/([^/]+)$/);
    if (method === 'GET' && simItemMatch) {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const simulation = await dbStore.getSimulationById(decodeURIComponent(simItemMatch[1]));
      if (!simulation) {
        return jsonResponse({ error: 'Simulation not found.' }, 404);
      }
      const isStaff =
        isAdminOrManagerRole(auth.ctx.role) || auth.ctx.role === 'teacher';
      if (!isStaff && (!simulation.enabled || !simulation.published)) {
        return jsonResponse({ error: 'This simulation is currently disabled or unpublished.' }, 403);
      }
      const observations = await dbStore.listSimulationObservations(
        { uid: auth.ctx.uid, role: auth.ctx.role },
        simulation.simulationId
      );
      return jsonResponse({ simulation, observations });
    }

    if (method === 'PATCH' && simItemMatch) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<
        Partial<{
          enabled: boolean;
          published: boolean;
          archived: boolean;
          title: string;
          description: string;
          formula: string;
        }>
      >(req);
      const simulation = await dbStore.updateSimulation(decodeURIComponent(simItemMatch[1]), body);
      if (!simulation) {
        return jsonResponse({ error: 'Simulation not found.' }, 404);
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SIMULATION_UPDATED',
        targetPath: `simulations/${simulation.simulationId}`,
        branchId: auth.ctx.branchId,
        details: `enabled=${simulation.enabled}, published=${simulation.published}`,
      });
      return jsonResponse({ updated: true, simulation });
    }

    // =========================================================================
    // PHASE 7: ANNOUNCEMENTS SCHEDULER, IN-APP NOTIFICATIONS & HOMEPAGE CMS
    // =========================================================================

    if (method === 'GET' && path === '/api/announcements') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const includeScheduled = url.searchParams.get('includeScheduled') === '1';
      const category = url.searchParams.get('category') || undefined;
      const branchId = url.searchParams.get('branchId') || undefined;
      const announcements = await dbStore.listAnnouncementsV2(
        { uid: auth.ctx.uid, role: auth.ctx.role, branchId: auth.ctx.branchId },
        { includeScheduled, category, branchId }
      );
      return jsonResponse({ announcements });
    }

    if (method === 'POST' && path === '/api/announcements') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'publish_announcements')) {
        return jsonResponse({ error: 'Your account lacks publish_announcements permission.' }, 403);
      }
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<{
          title?: string;
          category?: string;
          body?: string;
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
          notifyEmail?: boolean;
        }>(req);
        const effectiveBranch =
          auth.ctx.role === 'branch_manager' && auth.ctx.branchScope !== 'all'
            ? auth.ctx.branchId
            : body.branchId || 'all';
        const result = await dbStore.createAnnouncementV2(
          { uid: auth.ctx.uid, displayName: auth.ctx.displayName },
          {
            title: String(body.title || ''),
            category: body.category,
            body: String(body.body || ''),
            posterUrl: body.posterUrl,
            branchId: effectiveBranch,
            classLevel: body.classLevel,
            batchId: body.batchId,
            audience: body.audience,
            pinned: Boolean(body.pinned),
            publishStatus: body.publishStatus,
            publishAt: body.publishAt,
            eventDate: body.eventDate,
            expiresAt: body.expiresAt,
            ctaLabel: body.ctaLabel,
            ctaUrl: body.ctaUrl,
          }
        );

        let emailDeliveryStatus: 'skipped' | 'sent' | 'failed' | 'not_configured' = 'skipped';
        if (body.notifyEmail && result.recipientEmails.length > 0) {
          const emailRes = await sendResendEmail(env, {
            to: result.recipientEmails.slice(0, 50),
            subject: `[ERI] ${result.announcement.title}`,
            text: `${result.announcement.body}\n\nCategory: ${result.announcement.category}\nBranch: ${result.announcement.branchId}`,
          });
          emailDeliveryStatus = emailRes.status;
        }

        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'ANNOUNCEMENT_V2_CREATED',
          targetPath: `announcements_v2/${result.announcement.announcementId}`,
          branchId: effectiveBranch,
          details: `${result.announcement.title} (notified=${result.notifiedCount})`,
        });
        return jsonResponse(
          {
            created: true,
            announcement: result.announcement,
            notifiedCount: result.notifiedCount,
            whatsappShareText: result.whatsappShareText,
            emailDeliveryStatus,
          },
          201
        );
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to create announcement.' }, sc);
      }
    }

    const annV2Match = path.match(/^\/api\/announcements\/([^/]+)$/);
    if (method === 'PATCH' && annV2Match) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      if (auth.ctx.role === 'teacher' && !hasPermission(auth.ctx, 'publish_announcements')) {
        return jsonResponse({ error: 'Your account lacks publish_announcements permission.' }, 403);
      }
      const dbStore = await requireDb();
      const body = await readJsonBody<
        Partial<{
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
      >(req);
      const announcement = await dbStore.updateAnnouncementV2(decodeURIComponent(annV2Match[1]), body);
      if (!announcement) {
        return jsonResponse({ error: 'Announcement not found.' }, 404);
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ANNOUNCEMENT_V2_UPDATED',
        targetPath: `announcements_v2/${announcement.announcementId}`,
        branchId: auth.ctx.branchId,
        details: announcement.title,
      });
      return jsonResponse({ updated: true, announcement });
    }

    if (method === 'DELETE' && annV2Match) {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const announcementId = decodeURIComponent(annV2Match[1]);
      const deleted = await dbStore.deleteAnnouncementV2(announcementId);
      if (!deleted) {
        return jsonResponse({ error: 'Announcement not found.' }, 404);
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'ANNOUNCEMENT_V2_ARCHIVED',
        targetPath: `announcements_v2/${announcementId}`,
        branchId: auth.ctx.branchId,
      });
      return jsonResponse({ deleted: true });
    }

    if (method === 'GET' && path === '/api/in-app-notifications') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const unreadOnly = url.searchParams.get('unreadOnly') === '1';
      return jsonResponse(await dbStore.listInAppNotifications(auth.ctx.uid, unreadOnly));
    }

    if (method === 'POST' && path === '/api/in-app-notifications/read') {
      const auth = await requireAuth();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<{ notifIds?: string[] | 'all' }>(req).catch(
        () => ({} as { notifIds?: string[] | 'all' })
      );
      return jsonResponse(await dbStore.markInAppNotificationsRead(auth.ctx.uid, body?.notifIds));
    }

    if (method === 'GET' && path === '/api/cms/items') {
      const dbStore = await requireDb();
      const sectionType = url.searchParams.get('sectionType') || undefined;
      let includeDrafts = false;
      if (url.searchParams.get('includeDrafts') === '1') {
        const resolved = await resolveRequestAuth(req, env, store);
        if (
          resolved.ok &&
          resolved.ctx &&
          isAdminOrManagerRole(resolved.ctx.role)
        ) {
          includeDrafts = true;
        }
      }
      return jsonResponse({ items: await dbStore.listSiteCmsItems(sectionType, includeDrafts) });
    }

    if (method === 'POST' && path === '/api/cms/items') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const body = await readJsonBody<{
          sectionType?: 'testimonial' | 'event' | 'gallery' | 'faq' | 'important_link';
          title?: string;
          subtitle?: string;
          body?: string;
          meta?: Record<string, string | number | boolean>;
          imageUrl?: string;
          linkUrl?: string;
          published?: boolean;
          sortOrder?: number;
        }>(req);
        if (!body.sectionType) {
          return jsonResponse({ error: 'sectionType is required.' }, 400);
        }
        const item = await dbStore.createSiteCmsItem({
          sectionType: body.sectionType,
          title: String(body.title || ''),
          subtitle: body.subtitle,
          body: body.body,
          meta: body.meta,
          imageUrl: body.imageUrl,
          linkUrl: body.linkUrl,
          published: body.published,
          sortOrder: body.sortOrder,
        });
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'CMS_ITEM_CREATED',
          targetPath: `site_cms_items/${item.itemId}`,
          branchId: auth.ctx.branchId,
          details: `${item.sectionType}: ${item.title}`,
        });
        return jsonResponse({ created: true, item }, 201);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to create CMS item.' }, sc);
      }
    }

    const cmsItemMatch = path.match(/^\/api\/cms\/items\/([^/]+)$/);
    if (method === 'PATCH' && cmsItemMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const itemId = decodeURIComponent(cmsItemMatch[1]);
        const body = await readJsonBody<
          Partial<{
            title: string;
            subtitle: string;
            body: string;
            imageUrl: string;
            linkUrl: string;
            published: boolean;
            sortOrder: number;
            meta: Record<string, string | number | boolean>;
          }>
        >(req);
        const item = await dbStore.updateSiteCmsItem(itemId, body);
        if (!item) {
          return jsonResponse({ error: 'CMS item not found.' }, 404);
        }
        await dbStore.writeAuditLog({
          actorUid: auth.ctx.uid,
          actorRole: auth.ctx.role,
          action: 'CMS_ITEM_UPDATED',
          targetPath: `site_cms_items/${item.itemId}`,
          branchId: auth.ctx.branchId,
          details: item.title,
        });
        return jsonResponse({ updated: true, item });
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse({ error: err instanceof Error ? err.message : 'Unable to update CMS item.' }, sc);
      }
    }

    if (method === 'DELETE' && cmsItemMatch) {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const itemId = decodeURIComponent(cmsItemMatch[1]);
      const deleted = await dbStore.deleteSiteCmsItem(itemId);
      if (!deleted) {
        return jsonResponse({ error: 'CMS item not found.' }, 404);
      }
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'CMS_ITEM_DELETED',
        targetPath: `site_cms_items/${itemId}`,
        branchId: auth.ctx.branchId,
      });
      return jsonResponse({ deleted: true });
    }

    if (method === 'GET' && path === '/api/site/visibility') {
      const dbStore = await requireDb();
      return jsonResponse({ sections: await dbStore.listSiteSectionVisibility() });
    }

    if (method === 'PUT' && path === '/api/site/visibility') {
      const auth = await requireAdminOrManager();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      const body = await readJsonBody<{
        sections?: Array<{ sectionKey: string; visible: boolean; sortOrder?: number; label?: string }>;
      }>(req);
      if (!Array.isArray(body?.sections) || body.sections.length === 0) {
        return jsonResponse({ error: 'sections array is required.' }, 400);
      }
      const sections = await dbStore.updateSiteSectionVisibility(body.sections);
      await dbStore.writeAuditLog({
        actorUid: auth.ctx.uid,
        actorRole: auth.ctx.role,
        action: 'SITE_VISIBILITY_UPDATED',
        targetPath: 'site_section_visibility',
        branchId: auth.ctx.branchId,
        details: `${sections.length} section states saved`,
      });
      return jsonResponse({ updated: true, sections });
    }

    // =========================================================================
    // PHASE 8: DATE-FILTERED ANALYTICS & CSV EXPORTS (ROLE-SCOPED)
    // =========================================================================

    if (method === 'GET' && path === '/api/analytics/overview') {
      const auth = await requireStaffOrAdmin();
      if (auth instanceof Response) return auth;
      const dbStore = await requireDb();
      try {
        const from = url.searchParams.get('from')?.trim() || undefined;
        const to = url.searchParams.get('to')?.trim() || undefined;
        const branchId = url.searchParams.get('branchId')?.trim() || undefined;
        const overview = await dbStore.getAnalyticsOverview(
          { role: auth.ctx.role, branchId: auth.ctx.branchId, branchScope: auth.ctx.branchScope },
          { from, to, branchId }
        );
        return jsonResponse(overview);
      } catch (err) {
        const sc = (err as { statusCode?: number })?.statusCode || 400;
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'Unable to load analytics overview.' },
          sc
        );
      }
    }

    return jsonResponse({ error: `API route not found: ${method} ${path}` }, 404);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Internal server error.';
    const isDbUnbound = msg.includes('not configured') || msg.includes('binding');
    const status = msg.includes('already') ? 409 : isDbUnbound ? 503 : 400;
    return jsonResponse(
      isDbUnbound ? { error: msg, code: 'D1_NOT_BOUND' } : { error: msg },
      status
    );
  }
}
