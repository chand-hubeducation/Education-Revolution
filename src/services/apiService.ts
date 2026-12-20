import { auth } from './firebase';
import {
  AdminAnalyticsPayload,
  AdminNotificationCounts,
  AdminNotificationItem,
  AdmissionApplicationItem,
  AdmissionStatus,
  AnalyticsOverviewPayload,
  AnnouncementV2Record,
  AssignmentSubmissionRecord,
  AssignmentV2Record,
  AttendanceRecordItem,
  AttendanceReportPayload,
  AuditLogItem,
  AuthCapabilities,
  BatchRecordItem,
  BranchId,
  CbtExamRecord,
  CbtQuestionType,
  CmsSectionType,
  EnquiryRecordItem,
  ExamAttemptRecord,
  ExamStartResponse,
  FeatureFlagItem,
  FeatureVisibilityRules,
  FeeLedgerEntry,
  FeeLedgerSummary,
  FeePlanRecord,
  FeeReceiptRecord,
  FeeReportPayload,
  FeeTransactionRecord,
  InAppNotificationRecord,
  IntegrationHealthReport,
  IntegrationStatus,
  LiveClassAttendanceRecord,
  LiveClassMessageRecord,
  LiveClassSessionRecord,
  LiveKitTokenResponse,
  LiveWhiteboardState,
  ActiveSessionItem,
  LoginHistoryItem,
  ModuleFeatureKey,
  PasswordResetRequestItem,
  PracticeCheckResponse,
  PublicSiteData,
  QuestionBankItem,
  QuestionBankV2Item,
  SampleTestSubmitResponse,
  SimulationCatalogItem,
  SimulationCatalogStats,
  SimulationObservationRecord,
  SiteAnnouncementItem,
  SiteBranchItem,
  SiteCmsItemRecord,
  SiteContactConfig,
  SiteCourseItem,
  SitePosterItem,
  SiteSectionVisibilityRecord,
  SiteTeacherItem,
  SiteVideoItem,
  StudentDashboardPayload,
  StudyMaterialV2Record,
  SubmitPublicEnquiryPayload,
  TeacherAccountSummary,
  TeacherActivitySummary,
  TeacherDashboardPayload,
  TeacherLifecycleAction,
  TeacherStudentRosterItem,
  TimetableSlotRecord,
  UserAccountProfile,
  VideoLectureV2Record,
  WhiteboardPageData,
} from '../types';
import { MaterialStorageStatus } from '../../shared/notesUtils';

// Stored strictly in JS memory for active SPA session; cross-reload persistence uses HttpOnly cookie.
let inMemorySessionToken: string | null = null;
let inMemoryCsrfToken: string | null = null;

export type SessionReplacedListener = (message: string) => void;
const sessionReplacedListeners = new Set<SessionReplacedListener>();

export function onSessionReplaced(listener: SessionReplacedListener): () => void {
  sessionReplacedListeners.add(listener);
  return () => {
    sessionReplacedListeners.delete(listener);
  };
}

function notifySessionReplaced(message: string) {
  inMemorySessionToken = null;
  inMemoryCsrfToken = null;
  sessionReplacedListeners.forEach((fn) => {
    try {
      fn(message);
    } catch {
      // ignore subscriber errors
    }
  });
}

export function setApiSessionToken(token: string | null) {
  inMemorySessionToken = token;
}

export function getApiSessionToken(): string | null {
  return inMemorySessionToken;
}

function readCookieValue(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export async function ensureCsrfToken(): Promise<string | null> {
  const existing = readCookieValue('eri_csrf') || inMemoryCsrfToken;
  if (existing) {
    inMemoryCsrfToken = existing;
    return existing;
  }
  try {
    const res = await fetch('/api/auth/csrf', { credentials: 'include' });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !contentType.includes('application/json')) return null;
    const data = (await res.json()) as { csrfToken?: string };
    if (data.csrfToken) {
      inMemoryCsrfToken = data.csrfToken;
      return data.csrfToken;
    }
  } catch {
    // ignore offline errors
  }
  return readCookieValue('eri_csrf');
}

async function getAuthHeaders(required = true): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (inMemorySessionToken) {
    headers.Authorization = `Bearer ${inMemorySessionToken}`;
    return headers;
  }
  const user = auth.currentUser;
  if (user) {
    const token = await user.getIdToken();
    headers.Authorization = `Bearer ${token}`;
    return headers;
  }
  if (required) {
    // Allow HttpOnly cookie to ride along via credentials: 'include' when session was restored via cookie
    return headers;
  }
  return headers;
}

async function apiJson<T>(url: string, init?: RequestInit & { authRequired?: boolean }): Promise<T> {
  const { authRequired = false, headers: customHeaders, ...rest } = init || {};
  const method = String(rest.method || 'GET').toUpperCase();
  const isMutation = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';

  const baseHeaders = await getAuthHeaders(authRequired);
  if (isMutation) {
    let csrf = readCookieValue('eri_csrf') || inMemoryCsrfToken;
    if (!csrf && authRequired) {
      csrf = await ensureCsrfToken();
    }
    if (csrf) {
      baseHeaders['X-CSRF-Token'] = csrf;
    }
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...rest,
    headers: {
      ...baseHeaders,
      ...(customHeaders || {}),
    },
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  let data: Record<string, unknown> = {};
  let parsedJson = false;
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
        parsedJson = true;
      }
    } catch {
      data = { error: text || 'Unexpected server response.' };
    }
  }
  if (!res.ok) {
    const errMsg = String(data.error || data.details || `Request failed (${res.status})`);
    if (
      res.status === 401 &&
      (data.code === 'SESSION_REPLACED' || data.code === 'SESSION_REVOKED' || data.code === 'SESSION_EXPIRED')
    ) {
      notifySessionReplaced(errMsg || 'Session expired or revoked. Please sign in again.');
    }
    const err = new Error(errMsg);
    (err as Error & { status?: number; payload?: unknown }).status = res.status;
    (err as Error & { status?: number; payload?: unknown }).payload = data;
    throw err;
  }
  if ((text && !parsedJson) || contentType.includes('text/html')) {
    const err = new Error(`Expected JSON from ${url} but received non-JSON response.`);
    (err as Error & { status?: number; payload?: unknown }).status = res.status;
    throw err;
  }
  if (typeof data.csrfToken === 'string' && data.csrfToken) {
    inMemoryCsrfToken = data.csrfToken;
  }
  return data as T;
}

// ============================================================================
// CAPABILITIES, SESSION & INTEGRATIONS
// ============================================================================

export async function fetchAuthCapabilities(): Promise<AuthCapabilities> {
  return apiJson<AuthCapabilities>('/api/auth/capabilities');
}

export async function fetchServerSession(): Promise<{
  authenticated: boolean;
  user?: UserAccountProfile;
  code?: string;
  error?: string;
}> {
  const res = await fetch('/api/auth/session', {
    credentials: 'include',
    headers: await getAuthHeaders(false),
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) return { authenticated: false };
  try {
    const parsed: unknown = await res.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { authenticated: false };
    }
    const obj = parsed as {
      authenticated?: boolean;
      user?: UserAccountProfile;
      code?: string;
      error?: string;
    };
    if (!res.ok || !obj.authenticated) {
      if (
        res.status === 401 &&
        (obj.code === 'SESSION_REPLACED' || obj.code === 'SESSION_REVOKED' || obj.code === 'SESSION_EXPIRED')
      ) {
        notifySessionReplaced(obj.error || 'Session expired or revoked. Please sign in again.');
      }
      return { authenticated: false, code: obj.code, error: obj.error };
    }
    return { authenticated: true, user: obj.user };
  } catch {
    return { authenticated: false };
  }
}

export async function logoutServerSession(revokeAll = false): Promise<void> {
  try {
    await apiJson('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ revokeAll }),
    });
  } finally {
    inMemorySessionToken = null;
    inMemoryCsrfToken = null;
  }
}

export async function logoutAllDevicesApi(): Promise<{ revoked: boolean; sessionsRevoked: boolean; message?: string }> {
  try {
    return await apiJson<{ revoked: boolean; sessionsRevoked: boolean; message?: string }>('/api/auth/logout-all', {
      method: 'POST',
      authRequired: true,
      body: JSON.stringify({}),
    });
  } finally {
    inMemorySessionToken = null;
    inMemoryCsrfToken = null;
  }
}

