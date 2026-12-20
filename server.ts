import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { DecodedIdToken, getAuth } from 'firebase-admin/auth';
import { GoogleGenAI, Type } from '@google/genai';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  computeLockoutDurationMs,
  escapeHtmlText,
  generateCsrfToken,
  generateNumericOtp,
  generateResetToken,
  getDefaultPermissionsForRole,
  hashOtpCode,
  hashPassword,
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
  runExpressIntegrationsHealthCheck,
  sendAdminAlertEmail,
  sendOtpEmail,
  sendPasswordChangedSecurityEmail,
  sendResendEmail,
  sha256Hex,
  signSessionToken,
  SlidingWindowRateLimiter,
  timingSafeEqualStr,
  validatePasswordStrength,
  verifyOtpHash,
  verifyPassword,
  verifySessionToken,
} from './server/security';
import {
  AdmissionStatusValue,
  AuthAccountRow,
  EriServerStore,
  ServerBranchId,
  ServerBranchScope,
  ServerRole,
} from './server/store';
import { validateTimetableTimes } from './shared/timetableUtils';
import { resolveAnalyticsDateWindow } from './shared/analyticsUtils';
import { computeSessionTtlSeconds, isMultiDeviceRole } from './shared/sessionUtils';
import {
  isBlockedAccountStatus,
  resolveTeacherLifecycleAction,
  sanitizeTeacherPermissions,
  TEACHER_PERMISSION_CATALOG,
} from './shared/teacherPermissions';
import { canActorManageVideo, isSafeVideoUrl } from './shared/videoUtils';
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
} from './shared/notesUtils';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
  firestoreDatabaseId?: string;
};

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });
const adminAuth = getAuth(adminApp);

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

export interface AuthenticatedContext {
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

interface AuthedRequest extends Request {
  authUser?: DecodedIdToken;
  authCtx?: AuthenticatedContext;
}

export function verifyRazorpayHmac(payload: string, signature: string, secret: string): boolean {
  if (!payload || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const sigBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== sigBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, sigBuf);
}

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  const parts = header.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function isOriginAllowedForCookieMutation(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    return Boolean(hostHeader && parsed.host === hostHeader);
  } catch {
    return false;
  }
}

function timingSafeMatchString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function ensureHttpsForPasswordAuth(req: Request, res: Response): boolean {
  const xfProtoRaw = req.headers['x-forwarded-proto'];
  const xfProto = Array.isArray(xfProtoRaw) ? xfProtoRaw[0] : xfProtoRaw;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(':')[0]
    .toLowerCase();
  const isLocalHost =
    hostHeader === 'localhost' || hostHeader === '127.0.0.1' || hostHeader === '[::1]' || hostHeader === '::1';
  if (xfProto === 'http' && !isLocalHost) {
    res.status(403).json({ error: 'Passwords must be submitted over HTTPS.' });
    return false;
  }
  if (!isLocalHost && process.env.NODE_ENV === 'production' && !req.secure && xfProto !== 'https') {
    res.status(403).json({ error: 'Passwords must be submitted over HTTPS.' });
    return false;
  }
  return true;
}

function toSafeBranch(raw: string | undefined): ServerBranchId {
  const val = String(raw || '').toLowerCase();
  if (val.includes('allalpatti')) return 'allalpatti';
  if (val.includes('online') || val.includes('global') || val.includes('igcse')) return 'online-global';
  return 'sobhan';
}

function maskIdentifierForLog(raw: string | undefined | null): string | null {
  const val = String(raw || '').trim();
  if (!val) return null;
  if (val.includes('@')) return maskEmailAddress(val);
  const digits = val.replace(/\D/g, '');
  if (digits.length >= 6) return maskPhoneNumber(val);
  return `${val.slice(0, 2)}***`;
}

function getExpressClientIp(req: Request): string {
  const xf = req.headers['x-forwarded-for'];
  const firstXf = Array.isArray(xf) ? xf[0] : xf?.split(',')[0];
  return (firstXf || req.ip || req.socket.remoteAddress || 'unknown').trim().slice(0, 128);
}

function getExpressUserAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  return ua ? String(ua).slice(0, 240) : null;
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

function setSessionCookie(
  res: Response,
  req: Request,
  token: string,
  csrfToken = generateCsrfToken(),
  ttlSecondsOverride?: number | null
): string {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const defaultTtl = Math.max(1, Math.min(168, Number(process.env.SESSION_TTL_HOURS || 24))) * 3600;
  const maxAgePart =
    ttlSecondsOverride === null
      ? ''
      : `; Max-Age=${
          ttlSecondsOverride ? Math.max(3600, Math.min(7 * 24 * 3600, ttlSecondsOverride)) : defaultTtl
        }`;
  const suffix = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  res.setHeader('Set-Cookie', [
    `eri_session=${encodeURIComponent(token)}; Path=/; HttpOnly${maxAgePart}; ${suffix}`,
    `eri_csrf=${encodeURIComponent(csrfToken)}; Path=/${maxAgePart}; ${suffix}`,
  ]);
  return csrfToken;
}

function setCsrfOnlyCookie(res: Response, req: Request, csrfToken = generateCsrfToken()): string {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const ttlSec = Math.max(1, Math.min(168, Number(process.env.SESSION_TTL_HOURS || 24))) * 3600;
  const suffix = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  res.setHeader('Set-Cookie', `eri_csrf=${encodeURIComponent(csrfToken)}; Path=/; Max-Age=${ttlSec}; ${suffix}`);
  return csrfToken;
}

function clearSessionCookie(res: Response, req: Request) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const suffix = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  res.setHeader('Set-Cookie', [
    `eri_session=; Path=/; HttpOnly; Max-Age=0; ${suffix}`,
    `eri_csrf=; Path=/; Max-Age=0; ${suffix}`,
  ]);
}