export async function exchangeFirebaseSessionApi(params: {
  idToken: string;
  rememberMe?: boolean;
}): Promise<{
  synced: boolean;
  token: string;
  csrfToken?: string;
  user: UserAccountProfile;
}> {
  const res = await apiJson<{
    synced: boolean;
    token: string;
    csrfToken?: string;
    user: UserAccountProfile;
  }>('/api/auth/firebase-exchange', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function emergencyRecoverAdminApi(params: {
  identifier?: string;
  phoneNumber?: string;
  countryCode?: string;
  email?: string;
  bootstrapKey: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{
  recovered: boolean;
  sessionsRevoked: boolean;
  role: string;
  message: string;
}> {
  return apiJson('/api/auth/admin/emergency-recover', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchAdminLoginHistoryApi(params?: {
  limit?: number;
  role?: string;
  success?: 'true' | 'false' | 'all';
}): Promise<{ history: LoginHistoryItem[]; total: number }> {
  const sp = new URLSearchParams();
  if (params?.limit) sp.set('limit', String(params.limit));
  if (params?.role && params.role !== 'all') sp.set('role', params.role);
  if (params?.success && params.success !== 'all') sp.set('success', params.success);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/admin/security/login-history${q}`, { authRequired: true });
}

export async function fetchMySessionsApi(includeRevoked = false): Promise<{
  sessions: ActiveSessionItem[];
  total: number;
  currentSessionId: string | null;
}> {
  const q = includeRevoked ? '?includeRevoked=true' : '';
  return apiJson(`/api/auth/sessions${q}`, { authRequired: true });
}

export async function revokeMySessionApi(sessionId: string): Promise<{
  revoked: boolean;
  alreadyRevoked: boolean;
  isCurrent: boolean;
}> {
  return apiJson(`/api/auth/sessions/${encodeURIComponent(sessionId)}/revoke`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({}),
  });
}

export async function fetchAdminSessionsApi(params?: {
  uid?: string;
  role?: string;
  includeRevoked?: boolean;
  limit?: number;
}): Promise<{
  sessions: ActiveSessionItem[];
  total: number;
  currentSessionId: string | null;
}> {
  const sp = new URLSearchParams();
  if (params?.uid) sp.set('uid', params.uid);
  if (params?.role && params.role !== 'all') sp.set('role', params.role);
  if (params?.includeRevoked) sp.set('includeRevoked', 'true');
  if (params?.limit) sp.set('limit', String(params.limit));
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/admin/security/sessions${q}`, { authRequired: true });
}

export async function revokeAdminSessionApi(sessionId: string): Promise<{
  revoked: boolean;
  alreadyRevoked: boolean;
  isCurrent: boolean;
}> {
  return apiJson(`/api/admin/security/sessions/${encodeURIComponent(sessionId)}/revoke`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({}),
  });
}

export async function revokeAllAdminSessionsApi(uid?: string): Promise<{
  revoked: boolean;
  sessionsRevoked: boolean;
  targetUid: string;
  revokedCount: number;
  isCurrentUser: boolean;
}> {
  return apiJson('/api/admin/security/sessions/revoke-all', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(uid ? { uid } : {}),
  });
}

export async function fetchIntegrationStatus(): Promise<IntegrationStatus> {
  return apiJson<IntegrationStatus>('/api/integrations/status', { authRequired: true });
}

export async function fetchAdminIntegrationHealth(live = false): Promise<IntegrationHealthReport> {
  const q = live ? '?live=true' : '';
  return apiJson<IntegrationHealthReport>(`/api/admin/integrations/health${q}`, { authRequired: true });
}

export async function probeAdminIntegrationHealth(): Promise<IntegrationHealthReport> {
  return apiJson<IntegrationHealthReport>('/api/admin/integrations/health/probe', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({}),
  });
}

export async function sendAdminTestEmail(): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  return apiJson('/api/admin/email/test', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({}),
  });
}

export async function fetchLiveKitToken(roomName = 'eri-live-classroom'): Promise<LiveKitTokenResponse> {
  return apiJson<LiveKitTokenResponse>('/api/livekit/token', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ roomName }),
  });
}

// ============================================================================
// MODULE 1: ADMIN AUTHENTICATION (+91 7319785754 SUPER ADMIN)
// ============================================================================

export async function fetchAdminStatus(): Promise<{
  initialized: boolean;
  countryCode: string;
  maskedMobile: string;
  maskedAdminEmail?: string;
  requiresVerification?: boolean;
  methods?: {
    emailOtp: boolean;
    bootstrapKey: boolean;
    googleBootstrap: boolean;
  };
}> {
  return apiJson('/api/auth/admin/status');
}