function isSafePublicUrlOrAssetPath(raw: string): boolean {
  const val = raw.trim();
  if (!val) return true;
  if (val.startsWith('/assets/') || val.startsWith('/uploads/') || val.startsWith('/api/media/')) {
    return !val.includes('..');
  }
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const ALLOWED_MEDIA_SPECS: Record<string, { ext: string; folder: 'videos' | 'materials' | 'thumbnails'; maxBytes: number }> = {
  'video/mp4': { ext: 'mp4', folder: 'videos', maxBytes: 500 * 1024 * 1024 },
  'video/webm': { ext: 'webm', folder: 'videos', maxBytes: 500 * 1024 * 1024 },
  'video/quicktime': { ext: 'mov', folder: 'videos', maxBytes: 500 * 1024 * 1024 },
  'image/jpeg': { ext: 'jpg', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'image/jpg': { ext: 'jpg', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'image/png': { ext: 'png', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'image/webp': { ext: 'webp', folder: 'thumbnails', maxBytes: 5 * 1024 * 1024 },
  'application/pdf': { ext: 'pdf', folder: 'materials', maxBytes: 25 * 1024 * 1024 },
};

const MEDIA_EXT_TO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

function resolveMediaUploadSpec(rawMime: string, rawFileName: string, requestedFolder?: string) {
  const cleanMime = rawMime.split(';')[0].trim().toLowerCase();
  const cleanName = String(rawFileName || '').trim();
  const nameExt = cleanName.includes('.') ? cleanName.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  if (nameExt && ['svg', 'html', 'htm', 'js', 'mjs', 'cjs', 'exe', 'sh', 'php'].includes(nameExt)) {
    return null;
  }
  const spec = ALLOWED_MEDIA_SPECS[cleanMime];
  if (!spec) return null;
  if (nameExt) {
    const extMime = MEDIA_EXT_TO_MIME[nameExt];
    if (!extMime) return null;
    if (extMime.split('/')[0] !== cleanMime.split('/')[0]) return null;
  }
  const folder: 'videos' | 'materials' | 'thumbnails' =
    requestedFolder === 'videos' || requestedFolder === 'materials' || requestedFolder === 'thumbnails'
      ? requestedFolder
      : spec.folder;
  return { mime: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime, ext: spec.ext, folder, maxBytes: spec.maxBytes };
}

function parseHttpByteRange(
  rangeHeader: string | undefined,
  totalSize: number
): { kind: 'none' } | { kind: 'invalid' } | { kind: 'range'; start: number; end: number } {
  if (!rangeHeader) return { kind: 'none' };
  const raw = rangeHeader.trim();
  if (!raw.startsWith('bytes=') || raw.includes(',')) return { kind: 'invalid' };
  const spec = raw.slice('bytes='.length).trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return { kind: 'invalid' };
  const startPart = spec.slice(0, dashIdx).trim();
  const endPart = spec.slice(dashIdx + 1).trim();
  if (!startPart && !endPart) return { kind: 'invalid' };
  if (totalSize <= 0) return { kind: 'invalid' };

  if (!startPart) {
    const suffixLen = Number(endPart);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return { kind: 'invalid' };
    const start = Math.max(0, totalSize - suffixLen);
    return { kind: 'range', start, end: totalSize - 1 };
  }
  const start = Number(startPart);
  const end = endPart ? Number(endPart) : totalSize - 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= totalSize) {
    return { kind: 'invalid' };
  }
  return { kind: 'range', start, end: Math.min(end, totalSize - 1) };
}

function extractMultipartSingleFile(
  bodyBuf: Buffer,
  contentTypeHeader: string
): { filename: string; mimeType: string; data: Buffer; folder?: string } | null {
  const bMatch = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = bMatch?.[1] || bMatch?.[2];
  if (!boundary) return null;
  const sep = Buffer.from(`--${boundary}`);
  let pos = bodyBuf.indexOf(sep);
  let extractedFile: { filename: string; mimeType: string; data: Buffer } | null = null;
  let folderVal: string | undefined;

  while (pos !== -1) {
    const partStart = pos + sep.length;
    if (bodyBuf.subarray(partStart, partStart + 2).equals(Buffer.from('--'))) break;
    const headerStart = bodyBuf[partStart] === 13 && bodyBuf[partStart + 1] === 10 ? partStart + 2 : partStart;
    const headerEnd = bodyBuf.indexOf(Buffer.from('\r\n\r\n'), headerStart);
    if (headerEnd === -1) break;
    const headersText = bodyBuf.subarray(headerStart, headerEnd).toString('utf8');
    const dataStart = headerEnd + 4;
    const nextBoundary = bodyBuf.indexOf(sep, dataStart);
    if (nextBoundary === -1) break;
    const dataEnd = nextBoundary >= 2 && bodyBuf[nextBoundary - 2] === 13 && bodyBuf[nextBoundary - 1] === 10
      ? nextBoundary - 2
      : nextBoundary;
    const partData = bodyBuf.subarray(dataStart, dataEnd);
    const nameMatch = headersText.match(/name="([^"]+)"/i);
    const fieldName = nameMatch?.[1] || '';
    if (fieldName === 'folder') {
      folderVal = partData.toString('utf8').trim();
    } else if (fieldName === 'file' || /filename="/i.test(headersText)) {
      const fnMatch = headersText.match(/filename="([^"]*)"/i);
      const ctMatch = headersText.match(/content-type:\s*([^\r\n;]+)/i);
      extractedFile = {
        filename: path.basename(fnMatch?.[1] || 'upload.bin'),
        mimeType: (ctMatch?.[1] || 'application/octet-stream').trim().toLowerCase(),
        data: partData,
      };
    }
    pos = nextBoundary;
  }
  return extractedFile ? { ...extractedFile, folder: folderVal } : null;
}

function saveUploadedPosterImage(dataUrl: string): string {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Only PNG, JPEG, or WEBP base64 image uploads are permitted.');
  }
  const mime = match[1];
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const buf = Buffer.from(match[2], 'base64');
  if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) {
    throw new Error('Uploaded image must be between 1 byte and 4 MB.');
  }
  const uploadDir = path.resolve(process.cwd(), 'public', 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const filename = `eri_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const targetPath = path.resolve(uploadDir, filename);
  if (!targetPath.startsWith(uploadDir + path.sep)) {
    throw new Error('Invalid upload target path.');
  }
  fs.writeFileSync(targetPath, buf);
  return `/uploads/${filename}`;
}

export function createServerApp(options?: {
  dbPath?: string;
  verifyFirebaseToken?: (idToken: string) => Promise<DecodedIdToken>;
}) {
  const app = express();
  const verifyFirebaseToken = options?.verifyFirebaseToken || ((idToken: string) => adminAuth.verifyIdToken(idToken));
  const store = new EriServerStore(options?.dbPath);
  const limiter = new SlidingWindowRateLimiter();
  const uploadDir = path.resolve(process.cwd(), 'public', 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });

  // Raw body capture for Razorpay webhook signature verification (even while disabled in Phase 2)
  app.use('/api/payments/razorpay/webhook', express.raw({ type: 'application/json', limit: '2mb' }));
  app.use(express.json({ limit: '16mb' }));
  app.use('/uploads', express.static(uploadDir));

  const checkRateLimit = (req: Request, res: Response, scope: string, max: number, windowMs: number): boolean => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = limiter.check(`${scope}:${ip}`, max, windowMs);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Please try again in ${result.retryAfterSec} seconds.`,
        retryAfterSec: result.retryAfterSec,
      });
      return false;
    }
    return true;
  };

  async function resolveRequestAuth(req: AuthedRequest): Promise<{
    ok: boolean;
    status: number;
    code?: string;
    error?: string;
    ctx?: AuthenticatedContext;
    decoded?: DecodedIdToken;
  }> {
    const authHeader = req.headers.authorization || '';
    let token = '';
    let usedCookie = false;

    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    } else {
      const cookieTok = parseCookie(req.headers.cookie, 'eri_session');
      if (cookieTok) {
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
          if (!isOriginAllowedForCookieMutation(req)) {
            return { ok: false, status: 403, error: 'Cross-origin cookie mutation rejected.' };
          }
          const csrfCookie = parseCookie(req.headers.cookie, 'eri_csrf') || '';
          const csrfHeader = String(req.headers['x-csrf-token'] || '');
          if (csrfCookie.length < 16 || !timingSafeMatchString(csrfCookie, csrfHeader)) {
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

    // 1. Check server-issued ERI session token
    const sessionPayload = verifySessionToken(token);
    if (sessionPayload) {
      const account = store.getAccountByUid(sessionPayload.uid);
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
        const sessionRow = store.getUserSessionById(sessionPayload.sid);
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
        store.touchUserSession(sessionPayload.sid);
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

    // 2. Verify Firebase ID Token (Google / Email Link providers; phone OTP disabled)
    try {
      const decoded = await verifyFirebaseToken(token);
      if (!decoded.email_verified) {
        return { ok: false, status: 403, error: 'Verified email authentication required.' };
      }

      const existingAcc =
        store.getAccountByUid(decoded.uid) ||
        (decoded.email ? store.getAccountByEmail(decoded.email) : null);

      if (existingAcc && (isBlockedAccountStatus(existingAcc.account_status) || existingAcc.admission_status === 'Inactive')) {
        return { ok: false, status: 403, error: 'Account is suspended, deactivated, or archived.' };
      }

      const isBootstrapAdmin =
        Boolean(decoded.email_verified) && decoded.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;

      const resolvedRole: ServerRole =
        isBootstrapAdmin && (!existingAcc || isAnyAdminRole(existingAcc.role))
          ? 'super_admin'
          : existingAcc?.role || 'student';
      const resolvedBranchId: ServerBranchId = existingAcc?.branch_id || 'sobhan';
      const resolvedBranchScope: ServerBranchScope =
        resolvedRole === 'super_admin'
          ? 'all'
          : resolvedRole === 'admin'
          ? existingAcc?.branch_scope || 'all'
          : existingAcc?.branch_scope || 'none';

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

  async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization || '';
    const cookieTok = parseCookie(req.headers.cookie, 'eri_session');
    if (!authHeader.startsWith('Bearer ') && !cookieTok) {
      return res.status(401).json({ error: 'Missing Bearer authentication token or session cookie.' });
    }
    const resolved = await resolveRequestAuth(req);
    if (!resolved.ok || !resolved.ctx) {
      return res.status(resolved.status).json({
        error: resolved.error || 'Unauthorized',
        ...(resolved.code ? { code: resolved.code } : {}),
      });
    }
    req.authUser = resolved.decoded;
    req.authCtx = resolved.ctx;
    return next();
  }

  async function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
    await requireAuth(req, res, () => {
      if (!isSuperAdminRole(req.authCtx?.role)) {
        return res.status(403).json({ error: 'Super Administrator privileges required.' });
      }
      return next();
    });
  }

  async function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
    await requireAuth(req, res, () => {
      if (!isAnyAdminRole(req.authCtx?.role)) {
        return res.status(403).json({ error: 'Administrator privileges required.' });
      }
      return next();
    });
  }

  async function requireAdminOrManager(req: AuthedRequest, res: Response, next: NextFunction) {
    await requireAuth(req, res, () => {
      if (!isAdminOrManagerRole(req.authCtx?.role)) {
        return res.status(403).json({ error: 'Administrator or Branch Manager privileges required.' });
      }
      return next();
    });
  }

  async function requireStaffOrAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
    await requireAuth(req, res, () => {
      if (!isAdminOrManagerRole(req.authCtx?.role) && req.authCtx?.role !== 'teacher') {
        return res.status(403).json({ error: 'Staff or Administrator privileges required.' });
      }
      return next();
    });
  }

  function requireStaffWithPermission(permission: string) {
    return async (req: AuthedRequest, res: Response, next: NextFunction) => {
      await requireStaffOrAdmin(req, res, () => {
        if (req.authCtx?.role === 'teacher' && !hasPermission(req.authCtx, permission)) {
          return res.status(403).json({ error: `Your account lacks ${permission} permission.` });
        }
        return next();
      });
    };
  }

  function hasPermission(ctx: AuthenticatedContext | undefined, permission: string): boolean {
    if (!ctx) return false;
    if (isAnyAdminRole(ctx.role) || ctx.permissions.includes('*')) return true;
    return ctx.permissions.includes(permission);
  }

  // =========================================================================
  // HEALTH & INTEGRATION STATUS
  // =========================================================================

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'eri-edtech-api',
      firebaseProjectId: firebaseConfig.projectId,
    });
  });

  app.get('/api/integrations/status', requireStaffOrAdmin, (_req, res) => {
    const razorpayEnabled = process.env.RAZORPAY_ENABLED === 'true';
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      razorpayConfigured: Boolean(
        razorpayEnabled && process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()
      ),
      razorpayEnabled,
      razorpayWebhookConfigured: Boolean(razorpayEnabled && process.env.RAZORPAY_WEBHOOK_SECRET?.trim()),
      whatsappConfigured: Boolean(
        process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim()
      ),
      livekitConfigured: Boolean(
        process.env.LIVEKIT_URL?.trim() &&
          process.env.LIVEKIT_API_KEY?.trim() &&
          process.env.LIVEKIT_API_SECRET?.trim()
      ),
      emailOtpEnabled: true,
      emailOtpConfigured: isEmailOtpConfigured(),
      emailNotificationsConfigured: isEmailNotificationConfigured(),
    });
  });

  app.get('/api/admin/integrations/health', requireSuperAdmin, async (req: AuthedRequest, res) => {
    const probeLive = req.query.live === 'true';
    const report = await runExpressIntegrationsHealthCheck({
      probeLive,
      firebaseProjectId: firebaseConfig.projectId,
      checkDatabase: () => {
        const t0 = Date.now();
        try {
          const row = store.db.prepare('SELECT COUNT(*) AS cnt FROM auth_accounts').get() as { cnt: number };
          return {
            ok: true,
            detail: `SQLite query succeeded (${Number(row?.cnt || 0)} auth account(s)).`,
            latencyMs: Date.now() - t0,
          };
        } catch (err) {
          return {
            ok: false,
            detail: err instanceof Error ? err.message : 'SQLite query failed',
            latencyMs: Date.now() - t0,
          };
        }
      },
    });
    return res.json(report);
  });

  app.post('/api/admin/integrations/health/probe', requireSuperAdmin, async (req: AuthedRequest, res) => {
    const report = await runExpressIntegrationsHealthCheck({
      probeLive: true,
      firebaseProjectId: firebaseConfig.projectId,
      checkDatabase: () => {
        const t0 = Date.now();
        try {
          const row = store.db.prepare('SELECT COUNT(*) AS cnt FROM auth_accounts').get() as { cnt: number };
          return {
            ok: true,
            detail: `SQLite query succeeded (${Number(row?.cnt || 0)} auth account(s)).`,
            latencyMs: Date.now() - t0,
          };
        } catch (err) {
          return {
            ok: false,
            detail: err instanceof Error ? err.message : 'SQLite query failed',
            latencyMs: Date.now() - t0,
          };
        }
      },
    });
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'ADMIN_INTEGRATION_HEALTH_PROBE',
      targetPath: 'admin/integrations/health',
      branchId: 'all',
      details: `Overall: ${report.overall}`,
    });
    return res.json(report);
  });

  app.post('/api/admin/email/test', requireSuperAdmin, async (req: AuthedRequest, res) => {
    const recipient = process.env.ADMIN_ALERT_EMAIL?.trim();
    if (!isEmailNotificationConfigured() || !recipient) {
      return res.status(503).json({
        error: 'Resend email alerts are not fully configured (RESEND_API_KEY, NOTIFY_FROM_EMAIL, ADMIN_ALERT_EMAIL).',
      });
    }
    const result = await sendResendEmail({
      to: [recipient],
      subject: '[ERI] Integration Health Verification Email',
      text: `Verified Resend delivery from Education Revolution Institute backend at ${new Date().toISOString()}. Triggered by ${req.authCtx!.uid}.`,
    });
    if (result.status !== 'sent' || !result.id) {
      return res.status(502).json({
        sent: false,
        error: result.error || 'Resend rejected the test email.',
      });
    }
    return res.json({ sent: true, messageId: result.id });
  });

  // Public safe capability probe for Registration / Login screens (no secrets exposed)
  app.get('/api/auth/capabilities', (_req, res) => {
    const razorpayEnabled = Boolean(
      process.env.RAZORPAY_ENABLED === 'true' &&
        process.env.RAZORPAY_KEY_ID?.trim() &&
        process.env.RAZORPAY_KEY_SECRET?.trim()
    );
    res.json({
      emailOtpEnabled: true,
      emailOtpConfigured: isEmailOtpConfigured(),
      emailOtpPurposeOnly: ['activation', 'password_recovery'],
      publicStudentSelfRegistrationDisabled: true,
      adminAssistedResetEnabled: true,
      emailVerificationEnabled: true,
      emailNotificationsConfigured: isEmailNotificationConfigured(),
      razorpayEnabled,
      livekitEnabled: Boolean(
        process.env.LIVEKIT_URL?.trim() &&
          process.env.LIVEKIT_API_KEY?.trim() &&
          process.env.LIVEKIT_API_SECRET?.trim()
      ),
    });
  });

  app.get('/api/auth/csrf', (req, res) => {
    const existing = parseCookie(req.headers.cookie, 'eri_csrf');
    const token = existing && existing.length >= 16 ? existing : setCsrfOnlyCookie(res, req);
    return res.json({ csrfToken: token });
  });

  app.get('/api/auth/session', async (req: AuthedRequest, res) => {
    const resolved = await resolveRequestAuth(req);
    if (!resolved.ok || !resolved.ctx) {
      return res.status(resolved.status || 401).json({
        authenticated: false,
        error: resolved.error,
        ...(resolved.code ? { code: resolved.code } : {}),
      });
    }
    const acc = store.getAccountByUid(resolved.ctx.uid);
    return res.json({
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
  });

  app.post('/api/auth/logout', async (req: AuthedRequest, res) => {
    const resolved = await resolveRequestAuth(req);
    const revokeAll = req.body?.revokeAll === true;
    let singleRevoked = false;
    if (resolved.ok && resolved.ctx) {
      if (revokeAll) {
        store.db
          .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
          .run(store.nowIso(), resolved.ctx.uid);
        const count = store.revokeAllUserSessions(resolved.ctx.uid, {
          revokedByUid: resolved.ctx.uid,
          reason: 'logout_all',
        });
        store.recordLoginHistory({
          uid: resolved.ctx.uid,
          identifierMasked: maskIdentifierForLog(resolved.ctx.email || resolved.ctx.phoneNumber || resolved.ctx.uid),
          role: resolved.ctx.role,
          eventType: 'SESSION_REVOKED_ALL',
          method: 'session',
          success: true,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: `Revoked all active sessions via logout (${count} device record(s)).`,
        });
        store.writeAuditLog({
          actorUid: resolved.ctx.uid,
          actorRole: resolved.ctx.role,
          action: 'SESSION_REVOKED_ALL',
          targetPath: `users/${resolved.ctx.uid}`,
          branchId: resolved.ctx.branchId,
          details: `Revoked all active sessions across devices (${count} record(s)).`,
        });
      } else if (resolved.ctx.sessionId) {
        const result = store.revokeUserSessionById(resolved.ctx.sessionId, {
          uid: resolved.ctx.uid,
          revokedByUid: resolved.ctx.uid,
          reason: 'logout',
        });
        singleRevoked = result.revoked;
        store.recordLoginHistory({
          uid: resolved.ctx.uid,
          identifierMasked: maskIdentifierForLog(resolved.ctx.email || resolved.ctx.phoneNumber || resolved.ctx.uid),
          role: resolved.ctx.role,
          eventType: 'SESSION_LOGOUT',
          method: 'session',
          success: true,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: `Signed out current device (${result.session?.device_label || 'device'}).`,
        });
        store.writeAuditLog({
          actorUid: resolved.ctx.uid,
          actorRole: resolved.ctx.role,
          action: 'SESSION_LOGOUT',
          targetPath: `sessions/${resolved.ctx.sessionId}`,
          branchId: resolved.ctx.branchId,
          details: `Revoked current device session (${result.session?.device_label || 'device'}).`,
        });
      }
    }
    clearSessionCookie(res, req);
    return res.json({
      loggedOut: true,
      sessionsRevoked: Boolean(resolved.ok && resolved.ctx && (revokeAll || singleRevoked)),
    });
  });

  app.post('/api/auth/logout-all', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    store.db
      .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
      .run(store.nowIso(), ctx.uid);
    const revokedCount = store.revokeAllUserSessions(ctx.uid, {
      revokedByUid: ctx.uid,
      reason: 'logout_all',
    });
    store.recordLoginHistory({
      uid: ctx.uid,
      identifierMasked: maskIdentifierForLog(ctx.email || ctx.phoneNumber || ctx.uid),
      role: ctx.role,
      eventType: 'SESSION_REVOKED_ALL',
      method: 'session',
      success: true,
      ipAddress: getExpressClientIp(req),
      userAgent: getExpressUserAgent(req),
      details: `Logged out all devices (${revokedCount} active session record(s) revoked).`,
    });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'SESSION_REVOKED_ALL',
      targetPath: `users/${ctx.uid}`,
      branchId: ctx.branchId,
      details: `Logged out all devices and invalidated prior session tokens (${revokedCount} record(s)).`,
    });
    clearSessionCookie(res, req);
    return res.json({ loggedOut: true, sessionsRevoked: true, revokedCount });
  });

  app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const includeRevoked = req.query.includeRevoked === 'true';
    const sessions = store.listUserSessions(ctx.uid, ctx.sessionId, includeRevoked);
    return res.json({
      sessions,
      total: sessions.length,
      currentSessionId: ctx.sessionId || null,
    });
  });

  app.post('/api/auth/sessions/:sessionId/revoke', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const sessionId = String(req.params.sessionId || '').trim();
    if (!sessionId || !sessionId.startsWith('sess_')) {
      return res.status(400).json({ error: 'Invalid session identifier.' });
    }
    const existing = store.getUserSessionById(sessionId);
    if (!existing || existing.uid !== ctx.uid) {
      return res.status(404).json({ error: 'Active session not found.' });
    }
    const result = store.revokeUserSessionById(sessionId, {
      uid: ctx.uid,
      revokedByUid: ctx.uid,
      reason: sessionId === ctx.sessionId ? 'logout' : 'user_revoked',
    });
    if (result.revoked) {
      store.recordLoginHistory({
        uid: ctx.uid,
        identifierMasked: maskIdentifierForLog(ctx.email || ctx.phoneNumber || ctx.uid),
        role: ctx.role,
        eventType: 'SESSION_REVOKED',
        method: 'session',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: `Revoked own session (${result.session?.device_label || 'device'}).`,
      });
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'SESSION_REVOKED',
        targetPath: `sessions/${sessionId}`,
        branchId: ctx.branchId,
        details: `User revoked own device session (${result.session?.device_label || 'device'}).`,
      });
    }
    const isCurrent = Boolean(ctx.sessionId && sessionId === ctx.sessionId);
    if (isCurrent) {
      clearSessionCookie(res, req);
    }
    return res.json({
      revoked: result.revoked,
      alreadyRevoked: Boolean(existing.revoked_at),
      isCurrent,
    });
  });

  app.get('/api/admin/security/sessions', requireSuperAdmin, (req: AuthedRequest, res) => {
    const uid = typeof req.query.uid === 'string' ? req.query.uid.trim() : undefined;
    const role = typeof req.query.role === 'string' ? req.query.role.trim() : 'all';
    const includeRevoked = req.query.includeRevoked === 'true';
    const limit = Number(req.query.limit || 100);
    const sessions = store.listAdminSessions({ uid, role, includeRevoked, limit }, req.authCtx?.sessionId);
    return res.json({
      sessions,
      total: sessions.length,
      currentSessionId: req.authCtx?.sessionId || null,
    });
  });

  app.post('/api/admin/security/sessions/:sessionId/revoke', requireSuperAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const sessionId = String(req.params.sessionId || '').trim();
    if (!sessionId || !sessionId.startsWith('sess_')) {
      return res.status(400).json({ error: 'Invalid session identifier.' });
    }
    const existing = store.getUserSessionById(sessionId);
    if (!existing) {
      return res.status(404).json({ error: 'Session not found.' });
    }
    const result = store.revokeUserSessionById(sessionId, {
      revokedByUid: ctx.uid,
      reason: 'admin_revoked',
    });
    if (result.revoked) {
      const targetAcc = store.getAccountByUid(existing.uid);
      store.recordLoginHistory({
        uid: existing.uid,
        identifierMasked: maskIdentifierForLog(targetAcc?.email || targetAcc?.phone_e164 || existing.uid),
        role: existing.role,
        eventType: 'SESSION_REVOKED_BY_ADMIN',
        method: 'admin_security',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: `Super Admin revoked session (${existing.device_label}).`,
      });
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'SESSION_REVOKED_BY_ADMIN',
        targetPath: `sessions/${sessionId}`,
        branchId: 'all',
        details: `Super Admin revoked ${existing.role} session on ${existing.device_label}.`,
      });
    }
    const isCurrent = Boolean(ctx.sessionId && sessionId === ctx.sessionId);
    if (isCurrent) {
      clearSessionCookie(res, req);
    }
    return res.json({
      revoked: result.revoked,
      alreadyRevoked: Boolean(existing.revoked_at),
      isCurrent,
    });
  });

  app.post('/api/admin/security/sessions/revoke-all', requireSuperAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const targetUidRaw = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
    const targetUid = targetUidRaw || ctx.uid;
    const targetAcc = store.getAccountByUid(targetUid);
    if (!targetAcc) {
      return res.status(404).json({ error: 'Target account not found.' });
    }
    store.db
      .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
      .run(store.nowIso(), targetUid);
    const revokedCount = store.revokeAllUserSessions(targetUid, {
      revokedByUid: ctx.uid,
      reason: targetUid === ctx.uid ? 'logout_all' : 'admin_revoked_all',
    });
    store.recordLoginHistory({
      uid: targetUid,
      identifierMasked: maskIdentifierForLog(targetAcc.email || targetAcc.phone_e164 || targetUid),
      role: targetAcc.role,
      eventType: 'SESSION_REVOKED_ALL',
      method: 'admin_security',
      success: true,
      ipAddress: getExpressClientIp(req),
      userAgent: getExpressUserAgent(req),
      details: `Revoked all sessions (${revokedCount} active record(s)) by Super Admin.`,
    });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'SESSION_REVOKED_ALL',
      targetPath: `users/${targetUid}`,
      branchId: 'all',
      details: `Super Admin revoked all sessions for ${targetAcc.role} (${revokedCount} record(s)).`,
    });
    const isCurrentUser = targetUid === ctx.uid;
    if (isCurrentUser) {
      clearSessionCookie(res, req);
    }
    return res.json({
      revoked: true,
      sessionsRevoked: true,
      targetUid,
      revokedCount,
      isCurrentUser,
    });
  });

  app.post('/api/auth/firebase-exchange', async (req: AuthedRequest, res) => {
    if (!checkRateLimit(req, res, 'firebase_exchange', 20, 15 * 60 * 1000)) return;
    const ipAddress = getExpressClientIp(req);
    const userAgent = getExpressUserAgent(req);
    try {
      const authHeader = req.headers.authorization || '';
      const bodyToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
      const rawIdToken = bodyToken || bearerToken;
      if (!rawIdToken) {
        return res.status(400).json({ error: 'Firebase ID token is required.' });
      }

      let decoded: DecodedIdToken;
      try {
        decoded = await verifyFirebaseToken(rawIdToken);
      } catch (err) {
        store.recordLoginHistory({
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
        return res.status(401).json({
          error: err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.',
        });
      }

      if (!decoded.email_verified || !decoded.email) {
        store.recordLoginHistory({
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
        return res.status(403).json({ error: 'Verified email authentication required.' });
      }

      const cleanEmail = decoded.email.toLowerCase();
      const existingAcc = store.getAccountByUid(decoded.uid) || store.getAccountByEmail(cleanEmail);
      const isBootstrapAdmin = cleanEmail === BOOTSTRAP_ADMIN_EMAIL;

      if (!existingAcc) {
        store.recordLoginHistory({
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
        return res.status(403).json({
          error: isBootstrapAdmin
            ? 'Super Admin account setup has not been completed yet.'
            : 'No active ERI account is registered for this email address. Public student self-registration is disabled.',
          code: isBootstrapAdmin ? 'ADMIN_SETUP_REQUIRED' : 'ACCOUNT_NOT_REGISTERED',
        });
      }

      if (
        isBlockedAccountStatus(existingAcc.account_status) ||
        existingAcc.admission_status === 'Inactive' ||
        existingAcc.admission_status === 'Rejected'
      ) {
        store.recordLoginHistory({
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
        return res.status(403).json({ error: 'This account is suspended or inactive. Contact institute administration.' });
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

      const shouldRemember = req.body?.rememberMe !== false;
      if (!existingAcc.email_verified || existingAcc.activation_status === 'pending_activation') {
        store.markEmailVerifiedFromFirebase(existingAcc.uid);
      }
      store.clearFailedLogins(existingAcc.uid);
      const isMulti = isMultiDeviceRole(resolvedRole);
      const tokenVersion = isMulti
        ? Number((store.getAccountByUid(existingAcc.uid) || existingAcc).token_version || 1)
        : store.rotateSessionTokenVersion(existingAcc.uid);
      const freshAcc = store.getAccountByUid(existingAcc.uid) || existingAcc;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      const sid = isMulti
        ? store.createUserSession({
            uid: freshAcc.uid,
            role: resolvedRole,
            tokenVersion,
            authMethod: 'firebase_google',
            ipAddress,
            userAgent,
            rememberMe: shouldRemember,
            ttlSeconds: serverTtlSeconds,
          }).sessionId
        : undefined;
      const token = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, token, undefined, cookieTtlSeconds);

      store.recordLoginHistory({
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
      store.writeAuditLog({
        actorUid: freshAcc.uid,
        actorRole: resolvedRole,
        action: 'FIREBASE_SESSION_EXCHANGED',
        targetPath: `users/${freshAcc.uid}`,
        branchId: freshAcc.branch_id,
        details: `Verified Firebase session synced for ${maskEmailAddress(cleanEmail)}.`,
      });

      const userPayload = sanitizeAccount(freshAcc);
      userPayload.role = resolvedRole;
      return res.json({
        exchanged: true,
        token,
        csrfToken,
        user: userPayload,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sync Firebase session.' });
    }
  });

  // =========================================================================
  // MODULE 1: ADMIN AUTHENTICATION (+91 7319785754 SUPER ADMIN)
  // =========================================================================

  app.get('/api/auth/admin/status', (_req, res) => {
    const initialized = store.hasInitializedAdmin(PRIMARY_ADMIN_E164);
    res.json({
      initialized,
      countryCode: '+91',
      maskedMobile: maskPhoneNumber(PRIMARY_ADMIN_E164),
      maskedAdminEmail: maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL),
      requiresVerification: true,
      methods: {
        emailOtp: isEmailOtpConfigured(),
        bootstrapKey: Boolean(process.env.ADMIN_BOOTSTRAP_KEY?.trim()),
        googleBootstrap: true,
      },
    });
  });

  app.post('/api/auth/admin/setup/request-otp', async (req, res) => {
    if (!checkRateLimit(req, res, 'admin_setup_otp', 5, 15 * 60 * 1000)) return;
    try {
      const { email, phoneNumber, countryCode = '+91' } = req.body as {
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
      };
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhoneRaw = String(phoneNumber || '').trim();
      if (!cleanEmail && !cleanPhoneRaw) {
        return res.status(400).json({
          error: 'Enter the authorized Super Admin Gmail address or mobile number.',
        });
      }
      if (cleanEmail && cleanEmail !== BOOTSTRAP_ADMIN_EMAIL) {
        return res.status(403).json({
          error: 'Initial setup verification is restricted to the authorized Super Admin Gmail account.',
        });
      }
      if (cleanPhoneRaw) {
        const normalized = normalizePhoneNumber(countryCode, cleanPhoneRaw);
        if (normalized.e164 !== PRIMARY_ADMIN_E164) {
          return res.status(403).json({
            error: 'Initial setup verification is restricted to the authorized Super Admin number.',
          });
        }
      }
      if (store.hasInitializedAdmin(PRIMARY_ADMIN_E164)) {
        return res.status(409).json({ error: 'Super Admin account is already initialized. Please sign in.' });
      }
      if (!isEmailOtpConfigured()) {
        return res.status(503).json({
          error:
            'Email OTP service (Resend) is not configured on the server. Set RESEND_API_KEY and NOTIFY_FROM_EMAIL, or use Continue with Google (educationrevolution90@gmail.com) or ADMIN_BOOTSTRAP_KEY.',
        });
      }
      const cooldown = store.getLatestOtpCooldownRemaining(PRIMARY_ADMIN_E164, 'admin_setup');
      if (cooldown > 0) {
        res.setHeader('Retry-After', String(cooldown));
        return res.status(429).json({
          error: `Please wait ${cooldown} seconds before requesting another setup OTP.`,
          retryAfterSec: cooldown,
        });
      }

      const challengeId = store.generateId('otp_adm');
      const otpCode = generateNumericOtp();
      const codeHash = hashOtpCode(challengeId, otpCode);
      const nowMs = Date.now();
      const ipHash = sha256Hex(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 24);

      store.invalidateAndInsertEmailOtp({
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

      const delivery = await sendOtpEmail({
        toEmail: BOOTSTRAP_ADMIN_EMAIL,
        recipientName: 'Chand Sir',
        otpCode,
        purpose: 'activation',
        roleLabel: 'Super Admin Setup',
      });
      if (delivery.status !== 'sent') {
        return res.status(502).json({
          error: delivery.error || 'Unable to send Super Admin setup OTP email via Resend.',
        });
      }

      store.writeAuditLog({
        actorUid: 'admin_super_7319785754',
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_SETUP_OTP_SENT',
        targetPath: 'admins/admin_super_7319785754',
        branchId: 'all',
        details: `Sent Super Admin bootstrap OTP to ${maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL)}.`,
      });

      return res.json({
        sent: true,
        challengeId,
        maskedEmail: maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL),
        expiresInSeconds: 300,
        cooldownSeconds: 60,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send admin setup OTP.' });
    }
  });

  app.post('/api/auth/admin/setup/verify-otp', async (req, res) => {
    if (!checkRateLimit(req, res, 'admin_setup_verify_otp', 10, 15 * 60 * 1000)) return;
    try {
      const { email, phoneNumber, countryCode = '+91', challengeId, otpCode } = req.body as {
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        challengeId?: string;
        otpCode?: string;
      };
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhoneRaw = String(phoneNumber || '').trim();
      if (!cleanEmail && !cleanPhoneRaw) {
        return res.status(400).json({
          error: 'Enter the authorized Super Admin Gmail address or mobile number.',
        });
      }
      if (cleanEmail && cleanEmail !== BOOTSTRAP_ADMIN_EMAIL) {
        return res.status(403).json({
          error: 'Initial setup verification is restricted to the authorized Super Admin Gmail account.',
        });
      }
      if (cleanPhoneRaw) {
        const normalized = normalizePhoneNumber(countryCode, cleanPhoneRaw);
        if (normalized.e164 !== PRIMARY_ADMIN_E164) {
          return res.status(403).json({
            error: 'Initial setup verification is restricted to the authorized Super Admin number.',
          });
        }
      }
      if (store.hasInitializedAdmin(PRIMARY_ADMIN_E164)) {
        return res.status(409).json({
          error: 'Super Admin account is already initialized. Please sign in.',
        });
      }
      const cleanChallengeId = String(challengeId || '').trim();
      const cleanOtp = String(otpCode || '').trim();
      if (!cleanChallengeId || !/^\d{6}$/.test(cleanOtp)) {
        return res.status(400).json({ error: 'Enter a valid 6-digit verification code.' });
      }

      const setupToken = generateResetToken();
      const ver = store.verifyEmailOtpChallenge({
        challengeId: cleanChallengeId,
        phoneE164: PRIMARY_ADMIN_E164,
        allowedPurposes: ['admin_setup'],
        verifyOtpFn: (id, storedHash) => verifyOtpHash(id, cleanOtp, storedHash),
        verificationToken: setupToken,
      });
      if (!ver.ok) {
        store.recordLoginHistory({
          uid: 'admin_super_7319785754',
          identifierMasked: maskIdentifierForLog(cleanEmail || BOOTSTRAP_ADMIN_EMAIL),
          role: 'super_admin',
          eventType: 'SUPER_ADMIN_SETUP_OTP_FAILED',
          method: 'email_otp',
          success: false,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: 'Super Admin setup OTP verification failed.',
        });
        return res.status(ver.status).json({ error: ver.error });
      }

      store.writeAuditLog({
        actorUid: 'admin_super_7319785754',
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_SETUP_OTP_VERIFIED',
        targetPath: 'admins/admin_super_7319785754',
        branchId: 'all',
        details: `Verified Super Admin setup OTP sent to ${maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL)}.`,
      });
      store.recordLoginHistory({
        uid: 'admin_super_7319785754',
        identifierMasked: maskIdentifierForLog(BOOTSTRAP_ADMIN_EMAIL),
        role: 'super_admin',
        eventType: 'SUPER_ADMIN_SETUP_OTP_VERIFIED',
        method: 'email_otp',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: 'Verified 6-digit setup OTP; permanent password setup unlocked.',
      });

      return res.json({
        verified: true,
        setupToken,
        maskedEmail: maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL),
        expiresInSeconds: 600,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify setup OTP.' });
    }
  });

  app.post('/api/auth/admin/setup', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'admin_setup', 5, 15 * 60 * 1000)) return;
    try {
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
      } = req.body as {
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
      };

      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhoneRaw = String(phoneNumber || '').trim();
      if (!cleanEmail && !cleanPhoneRaw) {
        return res.status(400).json({
          error: 'Enter the authorized Super Admin Gmail address or mobile number.',
        });
      }
      if (cleanEmail && cleanEmail !== BOOTSTRAP_ADMIN_EMAIL) {
        return res.status(403).json({
          error:
            'Public admin registration is disabled. Initial setup is restricted to the authorized Super Admin Gmail account.',
        });
      }
      if (cleanPhoneRaw) {
        const normalized = normalizePhoneNumber(countryCode, cleanPhoneRaw);
        if (normalized.e164 !== PRIMARY_ADMIN_E164) {
          return res.status(403).json({
            error:
              'Public admin registration is disabled. Initial setup is restricted to the authorized Super Admin number.',
          });
        }
      }
      if (store.hasInitializedAdmin(PRIMARY_ADMIN_E164)) {
        return res.status(409).json({
          error: 'Super Admin account is already initialized. Please sign in.',
        });
      }

      let bootstrapMethod = '';
      const configuredKey = process.env.ADMIN_BOOTSTRAP_KEY?.trim() || '';
      if (bootstrapKey?.trim() && configuredKey) {
        const a = Buffer.from(bootstrapKey.trim(), 'utf8');
        const b = Buffer.from(configuredKey, 'utf8');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          bootstrapMethod = 'bootstrap_key';
        }
      } else if (firebaseIdToken?.trim()) {
        try {
          const decoded = await adminAuth.verifyIdToken(firebaseIdToken.trim());
          if (decoded.email_verified && decoded.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
            bootstrapMethod = 'google_bootstrap';
          }
        } catch {
          return res.status(403).json({ error: 'Invalid or expired Google bootstrap token.' });
        }
      } else if (setupToken?.trim()) {
        const consumed = store.consumeVerificationToken(setupToken.trim(), PRIMARY_ADMIN_E164, 'admin_setup');
        if (!consumed) {
          return res.status(400).json({
            error: 'OTP verification session has expired or was already used. Request and verify a new code.',
          });
        }
        bootstrapMethod = 'email_otp';
      } else if (challengeId?.trim() && otpCode?.trim()) {
        if (!/^\d{6}$/.test(otpCode.trim())) {
          return res.status(400).json({ error: 'Enter a valid 6-digit verification code.' });
        }
        const directToken = generateResetToken();
        const ver = store.verifyEmailOtpChallenge({
          challengeId: challengeId.trim(),
          phoneE164: PRIMARY_ADMIN_E164,
          allowedPurposes: ['admin_setup'],
          verifyOtpFn: (id, storedHash) => verifyOtpHash(id, otpCode.trim(), storedHash),
          verificationToken: directToken,
        });
        if (!ver.ok) {
          return res.status(ver.status).json({ error: ver.error });
        }
        const consumed = store.consumeVerificationToken(directToken, PRIMARY_ADMIN_E164, 'admin_setup');
        if (!consumed) {
          return res.status(400).json({ error: 'Verification OTP could not be consumed. Request a new code.' });
        }
        bootstrapMethod = 'email_otp';
      }

      if (!bootstrapMethod) {
        return res.status(403).json({
          error:
            'Super Admin setup requires server verification: verify the 6-digit OTP sent to educationrevolution90@gmail.com, provide a verified Google bootstrap session, or enter the configured ADMIN_BOOTSTRAP_KEY.',
          code: 'ADMIN_BOOTSTRAP_VERIFICATION_REQUIRED',
        });
      }

      if (!password || password !== confirmPassword) {
        return res.status(400).json({ error: 'Password and Confirm Password must match.' });
      }
      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
      }

      const hash = await hashPassword(password);
      const now = store.nowIso();
      const uid = 'admin_super_7319785754';
      const cleanName = String(fullName || 'Chand Sir').trim().slice(0, 120);

      const insertRes = store.db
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
        .run(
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
        );

      if (!insertRes.changes) {
        return res.status(409).json({
          error: 'Super Admin account is already initialized. Please sign in.',
        });
      }

      store.writeAuditLog({
        actorUid: uid,
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_INITIAL_SETUP',
        targetPath: `admins/${uid}`,
        branchId: 'all',
        details: `Primary Super Admin (${maskEmailAddress(BOOTSTRAP_ADMIN_EMAIL)}) created PBKDF2-SHA256 credentials via ${bootstrapMethod}.`,
      });
      store.recordLoginHistory({
        uid,
        identifierMasked: maskIdentifierForLog(BOOTSTRAP_ADMIN_EMAIL),
        role: 'super_admin',
        eventType: 'SUPER_ADMIN_INITIAL_SETUP',
        method: bootstrapMethod,
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: `Initial Super Admin credentials configured via ${bootstrapMethod}.`,
      });

      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      const { sessionId: sid } = store.createUserSession({
        uid,
        role: 'super_admin',
        tokenVersion: 1,
        authMethod: bootstrapMethod,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        rememberMe: shouldRemember,
        ttlSeconds: serverTtlSeconds,
      });
      const token = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, token, undefined, cookieTtlSeconds);

      const acc = store.getAccountByUid(uid)!;
      return res.status(201).json({
        token,
        csrfToken,
        user: sanitizeAccount(acc),
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Admin setup failed.' });
    }
  });

  app.post('/api/auth/admin/emergency-recover', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'admin_emergency_recover', 5, 15 * 60 * 1000)) return;
    const ipAddress = getExpressClientIp(req);
    const userAgent = getExpressUserAgent(req);
    try {
      const configuredKey = process.env.ADMIN_BOOTSTRAP_KEY?.trim() || '';
      if (!configuredKey) {
        return res.status(503).json({
          error: 'Server emergency recovery key (ADMIN_BOOTSTRAP_KEY) is not configured.',
        });
      }
      const { bootstrapKey, identifier, email, phoneNumber, countryCode = '+91', newPassword, confirmPassword } =
        req.body as {
          bootstrapKey?: string;
          identifier?: string;
          email?: string;
          phoneNumber?: string;
          countryCode?: string;
          newPassword?: string;
          confirmPassword?: string;
        };

      const rawId = String(identifier || email || phoneNumber || '').trim();
      if (!rawId) {
        return res.status(400).json({ error: 'Authorized Super Admin email or mobile number is required.' });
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
        store.recordLoginHistory({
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
        return res.status(403).json({ error: 'Emergency recovery is restricted to the authorized Super Admin identity.' });
      }

      if (!bootstrapKey?.trim() || !timingSafeEqualStr(bootstrapKey.trim(), configuredKey)) {
        store.recordLoginHistory({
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
        store.writeAuditLog({
          actorUid: 'admin_super_7319785754',
          actorRole: 'super_admin',
          action: 'SUPER_ADMIN_EMERGENCY_RECOVERY_FAILED',
          targetPath: 'admins/admin_super_7319785754',
          branchId: 'all',
          details: 'Invalid server emergency recovery key.',
        });
        return res.status(403).json({ error: 'Invalid server emergency recovery key.' });
      }

      const account =
        store.getAccountByUid('admin_super_7319785754') ||
        store.getAccountByEmail(BOOTSTRAP_ADMIN_EMAIL) ||
        store.getAccountByPhone(PRIMARY_ADMIN_E164);

      if (!account || !isAnyAdminRole(account.role)) {
        return res.status(404).json({
          error: 'Super Admin account has not been initialized yet. Use First-Time Super Admin Setup.',
        });
      }

      if (!newPassword || newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'New password and confirmation must match.' });
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
      }

      const newHash = await hashPassword(newPassword);
      const now = store.nowIso();
      store.db
        .prepare(
          `UPDATE auth_accounts
           SET password_hash = ?, role = 'super_admin', permissions_json = '["*"]', branch_scope = 'all',
               activation_status = 'active', account_status = 'active', must_change_password = 0,
               failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
               password_updated_at = ?, token_version = token_version + 1, updated_at = ?
           WHERE uid = ?`
        )
        .run(newHash, now, now, account.uid);
      store.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'emergency_recover' });

      clearSessionCookie(res, req);

      store.recordLoginHistory({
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
      store.writeAuditLog({
        actorUid: account.uid,
        actorRole: 'super_admin',
        action: 'SUPER_ADMIN_EMERGENCY_RECOVERY',
        targetPath: `admins/${account.uid}`,
        branchId: 'all',
        details: 'Super Admin password reset via emergency recovery key; all active sessions invalidated.',
      });

      if (account.email) {
        void sendPasswordChangedSecurityEmail({
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'password_reset',
        });
      }

      return res.json({
        recovered: true,
        sessionsRevoked: true,
        role: 'super_admin',
        message: 'Super Admin password reset successfully and all prior sessions were logged out. You can now sign in.',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Emergency recovery failed.' });
    }
  });

  // Unified Mobile + Password Login (No OTP on normal sign-in)
  app.post('/api/auth/login', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'unified_login', 20, 15 * 60 * 1000)) return;
    const ipAddress = getExpressClientIp(req);
    const userAgent = getExpressUserAgent(req);
    try {
      const { phoneNumber, identifier, email, countryCode = '+91', password, roleHint, rememberMe } = req.body as {
        phoneNumber?: string;
        identifier?: string;
        email?: string;
        countryCode?: string;
        password?: string;
        roleHint?: ServerRole;
        rememberMe?: boolean;
      };
      const rawId = String(phoneNumber || identifier || email || '').trim();
      if (!rawId || !password) {
        return res.status(400).json({ error: 'Registered mobile number, email address, or Student ID and password are required.' });
      }
      const maskedId = maskIdentifierForLog(rawId);

      const account = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        store.recordLoginHistory({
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
        return res.status(429).json({
          error: `Account temporarily locked due to multiple failed attempts. Try again in ${retryAfterSec} seconds.`,
          retryAfterSec,
        });
      }

      if (!account) {
        store.recordLoginHistory({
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
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      if (
        account.role === 'super_admin' &&
        (String(account.email || '').toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL || account.phone_e164 !== PRIMARY_ADMIN_E164)
      ) {
        store.recordLoginHistory({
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
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      if (roleHint) {
        const roleOk =
          roleHint === 'admin' || roleHint === 'super_admin'
            ? isAdminOrManagerRole(account.role)
            : roleHint === 'student'
            ? account.role === 'student' || account.role === 'international_student'
            : account.role === roleHint;
        if (!roleOk) {
          store.recordLoginHistory({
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
          return res.status(401).json({ error: 'Invalid credentials.' });
        }
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        store.recordLoginHistory({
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
        return res.status(403).json({
          error:
            'Your account is pre-registered and pending first-time activation. Verify your registered Gmail OTP to create your personal password.',
          code: 'ACCOUNT_PENDING_ACTIVATION',
          activationRequired: true,
        });
      }

      const valid = await verifyPassword(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        store.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'LOGIN_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        store.recordLoginHistory({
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
        return res.status(401).json({ error: 'Invalid credentials.' });
      }

      if (
        isBlockedAccountStatus(account.account_status) ||
        String(account.account_status || '').toLowerCase() === 'inactive' ||
        account.admission_status === 'Inactive'
      ) {
        store.recordLoginHistory({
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
        return res.status(403).json({ error: 'This account is suspended or inactive. Contact institute administration.' });
      }
      if (account.admission_status === 'Rejected') {
        return res.status(403).json({ error: 'Your admission application was marked Rejected. Contact the institute office.' });
      }
      if (
        !rawId.includes('@') &&
        (isAdminOrManagerRole(account.role) || account.role === 'teacher') &&
        !account.phone_verified
      ) {
        store.recordLoginHistory({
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
        return res.status(403).json({
          error: 'Your mobile number is not yet verified. Sign in with your registered email address and password.',
          code: 'PHONE_NOT_VERIFIED',
        });
      }

      store.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPassword(password);
        store.upgradePasswordHash(account.uid, upgraded);
      }

      const isMulti = isMultiDeviceRole(account.role);
      const tokenVersion = isMulti
        ? Number(account.token_version || 1)
        : store.rotateSessionTokenVersion(account.uid);
      const freshAccount = store.getAccountByUid(account.uid)!;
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
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      const sid = isMulti
        ? store.createUserSession({
            uid: freshAccount.uid,
            role: freshAccount.role,
            tokenVersion,
            authMethod: rawId.includes('@') ? 'email_password' : 'mobile_password',
            ipAddress,
            userAgent,
            rememberMe: shouldRemember,
            ttlSeconds: serverTtlSeconds,
          }).sessionId
        : undefined;
      const token = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, token, undefined, cookieTtlSeconds);
      store.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: freshAccount.role,
        action: 'LOGIN_PASSWORD_SUCCESS',
        targetPath: `users/${freshAccount.uid}`,
        branchId: effectiveScope === 'none' ? freshAccount.branch_id : effectiveScope,
      });
      store.recordLoginHistory({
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

      return res.json({ token, csrfToken, user: sanitizeAccount(freshAccount) });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sign in.' });
    }
  });

  app.post('/api/auth/admin/login', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'admin_login', 10, 15 * 60 * 1000)) return;
    const ipAddress = getExpressClientIp(req);
    const userAgent = getExpressUserAgent(req);
    try {
      const { phoneNumber, identifier, email, countryCode = '+91', password, rememberMe } = req.body as {
        phoneNumber?: string;
        identifier?: string;
        email?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      };
      const rawId = String(identifier || email || phoneNumber || '').trim();
      if (!rawId || !password) {
        return res.status(400).json({ error: 'Registered mobile number or email and password are required.' });
      }
      const maskedId = maskIdentifierForLog(rawId);
      let account: AuthAccountRow | null = null;
      if (rawId.includes('@')) {
        account = store.getAccountByEmail(rawId.toLowerCase());
      } else {
        try {
          const normalized = normalizePhoneNumber(countryCode, rawId);
          account = store.getAccountByPhone(normalized.e164);
        } catch {
          return res.status(401).json({ error: 'Invalid credentials.' });
        }
      }

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        store.recordLoginHistory({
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
        return res.status(429).json({
          error: `Account temporarily locked due to multiple failed attempts. Try again in ${retryAfterSec} seconds.`,
          retryAfterSec,
        });
      }

      const superAdminIdentityInvalid =
        account?.role === 'super_admin' &&
        (String(account.email || '').toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL || account.phone_e164 !== PRIMARY_ADMIN_E164);
      if (!account || !isAdminOrManagerRole(account.role) || superAdminIdentityInvalid) {
        store.recordLoginHistory({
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
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return res.status(403).json({
          error:
            'Administrator/Manager account activation is pending. Complete First-Time Account Activation using your registered Gmail OTP.',
          code: 'ACCOUNT_PENDING_ACTIVATION',
          activationRequired: true,
        });
      }
      const valid = await verifyPassword(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        store.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'ADMIN_LOGIN_FAILED',
          targetPath: `admins/${account.uid}`,
          branchId: account.branch_scope,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        store.recordLoginHistory({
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
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      if (
        isBlockedAccountStatus(account.account_status) ||
        String(account.account_status || '').toLowerCase() === 'inactive' ||
        account.admission_status === 'Inactive'
      ) {
        store.recordLoginHistory({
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
        return res.status(403).json({ error: 'Administrator account is suspended or inactive.' });
      }
      if (!rawId.includes('@') && !account.phone_verified) {
        store.recordLoginHistory({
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
        return res.status(403).json({
          error: 'Your mobile number is not yet verified. Sign in with your registered email address and password.',
          code: 'PHONE_NOT_VERIFIED',
        });
      }

      store.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPassword(password);
        store.upgradePasswordHash(account.uid, upgraded);
      }

      const tokenVersion = Number(account.token_version || 1);
      const freshAccount = store.getAccountByUid(account.uid)!;
      const effectiveScope: ServerBranchScope =
        isAnyAdminRole(freshAccount.role) ? freshAccount.branch_scope : freshAccount.branch_id;
      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      const { sessionId: sid } = store.createUserSession({
        uid: freshAccount.uid,
        role: freshAccount.role,
        tokenVersion,
        authMethod: rawId.includes('@') ? 'email_password' : 'mobile_password',
        ipAddress,
        userAgent,
        rememberMe: shouldRemember,
        ttlSeconds: serverTtlSeconds,
      });
      const token = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, token, undefined, cookieTtlSeconds);
      store.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: freshAccount.role,
        action: 'ADMIN_LOGIN_SUCCESS',
        targetPath: `admins/${freshAccount.uid}`,
        branchId: effectiveScope,
      });
      store.recordLoginHistory({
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

      return res.json({ token, csrfToken, user: sanitizeAccount(freshAccount) });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid login request.' });
    }
  });

  // Legacy SMS OTP endpoints are permanently disabled (410 Gone)
  const handleOtpDisabled = (_req: Request, res: Response) =>
    res.status(410).json({
      error:
        'SMS OTP is permanently disabled. Use Mobile + Password to sign in, First-Time Account Activation (/api/auth/activate/request-otp), or Email OTP Password Recovery (/api/auth/forgot-password/request-otp).',
      smsOtpDisabled: true,
    });

  app.post('/api/auth/admin/forgot-password', handleOtpDisabled);
  app.post('/api/auth/admin/reset-password', handleOtpDisabled);
  app.post('/api/auth/student/send-otp', handleOtpDisabled);
  app.post('/api/auth/student/verify-otp', handleOtpDisabled);
  app.post('/api/auth/student/forgot-password', handleOtpDisabled);
  app.post('/api/auth/student/reset-password', handleOtpDisabled);

  // =========================================================================
  // TEACHER LOGIN (REGISTERED MOBILE OR EMAIL + SELF-CHOSEN ARGON2ID PASSWORD)
  // =========================================================================

  app.post('/api/auth/teacher/login', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'teacher_login', 15, 15 * 60 * 1000)) return;
    try {
      const { identifier, email, phoneNumber, countryCode = '+91', password, rememberMe } = req.body as {
        identifier?: string;
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      };
      const rawId = String(phoneNumber || identifier || email || '').trim();
      if (!rawId || !password) {
        return res.status(400).json({ error: 'Registered mobile number and password are required.' });
      }

      let account: AuthAccountRow | null = null;
      if (rawId.includes('@')) {
        account = store.getAccountByEmail(rawId.toLowerCase());
      } else {
        try {
          const normalized = normalizePhoneNumber(countryCode, rawId);
          account = store.getAccountByPhone(normalized.e164);
        } catch {
          return res.status(401).json({ error: 'Invalid faculty credentials.' });
        }
      }

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        return res.status(429).json({
          error: `Account temporarily locked due to multiple failed attempts. Try again in ${retryAfterSec} seconds.`,
          retryAfterSec,
        });
      }

      if (!account || account.role !== 'teacher') {
        return res.status(401).json({ error: 'Invalid faculty credentials.' });
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return res.status(403).json({
          error:
            'Your faculty account is pending first-time activation. Verify the 6-digit Gmail OTP sent to your registered email to create your password.',
          code: 'ACCOUNT_PENDING_ACTIVATION',
          activationRequired: true,
        });
      }

      const valid = await verifyPassword(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        store.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: 'teacher',
          action: 'TEACHER_LOGIN_FAILED',
          targetPath: `teachers/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        store.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskIdentifierForLog(rawId),
          role: 'teacher',
          eventType: 'TEACHER_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return res.status(401).json({ error: 'Invalid faculty credentials.' });
      }

      if (
        isBlockedAccountStatus(account.account_status) ||
        String(account.account_status || '').toLowerCase() === 'inactive' ||
        account.admission_status === 'Inactive'
      ) {
        return res.status(403).json({ error: 'Teacher account is suspended or inactive.' });
      }
      if (!rawId.includes('@') && !account.phone_verified) {
        store.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskIdentifierForLog(rawId),
          role: 'teacher',
          eventType: 'TEACHER_LOGIN_PHONE_UNVERIFIED',
          method: 'password',
          success: false,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: 'Blocked mobile login for unverified teacher phone number.',
        });
        return res.status(403).json({
          error: 'Your mobile number is not yet verified. Sign in with your registered email address and password.',
          code: 'PHONE_NOT_VERIFIED',
        });
      }

      store.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPassword(password);
        store.upgradePasswordHash(account.uid, upgraded);
      }

      const tokenVersion = Number(account.token_version || 1);
      const freshAccount = store.getAccountByUid(account.uid)!;
      const shouldRemember = rememberMe !== false;
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        shouldRemember,
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      const { sessionId: sid } = store.createUserSession({
        uid: freshAccount.uid,
        role: 'teacher',
        tokenVersion,
        authMethod: rawId.includes('@') ? 'email_password' : 'mobile_password',
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        rememberMe: shouldRemember,
        ttlSeconds: serverTtlSeconds,
      });
      const token = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, token, undefined, cookieTtlSeconds);
      store.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: 'teacher',
        action: 'TEACHER_LOGIN_SUCCESS',
        targetPath: `teachers/${freshAccount.uid}`,
        branchId: freshAccount.branch_id,
      });
      store.recordLoginHistory({
        uid: freshAccount.uid,
        identifierMasked: maskIdentifierForLog(rawId),
        role: 'teacher',
        eventType: 'TEACHER_LOGIN_SUCCESS',
        method: 'password',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: 'Faculty portal sign-in succeeded.',
      });

      return res.json({ token, csrfToken, user: sanitizeAccount(freshAccount) });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sign in.' });
    }
  });

  // =========================================================================
  // MODULE 2: STUDENT PORTAL LOGIN & FIRST-TIME GMAIL OTP ACTIVATION
  // (Public self-registration is disabled; Admin pre-registers students)
  // =========================================================================

  app.post('/api/auth/student/register', (_req, res) => {
    return res.status(403).json({
      error:
        'Public student self-registration is disabled. New students should submit an Admission Enquiry, and pre-registered students must use First-Time Account Activation with Gmail OTP.',
      code: 'SELF_REGISTRATION_DISABLED',
    });
  });

  app.post('/api/auth/student/login', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'student_login', 15, 15 * 60 * 1000)) return;
    try {
      const { phoneNumber, identifier, email, studentId, rollNo, countryCode = '+91', password, rememberMe } = req.body as {
        phoneNumber?: string;
        identifier?: string;
        email?: string;
        studentId?: string;
        rollNo?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      };
      const rawId = String(identifier || phoneNumber || email || studentId || rollNo || '').trim();
      if (!rawId || !password) {
        return res.status(400).json({
          error: 'Registered mobile number, email address, or Student ID/Roll Number and password are required.',
        });
      }
      const maskedId = maskIdentifierForLog(rawId);
      const account = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        return res.status(429).json({
          error: `Too many failed sign-in attempts. Please wait ${retryAfterSec} seconds before retrying.`,
          retryAfterSec,
        });
      }

      if (!account || (account.role !== 'student' && account.role !== 'international_student')) {
        store.recordLoginHistory({
          uid: account?.uid || null,
          identifierMasked: maskedId,
          role: 'student',
          eventType: 'STUDENT_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: 'Invalid student credentials.',
        });
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return res.status(403).json({
          error:
            'Your account is pending first-time activation. Please verify your email OTP or use an admin-issued single-use activation link to create your personal password.',
          code: 'ACCOUNT_PENDING_ACTIVATION',
          activationRequired: true,
        });
      }

      const valid = await verifyPassword(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        store.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'STUDENT_LOGIN_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        store.recordLoginHistory({
          uid: account.uid,
          identifierMasked: maskedId,
          role: account.role,
          eventType: 'STUDENT_LOGIN_FAILED',
          method: 'password',
          success: false,
          ipAddress: getExpressClientIp(req),
          userAgent: getExpressUserAgent(req),
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return res.status(401).json({ error: 'Invalid credentials.' });
      }

      if (isBlockedAccountStatus(account.account_status) || account.admission_status === 'Inactive') {
        return res.status(403).json({
          error: 'Your student account is suspended or inactive. Contact Sobhan/Allalpatti administration.',
        });
      }
      if (account.admission_status === 'Rejected') {
        return res.status(403).json({
          error: 'Your admission application was marked Rejected. Contact the institute office for review.',
        });
      }

      store.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPassword(password);
        store.upgradePasswordHash(account.uid, upgraded);
      }

      const newTokenVersion = store.rotateSessionTokenVersion(account.uid);
      const freshAccount = store.getAccountByUid(account.uid)!;
      const shouldRemember = rememberMe !== false;
      const ttlSeconds = shouldRemember ? 7 * 24 * 3600 : null;
      const token = signSessionToken(
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: 'none',
          tokenVersion: newTokenVersion,
        },
        ttlSeconds ?? undefined
      );
      const csrfToken = setSessionCookie(res, req, token, undefined, ttlSeconds);

      store.writeAuditLog({
        actorUid: freshAccount.uid,
        actorRole: freshAccount.role,
        action: 'STUDENT_LOGIN_MOBILE',
        targetPath: `users/${freshAccount.uid}`,
        branchId: freshAccount.branch_id,
      });
      store.recordLoginHistory({
        uid: freshAccount.uid,
        identifierMasked: maskedId,
        role: freshAccount.role,
        eventType: 'STUDENT_LOGIN_SUCCESS',
        method: 'password',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: 'Student portal sign-in succeeded.',
      });

      return res.json({ token, csrfToken, user: sanitizeAccount(freshAccount) });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sign in.' });
    }
  });

  // =========================================================================
  // FIRST-TIME ACCOUNT ACTIVATION & FORGOT PASSWORD VIA RESEND GMAIL OTP ONLY
  // =========================================================================

  app.post('/api/auth/activate/request-otp', async (req, res) => {
    if (!checkRateLimit(req, res, 'activate_request_otp', 8, 15 * 60 * 1000)) return;
    try {
      const { phoneNumber, identifier, studentId, rollNo, countryCode = '+91', email } = req.body as {
        phoneNumber?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
        countryCode?: string;
        email?: string;
      };
      const rawId = String(identifier || phoneNumber || studentId || rollNo || email || '').trim();
      if (!rawId) {
        return res.status(400).json({ error: 'Registered mobile number, email address, or Student ID is required.' });
      }
      if (!isEmailOtpConfigured()) {
        return res.status(503).json({
          error:
            'Email OTP service (Resend) is not configured on this server. Request a single-use activation link from the institute administrator.',
        });
      }

      const account = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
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
        const cooldown = store.getLatestOtpCooldownRemaining(challengeKey, otpPurpose);
        if (cooldown > 0) {
          res.setHeader('Retry-After', String(cooldown));
          return res.status(429).json({
            error: `Please wait ${cooldown} seconds before requesting another OTP code.`,
            retryAfterSec: cooldown,
          });
        }
      }

      const challengeId = store.generateId('otp');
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
        const otpCode = generateNumericOtp();
        const codeHash = hashOtpCode(challengeId, otpCode);
        const nowMs = Date.now();
        const ipHash = sha256Hex(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 24);

        store.invalidateAndInsertEmailOtp({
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

        const delivery = await sendOtpEmail({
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
          return res.status(502).json({
            error: delivery.error || 'Unable to send activation OTP email via Resend. Please try again shortly.',
          });
        }

        maskedEmail = maskEmailAddress(account.email);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'ACTIVATION_OTP_SENT',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Sent Resend Email OTP to ${maskedEmail} for first-time account activation.`,
        });
      }

      return res.json({
        sent: true,
        challengeId,
        maskedEmail: maskedEmail || undefined,
        expiresInSeconds: 300,
        cooldownSeconds: 60,
        message:
          'If this account matches a pre-registered profile pending activation, a 6-digit OTP has been sent to its registered email address.',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send activation OTP.' });
    }
  });

  app.post('/api/auth/activate/verify-otp', async (req, res) => {
    if (!checkRateLimit(req, res, 'activate_verify_otp', 12, 15 * 60 * 1000)) return;
    try {
      const { challengeId, phoneNumber, identifier, studentId, rollNo, email, countryCode = '+91', otpCode } = req.body as {
        challengeId?: string;
        phoneNumber?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
        email?: string;
        countryCode?: string;
        otpCode?: string;
      };
      const rawId = String(identifier || phoneNumber || studentId || rollNo || email || '').trim();
      if (!challengeId?.trim() || !rawId || !otpCode?.trim()) {
        return res.status(400).json({ error: 'Challenge ID, account identifier, and 6-digit OTP code are required.' });
      }
      if (!/^\d{6}$/.test(otpCode.trim())) {
        return res.status(400).json({ error: 'Enter a valid 6-digit verification code.' });
      }
      const account = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = account?.phone_e164 || account?.email?.toLowerCase() || fallbackKey;
      const verificationToken = generateResetToken();

      const result = store.verifyEmailOtpChallenge({
        challengeId: challengeId.trim(),
        phoneE164: resolvedKey,
        allowedPurposes: ['student_activate', 'teacher_activate'],
        verifyOtpFn: (id, storedHash) => verifyOtpHash(id, otpCode.trim(), storedHash),
        verificationToken,
      });
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      const targetAcc = result.challenge.target_uid ? store.getAccountByUid(result.challenge.target_uid) : null;
      return res.json({
        verified: true,
        verificationToken,
        displayName: targetAcc?.full_name || undefined,
        role: targetAcc?.role || undefined,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify activation OTP.' });
    }
  });

  app.post('/api/auth/activate/complete', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'activate_complete', 10, 15 * 60 * 1000)) return;
    try {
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
      } = req.body as {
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
      };

      const rawId = String(identifier || phoneNumber || studentId || rollNo || email || '').trim();
      if (!verificationToken?.trim() || !rawId || !password) {
        return res.status(400).json({ error: 'Verification token, account identifier, and new password are required.' });
      }
      if (confirmPassword !== undefined && password !== confirmPassword) {
        return res.status(400).json({ error: 'Password and Confirm Password must match.' });
      }
      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
      }

      const resolvedAcc = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = resolvedAcc?.phone_e164 || resolvedAcc?.email?.toLowerCase() || fallbackKey;

      const consumed = store.consumeVerificationToken(verificationToken.trim(), resolvedKey, [
        'student_activate',
        'teacher_activate',
      ]);
      if (!consumed) {
        return res.status(400).json({ error: 'Activation token is invalid, expired, or has already been used.' });
      }

      const account =
        (consumed.target_uid ? store.getAccountByUid(consumed.target_uid) : null) ||
        resolvedAcc;
      if (
        !account ||
        account.activation_status !== 'pending_activation' ||
        account.password_hash ||
        isBlockedAccountStatus(account.account_status) ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return res.status(403).json({ error: 'This account is not eligible for first-time activation.' });
      }

      const hash = await hashPassword(password);
      const now = store.nowIso();
      const nextVersion = account.token_version + 1;

      const nextPhoneVerified =
        account.role === 'student' || account.role === 'international_student' ? 1 : account.phone_verified ? 1 : 0;
      store.db.exec('BEGIN');
      try {
        store.db
          .prepare(
            `UPDATE auth_accounts
             SET password_hash = ?, activation_status = 'active', activated_at = ?,
                 phone_verified = ?, email_verified = 1, must_change_password = 0,
                 failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
                 password_updated_at = ?, token_version = ?, updated_at = ?
             WHERE uid = ?`
          )
          .run(hash, now, nextPhoneVerified, now, nextVersion, now, account.uid);

        if (account.student_id) {
          store.db
            .prepare(
              `UPDATE students
               SET activation_status = 'active', activated_at = ?, phone_verified = 1, email_verified = 1, updated_at = ?
               WHERE student_id = ?`
            )
            .run(now, now, account.student_id);
        }
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }

      if (account.email) {
        void sendPasswordChangedSecurityEmail({
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'activation',
        });
      }

      store.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'ACCOUNT_ACTIVATED',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: 'First-time account activation completed via Resend Email OTP; PBKDF2-SHA256 password set by user.',
      });

      const freshAccount = store.getAccountByUid(account.uid)!;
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
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      store.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'account_activated' });
      const sid = isMultiDeviceRole(freshAccount.role)
        ? store.createUserSession({
            uid: freshAccount.uid,
            role: freshAccount.role,
            tokenVersion: freshAccount.token_version,
            authMethod: 'email_otp_activation',
            ipAddress: getExpressClientIp(req),
            userAgent: getExpressUserAgent(req),
            rememberMe: Boolean(rememberMe),
            ttlSeconds: serverTtlSeconds,
          }).sessionId
        : undefined;
      const token = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, token, undefined, cookieTtlSeconds);

      return res.json({
        activated: true,
        token,
        csrfToken,
        user: sanitizeAccount(freshAccount),
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Account activation failed.' });
    }
  });

  app.post('/api/auth/forgot-password/request-otp', async (req, res) => {
    if (!checkRateLimit(req, res, 'forgot_pwd_request_otp', 8, 15 * 60 * 1000)) return;
    try {
      const { phoneNumber, countryCode = '+91', email, identifier, studentId, rollNo } = req.body as {
        phoneNumber?: string;
        countryCode?: string;
        email?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
      };
      const rawId = String(phoneNumber || identifier || studentId || rollNo || email || '').trim();
      if (!rawId) {
        return res.status(400).json({ error: 'Enter your registered mobile number, email address, or Student ID.' });
      }
      if (!isEmailOtpConfigured()) {
        return res.status(503).json({
          error: 'Email OTP delivery (Resend) is not configured on this server. Contact your branch administrator.',
        });
      }

      const account = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const challengeKey = account?.phone_e164 || account?.email?.toLowerCase() || fallbackKey;
      if (account) {
        const cooldown = store.getLatestOtpCooldownRemaining(challengeKey, 'forgot_password');
        if (cooldown > 0) {
          res.setHeader('Retry-After', String(cooldown));
          return res.status(429).json({
            error: `Please wait ${cooldown} seconds before requesting another recovery OTP.`,
            retryAfterSec: cooldown,
          });
        }
      }

      const challengeId = store.generateId('otp_pwd');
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
        const otpCode = generateNumericOtp();
        const codeHash = hashOtpCode(challengeId, otpCode);
        const nowMs = Date.now();
        const ipHash = sha256Hex(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 24);

        store.invalidateAndInsertEmailOtp({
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

        const delivery = await sendOtpEmail({
          toEmail: account.email,
          recipientName: account.full_name,
          otpCode,
          purpose: 'password_recovery',
          roleLabel:
            account.role === 'super_admin'
              ? 'Super Admin'
              : account.role === 'admin'
              ? 'Administrator'
              : account.role === 'branch_manager'
              ? 'Branch Manager'
              : account.role === 'teacher'
              ? 'Teacher'
              : 'Student',
        });
        if (delivery.status !== 'sent') {
          return res.status(502).json({
            error: delivery.error || 'Unable to send password recovery email via Resend. Please try again shortly.',
          });
        }

        maskedEmail = maskEmailAddress(account.email);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'FORGOT_PASSWORD_OTP_SENT',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Sent password recovery Email OTP to ${maskedEmail}.`,
        });
      }

      return res.json({
        sent: true,
        challengeId,
        maskedEmail: maskedEmail || undefined,
        expiresInSeconds: 300,
        cooldownSeconds: 60,
        message:
          'If an active account matches those details, a 6-digit password recovery code has been sent to the registered email address.',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send recovery OTP.' });
    }
  });

  app.post('/api/auth/forgot-password/verify-otp', async (req, res) => {
    if (!checkRateLimit(req, res, 'forgot_pwd_verify_otp', 12, 15 * 60 * 1000)) return;
    try {
      const { challengeId, phoneNumber, countryCode = '+91', email, identifier, studentId, rollNo, otpCode } = req.body as {
        challengeId?: string;
        phoneNumber?: string;
        countryCode?: string;
        email?: string;
        identifier?: string;
        studentId?: string;
        rollNo?: string;
        otpCode?: string;
      };
      const rawId = String(phoneNumber || identifier || studentId || rollNo || email || '').trim();
      if (!challengeId?.trim() || !rawId || !otpCode?.trim()) {
        return res.status(400).json({ error: 'Challenge ID, account identifier, and 6-digit OTP code are required.' });
      }
      if (!/^\d{6}$/.test(otpCode.trim())) {
        return res.status(400).json({ error: 'Enter a valid 6-digit verification code.' });
      }

      const accResolved = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = accResolved?.phone_e164 || accResolved?.email?.toLowerCase() || fallbackKey;

      const resetToken = generateResetToken();
      const result = store.verifyEmailOtpChallenge({
        challengeId: challengeId.trim(),
        phoneE164: resolvedKey,
        allowedPurposes: ['forgot_password'],
        verifyOtpFn: (id, storedHash) => verifyOtpHash(id, otpCode.trim(), storedHash),
        verificationToken: resetToken,
      });
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({
        verified: true,
        resetToken,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify recovery OTP.' });
    }
  });

  app.post('/api/auth/forgot-password/reset', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'forgot_pwd_reset', 10, 15 * 60 * 1000)) return;
    try {
      const { resetToken, phoneNumber, countryCode = '+91', email, identifier, studentId, rollNo, newPassword, confirmPassword } =
        req.body as {
          resetToken?: string;
          phoneNumber?: string;
          countryCode?: string;
          email?: string;
          identifier?: string;
          studentId?: string;
          rollNo?: string;
          newPassword?: string;
          confirmPassword?: string;
        };

      const rawId = String(phoneNumber || identifier || studentId || rollNo || email || '').trim();
      if (!resetToken?.trim() || !rawId || !newPassword) {
        return res.status(400).json({ error: 'Reset token, account identifier, and new password are required.' });
      }
      if (confirmPassword !== undefined && newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'New password and confirmation must match.' });
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
      }

      const accResolved = store.resolveAccountByLoginIdentifier(rawId, countryCode, normalizePhoneNumber);
      let fallbackKey = rawId.toLowerCase();
      try {
        fallbackKey = normalizePhoneNumber(countryCode, rawId).e164;
      } catch {
        // Keep raw identifier key
      }
      const resolvedKey = accResolved?.phone_e164 || accResolved?.email?.toLowerCase() || fallbackKey;

      const consumed = store.consumeVerificationToken(resetToken.trim(), resolvedKey, 'forgot_password');
      if (!consumed) {
        return res.status(400).json({ error: 'Password recovery token is invalid, expired, or has already been used.' });
      }

      const account = consumed.target_uid ? store.getAccountByUid(consumed.target_uid) : null;
      if (
        !account ||
        account.account_status !== 'active' ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return res.status(403).json({ error: 'This account is not eligible for password recovery.' });
      }

      const newHash = await hashPassword(newPassword);
      const now = store.nowIso();

      store.db
        .prepare(
          `UPDATE auth_accounts
           SET password_hash = ?, password_updated_at = ?, must_change_password = 0,
               failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
               token_version = token_version + 1, updated_at = ?
           WHERE uid = ?`
        )
        .run(newHash, now, now, account.uid);
      store.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'password_reset' });
      clearSessionCookie(res, req);

      if (account.email) {
        void sendPasswordChangedSecurityEmail({
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'password_reset',
        });
      }

      store.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'FORGOT_PASSWORD_OTP_RESET',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: 'Password reset completed via Resend Email OTP; all prior sessions revoked.',
      });
      store.recordLoginHistory({
        uid: account.uid,
        identifierMasked: maskIdentifierForLog(account.email || account.phone_e164),
        role: account.role,
        eventType: 'PASSWORD_RESET_OTP',
        method: 'email_otp',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: 'Password reset via Email OTP; prior sessions revoked.',
      });

      return res.json({
        reset: true,
        sessionsRevoked: true,
        role: account.role,
        message: 'Your new password has been saved securely and all prior sessions were logged out. You can now sign in.',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reset password.' });
    }
  });

  // =========================================================================
  // SELF PASSWORD CHANGE & ADMIN-ASSISTED RECOVERY (ZERO PASSWORD VISIBILITY)
  // =========================================================================

  app.post('/api/auth/change-password', requireAuth, async (req: AuthedRequest, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'change_password', 10, 15 * 60 * 1000)) return;
    try {
      const { currentPassword, newPassword, confirmPassword } = req.body as {
        currentPassword?: string;
        newPassword?: string;
        confirmPassword?: string;
      };
      if (!currentPassword || !newPassword || !confirmPassword) {
        return res.status(400).json({ error: 'Current password, new password, and confirmation are required.' });
      }
      if (newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'New password and confirmation must match.' });
      }
      if (currentPassword === newPassword) {
        return res.status(400).json({ error: 'New password must be different from your current password.' });
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
      }

      const account = store.getAccountByUid(req.authCtx!.uid);
      if (!account || !account.password_hash) {
        return res.status(400).json({
          error: 'This account uses Google Sign-In or has not created a local password yet.',
        });
      }

      const matches = await verifyPassword(currentPassword, account.password_hash);
      if (!matches) {
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'PASSWORD_CHANGE_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: 'Current password verification failed.',
        });
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }

      const newHash = await hashPassword(newPassword);
      const now = store.nowIso();
      const nextVersion = account.token_version + 1;
      store.db
        .prepare(
          `UPDATE auth_accounts
           SET password_hash = ?, password_updated_at = ?, must_change_password = 0, failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL, token_version = ?, updated_at = ?
           WHERE uid = ?`
        )
        .run(newHash, now, nextVersion, now, account.uid);
      store.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'password_changed' });
      const { serverTtlSeconds, cookieTtlSeconds } = computeSessionTtlSeconds(
        true,
        Number(process.env.SESSION_TTL_HOURS || 24)
      );
      const sid = isMultiDeviceRole(account.role)
        ? store.createUserSession({
            uid: account.uid,
            role: account.role,
            tokenVersion: nextVersion,
            authMethod: 'password_change',
            ipAddress: getExpressClientIp(req),
            userAgent: getExpressUserAgent(req),
            rememberMe: true,
            ttlSeconds: serverTtlSeconds,
          }).sessionId
        : undefined;
      const newToken = signSessionToken(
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
      const csrfToken = setSessionCookie(res, req, newToken, undefined, cookieTtlSeconds);

      store.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'PASSWORD_CHANGED',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: 'Password changed by owner; prior sessions revoked.',
      });
      store.recordLoginHistory({
        uid: account.uid,
        identifierMasked: maskIdentifierForLog(account.email || account.phone_e164),
        role: account.role,
        eventType: 'PASSWORD_CHANGED',
        method: 'password',
        success: true,
        ipAddress: getExpressClientIp(req),
        userAgent: getExpressUserAgent(req),
        details: 'Password changed by owner; prior sessions revoked.',
      });

      if (account.email) {
        void sendPasswordChangedSecurityEmail({
          toEmail: account.email,
          recipientName: account.full_name,
          purpose: 'password_change',
        });
      }

      const updatedAcc = store.getAccountByUid(account.uid)!;
      return res.json({
        updated: true,
        sessionsRevoked: true,
        token: newToken,
        csrfToken,
        user: sanitizeAccount(updatedAcc),
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update password.' });
    }
  });

  app.post('/api/auth/password-reset/request', async (req, res) => {
    if (!checkRateLimit(req, res, 'pwr_request', 5, 15 * 60 * 1000)) return;
    try {
      const { identifier, countryCode = '+91', note = '' } = req.body as {
        identifier?: string;
        countryCode?: string;
        note?: string;
      };
      const raw = String(identifier || '').trim();
      if (!raw || raw.length < 3) {
        return res.status(400).json({ error: 'Enter your registered mobile number, email address, or Student ID.' });
      }

      const target = store.resolveAccountByLoginIdentifier(raw, countryCode, normalizePhoneNumber);

      if (
        target &&
        !isAnyAdminRole(target.role) &&
        target.account_status === 'active' &&
        target.admission_status !== 'Inactive' &&
        target.admission_status !== 'Rejected'
      ) {
        const cleanNote = String(note || '').trim().slice(0, 300) || null;
        const resetReq = store.createPasswordResetRequest({
          targetUid: target.uid,
          requestedRole: target.role,
          identifierSubmitted: raw.slice(0, 160),
          verificationNote: cleanNote,
          status: 'pending',
        });

        await sendAdminAlertEmail({
          subject: `[ERI] Password Recovery Approval Requested: ${target.full_name}`,
          text: `User: ${target.full_name} (${target.role})\nBranch: ${target.branch_id}\nRequest ID: ${resetReq.request_id}\nVerify identity in the Admin Dashboard before issuing a single-use setup link.`,
        });

        store.createNotificationIdempotent({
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

        store.writeAuditLog({
          actorUid: target.uid,
          actorRole: target.role,
          action: 'PASSWORD_RESET_REQUESTED',
          targetPath: `passwordResetRequests/${resetReq.request_id}`,
          branchId: target.branch_id,
          details: 'Admin verification requested for password recovery.',
        });
      }

      // Strictly non-enumerating 200 response
      return res.json({
        submitted: true,
        message:
          'If this account is eligible for portal recovery, your request has been sent to the institute administrator for identity verification.',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit recovery request.' });
    }
  });

  app.post('/api/auth/password-reset/complete', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'pwr_complete', 10, 15 * 60 * 1000)) return;
    try {
      const { resetToken, newPassword, confirmPassword } = req.body as {
        resetToken?: string;
        newPassword?: string;
        confirmPassword?: string;
      };
      if (!resetToken?.trim()) {
        return res.status(400).json({ error: 'A single-use approval token is required.' });
      }
      if (!newPassword || newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'New password and confirmation must match.' });
      }
      const strength = validatePasswordStrength(newPassword);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
      }

      const tokenHash = sha256Hex(resetToken.trim());
      const resetReq = store.getPasswordResetRequestByTokenHash(tokenHash);
      if (!resetReq || !resetReq.token_expires_at || Date.now() > resetReq.token_expires_at) {
        return res.status(400).json({
          error: 'Recovery link or token is invalid, expired, or has already been used.',
        });
      }

      const account = store.getAccountByUid(resetReq.target_uid);
      if (
        !account ||
        isAnyAdminRole(account.role) ||
        isBlockedAccountStatus(account.account_status) ||
        account.admission_status === 'Inactive' ||
        account.admission_status === 'Rejected'
      ) {
        return res.status(403).json({ error: 'This account is not eligible for token-based password reset.' });
      }

      const newHash = await hashPassword(newPassword);
      const now = store.nowIso();

      const nextPhoneVerified =
        account.role === 'student' || account.role === 'international_student' ? 1 : account.phone_verified ? 1 : 0;
      store.db.exec('BEGIN');
      try {
        store.db
          .prepare(
            `UPDATE auth_accounts
             SET password_hash = ?, activation_status = 'active', activated_at = COALESCE(activated_at, ?),
                 phone_verified = ?, password_updated_at = ?, must_change_password = 0,
                 failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL,
                 token_version = token_version + 1, updated_at = ?
             WHERE uid = ?`
          )
          .run(newHash, now, nextPhoneVerified, now, now, account.uid);
        if (account.student_id) {
          store.db
            .prepare(
              `UPDATE students
               SET activation_status = 'active', activated_at = COALESCE(activated_at, ?),
                   phone_verified = 1, updated_at = ?
               WHERE student_id = ?`
            )
            .run(now, now, account.student_id);
        }
        const consumed = store.completePasswordResetRequest(resetReq.request_id);
        if (!consumed) {
          store.db.exec('ROLLBACK');
          return res.status(400).json({
            error: 'Recovery link or token is invalid, expired, or has already been used.',
          });
        }
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }
      store.revokeAllUserSessions(account.uid, { revokedByUid: account.uid, reason: 'password_reset' });

      clearSessionCookie(res, req);
      store.writeAuditLog({
        actorUid: account.uid,
        actorRole: account.role,
        action: 'PASSWORD_RESET_COMPLETED',
        targetPath: `users/${account.uid}`,
        branchId: account.branch_id,
        details: `Completed reset request ${resetReq.request_id}; prior sessions revoked.`,
      });

      return res.json({
        reset: true,
        sessionsRevoked: true,
        role: account.role,
        message: 'Your new password has been saved securely and all prior sessions were revoked. You can now sign in.',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to complete password reset.' });
    }
  });

  // =========================================================================
  // MODULE 3: INTERNATIONAL STUDENT REGISTRATION & LOGIN (NO OTP)
  // =========================================================================

  app.post('/api/auth/international/register', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'intl_register', 8, 15 * 60 * 1000)) return;
    try {
      const {
        method,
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
      } = req.body as {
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
      };

      if (!fullName?.trim() || !classId?.trim() || !subject?.trim()) {
        return res.status(400).json({ error: 'Full name, course/class, and subject are required.' });
      }
      if (!password || password !== confirmPassword) {
        return res.status(400).json({ error: 'Password and Confirm Password must match.' });
      }
      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return res.status(400).json({ error: strength.message });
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
      const regMethod = method === 'international_mobile' ? 'international_mobile' : 'international_email';

      if (regMethod === 'international_email') {
        if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          return res.status(400).json({ error: 'A valid email address is required.' });
        }
        if (store.getAccountByEmail(cleanEmail)) {
          return res.status(409).json({ error: 'This email address is already registered.' });
        }
        if (normalizedPhone && store.getAccountByPhone(normalizedPhone.e164)) {
          return res.status(409).json({ error: 'This mobile number is already registered.' });
        }
        if (firebaseEmailIdToken) {
          const decoded = await adminAuth.verifyIdToken(firebaseEmailIdToken);
          if (decoded.email?.toLowerCase() !== cleanEmail) {
            return res.status(400).json({ error: 'Authenticated Firebase email does not match form email.' });
          }
          uid = decoded.uid;
          emailVerified = decoded.email_verified ? 1 : 0;
        } else {
          uid = store.generateId('intl_u');
        }
      } else {
        if (!normalizedPhone) {
          return res.status(400).json({ error: 'International mobile number and country code are required.' });
        }
        if (store.getAccountByPhone(normalizedPhone.e164)) {
          return res.status(409).json({ error: 'This mobile number is already registered.' });
        }
        if (cleanEmail && store.getAccountByEmail(cleanEmail)) {
          return res.status(409).json({ error: 'This email address is already registered.' });
        }
        uid = store.generateId('intl_m');
      }

      const hash = await hashPassword(password);
      const studentId = store.generateStudentId();
      const applicationId = store.generateId('app');
      const now = store.nowIso();
      const cleanName = fullName.trim().slice(0, 120);
      const cleanClass = classId.trim().slice(0, 40);
      const cleanSubject = subject.trim().slice(0, 100);
      const curriculum = cleanClass.toLowerCase().includes('a-level') ? 'a_level' : 'igcse';
      const permsJson = JSON.stringify(getDefaultPermissionsForRole('international_student'));

      store.db.exec('BEGIN');
      try {
        store.db
          .prepare(
            `INSERT INTO auth_accounts (
              uid, student_id, full_name, phone_e164, country_code, email, password_hash,
              role, permissions_json, branch_id, branch_scope, curriculum, class_id, subject, batch_id,
              academic_session, learning_mode, country, registration_method,
              phone_verified, email_verified, admission_status, account_status, token_version, password_updated_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'international_student', ?, 'online-global', 'none', ?, ?, ?, 'IGCSE-Global', '2026-27', ?, ?, ?, ?, ?, 'Pending Approval', 'active', 1, ?, ?, ?)`
          )
          .run(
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
          );

        store.db
          .prepare(
            `INSERT INTO admission_applications (
              application_id, student_id, uid, full_name, phone_e164, country_code, email,
              class_id, subject, branch_id, batch_id, academic_session, learning_mode,
              registration_method, phone_verified, email_verified, admission_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'online-global', 'IGCSE-Global', '2026-27', ?, ?, ?, ?, 'Pending Approval', ?, ?)`
          )
          .run(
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
          );

        store.db
          .prepare(
            `INSERT INTO students (
              student_id, uid, roll_no, full_name, phone_e164, country_code, email,
              class_id, subject, branch_id, batch_id, academic_session, curriculum,
              registration_method, phone_verified, email_verified, admission_status, account_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'online-global', 'IGCSE-Global', '2026-27', ?, ?, ?, ?, 'Pending Approval', 'active', ?, ?)`
          )
          .run(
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
          );
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }

      const idempKey =
        regMethod === 'international_email'
          ? `reg_intl_email_${cleanEmail}`
          : `reg_intl_phone_${normalizedPhone?.e164}`;
      const emailAlertStatus = await sendAdminAlertEmail({
        subject: `[ERI] New International Student Registration: ${cleanName} (${country})`,
        text: `Student: ${cleanName}\nCountry: ${country}\nCourse: ${cleanClass} • ${cleanSubject}\nMethod: ${regMethod}\nBranch: online-global`,
      });

      store.createNotificationIdempotent({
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

      store.writeAuditLog({
        actorUid: uid,
        actorRole: 'international_student',
        action: 'INTERNATIONAL_STUDENT_REGISTERED',
        targetPath: `students/${studentId}`,
        branchId: 'online-global',
        details: `${regMethod} registration (${country})`,
      });

      const token = signSessionToken({
        uid,
        role: 'international_student',
        branchId: 'online-global',
        branchScope: 'none',
        tokenVersion: 1,
      });
      const csrfToken = setSessionCookie(res, req, token);

      const account = store.getAccountByUid(uid)!;
      return res.status(201).json({
        token,
        csrfToken,
        studentId,
        applicationId,
        user: sanitizeAccount(account),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'International registration failed.';
      return res.status(msg.includes('already') ? 409 : 400).json({ error: msg });
    }
  });

  app.post('/api/auth/international/login', async (req, res) => {
    if (!ensureHttpsForPasswordAuth(req, res)) return;
    if (!checkRateLimit(req, res, 'intl_login', 15, 15 * 60 * 1000)) return;
    try {
      const { email, phoneNumber, countryCode = '+971', password, rememberMe } = req.body as {
        email?: string;
        phoneNumber?: string;
        countryCode?: string;
        password?: string;
        rememberMe?: boolean;
      };
      if (!password) {
        return res.status(400).json({ error: 'Password is required.' });
      }
      let account: AuthAccountRow | null = null;
      if (email?.trim()) {
        account = store.getAccountByEmail(email.trim());
      } else if (phoneNumber?.trim()) {
        const normalized = normalizePhoneNumber(countryCode, phoneNumber);
        account = store.getAccountByPhone(normalized.e164);
      } else {
        return res.status(400).json({ error: 'Enter your registered email or international mobile number.' });
      }

      if (account && account.locked_until && account.locked_until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((account.locked_until - Date.now()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        return res.status(429).json({
          error: `Too many failed sign-in attempts. Please wait ${retryAfterSec} seconds before retrying.`,
          retryAfterSec,
        });
      }

      if (!account || account.role !== 'international_student') {
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      if (account.activation_status === 'pending_activation' || !account.password_hash) {
        return res.status(403).json({
          error:
            'Your account is pending first-time activation. Please verify your Gmail OTP via First-Time Account Activation to set your password.',
          code: 'ACCOUNT_PENDING_ACTIVATION',
          activationRequired: true,
        });
      }

      const valid = await verifyPassword(password, account.password_hash);
      if (!valid) {
        const nextAttempts = (account.failed_login_attempts || 0) + 1;
        const lockMs = computeLockoutDurationMs(nextAttempts);
        store.recordFailedLogin(account.uid, nextAttempts, lockMs > 0 ? Date.now() + lockMs : null);
        store.writeAuditLog({
          actorUid: account.uid,
          actorRole: account.role,
          action: 'INTERNATIONAL_LOGIN_FAILED',
          targetPath: `users/${account.uid}`,
          branchId: account.branch_id,
          details: `Invalid password attempt (${nextAttempts}).`,
        });
        return res.status(401).json({ error: 'Invalid credentials.' });
      }

      if (isBlockedAccountStatus(account.account_status) || account.admission_status === 'Inactive') {
        return res.status(403).json({ error: 'Account is suspended, deactivated, or archived.' });
      }
      if (account.admission_status === 'Rejected') {
        return res.status(403).json({
          error: 'Your admission application was marked Rejected. Contact the institute office for review.',
        });
      }

      store.clearFailedLogins(account.uid);
      if (needsPasswordRehash(account.password_hash)) {
        const upgraded = await hashPassword(password);
        store.upgradePasswordHash(account.uid, upgraded);
      }

      const newTokenVersion = store.rotateSessionTokenVersion(account.uid);
      const freshAccount = store.getAccountByUid(account.uid)!;
      const shouldRemember = rememberMe !== false;
      const ttlSeconds = shouldRemember ? 7 * 24 * 3600 : null;
      const token = signSessionToken(
        {
          uid: freshAccount.uid,
          role: freshAccount.role,
          branchId: freshAccount.branch_id,
          branchScope: 'none',
          tokenVersion: newTokenVersion,
        },
        ttlSeconds ?? undefined
      );
      const csrfToken = setSessionCookie(res, req, token, undefined, ttlSeconds);

      return res.json({ token, csrfToken, user: sanitizeAccount(freshAccount) });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'International login failed.' });
    }
  });

  // =========================================================================
  // MODULE 4: STUDENT SELF-SCOPED PROFILE (NEVER EXPOSES OTHER STUDENTS)
  // =========================================================================

  app.get('/api/student/me', requireAuth, (req: AuthedRequest, res) => {
    const uid = req.authCtx!.uid;
    const acc = store.getAccountByUid(uid);
    const studentRow = store.db.prepare('SELECT * FROM students WHERE uid = ?').get(uid);
    return res.json({
      profile: acc ? sanitizeAccount(acc) : null,
      studentRecord: studentRow || null,
    });
  });

  app.get('/api/student/learning-access', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const acc = store.getAccountByUid(ctx.uid);
    const active = ctx.accountStatus === 'active' && ctx.admissionStatus !== 'Inactive' && ctx.admissionStatus !== 'Rejected';
    return res.json({
      authorized: active,
      uid: ctx.uid,
      role: ctx.role,
      branchId: ctx.branchId,
      curriculum: acc?.curriculum || 'cbse',
      admissionStatus: ctx.admissionStatus,
      unlockedModules: active
        ? [
            { id: 'videos', label: 'Video Lectures', route: 'videos' },
            { id: 'library', label: 'Study Notes', route: 'library' },
            { id: 'exam', label: 'Online Tests', route: 'exam' },
            { id: 'student', label: 'My Progress', route: ctx.role === 'international_student' ? 'international' : 'student' },
          ]
        : [],
    });
  });

  // =========================================================================
  // PUBLIC HOMEPAGE CMS DATA & INTERACTIVE SAMPLE TEST
  // =========================================================================

  app.get(['/api/public/site-data', '/api/site-data'], (_req, res) => {
    return res.json(store.getPublicSiteData());
  });

  app.post('/api/public/sample-test/submit', (req, res) => {
    if (!checkRateLimit(req, res, 'public_sample_test', 30, 15 * 60 * 1000)) return;
    try {
      const { studentName = 'Guest Scholar', classLevel = 'Class 10', answers } = req.body as {
        studentName?: string;
        classLevel?: string;
        answers?: Record<string, number>;
      };

      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        return res.status(400).json({ error: 'Answers map is required to grade the sample test.' });
      }

      const questions = store.getSampleTestQuestionsWithAnswers();
      if (questions.length === 0) {
        return res.status(503).json({ error: 'Sample test bank is temporarily empty.' });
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
      const attemptId = store.generateId('st_attempt');
      const now = store.nowIso();

      store.db
        .prepare(
          `INSERT INTO sample_test_attempts (
            attempt_id, student_name, class_level, score, max_score, percentage, answers_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          attemptId,
          String(studentName || 'Guest Scholar').trim().slice(0, 100) || 'Guest Scholar',
          String(classLevel || 'Class 10').trim().slice(0, 40),
          score,
          maxScore,
          percentage,
          JSON.stringify(answers),
          now
        );

      return res.status(201).json({
        attemptId,
        score,
        maxScore,
        percentage,
        submittedAt: now,
        results,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to grade sample test.' });
    }
  });

  // =========================================================================
  // MODULE 5 & 6: PUBLIC ENQUIRIES -> ADMIN NOTIFICATIONS & ADMISSIONS
  // =========================================================================

  app.post('/api/enquiries', async (req, res) => {
    if (!checkRateLimit(req, res, 'public_enquiries', 10, 15 * 60 * 1000)) return;
    try {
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
      } = req.body as {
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
      };

      if (!studentName?.trim() || !phone?.trim() || phone.trim().length < 6) {
        return res.status(400).json({ error: 'Student name and valid contact number are required.' });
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

      const existing = store.db
        .prepare('SELECT * FROM public_enquiries WHERE idempotency_key = ?')
        .get(derivedKey) as { enquiry_id: string } | undefined;

      if (existing) {
        return res.status(200).json({
          enquiryId: existing.enquiry_id,
          deduplicated: true,
          duplicateDetected: true,
          admissionStatus: 'New Enquiry',
        });
      }

      const dupRow = store.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM public_enquiries
           WHERE (phone_e164 IS NOT NULL AND phone_e164 = ?)
              OR (email IS NOT NULL AND LOWER(email) = ?)`
        )
        .get(e164Phone || '', cleanEmail || '') as { cnt: number };
      const dupStudentRow = store.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM students
           WHERE COALESCE(archived, 0) = 0
             AND ((phone_e164 IS NOT NULL AND phone_e164 = ?)
               OR (email IS NOT NULL AND LOWER(email) = ?))`
        )
        .get(e164Phone || '', cleanEmail || '') as { cnt: number };
      const existingEnquiryCount = Number(dupRow?.cnt || 0) + Number(dupStudentRow?.cnt || 0);
      const duplicateDetected = existingEnquiryCount > 0;

      const enquiryId = store.generateId('enq');
      const applicationId = store.generateId('app');
      const now = store.nowIso();

      store.db.exec('BEGIN');
      try {
        store.db
          .prepare(
            `INSERT INTO public_enquiries (
              enquiry_id, idempotency_key, student_name, guardian_name, phone_e164, phone_raw, country_code,
              email, program, board, district, state, city, country, subjects_json,
              message, branch_name, branch_id, study_mode, admission_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Enquiry', ?, ?)`
          )
          .run(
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
          );

        store.db
          .prepare(
            `INSERT INTO admission_applications (
              application_id, student_id, uid, full_name, guardian_name, phone_e164, country_code, email,
              class_id, subject, board, district, state, city, country, subjects_json,
              message, branch_id, academic_session, learning_mode, registration_method,
              phone_verified, email_verified, admission_status, notes, created_at, updated_at
            ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-27', ?, 'public_enquiry', 0, 0, 'New Enquiry', ?, ?, ?)`
          )
          .run(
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
          );
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }

      const emailAlertStatus = await sendAdminAlertEmail({
        subject: `[ERI] New Admission Enquiry: ${cleanName} (${cleanBranchName})`,
        text: `Enquiry from ${cleanName}${cleanGuardian ? ` (Guardian: ${cleanGuardian})` : ''}\nPhone: ${e164Phone}\nProgram: ${cleanProgram}${cleanBoard ? `\nBoard: ${cleanBoard}` : ''}${cleanSubjects.length ? `\nSubjects: ${cleanSubjects.join(', ')}` : ''}\nBranch: ${cleanBranchName}\nStudy Mode: ${studyMode}${duplicateDetected ? '\nNote: Duplicate contact detected in records.' : ''}${cleanMessage ? `\nMessage: ${cleanMessage}` : ''}\nStatus: New Enquiry`,
      });

      const notif = store.createNotificationIdempotent({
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

      return res.status(201).json({
        enquiryId,
        applicationId,
        notificationId: notif.notification.notification_id,
        duplicateDetected,
        existingEnquiryCount,
        admissionStatus: 'New Enquiry',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit enquiry.' });
    }
  });

  // ADMIN NOTIFICATION CENTER
  app.get('/api/admin/notifications', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    const notifications = store.listNotifications(scope);
    const admissions = store.listAdmissions(scope);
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

    return res.json({
      notifications,
      counts: {
        unreadCount,
        newEnquiriesCount,
        newRegistrationsCount,
        pendingApprovalsCount,
      },
    });
  });

  app.patch('/api/admin/notifications/:id/read', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const readFlag = req.body?.read === false ? 0 : 1;
    const existing = store.db
      .prepare('SELECT * FROM notifications WHERE notification_id = ?')
      .get(id) as { branch_id: ServerBranchId } | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Notification not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && existing.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch notification access denied.' });
    }
    store.db
      .prepare('UPDATE notifications SET read = ?, updated_at = ? WHERE notification_id = ?')
      .run(readFlag, store.nowIso(), id);

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: readFlag ? 'NOTIFICATION_MARKED_READ' : 'NOTIFICATION_MARKED_UNREAD',
      targetPath: `notifications/${id}`,
      branchId: existing.branch_id,
    });
    return res.json({ updated: true, read: Boolean(readFlag) });
  });

  // ADMIN ADMISSION MANAGEMENT
  app.get('/api/admin/admissions', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
    return res.json({
      applications: store.listAdmissions(scope, statusFilter),
    });
  });

  const handleApproveAdmission = (req: AuthedRequest, res: Response) => {
    const { id } = req.params;
    const appRow = store.db
      .prepare('SELECT * FROM admission_applications WHERE application_id = ?')
      .get(id) as
      | {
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
        }
      | undefined;

    if (!appRow) {
      return res.status(404).json({ error: 'Admission application not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && appRow.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch admission modification denied.' });
    }

    const nextBranch = req.body?.branchId ? toSafeBranch(req.body.branchId) : appRow.branch_id;
    if (req.authCtx!.role === 'branch_manager' && nextBranch !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Branch managers cannot transfer admissions to another branch.' });
    }
    const nextClass = String(req.body?.classId || appRow.class_id || 'Class 12').slice(0, 40);
    const nextBatch = String(req.body?.batchId || appRow.batch_id || 'Bio-A').slice(0, 64);
    const nextSession = String(req.body?.academicSession || appRow.academic_session || '2026-27').slice(0, 32);
    const studentId = appRow.student_id || store.generateStudentId();
    const now = store.nowIso();

    store.db.exec('BEGIN');
    try {
      store.db
        .prepare(
          `UPDATE admission_applications
           SET student_id = ?, branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
               admission_status = 'Admitted', updated_at = ?
           WHERE application_id = ?`
        )
        .run(studentId, nextBranch, nextClass, nextBatch, nextSession, now, id);

      if (appRow.uid) {
        store.db
          .prepare(
            `UPDATE auth_accounts
             SET student_id = ?, branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
                 admission_status = 'Admitted', updated_at = ?
             WHERE uid = ?`
          )
          .run(studentId, nextBranch, nextClass, nextBatch, nextSession, now, appRow.uid);
      }

      const existingStu = store.db.prepare('SELECT student_id FROM students WHERE student_id = ?').get(studentId);
      if (existingStu) {
        store.db
          .prepare(
            `UPDATE students
             SET branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
                 admission_status = 'Admitted', account_status = 'active', updated_at = ?
             WHERE student_id = ?`
          )
          .run(nextBranch, nextClass, nextBatch, nextSession, now, studentId);
      } else {
        store.db
          .prepare(
            `INSERT INTO students (
              student_id, uid, roll_no, full_name, phone_e164, country_code, email, guardian_name,
              class_id, subject, branch_id, batch_id, academic_session, curriculum,
              registration_method, phone_verified, email_verified, admission_status, account_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Admitted', 'active', ?, ?)`
          )
          .run(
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
          );
      }

      store.db
        .prepare(
          `UPDATE notifications
           SET admission_status = 'Admitted', student_id = ?, read = 1, updated_at = ?
           WHERE application_id = ?`
        )
        .run(studentId, now, id);
      store.db.exec('COMMIT');
    } catch (txErr) {
      store.db.exec('ROLLBACK');
      throw txErr;
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'ADMISSION_APPROVED',
      targetPath: `admissionApplications/${id}`,
      branchId: nextBranch,
      details: `Approved student ${studentId} into ${nextBranch} (${nextClass} / ${nextBatch}).`,
    });

    return res.json({
      approved: true,
      applicationId: id,
      studentId,
      admissionStatus: 'Admitted',
      branchId: nextBranch,
      classId: nextClass,
      batchId: nextBatch,
      academicSession: nextSession,
    });
  };

  app.post('/api/admin/admissions/:id/approve', requireAdminOrManager, handleApproveAdmission);

  app.post('/api/admin/admissions/:id/reject', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const reason = String(req.body?.reason || 'Rejected by administrator').slice(0, 300);
    const appRow = store.db
      .prepare('SELECT application_id, uid, student_id, branch_id FROM admission_applications WHERE application_id = ?')
      .get(id) as { application_id: string; uid: string | null; student_id: string | null; branch_id: ServerBranchId } | undefined;
    if (!appRow) {
      return res.status(404).json({ error: 'Admission application not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && appRow.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch admission access denied.' });
    }

    const now = store.nowIso();
    store.db
      .prepare(
        `UPDATE admission_applications SET admission_status = 'Rejected', notes = ?, updated_at = ? WHERE application_id = ?`
      )
      .run(reason, now, id);
    if (appRow.uid) {
      store.db
        .prepare(`UPDATE auth_accounts SET admission_status = 'Rejected', updated_at = ? WHERE uid = ?`)
        .run(now, appRow.uid);
    }
    if (appRow.student_id) {
      store.db
        .prepare(`UPDATE students SET admission_status = 'Rejected', updated_at = ? WHERE student_id = ?`)
        .run(now, appRow.student_id);
    }
    store.db
      .prepare(`UPDATE notifications SET admission_status = 'Rejected', read = 1, updated_at = ? WHERE application_id = ?`)
      .run(now, id);

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'ADMISSION_REJECTED',
      targetPath: `admissionApplications/${id}`,
      branchId: appRow.branch_id,
      details: reason,
    });

    return res.json({ rejected: true, admissionStatus: 'Rejected' });
  });

  app.post('/api/admin/admissions/:id/convert', requireAdminOrManager, handleApproveAdmission);

  // ENQUIRY CRM MANAGEMENT
  app.get('/api/admin/enquiries', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
    return res.json({ enquiries: store.listEnquiries(scope, statusFilter) });
  });

  app.patch('/api/admin/enquiries/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const row = store.db
      .prepare('SELECT * FROM public_enquiries WHERE enquiry_id = ?')
      .get(id) as { enquiry_id: string; branch_id: ServerBranchId } | undefined;
    if (!row) {
      return res.status(404).json({ error: 'Enquiry not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && row.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch enquiry access denied.' });
    }

    const { admissionStatus, followUpDate, followUpNotes, assignedToUid, branchId } = req.body as {
      admissionStatus?: string;
      followUpDate?: string | null;
      followUpNotes?: string | null;
      assignedToUid?: string | null;
      branchId?: string;
    };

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
    if (req.authCtx!.role === 'branch_manager' && nextBranch !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Branch managers cannot transfer enquiries to another branch.' });
    }
    const now = store.nowIso();

    store.db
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
      .run(
        nextStatus ?? null,
        followUpDate === undefined ? null : followUpDate ? String(followUpDate).slice(0, 40) : null,
        followUpNotes === undefined ? null : followUpNotes ? String(followUpNotes).slice(0, 600) : null,
        assignedToUid === undefined ? null : assignedToUid ? String(assignedToUid).slice(0, 80) : null,
        nextBranch,
        now,
        id
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'ENQUIRY_CRM_UPDATED',
      targetPath: `publicEnquiries/${id}`,
      branchId: nextBranch,
      details: JSON.stringify({ admissionStatus: nextStatus, followUpDate }),
    });

    return res.json({ updated: true, enquiryId: id, admissionStatus: nextStatus });
  });

  app.delete('/api/admin/enquiries/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const row = store.db
      .prepare('SELECT enquiry_id, branch_id, student_name FROM public_enquiries WHERE enquiry_id = ?')
      .get(id) as { enquiry_id: string; branch_id: ServerBranchId; student_name: string } | undefined;
    if (!row) {
      return res.status(404).json({ error: 'Enquiry not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && row.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch enquiry deletion denied.' });
    }
    store.db.prepare('DELETE FROM public_enquiries WHERE enquiry_id = ?').run(id);
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'ENQUIRY_DELETED',
      targetPath: `publicEnquiries/${id}`,
      branchId: row.branch_id,
      details: `Deleted enquiry for ${row.student_name}`,
    });
    return res.json({ deleted: true, enquiryId: id });
  });

  app.post('/api/admin/enquiries/:id/convert', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const enq = store.db
      .prepare('SELECT * FROM public_enquiries WHERE enquiry_id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!enq) {
      return res.status(404).json({ error: 'Enquiry not found.' });
    }
    const enqBranch = String(enq.branch_id) as ServerBranchId;
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && enqBranch !== scope) {
      return res.status(403).json({ error: 'Cross-branch enquiry conversion denied.' });
    }

    const body = (req.body || {}) as {
      branchId?: string;
      classId?: string;
      batchId?: string;
      academicSession?: string;
      board?: string;
    };
    const nextBranch = body.branchId ? toSafeBranch(body.branchId) : enqBranch;
    if (req.authCtx!.role === 'branch_manager' && nextBranch !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Branch managers cannot transfer converted students to another branch.' });
    }
    const nextClass = String(body.classId || enq.program || 'Class 10').slice(0, 40);
    const nextBatch = String(body.batchId || 'Alpha-A').slice(0, 64);
    const nextSession = String(body.academicSession || '2026-27').slice(0, 32);
    const nextBoard = String(body.board || enq.board || (nextBranch === 'online-global' ? 'IGCSE' : 'CBSE')).slice(0, 60);
    const studentId = enq.converted_student_id ? String(enq.converted_student_id) : store.generateStudentId();
    const now = store.nowIso();

    let batchCapacityWarning: string | null = null;
    const batchMatch = store.db
      .prepare('SELECT batch_id, capacity FROM batches WHERE name = ? AND branch_id = ? AND COALESCE(archived, 0) = 0')
      .get(nextBatch, nextBranch) as { batch_id: string; capacity: number } | undefined;
    if (batchMatch) {
      const cntRow = store.db
        .prepare("SELECT COUNT(*) AS cnt FROM students WHERE batch_id = ? AND branch_id = ? AND COALESCE(archived, 0) = 0 AND admission_status != 'Rejected'")
        .get(nextBatch, nextBranch) as { cnt: number };
      if (Number(cntRow?.cnt || 0) >= Number(batchMatch.capacity || 40)) {
        batchCapacityWarning = `Batch "${nextBatch}" has reached its configured capacity of ${batchMatch.capacity} seats.`;
      }
    }

    const existingStu = store.db.prepare('SELECT student_id FROM students WHERE student_id = ?').get(studentId);
    store.db.exec('BEGIN');
    try {
      if (!existingStu) {
        store.db
          .prepare(
            `INSERT INTO students (
              student_id, uid, roll_no, full_name, phone_e164, country_code, email, guardian_name,
              class_id, subject, board, district, state, city, country, subjects_json,
              branch_id, batch_id, academic_session, curriculum,
              registration_method, phone_verified, email_verified, admission_status, account_status, created_at, updated_at
            ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'enquiry_conversion', 0, 0, 'Admitted', 'active', ?, ?)`
          )
          .run(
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
          );
      }

      store.db
        .prepare(
          `UPDATE public_enquiries
           SET admission_status = 'Admission confirmed', converted_student_id = ?, branch_id = ?, updated_at = ?
           WHERE enquiry_id = ?`
        )
        .run(studentId, nextBranch, now, id);

      store.db
        .prepare(
          `UPDATE admission_applications
           SET student_id = ?, branch_id = ?, class_id = ?, batch_id = ?, academic_session = ?,
               admission_status = 'Admitted', updated_at = ?
           WHERE full_name = ? AND phone_e164 IS ? AND admission_status = 'New Enquiry'`
        )
        .run(
          studentId,
          nextBranch,
          nextClass,
          nextBatch,
          nextSession,
          now,
          String(enq.student_name),
          enq.phone_e164 ? String(enq.phone_e164) : null
        );
      store.db.exec('COMMIT');
    } catch (txErr) {
      store.db.exec('ROLLBACK');
      throw txErr;
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'ENQUIRY_CONVERTED_TO_ADMISSION',
      targetPath: `publicEnquiries/${id}`,
      branchId: nextBranch,
      details: `Converted enquiry ${id} to student ${studentId} (${nextClass} / ${nextBatch}).`,
    });

    return res.status(201).json({
      converted: true,
      enquiryId: id,
      studentId,
      admissionStatus: 'Admission confirmed',
      branchId: nextBranch,
      classId: nextClass,
      batchId: nextBatch,
      batchCapacityWarning,
    });
  });

  app.get('/api/admin/students', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    const includeArchived = req.query.includeArchived === 'true';
    return res.json({ students: store.listStudents(scope, includeArchived) });
  });

  app.post('/api/admin/students', requireAdminOrManager, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      if (
        'password' in body ||
        'initialPassword' in body ||
        'temporaryPassword' in body ||
        'issueTemporaryPassword' in body
      ) {
        return res.status(400).json({
          error:
            'Administrators cannot create, view, or assign passwords for students. The student sets their own private password during First-Time Account Activation via Gmail OTP.',
        });
      }

      const fullName = String(body.fullName || '').trim();
      const guardianName = String(body.guardianName || 'Parent / Guardian').trim().slice(0, 120);
      const motherName = body.motherName ? String(body.motherName).trim().slice(0, 120) : null;
      const dob = body.dob ? String(body.dob).trim().slice(0, 32) : null;
      const gender = body.gender ? String(body.gender).trim().slice(0, 24) : null;
      const address = body.address ? String(body.address).trim().slice(0, 240) : null;
      const admissionDate = body.admissionDate
        ? String(body.admissionDate).trim().slice(0, 32)
        : store.nowIso().slice(0, 10);
      const assignedTeacherUid = body.assignedTeacherUid ? String(body.assignedTeacherUid).trim().slice(0, 80) : null;
      const emailRaw = body.email ? String(body.email).trim().toLowerCase() : '';
      const phoneRaw = body.phoneNumber ? String(body.phoneNumber).trim() : '';
      const countryCode = String(body.countryCode || '+91');
      const requestedAdmNo = body.admissionNumber ? String(body.admissionNumber).trim().toUpperCase().slice(0, 48) : '';
      const requestedStudentId = body.studentId ? String(body.studentId).trim().toUpperCase().slice(0, 48) : '';
      const requestedRollNo = body.rollNo ? String(body.rollNo).trim().toUpperCase().slice(0, 48) : '';
      const requestedBranch = toSafeBranch(body.branchId ? String(body.branchId) : req.authCtx!.branchId);
      const branchId = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : requestedBranch;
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
        return res.status(400).json({ error: 'Student full name is required.' });
      }
      if (!phoneRaw || !emailRaw) {
        return res.status(400).json({
          error:
            'Registered mobile number and valid email address are required so the student can activate their account via Gmail OTP and sign in with mobile + password.',
        });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        return res.status(400).json({ error: 'Enter a valid email address.' });
      }
      if (requestedAdmNo && !/^[A-Z0-9_-]{4,48}$/.test(requestedAdmNo)) {
        return res.status(400).json({
          error: 'Admission number must be 4–48 characters (letters, digits, hyphens, or underscores).',
        });
      }
      if (requestedStudentId && !/^[A-Z0-9_-]{4,48}$/.test(requestedStudentId)) {
        return res.status(400).json({
          error: 'Student ID must be 4–48 characters (letters, digits, hyphens, or underscores).',
        });
      }

      const norm = normalizePhoneNumber(countryCode, phoneRaw);
      const normalizedPhone = { e164: norm.e164, countryCode: norm.countryCode };

      if (store.getAccountByEmail(emailRaw)) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      if (store.getAccountByPhone(normalizedPhone.e164)) {
        return res.status(409).json({ error: 'An account with this mobile number already exists.' });
      }
      if (requestedAdmNo && store.isAdmissionNumberTaken(requestedAdmNo)) {
        return res.status(409).json({ error: 'This admission number is already assigned to another student.' });
      }
      if (requestedStudentId && store.isStudentIdTaken(requestedStudentId)) {
        return res.status(409).json({ error: 'This Student ID is already assigned to another student.' });
      }

      let batchCapacityWarning: string | null = null;
      const batchMatch = store.db
        .prepare('SELECT capacity FROM batches WHERE name = ? AND branch_id = ? AND COALESCE(archived, 0) = 0')
        .get(batchId, branchId) as { capacity: number } | undefined;
      if (batchMatch) {
        const cntRow = store.db
          .prepare("SELECT COUNT(*) AS cnt FROM students WHERE batch_id = ? AND branch_id = ? AND COALESCE(archived, 0) = 0 AND admission_status != 'Rejected'")
          .get(batchId, branchId) as { cnt: number };
        if (Number(cntRow?.cnt || 0) >= Number(batchMatch.capacity || 40)) {
          batchCapacityWarning = `Batch "${batchId}" has reached capacity (${batchMatch.capacity} seats).`;
        }
      }

      let resolvedFeeAmount = requestedBase ?? 2500;
      if (feePlanId && requestedBase === null) {
        const planRow = store.db.prepare('SELECT amount FROM fee_plans WHERE plan_id = ?').get(feePlanId) as
          | { amount: number }
          | undefined;
        if (planRow) resolvedFeeAmount = Number(planRow.amount || 2500);
      }
      const netFee = Math.max(0, resolvedFeeAmount - discountAmount);
      const clampedPaid = Math.min(netFee, initialPaid);
      const dueFee = Math.max(0, netFee - clampedPaid);
      const feeStatus: 'Paid' | 'Partial' | 'Unpaid' =
        dueFee === 0 ? 'Paid' : clampedPaid > 0 ? 'Partial' : 'Unpaid';

      const studentId = requestedStudentId || store.generateStudentId();
      const admissionNumber = requestedAdmNo || store.generateAdmissionNumber();
      const rollNo = requestedRollNo || admissionNumber;
      const uid = store.generateId('stu_u');
      const applicationId = store.generateId('app');
      const now = store.nowIso();
      const subjectDisplay = subjects.length ? subjects.join(', ').slice(0, 120) : board;

      store.db.exec('BEGIN');
      try {
        store.db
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
          .run(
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
          );

        store.db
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
          .run(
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
          );

        store.db
          .prepare(
            `INSERT INTO admission_applications (
              application_id, student_id, uid, full_name, phone_e164, country_code, email, guardian_name,
              mother_name, dob, gender, address, admission_date, assigned_teacher_uid,
              class_id, subject, board, district, state, city, country, subjects_json,
              branch_id, batch_id, academic_session, learning_mode, registration_method,
              phone_verified, email_verified, admission_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_preregistered', 1, 0, 'Admitted', ?, ?)`
          )
          .run(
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
          );

        if (resolvedFeeAmount > 0 || clampedPaid > 0) {
          const ledgerId = store.generateId('fee');
          const receiptNo = clampedPaid > 0 ? `#ERI-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}` : null;
          store.db
            .prepare(
              `INSERT INTO fee_ledger (
                ledger_id, student_id, student_uid, branch_id, plan_id, billing_label,
                base_amount, discount_amount, net_amount, paid_amount, due_amount, due_date, status,
                payment_method, receipt_no, verified_by_uid, paid_at, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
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
              req.authCtx!.uid,
              clampedPaid > 0 ? now : null,
              discountReason || null,
              now,
              now
            );
          if (clampedPaid > 0) {
            store.recordFeeTransactionAndReceipt({
              ledgerId,
              studentId,
              studentUid: uid,
              branchId,
              amount: clampedPaid,
              paymentMethod: 'Cash / Counter',
              preferredReceiptNo: receiptNo,
              recordedByUid: req.authCtx!.uid,
              notes: discountReason || 'Initial admission fee collection',
              paidAt: now,
              billingLabel: `Admission Tuition (${academicSession})`,
              totalNet: netFee,
              balanceAfter: dueFee,
            });
          }
        }
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'STUDENT_PREREGISTERED',
        targetPath: `students/${studentId}`,
        branchId,
        details: `Pre-registered ${fullName.slice(0, 80)} (${admissionNumber}, pending_activation).`,
      });

      const createdStudent = store.db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentId);
      return res.status(201).json({
        created: true,
        studentId,
        admissionNumber,
        uid,
        student: createdStudent,
        activationStatus: 'pending_activation',
        batchCapacityWarning,
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create student.' });
    }
  });

  app.patch('/api/admin/students/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const stu = store.db.prepare('SELECT * FROM students WHERE student_id = ?').get(id) as
      | { student_id: string; uid: string | null; branch_id: ServerBranchId; batch_id: string; archived?: number }
      | undefined;
    if (!stu) {
      return res.status(404).json({ error: 'Student record not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && stu.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch student modification denied.' });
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
    } = req.body as {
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
    };

    const nextBranch = branchId ? toSafeBranch(branchId) : stu.branch_id;
    if (req.authCtx!.role === 'branch_manager' && nextBranch !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Branch managers cannot transfer students across branches.' });
    }
    const nextBatch = batchId ? batchId.slice(0, 64) : stu.batch_id;
    const nextArchived = typeof archived === 'boolean' ? (archived ? 1 : 0) : Number(stu.archived || 0);
    const nextAccountStatus =
      nextArchived === 1 ? 'suspended' : accountStatus === 'suspended' ? 'suspended' : 'active';
    const nextAdmissionStatus: AdmissionStatusValue =
      admissionStatus || (nextAccountStatus === 'suspended' ? 'Inactive' : 'Admitted');
    const now = store.nowIso();

    let batchCapacityWarning: string | null = null;
    if (nextBatch !== stu.batch_id || nextBranch !== stu.branch_id) {
      const batchMatch = store.db
        .prepare('SELECT capacity FROM batches WHERE name = ? AND branch_id = ? AND COALESCE(archived, 0) = 0')
        .get(nextBatch, nextBranch) as { capacity: number } | undefined;
      if (batchMatch) {
        const cntRow = store.db
          .prepare("SELECT COUNT(*) AS cnt FROM students WHERE batch_id = ? AND branch_id = ? AND COALESCE(archived, 0) = 0 AND admission_status != 'Rejected' AND student_id != ?")
          .get(nextBatch, nextBranch, id) as { cnt: number };
        if (Number(cntRow?.cnt || 0) >= Number(batchMatch.capacity || 40)) {
          batchCapacityWarning = `Batch "${nextBatch}" has reached its configured capacity (${batchMatch.capacity} seats).`;
        }
      }
    }

    const subjectsJson = Array.isArray(subjects)
      ? JSON.stringify(subjects.map((s) => String(s).trim()).filter(Boolean).slice(0, 15))
      : null;

    store.db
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
      .run(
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
      );

    if (stu.uid) {
      const bump = nextAccountStatus === 'suspended' || nextAdmissionStatus === 'Inactive' ? 1 : 0;
      store.db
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
        .run(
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
        );
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: nextArchived ? 'STUDENT_ARCHIVED' : nextAccountStatus === 'suspended' ? 'STUDENT_DEACTIVATED' : 'STUDENT_PROFILE_UPDATED',
      targetPath: `students/${id}`,
      branchId: nextBranch,
      details: JSON.stringify({ branchId: nextBranch, classId, batchId: nextBatch, admissionStatus: nextAdmissionStatus, accountStatus: nextAccountStatus, archived: nextArchived }),
    });

    return res.json({ updated: true, studentId: id, admissionStatus: nextAdmissionStatus, accountStatus: nextAccountStatus, archived: Boolean(nextArchived), batchCapacityWarning });
  });

  app.post('/api/admin/students/:id/transfer', requireAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const { targetBranchId, targetBatchId, targetClassId, reason } = req.body as {
      targetBranchId?: string;
      targetBatchId?: string;
      targetClassId?: string;
      reason?: string;
    };
    const validBranches: ServerBranchId[] = ['sobhan', 'allalpatti', 'online-global'];
    const cleanTargetBranch = String(targetBranchId || '').trim() as ServerBranchId;
    if (!validBranches.includes(cleanTargetBranch)) {
      return res.status(400).json({ error: 'Valid targetBranchId (sobhan, allalpatti, online-global) is required.' });
    }

    const stu = store.db
      .prepare('SELECT student_id, uid, branch_id, batch_id, class_id, full_name FROM students WHERE student_id = ?')
      .get(id) as
      | {
          student_id: string;
          uid: string | null;
          branch_id: ServerBranchId;
          batch_id: string;
          class_id: string;
          full_name: string;
        }
      | undefined;
    if (!stu) {
      return res.status(404).json({ error: 'Student record not found.' });
    }
    const nextBatch = targetBatchId?.trim() ? targetBatchId.trim().slice(0, 80) : stu.batch_id;
    const nextClass = targetClassId?.trim() ? targetClassId.trim().slice(0, 40) : stu.class_id;
    if (stu.branch_id === cleanTargetBranch && nextBatch === stu.batch_id && nextClass === stu.class_id) {
      return res.status(400).json({ error: 'Student is already assigned to that branch and batch.' });
    }

    const now = store.nowIso();
    store.db.exec('BEGIN');
    try {
      store.db
        .prepare('UPDATE students SET branch_id = ?, batch_id = ?, class_id = ?, updated_at = ? WHERE student_id = ?')
        .run(cleanTargetBranch, nextBatch, nextClass, now, id);
      if (stu.uid) {
        store.db
          .prepare(
            'UPDATE auth_accounts SET branch_id = ?, batch_id = ?, token_version = token_version + 1, updated_at = ? WHERE uid = ?'
          )
          .run(cleanTargetBranch, nextBatch, now, stu.uid);
      }
      store.db.exec('COMMIT');
    } catch (txErr) {
      store.db.exec('ROLLBACK');
      throw txErr;
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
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

    return res.json({
      transferred: true,
      studentId: id,
      fromBranchId: stu.branch_id,
      toBranchId: cleanTargetBranch,
      batchId: nextBatch,
      classId: nextClass,
    });
  });

  app.delete('/api/admin/students/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const hardDelete = req.query.hard === 'true';
    const stu = store.db
      .prepare('SELECT student_id, uid, branch_id, full_name FROM students WHERE student_id = ?')
      .get(id) as { student_id: string; uid: string | null; branch_id: ServerBranchId; full_name: string } | undefined;
    if (!stu) {
      return res.status(404).json({ error: 'Student record not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && stu.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch student deletion denied.' });
    }
    if (hardDelete && !isAnyAdminRole(req.authCtx!.role)) {
      return res.status(403).json({ error: 'Permanent student deletion is restricted to Super Administrators.' });
    }

    const now = store.nowIso();
    if (hardDelete) {
      store.db.exec('BEGIN');
      try {
        store.db.prepare('DELETE FROM fee_ledger WHERE student_id = ?').run(id);
        store.db.prepare('DELETE FROM admission_applications WHERE student_id = ?').run(id);
        store.db.prepare('DELETE FROM students WHERE student_id = ?').run(id);
        if (stu.uid) {
          store.db.prepare('DELETE FROM auth_accounts WHERE uid = ?').run(stu.uid);
        }
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }
    } else {
      store.db
        .prepare("UPDATE students SET archived = 1, account_status = 'suspended', admission_status = 'Inactive', updated_at = ? WHERE student_id = ?")
        .run(now, id);
      if (stu.uid) {
        store.db
          .prepare("UPDATE auth_accounts SET account_status = 'suspended', admission_status = 'Inactive', token_version = token_version + 1, updated_at = ? WHERE uid = ?")
          .run(now, stu.uid);
      }
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: hardDelete ? 'STUDENT_HARD_DELETED' : 'STUDENT_ARCHIVED',
      targetPath: `students/${id}`,
      branchId: stu.branch_id,
      details: `${hardDelete ? 'Permanently deleted' : 'Archived'} student ${stu.full_name}`,
    });

    return res.json({ deleted: true, archived: !hardDelete, studentId: id });
  });

  app.post('/api/admin/students/:id/activation-token', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const stu = store.db
      .prepare('SELECT student_id, uid, branch_id, full_name, archived FROM students WHERE student_id = ?')
      .get(id) as
      | { student_id: string; uid: string | null; branch_id: ServerBranchId; full_name: string; archived?: number }
      | undefined;
    if (!stu) {
      return res.status(404).json({ error: 'Student record not found.' });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && stu.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch student activation token access denied.' });
    }
    const account = stu.uid ? store.getAccountByUid(stu.uid) : null;
    if (!account || isAnyAdminRole(account.role)) {
      return res.status(403).json({ error: 'Student login account is not eligible for activation token issuance.' });
    }
    if (
      Number(stu.archived || 0) === 1 ||
      isBlockedAccountStatus(account.account_status) ||
      account.admission_status === 'Inactive' ||
      account.admission_status === 'Rejected'
    ) {
      return res.status(403).json({
        error: 'Cannot issue an activation or setup link for a suspended, inactive, archived, or rejected student.',
      });
    }

    const rawToken = generateResetToken();
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = Date.now() + 30 * 60 * 1000;
    const resetReq = store.createPasswordResetRequest({
      targetUid: account.uid,
      requestedRole: account.role,
      identifierSubmitted: stu.student_id,
      verificationNote: 'Admin-issued single-use first-time activation / setup token',
      status: 'token_issued',
      tokenHash,
      tokenExpiresAt: expiresAt,
      approvedByUid: req.authCtx!.uid,
    });

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'STUDENT_ACTIVATION_TOKEN_ISSUED',
      targetPath: `students/${id}`,
      branchId: stu.branch_id,
      details: `Issued single-use 30-min activation/setup token for ${stu.full_name} (${id}).`,
    });

    return res.json({
      issued: true,
      requestId: resetReq.request_id,
      studentId: id,
      resetToken: rawToken,
      activationPath: `/#/login?resetToken=${encodeURIComponent(rawToken)}`,
      expiresAt,
    });
  });

  // =========================================================================
  // BATCHES & CAPACITY MANAGEMENT
  // =========================================================================

  app.get('/api/batches', async (req: AuthedRequest, res) => {
    const resolved = await resolveRequestAuth(req).catch(() => ({ ok: false as const, ctx: undefined }));
    const ctx = resolved.ok ? resolved.ctx : undefined;
    let scope: ServerBranchScope = 'all';
    if (ctx?.role === 'branch_manager') {
      scope = ctx.branchId;
    } else if (typeof req.query.branchId === 'string' && req.query.branchId !== 'all') {
      scope = toSafeBranch(req.query.branchId);
    }
    const includeArchived = req.query.includeArchived === 'true' && isAdminOrManagerRole(ctx?.role);
    return res.json({ batches: store.listBatches(scope, includeArchived) });
  });

  app.post('/api/batches', requireAdminOrManager, (req: AuthedRequest, res) => {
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
    } = req.body as {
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
    };

    if (!name?.trim()) {
      return res.status(400).json({ error: 'Batch name is required.' });
    }
    const targetBranch =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : toSafeBranch(branchId || req.authCtx!.branchId);
    const cleanName = name.trim().slice(0, 64);
    const safeCapacity = Math.max(1, Math.min(500, Math.round(Number(capacity) || 40)));
    const batchId = store.generateId('batch');
    const now = store.nowIso();

    store.db
      .prepare(
        `INSERT INTO batches (
          batch_id, name, branch_id, class_level, board, subjects_json,
          teacher_uid, teacher_name, schedule_summary, capacity, archived, published, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(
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
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'BATCH_CREATED',
      targetPath: `batches/${batchId}`,
      branchId: targetBranch,
      details: `Created batch ${cleanName} (${classLevel}, capacity ${safeCapacity}).`,
    });

    const created = store.listBatches(targetBranch, true).find((b) => b.batchId === batchId);
    return res.status(201).json({ created: true, batch: created });
  });

  app.patch('/api/batches/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const existing = store.db.prepare('SELECT * FROM batches WHERE batch_id = ?').get(id) as
      | { batch_id: string; name: string; branch_id: ServerBranchId }
      | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Batch not found.' });
    }
    if (req.authCtx!.role === 'branch_manager' && existing.branch_id !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Cross-branch batch modification denied.' });
    }
    const { name, classLevel, board, subjects, teacherUid, teacherName, scheduleSummary, capacity, archived, published } =
      req.body as {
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
      };
    const now = store.nowIso();
    const cleanName = name?.trim() ? name.trim().slice(0, 64) : existing.name;

    store.db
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
      .run(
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
      );

    if (cleanName !== existing.name) {
      store.db
        .prepare('UPDATE students SET batch_id = ?, updated_at = ? WHERE batch_id = ? AND branch_id = ?')
        .run(cleanName, now, existing.name, existing.branch_id);
    }

    const updated = store.listBatches(existing.branch_id, true).find((b) => b.batchId === id);
    return res.json({ updated: true, batch: updated });
  });

  app.delete('/api/batches/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const hardDelete = req.query.hard === 'true';
    const existing = store.db.prepare('SELECT batch_id, branch_id, name FROM batches WHERE batch_id = ?').get(id) as
      | { batch_id: string; branch_id: ServerBranchId; name: string }
      | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Batch not found.' });
    }
    if (req.authCtx!.role === 'branch_manager' && existing.branch_id !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Cross-branch batch deletion denied.' });
    }
    if (hardDelete && !isAnyAdminRole(req.authCtx!.role)) {
      return res.status(403).json({ error: 'Permanent batch deletion requires Super Admin.' });
    }
    if (hardDelete) {
      store.db.prepare('DELETE FROM batches WHERE batch_id = ?').run(id);
    } else {
      store.db.prepare('UPDATE batches SET archived = 1, published = 0, updated_at = ? WHERE batch_id = ?').run(store.nowIso(), id);
    }
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: hardDelete ? 'BATCH_DELETED' : 'BATCH_ARCHIVED',
      targetPath: `batches/${id}`,
      branchId: existing.branch_id,
      details: `${hardDelete ? 'Deleted' : 'Archived'} batch ${existing.name}`,
    });
    return res.json({ deleted: true, archived: !hardDelete, batchId: id });
  });

  // =========================================================================
  // FEE PLANS & VERIFIED FEE LEDGER
  // =========================================================================

  app.get('/api/fees/plans', requireAuth, (req: AuthedRequest, res) => {
    const branchParam = typeof req.query.branchId === 'string' && req.query.branchId !== 'all' ? toSafeBranch(req.query.branchId) : 'all';
    const scope: ServerBranchScope =
      req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : branchParam;
    const activeOnly = req.query.activeOnly === 'true';
    return res.json({ plans: store.listFeePlans(scope, activeOnly) });
  });

  app.post('/api/fees/plans', requireAdmin, (req: AuthedRequest, res) => {
    const {
      name,
      branchId = 'all',
      classLevel = 'All',
      frequency = 'Monthly',
      amount,
      currency = 'INR',
      description = '',
      active = true,
    } = req.body as {
      name?: string;
      branchId?: string;
      classLevel?: string;
      frequency?: 'Monthly' | 'Quarterly' | 'Half-yearly' | 'Annual' | 'Custom';
      amount?: number;
      currency?: string;
      description?: string;
      active?: boolean;
    };
    if (!name?.trim() || amount === undefined || Number(amount) < 0) {
      return res.status(400).json({ error: 'Fee plan name and non-negative amount are required.' });
    }
    const validFreq = new Set(['Monthly', 'Quarterly', 'Half-yearly', 'Annual', 'Custom']);
    const safeFreq = validFreq.has(frequency) ? frequency : 'Monthly';
    const safeBranch = branchId === 'all' ? 'all' : toSafeBranch(branchId);
    const safeAmount = Math.round(Number(amount));
    const planId = store.generateId('fplan');
    const now = store.nowIso();

    store.db
      .prepare(
        `INSERT INTO fee_plans (
          plan_id, name, branch_id, class_level, frequency, amount, currency, description, active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'FEE_PLAN_CREATED',
      targetPath: `feePlans/${planId}`,
      branchId: safeBranch,
      details: `${name.trim()} (${safeFreq}) - ${safeAmount}`,
    });

    const created = store.listFeePlans('all', false).find((p) => p.planId === planId);
    return res.status(201).json({ created: true, plan: created });
  });

  app.patch('/api/fees/plans/:id', requireAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const existing = store.db.prepare('SELECT plan_id FROM fee_plans WHERE plan_id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Fee plan not found.' });
    }
    const { name, branchId, classLevel, frequency, amount, currency, description, active } = req.body as {
      name?: string;
      branchId?: string;
      classLevel?: string;
      frequency?: string;
      amount?: number;
      currency?: string;
      description?: string;
      active?: boolean;
    };
    const validFreq = new Set(['Monthly', 'Quarterly', 'Half-yearly', 'Annual', 'Custom']);
    const safeFreq = frequency && validFreq.has(frequency) ? frequency : null;
    const safeBranch = branchId ? (branchId === 'all' ? 'all' : toSafeBranch(branchId)) : null;

    store.db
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
      .run(
        name ? name.trim().slice(0, 120) : null,
        safeBranch,
        classLevel ? classLevel.slice(0, 40) : null,
        safeFreq,
        amount !== undefined ? Math.max(0, Math.round(Number(amount))) : null,
        currency ? currency.slice(0, 8).toUpperCase() : null,
        description !== undefined ? String(description).slice(0, 300) : null,
        typeof active === 'boolean' ? (active ? 1 : 0) : null,
        store.nowIso(),
        id
      );

    const updated = store.listFeePlans('all', false).find((p) => p.planId === id);
    return res.json({ updated: true, plan: updated });
  });

  app.delete('/api/fees/plans/:id', requireAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const existing = store.db.prepare('SELECT plan_id, name FROM fee_plans WHERE plan_id = ?').get(id) as
      | { plan_id: string; name: string }
      | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Fee plan not found.' });
    }
    store.db.prepare('DELETE FROM fee_plans WHERE plan_id = ?').run(id);
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'FEE_PLAN_DELETED',
      targetPath: `feePlans/${id}`,
      branchId: 'all',
      details: `Deleted fee plan ${existing.name}`,
    });
    return res.json({ deleted: true, planId: id });
  });

  app.get('/api/fees/ledger', requireAuth, (req: AuthedRequest, res) => {
    if (req.authCtx!.role === 'teacher') {
      return res.status(403).json({ error: 'Faculty accounts are not permitted to access financial ledgers.' });
    }
    if (req.authCtx!.role === 'student' || req.authCtx!.role === 'international_student') {
      const stu = store.db
        .prepare('SELECT student_id FROM students WHERE uid = ? OR student_id = ? LIMIT 1')
        .get(req.authCtx!.uid, req.authCtx!.uid) as { student_id: string } | undefined;
      const requestedStu = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : '';
      if (requestedStu && (!stu || requestedStu !== stu.student_id)) {
        return res.status(403).json({ error: 'Students may only access their own financial ledger.' });
      }
      if (!stu) {
        return res.json({
          entries: [],
          summary: { totalBase: 0, totalDiscount: 0, totalNet: 0, totalCollected: 0, totalDue: 0, overdueCount: 0, overdueAmount: 0 },
        });
      }
      return res.json(store.listFeeLedger('all', stu.student_id));
    }

    const scope: ServerBranchScope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : typeof req.query.branchId === 'string' && req.query.branchId !== 'all'
        ? toSafeBranch(req.query.branchId)
        : 'all';
    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId : undefined;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
    return res.json(store.listFeeLedger(scope, studentId, statusFilter));
  });

  app.post('/api/fees/ledger', requireAdminOrManager, (req: AuthedRequest, res) => {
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
    } = req.body as {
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
    };

    if (!studentId?.trim()) {
      return res.status(400).json({ error: 'studentId is required.' });
    }
    const cleanDueDate = dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(dueDate).trim()) ? String(dueDate).trim() : null;
    if (dueDate && !cleanDueDate) {
      return res.status(400).json({ error: 'dueDate must be formatted as YYYY-MM-DD.' });
    }

    if (idempotencyKey?.trim()) {
      const existingIdem = store.hasFeeTransactionIdempotencyKey(idempotencyKey.trim());
      if (existingIdem) {
        const entry = store
          .listFeeLedger('all', existingIdem.transaction.studentId)
          .entries.find((e) => e.ledgerId === existingIdem.transaction.ledgerId);
        return res.json({
          created: false,
          deduplicated: true,
          entry,
          transaction: existingIdem.transaction,
          receipt: existingIdem.receipt,
          studentFees: store.recalculateStudentFees(existingIdem.transaction.studentId),
        });
      }
    }

    const stu = store.db
      .prepare('SELECT student_id, uid, branch_id, full_name FROM students WHERE student_id = ?')
      .get(studentId.trim()) as { student_id: string; uid: string | null; branch_id: ServerBranchId; full_name: string } | undefined;
    if (!stu) {
      return res.status(404).json({ error: 'Student not found.' });
    }
    if (req.authCtx!.role === 'branch_manager' && stu.branch_id !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Cross-branch fee recording denied.' });
    }

    let resolvedBase = baseAmount !== undefined ? Math.max(0, Math.round(Number(baseAmount))) : 0;
    let resolvedLabel = String(billingLabel || 'Tuition Fee').trim().slice(0, 120);
    if (planId) {
      const plan = store.db.prepare('SELECT amount, name FROM fee_plans WHERE plan_id = ?').get(planId) as
        | { amount: number; name: string }
        | undefined;
      if (plan) {
        if (baseAmount === undefined) resolvedBase = Number(plan.amount || 0);
        if (!billingLabel) resolvedLabel = plan.name;
      }
    }
    if (resolvedBase <= 0) {
      return res.status(400).json({ error: 'A positive baseAmount or valid fee plan is required.' });
    }

    const safeDiscount = Math.min(resolvedBase, Math.max(0, Math.round(Number(discountAmount) || 0)));
    const netAmount = Math.max(0, resolvedBase - safeDiscount);
    const safePaid = Math.min(netAmount, Math.max(0, Math.round(Number(paidAmount) || 0)));
    const dueAmount = Math.max(0, netAmount - safePaid);
    const status: 'Paid' | 'Partial' | 'Unpaid' = dueAmount === 0 ? 'Paid' : safePaid > 0 ? 'Partial' : 'Unpaid';
    const finalReceipt =
      safePaid > 0
        ? receiptNo?.trim() || `#ERI-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : null;
    const now = store.nowIso();
    const ledgerId = store.generateId('fee');
    let txResult: ReturnType<typeof store.recordFeeTransactionAndReceipt> | null = null;

    store.db.exec('BEGIN');
    try {
      store.db
        .prepare(
          `INSERT INTO fee_ledger (
            ledger_id, student_id, student_uid, branch_id, plan_id, billing_label,
            base_amount, discount_amount, net_amount, paid_amount, due_amount, due_date, status,
            payment_method, receipt_no, verified_by_uid, paid_at, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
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
          req.authCtx!.uid,
          safePaid > 0 ? now : null,
          notes ? String(notes).slice(0, 400) : null,
          now,
          now
        );
      if (safePaid > 0) {
        txResult = store.recordFeeTransactionAndReceipt({
          ledgerId,
          studentId: stu.student_id,
          studentUid: stu.uid,
          branchId: stu.branch_id,
          amount: safePaid,
          paymentMethod: String(paymentMethod || 'Cash / Counter').slice(0, 60),
          referenceNo: referenceNo || null,
          idempotencyKey: idempotencyKey || null,
          preferredReceiptNo: finalReceipt,
          recordedByUid: req.authCtx!.uid,
          notes: notes || null,
          paidAt: now,
          billingLabel: resolvedLabel,
          totalNet: netAmount,
          balanceAfter: dueAmount,
        });
      }
      store.recalculateStudentFees(stu.student_id);
      store.db.exec('COMMIT');
    } catch (txErr) {
      store.db.exec('ROLLBACK');
      throw txErr;
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'FEE_LEDGER_CREATED',
      targetPath: `feeLedger/${ledgerId}`,
      branchId: stu.branch_id,
      details: `${stu.student_id}: net=${netAmount}, paid=${safePaid}, due=${dueAmount} (${status})`,
    });

    const entry = store.listFeeLedger(stu.branch_id, stu.student_id).entries.find((e) => e.ledgerId === ledgerId);
    const studentFees = store.recalculateStudentFees(stu.student_id);
    return res.status(201).json({
      created: true,
      entry,
      studentFees,
      transaction: txResult?.transaction || null,
      receipt: txResult?.receipt || null,
    });
  });

  app.patch('/api/fees/ledger/:id', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const existing = store.db.prepare('SELECT * FROM fee_ledger WHERE ledger_id = ?').get(id) as
      | {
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
        }
      | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Fee ledger entry not found.' });
    }
    if (req.authCtx!.role === 'branch_manager' && existing.branch_id !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Cross-branch fee modification denied.' });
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
    } = req.body as {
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
    };

    if (idempotencyKey?.trim()) {
      const existingIdem = store.hasFeeTransactionIdempotencyKey(idempotencyKey.trim());
      if (existingIdem) {
        const entry = store.listFeeLedger(existing.branch_id, existing.student_id).entries.find((e) => e.ledgerId === id);
        return res.json({
          updated: false,
          deduplicated: true,
          entry,
          studentFees: store.recalculateStudentFees(existing.student_id),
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
      return res.status(400).json({ error: 'dueDate must be formatted as YYYY-MM-DD.' });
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
        ? receiptNo?.trim() || `#ERI-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : safePaid > 0
        ? receiptNo?.trim() || existing.receipt_no || `#ERI-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : null;
    const resolvedMethod = paymentMethod
      ? paymentMethod.slice(0, 60)
      : existing.payment_method || (safePaid > 0 ? 'Cash / Counter' : null);
    const resolvedLabel = billingLabel ? billingLabel.trim().slice(0, 120) : existing.billing_label;
    const now = store.nowIso();
    let txResult: ReturnType<typeof store.recordFeeTransactionAndReceipt> | null = null;

    store.db.exec('BEGIN');
    try {
      if (deltaPaid > 0) {
        txResult = store.recordFeeTransactionAndReceipt({
          ledgerId: id,
          studentId: existing.student_id,
          studentUid: existing.student_uid,
          branchId: existing.branch_id,
          amount: deltaPaid,
          paymentMethod: resolvedMethod || 'Cash / Counter',
          referenceNo: referenceNo || null,
          idempotencyKey: idempotencyKey || null,
          preferredReceiptNo: nextReceipt,
          recordedByUid: req.authCtx!.uid,
          notes: notes !== undefined ? (notes ? String(notes).slice(0, 400) : null) : existing.notes,
          paidAt: now,
          billingLabel: resolvedLabel,
          totalNet: netAmount,
          balanceAfter: dueAmount,
        });
      }
      const ledgerReceipt = txResult?.receipt?.receiptNo || nextReceipt;
      store.db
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
        .run(
          resolvedLabel,
          nextDiscount,
          netAmount,
          safePaid,
          dueAmount,
          nextDueDate,
          status,
          resolvedMethod,
          ledgerReceipt,
          req.authCtx!.uid,
          safePaid > 0 ? now : null,
          notes !== undefined ? (notes ? String(notes).slice(0, 400) : null) : existing.notes,
          now,
          id
        );
      store.recalculateStudentFees(existing.student_id);
      store.db.exec('COMMIT');
    } catch (txErr) {
      store.db.exec('ROLLBACK');
      throw txErr;
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'FEE_LEDGER_PAYMENT_RECORDED',
      targetPath: `feeLedger/${id}`,
      branchId: existing.branch_id,
      details: `${existing.student_id}: paid=${safePaid}/${netAmount}, due=${dueAmount} (${status})`,
    });

    const entry = store.listFeeLedger(existing.branch_id, existing.student_id).entries.find((e) => e.ledgerId === id);
    const studentFees = store.recalculateStudentFees(existing.student_id);
    return res.json({
      updated: true,
      entry,
      studentFees,
      transaction: txResult?.transaction || null,
      receipt: txResult?.receipt || null,
    });
  });

  app.delete('/api/fees/ledger/:id', requireAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const existing = store.db.prepare('SELECT ledger_id, student_id, branch_id FROM fee_ledger WHERE ledger_id = ?').get(id) as
      | { ledger_id: string; student_id: string; branch_id: ServerBranchId }
      | undefined;
    if (!existing) {
      return res.status(404).json({ error: 'Fee ledger entry not found.' });
    }
    store.db.prepare('DELETE FROM fee_ledger WHERE ledger_id = ?').run(id);
    const studentFees = store.recalculateStudentFees(existing.student_id);
    if (!studentFees) {
      store.db
        .prepare("UPDATE students SET fee_amount = 0, fee_paid = 0, fee_due = 0, fee_status = 'Unpaid', updated_at = ? WHERE student_id = ?")
        .run(store.nowIso(), existing.student_id);
    }
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'FEE_LEDGER_DELETED',
      targetPath: `feeLedger/${id}`,
      branchId: existing.branch_id,
      details: `Removed fee ledger entry ${id} for ${existing.student_id}`,
    });
    return res.json({ deleted: true, ledgerId: id, studentFees: studentFees || { feeAmount: 0, feePaid: 0, feeDue: 0, feeStatus: 'Unpaid' } });
  });

  app.get('/api/fees/transactions', requireAuth, (req: AuthedRequest, res) => {
    if (req.authCtx!.role === 'teacher') {
      return res.status(403).json({ error: 'Faculty accounts are not permitted to access financial transactions.' });
    }
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    if (req.authCtx!.role === 'student' || req.authCtx!.role === 'international_student') {
      const stu = store.db
        .prepare('SELECT student_id FROM students WHERE uid = ? OR student_id = ? LIMIT 1')
        .get(req.authCtx!.uid, req.authCtx!.uid) as { student_id: string } | undefined;
      const requestedStu = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : '';
      if (requestedStu && (!stu || requestedStu !== stu.student_id)) {
        return res.status(403).json({ error: 'Students may only access their own fee transactions.' });
      }
      if (!stu) {
        return res.json({ transactions: [], totalAmount: 0 });
      }
      return res.json(store.listFeeTransactions({ branchScope: 'all', studentId: stu.student_id, from, to }));
    }
    const requestedBranch = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';
    if (
      req.authCtx!.role === 'branch_manager' &&
      requestedBranch &&
      requestedBranch !== 'all' &&
      requestedBranch !== req.authCtx!.branchId
    ) {
      return res.status(403).json({ error: 'Branch Manager financial access is restricted to your assigned branch.' });
    }
    const scope: ServerBranchScope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : requestedBranch && requestedBranch !== 'all'
        ? toSafeBranch(requestedBranch)
        : 'all';
    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : undefined;
    return res.json(store.listFeeTransactions({ branchScope: scope, studentId, from, to }));
  });

  app.get('/api/fees/receipts/:receiptNo', requireAuth, (req: AuthedRequest, res) => {
    if (req.authCtx!.role === 'teacher') {
      return res.status(403).json({ error: 'Faculty accounts are not permitted to access fee receipts.' });
    }
    const receiptNo = decodeURIComponent(req.params.receiptNo || '').trim();
    const receipt = store.getFeeReceipt(receiptNo);
    if (!receipt) {
      return res.status(404).json({ error: 'Receipt not found.' });
    }
    if (req.authCtx!.role === 'student' || req.authCtx!.role === 'international_student') {
      const stu = store.db
        .prepare('SELECT student_id FROM students WHERE uid = ? OR student_id = ? LIMIT 1')
        .get(req.authCtx!.uid, req.authCtx!.uid) as { student_id: string } | undefined;
      const isOwner = Boolean(
        (stu && receipt.studentId === stu.student_id) ||
          (receipt.studentUid && receipt.studentUid === req.authCtx!.uid)
      );
      if (!isOwner) {
        return res.status(403).json({ error: 'Students may only view their own fee receipts.' });
      }
    } else if (req.authCtx!.role === 'branch_manager' && receipt.branchId !== req.authCtx!.branchId) {
      return res.status(403).json({ error: 'Receipt belongs to another branch.' });
    }
    return res.json({
      receipt,
      institute: {
        name: 'Education Revolution Institute',
        tagline: 'Shape Your Future Today',
        email: 'educationrevolution90@gmail.com',
        phone: '+91 7319785754',
      },
    });
  });

  app.get('/api/fees/report', requireAdminOrManager, (req: AuthedRequest, res) => {
    const requestedBranch = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';
    if (
      req.authCtx!.role === 'branch_manager' &&
      requestedBranch &&
      requestedBranch !== 'all' &&
      requestedBranch !== req.authCtx!.branchId
    ) {
      return res.status(403).json({ error: 'Branch Manager financial reports are restricted to your assigned branch.' });
    }
    const scope: ServerBranchScope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : requestedBranch && requestedBranch !== 'all'
        ? toSafeBranch(requestedBranch)
        : 'all';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    return res.json(store.getFeeReport({ branchScope: scope, from, to }));
  });

  app.get('/api/admin/audit-logs', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    return res.json({ logs: store.listAuditLogs(scope) });
  });

  // ADMIN-ASSISTED PASSWORD RESET APPROVAL & TEACHER ONBOARDING (ZERO PASSWORD VISIBILITY)
  app.get('/api/admin/password-resets', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    return res.json({ requests: store.listPasswordResetRequests(scope) });
  });

  app.post('/api/admin/password-resets/:requestId/approve', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { requestId } = req.params;
    const resetReq = store.getPasswordResetRequest(requestId);
    if (!resetReq) {
      return res.status(404).json({ error: 'Password reset request not found.' });
    }
    const targetAcc = store.getAccountByUid(resetReq.target_uid);
    if (
      !targetAcc ||
      isAnyAdminRole(targetAcc.role) ||
      (targetAcc.role === 'teacher' && req.authCtx!.role !== 'super_admin') ||
      (req.authCtx!.role === 'branch_manager' && targetAcc.role === 'branch_manager')
    ) {
      return res.status(403).json({
        error:
          targetAcc?.role === 'teacher'
            ? 'Only the Super Admin can issue password reset links for teacher accounts.'
            : 'Target account cannot be reset via branch recovery portal.',
      });
    }
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (scope !== 'all' && scope !== 'none' && targetAcc.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch password reset approval denied.' });
    }
    if (resetReq.status === 'completed' || resetReq.status === 'rejected') {
      return res.status(409).json({ error: `Request is already ${resetReq.status}.` });
    }

    const rawToken = generateResetToken();
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = Date.now() + 30 * 60 * 1000;
    store.approvePasswordResetRequest(requestId, req.authCtx!.uid, tokenHash, expiresAt);

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'PASSWORD_RESET_APPROVED',
      targetPath: `passwordResetRequests/${requestId}`,
      branchId: targetAcc.branch_id,
      details: `Issued single-use 30-min recovery link for ${targetAcc.uid}.`,
    });

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.json({
      approved: true,
      requestId,
      resetToken: rawToken,
      resetPath: `/#/login?resetToken=${encodeURIComponent(rawToken)}`,
      expiresAt,
    });
  });

  app.post('/api/admin/password-resets/:requestId/reject', requireAdminOrManager, (req: AuthedRequest, res) => {
    const { requestId } = req.params;
    const reason = String(req.body?.reason || 'Identity verification unsuccessful').slice(0, 300);
    const resetReq = store.getPasswordResetRequest(requestId);
    if (!resetReq) {
      return res.status(404).json({ error: 'Password reset request not found.' });
    }
    const targetAcc = store.getAccountByUid(resetReq.target_uid);
    const scope = req.authCtx!.role === 'branch_manager' ? req.authCtx!.branchId : req.authCtx!.branchScope;
    if (targetAcc && scope !== 'all' && scope !== 'none' && targetAcc.branch_id !== scope) {
      return res.status(403).json({ error: 'Cross-branch password reset access denied.' });
    }
    store.rejectPasswordResetRequest(requestId, req.authCtx!.uid, reason);

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'PASSWORD_RESET_REJECTED',
      targetPath: `passwordResetRequests/${requestId}`,
      branchId: targetAcc?.branch_id || 'all',
      details: reason,
    });

    return res.json({ rejected: true, requestId });
  });

  app.get('/api/admin/teachers', requireAdminOrManager, (req: AuthedRequest, res) => {
    const scope =
      req.authCtx!.role === 'branch_manager'
        ? req.authCtx!.branchId
        : req.authCtx!.branchScope === 'none'
        ? 'all'
        : req.authCtx!.branchScope;
    const isSuper = isSuperAdminRole(req.authCtx!.role);
    const includeArchivedParam = typeof req.query.includeArchived === 'string' ? req.query.includeArchived : undefined;
    const includeArchived = isSuper ? includeArchivedParam !== 'false' : false;
    const rows = store.listTeachers(scope, { includeArchived });
    const sessionCounts = isSuper ? store.countActiveSessionsByUid(rows.map((r) => r.uid)) : {};
    return res.json({
      teachers: rows.map((row) =>
        sanitizeStaffAccountForAdmin(row, isSuper ? (sessionCounts[row.uid] || 0) : undefined)
      ),
      permissionCatalog: TEACHER_PERMISSION_CATALOG,
    });
  });

  app.get('/api/admin/teachers/:uid', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    const activity = store.getTeacherActivitySummary(uid);
    return res.json({
      teacher: sanitizeStaffAccountForAdmin(existing, activity.activeSessions),
      activity,
      permissionCatalog: TEACHER_PERMISSION_CATALOG,
    });
  });

  app.post('/api/admin/teachers', requireSuperAdmin, (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      if (
        'password' in body ||
        'initialPassword' in body ||
        'temporaryPassword' in body ||
        'issueTemporaryPassword' in body
      ) {
        return res.status(400).json({
          error:
            'Administrators cannot view, choose, or assign passwords for teachers. The teacher sets their own private password during First-Time Account Activation via Gmail OTP.',
        });
      }
      if ('role' in body && String(body.role || '').trim().toLowerCase() !== 'teacher') {
        return res.status(403).json({ error: 'Teacher creation endpoint can only create teacher accounts.' });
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
      const requestedBranch = toSafeBranch(body.branchId ? String(body.branchId) : req.authCtx!.branchId);
      const branchId = requestedBranch;
      const branchScopeRaw = body.branchScope ? String(body.branchScope) : branchId;
      const requestedScope: ServerBranchScope =
        branchScopeRaw === 'all' ? 'all' : branchId;

      if (!fullName) {
        return res.status(400).json({ error: 'Faculty full name is required.' });
      }
      if (!phoneRaw || !emailRaw) {
        return res.status(400).json({
          error:
            'Faculty mobile number and valid email address are required for First-Time Account Activation via Gmail OTP.',
        });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        return res.status(400).json({ error: 'Enter a valid faculty email address.' });
      }

      const norm = normalizePhoneNumber(countryCode, phoneRaw);
      const normalizedPhone = { e164: norm.e164, countryCode: norm.countryCode };

      if (store.getAccountByEmail(emailRaw)) {
        return res.status(409).json({ error: 'An account with this email address already exists.' });
      }
      if (store.getAccountByPhone(normalizedPhone.e164)) {
        return res.status(409).json({ error: 'An account with this mobile number already exists.' });
      }

      const finalPerms = sanitizeTeacherPermissions(body.permissions, { fallbackToDefaults: true });

      const uid = store.generateId('tch_u');
      const now = store.nowIso();

      store.db
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, subject,
            qualification, joining_date, salary, assigned_classes_json, assigned_batches_json,
            registration_method, phone_verified, email_verified, admission_status, account_status,
            activation_status, activated_at, token_version, must_change_password, created_at, updated_at
          ) VALUES (?, NULL, ?, ?, ?, ?, NULL, 'teacher', ?, ?, ?, 'cbse', ?, ?, ?, ?, ?, ?, 'admin_preregistered_teacher', 0, 0, 'Admitted', 'active', 'pending_activation', NULL, 1, 0, ?, ?)`
        )
        .run(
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
        );

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'TEACHER_PREREGISTERED',
        targetPath: `teachers/${uid}`,
        branchId,
        details: `Pre-registered teacher ${fullName.slice(0, 80)} (pending_activation via Email OTP).`,
      });

      const createdAcc = store.getAccountByUid(uid)!;
      return res.status(201).json({
        created: true,
        teacher: sanitizeStaffAccountForAdmin(createdAcc, 0),
        activationStatus: 'pending_activation',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create teacher account.' });
    }
  });

  app.patch('/api/admin/teachers/:uid', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }

    const body = (req.body || {}) as Record<string, unknown>;
    if ('role' in body && String(body.role || '').trim().toLowerCase() !== 'teacher') {
      return res.status(403).json({ error: 'Teacher role cannot be escalated or changed through this endpoint.' });
    }
    if ('password' in body || 'passwordHash' in body || 'temporaryPassword' in body) {
      return res.status(400).json({
        error: 'Administrators cannot directly set teacher passwords. Use the secure password reset link flow.',
      });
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
    const isNowBlocked = isBlockedAccountStatus(nextStatus);
    const bump = isNowBlocked ? 1 : 0;
    const now = store.nowIso();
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

    store.db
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
      .run(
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
        req.authCtx!.uid,
        bump,
        now,
        uid
      );
    if (bump > 0) {
      store.revokeAllUserSessions(uid, {
        revokedByUid: req.authCtx!.uid,
        reason: `teacher_${nextStatus}`,
      });
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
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

    const updated = store.getAccountByUid(uid)!;
    const activeSessions = store.countActiveSessionsByUid([uid])[uid] || 0;
    return res.json({
      updated: true,
      teacher: sanitizeStaffAccountForAdmin(updated, activeSessions),
    });
  });

  app.post('/api/admin/teachers/:uid/status', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    const { action, reason } = (req.body || {}) as { action?: string; reason?: string };
    const transition = resolveTeacherLifecycleAction(action);
    if (!transition) {
      return res.status(400).json({
        error: 'Invalid lifecycle action. Allowed actions: activate, suspend, reactivate, deactivate, archive.',
      });
    }
    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 240) : null;
    const now = store.nowIso();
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

    store.db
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
      .run(
        transition.nextStatus,
        nextArchivedAt,
        nextDeactivatedAt,
        cleanReason,
        req.authCtx!.uid,
        bump,
        now,
        uid
      );

    let sessionsRevoked = 0;
    if (transition.revokeSessions) {
      sessionsRevoked = store.revokeAllUserSessions(uid, {
        revokedByUid: req.authCtx!.uid,
        reason: transition.auditAction.toLowerCase(),
      });
    }

    store.recordLoginHistory({
      uid,
      identifierMasked: existing.email || existing.phone_e164 || uid,
      role: 'teacher',
      eventType: transition.auditAction.toLowerCase(),
      method: 'super_admin_lifecycle',
      success: true,
      ipAddress: getExpressClientIp(req),
      userAgent: getExpressUserAgent(req),
      details: `${transition.auditAction}${cleanReason ? `: ${cleanReason}` : ''}${sessionsRevoked > 0 ? ` (${sessionsRevoked} session(s) revoked)` : ''}`,
    });

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: transition.auditAction,
      targetPath: `teachers/${uid}`,
      branchId: existing.branch_id,
      details: `Status changed ${existing.account_status} -> ${transition.nextStatus}${cleanReason ? ` | Reason: ${cleanReason}` : ''} | Historical records preserved.`,
    });

    const updated = store.getAccountByUid(uid)!;
    const activeSessions = store.countActiveSessionsByUid([uid])[uid] || 0;
    return res.json({
      updated: true,
      action: String(action).toLowerCase(),
      status: updated.account_status,
      sessionsRevoked,
      historyPreserved: true,
      teacher: sanitizeStaffAccountForAdmin(updated, activeSessions),
    });
  });

  app.post('/api/admin/teachers/:uid/reset-password', requireSuperAdmin, async (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    if (isBlockedAccountStatus(existing.account_status)) {
      return res.status(409).json({
        error: `Cannot issue a password reset link while teacher account is ${existing.account_status}. Reactivate the account first.`,
      });
    }

    const body = (req.body || {}) as Record<string, unknown>;
    if ('password' in body || 'newPassword' in body || 'temporaryPassword' in body) {
      return res.status(400).json({
        error: 'Administrators cannot choose or set teacher passwords directly. Issue a single-use reset link instead.',
      });
    }

    const ttlMs = 30 * 60 * 1000;
    const expiresAt = Date.now() + ttlMs;
    const rawToken = generateResetToken();
    const tokenHash = sha256Hex(rawToken);
    const note =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : 'Issued by Super Admin';

    const resetReq = store.createPasswordResetRequest({
      targetUid: existing.uid,
      requestedRole: 'teacher',
      identifierSubmitted: existing.email || existing.phone_e164 || existing.uid,
      verificationNote: note,
      status: 'token_issued',
      tokenHash,
      tokenExpiresAt: expiresAt,
      approvedByUid: req.authCtx!.uid,
    });

    const resetPath = `/#/login?resetToken=${encodeURIComponent(rawToken)}`;
    let emailStatus: 'sent' | 'failed' | 'not_configured' | 'skipped_no_email' = 'skipped_no_email';
    let emailError: string | undefined;
    if (existing.email) {
      const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');
      const fullLink = appUrl ? `${appUrl}${resetPath}` : resetPath;
      const safeName = escapeHtmlText(existing.full_name || 'Teacher');
      const safePath = escapeHtmlText(fullLink);
      try {
        const emailRes = await sendResendEmail({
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

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'TEACHER_PASSWORD_RESET_ISSUED',
      targetPath: `teachers/${uid}`,
      branchId: existing.branch_id,
      details: `Issued single-use 30m password reset request ${resetReq.request_id} (emailSent=${emailSent}, emailStatus=${emailStatus}).`,
    });

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.status(201).json({
      issued: true,
      requestId: resetReq.request_id,
      teacherUid: existing.uid,
      resetToken: rawToken,
      resetPath,
      expiresAt,
      emailSent,
      emailStatus,
      ...(emailError ? { emailError } : {}),
    });
  });

  app.get('/api/admin/teachers/:uid/sessions', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    const includeRevoked = String(req.query.includeRevoked || 'true') !== 'false';
    const sessions = store.listAdminSessions({
      uid,
      includeRevoked,
    });
    return res.json({
      uid,
      sessions,
      total: sessions.length,
    });
  });

  app.post('/api/admin/teachers/:uid/sessions/:sessionId/revoke', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid, sessionId } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    const targetSession = store.getUserSessionById(sessionId);
    if (!targetSession || targetSession.uid !== uid) {
      return res.status(404).json({ error: 'Session not found for this teacher account.' });
    }
    const revoked = store.revokeUserSessionById(sessionId, {
      uid,
      revokedByUid: req.authCtx!.uid,
      reason: 'super_admin_teacher_session_revoke',
    });
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'TEACHER_SESSION_REVOKED',
      targetPath: `teachers/${uid}/sessions/${sessionId}`,
      branchId: existing.branch_id,
      details: `Revoked session ${sessionId} for teacher ${uid}.`,
    });
    return res.json({
      revoked: Boolean(revoked),
      sessionId,
      uid,
    });
  });

  app.post('/api/admin/teachers/:uid/sessions/revoke-all', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    const now = store.nowIso();
    store.db
      .prepare('UPDATE auth_accounts SET token_version = token_version + 1, updated_at = ? WHERE uid = ?')
      .run(now, uid);
    const revokedCount = store.revokeAllUserSessions(uid, {
      revokedByUid: req.authCtx!.uid,
      reason: 'super_admin_teacher_revoke_all',
    });
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'TEACHER_ALL_SESSIONS_REVOKED',
      targetPath: `teachers/${uid}/sessions`,
      branchId: existing.branch_id,
      details: `Revoked ${revokedCount} active session(s) for teacher ${uid}.`,
    });
    return res.json({
      revoked: true,
      revokedCount,
      uid,
    });
  });

  app.get('/api/admin/teachers/:uid/login-history', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (!existing || existing.role !== 'teacher') {
      return res.status(404).json({ error: 'Teacher account not found.' });
    }
    const limit = Number(req.query.limit || 100);
    const successParam = typeof req.query.success === 'string' ? req.query.success : 'all';
    const success = successParam === 'true' || successParam === 'false' ? successParam : 'all';
    const history = store.listLoginHistory({ limit, uid, role: 'teacher', success });
    return res.json({
      uid,
      history,
      total: history.length,
    });
  });

  // TEACHER PORTAL — STRICTLY CLASS/BATCH/BRANCH-SCOPED ROSTER (NO SECRETS OR FEE DATA)
  app.get('/api/teacher/students', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    if (req.authCtx!.role === 'teacher' && !hasPermission(req.authCtx, 'view_assigned_students')) {
      return res.status(403).json({ error: 'Your account lacks view_assigned_students permission.' });
    }
    const { students: rows, batches: scopedBatches } = store.listTeacherScopedStudents(
      req.authCtx!.uid,
      req.authCtx!.branchId,
      req.authCtx!.role,
      req.authCtx!.branchScope
    );
    return res.json({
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
  });

  // =========================================================================
  // PHASE 1: FEATURE FLAGS, VISIBILITY RULES, STAFF & SAFE DATABASE BACKUP
  // =========================================================================

  app.get('/api/feature-flags', (_req, res) => {
    return res.json({ flags: store.listFeatureFlags() });
  });

  app.put('/api/admin/feature-flags', requireSuperAdmin, (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as {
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
      };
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
        return res.status(400).json({ error: 'Provide featureKey or flags array.' });
      }
      let updatedFlags = store.listFeatureFlags();
      for (const item of items) {
        const mode = item.mode === 'paid' || item.mode === 'locked' ? item.mode : 'free';
        updatedFlags = store.upsertFeatureFlag({
          featureKey: String(item.featureKey).slice(0, 64),
          label: item.label ? String(item.label).slice(0, 120) : undefined,
          mode,
          enabled: Boolean(item.enabled),
          visibilityRules: item.visibilityRules,
          updatedBy: req.authCtx!.uid,
        });
      }
      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'FEATURE_FLAGS_UPDATED',
        targetPath: 'feature_flags',
        branchId: 'all',
        details: `Updated ${items.map((i) => i.featureKey).join(', ')}`,
      });
      return res.json({ updated: true, flags: updatedFlags });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update feature flags.' });
    }
  });

  app.get('/api/admin/staff', requireSuperAdmin, (req: AuthedRequest, res) => {
    const scope = req.authCtx!.branchScope === 'none' ? 'all' : req.authCtx!.branchScope;
    const rows = store.listStaff(scope);
    return res.json({
      staff: rows.map((row) => sanitizeStaffAccountForAdmin(row)),
    });
  });

  app.post('/api/admin/staff', requireSuperAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      if (
        'password' in body ||
        'initialPassword' in body ||
        'temporaryPassword' in body ||
        'issueTemporaryPassword' in body
      ) {
        return res.status(400).json({
          error:
            'Administrators cannot choose, generate, or assign passwords for staff. Staff members create their own private password during First-Time Account Activation via Gmail OTP.',
        });
      }
      const roleRaw = String(body.role || 'branch_manager').trim();
      if (roleRaw === 'super_admin') {
        return res.status(403).json({
          error: 'Public or delegated Super Admin creation is prohibited. Only one protected Super Admin identity is permitted.',
        });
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
        return res.status(400).json({ error: 'Staff full name is required.' });
      }
      if (!phoneRaw || !emailRaw) {
        return res.status(400).json({
          error:
            'Staff mobile number and valid email address are required so they can activate their account via Gmail OTP and sign in with mobile + password.',
        });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        return res.status(400).json({ error: 'Enter a valid email address.' });
      }
      const norm = normalizePhoneNumber(countryCode, phoneRaw);
      const normalizedPhone = { e164: norm.e164, countryCode: norm.countryCode };

      if (store.getAccountByEmail(emailRaw)) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      if (store.getAccountByPhone(normalizedPhone.e164)) {
        return res.status(409).json({ error: 'An account with this mobile number already exists.' });
      }

      const defaultPerms = getDefaultPermissionsForRole(targetRole);
      const allowedSet = new Set(defaultPerms);
      const customPerms = Array.isArray(body.permissions)
        ? body.permissions.map((p) => String(p).trim()).filter((p) => allowedSet.has(p))
        : [];
      const finalPerms = customPerms.length > 0 ? customPerms : defaultPerms;

      const uid = store.generateId(
        targetRole === 'admin' ? 'adm_u' : targetRole === 'branch_manager' ? 'mgr_u' : 'tch_u'
      );
      const now = store.nowIso();

      store.db
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, subject,
            qualification, joining_date, salary, assigned_classes_json, assigned_batches_json,
            registration_method, phone_verified, email_verified, admission_status, account_status,
            activation_status, activated_at, token_version, must_change_password, created_at, updated_at
          ) VALUES (?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'cbse', ?, ?, ?, ?, ?, ?, 'admin_preregistered_staff', 0, 0, 'Admitted', 'active', 'pending_activation', NULL, 1, 0, ?, ?)`
        )
        .run(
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
        );

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'STAFF_PREREGISTERED',
        targetPath: `staff/${uid}`,
        branchId,
        details: `Pre-registered ${targetRole} scoped to ${effectiveScope} (pending_activation).`,
      });

      const createdAcc = store.getAccountByUid(uid)!;
      return res.status(201).json({
        created: true,
        staff: sanitizeStaffAccountForAdmin(createdAcc),
        activationStatus: 'pending_activation',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create staff account.' });
    }
  });

  app.patch('/api/admin/staff/:uid', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { uid } = req.params;
    const existing = store.getAccountByUid(uid);
    if (existing?.role === 'super_admin') {
      return res.status(403).json({ error: 'The protected Super Admin account cannot be modified or suspended here.' });
    }
    if (!existing || (existing.role !== 'admin' && existing.role !== 'branch_manager' && existing.role !== 'teacher')) {
      return res.status(404).json({ error: 'Staff account not found.' });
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
    } = req.body as {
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
    };
    const nextBranch = branchId ? toSafeBranch(branchId) : existing.branch_id;
    const nextScope: ServerBranchScope =
      existing.role === 'admin' && branchScope === 'all'
        ? 'all'
        : branchScope && branchScope !== 'all'
        ? toSafeBranch(branchScope)
        : existing.role === 'admin' && existing.branch_scope === 'all' && !branchId
        ? 'all'
        : nextBranch;
    const nextStatus = accountStatus === 'suspended' ? 'suspended' : accountStatus === 'active' ? 'active' : existing.account_status;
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
    const now = store.nowIso();

    store.db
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
      .run(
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
      );
    if (bump > 0) {
      store.revokeAllUserSessions(uid, { revokedByUid: req.authCtx!.uid, reason: 'account_updated' });
    }

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: nextStatus === 'suspended' ? 'STAFF_SUSPENDED' : 'STAFF_UPDATED',
      targetPath: `staff/${uid}`,
      branchId: nextBranch,
      details: `Updated ${existing.role} (${nextStatus}, branch: ${nextBranch}).`,
    });

    const updated = store.getAccountByUid(uid)!;
    return res.json({
      updated: true,
      staff: sanitizeStaffAccountForAdmin(updated),
    });
  });

  app.get('/api/admin/security/login-history', requireSuperAdmin, (req: AuthedRequest, res) => {
    const limit = Number(req.query.limit || 100);
    const role = typeof req.query.role === 'string' ? req.query.role.trim() : 'all';
    const uid = typeof req.query.uid === 'string' && req.query.uid.trim() ? req.query.uid.trim() : undefined;
    const successParam = typeof req.query.success === 'string' ? req.query.success : 'all';
    const success = successParam === 'true' || successParam === 'false' ? successParam : 'all';
    const history = store.listLoginHistory({ limit, role, uid, success });
    return res.json({
      history,
      total: history.length,
    });
  });

  app.get('/api/admin/backup', requireSuperAdmin, (req: AuthedRequest, res) => {
    const backup = store.exportSafeDatabaseBackup();
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'DATABASE_BACKUP_EXPORTED',
      targetPath: 'admin/backup',
      branchId: 'all',
      details: `Exported safe JSON snapshot (${Object.keys(backup.tables).length} tables).`,
    });
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="eri-backup-${dateStamp}.json"`);
    return res.json(backup);
  });

  // =========================================================================
  // PHASE 3: ANALYTICS, ROLE WORKSPACES & REAL ATTENDANCE PERSISTENCE
  // =========================================================================

  app.get('/api/admin/analytics', requireAdminOrManager, (req: AuthedRequest, res) => {
    const branchScope: ServerBranchScope =
      isAnyAdminRole(req.authCtx!.role) || req.authCtx!.branchScope === 'all' ? 'all' : req.authCtx!.branchId;
    const rawFilter = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : 'all';
    const filterBranch =
      rawFilter === 'sobhan' || rawFilter === 'allalpatti' || rawFilter === 'online-global'
        ? (rawFilter as ServerBranchId)
        : 'all';
    if (branchScope !== 'all' && filterBranch !== 'all' && filterBranch !== branchScope) {
      return res.status(403).json({ error: 'Branch Manager analytics access is restricted to your assigned branch.' });
    }
    const dateCheck = resolveAnalyticsDateWindow({
      range: typeof req.query.range === 'string' ? req.query.range : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
    });
    if (dateCheck.ok === false) {
      return res.status(400).json({ error: dateCheck.error });
    }
    const analytics = store.getAdminAnalytics(branchScope, filterBranch, dateCheck.window);
    return res.json(analytics);
  });

  app.get('/api/teacher/dashboard', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    if (req.authCtx!.role === 'teacher' && !hasPermission(req.authCtx, 'view_assigned_students')) {
      return res.status(403).json({ error: 'Your account lacks view_assigned_students permission.' });
    }
    const payload = store.getTeacherDashboard(
      req.authCtx!.uid,
      req.authCtx!.branchId,
      req.authCtx!.role,
      req.authCtx!.branchScope
    );
    return res.json(payload);
  });

  app.get('/api/student/dashboard', requireAuth, (req: AuthedRequest, res) => {
    const requestedStudentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : '';
    const isAdminOrManager = isAdminOrManagerRole(req.authCtx!.role);

    if (requestedStudentId && !isAdminOrManager) {
      const ownDash = store.getStudentDashboard(req.authCtx!.uid, false);
      if (!ownDash || requestedStudentId !== ownDash.profile.studentId) {
        return res.status(403).json({ error: 'Students can only access their own dashboard.' });
      }
      return res.json(ownDash);
    }

    const useStudentId = Boolean(requestedStudentId && isAdminOrManager);
    const dashboard = store.getStudentDashboard(useStudentId ? requestedStudentId : req.authCtx!.uid, useStudentId);
    if (!dashboard) {
      return res.status(404).json({ error: 'Student dashboard profile not found.' });
    }
    if (
      req.authCtx!.role === 'branch_manager' &&
      req.authCtx!.branchScope !== 'all' &&
      dashboard.profile.branchId !== req.authCtx!.branchId
    ) {
      return res.status(403).json({ error: 'Branch Manager access is restricted to your assigned branch.' });
    }
    return res.json(dashboard);
  });

  app.get('/api/attendance', requireStaffWithPermission('mark_attendance'), (req: AuthedRequest, res) => {
    const branchScope: ServerBranchScope =
      isAnyAdminRole(req.authCtx!.role) || req.authCtx!.branchScope === 'all' ? 'all' : req.authCtx!.branchId;
    const requestedBranch = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';
    if (
      branchScope !== 'all' &&
      requestedBranch &&
      requestedBranch !== 'all' &&
      requestedBranch !== branchScope
    ) {
      return res.status(403).json({ error: 'Attendance access is restricted to your assigned branch.' });
    }
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId.trim() : undefined;
    const dateKey = typeof req.query.dateKey === 'string' ? req.query.dateKey.trim() : undefined;
    const effectiveScope: ServerBranchScope =
      branchScope === 'all' &&
      (requestedBranch === 'sobhan' || requestedBranch === 'allalpatti' || requestedBranch === 'online-global')
        ? (requestedBranch as ServerBranchId)
        : branchScope;
    const records = store.listAttendanceRecords({ branchScope: effectiveScope, batchId, dateKey });
    const total = records.length;
    const present = records.filter((r) => r.status === 'Present').length;
    const absent = records.filter((r) => r.status === 'Absent').length;
    const late = records.filter((r) => r.status === 'Late').length;
    const excused = records.filter((r) => r.status === 'Excused').length;
    return res.json({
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
  });

  app.get('/api/attendance/report', requireStaffWithPermission('mark_attendance'), (req: AuthedRequest, res) => {
    const branchScope: ServerBranchScope =
      isAnyAdminRole(req.authCtx!.role) || req.authCtx!.branchScope === 'all' ? 'all' : req.authCtx!.branchId;
    const requestedBranch = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';
    if (
      branchScope !== 'all' &&
      requestedBranch &&
      requestedBranch !== 'all' &&
      requestedBranch !== branchScope
    ) {
      return res.status(403).json({ error: 'Attendance report access is restricted to your assigned branch.' });
    }
    const effectiveScope: ServerBranchScope =
      branchScope === 'all' &&
      (requestedBranch === 'sobhan' || requestedBranch === 'allalpatti' || requestedBranch === 'online-global')
        ? (requestedBranch as ServerBranchId)
        : branchScope;
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId.trim() : undefined;
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    const month = typeof req.query.month === 'string' ? req.query.month.trim() : undefined;

    let allowedStudentIds: Set<string> | null = null;
    if (req.authCtx!.role === 'teacher') {
      const scoped = store.listTeacherScopedStudents(
        req.authCtx!.uid,
        req.authCtx!.branchId,
        req.authCtx!.role,
        req.authCtx!.branchScope
      );
      if (scoped.hasExplicitScope) {
        allowedStudentIds = new Set(scoped.students.map((s) => String(s.student_id)));
      }
    }

    return res.json(
      store.getAttendanceReport({
        branchScope: effectiveScope,
        batchId,
        from,
        to,
        month,
        allowedStudentIds,
      })
    );
  });

  app.post('/api/attendance', requireStaffWithPermission('mark_attendance'), (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as {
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
      };
      const dateKey = String(body.dateKey || store.nowIso().slice(0, 10)).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
        return res.status(400).json({ error: 'dateKey must be formatted as YYYY-MM-DD.' });
      }
      const batchId = String(body.batchId || '').trim();
      if (!batchId) {
        return res.status(400).json({ error: 'batchId is required.' });
      }
      const staffScope: ServerBranchScope =
        isAnyAdminRole(req.authCtx!.role) || req.authCtx!.branchScope === 'all' ? 'all' : req.authCtx!.branchId;
      const requestedBranch = String(body.branchId || req.authCtx!.branchId).trim();
      if (
        requestedBranch !== 'sobhan' &&
        requestedBranch !== 'allalpatti' &&
        requestedBranch !== 'online-global'
      ) {
        return res.status(400).json({ error: 'Valid branchId is required.' });
      }
      const targetBranch = requestedBranch as ServerBranchId;
      if (staffScope !== 'all' && targetBranch !== staffScope) {
        return res.status(403).json({ error: 'Cannot mark attendance for another branch.' });
      }
      if (!Array.isArray(body.records) || body.records.length === 0 || body.records.length > 200) {
        return res.status(400).json({ error: 'Provide between 1 and 200 student attendance records.' });
      }

      const allowedStatuses = new Set(['Present', 'Absent', 'Late', 'Excused']);
      const normalizedRecords = body.records.map((r) => {
        const studentId = String(r.studentId || '').trim();
        const studentName = String(r.studentName || '').trim();
        const status = String(r.status || '').trim();
        if (!studentId || !studentName) {
          throw new Error('Each attendance record requires studentId and studentName.');
        }
        if (!allowedStatuses.has(status)) {
          throw new Error(`Invalid attendance status "${status}".`);
        }
        const stuRow = store.db
          .prepare('SELECT student_id, uid, branch_id FROM students WHERE student_id = ?')
          .get(studentId) as { student_id: string; uid: string | null; branch_id: string } | undefined;
        if (stuRow && staffScope !== 'all' && stuRow.branch_id !== staffScope) {
          throw new Error(`Student ${studentId} does not belong to your assigned branch.`);
        }
        return {
          studentId,
          studentUid: r.studentUid ?? stuRow?.uid ?? null,
          studentName,
          status: status as 'Present' | 'Absent' | 'Late' | 'Excused',
          remarks: r.remarks ? String(r.remarks).trim().slice(0, 200) : '',
        };
      });

      const saved = store.upsertAttendanceRecords({
        dateKey,
        branchId: targetBranch,
        batchId,
        markedByUid: req.authCtx!.uid,
        records: normalizedRecords,
      });

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'ATTENDANCE_MARKED',
        targetPath: `attendance/${dateKey}/${batchId}`,
        branchId: targetBranch,
        details: `Marked ${normalizedRecords.length} student attendance records (${saved.summary.present} P, ${saved.summary.absent} A, ${saved.summary.late} L).`,
      });

      if (saved.edits.length > 0) {
        store.writeAuditLog({
          actorUid: req.authCtx!.uid,
          actorRole: req.authCtx!.role,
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

      return res.json({ saved: true, ...saved, editedCount: saved.edits.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save attendance.';
      const status = msg.includes('does not belong') ? 403 : 400;
      return res.status(status).json({ error: msg });
    }
  });

  // =========================================================================
  // ADMIN PUBLIC SITE & CONTENT CMS ROUTES
  // =========================================================================

  app.put('/api/admin/site-config/branches', requireSuperAdmin, (req: AuthedRequest, res) => {
    try {
      const { branches } = req.body as {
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
      };
      if (!Array.isArray(branches) || branches.length === 0) {
        return res.status(400).json({ error: 'At least one branch configuration is required.' });
      }

      for (const b of branches) {
        const mapsUrl = String(b.mapsUrl || '').trim();
        if (mapsUrl && !isSafePublicUrlOrAssetPath(mapsUrl)) {
          return res.status(400).json({ error: 'Branch Google Maps link must be a valid http/https URL.' });
        }
      }

      const now = store.nowIso();
      const upsert = store.db.prepare(
        `INSERT INTO site_branches (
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
          updated_at = excluded.updated_at`
      );

      store.db.exec('BEGIN');
      try {
        branches.forEach((b, idx) => {
          const id =
            String(b.id || `branch_${idx + 1}`)
              .replace(/[^a-zA-Z0-9_-]/g, '')
              .slice(0, 40) || `branch_${idx + 1}`;
          const mapsUrl = String(b.mapsUrl || '').trim();
          upsert.run(
            id,
            String(b.name || 'ERI Branch').trim().slice(0, 120),
            String(b.shortName || b.name || 'ERI Branch').trim().slice(0, 120),
            String(b.address || '').trim().slice(0, 260),
            String(b.timings || '').trim().slice(0, 140),
            mapsUrl,
            String(b.phone || '').trim().slice(0, 40),
            String(b.badge || '').trim().slice(0, 80),
            String(b.accessibilityNote || '').trim().slice(0, 200),
            String(b.ratingLabel || '').trim().slice(0, 80),
            idx + 1,
            now
          );
        });
        store.db.exec('COMMIT');
      } catch (txErr) {
        store.db.exec('ROLLBACK');
        throw txErr;
      }

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'SITE_BRANCHES_UPDATED',
        targetPath: 'siteConfig/branches',
        branchId: 'all',
        details: `Updated ${branches.length} branch records`,
      });

      return res.json({ updated: true, branches: store.getPublicSiteData().branches });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update branches.' });
    }
  });

  app.put('/api/admin/site-config/contact', requireSuperAdmin, (req: AuthedRequest, res) => {
    const {
      phonePrimary = '+91 7319785754',
      whatsappNumber = '917319785754',
      email = 'educationrevolution90@gmail.com',
      instagramUrl = '',
      youtubeUrl = '',
      facebookUrl = '',
      telegramUrl = '',
    } = req.body as Record<string, string>;

    for (const urlVal of [instagramUrl, youtubeUrl, facebookUrl, telegramUrl]) {
      if (urlVal && !isSafePublicUrlOrAssetPath(urlVal)) {
        return res.status(400).json({ error: 'Social URLs must use valid http:// or https:// links.' });
      }
    }

    const now = store.nowIso();
    store.db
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
      .run(
        String(phonePrimary).trim().slice(0, 40),
        String(whatsappNumber).replace(/[^\d]/g, '').slice(0, 20),
        String(email).trim().slice(0, 140),
        String(instagramUrl || '').trim().slice(0, 260),
        String(youtubeUrl || '').trim().slice(0, 260),
        String(facebookUrl || '').trim().slice(0, 260),
        String(telegramUrl || '').trim().slice(0, 260),
        now
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'SITE_CONTACT_UPDATED',
      targetPath: 'siteConfig/contact',
      branchId: 'all',
    });

    return res.json({ updated: true, contact: store.getPublicSiteData().contact });
  });

  app.post('/api/admin/content/posters', requireSuperAdmin, (req: AuthedRequest, res) => {
    try {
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
      } = req.body as {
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
      };

      if (!title?.trim()) {
        return res.status(400).json({ error: 'Poster title is required.' });
      }
      let resolvedImg = String(imageUrl || '').trim();
      if (imageBase64) {
        resolvedImg = saveUploadedPosterImage(imageBase64);
      } else if (resolvedImg && !isSafePublicUrlOrAssetPath(resolvedImg)) {
        return res.status(400).json({ error: 'Poster image URL must be an https URL or local /assets path.' });
      }

      const posterId = id?.trim() || store.generateId('poster');
      const now = store.nowIso();
      store.db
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
        .run(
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
          now
        );

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'POSTER_SAVED',
        targetPath: `sitePosters/${posterId}`,
        branchId: 'all',
        details: title.trim().slice(0, 80),
      });

      return res.status(201).json({ saved: true, id: posterId, posters: store.getPublicSiteData().posters });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save poster.' });
    }
  });

  app.delete('/api/admin/content/posters/:id', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const info = store.db.prepare('DELETE FROM site_posters WHERE id = ?').run(id);
    if (!info.changes) return res.status(404).json({ error: 'Poster not found.' });
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'POSTER_DELETED',
      targetPath: `sitePosters/${id}`,
      branchId: 'all',
    });
    return res.json({ deleted: true, posters: store.getPublicSiteData().posters });
  });

  app.post('/api/admin/content/courses', requireSuperAdmin, (req: AuthedRequest, res) => {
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
    } = req.body as {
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
    };

    if (!title?.trim()) return res.status(400).json({ error: 'Course title is required.' });
    if (imageUrl && !isSafePublicUrlOrAssetPath(imageUrl)) {
      return res.status(400).json({ error: 'Invalid course image path.' });
    }
    const courseId = id?.trim() || store.generateId('course');
    const cleanHighlights = Array.isArray(highlights) ? highlights.map((h) => String(h).trim()).filter(Boolean) : [];

    store.db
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
      .run(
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
        store.nowIso()
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'COURSE_SAVED',
      targetPath: `siteCourses/${courseId}`,
      branchId: 'all',
      details: title.trim().slice(0, 80),
    });

    return res.status(201).json({ saved: true, id: courseId, courses: store.getPublicSiteData().courses });
  });

  app.delete('/api/admin/content/courses/:id', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const info = store.db.prepare('DELETE FROM site_courses WHERE id = ?').run(id);
    if (!info.changes) return res.status(404).json({ error: 'Course not found.' });
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'COURSE_DELETED',
      targetPath: `siteCourses/${id}`,
      branchId: 'all',
    });
    return res.json({ deleted: true, courses: store.getPublicSiteData().courses });
  });

  app.post('/api/admin/content/teachers', requireSuperAdmin, (req: AuthedRequest, res) => {
    try {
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
      } = req.body as Record<string, string | number | undefined>;

      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: 'Teacher name is required.' });
      }
      let resolvedPhoto = String(photoUrl || '').trim();
      if (photoBase64 && typeof photoBase64 === 'string') {
        resolvedPhoto = saveUploadedPosterImage(photoBase64);
      } else if (resolvedPhoto && !isSafePublicUrlOrAssetPath(resolvedPhoto)) {
        return res.status(400).json({ error: 'Invalid teacher photo URL.' });
      }

      const teacherId = (id ? String(id).trim() : '') || store.generateId('teacher');
      store.db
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
        .run(
          teacherId,
          String(name).trim().slice(0, 100),
          String(role).trim().slice(0, 120),
          String(subjects).trim().slice(0, 160),
          String(experience).trim().slice(0, 100),
          String(bio).trim().slice(0, 500),
          resolvedPhoto,
          String(introNotes).trim().slice(0, 400),
          Number(sortOrder) || 10,
          store.nowIso()
        );

      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'TEACHER_SAVED',
        targetPath: `siteTeachers/${teacherId}`,
        branchId: 'all',
        details: String(name).trim(),
      });

      return res.status(201).json({ saved: true, id: teacherId, teachers: store.getPublicSiteData().teachers });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save teacher.' });
    }
  });

  app.delete('/api/admin/content/teachers/:id', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const info = store.db.prepare('DELETE FROM site_teachers WHERE id = ?').run(id);
    if (!info.changes) return res.status(404).json({ error: 'Teacher not found.' });
    return res.json({ deleted: true, teachers: store.getPublicSiteData().teachers });
  });

  app.post('/api/admin/content/videos', requireSuperAdmin, (req: AuthedRequest, res) => {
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
    } = req.body as {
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
    };

    if (!title?.trim()) return res.status(400).json({ error: 'Video title is required.' });
    if (thumbnailUrl && !isSafePublicUrlOrAssetPath(thumbnailUrl)) {
      return res.status(400).json({ error: 'Invalid thumbnail URL.' });
    }
    const videoId = id?.trim() || store.generateId('vid');
    const cleanTopics = Array.isArray(keyTopics) ? keyTopics.map((t) => String(t).trim()).filter(Boolean) : [];

    store.db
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
      .run(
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
        store.nowIso()
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'VIDEO_SAVED',
      targetPath: `siteVideos/${videoId}`,
      branchId: 'all',
      details: title.trim(),
    });

    return res.status(201).json({ saved: true, id: videoId, videos: store.getPublicSiteData().videos });
  });

  app.delete('/api/admin/content/videos/:id', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const info = store.db.prepare('DELETE FROM site_videos WHERE id = ?').run(id);
    if (!info.changes) return res.status(404).json({ error: 'Video not found.' });
    return res.json({ deleted: true, videos: store.getPublicSiteData().videos });
  });

  app.post('/api/admin/content/announcements', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { id, title, category = 'Institute Notice', dateLabel = '2026–27 Session', body, ctaLabel = 'Enquire Now' } =
      req.body as Record<string, string | undefined>;
    if (!title?.trim() || !body?.trim()) {
      return res.status(400).json({ error: 'Announcement title and body are required.' });
    }
    const annId = id?.trim() || store.generateId('ann_site');
    store.db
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
      .run(
        annId,
        title.trim().slice(0, 140),
        String(category).trim().slice(0, 60),
        String(dateLabel).trim().slice(0, 60),
        body.trim().slice(0, 500),
        String(ctaLabel).trim().slice(0, 40),
        store.nowIso()
      );

    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'SITE_ANNOUNCEMENT_SAVED',
      targetPath: `siteAnnouncements/${annId}`,
      branchId: 'all',
      details: title.trim(),
    });

    return res.status(201).json({ saved: true, id: annId, announcements: store.getPublicSiteData().announcements });
  });

  app.delete('/api/admin/content/announcements/:id', requireSuperAdmin, (req: AuthedRequest, res) => {
    const { id } = req.params;
    const info = store.db.prepare('DELETE FROM site_announcements WHERE id = ?').run(id);
    if (!info.changes) return res.status(404).json({ error: 'Announcement not found.' });
    return res.json({ deleted: true, announcements: store.getPublicSiteData().announcements });
  });

  // =========================================================================
  // EXISTING AI, WHATSAPP & DISABLED-IN-PHASE-2 RAZORPAY ROUTES
  // =========================================================================

  app.post('/api/ai/generate-questions', requireStaffOrAdmin, async (req: AuthedRequest, res) => {
    if (!hasPermission(req.authCtx, 'generate_questions')) {
      return res.status(403).json({ error: 'Missing permission: generate_questions.' });
    }
    if (!ai) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server secrets.',
      });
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
    } = req.body as {
      subject?: string;
      classLevel?: string;
      topic?: string;
      curriculum?: string;
      count?: number;
      fileBase64?: string;
      fileMimeType?: string;
      sourceNotes?: string;
    };

    const clampedCount = Math.min(Math.max(Number(count) || 5, 1), 12);

    try {
      const instructionPrompt = `You are a senior academic assessment author for Education Revolution Institute (${curriculum}, ${classLevel}, Subject: ${subject}).
Generate exactly ${clampedCount} high-quality exam questions focused on topic "${topic}".
Include a balanced mix of MCQs (4 distinct options and zero-indexed correctIdx 0..3) and 1-2 short subjective board-style questions (type: "subj" with a grading rubric).
Keep every prompt unambiguous, academically accurate, and suitable for teacher review before publishing.
${sourceNotes ? `Base questions on these syllabus notes:\n${sourceNotes.slice(0, 8000)}` : ''}`;

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (fileBase64 && fileMimeType) {
        parts.push({
          inlineData: {
            mimeType: fileMimeType,
            data: fileBase64,
          },
        });
      }
      parts.push({ text: instructionPrompt });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, description: 'mcq or subj' },
                topic: { type: Type.STRING },
                prompt: { type: Type.STRING },
                options: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                correctIdx: { type: Type.INTEGER },
                rubric: { type: Type.STRING },
              },
              required: ['type', 'topic', 'prompt'],
            },
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '[]').trim());
      return res.json({ questions: Array.isArray(parsed) ? parsed : [] });
    } catch (err) {
      return res.status(502).json({
        error: 'Gemini question generation failed.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/ai/adaptive-recommendations', requireAuth, async (req: AuthedRequest, res) => {
    const {
      studentName = 'Scholar',
      curriculum = 'CBSE',
      weakTopics = [],
      videoProgressSummary = [],
    } = req.body as {
      studentName?: string;
      curriculum?: string;
      weakTopics?: string[];
      videoProgressSummary?: Array<{ title: string; progressPct: number }>;
    };

    if (!ai) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server secrets.',
      });
    }

    try {
      const prompt = `Analyze student ${studentName} (${curriculum}) learning signals:
Weak exam topics: ${weakTopics.length ? weakTopics.join(', ') : 'None flagged yet'}
Recent lecture completion: ${
        videoProgressSummary.length
          ? videoProgressSummary.map((v) => `${v.title}: ${v.progressPct}%`).join('; ')
          : 'No video logs yet'
      }
Provide 3 concrete, explainable study recommendations linking weak topics to revision actions, practice checkpoints, and science lab simulations.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                reason: { type: Type.STRING },
                nextAction: { type: Type.STRING },
                priority: { type: Type.STRING, description: 'High, Medium, or Review' },
              },
              required: ['topic', 'reason', 'nextAction', 'priority'],
            },
          },
        },
      });

      const recommendations = JSON.parse((response.text ?? '[]').trim());
      return res.json({ recommendations });
    } catch (err) {
      return res.status(502).json({
        error: 'Adaptive recommendation service failed.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // LiveKit WebRTC room access token minting (Teachers/Admin publish, Students subscribe)
  app.post('/api/livekit/token', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    if (
      ctx.accountStatus !== 'active' ||
      ctx.admissionStatus === 'Inactive' ||
      ctx.admissionStatus === 'Rejected'
    ) {
      return res.status(403).json({ error: 'Active enrollment required to join LiveKit virtual classrooms.' });
    }
    const rawRoom = String((req.body as { roomName?: string })?.roomName || 'eri-live-classroom')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 64);
    const roomName = rawRoom || 'eri-live-classroom';
    const isHost = isAnyAdminRole(ctx.role) || ctx.role === 'teacher';

    try {
      const result = mintLiveKitToken({
        roomName,
        identity: ctx.uid,
        displayName: ctx.displayName,
        canPublish: isHost,
        roomAdmin: isHost,
      });
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'LIVEKIT_TOKEN_ISSUED',
        targetPath: `liveRooms/${roomName}`,
        branchId: ctx.branchId,
        details: `canPublish=${isHost}`,
      });
      return res.json(result);
    } catch (err) {
      return res.status(503).json({
        error: err instanceof Error ? err.message : 'LiveKit configuration unavailable.',
      });
    }
  });

  // Optional Razorpay payments (Disabled by default unless RAZORPAY_ENABLED === 'true')
  app.post('/api/payments/razorpay/create-order', requireAuth, async (req: AuthedRequest, res) => {
    if (process.env.RAZORPAY_ENABLED !== 'true') {
      return res.status(503).json({
        error:
          'Online Razorpay payments are currently disabled (RAZORPAY_ENABLED != "true"). Record offline/counter fees in Fee Management.',
      });
    }
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keyId || !keySecret) {
      return res.status(503).json({ error: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not configured.' });
    }

    const { amountInr, currency = 'INR', receipt, notes } = req.body as {
      amountInr?: number;
      currency?: string;
      receipt?: string;
      notes?: Record<string, string>;
    };
    const amount = Number(amountInr);
    if (!Number.isFinite(amount) || amount < 1 || amount > 500000) {
      return res.status(400).json({ error: 'Payment amountInr must be between ₹1 and ₹5,00,000.' });
    }
    const amountPaise = Math.round(amount * 100);
    const safeCurrency = currency === 'USD' || currency === 'AED' || currency === 'GBP' ? currency : 'INR';
    const safeReceipt = String(receipt || `eri_rcpt_${Date.now()}`).slice(0, 40);

    try {
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: safeCurrency,
          receipt: safeReceipt,
          notes: { ...(notes || {}), uid: req.authCtx!.uid },
        }),
      });
      const orderJson = (await rzpRes.json().catch(() => ({}))) as {
        id?: string;
        amount?: number;
        currency?: string;
        error?: { description?: string };
      };
      if (!rzpRes.ok || !orderJson.id) {
        return res.status(rzpRes.status >= 400 ? rzpRes.status : 502).json({
          error: orderJson.error?.description || `Razorpay order creation failed (HTTP ${rzpRes.status}).`,
        });
      }

      const now = store.nowIso();
      store.db
        .prepare(
          `INSERT INTO payment_orders (
            order_id, uid, student_id, amount_paise, currency, receipt, status, notes_json, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, 'created', ?, ?, ?)`
        )
        .run(orderJson.id, req.authCtx!.uid, amountPaise, safeCurrency, safeReceipt, JSON.stringify(notes || {}), now, now);

      return res.json({
        order: { id: orderJson.id, amount: orderJson.amount ?? amountPaise, currency: orderJson.currency ?? safeCurrency },
        keyId,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed connecting to Razorpay Orders API.',
      });
    }
  });

  app.post('/api/payments/razorpay/verify-signature', requireAuth, (req: AuthedRequest, res) => {
    if (process.env.RAZORPAY_ENABLED !== 'true') {
      return res.status(503).json({
        error: 'Online Razorpay signature verification is currently disabled.',
      });
    }
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keySecret) {
      return res.status(503).json({ error: 'RAZORPAY_KEY_SECRET is not configured.' });
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body as {
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    };
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing Razorpay payment verification fields.' });
    }

    const orderRow = store.db
      .prepare('SELECT order_id, uid FROM payment_orders WHERE order_id = ?')
      .get(razorpay_order_id) as { order_id: string; uid: string } | undefined;
    if (orderRow && orderRow.uid !== req.authCtx!.uid && !isAnyAdminRole(req.authCtx!.role)) {
      return res.status(403).json({ error: 'Unauthorized to verify another user payment order.' });
    }

    if (!verifyRazorpayHmac(`${razorpay_order_id}|${razorpay_payment_id}`, razorpay_signature, keySecret)) {
      return res.status(401).json({ verified: false, error: 'Invalid Razorpay payment signature.' });
    }

    if (orderRow) {
      store.db
        .prepare(
          `UPDATE payment_orders
           SET status = 'verified', payment_id = ?, signature_verified = 1, updated_at = ?
           WHERE order_id = ?`
        )
        .run(razorpay_payment_id, store.nowIso(), razorpay_order_id);
    }

    return res.json({ verified: true, orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  });

  app.post('/api/payments/razorpay/webhook', (req, res) => {
    if (process.env.RAZORPAY_ENABLED !== 'true') {
      return res.status(503).json({ error: 'Online Razorpay webhooks are currently disabled.' });
    }
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return res.status(503).json({ error: 'RAZORPAY_WEBHOOK_SECRET is not configured.' });
    }
    const signature = String(req.headers['x-razorpay-signature'] || '');
    const rawPayload = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body);
    if (!verifyRazorpayHmac(rawPayload, signature, webhookSecret)) {
      return res.status(401).json({ error: 'Invalid Razorpay webhook signature.' });
    }
    const event = JSON.parse(rawPayload || '{}') as {
      event?: string;
      payload?: { payment?: { entity?: { id?: string; order_id?: string } } };
    };
    const orderId = event.payload?.payment?.entity?.order_id;
    const paymentId = event.payload?.payment?.entity?.id;
    if (orderId) {
      const nextStatus =
        event.event === 'payment.captured' || event.event === 'order.paid'
          ? 'paid'
          : event.event === 'payment.failed'
          ? 'failed'
          : 'webhook_received';
      store.db
        .prepare(
          `UPDATE payment_orders
           SET status = ?, payment_id = COALESCE(?, payment_id), webhook_event = ?, updated_at = ?
           WHERE order_id = ?`
        )
        .run(nextStatus, paymentId ?? null, event.event || 'unknown', store.nowIso(), orderId);
    }
    return res.json({ received: true, event: event.event || 'unknown' });
  });

  app.post('/api/whatsapp/dispatch', requireStaffOrAdmin, async (req: AuthedRequest, res) => {
    if (!checkRateLimit(req, res, 'whatsapp_dispatch', 30, 60 * 1000)) return;
    const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    if (!token || !phoneNumberId) {
      return res.status(503).json({
        error:
          'WhatsApp Business Cloud API credentials (WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID) are not configured. No message was delivered.',
      });
    }

    const { toPhone, message } = req.body as { toPhone?: string; message?: string };
    const cleanDigits = String(toPhone || '').replace(/[^\d]/g, '');
    if (cleanDigits.length < 10 || cleanDigits.length > 15 || !message?.trim()) {
      return res.status(400).json({ error: 'Valid recipient phone digits (10–15 digits) and message are required.' });
    }

    try {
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
        store.writeAuditLog({
          actorUid: req.authCtx!.uid,
          actorRole: req.authCtx!.role,
          action: 'WHATSAPP_DISPATCH_FAILED',
          targetPath: 'whatsapp/messages',
          branchId: req.authCtx!.branchId,
          details: waJson.error?.message || `HTTP ${waRes.status}`,
        });
        return res.status(waRes.status >= 400 ? waRes.status : 502).json({
          dispatched: false,
          error: waJson.error?.message || `WhatsApp Cloud API rejected message (HTTP ${waRes.status}).`,
        });
      }
      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'WHATSAPP_DISPATCH_CONFIRMED',
        targetPath: 'whatsapp/messages',
        branchId: req.authCtx!.branchId,
        details: `messageId=${messageId}`,
      });
      return res.json({ dispatched: true, messageId });
    } catch (err) {
      return res.status(502).json({
        dispatched: false,
        error: 'Failed calling WhatsApp Business Cloud API.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // =========================================================================
  // PHASE 4: 6-TYPE QUESTION BANK, BULK IMPORTER & DUAL-MODE CBT ENGINE
  // =========================================================================

  app.get('/api/question-bank', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    const questions = store.listQuestionBank({
      subject: q.subject,
      classLevel: q.classLevel,
      board: q.board,
      questionType: q.questionType,
      difficulty: q.difficulty,
      collectionTag: q.collectionTag,
      status: q.status,
      search: q.search,
    });
    return res.json({ questions });
  });

  app.post('/api/question-bank', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      if (!String(body.prompt || '').trim()) {
        return res.status(400).json({ error: 'Question prompt is required.' });
      }
      if (body.diagramUrl && !isSafePublicUrlOrAssetPath(String(body.diagramUrl))) {
        return res.status(400).json({ error: 'Invalid diagram URL.' });
      }
      const question = store.createQuestionBankItem(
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
        req.authCtx!.uid
      );
      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'QUESTION_CREATED',
        targetPath: `questionBank/${question.questionId}`,
        branchId: req.authCtx!.branchId,
        details: `${question.questionType} (${question.subject})`,
      });
      return res.status(201).json({ created: true, question });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to create question.' });
    }
  });

  app.post('/api/question-bank/import', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    try {
      const body = req.body as { csvText?: string; questions?: Array<Record<string, unknown>> };
      if (!body.csvText && (!Array.isArray(body.questions) || body.questions.length === 0)) {
        return res.status(400).json({ error: 'Provide csvText (CSV/TSV) or a non-empty questions array.' });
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
      const result = store.importQuestionBankBulk(bulkInput, req.authCtx!.uid);
      store.writeAuditLog({
        actorUid: req.authCtx!.uid,
        actorRole: req.authCtx!.role,
        action: 'QUESTION_BANK_BULK_IMPORTED',
        targetPath: 'questionBank/import',
        branchId: req.authCtx!.branchId,
        details: `Imported ${result.importedCount} question(s); errors: ${result.errors.length}.`,
      });
      return res.status(201).json(result);
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Bulk import failed.' });
    }
  });

  app.patch('/api/question-bank/:questionId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const { questionId } = req.params;
    const body = req.body as Record<string, unknown>;
    if (body.diagramUrl && !isSafePublicUrlOrAssetPath(String(body.diagramUrl))) {
      return res.status(400).json({ error: 'Invalid diagram URL.' });
    }
    const updated = store.updateQuestionBankItem(questionId, body as Parameters<EriServerStore['updateQuestionBankItem']>[1]);
    if (!updated) return res.status(404).json({ error: 'Question not found.' });
    return res.json({ updated: true, question: updated });
  });

  app.delete('/api/question-bank/:questionId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const deleted = store.deleteQuestionBankItem(req.params.questionId);
    if (!deleted) return res.status(404).json({ error: 'Question not found.' });
    store.writeAuditLog({
      actorUid: req.authCtx!.uid,
      actorRole: req.authCtx!.role,
      action: 'QUESTION_DELETED',
      targetPath: `questionBank/${req.params.questionId}`,
      branchId: req.authCtx!.branchId,
    });
    return res.json({ deleted: true });
  });

  app.get('/api/exams', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const mode = req.query.mode ? String(req.query.mode) : undefined;
    const subject = req.query.subject ? String(req.query.subject) : undefined;
    const exams = store.listExams({
      role: ctx.role,
      branchId: ctx.branchId,
      branchScope: ctx.branchScope,
      mode,
      subject,
    });
    return res.json({ exams });
  });

  app.post('/api/exams', requireStaffWithPermission('manage_exams'), (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as Record<string, unknown>;
      const title = String(body.title || '').trim();
      if (!title) return res.status(400).json({ error: 'Exam title is required.' });
      const requestedBranch = body.branchId ? String(body.branchId) : ctx.branchId;
      if (ctx.role === 'branch_manager' && ctx.branchScope !== 'all' && requestedBranch !== ctx.branchId) {
        return res.status(403).json({ error: 'Branch managers can only publish exams for their assigned branch.' });
      }
      const exam = store.createExam(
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
        ctx.uid
      );
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'EXAM_CREATED',
        targetPath: `exams/${exam.examId}`,
        branchId: exam.branchId,
        details: `${exam.title} (${exam.mode})`,
      });
      return res.status(201).json({ created: true, exam });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to create exam.' });
    }
  });

  app.patch('/api/exams/:examId', requireStaffWithPermission('manage_exams'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as Record<string, unknown>;
    if (
      ctx.role === 'branch_manager' &&
      ctx.branchScope !== 'all' &&
      body.branchId &&
      String(body.branchId) !== ctx.branchId
    ) {
      return res.status(403).json({ error: 'Cross-branch exam update denied.' });
    }
    const exam = store.updateExam(req.params.examId, body as Parameters<EriServerStore['updateExam']>[1]);
    if (!exam) return res.status(404).json({ error: 'Exam not found.' });
    return res.json({ updated: true, exam });
  });

  app.delete('/api/exams/:examId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const deleted = store.deleteExam(req.params.examId);
    if (!deleted) return res.status(404).json({ error: 'Exam not found.' });
    return res.json({ deleted: true });
  });

  app.post('/api/exams/:examId/start', requireAuth, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const result = store.startExamAttempt(req.params.examId, {
        uid: ctx.uid,
        studentId: ctx.studentId ?? null,
        displayName: ctx.displayName,
        role: ctx.role,
        branchId: ctx.branchId,
      });
      return res.json(result);
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to start exam attempt.' });
    }
  });

  app.post('/api/exams/attempts/:attemptId/check', requireAuth, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const { questionId, answer } = req.body as { questionId?: string; answer?: unknown };
      if (!questionId) return res.status(400).json({ error: 'questionId is required.' });
      const result = store.checkPracticeQuestion(req.params.attemptId, { uid: ctx.uid, role: ctx.role }, questionId, answer);
      return res.json(result);
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Practice check failed.' });
    }
  });

  app.post('/api/exams/attempts/:attemptId/submit', requireAuth, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
        answers?: Record<string, unknown>;
        markedReview?: string[];
        integrityCount?: number;
        autoSubmitted?: boolean;
      };
      const result = store.submitExamAttempt(req.params.attemptId, { uid: ctx.uid, role: ctx.role }, body || {});
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'EXAM_ATTEMPT_SUBMITTED',
        targetPath: `examAttempts/${req.params.attemptId}`,
        branchId: ctx.branchId,
        details: `Score ${result.attempt.totalScore}/${result.attempt.maxScore} (${result.attempt.evaluationStatus})`,
      });
      return res.json(result);
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Submission failed.' });
    }
  });

  app.get('/api/exams/attempts', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const attempts = store.listExamAttempts(
      { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
      {
        examId: req.query.examId ? String(req.query.examId) : undefined,
        studentUid: req.query.studentUid ? String(req.query.studentUid) : undefined,
        evaluationStatus: req.query.evaluationStatus ? String(req.query.evaluationStatus) : undefined,
      }
    );
    return res.json({ attempts });
  });

  app.get('/api/exams/attempts/:attemptId', requireAuth, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const details = store.getAttemptReviewDetails(req.params.attemptId, {
        uid: ctx.uid,
        role: ctx.role,
        branchId: ctx.branchId,
        branchScope: ctx.branchScope,
      });
      if (!details) return res.status(404).json({ error: 'Exam attempt not found.' });
      return res.json(details);
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to fetch attempt report.' });
    }
  });

  app.post('/api/exams/attempts/:attemptId/grade', requireStaffWithPermission('manage_exams'), (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const { grades } = req.body as { grades?: Record<string, { marks: number; feedback?: string }> };
      if (!grades || typeof grades !== 'object' || Object.keys(grades).length === 0) {
        return res.status(400).json({ error: 'Provide subjective question grades map.' });
      }
      const result = store.gradeExamAttempt(
        req.params.attemptId,
        { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
        grades
      );
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'EXAM_ATTEMPT_GRADED',
        targetPath: `examAttempts/${req.params.attemptId}`,
        branchId: ctx.branchId,
        details: `Total updated to ${result.attempt.totalScore}/${result.attempt.maxScore}`,
      });
      return res.json({ graded: true, ...result });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to grade attempt.' });
    }
  });

  // =========================================================================
  // PHASE 5: LIVE CLASSES, WHITEBOARD, TIMETABLE, LMS & ASSIGNMENTS ROUTES
  // =========================================================================

  app.get('/api/live-classes', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const sessions = store.listLiveClasses(
      { role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
      {
        status: req.query.status ? String(req.query.status) : undefined,
        subject: req.query.subject ? String(req.query.subject) : undefined,
      }
    );
    return res.json({ sessions });
  });

  app.post('/api/live-classes', requireStaffWithPermission('host_live_class'), (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as Record<string, unknown>;
      const title = String(body.title || '').trim();
      if (!title) return res.status(400).json({ error: 'Live class title is required.' });
      const requestedBranch = body.branchId ? String(body.branchId) : ctx.branchId;
      if (ctx.role === 'branch_manager' && ctx.branchScope !== 'all' && requestedBranch !== ctx.branchId) {
        return res.status(403).json({ error: 'Branch managers can only schedule classes in their branch.' });
      }
      const meetingUrl = String(body.meetingUrl || '').trim();
      if (meetingUrl && !isSafePublicUrlOrAssetPath(meetingUrl)) {
        return res.status(400).json({ error: 'Invalid meeting URL.' });
      }
      const session = store.createLiveClass(
        {
          title,
          branchId: requestedBranch === 'all' ? 'all' : toSafeBranch(requestedBranch),
          batchId: String(body.batchId || 'all'),
          classLevel: String(body.classLevel || 'Class 12'),
          board: String(body.board || 'All'),
          subject: String(body.subject || 'Science'),
          teacherUid: body.teacherUid ? String(body.teacherUid) : ctx.uid,
          teacherName: String(body.teacherName || ctx.displayName || 'ERI Faculty'),
          scheduledAt: String(body.scheduledAt || new Date().toISOString()),
          durationMinutes: Number(body.durationMinutes || 60),
          status:
            body.status === 'live' || body.status === 'ended' ? body.status : 'scheduled',
          mode:
            body.mode === 'external' || body.mode === 'whiteboard_only' ? body.mode : 'livekit',
          meetingUrl,
          simulationId: body.simulationId ? String(body.simulationId) : null,
          published: body.published !== undefined ? Boolean(body.published) : true,
        },
        ctx.uid
      );
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'LIVE_CLASS_CREATED',
        targetPath: `liveClasses/${session.sessionId}`,
        branchId: session.branchId === 'all' ? ctx.branchId : session.branchId,
        details: `${session.title} (${session.status})`,
      });
      return res.status(201).json({ created: true, session });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create live class.' });
    }
  });

  app.patch('/api/live-classes/:sessionId', requireStaffWithPermission('host_live_class'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as Record<string, unknown>;
    if (
      ctx.role === 'branch_manager' &&
      ctx.branchScope !== 'all' &&
      body.branchId &&
      String(body.branchId) !== ctx.branchId
    ) {
      return res.status(403).json({ error: 'Cross-branch live class update denied.' });
    }
    if (body.meetingUrl && !isSafePublicUrlOrAssetPath(String(body.meetingUrl))) {
      return res.status(400).json({ error: 'Invalid meeting URL.' });
    }
    const patch = { ...body } as Record<string, unknown>;
    if (body.branchId) {
      patch.branchId = String(body.branchId) === 'all' ? 'all' : toSafeBranch(String(body.branchId));
    }
    const session = store.updateLiveClass(
      req.params.sessionId,
      patch as Parameters<EriServerStore['updateLiveClass']>[1]
    );
    if (!session) return res.status(404).json({ error: 'Live class session not found.' });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'LIVE_CLASS_UPDATED',
      targetPath: `liveClasses/${session.sessionId}`,
      branchId: ctx.branchId,
      details: `${session.title} -> ${session.status}`,
    });
    return res.json({ updated: true, session });
  });

  app.delete('/api/live-classes/:sessionId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const deleted = store.deleteLiveClass(req.params.sessionId);
    if (!deleted) return res.status(404).json({ error: 'Live class session not found.' });
    return res.json({ deleted: true });
  });

  app.get('/api/live-classes/:sessionId/whiteboard', requireAuth, (req: AuthedRequest, res) => {
    const whiteboard = store.getWhiteboard(req.params.sessionId);
    return res.json({ whiteboard });
  });

  app.put('/api/live-classes/:sessionId/whiteboard', requireStaffWithPermission('host_live_class'), (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
        pages?: Array<{ pageId: string; title: string; background: string; strokes: unknown[] }>;
        currentPage?: number;
        snapshotDataUrl?: string | null;
      };
      const whiteboard = store.saveWhiteboard(
        req.params.sessionId,
        Array.isArray(body.pages) ? body.pages : [],
        Number(body.currentPage || 0),
        body.snapshotDataUrl,
        ctx.uid
      );
      return res.json({ saved: true, whiteboard });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save whiteboard.' });
    }
  });

  app.get('/api/live-classes/:sessionId/messages', requireAuth, (req: AuthedRequest, res) => {
    const messages = store.listLiveMessages(req.params.sessionId);
    return res.json({ messages });
  });

  app.post('/api/live-classes/:sessionId/messages', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as { body?: string; messageType?: 'chat' | 'hand_raise' | 'system' };
    const text = String(body.body || '').trim();
    if (!text && body.messageType !== 'hand_raise') {
      return res.status(400).json({ error: 'Message body is required.' });
    }
    const message = store.postLiveMessage(req.params.sessionId, {
      senderUid: ctx.uid,
      senderName: ctx.displayName,
      senderRole: ctx.role,
      messageType: body.messageType || 'chat',
      body: text || `${ctx.displayName} raised a hand for doubt clearance.`,
    });
    return res.status(201).json({ created: true, message });
  });

  app.get('/api/live-classes/:sessionId/attendance', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const attendance = store.listLiveAttendance(req.params.sessionId);
    return res.json({ attendance });
  });

  app.post('/api/live-classes/:sessionId/attendance', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = (req.body || {}) as { status?: string };
    const attendance = store.recordLiveAttendance(req.params.sessionId, {
      userUid: ctx.uid,
      studentId: ctx.studentId ?? null,
      userName: ctx.displayName,
      role: ctx.role,
      status: body.status || 'Present',
    });
    return res.status(201).json({ recorded: true, attendance });
  });

  app.get('/api/timetable', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const slots = store.listTimetableSlots(
      { role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
      {
        branchId: req.query.branchId ? String(req.query.branchId) : undefined,
        batchId: req.query.batchId ? String(req.query.batchId) : undefined,
        classLevel: req.query.classLevel ? String(req.query.classLevel) : undefined,
      }
    );
    return res.json({ slots });
  });

  app.post('/api/timetable', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as Record<string, unknown>;
    const batchId = String(body.batchId || '').trim();
    const subject = String(body.subject || '').trim();
    const dayOfWeek = String(body.dayOfWeek || '').trim();
    const startTimeIst = String(body.startTimeIst || '').trim();
    const endTimeIst = String(body.endTimeIst || '').trim();
    if (!batchId || !subject || !dayOfWeek || !startTimeIst || !endTimeIst) {
      return res.status(400).json({ error: 'batchId, subject, dayOfWeek, startTimeIst, and endTimeIst are required.' });
    }
    const timeCheck = validateTimetableTimes(startTimeIst, endTimeIst);
    if (timeCheck.ok === false) {
      return res.status(400).json({ error: timeCheck.error });
    }
    const requestedBranch = body.branchId ? String(body.branchId) : ctx.branchId;
    if (ctx.role === 'branch_manager' && ctx.branchScope !== 'all' && requestedBranch !== ctx.branchId) {
      return res.status(403).json({ error: 'Cross-branch timetable creation denied.' });
    }
    const targetBranch = requestedBranch === 'all' ? 'all' : toSafeBranch(requestedBranch);
    const teacherUid = body.teacherUid ? String(body.teacherUid) : ctx.uid;
    const teacherName = String(body.teacherName || ctx.displayName);
    const roomOrLink = String(body.roomOrLink || '').trim();
    const conflict = store.checkTimetableSlotConflict({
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
      return res.status(409).json({
        error: conflict.message,
        code: 'TIMETABLE_CONFLICT',
        conflictType: conflict.conflictType,
        conflictingSlot: conflict.conflictingSlot,
      });
    }
    const slot = store.createTimetableSlot({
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
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'TIMETABLE_SLOT_CREATED',
      targetPath: `timetable/${slot.slotId}`,
      branchId: ctx.branchId,
      details: `${slot.batchId} • ${slot.subject} (${slot.dayOfWeek})`,
    });
    return res.status(201).json({ created: true, slot });
  });

  app.patch('/api/timetable/:slotId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const existing = store.getTimetableSlot(req.params.slotId);
    if (!existing) return res.status(404).json({ error: 'Timetable slot not found.' });
    if (
      req.authCtx!.role === 'branch_manager' &&
      req.authCtx!.branchScope !== 'all' &&
      existing.branchId !== 'all' &&
      existing.branchId !== req.authCtx!.branchId
    ) {
      return res.status(403).json({ error: 'Cross-branch timetable modification denied.' });
    }
    const patch = req.body as Parameters<EriServerStore['updateTimetableSlot']>[1];
    const nextActive = patch.active !== undefined ? Boolean(patch.active) : existing.active;
    const nextStart = patch.startTimeIst ?? existing.startTimeIst;
    const nextEnd = patch.endTimeIst ?? existing.endTimeIst;
    if (nextActive) {
      const timeCheck = validateTimetableTimes(nextStart, nextEnd);
      if (timeCheck.ok === false) {
        return res.status(400).json({ error: timeCheck.error });
      }
      const conflict = store.checkTimetableSlotConflict({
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
        return res.status(409).json({
          error: conflict.message,
          code: 'TIMETABLE_CONFLICT',
          conflictType: conflict.conflictType,
          conflictingSlot: conflict.conflictingSlot,
        });
      }
    }
    const slot = store.updateTimetableSlot(req.params.slotId, patch);
    if (!slot) return res.status(404).json({ error: 'Timetable slot not found.' });
    return res.json({ updated: true, slot });
  });

  app.delete('/api/timetable/:slotId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const deleted = store.deleteTimetableSlot(req.params.slotId);
    if (!deleted) return res.status(404).json({ error: 'Timetable slot not found.' });
    return res.json({ deleted: true });
  });

  const mediaRootDir = path.resolve(process.cwd(), 'uploads', 'media');
  fs.mkdirSync(mediaRootDir, { recursive: true });

  app.post('/api/media/upload', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const contentTypeHeader = String(req.headers['content-type'] || '').trim();
    const isMultipart = contentTypeHeader.toLowerCase().includes('multipart/form-data');

    if (isMultipart) {
      const lenHeader = Number(req.headers['content-length'] || 0);
      const maxMultipartBytes = 35 * 1024 * 1024;
      if (lenHeader > maxMultipartBytes) {
        return res.status(413).json({ error: 'Multipart upload exceeds 35 MB limit. Stream raw binary for larger video files.' });
      }
      const chunks: Buffer[] = [];
      let total = 0;
      let aborted = false;
      req.on('data', (chunk: Buffer) => {
        if (aborted) return;
        total += chunk.byteLength;
        if (total > maxMultipartBytes) {
          aborted = true;
          res.status(413).json({ error: 'Upload payload exceeds maximum size limit.' });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted || res.headersSent) return;
        const parsedPart = extractMultipartSingleFile(Buffer.concat(chunks), contentTypeHeader);
        if (!parsedPart || parsedPart.data.byteLength === 0) {
          return res.status(400).json({ error: 'Missing non-empty media file in multipart upload.' });
        }
        const spec = resolveMediaUploadSpec(
          parsedPart.mimeType,
          parsedPart.filename,
          parsedPart.folder || String(req.headers['x-media-folder'] || '')
        );
        if (!spec) {
          return res.status(400).json({
            error: 'Unsupported or unsafe media type. Allowed: MP4/WEBM/MOV (<=500MB), JPG/PNG/WEBP (<=5MB), PDF (<=25MB).',
          });
        }
        if (spec.folder === 'materials' && ctx.role === 'teacher' && !hasPermission(ctx, 'manage_materials')) {
          return res.status(403).json({ error: 'Your account lacks manage_materials permission.' });
        }
        if (parsedPart.data.byteLength > spec.maxBytes) {
          return res.status(413).json({ error: `File exceeds maximum allowed size (${Math.round(spec.maxBytes / (1024 * 1024))} MB).` });
        }
        if (spec.mime === 'application/pdf' && !hasValidPdfHeader(parsedPart.data)) {
          return res.status(400).json({
            error: 'Invalid PDF file content. Uploaded file does not start with a valid PDF header.',
          });
        }
        const folderDir = path.resolve(mediaRootDir, spec.folder);
        fs.mkdirSync(folderDir, { recursive: true });
        const filename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${spec.ext}`;
        const targetPath = path.resolve(folderDir, filename);
        if (!targetPath.startsWith(mediaRootDir + path.sep)) {
          return res.status(400).json({ error: 'Invalid upload target path.' });
        }
        fs.writeFileSync(targetPath, parsedPart.data);
        const key = `${spec.folder}/${filename}`;
        store.writeAuditLog({
          actorUid: ctx.uid,
          actorRole: ctx.role,
          action: 'MEDIA_UPLOADED',
          targetPath: `media/${key}`,
          branchId: ctx.branchId,
          details: `${spec.mime} (${parsedPart.data.byteLength} bytes)`,
        });
        return res.status(201).json({
          uploaded: true,
          key,
          url: `/api/media/${key}`,
          contentType: spec.mime,
          size: parsedPart.data.byteLength,
        });
      });
      req.on('error', () => {
        if (!res.headersSent) res.status(500).json({ error: 'Upload stream interrupted.' });
      });
      return;
    }

    const rawFileNameHeader = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : '';
    const requestedFolder = req.headers['x-media-folder'] ? String(req.headers['x-media-folder']).trim() : '';
    const spec = resolveMediaUploadSpec(contentTypeHeader, rawFileNameHeader, requestedFolder);
    if (!spec) {
      return res.status(400).json({
        error: 'Unsupported or unsafe media type. Allowed: MP4/WEBM/MOV (<=500MB), JPG/PNG/WEBP (<=5MB), PDF (<=25MB).',
      });
    }
    if (spec.folder === 'materials' && ctx.role === 'teacher' && !hasPermission(ctx, 'manage_materials')) {
      return res.status(403).json({ error: 'Your account lacks manage_materials permission.' });
    }
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > spec.maxBytes) {
      return res.status(413).json({ error: `File exceeds maximum allowed size (${Math.round(spec.maxBytes / (1024 * 1024))} MB).` });
    }

    const folderDir = path.resolve(mediaRootDir, spec.folder);
    fs.mkdirSync(folderDir, { recursive: true });
    const filename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${spec.ext}`;
    const targetPath = path.resolve(folderDir, filename);
    if (!targetPath.startsWith(mediaRootDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid media target path.' });
    }

    const ws = fs.createWriteStream(targetPath);
    let totalBytes = 0;
    let failed = false;
    let pdfHeaderChecked = spec.mime !== 'application/pdf';
    let pdfHeaderBuf = Buffer.alloc(0);

    const cleanupFile = () => {
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {
        // ignore cleanup error
      }
    };

    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      totalBytes += chunk.byteLength;
      if (totalBytes > spec.maxBytes) {
        failed = true;
        ws.destroy();
        cleanupFile();
        if (!res.headersSent) {
          res.status(413).json({ error: `File exceeds maximum allowed size (${Math.round(spec.maxBytes / (1024 * 1024))} MB).` });
        }
        req.destroy();
        return;
      }
      if (!pdfHeaderChecked) {
        pdfHeaderBuf = Buffer.concat([pdfHeaderBuf, chunk.subarray(0, Math.max(0, 16 - pdfHeaderBuf.length))]);
        if (pdfHeaderBuf.length >= 8) {
          pdfHeaderChecked = true;
          if (!hasValidPdfHeader(pdfHeaderBuf)) {
            failed = true;
            ws.destroy();
            cleanupFile();
            if (!res.headersSent) {
              res.status(400).json({
                error: 'Invalid PDF file content. Uploaded file does not start with a valid PDF header.',
              });
            }
            req.destroy();
            return;
          }
        }
      }
      ws.write(chunk);
    });

    req.on('end', () => {
      if (failed) return;
      if (totalBytes > 0 && !pdfHeaderChecked && !hasValidPdfHeader(pdfHeaderBuf)) {
        failed = true;
        ws.destroy();
        cleanupFile();
        if (!res.headersSent) {
          res.status(400).json({
            error: 'Invalid PDF file content. Uploaded file does not start with a valid PDF header.',
          });
        }
        return;
      }
      ws.end(() => {
        if (totalBytes === 0) {
          cleanupFile();
          return res.status(400).json({ error: 'Empty media file cannot be uploaded.' });
        }
        const key = `${spec.folder}/${filename}`;
        store.writeAuditLog({
          actorUid: ctx.uid,
          actorRole: ctx.role,
          action: 'MEDIA_UPLOADED',
          targetPath: `media/${key}`,
          branchId: ctx.branchId,
          details: `${spec.mime} (${totalBytes} bytes)`,
        });
        return res.status(201).json({
          uploaded: true,
          key,
          url: `/api/media/${key}`,
          contentType: spec.mime,
          size: totalBytes,
        });
      });
    });

    req.on('error', () => {
      failed = true;
      ws.destroy();
      cleanupFile();
      if (!res.headersSent) res.status(500).json({ error: 'Failed while writing uploaded media.' });
    });
  });

  app.get('/api/media/:folder/:filename', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const folder = String(req.params.folder || '');
    const filename = String(req.params.filename || '');
    if (!['videos', 'materials', 'thumbnails'].includes(folder) || !/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) {
      return res.status(400).json({ error: 'Invalid media key.' });
    }
    const isStaff = isAdminOrManagerRole(ctx.role) || ctx.role === 'teacher';
    const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
    if (folder === 'materials') {
      const owners = store.getStudyMaterialsByFileUrl(`/api/media/materials/${filename}`);
      if (!isStaff) {
        if (owners.length === 0) {
          return res.status(404).json({ error: 'Media asset not found.' });
        }
        const allowedIds = new Set(
          store
            .listStudyMaterials({ uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope })
            .map((m) => m.materialId)
        );
        if (!owners.some((o) => allowedIds.has(o.materialId))) {
          return res.status(404).json({ error: 'Media asset not found.' });
        }
      } else if (owners.length > 0 && !isGlobalAdmin) {
        const canViewAny = owners.some(
          (o) => o.branchId === 'all' || o.branchId === ctx.branchId || o.teacherUid === ctx.uid
        );
        if (!canViewAny) {
          return res.status(403).json({ error: 'You do not have access to this branch document.' });
        }
      }
    }
    const targetPath = path.resolve(mediaRootDir, folder, filename);
    if (!targetPath.startsWith(mediaRootDir + path.sep) || !fs.existsSync(targetPath)) {
      return res.status(404).json({ error: 'Media asset not found.' });
    }
    const stat = fs.statSync(targetPath);
    const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '';
    const contentType = MEDIA_EXT_TO_MIME[ext] || 'application/octet-stream';
    const parsedRange = parseHttpByteRange(req.headers.range, stat.size);

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', folder === 'materials' ? 'private, no-store' : 'private, max-age=3600');
    if (folder === 'materials') {
      const disposition = String(req.query.download || '') === '1' ? 'attachment' : 'inline';
      res.setHeader('Content-Disposition', `${disposition}; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
    }

    if (parsedRange.kind === 'invalid') {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      return res.status(416).json({ error: 'Requested range not satisfiable.' });
    }
    if (parsedRange.kind === 'range') {
      const { start, end } = parsedRange;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      res.setHeader('Content-Type', contentType);
      fs.createReadStream(targetPath, { start, end }).pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Type', contentType);
    fs.createReadStream(targetPath).pipe(res);
  });

  app.get('/api/materials/storage-status', requireStaffOrAdmin, (_req, res) => {
    return res.json({
      backend: 'local_disk',
      configured: true,
      maxPdfBytes: MAX_PDF_UPLOAD_BYTES,
      maxThumbnailBytes: MAX_THUMBNAIL_UPLOAD_BYTES,
      message: 'Local server document vault is configured (no paid external storage required).',
    });
  });

  app.get('/api/materials', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const rawStatus = req.query.publishStatus ? String(req.query.publishStatus) : undefined;
    const publishStatus = rawStatus === 'published' || rawStatus === 'draft' ? rawStatus : undefined;
    const includeArchived = String(req.query.includeArchived || '') === 'true';
    const archivedOnly = String(req.query.archivedOnly || '') === 'true';
    const materials = store.listStudyMaterials(
      { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
      {
        classLevel: req.query.classLevel ? String(req.query.classLevel) : undefined,
        board: req.query.board ? String(req.query.board) : undefined,
        subject: req.query.subject ? String(req.query.subject) : undefined,
        chapter: req.query.chapter ? String(req.query.chapter) : undefined,
        topic: req.query.topic ? String(req.query.topic) : undefined,
        materialType: req.query.materialType ? String(req.query.materialType) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        publishStatus,
        includeArchived,
        archivedOnly,
      }
    );
    return res.json({ materials });
  });

  app.get('/api/materials/:materialId/download', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const materialId = String(req.params.materialId || '').trim();
    const isStaff = isAdminOrManagerRole(ctx.role) || ctx.role === 'teacher';
    const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
    const userCtx = { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope };
    let material = null;
    if (!isStaff) {
      material = store.listStudyMaterials(userCtx).find((m) => m.materialId === materialId) || null;
      if (!material) return res.status(404).json({ error: 'Study material not found.' });
    } else {
      material = store.getStudyMaterialById(materialId);
      if (!material) return res.status(404).json({ error: 'Study material not found.' });
      if (
        !isGlobalAdmin &&
        material.branchId !== 'all' &&
        material.branchId !== ctx.branchId &&
        material.teacherUid !== ctx.uid
      ) {
        return res.status(403).json({ error: 'You do not have access to this branch document.' });
      }
    }

    const inlineParam = String(req.query.inline || '').toLowerCase();
    const inline = inlineParam === '1' || inlineParam === 'true';
    const disposition = inline ? 'inline' : 'attachment';
    const downloadName = sanitizeDownloadFilename(material.title, material.mimeType, material.materialType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    const mediaRef = extractMediaKeyFromMaterialUrl(material.fileUrl);
    if (mediaRef) {
      const targetPath = path.resolve(mediaRootDir, mediaRef.folder, mediaRef.filename);
      if (!targetPath.startsWith(mediaRootDir + path.sep) || !fs.existsSync(targetPath)) {
        return res.status(404).json({ error: 'Stored document file not found.' });
      }
      const stat = fs.statSync(targetPath);
      const ext = mediaRef.filename.includes('.') ? mediaRef.filename.split('.').pop()!.toLowerCase() : '';
      const contentType = MEDIA_EXT_TO_MIME[ext] || material.mimeType || 'application/octet-stream';
      res.status(200);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `${disposition}; filename="${downloadName}"`);
      fs.createReadStream(targetPath).pipe(res);
      return;
    }

    if (material.fileDataUrl && isSafeMaterialDataUrl(material.fileDataUrl)) {
      const match = material.fileDataUrl.match(/^data:([^;]+);base64,(.+)$/is);
      if (match) {
        const mime = match[1].toLowerCase();
        const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
        res.status(200);
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', String(buf.byteLength));
        res.setHeader('Content-Disposition', `${disposition}; filename="${downloadName}"`);
        res.end(buf);
        return;
      }
    }

    if (material.fileUrl && isSafeMaterialUrl(material.fileUrl)) {
      if (material.fileUrl.startsWith('/assets/') || material.fileUrl.startsWith('/uploads/')) {
        return res.redirect(302, material.fileUrl);
      }
      if (/^https?:\/\//i.test(material.fileUrl)) {
        return res.redirect(302, material.fileUrl);
      }
    }

    return res.status(404).json({ error: 'No downloadable file is attached to this note.' });
  });

  app.get('/api/materials/:materialId', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const materialId = String(req.params.materialId || '').trim();
    const isStaff = isAdminOrManagerRole(ctx.role) || ctx.role === 'teacher';
    const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
    if (!isStaff) {
      const authorized = store
        .listStudyMaterials({ uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope })
        .find((m) => m.materialId === materialId);
      if (!authorized) return res.status(404).json({ error: 'Study material not found.' });
      return res.json({ material: authorized });
    }
    const existing = store.getStudyMaterialById(materialId);
    if (!existing) return res.status(404).json({ error: 'Study material not found.' });
    if (
      !isGlobalAdmin &&
      existing.branchId !== 'all' &&
      existing.branchId !== ctx.branchId &&
      existing.teacherUid !== ctx.uid
    ) {
      return res.status(403).json({ error: 'You do not have access to this branch document.' });
    }
    return res.json({ material: existing });
  });

  app.post('/api/materials', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = (req.body || {}) as Record<string, unknown>;
    const title = String(body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Material title is required.' });
    const fileUrl = String(body.fileUrl || '').trim();
    const thumbnailUrl = String(body.thumbnailUrl || '').trim();
    if (fileUrl && !isSafeMaterialUrl(fileUrl)) {
      return res.status(400).json({ error: 'Invalid file URL.' });
    }
    if (thumbnailUrl && !isSafeThumbnailUrl(thumbnailUrl)) {
      return res.status(400).json({ error: 'Invalid thumbnail URL.' });
    }
    const rawDataUrl = body.fileDataUrl ? String(body.fileDataUrl).trim() : '';
    if (rawDataUrl) {
      if (!isSafeMaterialDataUrl(rawDataUrl)) {
        return res.status(400).json({ error: 'Invalid or oversized embedded document payload.' });
      }
      if (/^data:application\/pdf;base64,/i.test(rawDataUrl) && !isValidPdfDataUrl(rawDataUrl)) {
        return res.status(400).json({ error: 'Invalid PDF file content. Embedded PDF header is invalid.' });
      }
    }
    const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
    const requestedBranchRaw =
      body.branchId !== undefined && String(body.branchId).trim() ? String(body.branchId).trim() : '';
    let targetBranch: ServerBranchId | 'all';
    if (isGlobalAdmin) {
      targetBranch = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
    } else if (!requestedBranchRaw) {
      targetBranch = ctx.branchId;
    } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== ctx.branchId) {
      return res.status(403).json({ error: 'You can only publish study materials for your assigned branch.' });
    } else {
      targetBranch = ctx.branchId;
    }
    const material = store.createStudyMaterial(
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
      ctx.uid,
      body.teacherName ? String(body.teacherName).trim() || ctx.displayName : ctx.displayName
    );
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'STUDY_MATERIAL_CREATED',
      targetPath: `studyMaterials/${material.materialId}`,
      branchId: material.branchId === 'all' ? ctx.branchId : material.branchId,
      details: `${material.title} (${material.materialType}, ${material.publishStatus})`,
    });
    return res.status(201).json({ created: true, material });
  });

  app.patch('/api/materials/:materialId', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const materialId = String(req.params.materialId || '').trim();
    const existing = store.getStudyMaterialById(materialId);
    if (!existing) return res.status(404).json({ error: 'Study material not found.' });
    if (!canActorManageMaterial(ctx, existing)) {
      return res.status(403).json({ error: 'You do not have permission to edit this study material.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    if (body.fileUrl !== undefined && String(body.fileUrl).trim() && !isSafeMaterialUrl(String(body.fileUrl))) {
      return res.status(400).json({ error: 'Invalid file URL.' });
    }
    if (
      body.thumbnailUrl !== undefined &&
      String(body.thumbnailUrl).trim() &&
      !isSafeThumbnailUrl(String(body.thumbnailUrl))
    ) {
      return res.status(400).json({ error: 'Invalid thumbnail URL.' });
    }
    if (body.fileDataUrl !== undefined && body.fileDataUrl !== null && String(body.fileDataUrl).trim()) {
      const nextRaw = String(body.fileDataUrl).trim();
      if (!isSafeMaterialDataUrl(nextRaw)) {
        return res.status(400).json({ error: 'Invalid or oversized embedded document payload.' });
      }
      if (/^data:application\/pdf;base64,/i.test(nextRaw) && !isValidPdfDataUrl(nextRaw)) {
        return res.status(400).json({ error: 'Invalid PDF file content. Embedded PDF header is invalid.' });
      }
    }
    const patch: Parameters<EriServerStore['updateStudyMaterial']>[1] = {};
    if (body.title !== undefined) {
      const nextTitle = String(body.title).trim();
      if (!nextTitle) return res.status(400).json({ error: 'Material title cannot be empty.' });
      patch.title = nextTitle;
    }
    if (body.branchId !== undefined) {
      const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
      const requestedBranchRaw = String(body.branchId).trim();
      if (isGlobalAdmin) {
        patch.branchId = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
      } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== ctx.branchId) {
        return res.status(403).json({ error: 'You cannot move a study material outside your assigned branch.' });
      } else {
        patch.branchId = ctx.branchId;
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
    const material = store.updateStudyMaterial(materialId, patch);
    if (!material) return res.status(404).json({ error: 'Study material not found.' });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'STUDY_MATERIAL_UPDATED',
      targetPath: `studyMaterials/${material.materialId}`,
      branchId: material.branchId === 'all' ? ctx.branchId : material.branchId,
      details: `${material.title} (${material.publishStatus}, ${material.accessMode})`,
    });
    return res.json({ updated: true, material });
  });

  app.post('/api/materials/:materialId/restore', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const materialId = String(req.params.materialId || '').trim();
    const existing = store.getStudyMaterialById(materialId);
    if (!existing) return res.status(404).json({ error: 'Study material not found.' });
    if (!canActorManageMaterial(ctx, existing)) {
      return res.status(403).json({ error: 'You do not have permission to restore this study material.' });
    }
    if (!existing.archived) {
      return res.status(409).json({ error: 'Study material is not archived.' });
    }
    const restored = store.restoreStudyMaterial(materialId);
    if (!restored) return res.status(409).json({ error: 'Unable to restore study material.' });
    const material = store.getStudyMaterialById(materialId);
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'STUDY_MATERIAL_RESTORED',
      targetPath: `studyMaterials/${materialId}`,
      branchId: existing.branchId === 'all' ? ctx.branchId : existing.branchId,
      details: existing.title,
    });
    return res.json({ restored: true, material });
  });

  app.delete('/api/materials/:materialId', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const materialId = String(req.params.materialId || '').trim();
    const permanent = String(req.query.permanent || '') === 'true';
    const existing = store.getStudyMaterialById(materialId);
    if (!existing) return res.status(404).json({ error: 'Study material not found.' });

    if (permanent) {
      const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
      if (!isGlobalAdmin) {
        return res.status(403).json({ error: 'Only Super Admin or global Admin can permanently delete study materials.' });
      }
      const removed = store.permanentlyDeleteStudyMaterial(materialId);
      if (!removed.deleted) return res.status(404).json({ error: 'Study material not found.' });
      for (const candidateUrl of [removed.fileUrl, removed.thumbnailUrl]) {
        const ref = extractMediaKeyFromMaterialUrl(candidateUrl);
        if (ref && store.countMaterialsReferencingMediaUrl(candidateUrl) === 0) {
          const filePath = path.resolve(mediaRootDir, ref.folder, ref.filename);
          if (filePath.startsWith(mediaRootDir + path.sep) && fs.existsSync(filePath)) {
            try {
              fs.unlinkSync(filePath);
            } catch {
              // ignore cleanup error after DB removal
            }
          }
        }
      }
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'STUDY_MATERIAL_DELETED',
        targetPath: `studyMaterials/${materialId}`,
        branchId: existing.branchId === 'all' ? ctx.branchId : existing.branchId,
        details: `Permanent delete: ${existing.title}`,
      });
      return res.json({ deleted: true, permanent: true });
    }

    if (!canActorManageMaterial(ctx, existing)) {
      return res.status(403).json({ error: 'You do not have permission to archive this study material.' });
    }
    const deleted = store.deleteStudyMaterial(materialId);
    if (!deleted) return res.status(404).json({ error: 'Study material not found.' });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'STUDY_MATERIAL_ARCHIVED',
      targetPath: `studyMaterials/${materialId}`,
      branchId: existing.branchId === 'all' ? ctx.branchId : existing.branchId,
      details: existing.title,
    });
    return res.json({ deleted: true, archived: true });
  });

  app.get('/api/videos', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const rawStatus = req.query.publishStatus ? String(req.query.publishStatus) : undefined;
    const publishStatus = rawStatus === 'published' || rawStatus === 'draft' ? rawStatus : undefined;
    const includeArchived = String(req.query.includeArchived || '') === 'true';
    const archivedOnly = String(req.query.archivedOnly || '') === 'true';
    const videos = store.listVideoLectures(
      { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
      {
        classLevel: req.query.classLevel ? String(req.query.classLevel) : undefined,
        subject: req.query.subject ? String(req.query.subject) : undefined,
        chapter: req.query.chapter ? String(req.query.chapter) : undefined,
        topic: req.query.topic ? String(req.query.topic) : undefined,
        board: req.query.board ? String(req.query.board) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        publishStatus,
        includeArchived,
        archivedOnly,
      }
    );
    return res.json({ videos });
  });

  app.post('/api/videos/progress', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = (req.body || {}) as { videoId?: string; progressPct?: number; bookmarked?: boolean; notes?: string };
    const videoId = String(body.videoId || '').trim();
    if (!videoId) return res.status(400).json({ error: 'videoId is required.' });
    const existing = store.getVideoLectureById(videoId);
    const isStaff = isAdminOrManagerRole(ctx.role) || ctx.role === 'teacher';
    if (!existing || existing.archived || (!isStaff && existing.publishStatus !== 'published')) {
      return res.status(404).json({ error: 'Video lecture not found.' });
    }
    const progress = store.upsertVideoProgress(ctx.uid, videoId, {
      progressPct: body.progressPct,
      bookmarked: body.bookmarked,
      notes: body.notes,
    });
    return res.json({ saved: true, progress });
  });

  app.get('/api/videos/:videoId', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const videoId = String(req.params.videoId || '').trim();
    if (!videoId) return res.status(400).json({ error: 'videoId is required.' });
    const isStaff = isAdminOrManagerRole(ctx.role) || ctx.role === 'teacher';
    const userCtx = { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope };
    if (!isStaff) {
      const authorized = store.listVideoLectures(userCtx).find((v) => v.videoId === videoId);
      if (!authorized) return res.status(404).json({ error: 'Video lecture not found.' });
      return res.json({ video: authorized });
    }
    const existing = store.getVideoLectureById(videoId, ctx.uid);
    if (!existing) return res.status(404).json({ error: 'Video lecture not found.' });
    const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
    if (
      !isGlobalAdmin &&
      existing.branchId !== 'all' &&
      existing.branchId !== ctx.branchId &&
      existing.teacherUid !== ctx.uid
    ) {
      return res.status(403).json({ error: 'You do not have access to this branch video lecture.' });
    }
    return res.json({ video: existing });
  });

  app.post('/api/videos', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = (req.body || {}) as Record<string, unknown>;
    const title = String(body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Video lecture title is required.' });
    const videoUrl = String(body.videoUrl || '').trim();
    const thumbnailUrl = String(body.thumbnailUrl || '').trim();
    if (videoUrl && !isSafeVideoUrl(videoUrl)) {
      return res.status(400).json({ error: 'Invalid video URL. Use an uploaded /api/media/ file or safe HTTPS/HTTP URL.' });
    }
    if (thumbnailUrl && !isSafePublicUrlOrAssetPath(thumbnailUrl)) {
      return res.status(400).json({ error: 'Invalid thumbnail URL.' });
    }
    const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
    const requestedBranchRaw = body.branchId !== undefined && String(body.branchId).trim() ? String(body.branchId).trim() : '';
    let targetBranch: ServerBranchId | 'all';
    if (isGlobalAdmin) {
      targetBranch = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
    } else if (!requestedBranchRaw) {
      targetBranch = ctx.branchId;
    } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== ctx.branchId) {
      return res.status(403).json({ error: 'You can only publish video lectures for your assigned branch.' });
    } else {
      targetBranch = ctx.branchId;
    }
    const video = store.createVideoLecture(
      {
        title,
        branchId: targetBranch,
        classLevel: String(body.classLevel || 'Class 12'),
        board: String(body.board || 'All'),
        batchId: String(body.batchId || 'all'),
        subject: String(body.subject || 'Biology'),
        chapter: String(body.chapter || ''),
        topic: String(body.topic || ''),
        teacherName: body.teacherName ? String(body.teacherName) : ctx.displayName,
        duration: String(body.duration || '25:00'),
        videoUrl,
        thumbnailUrl: thumbnailUrl || undefined,
        objectives: Array.isArray(body.objectives) ? body.objectives.map(String) : [],
        notesSummary: String(body.notesSummary || ''),
        publishStatus: body.publishStatus === 'draft' ? 'draft' : 'published',
        accessMode: body.accessMode === 'free' || body.accessMode === 'paid' ? body.accessMode : 'enrolled',
      },
      ctx.uid,
      ctx.displayName
    );
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'VIDEO_LECTURE_CREATED',
      targetPath: `videoLectures/${video.videoId}`,
      branchId: video.branchId === 'all' ? ctx.branchId : video.branchId,
      details: `${video.title} (${video.publishStatus}, ${video.accessMode})`,
    });
    return res.status(201).json({ created: true, video });
  });

  app.patch('/api/videos/:videoId', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const videoId = String(req.params.videoId || '').trim();
    const existing = store.getVideoLectureById(videoId, ctx.uid);
    if (!existing) return res.status(404).json({ error: 'Video lecture not found.' });
    if (!canActorManageVideo(ctx, existing)) {
      return res.status(403).json({ error: 'You do not have permission to edit this video lecture.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    if (body.videoUrl !== undefined && String(body.videoUrl).trim() && !isSafeVideoUrl(String(body.videoUrl))) {
      return res.status(400).json({ error: 'Invalid video URL. Use an uploaded /api/media/ file or safe HTTPS/HTTP URL.' });
    }
    if (body.thumbnailUrl !== undefined && String(body.thumbnailUrl).trim() && !isSafePublicUrlOrAssetPath(String(body.thumbnailUrl))) {
      return res.status(400).json({ error: 'Invalid thumbnail URL.' });
    }
    const patch: Parameters<EriServerStore['updateVideoLecture']>[1] = {};
    if (body.title !== undefined) {
      const nextTitle = String(body.title).trim();
      if (!nextTitle) return res.status(400).json({ error: 'Video lecture title cannot be empty.' });
      patch.title = nextTitle;
    }
    if (body.branchId !== undefined) {
      const isGlobalAdmin = ctx.role === 'super_admin' || (ctx.role === 'admin' && ctx.branchScope === 'all');
      const requestedBranchRaw = String(body.branchId).trim();
      if (isGlobalAdmin) {
        patch.branchId = !requestedBranchRaw || requestedBranchRaw === 'all' ? 'all' : toSafeBranch(requestedBranchRaw);
      } else if (requestedBranchRaw === 'all' || toSafeBranch(requestedBranchRaw) !== ctx.branchId) {
        return res.status(403).json({ error: 'You cannot move a video lecture outside your assigned branch.' });
      } else {
        patch.branchId = ctx.branchId;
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
    const video = store.updateVideoLecture(videoId, patch);
    if (!video) return res.status(404).json({ error: 'Video lecture not found.' });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'VIDEO_LECTURE_UPDATED',
      targetPath: `videoLectures/${video.videoId}`,
      branchId: video.branchId === 'all' ? ctx.branchId : video.branchId,
      details: `${video.title} (${video.publishStatus}, ${video.accessMode})`,
    });
    return res.json({ updated: true, video });
  });

  app.delete('/api/videos/:videoId', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const videoId = String(req.params.videoId || '').trim();
    const existing = store.getVideoLectureById(videoId, ctx.uid);
    if (!existing) return res.status(404).json({ error: 'Video lecture not found.' });
    if (!canActorManageVideo(ctx, existing)) {
      return res.status(403).json({ error: 'You do not have permission to archive this video lecture.' });
    }
    const deleted = store.deleteVideoLecture(videoId);
    if (!deleted) return res.status(404).json({ error: 'Video lecture not found.' });
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'VIDEO_LECTURE_ARCHIVED',
      targetPath: `videoLectures/${videoId}`,
      branchId: existing.branchId === 'all' ? ctx.branchId : existing.branchId,
      details: existing.title,
    });
    return res.json({ deleted: true, archived: true });
  });

  app.post('/api/videos/:videoId/restore', requireStaffWithPermission('manage_materials'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const videoId = String(req.params.videoId || '').trim();
    const existing = store.getVideoLectureById(videoId, ctx.uid);
    if (!existing) return res.status(404).json({ error: 'Video lecture not found.' });
    if (!canActorManageVideo(ctx, existing)) {
      return res.status(403).json({ error: 'You do not have permission to restore this video lecture.' });
    }
    if (!existing.archived) {
      return res.status(409).json({ error: 'Video lecture is not archived.' });
    }
    const restored = store.restoreVideoLecture(videoId);
    if (!restored) return res.status(409).json({ error: 'Unable to restore video lecture.' });
    const video = store.getVideoLectureById(videoId, ctx.uid);
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'VIDEO_LECTURE_RESTORED',
      targetPath: `videoLectures/${videoId}`,
      branchId: existing.branchId === 'all' ? ctx.branchId : existing.branchId,
      details: existing.title,
    });
    return res.json({ restored: true, video });
  });

  app.get('/api/assignments', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const assignments = store.listAssignments(
      { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
      {
        subject: req.query.subject ? String(req.query.subject) : undefined,
        batchId: req.query.batchId ? String(req.query.batchId) : undefined,
      }
    );
    return res.json({ assignments });
  });

  app.post('/api/assignments', requireStaffWithPermission('manage_assignments'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as Record<string, unknown>;
    const title = String(body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Assignment title is required.' });
    const attachmentUrl = String(body.attachmentUrl || '').trim();
    if (attachmentUrl && !isSafePublicUrlOrAssetPath(attachmentUrl)) {
      return res.status(400).json({ error: 'Invalid attachment URL.' });
    }
    const requestedBranch = body.branchId ? String(body.branchId) : 'all';
    const assignment = store.createAssignment(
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
      ctx.uid,
      ctx.displayName
    );
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'ASSIGNMENT_CREATED',
      targetPath: `assignments/${assignment.assignmentId}`,
      branchId: ctx.branchId,
      details: assignment.title,
    });
    return res.status(201).json({ created: true, assignment });
  });

  app.delete('/api/assignments/:assignmentId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const deleted = store.deleteAssignment(req.params.assignmentId);
    if (!deleted) return res.status(404).json({ error: 'Assignment not found.' });
    return res.json({ deleted: true });
  });

  app.get('/api/assignments/:assignmentId/submissions', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const submissions = store.listAssignmentSubmissions(req.params.assignmentId, {
      uid: ctx.uid,
      role: ctx.role,
    });
    return res.json({ submissions });
  });

  app.post('/api/assignments/:assignmentId/submit', requireAuth, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
        submissionText?: string;
        attachmentUrl?: string;
        attachmentDataUrl?: string | null;
      };
      const submissionText = String(body.submissionText || '').trim();
      const attachmentUrl = String(body.attachmentUrl || '').trim();
      if (attachmentUrl && !isSafePublicUrlOrAssetPath(attachmentUrl)) {
        return res.status(400).json({ error: 'Invalid attachment URL.' });
      }
      if (!submissionText && !attachmentUrl && !body.attachmentDataUrl) {
        return res.status(400).json({ error: 'Provide submission answer text or an attachment.' });
      }
      const submission = store.submitAssignment(
        req.params.assignmentId,
        { uid: ctx.uid, studentId: ctx.studentId ?? null, displayName: ctx.displayName },
        {
          submissionText,
          attachmentUrl,
          attachmentDataUrl: body.attachmentDataUrl || null,
        }
      );
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'ASSIGNMENT_SUBMITTED',
        targetPath: `assignments/${req.params.assignmentId}/submissions/${submission.submissionId}`,
        branchId: ctx.branchId,
      });
      return res.status(201).json({ submitted: true, submission });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to submit assignment.' });
    }
  });

  app.post('/api/assignments/submissions/:submissionId/grade', requireStaffWithPermission('manage_assignments'), (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as { marksAwarded?: number; teacherFeedback?: string };
      if (body.marksAwarded === undefined || !Number.isFinite(Number(body.marksAwarded)) || Number(body.marksAwarded) < 0) {
        return res.status(400).json({ error: 'Provide valid non-negative marksAwarded.' });
      }
      const submission = store.gradeAssignmentSubmission(
        req.params.submissionId,
        { uid: ctx.uid },
        {
          marksAwarded: Number(body.marksAwarded),
          teacherFeedback: body.teacherFeedback ? String(body.teacherFeedback) : '',
        }
      );
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'ASSIGNMENT_GRADED',
        targetPath: `assignmentSubmissions/${submission.submissionId}`,
        branchId: ctx.branchId,
        details: `Awarded ${submission.marksAwarded}`,
      });
      return res.json({ graded: true, submission });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to grade submission.' });
    }
  });

  // =========================================================================
  // PHASE 6: 56 VIRTUAL SCIENCE & MATHEMATICS LAB SIMULATIONS
  // =========================================================================

  app.get('/api/simulations', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const result = store.listSimulations(
      { role: ctx.role, uid: ctx.uid },
      {
        subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
        classRange: typeof req.query.classRange === 'string' ? req.query.classRange : undefined,
        board: typeof req.query.board === 'string' ? req.query.board : undefined,
        mode: typeof req.query.mode === 'string' ? req.query.mode : undefined,
        difficulty: typeof req.query.difficulty === 'string' ? req.query.difficulty : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      }
    );
    return res.json(result);
  });

  app.post('/api/simulations', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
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
      };
      const title = String(body.title || '').trim();
      if (!title) {
        return res.status(400).json({ error: 'Simulation title is required.' });
      }
      const subject = body.subject || 'Physics';
      if (!['Physics', 'Chemistry', 'Biology', 'Mathematics'].includes(subject)) {
        return res.status(400).json({ error: 'Invalid simulation subject.' });
      }
      const simulation = store.createSimulation({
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
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'SIMULATION_CREATED',
        targetPath: `simulations/${simulation.simulationId}`,
        branchId: ctx.branchId,
        details: simulation.title,
      });
      return res.status(201).json({ created: true, simulation });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to register simulation.' });
    }
  });

  app.get('/api/simulations/observations', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const simulationId = typeof req.query.simulationId === 'string' ? req.query.simulationId : undefined;
    const observations = store.listSimulationObservations({ uid: ctx.uid, role: ctx.role }, simulationId);
    return res.json({ observations });
  });

  app.post('/api/simulations/observations', requireAuth, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
        simulationId?: string;
        simId?: string;
        observationText?: string;
        parameters?: Record<string, number | string>;
      };
      const simulationId = String(body.simulationId || body.simId || '').trim();
      const observationText = String(body.observationText || '').trim();
      if (!simulationId || !observationText) {
        return res.status(400).json({ error: 'simulationId and observationText are required.' });
      }
      const observation = store.saveSimulationObservation(
        simulationId,
        { uid: ctx.uid, displayName: ctx.displayName },
        { observationText, parameters: body.parameters }
      );
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'SIMULATION_OBSERVATION_SAVED',
        targetPath: `simulations/${observation.simulationId}/observations/${observation.obsId}`,
        branchId: ctx.branchId,
      });
      return res.status(201).json({ created: true, observation });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to save lab observation.' });
    }
  });

  app.get('/api/simulations/:simulationId', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const simulation = store.getSimulationById(req.params.simulationId);
    if (!simulation) {
      return res.status(404).json({ error: 'Simulation not found.' });
    }
    const isStaff = isAdminOrManagerRole(ctx.role) || ctx.role === 'teacher';
    if (!isStaff && (!simulation.enabled || !simulation.published)) {
      return res.status(403).json({ error: 'This simulation is currently disabled or unpublished.' });
    }
    const observations = store.listSimulationObservations({ uid: ctx.uid, role: ctx.role }, simulation.simulationId);
    return res.json({ simulation, observations });
  });

  app.patch('/api/simulations/:simulationId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as Partial<{
      enabled: boolean;
      published: boolean;
      archived: boolean;
      title: string;
      description: string;
      formula: string;
    }>;
    const simulation = store.updateSimulation(req.params.simulationId, body);
    if (!simulation) {
      return res.status(404).json({ error: 'Simulation not found.' });
    }
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'SIMULATION_UPDATED',
      targetPath: `simulations/${simulation.simulationId}`,
      branchId: ctx.branchId,
      details: `enabled=${simulation.enabled}, published=${simulation.published}`,
    });
    return res.json({ updated: true, simulation });
  });

  // =========================================================================
  // PHASE 7: ANNOUNCEMENTS SCHEDULER, IN-APP NOTIFICATIONS & HOMEPAGE CMS
  // =========================================================================

  app.get('/api/announcements', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const includeScheduled = req.query.includeScheduled === '1';
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : undefined;
    const announcements = store.listAnnouncementsV2(
      { uid: ctx.uid, role: ctx.role, branchId: ctx.branchId },
      { includeScheduled, category, branchId }
    );
    return res.json({ announcements });
  });

  app.post('/api/announcements', requireStaffWithPermission('publish_announcements'), async (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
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
      };
      const effectiveBranch =
        ctx.role === 'branch_manager' && ctx.branchScope !== 'all'
          ? ctx.branchId
          : body.branchId || 'all';
      const result = store.createAnnouncementV2(
        { uid: ctx.uid, displayName: ctx.displayName },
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
        const emailRes = await sendResendEmail({
          to: result.recipientEmails.slice(0, 50),
          subject: `[ERI] ${result.announcement.title}`,
          text: `${result.announcement.body}\n\nCategory: ${result.announcement.category}\nBranch: ${result.announcement.branchId}`,
        });
        emailDeliveryStatus = emailRes.status;
      }

      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'ANNOUNCEMENT_V2_CREATED',
        targetPath: `announcements_v2/${result.announcement.announcementId}`,
        branchId: effectiveBranch,
        details: `${result.announcement.title} (notified=${result.notifiedCount})`,
      });
      return res.status(201).json({
        created: true,
        announcement: result.announcement,
        notifiedCount: result.notifiedCount,
        whatsappShareText: result.whatsappShareText,
        emailDeliveryStatus,
      });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to create announcement.' });
    }
  });

  app.patch('/api/announcements/:announcementId', requireStaffWithPermission('publish_announcements'), (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as Partial<{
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
    }>;
    const announcement = store.updateAnnouncementV2(req.params.announcementId, body);
    if (!announcement) {
      return res.status(404).json({ error: 'Announcement not found.' });
    }
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'ANNOUNCEMENT_V2_UPDATED',
      targetPath: `announcements_v2/${announcement.announcementId}`,
      branchId: ctx.branchId,
      details: announcement.title,
    });
    return res.json({ updated: true, announcement });
  });

  app.delete('/api/announcements/:announcementId', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const deleted = store.deleteAnnouncementV2(req.params.announcementId);
    if (!deleted) {
      return res.status(404).json({ error: 'Announcement not found.' });
    }
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'ANNOUNCEMENT_V2_ARCHIVED',
      targetPath: `announcements_v2/${req.params.announcementId}`,
      branchId: ctx.branchId,
    });
    return res.json({ deleted: true });
  });

  app.get('/api/in-app-notifications', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const unreadOnly = req.query.unreadOnly === '1';
    return res.json(store.listInAppNotifications(ctx.uid, unreadOnly));
  });

  app.post('/api/in-app-notifications/read', requireAuth, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as { notifIds?: string[] | 'all' };
    return res.json(store.markInAppNotificationsRead(ctx.uid, body?.notifIds));
  });

  app.get('/api/cms/items', async (req: AuthedRequest, res) => {
    const sectionType = typeof req.query.sectionType === 'string' ? req.query.sectionType : undefined;
    let includeDrafts = false;
    if (req.query.includeDrafts === '1') {
      const resolved = await resolveRequestAuth(req);
      if (resolved.ok && resolved.ctx && isAdminOrManagerRole(resolved.ctx.role)) {
        includeDrafts = true;
      }
    }
    return res.json({ items: store.listSiteCmsItems(sectionType, includeDrafts) });
  });

  app.post('/api/cms/items', requireAdminOrManager, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as {
        sectionType?: 'testimonial' | 'event' | 'gallery' | 'faq' | 'important_link';
        title?: string;
        subtitle?: string;
        body?: string;
        meta?: Record<string, string | number | boolean>;
        imageUrl?: string;
        linkUrl?: string;
        published?: boolean;
        sortOrder?: number;
      };
      if (!body.sectionType) {
        return res.status(400).json({ error: 'sectionType is required.' });
      }
      const item = store.createSiteCmsItem({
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
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'CMS_ITEM_CREATED',
        targetPath: `site_cms_items/${item.itemId}`,
        branchId: ctx.branchId,
        details: `${item.sectionType}: ${item.title}`,
      });
      return res.status(201).json({ created: true, item });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to create CMS item.' });
    }
  });

  app.patch('/api/cms/items/:itemId', requireAdminOrManager, (req: AuthedRequest, res) => {
    try {
      const ctx = req.authCtx!;
      const body = req.body as Partial<{
        title: string;
        subtitle: string;
        body: string;
        imageUrl: string;
        linkUrl: string;
        published: boolean;
        sortOrder: number;
        meta: Record<string, string | number | boolean>;
      }>;
      const item = store.updateSiteCmsItem(req.params.itemId, body);
      if (!item) {
        return res.status(404).json({ error: 'CMS item not found.' });
      }
      store.writeAuditLog({
        actorUid: ctx.uid,
        actorRole: ctx.role,
        action: 'CMS_ITEM_UPDATED',
        targetPath: `site_cms_items/${item.itemId}`,
        branchId: ctx.branchId,
        details: item.title,
      });
      return res.json({ updated: true, item });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to update CMS item.' });
    }
  });

  app.delete('/api/cms/items/:itemId', requireAdminOrManager, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const deleted = store.deleteSiteCmsItem(req.params.itemId);
    if (!deleted) {
      return res.status(404).json({ error: 'CMS item not found.' });
    }
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'CMS_ITEM_DELETED',
      targetPath: `site_cms_items/${req.params.itemId}`,
      branchId: ctx.branchId,
    });
    return res.json({ deleted: true });
  });

  app.get('/api/site/visibility', (_req, res) => {
    return res.json({ sections: store.listSiteSectionVisibility() });
  });

  app.put('/api/site/visibility', requireAdminOrManager, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    const body = req.body as {
      sections?: Array<{ sectionKey: string; visible: boolean; sortOrder?: number; label?: string }>;
    };
    if (!Array.isArray(body?.sections) || body.sections.length === 0) {
      return res.status(400).json({ error: 'sections array is required.' });
    }
    const sections = store.updateSiteSectionVisibility(body.sections);
    store.writeAuditLog({
      actorUid: ctx.uid,
      actorRole: ctx.role,
      action: 'SITE_VISIBILITY_UPDATED',
      targetPath: 'site_section_visibility',
      branchId: ctx.branchId,
      details: `${sections.length} section states saved`,
    });
    return res.json({ updated: true, sections });
  });

  // =========================================================================
  // PHASE 8: DATE-FILTERED ANALYTICS & CSV EXPORTS (ROLE-SCOPED)
  // =========================================================================

  app.get('/api/analytics/overview', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const ctx = req.authCtx!;
    try {
      const from = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
      const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
      const branchId = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : undefined;
      const overview = store.getAnalyticsOverview(
        { role: ctx.role, branchId: ctx.branchId, branchScope: ctx.branchScope },
        { from, to, branchId }
      );
      return res.json(overview);
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode || 400;
      return res.status(sc).json({ error: err instanceof Error ? err.message : 'Unable to load analytics overview.' });
    }
  });

  return app;
}

async function startServer() {
  const app = createServerApp();
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`ERI Full-Stack Server listening on http://0.0.0.0:${port}`);
  });
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isEntrypoint) {
  startServer().catch((err) => {
    console.error('Failed starting server:', err);
    process.exit(1);
  });
}