export async function requestAdminSetupOtp(params: {
  email?: string;
  phoneNumber?: string;
  countryCode?: string;
}): Promise<{
  sent: boolean;
  challengeId: string;
  maskedEmail: string;
  expiresInSeconds: number;
  cooldownSeconds: number;
}> {
  return apiJson('/api/auth/admin/setup/request-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function verifyAdminSetupOtp(params: {
  email?: string;
  phoneNumber?: string;
  countryCode?: string;
  challengeId: string;
  otpCode: string;
}): Promise<{
  verified: boolean;
  setupToken: string;
  maskedEmail: string;
  expiresInSeconds: number;
}> {
  return apiJson('/api/auth/admin/setup/verify-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function setupSuperAdmin(params: {
  email?: string;
  phoneNumber?: string;
  countryCode?: string;
  fullName: string;
  password: string;
  confirmPassword: string;
  setupToken?: string;
  challengeId?: string;
  otpCode?: string;
  bootstrapKey?: string;
  firebaseIdToken?: string;
  rememberMe?: boolean;
}): Promise<{ token: string; csrfToken?: string; user: UserAccountProfile }> {
  const res = await apiJson<{ token: string; csrfToken?: string; user: UserAccountProfile }>('/api/auth/admin/setup', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function loginWithMobilePassword(params: {
  phoneNumber?: string;
  identifier?: string;
  email?: string;
  countryCode?: string;
  password: string;
  rememberMe?: boolean;
  role?: string;
}): Promise<{ token: string; csrfToken?: string; user: UserAccountProfile }> {
  const res = await apiJson<{ token: string; csrfToken?: string; user: UserAccountProfile }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function loginAdminWithMobile(params: {
  phoneNumber?: string;
  identifier?: string;
  email?: string;
  countryCode?: string;
  password: string;
  rememberMe?: boolean;
}): Promise<{ token: string; csrfToken?: string; user: UserAccountProfile }> {
  const res = await apiJson<{ token: string; csrfToken?: string; user: UserAccountProfile }>('/api/auth/admin/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

// ============================================================================
// MODULE 2 & 3: TEACHER, STUDENT & INTERNATIONAL AUTH + GMAIL OTP ACTIVATION/RECOVERY
// ============================================================================

export async function loginTeacherWithPassword(params: {
  identifier: string;
  countryCode?: string;
  password: string;
  rememberMe?: boolean;
}): Promise<{ token: string; csrfToken?: string; user: UserAccountProfile }> {
  const res = await apiJson<{ token: string; csrfToken?: string; user: UserAccountProfile }>('/api/auth/teacher/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function loginIndianStudent(params: {
  phoneNumber?: string;
  identifier?: string;
  email?: string;
  studentId?: string;
  rollNo?: string;
  countryCode?: string;
  password: string;
  rememberMe?: boolean;
}): Promise<{ token: string; csrfToken?: string; user: UserAccountProfile }> {
  const res = await apiJson<{ token: string; csrfToken?: string; user: UserAccountProfile }>('/api/auth/student/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function requestAccountActivationOtp(params: {
  phoneNumber?: string;
  identifier?: string;
  studentId?: string;
  rollNo?: string;
  countryCode?: string;
  email?: string;
}): Promise<{
  sent: boolean;
  challengeId: string;
  maskedEmail?: string;
  expiresInSeconds: number;
  cooldownSeconds: number;
  message: string;
}> {
  return apiJson('/api/auth/activate/request-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function verifyAccountActivationOtp(params: {
  challengeId: string;
  phoneNumber?: string;
  identifier?: string;
  studentId?: string;
  rollNo?: string;
  email?: string;
  countryCode?: string;
  otpCode: string;
}): Promise<{
  verified: boolean;
  verificationToken: string;
  displayName?: string;
  role?: string;
}> {
  return apiJson('/api/auth/activate/verify-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function completeAccountActivation(params: {
  verificationToken: string;
  phoneNumber?: string;
  identifier?: string;
  studentId?: string;
  rollNo?: string;
  email?: string;
  countryCode?: string;
  password: string;
  confirmPassword: string;
  rememberMe?: boolean;
}): Promise<{
  activated: boolean;
  token: string;
  csrfToken?: string;
  user: UserAccountProfile;
}> {
  const res = await apiJson<{
    activated: boolean;
    token: string;
    csrfToken?: string;
    user: UserAccountProfile;
  }>('/api/auth/activate/complete', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function requestForgotPasswordOtp(params: {
  phoneNumber?: string;
  countryCode?: string;
  email?: string;
  identifier?: string;
}): Promise<{
  sent: boolean;
  challengeId: string;
  maskedEmail?: string;
  expiresInSeconds: number;
  cooldownSeconds: number;
  message: string;
}> {
  return apiJson('/api/auth/forgot-password/request-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function verifyForgotPasswordOtp(params: {
  challengeId: string;
  phoneNumber?: string;
  countryCode?: string;
  email?: string;
  identifier?: string;
  otpCode: string;
}): Promise<{
  verified: boolean;
  resetToken: string;
}> {
  return apiJson('/api/auth/forgot-password/verify-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function resetPasswordWithEmailOtp(params: {
  resetToken: string;
  phoneNumber?: string;
  countryCode?: string;
  email?: string;
  identifier?: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{
  reset: boolean;
  sessionsRevoked: boolean;
  role: string;
  message: string;
}> {
  return apiJson('/api/auth/forgot-password/reset', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function registerInternationalStudent(params: {
  method: 'email' | 'international_mobile';
  fullName: string;
  email?: string;
  country: string;
  countryCode: string;
  phoneNumber?: string;
  classId: string;
  subject: string;
  learningMode: string;
  password: string;
  confirmPassword: string;
  firebaseEmailIdToken?: string;
}): Promise<{ token: string; csrfToken?: string; studentId: string; applicationId: string; user: UserAccountProfile }> {
  const res = await apiJson<{
    token: string;
    csrfToken?: string;
    studentId: string;
    applicationId: string;
    user: UserAccountProfile;
  }>('/api/auth/international/register', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function loginInternationalStudent(params: {
  email?: string;
  phoneNumber?: string;
  countryCode?: string;
  password: string;
  rememberMe?: boolean;
}): Promise<{ token: string; csrfToken?: string; user: UserAccountProfile }> {
  const res = await apiJson<{ token: string; csrfToken?: string; user: UserAccountProfile }>(
    '/api/auth/international/login',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );
  setApiSessionToken(res.token);
  return res;
}

export async function changePasswordApi(params: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{
  updated: boolean;
  sessionsRevoked: boolean;
  token: string;
  csrfToken?: string;
  user: UserAccountProfile;
}> {
  const res = await apiJson<{
    updated: boolean;
    sessionsRevoked: boolean;
    token: string;
    csrfToken?: string;
    user: UserAccountProfile;
  }>('/api/auth/change-password', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(params),
  });
  setApiSessionToken(res.token);
  return res;
}

export async function requestPasswordResetApi(params: {
  identifier: string;
  countryCode?: string;
  note?: string;
}): Promise<{ submitted: boolean; message: string }> {
  return apiJson('/api/auth/password-reset/request', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function completePasswordResetApi(params: {
  resetToken: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ reset: boolean; sessionsRevoked: boolean; role: string; message: string }> {
  return apiJson('/api/auth/password-reset/complete', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchStudentSelfProfile(): Promise<{
  profile: UserAccountProfile | null;
  studentRecord: Record<string, unknown> | null;
}> {
  return apiJson('/api/student/me', { authRequired: true });
}

export async function fetchStudentLearningAccess(): Promise<{
  authorized: boolean;
  uid: string;
  role: string;
  branchId: BranchId;
  curriculum: string;
  admissionStatus: string;
  unlockedModules: Array<{ id: string; label: string; route: string }>;
}> {
  return apiJson('/api/student/learning-access', { authRequired: true });
}

export async function fetchPublicSiteData(): Promise<PublicSiteData> {
  return apiJson<PublicSiteData>('/api/public/site-data');
}

export async function submitSampleTestApi(params: {
  studentName?: string;
  classLevel?: string;
  answers: Record<string, number>;
}): Promise<SampleTestSubmitResponse> {
  return apiJson<SampleTestSubmitResponse>('/api/public/sample-test/submit', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

// ============================================================================
// MODULE 5 & 6: PUBLIC ENQUIRIES, ADMIN NOTIFICATIONS & ADMISSIONS
// ============================================================================

export async function submitPublicEnquiryApi(params: SubmitPublicEnquiryPayload): Promise<{
  enquiryId: string;
  applicationId?: string;
  notificationId?: string;
  admissionStatus: AdmissionStatus;
  deduplicated?: boolean;
  duplicateDetected?: boolean;
  existingEnquiryCount?: number;
}> {
  return apiJson('/api/enquiries', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchAdminEnquiriesApi(status?: string): Promise<{ enquiries: EnquiryRecordItem[] }> {
  const q = status && status !== 'All' ? `?status=${encodeURIComponent(status)}` : '';
  return apiJson(`/api/admin/enquiries${q}`, { authRequired: true });
}

export async function updateAdminEnquiryApi(
  enquiryId: string,
  payload: {
    admissionStatus?: string;
    followUpDate?: string | null;
    followUpNotes?: string | null;
    assignedToUid?: string | null;
    branchId?: BranchId;
  }
): Promise<{ updated: boolean; enquiryId: string; admissionStatus?: string }> {
  return apiJson(`/api/admin/enquiries/${encodeURIComponent(enquiryId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminEnquiryApi(enquiryId: string): Promise<{ deleted: boolean; enquiryId: string }> {
  return apiJson(`/api/admin/enquiries/${encodeURIComponent(enquiryId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function convertAdminEnquiryApi(
  enquiryId: string,
  payload?: {
    branchId?: BranchId;
    classId?: string;
    batchId?: string;
    academicSession?: string;
    board?: string;
  }
): Promise<{
  converted: boolean;
  enquiryId: string;
  studentId: string;
  admissionStatus: string;
  branchId: BranchId;
  classId: string;
  batchId: string;
  batchCapacityWarning?: string | null;
}> {
  return apiJson(`/api/admin/enquiries/${encodeURIComponent(enquiryId)}/convert`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload || {}),
  });
}

export async function fetchAdminNotifications(): Promise<{
  notifications: AdminNotificationItem[];
  counts: AdminNotificationCounts;
}> {
  return apiJson('/api/admin/notifications', { authRequired: true });
}

export async function markAdminNotificationRead(
  notificationId: string,
  read: boolean
): Promise<{ updated: boolean; read: boolean }> {
  return apiJson(`/api/admin/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify({ read }),
  });
}

export async function fetchAdminAdmissions(status?: string): Promise<{
  applications: AdmissionApplicationItem[];
}> {
  const q = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiJson(`/api/admin/admissions${q}`, { authRequired: true });
}

export async function approveAdminAdmission(
  applicationId: string,
  payload?: { branchId?: BranchId; classId?: string; batchId?: string; academicSession?: string }
): Promise<{
  approved: boolean;
  applicationId: string;
  studentId: string;
  admissionStatus: AdmissionStatus;
}> {
  return apiJson(`/api/admin/admissions/${encodeURIComponent(applicationId)}/approve`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload || {}),
  });
}

export async function rejectAdminAdmission(
  applicationId: string,
  reason: string
): Promise<{ rejected: boolean; admissionStatus: AdmissionStatus }> {
  return apiJson(`/api/admin/admissions/${encodeURIComponent(applicationId)}/reject`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ reason }),
  });
}

export async function convertEnquiryToAdmitted(
  applicationId: string,
  payload?: { branchId?: BranchId; classId?: string; batchId?: string; academicSession?: string }
): Promise<{ approved: boolean; studentId: string; admissionStatus: AdmissionStatus }> {
  return apiJson(`/api/admin/admissions/${encodeURIComponent(applicationId)}/convert`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload || {}),
  });
}

export async function fetchAdminStudents(includeArchived = false): Promise<{ students: Array<Record<string, unknown>> }> {
  const q = includeArchived ? '?includeArchived=true' : '';
  return apiJson(`/api/admin/students${q}`, { authRequired: true });
}

export async function createAdminStudentApi(payload: {
  fullName: string;
  guardianName?: string;
  motherName?: string;
  dob?: string;
  gender?: string;
  address?: string;
  admissionDate?: string;
  assignedTeacherUid?: string | null;
  admissionNumber?: string;
  studentId?: string;
  rollNo?: string;
  email: string;
  phoneNumber: string;
  countryCode?: string;
  branchId: BranchId;
  classId: string;
  batchId: string;
  academicSession?: string;
  board?: string;
  district?: string;
  state?: string;
  city?: string;
  country?: string;
  subjects?: string[];
  feePlanId?: string;
  feeAmount?: number;
  discountAmount?: number;
  discountReason?: string;
  paidAmount?: number;
}): Promise<{
  created: boolean;
  studentId: string;
  admissionNumber?: string | null;
  uid: string;
  student: Record<string, unknown>;
  activationStatus: 'pending_activation' | 'active';
  batchCapacityWarning?: string | null;
}> {
  return apiJson('/api/admin/students', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateAdminStudent(
  studentId: string,
  payload: {
    fullName?: string;
    branchId?: BranchId;
    classId?: string;
    batchId?: string;
    academicSession?: string;
    admissionStatus?: AdmissionStatus;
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
  }
): Promise<{
  updated: boolean;
  studentId: string;
  admissionStatus: AdmissionStatus;
  accountStatus: string;
  archived?: boolean;
  batchCapacityWarning?: string | null;
}> {
  return apiJson(`/api/admin/students/${encodeURIComponent(studentId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminStudentApi(
  studentId: string,
  hardDelete = false
): Promise<{ deleted: boolean; archived: boolean; studentId: string }> {
  const q = hardDelete ? '?hard=true' : '';
  return apiJson(`/api/admin/students/${encodeURIComponent(studentId)}${q}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function issueStudentActivationTokenApi(studentId: string): Promise<{
  issued: boolean;
  requestId: string;
  studentId: string;
  resetToken: string;
  activationPath: string;
  expiresAt: number;
}> {
  return apiJson(`/api/admin/students/${encodeURIComponent(studentId)}/activation-token`, {
    method: 'POST',
    authRequired: true,
  });
}

export async function fetchBatchesApi(params?: { branchId?: BranchId | 'all'; includeArchived?: boolean }): Promise<{
  batches: BatchRecordItem[];
}> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.includeArchived) sp.set('includeArchived', 'true');
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/batches${q}`, { authRequired: false });
}

export async function createBatchApi(payload: {
  name: string;
  branchId: BranchId;
  classLevel: string;
  board: string;
  subjects?: string[];
  teacherUid?: string | null;
  teacherName?: string | null;
  scheduleSummary?: string;
  capacity: number;
  published?: boolean;
}): Promise<{ created: boolean; batch: BatchRecordItem }> {
  return apiJson('/api/batches', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateBatchApi(
  batchId: string,
  payload: Partial<{
    name: string;
    classLevel: string;
    board: string;
    subjects: string[];
    teacherUid: string | null;
    teacherName: string | null;
    scheduleSummary: string;
    capacity: number;
    archived: boolean;
    published: boolean;
  }>
): Promise<{ updated: boolean; batch: BatchRecordItem }> {
  return apiJson(`/api/batches/${encodeURIComponent(batchId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteBatchApi(
  batchId: string,
  hardDelete = false
): Promise<{ deleted: boolean; archived: boolean; batchId: string }> {
  const q = hardDelete ? '?hard=true' : '';
  return apiJson(`/api/batches/${encodeURIComponent(batchId)}${q}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchFeePlansApi(params?: { branchId?: BranchId | 'all'; activeOnly?: boolean }): Promise<{
  plans: FeePlanRecord[];
}> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.activeOnly) sp.set('activeOnly', 'true');
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/fees/plans${q}`, { authRequired: true });
}

export async function createFeePlanApi(payload: {
  name: string;
  branchId: BranchId | 'all';
  classLevel: string;
  frequency: 'Monthly' | 'Quarterly' | 'Half-yearly' | 'Annual' | 'Custom';
  amount: number;
  currency?: string;
  description?: string;
  active?: boolean;
}): Promise<{ created: boolean; plan: FeePlanRecord }> {
  return apiJson('/api/fees/plans', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateFeePlanApi(
  planId: string,
  payload: Partial<{
    name: string;
    branchId: BranchId | 'all';
    classLevel: string;
    frequency: 'Monthly' | 'Quarterly' | 'Half-yearly' | 'Annual' | 'Custom';
    amount: number;
    currency: string;
    description: string;
    active: boolean;
  }>
): Promise<{ updated: boolean; plan: FeePlanRecord }> {
  return apiJson(`/api/fees/plans/${encodeURIComponent(planId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteFeePlanApi(planId: string): Promise<{ deleted: boolean; planId: string }> {
  return apiJson(`/api/fees/plans/${encodeURIComponent(planId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchFeeLedgerApi(params?: {
  branchId?: BranchId | 'all';
  studentId?: string;
  status?: string;
}): Promise<{ entries: FeeLedgerEntry[]; summary: FeeLedgerSummary }> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.studentId) sp.set('studentId', params.studentId);
  if (params?.status && params.status !== 'All') sp.set('status', params.status);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/fees/ledger${q}`, { authRequired: true });
}

export async function createFeeLedgerEntryApi(payload: {
  studentId: string;
  planId?: string | null;
  billingLabel: string;
  baseAmount?: number;
  discountAmount?: number;
  paidAmount?: number;
  dueDate?: string | null;
  paymentMethod?: string;
  receiptNo?: string;
  referenceNo?: string;
  idempotencyKey?: string;
  notes?: string;
}): Promise<{
  created: boolean;
  deduplicated?: boolean;
  entry: FeeLedgerEntry;
  studentFees: { feeAmount: number; feePaid: number; feeDue: number; feeStatus: 'Paid' | 'Partial' | 'Unpaid' } | null;
  transaction?: FeeTransactionRecord | null;
  receipt?: FeeReceiptRecord | null;
}> {
  return apiJson('/api/fees/ledger', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateFeeLedgerEntryApi(
  ledgerId: string,
  payload: {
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
  }
): Promise<{
  updated: boolean;
  deduplicated?: boolean;
  entry: FeeLedgerEntry;
  studentFees: { feeAmount: number; feePaid: number; feeDue: number; feeStatus: 'Paid' | 'Partial' | 'Unpaid' } | null;
  transaction?: FeeTransactionRecord | null;
  receipt?: FeeReceiptRecord | null;
}> {
  return apiJson(`/api/fees/ledger/${encodeURIComponent(ledgerId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteFeeLedgerEntryApi(ledgerId: string): Promise<{
  deleted: boolean;
  ledgerId: string;
  studentFees: { feeAmount: number; feePaid: number; feeDue: number; feeStatus: 'Paid' | 'Partial' | 'Unpaid' };
}> {
  return apiJson(`/api/fees/ledger/${encodeURIComponent(ledgerId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchFeeTransactionsApi(params?: {
  branchId?: BranchId | 'all';
  studentId?: string;
  from?: string;
  to?: string;
}): Promise<{ transactions: FeeTransactionRecord[]; totalAmount: number }> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.studentId) sp.set('studentId', params.studentId);
  if (params?.from) sp.set('from', params.from);
  if (params?.to) sp.set('to', params.to);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/fees/transactions${q}`, { authRequired: true });
}

export async function fetchFeeReceiptApi(receiptNo: string): Promise<{
  receipt: FeeReceiptRecord;
  institute: { name: string; tagline: string; email: string; phone: string };
}> {
  return apiJson(`/api/fees/receipts/${encodeURIComponent(receiptNo)}`, { authRequired: true });
}

export async function fetchFeeReportApi(params?: {
  branchId?: BranchId | 'all';
  from?: string;
  to?: string;
}): Promise<FeeReportPayload> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.from) sp.set('from', params.from);
  if (params?.to) sp.set('to', params.to);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/fees/report${q}`, { authRequired: true });
}

export async function fetchAdminAuditLogs(): Promise<{ logs: AuditLogItem[] }> {
  return apiJson('/api/admin/audit-logs', { authRequired: true });
}

export async function fetchAdminPasswordResets(): Promise<{ requests: PasswordResetRequestItem[] }> {
  return apiJson('/api/admin/password-resets', { authRequired: true });
}

export async function approveAdminPasswordReset(requestId: string): Promise<{
  approved: boolean;
  requestId: string;
  resetToken: string;
  resetPath: string;
  expiresAt: number;
}> {
  return apiJson(`/api/admin/password-resets/${encodeURIComponent(requestId)}/approve`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({}),
  });
}

export async function rejectAdminPasswordReset(
  requestId: string,
  reason: string
): Promise<{ rejected: boolean; requestId: string }> {
  return apiJson(`/api/admin/password-resets/${encodeURIComponent(requestId)}/reject`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ reason }),
  });
}

export async function fetchAdminTeachers(options?: {
  includeArchived?: boolean;
}): Promise<{ teachers: TeacherAccountSummary[] }> {
  const qs = options?.includeArchived === false ? '?includeArchived=false' : '';
  return apiJson(`/api/admin/teachers${qs}`, { authRequired: true });
}

export async function fetchAdminTeacherDetail(uid: string): Promise<{
  teacher: TeacherAccountSummary;
  activity: TeacherActivitySummary;
}> {
  return apiJson(`/api/admin/teachers/${encodeURIComponent(uid)}`, { authRequired: true });
}

export async function createAdminTeacher(payload: {
  fullName: string;
  email: string;
  phoneNumber: string;
  countryCode?: string;
  subject?: string;
  qualification?: string;
  joiningDate?: string;
  salary?: number | null;
  assignedClasses?: string[];
  assignedBatches?: string[];
  branchId: BranchId;
  branchScope?: BranchId | 'all' | 'none';
  permissions?: string[];
}): Promise<{
  created: boolean;
  teacher: TeacherAccountSummary;
  activationStatus: 'pending_activation' | 'active';
}> {
  return apiJson('/api/admin/teachers', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateAdminTeacher(
  uid: string,
  payload: {
    fullName?: string;
    branchId?: BranchId;
    branchScope?: BranchId | 'all' | 'none';
    subject?: string;
    qualification?: string;
    joiningDate?: string;
    salary?: number | null;
    assignedClasses?: string[];
    assignedBatches?: string[];
    permissions?: string[];
    accountStatus?: 'active' | 'suspended' | 'deactivated' | 'archived';
    statusReason?: string;
  }
): Promise<{ updated: boolean; teacher: TeacherAccountSummary }> {
  return apiJson(`/api/admin/teachers/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function transitionAdminTeacherStatus(
  uid: string,
  action: TeacherLifecycleAction,
  reason?: string
): Promise<{
  updated: boolean;
  action: string;
  status: TeacherAccountSummary['accountStatus'];
  sessionsRevoked: number;
  historyPreserved: boolean;
  teacher: TeacherAccountSummary;
}> {
  return apiJson(`/api/admin/teachers/${encodeURIComponent(uid)}/status`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ action, reason }),
  });
}

export async function issueAdminTeacherPasswordReset(
  uid: string,
  reason?: string
): Promise<{
  issued: boolean;
  requestId: string;
  teacherUid: string;
  resetToken: string;
  resetPath: string;
  expiresAt: number;
  emailSent: boolean;
  emailStatus?: 'sent' | 'failed' | 'not_configured' | 'skipped_no_email';
  emailError?: string;
}> {
  return apiJson(`/api/admin/teachers/${encodeURIComponent(uid)}/reset-password`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ reason }),
  });
}

export async function fetchAdminTeacherSessions(
  uid: string,
  includeRevoked = true
): Promise<{ uid: string; sessions: ActiveSessionItem[]; total: number }> {
  const qs = includeRevoked ? '?includeRevoked=true' : '?includeRevoked=false';
  return apiJson(`/api/admin/teachers/${encodeURIComponent(uid)}/sessions${qs}`, {
    authRequired: true,
  });
}

export async function revokeAdminTeacherSession(
  uid: string,
  sessionId: string
): Promise<{ revoked: boolean; sessionId: string; uid: string }> {
  return apiJson(
    `/api/admin/teachers/${encodeURIComponent(uid)}/sessions/${encodeURIComponent(sessionId)}/revoke`,
    {
      method: 'POST',
      authRequired: true,
    }
  );
}

export async function revokeAllAdminTeacherSessions(
  uid: string
): Promise<{ revoked: boolean; revokedCount: number; uid: string }> {
  return apiJson(`/api/admin/teachers/${encodeURIComponent(uid)}/sessions/revoke-all`, {
    method: 'POST',
    authRequired: true,
  });
}

export async function fetchAdminTeacherLoginHistory(
  uid: string,
  limit = 50
): Promise<{ uid: string; history: LoginHistoryItem[]; total: number }> {
  return apiJson(
    `/api/admin/teachers/${encodeURIComponent(uid)}/login-history?limit=${encodeURIComponent(String(limit))}`,
    { authRequired: true }
  );
}

export async function fetchTeacherStudents(): Promise<{ students: TeacherStudentRosterItem[] }> {
  return apiJson('/api/teacher/students', { authRequired: true });
}

// ============================================================================
// PHASE 1: FEATURE FLAGS, STAFF ONBOARDING & SAFE DATABASE BACKUP
// ============================================================================

export async function fetchFeatureFlagsApi(): Promise<{ flags: FeatureFlagItem[] }> {
  return apiJson('/api/feature-flags');
}

export async function updateAdminFeatureFlagsApi(payload: {
  featureKey?: ModuleFeatureKey;
  label?: string;
  mode?: 'free' | 'paid' | 'locked';
  enabled?: boolean;
  visibilityRules?: FeatureVisibilityRules;
  flags?: Array<{
    featureKey: ModuleFeatureKey;
    label?: string;
    mode: 'free' | 'paid' | 'locked';
    enabled: boolean;
    visibilityRules?: FeatureVisibilityRules;
  }>;
}): Promise<{ updated: boolean; flags: FeatureFlagItem[] }> {
  return apiJson('/api/admin/feature-flags', {
    method: 'PUT',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminStaffApi(): Promise<{ staff: TeacherAccountSummary[] }> {
  return apiJson('/api/admin/staff', { authRequired: true });
}

export async function createAdminStaffApi(payload: {
  role: 'admin' | 'branch_manager' | 'teacher';
  fullName: string;
  email: string;
  phoneNumber: string;
  countryCode?: string;
  subject?: string;
  qualification?: string;
  joiningDate?: string;
  salary?: number | null;
  assignedClasses?: string[];
  assignedBatches?: string[];
  branchId: BranchId;
  branchScope?: BranchId | 'all' | 'none';
  permissions?: string[];
}): Promise<{
  created: boolean;
  staff: TeacherAccountSummary;
  activationStatus: 'pending_activation' | 'active';
}> {
  return apiJson('/api/admin/staff', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateAdminStaffApi(
  uid: string,
  payload: {
    fullName?: string;
    branchId?: BranchId;
    branchScope?: BranchId | 'all' | 'none';
    permissions?: string[];
    accountStatus?: 'active' | 'suspended';
    subject?: string;
    qualification?: string;
    joiningDate?: string;
    salary?: number | null;
    assignedClasses?: string[];
    assignedBatches?: string[];
  }
): Promise<{ updated: boolean; staff: TeacherAccountSummary }> {
  return apiJson(`/api/admin/staff/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function downloadAdminBackupApi(): Promise<Record<string, unknown>> {
  return apiJson('/api/admin/backup', { authRequired: true });
}

// ============================================================================
// PHASE 3: ROLE WORKSPACES, ANALYTICS & REAL ATTENDANCE PERSISTENCE
// ============================================================================

export async function fetchAdminAnalyticsApi(
  branchOrOptions?:
    | BranchId
    | 'all'
    | {
        branchId?: BranchId | 'all';
        range?: 'all' | 'today' | 'week' | 'month' | 'custom';
        from?: string;
        to?: string;
      }
): Promise<AdminAnalyticsPayload> {
  const opts =
    typeof branchOrOptions === 'string'
      ? { branchId: branchOrOptions }
      : branchOrOptions || {};
  const sp = new URLSearchParams();
  if (opts.branchId && opts.branchId !== 'all') sp.set('branchId', opts.branchId);
  if (opts.range && opts.range !== 'all') sp.set('range', opts.range);
  if (opts.from) sp.set('from', opts.from);
  if (opts.to) sp.set('to', opts.to);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson<AdminAnalyticsPayload>(`/api/admin/analytics${q}`, { authRequired: true });
}

export async function fetchTeacherDashboardApi(): Promise<TeacherDashboardPayload> {
  return apiJson<TeacherDashboardPayload>('/api/teacher/dashboard', { authRequired: true });
}

export async function fetchStudentDashboardApi(studentId?: string): Promise<StudentDashboardPayload> {
  const q = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
  return apiJson<StudentDashboardPayload>(`/api/student/dashboard${q}`, { authRequired: true });
}

export async function fetchAttendanceApi(params?: {
  branchId?: BranchId | 'all';
  batchId?: string;
  dateKey?: string;
}): Promise<{
  dateKey: string | null;
  batchId: string;
  records: AttendanceRecordItem[];
  summary: { total: number; present: number; absent: number; late: number; excused: number; ratePct: number | null };
}> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.batchId) sp.set('batchId', params.batchId);
  if (params?.dateKey) sp.set('dateKey', params.dateKey);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/attendance${q}`, { authRequired: true });
}

export async function fetchAttendanceReportApi(params?: {
  branchId?: BranchId | 'all';
  batchId?: string;
  from?: string;
  to?: string;
  month?: string;
}): Promise<AttendanceReportPayload> {
  const sp = new URLSearchParams();
  if (params?.branchId && params.branchId !== 'all') sp.set('branchId', params.branchId);
  if (params?.batchId && params.batchId !== 'all') sp.set('batchId', params.batchId);
  if (params?.from) sp.set('from', params.from);
  if (params?.to) sp.set('to', params.to);
  if (params?.month) sp.set('month', params.month);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/attendance/report${q}`, { authRequired: true });
}

export async function saveAttendanceApi(payload: {
  dateKey?: string;
  batchId: string;
  branchId?: BranchId;
  records: Array<{
    studentId: string;
    studentUid?: string | null;
    studentName: string;
    status: 'Present' | 'Absent' | 'Late' | 'Excused';
    remarks?: string;
  }>;
}): Promise<{
  saved: boolean;
  dateKey: string;
  batchId: string;
  editedCount?: number;
  records: AttendanceRecordItem[];
  summary: { total: number; present: number; absent: number; late: number; excused: number; ratePct: number | null };
}> {
  return apiJson('/api/attendance', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// ADMIN PUBLIC SITE & CONTENT CMS APIS
// ============================================================================

export async function updateAdminBranchesApi(
  branches: SiteBranchItem[]
): Promise<{ updated: boolean; branches: SiteBranchItem[] }> {
  return apiJson('/api/admin/site-config/branches', {
    method: 'PUT',
    authRequired: true,
    body: JSON.stringify({ branches }),
  });
}

export async function updateAdminContactApi(
  contact: SiteContactConfig
): Promise<{ updated: boolean; contact: SiteContactConfig }> {
  return apiJson('/api/admin/site-config/contact', {
    method: 'PUT',
    authRequired: true,
    body: JSON.stringify(contact),
  });
}

export async function saveAdminPosterApi(
  poster: Partial<SitePosterItem> & { title: string; imageBase64?: string }
): Promise<{ saved: boolean; id: string; posters: SitePosterItem[] }> {
  return apiJson('/api/admin/content/posters', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(poster),
  });
}

export async function deleteAdminPosterApi(id: string): Promise<{ deleted: boolean; posters: SitePosterItem[] }> {
  return apiJson(`/api/admin/content/posters/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function saveAdminCourseApi(
  course: Partial<SiteCourseItem> & { title: string }
): Promise<{ saved: boolean; id: string; courses: SiteCourseItem[] }> {
  return apiJson('/api/admin/content/courses', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(course),
  });
}

export async function deleteAdminCourseApi(id: string): Promise<{ deleted: boolean; courses: SiteCourseItem[] }> {
  return apiJson(`/api/admin/content/courses/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function saveAdminTeacherApi(
  teacher: Partial<SiteTeacherItem> & { name: string; photoBase64?: string }
): Promise<{ saved: boolean; id: string; teachers: SiteTeacherItem[] }> {
  return apiJson('/api/admin/content/teachers', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(teacher),
  });
}

export async function deleteAdminTeacherApi(id: string): Promise<{ deleted: boolean; teachers: SiteTeacherItem[] }> {
  return apiJson(`/api/admin/content/teachers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function saveAdminVideoApi(
  video: Partial<SiteVideoItem> & { title: string }
): Promise<{ saved: boolean; id: string; videos: SiteVideoItem[] }> {
  return apiJson('/api/admin/content/videos', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(video),
  });
}

export async function deleteAdminVideoApi(id: string): Promise<{ deleted: boolean; videos: SiteVideoItem[] }> {
  return apiJson(`/api/admin/content/videos/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function saveAdminSiteAnnouncementApi(
  ann: Partial<SiteAnnouncementItem> & { title: string; body: string }
): Promise<{ saved: boolean; id: string; announcements: SiteAnnouncementItem[] }> {
  return apiJson('/api/admin/content/announcements', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(ann),
  });
}

export async function deleteAdminSiteAnnouncementApi(
  id: string
): Promise<{ deleted: boolean; announcements: SiteAnnouncementItem[] }> {
  return apiJson(`/api/admin/content/announcements/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

// ============================================================================
// AI, WHATSAPP & DISABLED-IN-PHASE-2 RAZORPAY
// ============================================================================

export async function generateQuestionsWithAI(params: {
  subject: string;
  classLevel: string;
  topic: string;
  curriculum: string;
  count: number;
  fileBase64?: string;
  fileMimeType?: string;
  sourceNotes?: string;
}): Promise<Omit<QuestionBankItem, 'id' | 'source' | 'status'>[]> {
  const data = await apiJson<{ questions?: Omit<QuestionBankItem, 'id' | 'source' | 'status'>[] }>(
    '/api/ai/generate-questions',
    {
      method: 'POST',
      authRequired: true,
      body: JSON.stringify(params),
    }
  );
  return data.questions || [];
}

export async function fetchAdaptiveRecommendations(params: {
  studentName: string;
  curriculum: string;
  weakTopics: string[];
  videoProgressSummary: Array<{ title: string; progressPct: number }>;
}): Promise<Array<{ topic: string; reason: string; nextAction: string; priority: string }>> {
  const data = await apiJson<{
    recommendations?: Array<{ topic: string; reason: string; nextAction: string; priority: string }>;
  }>('/api/ai/adaptive-recommendations', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(params),
  });
  return data.recommendations || [];
}

export async function createRazorpayOrder(params: {
  amountInr: number;
  currency?: string;
  receipt?: string;
  notes?: Record<string, string>;
}): Promise<{ order: { id: string; amount: number; currency: string }; keyId: string }> {
  return apiJson('/api/payments/razorpay/create-order', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(params),
  });
}

export async function verifyRazorpaySignature(params: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}): Promise<{ verified: boolean }> {
  return apiJson('/api/payments/razorpay/verify-signature', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(params),
  });
}

export async function dispatchWhatsAppMessage(params: {
  toPhone: string;
  message: string;
}): Promise<{ dispatched: boolean; messageId?: string; response?: unknown }> {
  return apiJson('/api/whatsapp/dispatch', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(params),
  });
}

// ============================================================================
// PHASE 4: 6-TYPE QUESTION BANK, BULK IMPORTER & DUAL-MODE CBT ENGINE
// ============================================================================

export async function fetchQuestionBankApi(filters?: {
  subject?: string;
  classLevel?: string;
  board?: string;
  questionType?: string;
  difficulty?: string;
  collectionTag?: string;
  status?: string;
  search?: string;
}): Promise<{ questions: QuestionBankV2Item[] }> {
  const sp = new URLSearchParams();
  if (filters?.subject && filters.subject !== 'all') sp.set('subject', filters.subject);
  if (filters?.classLevel && filters.classLevel !== 'all') sp.set('classLevel', filters.classLevel);
  if (filters?.board && filters.board !== 'all') sp.set('board', filters.board);
  if (filters?.questionType && filters.questionType !== 'all') sp.set('questionType', filters.questionType);
  if (filters?.difficulty && filters.difficulty !== 'all') sp.set('difficulty', filters.difficulty);
  if (filters?.collectionTag) sp.set('collectionTag', filters.collectionTag);
  if (filters?.status && filters.status !== 'all') sp.set('status', filters.status);
  if (filters?.search) sp.set('search', filters.search);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/question-bank${q}`, { authRequired: true });
}

export async function createQuestionBankItemApi(payload: {
  questionType: CbtQuestionType;
  subject: string;
  classLevel: string;
  board: string;
  chapter?: string;
  topic: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  marks?: number;
  negativeMarks?: number;
  collectionTag?: string;
  prompt: string;
  diagramUrl?: string;
  equationLatex?: string;
  options?: string[];
  matchPairs?: Array<{ left: string; right: string }>;
  correctAnswer?: string;
  explanation?: string;
  rubric?: string;
  source?: 'manual' | 'csv_import' | 'ai_generated';
  status?: 'approved' | 'draft' | 'archived';
}): Promise<{ created: boolean; question: QuestionBankV2Item }> {
  return apiJson('/api/question-bank', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function bulkImportQuestionsApi(payload: {
  csvText?: string;
  questions?: Array<Partial<QuestionBankV2Item> & { prompt: string }>;
}): Promise<{ importedCount: number; errors: string[]; questions: QuestionBankV2Item[] }> {
  return apiJson('/api/question-bank/import', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateQuestionBankItemApi(
  questionId: string,
  patch: Partial<QuestionBankV2Item>
): Promise<{ updated: boolean; question: QuestionBankV2Item }> {
  return apiJson(`/api/question-bank/${encodeURIComponent(questionId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(patch),
  });
}

export async function deleteQuestionBankItemApi(questionId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/question-bank/${encodeURIComponent(questionId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchExamsApi(filters?: {
  mode?: string;
  subject?: string;
}): Promise<{ exams: CbtExamRecord[] }> {
  const sp = new URLSearchParams();
  if (filters?.mode && filters.mode !== 'all') sp.set('mode', filters.mode);
  if (filters?.subject && filters.subject !== 'all') sp.set('subject', filters.subject);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/exams${q}`, { authRequired: true });
}

export async function createExamApi(payload: {
  title: string;
  mode: 'live_test' | 'practice';
  branchId: BranchId | 'all';
  classLevel: string;
  board: string;
  batchId?: string;
  subject: string;
  durationMinutes: number;
  totalMarks?: number;
  negativeMarking?: boolean;
  randomizeQuestions?: boolean;
  questionIds: string[];
  publishStatus?: 'published' | 'draft';
  startsAt?: string | null;
  endsAt?: string | null;
  showAnswersAfterClose?: boolean;
}): Promise<{ created: boolean; exam: CbtExamRecord }> {
  return apiJson('/api/exams', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateExamApi(
  examId: string,
  patch: Partial<CbtExamRecord>
): Promise<{ updated: boolean; exam: CbtExamRecord }> {
  return apiJson(`/api/exams/${encodeURIComponent(examId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(patch),
  });
}

export async function deleteExamApi(examId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/exams/${encodeURIComponent(examId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function startExamAttemptApi(examId: string): Promise<ExamStartResponse> {
  return apiJson(`/api/exams/${encodeURIComponent(examId)}/start`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({}),
  });
}

export async function checkPracticeQuestionApi(
  attemptId: string,
  questionId: string,
  answer: unknown
): Promise<PracticeCheckResponse> {
  return apiJson(`/api/exams/attempts/${encodeURIComponent(attemptId)}/check`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ questionId, answer }),
  });
}

export interface SubmitExamAttemptResponse {
  attempt: ExamAttemptRecord;
  exam: CbtExamRecord;
  answerKeyHidden: boolean;
  questionResults: Array<{
    questionId: string;
    questionType: CbtQuestionType;
    topic: string;
    prompt: string;
    options: string[];
    matchPairs: Array<{ left: string; right: string }>;
    submittedAnswer: unknown;
    requiresManual: boolean;
    isCorrect: boolean | null;
    marksEarned: number;
    maxMarks: number;
    correctAnswer?: string;
    explanation?: string;
    rubric?: string;
  }>;
}

export async function submitExamAttemptApi(
  attemptId: string,
  payload: {
    answers: Record<string, unknown>;
    markedReview?: string[];
    integrityCount?: number;
    autoSubmitted?: boolean;
  }
): Promise<SubmitExamAttemptResponse> {
  return apiJson(`/api/exams/attempts/${encodeURIComponent(attemptId)}/submit`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function fetchExamAttemptsApi(filters?: {
  examId?: string;
  studentUid?: string;
  evaluationStatus?: string;
}): Promise<{ attempts: ExamAttemptRecord[] }> {
  const sp = new URLSearchParams();
  if (filters?.examId) sp.set('examId', filters.examId);
  if (filters?.studentUid) sp.set('studentUid', filters.studentUid);
  if (filters?.evaluationStatus && filters.evaluationStatus !== 'all') {
    sp.set('evaluationStatus', filters.evaluationStatus);
  }
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/exams/attempts${q}`, { authRequired: true });
}

export async function fetchExamAttemptReviewApi(attemptId: string): Promise<{
  attempt: ExamAttemptRecord;
  exam: CbtExamRecord | null;
  questions: QuestionBankV2Item[];
  manualGrades: Record<string, { marks: number; feedback?: string }>;
  answerKeyHidden: boolean;
}> {
  return apiJson(`/api/exams/attempts/${encodeURIComponent(attemptId)}`, { authRequired: true });
}

export async function gradeExamAttemptApi(
  attemptId: string,
  grades: Record<string, { marks: number; feedback?: string }>
): Promise<{
  graded: boolean;
  attempt: ExamAttemptRecord;
  manualGrades: Record<string, { marks: number; feedback?: string }>;
}> {
  return apiJson(`/api/exams/attempts/${encodeURIComponent(attemptId)}/grade`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ grades }),
  });
}

// ============================================================================
// PHASE 5: LIVE CLASSES, MULTI-PAGE WHITEBOARD, TIMETABLE, LMS & ASSIGNMENTS
// ============================================================================

export async function fetchLiveClassesApi(filters?: {
  status?: string;
  subject?: string;
}): Promise<{ sessions: LiveClassSessionRecord[] }> {
  const sp = new URLSearchParams();
  if (filters?.status && filters.status !== 'all') sp.set('status', filters.status);
  if (filters?.subject && filters.subject !== 'all') sp.set('subject', filters.subject);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/live-classes${q}`, { authRequired: true });
}

export async function createLiveClassApi(payload: {
  title: string;
  branchId?: BranchId | 'all';
  batchId?: string;
  classLevel?: string;
  board?: string;
  subject: string;
  teacherName?: string;
  scheduledAt?: string;
  durationMinutes?: number;
  status?: 'scheduled' | 'live' | 'ended';
  mode?: 'livekit' | 'external' | 'whiteboard_only';
  meetingUrl?: string;
  simulationId?: string | null;
  published?: boolean;
}): Promise<{ created: boolean; session: LiveClassSessionRecord }> {
  return apiJson('/api/live-classes', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateLiveClassApi(
  sessionId: string,
  patch: Partial<LiveClassSessionRecord>
): Promise<{ updated: boolean; session: LiveClassSessionRecord }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(patch),
  });
}

export async function deleteLiveClassApi(sessionId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchWhiteboardApi(sessionId: string): Promise<{ whiteboard: LiveWhiteboardState }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}/whiteboard`, { authRequired: true });
}

export async function saveWhiteboardApi(
  sessionId: string,
  payload: { pages: WhiteboardPageData[]; currentPage: number; snapshotDataUrl?: string | null }
): Promise<{ saved: boolean; whiteboard: LiveWhiteboardState }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}/whiteboard`, {
    method: 'PUT',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function fetchLiveMessagesApi(sessionId: string): Promise<{ messages: LiveClassMessageRecord[] }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}/messages`, { authRequired: true });
}

export async function postLiveMessageApi(
  sessionId: string,
  payload: { body: string; messageType?: 'chat' | 'hand_raise' | 'system' }
): Promise<{ created: boolean; message: LiveClassMessageRecord }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}/messages`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function fetchLiveAttendanceApi(
  sessionId: string
): Promise<{ attendance: LiveClassAttendanceRecord[] }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}/attendance`, { authRequired: true });
}

export async function recordLiveAttendanceApi(
  sessionId: string,
  status = 'Present'
): Promise<{ recorded: boolean; attendance: LiveClassAttendanceRecord }> {
  return apiJson(`/api/live-classes/${encodeURIComponent(sessionId)}/attendance`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ status }),
  });
}

export async function fetchTimetableApi(filters?: {
  branchId?: string;
  batchId?: string;
  classLevel?: string;
}): Promise<{ slots: TimetableSlotRecord[] }> {
  const sp = new URLSearchParams();
  if (filters?.branchId && filters.branchId !== 'all') sp.set('branchId', filters.branchId);
  if (filters?.batchId && filters.batchId !== 'all') sp.set('batchId', filters.batchId);
  if (filters?.classLevel && filters.classLevel !== 'all') sp.set('classLevel', filters.classLevel);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/timetable${q}`, { authRequired: true });
}

export async function createTimetableSlotApi(payload: {
  branchId?: BranchId | 'all';
  batchId: string;
  classLevel: string;
  subject: string;
  teacherName?: string;
  dayOfWeek: string;
  startTimeIst: string;
  endTimeIst: string;
  roomOrLink?: string;
}): Promise<{ created: boolean; slot: TimetableSlotRecord }> {
  return apiJson('/api/timetable', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteTimetableSlotApi(slotId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/timetable/${encodeURIComponent(slotId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function uploadMediaWithProgressApi(
  file: File,
  opts?: { folder?: 'videos' | 'materials' | 'thumbnails'; onProgress?: (pct: number) => void }
): Promise<{ uploaded: boolean; key: string; url: string; contentType: string; size: number }> {
  const headers = await getAuthHeaders(true);
  let csrf = readCookieValue('eri_csrf') || inMemoryCsrfToken;
  if (!csrf) {
    csrf = await ensureCsrfToken();
  }
  if (csrf) {
    headers['X-CSRF-Token'] = csrf;
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/media/upload');
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() !== 'content-type' && v) {
        xhr.setRequestHeader(k, v);
      }
    }
    const inferredMime =
      file.type ||
      (file.name.toLowerCase().endsWith('.mp4')
        ? 'video/mp4'
        : file.name.toLowerCase().endsWith('.webm')
          ? 'video/webm'
          : file.name.toLowerCase().endsWith('.mov')
            ? 'video/quicktime'
            : file.name.toLowerCase().endsWith('.pdf')
              ? 'application/pdf'
              : file.name.toLowerCase().endsWith('.png')
                ? 'image/png'
                : file.name.toLowerCase().endsWith('.webp')
                  ? 'image/webp'
                  : 'image/jpeg');
    xhr.setRequestHeader('Content-Type', inferredMime);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    if (opts?.folder) {
      xhr.setRequestHeader('X-Media-Folder', opts.folder);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        opts?.onProgress?.(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || '{}') as {
          error?: string;
          uploaded?: boolean;
          key?: string;
          url?: string;
          contentType?: string;
          size?: number;
        };
        if (xhr.status >= 200 && xhr.status < 300 && parsed.url && parsed.key) {
          opts?.onProgress?.(100);
          resolve({
            uploaded: true,
            key: parsed.key,
            url: parsed.url,
            contentType: parsed.contentType || inferredMime,
            size: Number(parsed.size || file.size),
          });
        } else {
          reject(new Error(parsed.error || `Media upload failed (${xhr.status}).`));
        }
      } catch {
        reject(new Error(`Unexpected response during upload (${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading media file.'));
    };

    xhr.send(file);
  });
}

export async function fetchMaterialStorageStatusApi(): Promise<MaterialStorageStatus> {
  return apiJson('/api/materials/storage-status', { authRequired: true });
}

export async function fetchStudyMaterialsApi(filters?: {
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
}): Promise<{ materials: StudyMaterialV2Record[] }> {
  const sp = new URLSearchParams();
  if (filters?.classLevel && !filters.classLevel.startsWith('All')) sp.set('classLevel', filters.classLevel);
  if (filters?.board && !filters.board.startsWith('All')) sp.set('board', filters.board);
  if (filters?.subject && !filters.subject.startsWith('All')) sp.set('subject', filters.subject);
  if (filters?.chapter && !filters.chapter.startsWith('All')) sp.set('chapter', filters.chapter);
  if (filters?.topic && !filters.topic.startsWith('All')) sp.set('topic', filters.topic);
  if (filters?.materialType && !filters.materialType.startsWith('All')) sp.set('materialType', filters.materialType);
  if (filters?.search) sp.set('search', filters.search);
  if (filters?.publishStatus) sp.set('publishStatus', filters.publishStatus);
  if (filters?.includeArchived) sp.set('includeArchived', 'true');
  if (filters?.archivedOnly) sp.set('archivedOnly', 'true');
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/materials${q}`, { authRequired: true });
}

export async function fetchStudyMaterialByIdApi(materialId: string): Promise<{ material: StudyMaterialV2Record }> {
  return apiJson(`/api/materials/${encodeURIComponent(materialId)}`, { authRequired: true });
}

export async function createStudyMaterialApi(payload: {
  title: string;
  branchId?: BranchId | 'all';
  classLevel: string;
  board?: string;
  batchId?: string;
  subject: string;
  chapter?: string;
  topic?: string;
  teacherName?: string;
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
}): Promise<{ created: boolean; material: StudyMaterialV2Record }> {
  return apiJson('/api/materials', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateStudyMaterialApi(
  materialId: string,
  payload: Partial<{
    title: string;
    branchId: BranchId | 'all';
    classLevel: string;
    board: string;
    batchId: string;
    subject: string;
    chapter: string;
    topic: string;
    teacherName: string;
    materialType: 'PDF Notes' | 'JPG Diagram' | 'Worksheet';
    fileUrl: string;
    thumbnailUrl: string;
    fileDataUrl: string | null;
    mimeType: string | null;
    fileSizeLabel: string;
    pagesLabel: string;
    previewText: string;
    publishStatus: 'published' | 'draft';
    accessMode: 'free' | 'enrolled' | 'paid';
  }>
): Promise<{ updated: boolean; material: StudyMaterialV2Record }> {
  return apiJson(`/api/materials/${encodeURIComponent(materialId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function restoreStudyMaterialApi(
  materialId: string
): Promise<{ restored: boolean; material: StudyMaterialV2Record }> {
  return apiJson(`/api/materials/${encodeURIComponent(materialId)}/restore`, {
    method: 'POST',
    authRequired: true,
  });
}

export async function deleteStudyMaterialApi(
  materialId: string,
  options?: { permanent?: boolean }
): Promise<{ deleted: boolean; archived?: boolean; permanent?: boolean }> {
  const q = options?.permanent ? '?permanent=true' : '';
  return apiJson(`/api/materials/${encodeURIComponent(materialId)}${q}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

function parseContentDispositionFilename(headerVal: string | null): string | null {
  if (!headerVal) return null;
  const utfMatch = headerVal.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1]).replace(/[/\\]/g, '_');
    } catch {
      // fall through
    }
  }
  const plainMatch = headerVal.match(/filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  const raw = plainMatch?.[1] || plainMatch?.[2];
  return raw ? raw.replace(/[/\\]/g, '_').trim() : null;
}

export async function downloadStudyMaterialBlobApi(
  materialId: string,
  inline = false
): Promise<{ blob: Blob; contentType: string; filename: string }> {
  const authHeaders = await getAuthHeaders(true);
  delete authHeaders['Content-Type'];
  const q = inline ? '?inline=true' : '';
  const res = await fetch(`/api/materials/${encodeURIComponent(materialId)}/download${q}`, {
    method: 'GET',
    credentials: 'include',
    headers: authHeaders,
  });
  if (!res.ok) {
    let message = `Unable to download study material (${res.status}).`;
    try {
      const errJson = (await res.json()) as { error?: string; message?: string };
      if (errJson?.error) message = errJson.error;
      else if (errJson?.message) message = errJson.message;
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(message);
  }
  const blob = await res.blob();
  const contentType = (res.headers.get('content-type') || blob.type || 'application/octet-stream').toLowerCase();
  const filename = parseContentDispositionFilename(res.headers.get('content-disposition')) || 'ERI_Study_Note.pdf';
  return { blob, contentType, filename };
}

export async function fetchVideoLecturesApi(filters?: {
  classLevel?: string;
  subject?: string;
  chapter?: string;
  topic?: string;
  board?: string;
  search?: string;
  publishStatus?: 'published' | 'draft';
  includeArchived?: boolean;
  archivedOnly?: boolean;
}): Promise<{ videos: VideoLectureV2Record[] }> {
  const sp = new URLSearchParams();
  if (filters?.classLevel && !filters.classLevel.startsWith('All')) sp.set('classLevel', filters.classLevel);
  if (filters?.subject && !filters.subject.startsWith('All')) sp.set('subject', filters.subject);
  if (filters?.chapter && !filters.chapter.startsWith('All')) sp.set('chapter', filters.chapter);
  if (filters?.topic && !filters.topic.startsWith('All')) sp.set('topic', filters.topic);
  if (filters?.board && !filters.board.startsWith('All')) sp.set('board', filters.board);
  if (filters?.search) sp.set('search', filters.search);
  if (filters?.publishStatus) sp.set('publishStatus', filters.publishStatus);
  if (filters?.includeArchived) sp.set('includeArchived', 'true');
  if (filters?.archivedOnly) sp.set('archivedOnly', 'true');
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/videos${q}`, { authRequired: true });
}

export async function fetchVideoLectureByIdApi(videoId: string): Promise<{ video: VideoLectureV2Record }> {
  return apiJson(`/api/videos/${encodeURIComponent(videoId)}`, { authRequired: true });
}

export async function createVideoLectureApi(payload: {
  title: string;
  branchId?: BranchId | 'all';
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
}): Promise<{ created: boolean; video: VideoLectureV2Record }> {
  return apiJson('/api/videos', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateVideoLectureApi(
  videoId: string,
  payload: Partial<{
    title: string;
    branchId: BranchId | 'all';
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
  }>
): Promise<{ updated: boolean; video: VideoLectureV2Record }> {
  return apiJson(`/api/videos/${encodeURIComponent(videoId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteVideoLectureApi(videoId: string): Promise<{ deleted: boolean; archived?: boolean }> {
  return apiJson(`/api/videos/${encodeURIComponent(videoId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function restoreVideoLectureApi(
  videoId: string
): Promise<{ restored: boolean; video: VideoLectureV2Record }> {
  return apiJson(`/api/videos/${encodeURIComponent(videoId)}/restore`, {
    method: 'POST',
    authRequired: true,
  });
}

export async function saveVideoProgressApi(payload: {
  videoId: string;
  progressPct?: number;
  bookmarked?: boolean;
  notes?: string;
}): Promise<{
  saved: boolean;
  progress: { videoId: string; progressPct: number; bookmarked: boolean; notes: string; updatedAt: string };
}> {
  return apiJson('/api/videos/progress', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function fetchAssignmentsApi(filters?: {
  subject?: string;
  batchId?: string;
}): Promise<{ assignments: AssignmentV2Record[] }> {
  const sp = new URLSearchParams();
  if (filters?.subject && filters.subject !== 'all') sp.set('subject', filters.subject);
  if (filters?.batchId && filters.batchId !== 'all') sp.set('batchId', filters.batchId);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/assignments${q}`, { authRequired: true });
}

export async function createAssignmentApi(payload: {
  title: string;
  description?: string;
  branchId?: BranchId | 'all';
  classLevel: string;
  board?: string;
  batchId?: string;
  subject: string;
  dueDate: string;
  maxMarks?: number;
  attachmentUrl?: string;
}): Promise<{ created: boolean; assignment: AssignmentV2Record }> {
  return apiJson('/api/assignments', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function deleteAssignmentApi(assignmentId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/assignments/${encodeURIComponent(assignmentId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchAssignmentSubmissionsApi(
  assignmentId: string
): Promise<{ submissions: AssignmentSubmissionRecord[] }> {
  return apiJson(`/api/assignments/${encodeURIComponent(assignmentId)}/submissions`, { authRequired: true });
}

export async function submitAssignmentApi(
  assignmentId: string,
  payload: { submissionText: string; attachmentUrl?: string; attachmentDataUrl?: string | null }
): Promise<{ submitted: boolean; submission: AssignmentSubmissionRecord }> {
  return apiJson(`/api/assignments/${encodeURIComponent(assignmentId)}/submit`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function gradeAssignmentSubmissionApi(
  submissionId: string,
  payload: { marksAwarded: number; teacherFeedback?: string }
): Promise<{ graded: boolean; submission: AssignmentSubmissionRecord }> {
  return apiJson(`/api/assignments/submissions/${encodeURIComponent(submissionId)}/grade`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// PHASE 6: 56 VIRTUAL SCIENCE & MATHEMATICS LAB SIMULATIONS
// ============================================================================

export async function fetchSimulationsApi(filters?: {
  subject?: string;
  classRange?: string;
  board?: string;
  mode?: string;
  difficulty?: string;
  search?: string;
}): Promise<{
  simulations: SimulationCatalogItem[];
  stats: SimulationCatalogStats;
  myObservedModulesCount: number;
}> {
  const sp = new URLSearchParams();
  if (filters?.subject && !filters.subject.toLowerCase().startsWith('all')) sp.set('subject', filters.subject);
  if (filters?.classRange && !filters.classRange.toLowerCase().startsWith('all')) sp.set('classRange', filters.classRange);
  if (filters?.board && !filters.board.toLowerCase().startsWith('all')) sp.set('board', filters.board);
  if (filters?.mode && !filters.mode.toLowerCase().startsWith('all')) sp.set('mode', filters.mode);
  if (filters?.difficulty && !filters.difficulty.toLowerCase().startsWith('all')) sp.set('difficulty', filters.difficulty);
  if (filters?.search) sp.set('search', filters.search);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/simulations${q}`, { authRequired: true });
}

export async function createSimulationApi(payload: {
  title: string;
  subject: 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics';
  classRange: string;
  board?: string;
  topic?: string;
  difficulty?: 'Beginner' | 'Intermediate' | 'Advanced';
  mode?: '2D' | '3D';
  description?: string;
  formula?: string;
  rendererKey?: string;
}): Promise<{ created: boolean; simulation: SimulationCatalogItem }> {
  return apiJson('/api/simulations', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateSimulationApi(
  simulationId: string,
  patch: Partial<{
    enabled: boolean;
    published: boolean;
    archived: boolean;
    title: string;
    description: string;
    formula: string;
  }>
): Promise<{ updated: boolean; simulation: SimulationCatalogItem }> {
  return apiJson(`/api/simulations/${encodeURIComponent(simulationId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(patch),
  });
}

export async function fetchSimulationDetailApi(simulationId: string): Promise<{
  simulation: SimulationCatalogItem;
  observations: SimulationObservationRecord[];
}> {
  return apiJson(`/api/simulations/${encodeURIComponent(simulationId)}`, { authRequired: true });
}

export async function fetchSimulationObservationsApi(
  simulationId?: string
): Promise<{ observations: SimulationObservationRecord[] }> {
  const q = simulationId ? `?simulationId=${encodeURIComponent(simulationId)}` : '';
  return apiJson(`/api/simulations/observations${q}`, { authRequired: true });
}

export async function saveSimulationObservationApi(payload: {
  simulationId: string;
  observationText: string;
  parameters?: Record<string, number | string>;
}): Promise<{ created: boolean; observation: SimulationObservationRecord }> {
  return apiJson('/api/simulations/observations', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// PHASE 7: ANNOUNCEMENTS SCHEDULER, IN-APP NOTIFICATIONS & HOMEPAGE CMS
// ============================================================================

export async function fetchAnnouncementsV2Api(filters?: {
  includeScheduled?: boolean;
  category?: string;
  branchId?: string;
}): Promise<{ announcements: AnnouncementV2Record[] }> {
  const sp = new URLSearchParams();
  if (filters?.includeScheduled) sp.set('includeScheduled', '1');
  if (filters?.category && filters.category !== 'All') sp.set('category', filters.category);
  if (filters?.branchId && filters.branchId !== 'all') sp.set('branchId', filters.branchId);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/announcements${q}`, { authRequired: true });
}

export async function createAnnouncementV2Api(payload: {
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
  notifyEmail?: boolean;
}): Promise<{
  created: boolean;
  announcement: AnnouncementV2Record;
  notifiedCount: number;
  whatsappShareText: string;
  emailDeliveryStatus: string;
}> {
  return apiJson('/api/announcements', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateAnnouncementV2Api(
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
): Promise<{ updated: boolean; announcement: AnnouncementV2Record }> {
  return apiJson(`/api/announcements/${encodeURIComponent(announcementId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(patch),
  });
}

export async function deleteAnnouncementV2Api(announcementId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/announcements/${encodeURIComponent(announcementId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchInAppNotificationsApi(
  unreadOnly = false
): Promise<{ notifications: InAppNotificationRecord[]; unreadCount: number }> {
  const q = unreadOnly ? '?unreadOnly=1' : '';
  return apiJson(`/api/in-app-notifications${q}`, { authRequired: true });
}

export async function markInAppNotificationsReadApi(
  notifIds?: string[] | 'all'
): Promise<{ updated: boolean; unreadCount: number }> {
  return apiJson('/api/in-app-notifications/read', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ notifIds: notifIds ?? 'all' }),
  });
}

export async function fetchCmsItemsApi(filters?: {
  sectionType?: CmsSectionType | 'all';
  includeDrafts?: boolean;
}): Promise<{ items: SiteCmsItemRecord[] }> {
  const sp = new URLSearchParams();
  if (filters?.sectionType && filters.sectionType !== 'all') sp.set('sectionType', filters.sectionType);
  if (filters?.includeDrafts) sp.set('includeDrafts', '1');
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/cms/items${q}`, { authRequired: Boolean(filters?.includeDrafts) });
}

export async function createCmsItemApi(payload: {
  sectionType: CmsSectionType;
  title: string;
  subtitle?: string;
  body?: string;
  meta?: Record<string, string | number | boolean>;
  imageUrl?: string;
  linkUrl?: string;
  published?: boolean;
  sortOrder?: number;
}): Promise<{ created: boolean; item: SiteCmsItemRecord }> {
  return apiJson('/api/cms/items', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}

export async function updateCmsItemApi(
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
): Promise<{ updated: boolean; item: SiteCmsItemRecord }> {
  return apiJson(`/api/cms/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    authRequired: true,
    body: JSON.stringify(patch),
  });
}

export async function deleteCmsItemApi(itemId: string): Promise<{ deleted: boolean }> {
  return apiJson(`/api/cms/items/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
    authRequired: true,
  });
}

export async function fetchSiteVisibilityApi(): Promise<{ sections: SiteSectionVisibilityRecord[] }> {
  return apiJson('/api/site/visibility');
}

export async function updateSiteVisibilityApi(
  sections: Array<{ sectionKey: string; visible: boolean; sortOrder?: number; label?: string }>
): Promise<{ updated: boolean; sections: SiteSectionVisibilityRecord[] }> {
  return apiJson('/api/site/visibility', {
    method: 'PUT',
    authRequired: true,
    body: JSON.stringify({ sections }),
  });
}

// ============================================================================
// PHASE 8: DATE-FILTERED ANALYTICS & CSV EXPORTS
// ============================================================================

export async function fetchAnalyticsOverviewApi(filters?: {
  from?: string;
  to?: string;
  branchId?: string;
}): Promise<AnalyticsOverviewPayload> {
  const sp = new URLSearchParams();
  if (filters?.from) sp.set('from', filters.from);
  if (filters?.to) sp.set('to', filters.to);
  if (filters?.branchId && filters.branchId !== 'all') sp.set('branchId', filters.branchId);
  const q = sp.toString() ? `?${sp.toString()}` : '';
  return apiJson(`/api/analytics/overview${q}`, { authRequired: true });
}

export async function transferStudentBranchApi(
  studentId: string,
  payload: {
    targetBranchId: BranchId;
    targetBatchId?: string;
    targetClassId?: string;
    reason?: string;
  }
): Promise<{
  transferred: boolean;
  studentId: string;
  fromBranchId: BranchId;
  toBranchId: BranchId;
  batchId: string;
  classId: string;
}> {
  return apiJson(`/api/admin/students/${encodeURIComponent(studentId)}/transfer`, {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify(payload),
  });
}
