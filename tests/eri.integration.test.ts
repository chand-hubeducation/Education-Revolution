import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { createServerApp, verifyRazorpayHmac } from '../server';
import { hashPasswordPbkdf2 } from '../functions/_lib/security';
import { resolveFeatureAccess } from '../src/services/accessService';
import { AccessMode, FeatureKey, UserAccountProfile } from '../src/types';

const BASE_USER: UserAccountProfile = {
  uid: 'stu_1042',
  email: 'aarav@example.com',
  displayName: 'Aarav Kumar',
  role: 'student',
  curriculum: 'cbse',
  branchId: 'sobhan',
  batchId: 'Bio-A',
  timezone: 'IST',
  accountStatus: 'active',
  enrollmentStatus: 'pending_review',
  emailVerified: true,
};

const DEFAULT_CONFIG: Record<FeatureKey, AccessMode> = {
  notes: 'free',
  tests: 'paid',
  live: 'paid',
  labs: 'free',
  videos: 'paid',
  recordings: 'locked',
};

interface CapturedResendEmail {
  to: string[];
  subject: string;
  html: string;
  otpCode: string | null;
}

function installResendOtpMock() {
  const origFetch = globalThis.fetch;
  const origResendKey = process.env.RESEND_API_KEY;
  const origFromEmail = process.env.NOTIFY_FROM_EMAIL;
  const origBootstrapKey = process.env.ADMIN_BOOTSTRAP_KEY;
  const emails: CapturedResendEmail[] = [];

  process.env.RESEND_API_KEY = 're_test_eri_otp_key';
  process.env.NOTIFY_FROM_EMAIL = 'noreply@eri.edu.in';
  process.env.ADMIN_BOOTSTRAP_KEY = 'eri_test_bootstrap_key_2026';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://api.resend.com/emails') {
      let payload: { to?: string[]; subject?: string; html?: string; text?: string } = {};
      try {
        if (typeof init?.body === 'string') payload = JSON.parse(init.body);
      } catch {
        // ignore parse errors
      }
      const combined = `${payload.text || ''}\n${payload.subject || ''}\n${payload.html || ''}`;
      const match =
        (payload.text || '').match(/Verification Code:\s*(\d{6})/) ||
        (payload.subject || '').match(/OTP:\s*(\d{6})/) ||
        (payload.html || '').match(/>\s*(\d{6})\s*</);
      emails.push({
        to: Array.isArray(payload.to) ? payload.to : [],
        subject: String(payload.subject || ''),
        html: combined,
        otpCode: match ? match[1] : null,
      });
      return new Response(JSON.stringify({ id: `re_mock_${emails.length}` }), { status: 200 });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  return {
    emails,
    origFetch,
    restore() {
      globalThis.fetch = origFetch;
      if (origResendKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = origResendKey;
      if (origFromEmail === undefined) delete process.env.NOTIFY_FROM_EMAIL;
      else process.env.NOTIFY_FROM_EMAIL = origFromEmail;
      if (origBootstrapKey === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrapKey;
    },
  };
}

async function activateExpressViaEmailOtp(
  baseUrl: string,
  emails: CapturedResendEmail[],
  params: { phoneNumber: string; countryCode?: string; email?: string; password: string; rememberMe?: boolean }
) {
  const before = emails.length;
  const reqRes = await fetch(`${baseUrl}/api/auth/activate/request-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      email: params.email,
    }),
  });
  assert.equal(reqRes.status, 200);
  const reqData = (await reqRes.json()) as { challengeId: string; sent: boolean };
  assert.equal(reqData.sent, true);
  assert.ok(emails.length > before, 'Expected Resend activation OTP email');
  const otpCode = emails[emails.length - 1].otpCode;
  assert.ok(otpCode && /^\d{6}$/.test(otpCode), 'Expected 6-digit OTP code in email');

  const verRes = await fetch(`${baseUrl}/api/auth/activate/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challengeId: reqData.challengeId,
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      otpCode,
    }),
  });
  assert.equal(verRes.status, 200);
  const verData = (await verRes.json()) as { verified: boolean; verificationToken: string };
  assert.equal(verData.verified, true);

  const compRes = await fetch(`${baseUrl}/api/auth/activate/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      verificationToken: verData.verificationToken,
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      password: params.password,
      confirmPassword: params.password,
      rememberMe: params.rememberMe,
    }),
  });
  assert.equal(compRes.status, 200);
  const setCookie = compRes.headers.get('set-cookie') || '';
  const compData = (await compRes.json()) as {
    activated: boolean;
    token: string;
    csrfToken: string;
    user: { uid: string; role: string; branchId: string };
  };
  assert.equal(compData.activated, true);
  return { ...compData, setCookie };
}

async function createAndActivateStudentExpress(
  baseUrl: string,
  adminToken: string,
  emails: CapturedResendEmail[],
  params: {
    fullName: string;
    phoneNumber: string;
    email: string;
    countryCode?: string;
    guardianName?: string;
    classId?: string;
    branchId?: string;
    batchId?: string;
    board?: string;
    feeAmount?: number;
    discountAmount?: number;
    paidAmount?: number;
    admissionNumber?: string;
    password: string;
    rememberMe?: boolean;
  }
) {
  const createRes = await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      fullName: params.fullName,
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      email: params.email,
      guardianName: params.guardianName || 'Guardian',
      classId: params.classId || 'Class 12',
      branchId: params.branchId || 'sobhan',
      batchId: params.batchId || 'Bio-A',
      board: params.board || 'CBSE',
      feeAmount: params.feeAmount,
      discountAmount: params.discountAmount,
      paidAmount: params.paidAmount,
      admissionNumber: params.admissionNumber,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as {
    studentId: string;
    admissionNumber: string;
    activationStatus: string;
  };
  assert.equal(created.activationStatus, 'pending_activation');
  assert.ok(!('temporaryPassword' in created));

  const activated = await activateExpressViaEmailOtp(baseUrl, emails, {
    phoneNumber: params.phoneNumber,
    countryCode: params.countryCode || '+91',
    email: params.email,
    password: params.password,
    rememberMe: params.rememberMe,
  });
  return { ...activated, studentId: created.studentId, admissionNumber: created.admissionNumber };
}

describe('Phase 4 — Central Feature Access Resolver', () => {
  it('allows free modules and blocks locked modules regardless of enrollment', () => {
    const notes = resolveFeatureAccess({
      featureKey: 'notes',
      globalConfig: DEFAULT_CONFIG,
      user: BASE_USER,
    });
    assert.equal(notes.allowed, true);
    assert.equal(notes.status, 'free');

    const recordings = resolveFeatureAccess({
      featureKey: 'recordings',
      globalConfig: DEFAULT_CONFIG,
      user: { ...BASE_USER, enrollmentStatus: 'enrolled' },
    });
    assert.equal(recordings.allowed, false);
    assert.equal(recordings.status, 'locked');
  });

  it('requires enrollment for paid modules unless admin_granted or purchased', () => {
    const unpaidTests = resolveFeatureAccess({
      featureKey: 'tests',
      globalConfig: DEFAULT_CONFIG,
      user: BASE_USER,
    });
    assert.equal(unpaidTests.allowed, false);
    assert.equal(unpaidTests.status, 'paid');

    const enrolledTests = resolveFeatureAccess({
      featureKey: 'tests',
      globalConfig: DEFAULT_CONFIG,
      user: { ...BASE_USER, enrollmentStatus: 'enrolled' },
    });
    assert.equal(enrolledTests.allowed, true);
    assert.equal(enrolledTests.status, 'purchased');

    const grantedTests = resolveFeatureAccess({
      featureKey: 'tests',
      globalConfig: DEFAULT_CONFIG,
      user: BASE_USER,
      grants: [
        {
          grantId: 'g1',
          studentUid: 'stu_1042',
          resourceId: 'tests',
          resourceType: 'test',
          status: 'admin_granted',
          grantedBy: 'admin_1',
        },
      ],
    });
    assert.equal(grantedTests.allowed, true);
    assert.equal(grantedTests.status, 'admin_granted');
  });

  it('rejects expired access grants', () => {
    const expired = resolveFeatureAccess({
      featureKey: 'tests',
      globalConfig: DEFAULT_CONFIG,
      user: BASE_USER,
      grants: [
        {
          grantId: 'g_exp',
          studentUid: 'stu_1042',
          resourceId: 'tests',
          resourceType: 'test',
          status: 'purchased',
          grantedBy: 'admin_1',
          expiresAt: '2020-01-01T00:00:00.000Z',
        },
      ],
    });
    assert.equal(expired.allowed, false);
    assert.equal(expired.status, 'expired');
  });
});

describe('Phase 9 — Razorpay HMAC Verification & Disabled-in-Phase-2 Guards', () => {
  it('validates authentic HMAC-SHA256 Razorpay webhook signatures and rejects forged ones', () => {
    const secret = 'test_webhook_secret_123';
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1' } } } });
    const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');

    assert.equal(verifyRazorpayHmac(body, sig, secret), true);
    assert.equal(verifyRazorpayHmac(body, '0'.repeat(sig.length), secret), false);
    assert.equal(verifyRazorpayHmac(body, sig, 'wrong_secret'), false);
  });

  it('enforces Bearer / session auth on protected routes and disables Razorpay in Phase 2', async () => {
    const app = createServerApp({ dbPath: ':memory:' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthData = (await healthRes.json()) as { status: string };
      assert.equal(healthData.status, 'ok');

      const capRes = await fetch(`${baseUrl}/api/auth/capabilities`);
      assert.equal(capRes.status, 200);
      const capData = (await capRes.json()) as { razorpayEnabled: boolean };
      assert.equal(capData.razorpayEnabled, false);

      const aiRes = await fetch(`${baseUrl}/api/ai/generate-questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: 'Biology', topic: 'Heart' }),
      });
      assert.equal(aiRes.status, 401);

      const waRes = await fetch(`${baseUrl}/api/whatsapp/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toPhone: '9835244120', message: 'Test' }),
      });
      assert.equal(waRes.status, 401);

      const rzpRes = await fetch(`${baseUrl}/api/payments/razorpay/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amountInr: 2500 }),
      });
      assert.equal(rzpRes.status, 401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Module 11 — Strict Password Privacy, Argon2id Auth, Email OTP Activation & Recovery, & Teacher RBAC', () => {
  it('enforces 410 on legacy SMS OTP routes, HTTPS & CSRF guards, Argon2id + legacy upgrades, lockouts, change-password, Email OTP teacher onboarding & recovery', async () => {
    const tmpDbPath = path.join(os.tmpdir(), `eri-auth-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      // 1. Capabilities advertise Resend Email OTP ONLY (for activation & recovery), no SMS OTP
      const capRes = await fetch(`${baseUrl}/api/auth/capabilities`);
      assert.equal(capRes.status, 200);
      const capData = (await capRes.json()) as Record<string, unknown>;
      assert.equal(capData.emailOtpEnabled, true);
      assert.equal(capData.emailOtpConfigured, true);
      assert.deepEqual(capData.emailOtpPurposeOnly, ['activation', 'password_recovery']);
      assert.equal(capData.publicStudentSelfRegistrationDisabled, true);
      assert.equal(capData.adminAssistedResetEnabled, true);
      assert.ok(!('smsOtpConfigured' in capData));

      // All 6 legacy SMS OTP endpoints return 410 Gone
      for (const otpRoute of [
        '/api/auth/admin/forgot-password',
        '/api/auth/admin/reset-password',
        '/api/auth/student/send-otp',
        '/api/auth/student/verify-otp',
        '/api/auth/student/forgot-password',
        '/api/auth/student/reset-password',
      ]) {
        const res = await fetch(`${baseUrl}${otpRoute}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phoneNumber: '9876543210', countryCode: '+91' }),
        });
        assert.equal(res.status, 410, `Expected 410 Gone on legacy OTP route ${otpRoute}`);
      }

      // 2. Non-local HTTP rejection (403) vs localhost acceptance
      const insecureHttpRes = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Host: 'eri.edu.in',
          'X-Forwarded-Host': 'eri.edu.in',
          'X-Forwarded-Proto': 'http',
        },
        body: JSON.stringify({ phoneNumber: '7319785754', password: 'AdminPass@2026' }),
      });
      assert.equal(insecureHttpRes.status, 403);

      // 3. Initial admin status false, unauthorized setup 403, authorized Super Admin setup 201
      const st1 = (await (await fetch(`${baseUrl}/api/auth/admin/status`)).json()) as { initialized: boolean };
      assert.equal(st1.initialized, false);

      const nonAuthSetup = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '9999999999',
          countryCode: '+91',
          fullName: 'Fake Admin',
          password: 'Password@123',
          confirmPassword: 'Password@123',
        }),
      });
      assert.equal(nonAuthSetup.status, 403);

      const unverifiedPrimarySetup = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Unverified Admin',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
        }),
      });
      assert.equal(unverifiedPrimarySetup.status, 403);
      assert.equal(
        ((await unverifiedPrimarySetup.json()) as { code: string }).code,
        'ADMIN_BOOTSTRAP_VERIFICATION_REQUIRED'
      );

      const adminOtpReq = await fetch(`${baseUrl}/api/auth/admin/setup/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '7319785754', countryCode: '+91' }),
      });
      assert.equal(adminOtpReq.status, 200);
      const adminOtpReqJson = (await adminOtpReq.json()) as { challengeId: string };
      const adminOtpCode = resendMock.emails[resendMock.emails.length - 1]?.otpCode;
      assert.ok(adminOtpCode && /^\d{6}$/.test(adminOtpCode));

      const setupRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir Admin',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
          challengeId: adminOtpReqJson.challengeId,
          otpCode: adminOtpCode,
        }),
      });
      assert.equal(setupRes.status, 201);
      const setupRawText = await setupRes.text();
      assert.ok(!setupRawText.includes('AdminPass@2026'));
      assert.ok(!setupRawText.includes('$pbkdf2-sha256$'));
      const setupData = JSON.parse(setupRawText) as {
        token: string;
        csrfToken: string;
        user: { role: string; permissions: string[] };
      };
      assert.equal(setupData.user.role, 'super_admin');
      assert.deepEqual(setupData.user.permissions, ['*']);

      const setCookies = setupRes.headers.getSetCookie?.() || [setupRes.headers.get('set-cookie') || ''];
      const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
      assert.ok(cookieHeader.includes('eri_session='));
      assert.ok(cookieHeader.includes('eri_csrf='));

      // Duplicate admin setup rejected (409)
      const dupSetup = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Duplicate',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(dupSetup.status, 409);

      // 4. CSRF enforcement on cookie-authenticated mutations
      const csrfFail = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({
          currentPassword: 'AdminPass@2026',
          newPassword: 'AdminPassChanged@2026',
          confirmPassword: 'AdminPassChanged@2026',
        }),
      });
      assert.equal(csrfFail.status, 403);

      // Wrong current password rejected (401) even with valid CSRF
      const wrongCurPass = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': setupData.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: 'WrongCurrent@1',
          newPassword: 'AdminPassChanged@2026',
          confirmPassword: 'AdminPassChanged@2026',
        }),
      });
      assert.equal(wrongCurPass.status, 401);

      // Valid change-password succeeds & revokes prior Bearer token
      const changePassOk = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': setupData.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: 'AdminPass@2026',
          newPassword: 'AdminPassChanged@2026',
          confirmPassword: 'AdminPassChanged@2026',
        }),
      });
      assert.equal(changePassOk.status, 200);
      const changedData = (await changePassOk.json()) as { token: string; sessionsRevoked: boolean };
      assert.equal(changedData.sessionsRevoked, true);

      const oldTokenCheck = await fetch(`${baseUrl}/api/admin/notifications`, {
        headers: { Authorization: `Bearer ${setupData.token}` },
      });
      assert.equal(oldTokenCheck.status, 401);

      const newTokenCheck = await fetch(`${baseUrl}/api/admin/notifications`, {
        headers: { Authorization: `Bearer ${changedData.token}` },
      });
      assert.equal(newTokenCheck.status, 200);

      // 5. Verify DB stores PBKDF2-SHA256 hash and upgrades legacy bcrypt hashes on login
      const dbInspect = new DatabaseSync(tmpDbPath);
      const adminRow = dbInspect
        .prepare('SELECT password_hash FROM auth_accounts WHERE uid = ?')
        .get('admin_super_7319785754') as { password_hash: string };
      assert.ok(adminRow.password_hash.startsWith('$pbkdf2-sha256$100000$'));

      const pbkdf2Legacy = await hashPasswordPbkdf2('LegacyPbkdf2@2026');
      const nowIso = new Date().toISOString();
      dbInspect
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, registration_method,
            phone_verified, email_verified, admission_status, account_status, token_version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '+91', NULL, ?, 'student', '["view_self_profile"]', 'sobhan', 'none', 'cbse', 'legacy', 0, 0, 'Admitted', 'active', 1, ?, ?)`
        )
        .run('stu_legacy_pbkdf2', 'ERI-LEG-01', 'Legacy PBKDF2 Student', '+919000011111', pbkdf2Legacy, nowIso, nowIso);

      const bcryptLegacy = await bcrypt.hash('LegacyBcrypt@2026', 8);
      dbInspect
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, registration_method,
            phone_verified, email_verified, admission_status, account_status, token_version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '+91', NULL, ?, 'student', '["view_self_profile"]', 'sobhan', 'none', 'cbse', 'legacy', 0, 0, 'Admitted', 'active', 1, ?, ?)`
        )
        .run('stu_legacy_bcrypt', 'ERI-LEG-02', 'Legacy Bcrypt Student', '+919000022222', bcryptLegacy, nowIso, nowIso);

      const pbkLogin = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9000011111', countryCode: '+91', password: 'LegacyPbkdf2@2026' }),
      });
      assert.equal(pbkLogin.status, 200);
      const upgradedPbk = dbInspect
        .prepare('SELECT password_hash FROM auth_accounts WHERE uid = ?')
        .get('stu_legacy_pbkdf2') as { password_hash: string };
      assert.ok(upgradedPbk.password_hash.startsWith('$pbkdf2-sha256$100000$'));

      const bcryptLogin = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9000022222', countryCode: '+91', password: 'LegacyBcrypt@2026' }),
      });
      assert.equal(bcryptLogin.status, 200);
      const upgradedBcrypt = dbInspect
        .prepare('SELECT password_hash FROM auth_accounts WHERE uid = ?')
        .get('stu_legacy_bcrypt') as { password_hash: string };
      assert.ok(upgradedBcrypt.password_hash.startsWith('$pbkdf2-sha256$100000$'));
      dbInspect.close();

      // 6. Progressive lockout after 5 failed attempts -> 429 + Retry-After
      for (let i = 0; i < 5; i += 1) {
        const failAttempt = await fetch(`${baseUrl}/api/auth/student/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phoneNumber: '9000011111', countryCode: '+91', password: 'WrongPassword@99' }),
        });
        assert.equal(failAttempt.status, 401);
      }
      const lockedAttempt = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9000011111', countryCode: '+91', password: 'LegacyPbkdf2@2026' }),
      });
      assert.equal(lockedAttempt.status, 429);
      assert.ok(Number(lockedAttempt.headers.get('retry-after')) >= 1);

      // 7. Passwordless Teacher Pre-Registration, Gmail OTP Activation, RBAC, Permissions & Branch-Scoped Roster
      const rejectAdminAssignedPass = await fetch(`${baseUrl}/api/admin/teachers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changedData.token}` },
        body: JSON.stringify({
          fullName: 'Dr. Test Faculty',
          phoneNumber: '9811100001',
          email: 'faculty.sobhan@eri.edu.in',
          branchId: 'sobhan',
          password: 'AdminShouldNeverSetThis@1',
        }),
      });
      assert.equal(rejectAdminAssignedPass.status, 400);

      const createTeacherRes = await fetch(`${baseUrl}/api/admin/teachers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changedData.token}` },
        body: JSON.stringify({
          fullName: 'Prof. Yusuf Khan',
          email: 'yusuf.sobhan@eri.edu.in',
          phoneNumber: '9811122233',
          subject: 'Chemistry & Biology',
          branchId: 'sobhan',
        }),
      });
      assert.equal(createTeacherRes.status, 201);
      const teacherRaw = await createTeacherRes.text();
      assert.ok(!teacherRaw.includes('onboardingToken'));
      assert.ok(!teacherRaw.includes('temporaryPassword'));
      const teacherCreated = JSON.parse(teacherRaw) as {
        teacher: { uid: string; hasPasswordSet: boolean; activationStatus?: string };
        activationStatus: string;
      };
      assert.equal(teacherCreated.teacher.hasPasswordSet, false);
      assert.equal(teacherCreated.activationStatus, 'pending_activation');

      // Teacher cannot login before completing First-Time Gmail OTP activation (403 ACCOUNT_PENDING_ACTIVATION)
      const preSetupLogin = await fetch(`${baseUrl}/api/auth/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9811122233', countryCode: '+91', password: 'TeacherPass@2026' }),
      });
      assert.equal(preSetupLogin.status, 403);
      assert.equal(((await preSetupLogin.json()) as { code: string }).code, 'ACCOUNT_PENDING_ACTIVATION');

      // Teacher completes self-chosen password via Resend Gmail OTP activation
      const reqT = await fetch(`${baseUrl}/api/auth/activate/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9811122233', countryCode: '+91' }),
      });
      assert.equal(reqT.status, 200);
      const tChallengeId = ((await reqT.json()) as { challengeId: string }).challengeId;
      const tOtpCode = resendMock.emails[resendMock.emails.length - 1].otpCode!;
      assert.ok(resendMock.emails[resendMock.emails.length - 1].to.includes('yusuf.sobhan@eri.edu.in'));

      const verT = await fetch(`${baseUrl}/api/auth/activate/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9811122233', countryCode: '+91', challengeId: tChallengeId, otpCode: tOtpCode }),
      });
      assert.equal(verT.status, 200);
      const tVerToken = ((await verT.json()) as { verificationToken: string }).verificationToken;

      const compT = await fetch(`${baseUrl}/api/auth/activate/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verificationToken: tVerToken,
          phoneNumber: '9811122233',
          countryCode: '+91',
          password: 'TeacherPass@2026',
          confirmPassword: 'TeacherPass@2026',
        }),
      });
      assert.equal(compT.status, 200);

      // Replay fails (single-use)
      const replayOnboard = await fetch(`${baseUrl}/api/auth/activate/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verificationToken: tVerToken,
          phoneNumber: '9811122233',
          countryCode: '+91',
          password: 'TeacherPass2@2026',
          confirmPassword: 'TeacherPass2@2026',
        }),
      });
      assert.equal(replayOnboard.status, 400);

      // Unverified teacher mobile login is rejected (403 PHONE_NOT_VERIFIED); email + password works with zero OTP
      const unverifiedTeacherMobile = await fetch(`${baseUrl}/api/auth/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9811122233', countryCode: '+91', password: 'TeacherPass@2026' }),
      });
      assert.equal(unverifiedTeacherMobile.status, 403);
      assert.equal(((await unverifiedTeacherMobile.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

      const teacherLogin = await fetch(`${baseUrl}/api/auth/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'yusuf.sobhan@eri.edu.in', password: 'TeacherPass@2026' }),
      });
      assert.equal(teacherLogin.status, 200);
      const teacherAuth = (await teacherLogin.json()) as { token: string };

      const rosterRes = await fetch(`${baseUrl}/api/teacher/students`, {
        headers: { Authorization: `Bearer ${teacherAuth.token}` },
      });
      assert.equal(rosterRes.status, 200);
      const rosterText = await rosterRes.text();
      assert.ok(!rosterText.includes('password_hash'));
      assert.ok(!rosterText.includes('+919000011111'));
      const rosterJson = JSON.parse(rosterText) as { students: Array<{ branchId: string; fullName: string }> };
      assert.ok(rosterJson.students.every((s) => s.branchId === 'sobhan'));

      // Remove generate_questions permission from teacher -> /api/ai/generate-questions returns 403
      const patchPermRes = await fetch(`${baseUrl}/api/admin/teachers/${teacherCreated.teacher.uid}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changedData.token}` },
        body: JSON.stringify({ permissions: ['view_assigned_students'] }),
      });
      assert.equal(patchPermRes.status, 200);

      const deniedAiRes = await fetch(`${baseUrl}/api/ai/generate-questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherAuth.token}` },
        body: JSON.stringify({ subject: 'Biology', topic: 'Respiration' }),
      });
      assert.equal(deniedAiRes.status, 403);
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });

  it('validates disabled public registration, admin pre-registration + Email OTP activation, Forgot Password OTP recovery, public enquiry idempotency & approvals', async () => {
    const app = createServerApp({ dbPath: ':memory:' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      const adminSetup = (await (
        await fetch(`${baseUrl}/api/auth/admin/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumber: '7319785754',
            countryCode: '+91',
            fullName: 'Super Admin',
            password: 'AdminPass@2026',
            confirmPassword: 'AdminPass@2026',
            bootstrapKey: 'eri_test_bootstrap_key_2026',
          }),
        })
      ).json()) as { token: string };

      // 1. Public enquiry submission + idempotent duplicate protection
      const enqPayload = {
        studentName: 'Rohan Jha',
        phone: '9835200123',
        program: 'Class 11–12 (Biology Wing)',
        branchName: 'Sobhan Branch (Deeh Tola)',
        studyMode: 'Offline Classroom',
      };
      const enq1 = await fetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(enqPayload),
      });
      assert.equal(enq1.status, 201);
      const enq1Data = (await enq1.json()) as { applicationId: string };

      const enq2 = await fetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(enqPayload),
      });
      assert.equal(enq2.status, 200);
      assert.equal(((await enq2.json()) as { deduplicated: boolean }).deduplicated, true);

      // 2. Public Indian Student self-registration is blocked 403 SELF_REGISTRATION_DISABLED
      const publicSelfReg = await fetch(`${baseUrl}/api/auth/student/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Ananya Kumari',
          phoneNumber: '9123456780',
          countryCode: '+91',
          password: 'StudentPass@2026',
          confirmPassword: 'StudentPass@2026',
        }),
      });
      assert.equal(publicSelfReg.status, 403);
      assert.equal(((await publicSelfReg.json()) as { code: string }).code, 'SELF_REGISTRATION_DISABLED');

      // Admin pre-registers Ananya (phone + email, zero admin password)
      const preRegRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          fullName: 'Ananya Kumari',
          phoneNumber: '9123456780',
          countryCode: '+91',
          email: 'ananya.kumari@gmail.com',
          admissionNumber: 'ERI-ADM-2026-001',
          guardianName: 'Manoj Kumar',
          classId: 'Class 12',
          subject: 'Biology (Boards + NEET)',
          branchId: 'sobhan',
          academicSession: '2026-27',
        }),
      });
      assert.equal(preRegRes.status, 201);
      const preRegText = await preRegRes.text();
      assert.ok(!preRegText.includes('password_hash'), 'API must never leak password_hash');
      assert.ok(!preRegText.includes('temporaryPassword'), 'API must never generate temporaryPassword');
      const preRegData = JSON.parse(preRegText) as {
        studentId: string;
        admissionNumber: string;
        activationStatus: string;
        student: { uid: string };
      };
      assert.equal(preRegData.admissionNumber, 'ERI-ADM-2026-001');
      assert.equal(preRegData.activationStatus, 'pending_activation');

      // Duplicate mobile blocked (409)
      const dupPreReg = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          fullName: 'Ananya Clone',
          phoneNumber: '9123456780',
          countryCode: '+91',
          email: 'ananya.clone@gmail.com',
          branchId: 'sobhan',
        }),
      });
      assert.equal(dupPreReg.status, 409);

      // Request & verify Gmail OTP -> weak password rejected (400), strong password activates & logs in
      const reqAct = await fetch(`${baseUrl}/api/auth/activate/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9123456780', countryCode: '+91' }),
      });
      assert.equal(reqAct.status, 200);
      const actReqJson = (await reqAct.json()) as { challengeId: string };
      const actOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;

      // Cooldown check (429 within 60s)
      const reqActCooldown = await fetch(`${baseUrl}/api/auth/activate/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9123456780', countryCode: '+91' }),
      });
      assert.equal(reqActCooldown.status, 429);

      const verAct = await fetch(`${baseUrl}/api/auth/activate/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: actReqJson.challengeId, phoneNumber: '9123456780', countryCode: '+91', otpCode: actOtp }),
      });
      assert.equal(verAct.status, 200);
      const actVerTok = ((await verAct.json()) as { verificationToken: string }).verificationToken;

      const weakActivate = await fetch(`${baseUrl}/api/auth/activate/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verificationToken: actVerTok,
          phoneNumber: '9123456780',
          countryCode: '+91',
          password: 'Password123',
          confirmPassword: 'Password123',
        }),
      });
      assert.equal(weakActivate.status, 400);

      const compAct = await fetch(`${baseUrl}/api/auth/activate/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verificationToken: actVerTok,
          phoneNumber: '9123456780',
          countryCode: '+91',
          password: 'StudentPass@2026',
          confirmPassword: 'StudentPass@2026',
          rememberMe: true,
        }),
      });
      assert.equal(compAct.status, 200);
      const actSetCookie = compAct.headers.get('set-cookie') || '';
      assert.ok(actSetCookie.includes('Max-Age=604800'));
      const compActText = await compAct.text();
      assert.ok(!compActText.includes('StudentPass@2026'));
      assert.ok(!compActText.includes('password_hash'));
      const regData = JSON.parse(compActText) as { token: string; user: { uid: string } };

      // 3. International student Email & Mobile direct-password registration
      const intlReg = await fetch(`${baseUrl}/api/auth/international/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'email',
          fullName: 'Zara Global',
          email: 'zara.global@example.com',
          country: 'United Arab Emirates',
          countryCode: '+971',
          phoneNumber: '501234567',
          classId: 'IGCSE Grade 10',
          subject: 'Biology 0610',
          learningMode: 'Live Interactive Online',
          password: 'IntlPass@2026',
          confirmPassword: 'IntlPass@2026',
        }),
      });
      assert.equal(intlReg.status, 201);
      const intlData = (await intlReg.json()) as {
        token: string;
        applicationId: string;
        user: { branchId: string; role: string };
      };
      assert.equal(intlData.user.branchId, 'online-global');
      assert.equal(intlData.user.role, 'international_student');

      // 4. Forgot Password via Resend Gmail OTP (non-enumerating, 5 wrong OTP lockout, session revocation)
      const forgotUnknown = await fetch(`${baseUrl}/api/auth/forgot-password/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9999900000', countryCode: '+91' }),
      });
      assert.equal(forgotUnknown.status, 200);
      const unknownJson = (await forgotUnknown.json()) as { sent: boolean; message: string; maskedEmail?: string };
      assert.equal(unknownJson.sent, true);
      assert.equal(unknownJson.maskedEmail, undefined);

      const forgotValid = await fetch(`${baseUrl}/api/auth/forgot-password/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9123456780', countryCode: '+91' }),
      });
      assert.equal(forgotValid.status, 200);
      const forgotValidJson = (await forgotValid.json()) as { challengeId: string; maskedEmail?: string };
      assert.ok(forgotValidJson.maskedEmail?.includes('@gmail.com'));
      const forgotOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;

      // Test wrong OTP attempt tracking (5th bad attempt locks challenge 429)
      for (let i = 0; i < 4; i += 1) {
        const badOtp = await fetch(`${baseUrl}/api/auth/forgot-password/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            challengeId: forgotValidJson.challengeId,
            phoneNumber: '9123456780',
            countryCode: '+91',
            otpCode: '000000',
          }),
        });
        assert.equal(badOtp.status, 400);
      }
      const fifthBadOtp = await fetch(`${baseUrl}/api/auth/forgot-password/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: forgotValidJson.challengeId,
          phoneNumber: '9123456780',
          countryCode: '+91',
          otpCode: forgotOtp === '000000' ? '111111' : '000000',
        }),
      });
      assert.equal(fifthBadOtp.status, 429);

      // Test Admin Forgot Password via Resend Email OTP -> educationrevolution90@gmail.com
      const adminForgotReq = await fetch(`${baseUrl}/api/auth/forgot-password/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '7319785754', countryCode: '+91' }),
      });
      assert.equal(adminForgotReq.status, 200);
      assert.ok(resendMock.emails[resendMock.emails.length - 1].to.includes('educationrevolution90@gmail.com'));
      const adminForgotChall = ((await adminForgotReq.json()) as { challengeId: string }).challengeId;
      const adminForgotOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;
      const adminForgotVer = await fetch(`${baseUrl}/api/auth/forgot-password/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: adminForgotChall, phoneNumber: '7319785754', countryCode: '+91', otpCode: adminForgotOtp }),
      });
      assert.equal(adminForgotVer.status, 200);
      const adminResetTok = ((await adminForgotVer.json()) as { resetToken: string }).resetToken;
      const adminForgotDone = await fetch(`${baseUrl}/api/auth/forgot-password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken: adminResetTok,
          phoneNumber: '7319785754',
          countryCode: '+91',
          newPassword: 'AdminRecovered@2026',
          confirmPassword: 'AdminRecovered@2026',
        }),
      });
      assert.equal(adminForgotDone.status, 200);
      const freshAdminLogin = (await (
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'educationrevolution90@gmail.com', password: 'AdminRecovered@2026', roleHint: 'admin' }),
        })
      ).json()) as { token: string };
      adminSetup.token = freshAdminLogin.token;

      // Also verify Admin-assisted recovery fallback queue on Ananya
      const resetReqValid = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '9123456780', countryCode: '+91', note: 'Class 12 Biology parent verified' }),
      });
      assert.equal(resetReqValid.status, 200);

      const queueRes = await fetch(`${baseUrl}/api/admin/password-resets`, {
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(queueRes.status, 200);
      const queueRaw = await queueRes.text();
      assert.ok(!queueRaw.includes('token_hash'));
      const queueJson = JSON.parse(queueRaw) as { requests: Array<{ request_id: string; status: string }> };
      const pendingReq = queueJson.requests.find((r) => r.status === 'pending');
      assert.ok(pendingReq);

      const approveResetRes = await fetch(
        `${baseUrl}/api/admin/password-resets/${pendingReq.request_id}/approve`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminSetup.token}` },
        }
      );
      assert.equal(approveResetRes.status, 200);
      const approvedReset = (await approveResetRes.json()) as { resetToken: string; resetPath: string };
      assert.ok(approvedReset.resetPath.startsWith('/#/login?resetToken='));

      const completeResetRes = await fetch(`${baseUrl}/api/auth/password-reset/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken: approvedReset.resetToken,
          newPassword: 'StudentRecovered@2026',
          confirmPassword: 'StudentRecovered@2026',
        }),
      });
      assert.equal(completeResetRes.status, 200);

      // Student's prior token is revoked (401) & old password fails (401); new password works (200)
      const revokedStuCheck = await fetch(`${baseUrl}/api/student/me`, {
        headers: { Authorization: `Bearer ${regData.token}` },
      });
      assert.equal(revokedStuCheck.status, 401);

      const oldPassStu = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9123456780', countryCode: '+91', password: 'StudentPass@2026' }),
      });
      assert.equal(oldPassStu.status, 401);

      const newPassStu = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9123456780', countryCode: '+91', password: 'StudentRecovered@2026' }),
      });
      assert.equal(newPassStu.status, 200);
      const freshStuToken = ((await newPassStu.json()) as { token: string }).token;

      // 5. Student self-only isolation & cross-role RBAC enforcement
      const stuMe = await fetch(`${baseUrl}/api/student/me`, {
        headers: { Authorization: `Bearer ${freshStuToken}` },
      });
      assert.equal(stuMe.status, 200);
      const stuMeData = (await stuMe.json()) as { profile: { uid: string } };
      assert.equal(stuMeData.profile.uid, regData.user.uid);

      const studentAdminAttempt = await fetch(`${baseUrl}/api/admin/notifications`, {
        headers: { Authorization: `Bearer ${freshStuToken}` },
      });
      assert.equal(studentAdminAttempt.status, 403);

      const studentAiAttempt = await fetch(`${baseUrl}/api/ai/generate-questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freshStuToken}` },
        body: JSON.stringify({ subject: 'Biology', topic: 'Cell' }),
      });
      assert.equal(studentAiAttempt.status, 403);

      // 6. Admin Notification Center counts, read toggle, convert enquiry, approve & reject
      const notifRes = await fetch(`${baseUrl}/api/admin/notifications`, {
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(notifRes.status, 200);
      const notifData = (await notifRes.json()) as {
        notifications: Array<{ notification_id: string }>;
        counts: { unreadCount: number; newEnquiriesCount: number; pendingApprovalsCount: number };
      };
      assert.ok(notifData.notifications.length >= 3);
      assert.equal(notifData.counts.newEnquiriesCount, 1);

      const markReadRes = await fetch(
        `${baseUrl}/api/admin/notifications/${notifData.notifications[0].notification_id}/read`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
          body: JSON.stringify({ read: true }),
        }
      );
      assert.equal(markReadRes.status, 200);

      const convertRes = await fetch(`${baseUrl}/api/admin/admissions/${enq1Data.applicationId}/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ branchId: 'sobhan', batchId: 'Bio-A' }),
      });
      assert.equal(convertRes.status, 200);
      assert.equal(((await convertRes.json()) as { admissionStatus: string }).admissionStatus, 'Admitted');

      const rejectRes = await fetch(`${baseUrl}/api/admin/admissions/${intlData.applicationId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ reason: 'Incomplete documents' }),
      });
      assert.equal(rejectRes.status, 200);

      // Rejected student: wrong password returns generic 401 (no status disclosure), correct password returns 403
      const rejectedWrongPass = await fetch(`${baseUrl}/api/auth/international/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'zara.global@example.com', password: 'WrongPassword@1' }),
      });
      assert.equal(rejectedWrongPass.status, 401);

      const rejectedLogin = await fetch(`${baseUrl}/api/auth/international/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'zara.global@example.com', password: 'IntlPass@2026' }),
      });
      assert.equal(rejectedLogin.status, 403);

      // 7. Admin deactivates Indian student -> login blocked (403)
      const deactivateRes = await fetch(`${baseUrl}/api/admin/students/${preRegData.studentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ accountStatus: 'suspended', admissionStatus: 'Inactive' }),
      });
      assert.equal(deactivateRes.status, 200);

      const suspendedLogin = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9123456780', countryCode: '+91', password: 'StudentRecovered@2026' }),
      });
      assert.equal(suspendedLogin.status, 403);
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Schema & Blueprint Completeness Check', () => {
  it('keeps firebase-blueprint.json synchronized with core firestore.rules collections', () => {
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8')
    ) as { firestore: Record<string, unknown> };
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

    const expectedPaths = [
      '/users/{userId}',
      '/users/{userId}/private/{docId}',
      '/admins/{userId}',
      '/teachers/{teacherId}',
      '/branches/{branchId}',
      '/students/{studentId}',
      '/featureConfig/{featureKey}',
      '/accessGrants/{grantId}',
      '/pricingPlans/{planId}',
      '/feeRecords/{recordId}',
      '/announcements/{announcementId}',
      '/publicEnquiries/{enquiryId}',
      '/notifications/{notificationId}',
      '/admissionApplications/{applicationId}',
      '/auditLogs/{logId}',
      '/lectures/{lectureId}',
      '/studyMaterials/{materialId}',
      '/assignments/{assignmentId}',
      '/attendance/{attendanceId}',
      '/questionBanks/{questionId}',
      '/examSessions/{sessionId}',
      '/integrityEvents/{eventId}',
      '/studentProgress/{progressId}',
      '/simulations/{simId}',
      '/simulationObservations/{obsId}',
      '/liveRooms/{roomId}/messages/{msgId}',
      '/campaigns/{campaignId}',
      '/payments/{paymentId}',
    ];

    for (const p of expectedPaths) {
      assert.ok(blueprint.firestore[p], `Missing blueprint collection: ${p}`);
      const collectionRoot = p.split('/')[1];
      assert.match(rules, new RegExp(`match /${collectionRoot}`), `Missing rule match for /${collectionRoot}`);
    }
  });
});

describe('Homepage CMS, Sample Test Grading & Admin Content RBAC', () => {
  it('serves verified public site-data without leaking sample answers, grades sample tests, enforces auth & RBAC on CMS routes', async () => {
    const app = createServerApp({ dbPath: ':memory:' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const resendMock = installResendOtpMock();
    const origFetch = resendMock.origFetch;
    const uploadedPathsToCleanup: string[] = [];

    try {
      // 1. Public site data loads authentic branches, teachers, posters, courses, notices, and questions without correct_idx
      const siteRes = await origFetch(`${baseUrl}/api/public/site-data`);
      assert.equal(siteRes.status, 200);
      const siteText = await siteRes.text();
      assert.ok(!siteText.includes('correct_idx'), 'Public endpoint must never leak answer key');
      assert.ok(!siteText.includes('correctIdx'), 'Public endpoint must never leak correctIdx');

      const siteData = JSON.parse(siteText) as {
        branches: Array<{ id: string; name: string; mapsUrl: string }>;
        contact: { phonePrimary: string; whatsappNumber: string; email: string };
        posters: Array<{ id: string; title: string }>;
        courses: Array<{ id: string; title: string }>;
        teachers: Array<{ id: string; name: string }>;
        videos: Array<{ id: string; title: string }>;
        announcements: Array<{ id: string; title: string }>;
        sampleTestQuestions: Array<{ id: string; subject: string; prompt: string; options: string[] }>;
      };

      assert.ok(siteData.branches.some((b) => b.name.includes('Sobhan')));
      assert.ok(siteData.branches.some((b) => b.name.includes('Allalpatti')));
      assert.equal(siteData.contact.email, 'educationrevolution90@gmail.com');
      assert.ok(siteData.teachers.some((t) => t.name.includes('Chand')));
      assert.ok(siteData.teachers.some((t) => t.name.toLowerCase().includes('yusuf')));
      assert.ok(siteData.posters.some((p) => p.title.includes('Respiration')));
      assert.ok(siteData.courses.length >= 3);
      assert.ok(siteData.videos.length >= 3);
      assert.ok(siteData.announcements.length >= 3);
      assert.ok(siteData.sampleTestQuestions.length >= 5);

      // 2. Sample test grading works server-side and validates input
      const badSampleRes = await origFetch(`${baseUrl}/api/public/sample-test/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentName: 'Test', answers: 'invalid' }),
      });
      assert.equal(badSampleRes.status, 400);

      const sampleAnswers: Record<string, number> = {};
      siteData.sampleTestQuestions.forEach((q) => {
        sampleAnswers[q.id] = 0;
      });
      const sampleRes = await origFetch(`${baseUrl}/api/public/sample-test/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName: 'Aarav Scholar',
          classLevel: 'Class 10',
          answers: sampleAnswers,
        }),
      });
      assert.equal(sampleRes.status, 201);
      const sampleBody = (await sampleRes.json()) as {
        attemptId: string;
        score: number;
        maxScore: number;
        percentage: number;
        results: Array<{ id: string; correctIdx: number; explanation: string; isCorrect: boolean }>;
      };
      assert.ok(sampleBody.attemptId.startsWith('st_attempt_'));
      assert.equal(sampleBody.maxScore, siteData.sampleTestQuestions.length);
      assert.equal(sampleBody.results.length, siteData.sampleTestQuestions.length);
      assert.ok(typeof sampleBody.results[0].correctIdx === 'number');
      assert.ok(sampleBody.results[0].explanation.length > 0);

      // 3. Public enquiry persists board & message cleanly
      const enqRes = await origFetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName: 'Meera Kumari',
          phone: '9876501234',
          program: 'Class 10',
          board: 'CBSE',
          branchName: 'Allalpatti Branch',
          message: 'Looking for afternoon Science batch.',
        }),
      });
      assert.equal(enqRes.status, 201);

      // 4. Student learning-access auth gate rejects unauthenticated
      const unauthLearning = await origFetch(`${baseUrl}/api/student/learning-access`);
      assert.equal(unauthLearning.status, 401);

      // Setup Admin & Student for RBAC checks
      const adminSetup = (await (
        await origFetch(`${baseUrl}/api/auth/admin/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumber: '7319785754',
            countryCode: '+91',
            fullName: 'Super Admin',
            password: 'AdminPass@2026',
            confirmPassword: 'AdminPass@2026',
            bootstrapKey: 'eri_test_bootstrap_key_2026',
          }),
        })
      ).json()) as { token: string };

      const stuReg = await createAndActivateStudentExpress(baseUrl, adminSetup.token, resendMock.emails, {
        fullName: 'Rahul Student',
        phoneNumber: '9800112233',
        email: 'rahul.student@gmail.com',
        guardianName: 'Suresh',
        classId: 'Class 10',
        branchId: 'sobhan',
        password: 'StudentPass@2026',
      });

      // Authenticated student can inspect unlocked modules
      const authLearning = await origFetch(`${baseUrl}/api/student/learning-access`, {
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(authLearning.status, 200);
      const authLearningBody = (await authLearning.json()) as { authorized: boolean; unlockedModules: Array<{ id: string }> };
      assert.equal(authLearningBody.authorized, true);
      assert.ok(authLearningBody.unlockedModules.some((m) => m.id === 'videos'));

      // 5. Unauthenticated & Student tokens blocked on Admin CMS endpoints
      const unauthCms = await origFetch(`${baseUrl}/api/admin/site-config/contact`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'hacked@example.com' }),
      });
      assert.equal(unauthCms.status, 401);

      const studentCms = await origFetch(`${baseUrl}/api/admin/content/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ title: 'Unauthorized Course' }),
      });
      assert.equal(studentCms.status, 403);

      // 6. Admin CMS validation & CRUD updates reflect immediately on public site-data
      const badBranchUrl = await origFetch(`${baseUrl}/api/admin/site-config/branches`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          branches: [
            {
              id: 'sobhan',
              name: 'Sobhan Branch',
              address: 'Sobhan, Darbhanga',
              mapsUrl: 'javascript:alert(1)',
            },
          ],
        }),
      });
      assert.equal(badBranchUrl.status, 400);

      const goodContact = await origFetch(`${baseUrl}/api/admin/site-config/contact`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          phonePrimary: '+91 7319785754',
          whatsappNumber: '917319785754',
          email: 'educationrevolution90@gmail.com',
          youtubeUrl: 'https://youtube.com/@educationrevolutioninstitute',
          instagramUrl: 'https://instagram.com/educationrevolutioninstitute',
        }),
      });
      assert.equal(goodContact.status, 200);

      // Reject non-image data URI upload
      const badPoster = await origFetch(`${baseUrl}/api/admin/content/posters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          title: 'Invalid Script Upload',
          imageBase64: 'data:text/html;base64,PHNjcmlwdD4=',
        }),
      });
      assert.equal(badPoster.status, 400);

      // Valid PNG 1x1 poster upload persists to /uploads/eri_*.png and can be deleted
      const tinyPngBase64 =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const goodPoster = await origFetch(`${baseUrl}/api/admin/content/posters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          title: '2026 Scholarship Notice',
          subtitle: 'Sobhan & Allalpatti Admissions',
          badge: 'Verified Notice',
          imageBase64: tinyPngBase64,
        }),
      });
      assert.equal(goodPoster.status, 201);
      const posterResp = (await goodPoster.json()) as {
        id: string;
        posters: Array<{ id: string; imageUrl: string }>;
      };
      const createdPoster = posterResp.posters.find((p) => p.id === posterResp.id);
      assert.ok(createdPoster && createdPoster.imageUrl.startsWith('/uploads/eri_'));
      uploadedPathsToCleanup.push(path.resolve(process.cwd(), 'public', createdPoster.imageUrl.replace(/^\//, '')));

      const addCourse = await origFetch(`${baseUrl}/api/admin/content/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          tag: 'Class 9',
          title: 'Foundation Science Test Batch',
          boards: 'CBSE | BSEB',
          highlights: ['Weekly MCQ Practice', 'Concept Notes'],
        }),
      });
      assert.equal(addCourse.status, 201);
      const courseResp = (await addCourse.json()) as { id: string };

      const addAnn = await origFetch(`${baseUrl}/api/admin/content/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          title: 'Sunday Science Doubt Clinic',
          category: 'Campus Notice',
          body: 'Open at Sobhan Campus from 8 AM.',
        }),
      });
      assert.equal(addAnn.status, 201);
      const annResp = (await addAnn.json()) as { id: string };

      // Verify public site-data now includes uploaded/created records
      const updatedSite = (await (await origFetch(`${baseUrl}/api/public/site-data`)).json()) as {
        contact: { youtubeUrl: string; instagramUrl: string };
        posters: Array<{ id: string }>;
        courses: Array<{ id: string }>;
        announcements: Array<{ id: string }>;
      };
      assert.equal(updatedSite.contact.youtubeUrl, 'https://youtube.com/@educationrevolutioninstitute');
      assert.ok(updatedSite.posters.some((p) => p.id === posterResp.id));
      assert.ok(updatedSite.courses.some((c) => c.id === courseResp.id));
      assert.ok(updatedSite.announcements.some((a) => a.id === annResp.id));

      // Cleanup deletes via Admin API
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/admin/content/posters/${posterResp.id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${adminSetup.token}` },
          })
        ).status,
        200
      );
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/admin/content/courses/${courseResp.id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${adminSetup.token}` },
          })
        ).status,
        200
      );
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/admin/content/announcements/${annResp.id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${adminSetup.token}` },
          })
        ).status,
        200
      );
    } finally {
      resendMock.restore();
      for (const filePath of uploadedPathsToCleanup) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Integration Security & Provider Verification (Express Parity)', () => {
  it('enforces Resend Email OTP, disabled-by-default Razorpay, Admin health RBAC without Twilio/MSG91, zero secret leaks, LiveKit JWTs, Resend & WhatsApp confirmation, and optional Razorpay orders', async () => {
    const app = createServerApp({ dbPath: ':memory:' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const envKeys = [
      'RESEND_API_KEY',
      'NOTIFY_FROM_EMAIL',
      'ADMIN_ALERT_EMAIL',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'LIVEKIT_URL',
      'LIVEKIT_API_KEY',
      'LIVEKIT_API_SECRET',
      'RAZORPAY_ENABLED',
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
      'GEMINI_API_KEY',
      'ADMIN_BOOTSTRAP_KEY',
    ] as const;
    const savedEnv: Record<string, string | undefined> = {};
    for (const k of envKeys) savedEnv[k] = process.env[k];
    const origFetch = globalThis.fetch;

    try {
      // 1. Even if Razorpay keys are populated, Razorpay stays disabled unless RAZORPAY_ENABLED === 'true'
      delete process.env.RAZORPAY_ENABLED;
      process.env.RAZORPAY_KEY_ID = 'rzp_test_key123';
      process.env.RAZORPAY_KEY_SECRET = 'SECRET_RZP_KEY';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'SECRET_RZP_WEBHOOK';
      process.env.RESEND_API_KEY = 're_SECRET_RESEND_KEY';
      process.env.NOTIFY_FROM_EMAIL = 'noreply@eri.edu.in';
      process.env.ADMIN_ALERT_EMAIL = 'educationrevolution90@gmail.com';
      process.env.WHATSAPP_ACCESS_TOKEN = 'EAAG_SECRET_WA_TOKEN';
      process.env.WHATSAPP_PHONE_NUMBER_ID = '1092837465';
      process.env.LIVEKIT_URL = 'wss://eri-classroom.livekit.cloud';
      process.env.LIVEKIT_API_KEY = 'APILiveKitKey';
      process.env.LIVEKIT_API_SECRET = 'SUPER_SECRET_LIVEKIT_SIGNING_KEY';
      process.env.GEMINI_API_KEY = 'AIza_SECRET_GEMINI';
      process.env.ADMIN_BOOTSTRAP_KEY = 'eri_test_bootstrap_key_2026';

      const smsBlocked = await origFetch(`${baseUrl}/api/auth/student/send-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9876543210', countryCode: '+91', purpose: 'student_register' }),
      });
      assert.equal(smsBlocked.status, 410);

      const caps = (await (await origFetch(`${baseUrl}/api/auth/capabilities`)).json()) as Record<string, unknown>;
      assert.equal(caps.emailOtpEnabled, true);
      assert.equal(caps.emailOtpConfigured, true);
      assert.equal(caps.razorpayEnabled, false);
      assert.equal(caps.livekitEnabled, true);
      assert.ok(!('smsOtpConfigured' in caps));
      assert.ok(!('twilioEnabled' in caps));
      assert.ok(!('msg91Enabled' in caps));

      // Setup Admin and register an international student for RBAC tests
      const adminSetup = (await (
        await origFetch(`${baseUrl}/api/auth/admin/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumber: '7319785754',
            countryCode: '+91',
            fullName: 'Super Admin',
            password: 'AdminPass@2026',
            confirmPassword: 'AdminPass@2026',
            bootstrapKey: 'eri_test_bootstrap_key_2026',
          }),
        })
      ).json()) as { token: string };

      const studentSetup = (await (
        await origFetch(`${baseUrl}/api/auth/international/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            method: 'email',
            fullName: 'Student ProbeCheck',
            email: 'student.probe@example.com',
            country: 'United Kingdom',
            countryCode: '+44',
            phoneNumber: '7700900123',
            classId: 'A-Level',
            subject: 'Biology',
            learningMode: 'Live Interactive Online',
            password: 'StudentPass@2026',
            confirmPassword: 'StudentPass@2026',
          }),
        })
      ).json()) as { token: string; user: { uid: string } };

      // 2. Integration status & Admin health endpoints enforce strict RBAC
      assert.equal((await origFetch(`${baseUrl}/api/integrations/status`)).status, 401);
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/integrations/status`, {
            headers: { Authorization: `Bearer ${studentSetup.token}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/integrations/status`, {
            headers: { Authorization: `Bearer ${adminSetup.token}` },
          })
        ).status,
        200
      );

      assert.equal((await origFetch(`${baseUrl}/api/admin/integrations/health`)).status, 401);
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/admin/integrations/health`, {
            headers: { Authorization: `Bearer ${studentSetup.token}` },
          })
        ).status,
        403
      );

      // Mock outbound provider health & dispatch responses cleanly
      let resendRejectNext = false;
      let waMissingIdNext = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://api.resend.com/domains') {
          return new Response(JSON.stringify({ data: [{ name: 'eri.edu.in', status: 'verified' }] }), { status: 200 });
        }
        if (url === 'https://api.resend.com/emails') {
          if (resendRejectNext) {
            return new Response(JSON.stringify({ message: 'Domain unverified' }), { status: 422 });
          }
          return new Response(JSON.stringify({ id: 're_email_12345' }), { status: 200 });
        }
        if (url.startsWith('https://graph.facebook.com/v21.0/1092837465?')) {
          return new Response(JSON.stringify({ id: '1092837465', verified_name: 'ERI Darbhanga' }), { status: 200 });
        }
        if (url === 'https://graph.facebook.com/v21.0/1092837465/messages') {
          if (waMissingIdNext) {
            return new Response(JSON.stringify({ messaging_product: 'whatsapp' }), { status: 200 });
          }
          return new Response(JSON.stringify({ messages: [{ id: 'wamid.HBgMOTE=' }] }), { status: 200 });
        }
        if (url.startsWith('https://eri-classroom.livekit.cloud')) {
          return new Response('', { status: 200 });
        }
        if (url.startsWith('https://generativelanguage.googleapis.com/')) {
          return new Response(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }] }), { status: 200 });
        }
        if (url.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/')) {
          return new Response(JSON.stringify({ keys: [{ kid: 'k1' }] }), { status: 200 });
        }
        if (url === 'https://api.razorpay.com/v1/orders') {
          return new Response(JSON.stringify({ id: 'order_live_98765', amount: 250000, currency: 'INR' }), { status: 200 });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const probeRes = await origFetch(`${baseUrl}/api/admin/integrations/health/probe`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(probeRes.status, 200);
      const probeText = await probeRes.text();
      assert.ok(!probeText.toLowerCase().includes('twilio'), 'Health response must omit removed Twilio');
      assert.ok(!probeText.toLowerCase().includes('msg91'), 'Health response must omit removed MSG91');
      for (const secret of [
        'SECRET_RZP_KEY',
        'SECRET_RZP_WEBHOOK',
        're_SECRET_RESEND_KEY',
        'EAAG_SECRET_WA_TOKEN',
        'SUPER_SECRET_LIVEKIT_SIGNING_KEY',
        'AIza_SECRET_GEMINI',
      ]) {
        assert.ok(!probeText.includes(secret), `Health response leaked secret: ${secret}`);
      }
      const probeBody = JSON.parse(probeText) as {
        overall: string;
        services: Array<{ id: string; enabled: boolean; operational: string }>;
      };
      assert.equal(probeBody.services.find((s) => s.id === 'razorpay')?.operational, 'disabled');
      assert.equal(probeBody.services.find((s) => s.id === 'resend')?.operational, 'operational');
      assert.equal(probeBody.services.find((s) => s.id === 'whatsapp')?.operational, 'operational');
      assert.equal(probeBody.services.find((s) => s.id === 'livekit')?.operational, 'operational');

      // 3. Resend test email verifies provider ID and fails honestly on rejection
      const emailOk = await origFetch(`${baseUrl}/api/admin/email/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(emailOk.status, 200);
      assert.equal(((await emailOk.json()) as { sent: boolean; messageId: string }).messageId, 're_email_12345');

      resendRejectNext = true;
      const emailFail = await origFetch(`${baseUrl}/api/admin/email/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(emailFail.status, 502);
      resendRejectNext = false;

      // 4. WhatsApp dispatch restricted to staff/admin & validates confirmed message ID
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/whatsapp/dispatch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentSetup.token}` },
            body: JSON.stringify({ toPhone: '9835244120', message: 'Unauthorized test' }),
          })
        ).status,
        403
      );

      waMissingIdNext = true;
      const waMissing = await origFetch(`${baseUrl}/api/whatsapp/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ toPhone: '919835244120', message: 'Class update' }),
      });
      assert.equal(waMissing.status, 502);
      waMissingIdNext = false;

      const waOk = await origFetch(`${baseUrl}/api/whatsapp/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ toPhone: '919835244120', message: 'Class update' }),
      });
      assert.equal(waOk.status, 200);
      assert.equal(((await waOk.json()) as { messageId: string }).messageId, 'wamid.HBgMOTE=');

      // 5. LiveKit token minting enforces auth and assigns host vs student publish privileges
      assert.equal(
        (
          await origFetch(`${baseUrl}/api/livekit/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomName: 'bio-room' }),
          })
        ).status,
        401
      );

      const lkAdminRes = await origFetch(`${baseUrl}/api/livekit/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ roomName: 'bio-room' }),
      });
      assert.equal(lkAdminRes.status, 200);
      const lkAdmin = (await lkAdminRes.json()) as { token: string; canPublish: boolean; url: string };
      assert.equal(lkAdmin.canPublish, true);
      assert.equal(lkAdmin.url, 'wss://eri-classroom.livekit.cloud');

      // Verify HS256 JWT signature and claims
      const [hB64, pB64, sigB64] = lkAdmin.token.split('.');
      const expectedSig = crypto
        .createHmac('sha256', process.env.LIVEKIT_API_SECRET!)
        .update(`${hB64}.${pB64}`)
        .digest('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
      assert.equal(sigB64, expectedSig);
      const lkAdminClaims = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8')) as {
        iss: string;
        video: { room: string; canPublish: boolean };
      };
      assert.equal(lkAdminClaims.iss, 'APILiveKitKey');
      assert.equal(lkAdminClaims.video.room, 'bio-room');
      assert.equal(lkAdminClaims.video.canPublish, true);

      const lkStudent = (await (
        await origFetch(`${baseUrl}/api/livekit/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentSetup.token}` },
          body: JSON.stringify({ roomName: 'bio-room' }),
        })
      ).json()) as { token: string; canPublish: boolean };
      assert.equal(lkStudent.canPublish, false);

      // 6. Optional Razorpay stays 503 when disabled, works when RAZORPAY_ENABLED === 'true'
      const rzpDisabledRes = await origFetch(`${baseUrl}/api/payments/razorpay/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentSetup.token}` },
        body: JSON.stringify({ amountInr: 2500 }),
      });
      assert.equal(rzpDisabledRes.status, 503);

      process.env.RAZORPAY_ENABLED = 'true';
      const rzpCreateRes = await origFetch(`${baseUrl}/api/payments/razorpay/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentSetup.token}` },
        body: JSON.stringify({ amountInr: 2500 }),
      });
      assert.equal(rzpCreateRes.status, 200);
      const rzpOrder = (await rzpCreateRes.json()) as { order: { id: string; amount: number } };
      assert.equal(rzpOrder.order.id, 'order_live_98765');

      const badPayVerify = await origFetch(`${baseUrl}/api/payments/razorpay/verify-signature`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentSetup.token}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_live_98765',
          razorpay_payment_id: 'pay_test_1',
          razorpay_signature: 'forged_sig',
        }),
      });
      assert.equal(badPayVerify.status, 401);

      const goodPaySig = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
        .update('order_live_98765|pay_test_1')
        .digest('hex');
      const goodPayVerify = await origFetch(`${baseUrl}/api/payments/razorpay/verify-signature`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentSetup.token}` },
        body: JSON.stringify({
          razorpay_order_id: 'order_live_98765',
          razorpay_payment_id: 'pay_test_1',
          razorpay_signature: goodPaySig,
        }),
      });
      assert.equal(goodPayVerify.status, 200);

      const webhookPayload = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_test_1', order_id: 'order_live_98765' } } },
      });
      const webhookSig = crypto
        .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
        .update(webhookPayload)
        .digest('hex');
      const webhookOk = await origFetch(`${baseUrl}/api/payments/razorpay/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': webhookSig },
        body: webhookPayload,
      });
      assert.equal(webhookOk.status, 200);
    } finally {
      globalThis.fetch = origFetch;
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Master Upgrade Phase 1 — Branch Manager RBAC, Email OTP Activation, Safe Backup & Feature Flags', () => {
  it('enforces branch_manager scope, Email OTP staff & student activation, safe DB backup, and 13-module feature flags', async () => {
    const tmpDbPath = path.join(os.tmpdir(), `eri-phase1-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      // 1. Setup Super Admin
      const setupRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir Super Admin',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(setupRes.status, 201);
      const adminData = (await setupRes.json()) as { token: string };

      // 2. Reject manual admin password or issueTemporaryPassword on /api/admin/staff
      const badStaff = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminData.token}` },
        body: JSON.stringify({
          role: 'branch_manager',
          fullName: 'Manual Pass Manager',
          phoneNumber: '9822200001',
          email: 'manual@eri.edu.in',
          branchId: 'allalpatti',
          password: 'AdminChosenPassword@1',
        }),
      });
      assert.equal(badStaff.status, 400);

      const badTempStaff = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminData.token}` },
        body: JSON.stringify({
          role: 'branch_manager',
          fullName: 'Temp Pass Manager',
          phoneNumber: '9822200002',
          email: 'temp@eri.edu.in',
          branchId: 'allalpatti',
          issueTemporaryPassword: true,
        }),
      });
      assert.equal(badTempStaff.status, 400);

      // 3. Pre-register Allalpatti Branch Manager (pending_activation -> Gmail OTP -> sets own password)
      const staffRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminData.token}` },
        body: JSON.stringify({
          role: 'branch_manager',
          fullName: 'Allalpatti Manager',
          phoneNumber: '9822200011',
          email: 'manager.allalpatti@eri.edu.in',
          branchId: 'allalpatti',
        }),
      });
      assert.equal(staffRes.status, 201);
      const staffJson = (await staffRes.json()) as {
        activationStatus: string;
        staff: { uid: string; role: string; branchId: string };
      };
      assert.ok(!('temporaryPassword' in staffJson));
      assert.equal(staffJson.activationStatus, 'pending_activation');
      assert.equal(staffJson.staff.role, 'branch_manager');
      assert.equal(staffJson.staff.branchId, 'allalpatti');

      await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9822200011',
        password: 'ManagerInitialPass@2026',
      });

      // 4. Branch Manager unverified mobile is rejected; email + password succeeds (zero OTP) -> changes password -> old token revoked
      const unverifiedMgrMobile = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '9822200011',
          countryCode: '+91',
          password: 'ManagerInitialPass@2026',
          roleHint: 'admin',
        }),
      });
      assert.equal(unverifiedMgrMobile.status, 403);
      assert.equal(((await unverifiedMgrMobile.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

      const mgrLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'manager.allalpatti@eri.edu.in',
          password: 'ManagerInitialPass@2026',
          roleHint: 'admin',
        }),
      });
      assert.equal(mgrLoginRes.status, 200);
      const mgrLogin = (await mgrLoginRes.json()) as { token: string; user: { role: string } };
      assert.equal(mgrLogin.user.role, 'branch_manager');

      const chPwdRes = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrLogin.token}` },
        body: JSON.stringify({
          currentPassword: 'ManagerInitialPass@2026',
          newPassword: 'ManagerNewPass@2026',
          confirmPassword: 'ManagerNewPass@2026',
        }),
      });
      assert.equal(chPwdRes.status, 200);
      const chPwd = (await chPwdRes.json()) as { token: string };

      // Old token revoked
      assert.equal(
        (await fetch(`${baseUrl}/api/admin/students`, { headers: { Authorization: `Bearer ${mgrLogin.token}` } })).status,
        401
      );
      const mgrToken = chPwd.token;

      // 5. Pre-register & activate 1 Sobhan student & 1 Allalpatti student
      const sobhanStu = await createAndActivateStudentExpress(baseUrl, adminData.token, resendMock.emails, {
        fullName: 'Sobhan Student',
        phoneNumber: '9800000001',
        email: 'sobhan.student@gmail.com',
        guardianName: 'Guardian Sobhan',
        classId: 'Class 12',
        branchId: 'sobhan',
        password: 'StudentPass@2026',
      });

      const allalStu = await createAndActivateStudentExpress(baseUrl, adminData.token, resendMock.emails, {
        fullName: 'Allalpatti Student',
        phoneNumber: '9800000002',
        email: 'allalpatti.student@gmail.com',
        guardianName: 'Guardian Allalpatti',
        classId: 'Class 10',
        branchId: 'allalpatti',
        password: 'StudentPass@2026',
      });

      // Submit branch enquiries to populate branch-scoped admin notifications
      await fetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName: 'Sobhan Prospect',
          phone: '9800001001',
          program: 'Class 12',
          branchName: 'Sobhan Branch',
        }),
      });
      await fetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName: 'Allalpatti Prospect',
          phone: '9800001002',
          program: 'Class 10',
          branchName: 'Allalpatti Branch',
        }),
      });

      // 6. Verify Allalpatti branch_manager only sees Allalpatti records & gets 403 on cross-branch or Super-Admin-only endpoints
      const mgrStuRes = await fetch(`${baseUrl}/api/admin/students`, {
        headers: { Authorization: `Bearer ${mgrToken}` },
      });
      assert.equal(mgrStuRes.status, 200);
      const mgrStudents = (await mgrStuRes.json()) as { students: Array<{ student_id: string; branch_id: string }> };
      assert.equal(mgrStudents.students.length, 1);
      assert.equal(mgrStudents.students[0].student_id, allalStu.studentId);

      const mgrNotifRes = await fetch(`${baseUrl}/api/admin/notifications`, {
        headers: { Authorization: `Bearer ${mgrToken}` },
      });
      assert.equal(mgrNotifRes.status, 200);
      const mgrNotifs = (await mgrNotifRes.json()) as { notifications: Array<{ branch_id: string }> };
      assert.ok(mgrNotifs.notifications.length >= 1);
      assert.ok(mgrNotifs.notifications.every((n) => n.branch_id === 'allalpatti'));

      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/students/${sobhanStu.studentId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
            body: JSON.stringify({ admissionStatus: 'Admitted' }),
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/students/${allalStu.studentId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
            body: JSON.stringify({ branchId: 'sobhan' }),
          })
        ).status,
        403
      );
      assert.equal((await fetch(`${baseUrl}/api/admin/staff`, { headers: { Authorization: `Bearer ${mgrToken}` } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/admin/backup`, { headers: { Authorization: `Bearer ${mgrToken}` } })).status, 403);
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/feature-flags`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
            body: JSON.stringify({ featureKey: 'notes', mode: 'paid', enabled: true }),
          })
        ).status,
        403
      );

      // 7. Super Admin Backup exports non-secret snapshot (zero password hashes, tokens, otp_challenges)
      const backupRes = await fetch(`${baseUrl}/api/admin/backup`, {
        headers: { Authorization: `Bearer ${adminData.token}` },
      });
      assert.equal(backupRes.status, 200);
      const backupJson = (await backupRes.json()) as { schemaVersion: string; tables: Record<string, unknown[]> };
      const tablesText = JSON.stringify(backupJson.tables);
      assert.ok(!tablesText.includes('password_hash'));
      assert.ok(!tablesText.includes('$pbkdf2-sha256$'));
      assert.ok(!tablesText.includes('token_hash'));
      assert.ok(!tablesText.includes('otp_challenges'));
      assert.ok(Array.isArray(backupJson.tables.students));
      assert.equal(backupJson.tables.students.length, 2);

      // 8. 13-Module Feature Flags & Visibility Rules CRUD
      const flagsRes = await fetch(`${baseUrl}/api/feature-flags`);
      assert.equal(flagsRes.status, 200);
      const flagsInitial = (await flagsRes.json()) as { flags: Array<{ featureKey: string }> };
      assert.equal(flagsInitial.flags.length, 13);

      const updateFlagRes = await fetch(`${baseUrl}/api/admin/feature-flags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminData.token}` },
        body: JSON.stringify({
          featureKey: 'virtual_labs',
          mode: 'paid',
          enabled: true,
          visibilityRules: { classes: ['Class 11', 'Class 12'], boards: ['CBSE'], branches: ['sobhan'], batches: [] },
        }),
      });
      assert.equal(updateFlagRes.status, 200);
      const updatedFlagsBody = (await updateFlagRes.json()) as {
        flags: Array<{ featureKey: string; mode: string; visibilityRules: { classes: string[]; branches: string[] } }>;
      };
      const labsFlag = updatedFlagsBody.flags.find((f) => f.featureKey === 'virtual_labs');
      assert.equal(labsFlag?.mode, 'paid');
      assert.deepEqual(labsFlag?.visibilityRules.classes, ['Class 11', 'Class 12']);
      assert.deepEqual(labsFlag?.visibilityRules.branches, ['sobhan']);
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});

describe('Express ERP Stage 3 — Attendance Audit & Immutable Fee Ledger', () => {
  it('logs attendance status edits, serves attendance reports with branch guards, tracks overdue invoices, creates distinct receipts per partial payment, deduplicates idempotency keys, and enforces strict fee RBAC', async () => {
    const tmpDbPath = `/tmp/eri_stage3_${Date.now()}_${Math.random().toString(16).slice(2)}.sqlite`;
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      const adminRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Stage 3 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'Stage3Admin#Password',
          confirmPassword: 'Stage3Admin#Password',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(adminRes.status, 201);
      const { token: adminToken } = (await adminRes.json()) as { token: string };

      // Pre-register & activate Sobhan Teacher
      const tchRes = await fetch(`${baseUrl}/api/admin/teachers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Prof. Stage3 Bio',
          email: 't3@eri.edu.in',
          phoneNumber: '9835201001',
          countryCode: '+91',
          subject: 'Biology',
          branchId: 'sobhan',
        }),
      });
      assert.equal(tchRes.status, 201);
      const { token: teacherToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835201001',
        email: 't3@eri.edu.in',
        password: 'Stage3Teacher#Pass1',
      });

      // Create Student 1 (Sobhan) & Student 2 (Allalpatti)
      const stu1Res = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Sita Sobhan',
          email: 'sita3@eri.edu.in',
          phoneNumber: '9835201002',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 3000,
          paidAmount: 0,
        }),
      });
      assert.equal(stu1Res.status, 201);
      const stu1 = (await stu1Res.json()) as { studentId: string };
      const { token: stu1Token } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835201002',
        email: 'sita3@eri.edu.in',
        password: 'SitaStage3#Password1',
      });

      const stu2Res = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Rohan Allalpatti',
          email: 'rohan3@eri.edu.in',
          phoneNumber: '9835201003',
          countryCode: '+91',
          branchId: 'allalpatti',
          classId: 'Class 12',
          batchId: 'Bio-B',
          feeAmount: 4000,
          paidAmount: 1000,
        }),
      });
      assert.equal(stu2Res.status, 201);
      const stu2 = (await stu2Res.json()) as { studentId: string };

      // 1. Attendance mark then edit -> triggers ATTENDANCE_RECORD_EDITED audit log
      const att1 = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify({
          dateKey: '2026-11-10',
          batchId: 'Bio-A',
          branchId: 'sobhan',
          records: [{ studentId: stu1.studentId, studentName: 'Sita Sobhan', status: 'Present' }],
        }),
      });
      assert.equal(att1.status, 200);
      assert.equal(((await att1.json()) as { editedCount: number }).editedCount, 0);

      const att2 = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify({
          dateKey: '2026-11-10',
          batchId: 'Bio-A',
          branchId: 'sobhan',
          records: [{ studentId: stu1.studentId, studentName: 'Sita Sobhan', status: 'Late' }],
        }),
      });
      assert.equal(att2.status, 200);
      assert.equal(((await att2.json()) as { editedCount: number }).editedCount, 1);

      const logsRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(logsRes.status, 200);
      const logsJson = (await logsRes.json()) as { logs: Array<{ action: string }> };
      assert.ok(logsJson.logs.some((l) => l.action === 'ATTENDANCE_RECORD_EDITED'));

      // Attendance report & cross-branch block
      const crossBranchAtt = await fetch(`${baseUrl}/api/attendance/report?branchId=allalpatti`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
      assert.equal(crossBranchAtt.status, 403);

      const attRepRes = await fetch(`${baseUrl}/api/attendance/report?month=2026-11&batchId=Bio-A`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
      assert.equal(attRepRes.status, 200);
      const attRep = (await attRepRes.json()) as {
        summary: { totalRecords: number; overallPct: number };
        studentSummary: Array<{ studentId: string; late: number; attendancePct: number }>;
      };
      assert.equal(attRep.summary.totalRecords, 1);
      assert.equal(attRep.summary.overallPct, 100);
      assert.equal(attRep.studentSummary[0].studentId, stu1.studentId);
      assert.equal(attRep.studentSummary[0].late, 1);

      // 2. Past-due invoice -> status 'Overdue'
      const overdueInvRes = await fetch(`${baseUrl}/api/fees/ledger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          studentId: stu1.studentId,
          billingLabel: 'November Lab Fee',
          baseAmount: 2000,
          discountAmount: 0,
          paidAmount: 0,
          dueDate: '2026-01-01',
        }),
      });
      assert.equal(overdueInvRes.status, 201);
      const overdueInv = (await overdueInvRes.json()) as { entry: { ledgerId: string; status: string; isOverdue: boolean } };
      assert.equal(overdueInv.entry.status, 'Overdue');
      assert.equal(overdueInv.entry.isOverdue, true);

      const overdueListRes = await fetch(`${baseUrl}/api/fees/ledger?status=Overdue`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(overdueListRes.status, 200);
      const overdueList = (await overdueListRes.json()) as {
        entries: Array<{ ledgerId: string }>;
        summary: { overdueCount: number; overdueAmount: number };
      };
      assert.ok(overdueList.entries.some((e) => e.ledgerId === overdueInv.entry.ledgerId));
      assert.ok(overdueList.summary.overdueCount >= 1);

      // 3. Two partial payments -> two distinct immutable receipts + idempotency key deduplication
      const p1Res = await fetch(`${baseUrl}/api/fees/ledger/${encodeURIComponent(overdueInv.entry.ledgerId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          addPaymentAmount: 700,
          paymentMethod: 'UPI / QR',
          referenceNo: 'UTR-STAGE3-01',
          idempotencyKey: 'idem-stage3-pay-1',
        }),
      });
      assert.equal(p1Res.status, 200);
      const p1Json = (await p1Res.json()) as {
        entry: { paidAmount: number; dueAmount: number };
        receipt: { receiptNo: string };
        deduplicated: boolean;
      };
      assert.ok(!p1Json.deduplicated);
      assert.equal(p1Json.entry.paidAmount, 700);

      // Replay identical idempotencyKey -> must deduplicate cleanly
      const p1Replay = await fetch(`${baseUrl}/api/fees/ledger/${encodeURIComponent(overdueInv.entry.ledgerId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          addPaymentAmount: 700,
          paymentMethod: 'UPI / QR',
          referenceNo: 'UTR-STAGE3-01',
          idempotencyKey: 'idem-stage3-pay-1',
        }),
      });
      assert.equal(p1Replay.status, 200);
      const p1ReplayJson = (await p1Replay.json()) as { deduplicated: boolean; entry: { paidAmount: number } };
      assert.equal(p1ReplayJson.deduplicated, true);
      assert.equal(p1ReplayJson.entry.paidAmount, 700);

      const p2Res = await fetch(`${baseUrl}/api/fees/ledger/${encodeURIComponent(overdueInv.entry.ledgerId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          addPaymentAmount: 800,
          paymentMethod: 'Cash / Counter',
          idempotencyKey: 'idem-stage3-pay-2',
        }),
      });
      assert.equal(p2Res.status, 200);
      const p2Json = (await p2Res.json()) as {
        entry: { paidAmount: number; dueAmount: number };
        receipt: { receiptNo: string };
      };
      assert.equal(p2Json.entry.paidAmount, 1500);
      assert.equal(p2Json.entry.dueAmount, 500);
      assert.notEqual(p1Json.receipt.receiptNo, p2Json.receipt.receiptNo);

      const txRes = await fetch(`${baseUrl}/api/fees/transactions?studentId=${encodeURIComponent(stu1.studentId)}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(txRes.status, 200);
      const txJson = (await txRes.json()) as { transactions: Array<{ amount: number; receiptNo: string }> };
      assert.equal(txJson.transactions.length, 2);

      const feeRepRes = await fetch(`${baseUrl}/api/fees/report`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(feeRepRes.status, 200);
      const feeRepJson = (await feeRepRes.json()) as {
        overdueInvoices: Array<{ ledgerId: string }>;
        totals: { totalCollectedInRange: number };
      };
      assert.ok(feeRepJson.overdueInvoices.some((e) => e.ledgerId === overdueInv.entry.ledgerId));
      assert.equal(feeRepJson.totals.totalCollectedInRange, 2500);

      // 4. Teacher & Student Receipt/Fee RBAC
      assert.equal(
        (await fetch(`${baseUrl}/api/fees/transactions`, { headers: { Authorization: `Bearer ${teacherToken}` } })).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/fees/receipts/${encodeURIComponent(p1Json.receipt.receiptNo)}`, {
            headers: { Authorization: `Bearer ${teacherToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/fees/report`, { headers: { Authorization: `Bearer ${teacherToken}` } })).status,
        403
      );

      // Student 1 can view own receipt, gets 403 on Student 2's receipt
      const ownReceiptRes = await fetch(`${baseUrl}/api/fees/receipts/${encodeURIComponent(p1Json.receipt.receiptNo)}`, {
        headers: { Authorization: `Bearer ${stu1Token}` },
      });
      assert.equal(ownReceiptRes.status, 200);

      const stu2TxRes = await fetch(`${baseUrl}/api/fees/transactions?studentId=${encodeURIComponent(stu2.studentId)}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const stu2Tx = (await stu2TxRes.json()) as { transactions: Array<{ receiptNo: string }> };
      const otherReceiptRes = await fetch(
        `${baseUrl}/api/fees/receipts/${encodeURIComponent(stu2Tx.transactions[0].receiptNo)}`,
        { headers: { Authorization: `Bearer ${stu1Token}` } }
      );
      assert.equal(otherReceiptRes.status, 403);
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});


describe('Master Upgrade Phase 2: Enquiry CRM, Student Lifecycle, Batches & Fee Ledger', () => {
  it('supports extended enquiry CRM, duplicate detection, batch capacity warnings, manual student onboarding, and partial/full fee ledger accounting', async () => {
    const app = createServerApp({ dbPath: ':memory:' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      // Setup Super Admin & Branch Manager
      const adminSetup = (await (
        await fetch(`${baseUrl}/api/auth/admin/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumber: '7319785754',
            countryCode: '+91',
            fullName: 'Chand Sir HQ',
            password: 'AdminPass@2026',
            confirmPassword: 'AdminPass@2026',
            bootstrapKey: 'eri_test_bootstrap_key_2026',
          }),
        })
      ).json()) as { token: string };

      const mgrRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          role: 'branch_manager',
          fullName: 'Allalpatti Manager',
          phoneNumber: '9822211122',
          email: 'mgr.phase2@eri.edu.in',
          branchId: 'allalpatti',
        }),
      });
      assert.equal(mgrRes.status, 201);
      const mgrActivated = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9822211122',
        password: 'MgrPhase2Pass@2026',
      });
      const mgrChanged = { token: mgrActivated.token };

      // 1. Extended enquiry with "Other" board & location + duplicate phone detection
      const enq1 = await fetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName: 'Karan Thakur',
          guardianName: 'Rajesh Thakur',
          phone: '9835211223',
          program: 'Class 12 Biology',
          board: 'Other',
          otherBoard: 'Bihar Board (BSEB)',
          district: 'Darbhanga',
          state: 'Bihar',
          subjects: ['Biology', 'Chemistry'],
          branchName: 'Sobhan Branch',
          studyMode: 'Offline Classroom',
        }),
      });
      assert.equal(enq1.status, 201);
      const enq1Data = (await enq1.json()) as { enquiryId: string; duplicateDetected: boolean };
      assert.equal(enq1Data.duplicateDetected, false);

      // Second distinct enquiry sharing same phone -> flagged duplicateDetected: true
      const enq2 = await fetch(`${baseUrl}/api/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName: 'Karan Thakur Brother',
          guardianName: 'Rajesh Thakur',
          phone: '9835211223',
          program: 'Class 10 Foundation',
          board: 'CBSE',
          branchName: 'Sobhan Branch',
          studyMode: 'Offline Classroom',
        }),
      });
      assert.equal(enq2.status, 201);
      const enq2Data = (await enq2.json()) as { enquiryId: string; duplicateDetected: boolean };
      assert.equal(enq2Data.duplicateDetected, true);

      // 2. Enquiry CRM listing, follow-up update, branch isolation, and conversion
      const crmList = (await (
        await fetch(`${baseUrl}/api/admin/enquiries`, {
          headers: { Authorization: `Bearer ${adminSetup.token}` },
        })
      ).json()) as { enquiries: Array<{ enquiryId: string; board: string; district: string; duplicateDetected: boolean }> };
      const firstCrm = crmList.enquiries.find((e) => e.enquiryId === enq1Data.enquiryId);
      assert.equal(firstCrm?.board, 'Bihar Board (BSEB)');
      assert.equal(firstCrm?.district, 'Darbhanga');
      assert.equal(firstCrm?.duplicateDetected, true);

      // Allalpatti branch manager cannot edit Sobhan enquiry (403)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/enquiries/${enq1Data.enquiryId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrChanged.token}` },
            body: JSON.stringify({ admissionStatus: 'Contacted' }),
          })
        ).status,
        403
      );

      const patchEnq = await fetch(`${baseUrl}/api/admin/enquiries/${enq1Data.enquiryId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          admissionStatus: 'Follow-up',
          followUpDate: '2026-12-10',
          followUpNotes: 'Parent visiting campus Saturday',
        }),
      });
      assert.equal(patchEnq.status, 200);

      // 3. Create Batch with capacity 1, convert enquiry -> fills batch, then manual student triggers capacity warning
      const batchCreate = await fetch(`${baseUrl}/api/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          name: 'Bio-Honors-1',
          branchId: 'sobhan',
          classLevel: 'Class 12',
          board: 'BSEB',
          subjects: ['Biology'],
          capacity: 1,
        }),
      });
      assert.equal(batchCreate.status, 201);
      const batchCreated = (await batchCreate.json()) as { batch: { batchId: string; capacity: number } };

      const convRes = await fetch(`${baseUrl}/api/admin/enquiries/${enq1Data.enquiryId}/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ branchId: 'sobhan', classId: 'Class 12', batchId: 'Bio-Honors-1' }),
      });
      assert.equal(convRes.status, 201);
      const convJson = (await convRes.json()) as { studentId: string; batchCapacityWarning: string | null };
      assert.equal(convJson.batchCapacityWarning, null);

      // Delete the second duplicate enquiry
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/enquiries/${enq2Data.enquiryId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${adminSetup.token}` },
          })
        ).status,
        200
      );

      // Verify batch is now full
      const batchesAfter = (await (await fetch(`${baseUrl}/api/batches`)).json()) as {
        batches: Array<{ batchId: string; enrolledCount: number; seatsRemaining: number; isFull: boolean }>;
      };
      const honorsBatch = batchesAfter.batches.find((b) => b.batchId === batchCreated.batch.batchId);
      assert.equal(honorsBatch?.enrolledCount, 1);
      assert.equal(honorsBatch?.seatsRemaining, 0);
      assert.equal(honorsBatch?.isFull, true);

      // 4. Fee Plans CRUD (Super Admin only)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/fees/plans`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrChanged.token}` },
            body: JSON.stringify({ name: 'Unauthorized Plan', branchId: 'allalpatti', classLevel: 'Class 10', frequency: 'Monthly', amount: 1500 }),
          })
        ).status,
        403
      );

      const planRes = await fetch(`${baseUrl}/api/fees/plans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          name: 'Class 12 Quarterly Plan',
          branchId: 'sobhan',
          classLevel: 'Class 12',
          frequency: 'Quarterly',
          amount: 6000,
        }),
      });
      assert.equal(planRes.status, 201);
      const planJson = (await planRes.json()) as { plan: { planId: string } };

      // 5. Manual student creation rejects admin-supplied password, issues CSPRNG temp password + batchCapacityWarning
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/students`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
            body: JSON.stringify({
              fullName: 'Bad Manual Student',
              phoneNumber: '9800011223',
              branchId: 'sobhan',
              classId: 'Class 12',
              batchId: 'Bio-Honors-1',
              password: 'AdminShouldNeverSetThis@1',
            }),
          })
        ).status,
        400
      );

      const manualStuRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          fullName: 'Aarav Manual',
          guardianName: 'Suresh Manual',
          phoneNumber: '9835299887',
          email: 'aarav.manual@gmail.com',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-Honors-1',
          board: 'CBSE',
          district: 'Darbhanga',
          state: 'Bihar',
          subjects: ['Biology', 'Physics'],
          feePlanId: planJson.plan.planId,
          feeAmount: 6000,
          discountAmount: 1000,
          discountReason: 'Merit Scholarship',
          paidAmount: 2000,
        }),
      });
      assert.equal(manualStuRes.status, 201);
      const manualStu = (await manualStuRes.json()) as {
        studentId: string;
        admissionNumber: string;
        activationStatus: string;
        batchCapacityWarning: string | null;
      };
      assert.ok(manualStu.admissionNumber.startsWith('ERI-ADM-'));
      assert.equal(manualStu.activationStatus, 'pending_activation');
      assert.ok(!('temporaryPassword' in manualStu));
      assert.ok(manualStu.batchCapacityWarning?.includes('Bio-Honors-1'));

      // Student activates account via Gmail OTP & signs in with mobile + password (zero OTP)
      await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835299887',
        password: 'AaravOwnPass@2026',
      });
      const stuChangeRes = (await (
        await fetch(`${baseUrl}/api/auth/student/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phoneNumber: '9835299887', countryCode: '+91', password: 'AaravOwnPass@2026' }),
        })
      ).json()) as { token: string };

      // 6. Fee Ledger partial -> paid transition, student balance recalculation & RBAC
      const stuLedgerRes = await fetch(`${baseUrl}/api/fees/ledger`, {
        headers: { Authorization: `Bearer ${stuChangeRes.token}` },
      });
      assert.equal(stuLedgerRes.status, 200);
      const stuLedger = (await stuLedgerRes.json()) as {
        entries: Array<{ ledgerId: string; studentId: string; netAmount: number; paidAmount: number; dueAmount: number; status: string }>;
      };
      assert.equal(stuLedger.entries.length, 1);
      assert.equal(stuLedger.entries[0].netAmount, 5000);
      assert.equal(stuLedger.entries[0].paidAmount, 2000);
      assert.equal(stuLedger.entries[0].dueAmount, 3000);
      assert.equal(stuLedger.entries[0].status, 'Partial');

      // Record remaining 3000 counter payment
      const payPatch = await fetch(`${baseUrl}/api/fees/ledger/${stuLedger.entries[0].ledgerId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({ addPaymentAmount: 3000, paymentMethod: 'UPI' }),
      });
      assert.equal(payPatch.status, 200);
      const payPatchJson = (await payPatch.json()) as {
        entry: { status: string; dueAmount: number; receiptNo: string };
        studentFees: { feeStatus: string; feePaid: number; feeDue: number };
      };
      assert.equal(payPatchJson.entry.status, 'Paid');
      assert.equal(payPatchJson.entry.dueAmount, 0);
      assert.ok(payPatchJson.entry.receiptNo.startsWith('#ERI-'));
      assert.equal(payPatchJson.studentFees.feeStatus, 'Paid');
      assert.equal(payPatchJson.studentFees.feePaid, 5000);
      assert.equal(payPatchJson.studentFees.feeDue, 0);

      // Soft-archive student -> session revoked (401)
      const archiveRes = await fetch(`${baseUrl}/api/admin/students/${manualStu.studentId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(archiveRes.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/student/me`, { headers: { Authorization: `Bearer ${stuChangeRes.token}` } })).status,
        401
      );
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Master Upgrade Phase 3: Admin Analytics, Teacher Zero-Financial Privacy, Attendance & Student Visibility Rules', () => {
  it('enforces analytics RBAC, zero financial leakage in teacher APIs, idempotent attendance marking, and student feature visibility rules', async () => {
    const app = createServerApp({ dbPath: ':memory:' });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      // 1. Setup Super Admin, Sobhan Teacher, Allalpatti Branch Manager
      const adminSetup = (await (
        await fetch(`${baseUrl}/api/auth/admin/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumber: '7319785754',
            countryCode: '+91',
            fullName: 'Chand Sir HQ',
            password: 'AdminPass@2026',
            confirmPassword: 'AdminPass@2026',
            bootstrapKey: 'eri_test_bootstrap_key_2026',
          }),
        })
      ).json()) as { token: string };

      const mgrRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          role: 'branch_manager',
          fullName: 'Allalpatti Branch Mgr',
          phoneNumber: '9822233344',
          email: 'mgr.p3@eri.edu.in',
          branchId: 'allalpatti',
        }),
      });
      assert.equal(mgrRes.status, 201);
      const mgrToken = (
        await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
          phoneNumber: '9822233344',
          password: 'MgrP3Pass@2026',
        })
      ).token;

      const teacherCreated = (await (
        await fetch(`${baseUrl}/api/admin/staff`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
          body: JSON.stringify({
            role: 'teacher',
            fullName: 'Prof. Vivek P3',
            phoneNumber: '9833344455',
            email: 'vivek.p3@eri.edu.in',
            subject: 'Chemistry',
            branchId: 'sobhan',
          }),
        })
      ).json()) as { staff: { uid: string } };
      const teacherToken = (
        await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
          phoneNumber: '9833344455',
          password: 'TeacherP3Pass@2026',
        })
      ).token;

      // 2. Create Sobhan Batch assigned to teacher + Sobhan & Allalpatti students with real fee entries
      const batchRes = await fetch(`${baseUrl}/api/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          name: 'Chem-P3-Morning',
          branchId: 'sobhan',
          classLevel: 'Class 12',
          board: 'CBSE',
          subjects: ['Chemistry'],
          teacherUid: teacherCreated.staff.uid,
          teacherName: 'Prof. Vivek P3',
          capacity: 25,
        }),
      });
      assert.equal(batchRes.status, 201);
      const batchJson = (await batchRes.json()) as { batch: { batchId: string } };

      const s1Create = await createAndActivateStudentExpress(baseUrl, adminSetup.token, resendMock.emails, {
        fullName: 'Neha Sobhan',
        phoneNumber: '9800110011',
        email: 'neha.sobhan@gmail.com',
        branchId: 'sobhan',
        classId: 'Class 12',
        batchId: batchJson.batch.batchId,
        board: 'CBSE',
        feeAmount: 5000,
        discountAmount: 500,
        paidAmount: 2000,
        password: 'NehaOwnPass@2026',
      });
      const s1Token = s1Create.token;

      const s2Create = await createAndActivateStudentExpress(baseUrl, adminSetup.token, resendMock.emails, {
        fullName: 'Rohan Allalpatti',
        phoneNumber: '9800110022',
        email: 'rohan.allalpatti@gmail.com',
        branchId: 'allalpatti',
        classId: 'Class 10',
        batchId: 'Allal-10',
        board: 'CBSE',
        feeAmount: 3000,
        paidAmount: 3000,
        password: 'RohanOwnPass@2026',
      });
      const s2Token = s2Create.token;

      // 3. Admin Analytics: real counts & fees, branch_manager isolation, teacher/student forbidden
      const analyticsRes = await fetch(`${baseUrl}/api/admin/analytics`, {
        headers: { Authorization: `Bearer ${adminSetup.token}` },
      });
      assert.equal(analyticsRes.status, 200);
      const analytics = (await analyticsRes.json()) as {
        counts: { totalStudents: number };
        feeTotals: { totalCollected: number; totalDue: number };
        branchBreakdown: Array<{ branchId: string; studentCount: number; collectedFee: number }>;
      };
      assert.equal(analytics.counts.totalStudents, 2);
      assert.equal(analytics.feeTotals.totalCollected, 5000); // 2000 + 3000
      assert.equal(analytics.feeTotals.totalDue, 2500); // 4500 - 2000

      // branch_manager can view own branch analytics, blocked 403 for sobhan
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/analytics?branchId=sobhan`, {
            headers: { Authorization: `Bearer ${mgrToken}` },
          })
        ).status,
        403
      );
      const mgrAnalytics = (await (
        await fetch(`${baseUrl}/api/admin/analytics`, {
          headers: { Authorization: `Bearer ${mgrToken}` },
        })
      ).json()) as { scope: string; counts: { totalStudents: number }; feeTotals: { totalCollected: number } };
      assert.equal(mgrAnalytics.scope, 'allalpatti');
      assert.equal(mgrAnalytics.counts.totalStudents, 1);
      assert.equal(mgrAnalytics.feeTotals.totalCollected, 3000);

      assert.equal(
        (await fetch(`${baseUrl}/api/admin/analytics`, { headers: { Authorization: `Bearer ${teacherToken}` } })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/admin/analytics`, { headers: { Authorization: `Bearer ${s1Token}` } })).status,
        403
      );

      // 4. Teacher Dashboard & Roster: ZERO financial fields anywhere
      const tDashRes = await fetch(`${baseUrl}/api/teacher/dashboard`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
      assert.equal(tDashRes.status, 200);
      const tDashRaw = await tDashRes.text();
      for (const forbidden of [
        'fee_amount',
        'feeAmount',
        'fee_paid',
        'feePaid',
        'fee_due',
        'feeDue',
        'fee_status',
        'feeStatus',
        'discount_amount',
        'discountAmount',
        'password_hash',
        'passwordHash',
      ]) {
        assert.ok(!tDashRaw.includes(forbidden), `Teacher dashboard leaked forbidden key: ${forbidden}`);
      }
      const tDash = JSON.parse(tDashRaw) as {
        assignedBatches: Array<{ batchId: string; name: string; branchId: string }>;
        students: Array<{ studentId: string; branchId: string }>;
      };
      assert.ok(tDash.assignedBatches.length >= 1);
      assert.ok(tDash.assignedBatches.every((b) => b.branchId === 'sobhan'));
      assert.ok(tDash.assignedBatches.some((b) => b.batchId === batchJson.batch.batchId));
      assert.equal(tDash.students.length, 1);
      assert.equal(tDash.students[0].studentId, s1Create.studentId);

      const tStudentsRaw = await (
        await fetch(`${baseUrl}/api/teacher/students`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).text();
      assert.ok(!tStudentsRaw.includes('feeStatus'), 'Teacher students roster must omit feeStatus');
      assert.equal(
        (await fetch(`${baseUrl}/api/teacher/dashboard`, { headers: { Authorization: `Bearer ${s1Token}` } })).status,
        403
      );

      // 5. Attendance Marking & Cross-Branch Guard
      const crossBranchAtt = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify({
          dateKey: '2026-12-01',
          batchId: 'Allal-10',
          branchId: 'allalpatti',
          records: [{ studentId: s2Create.studentId, studentName: 'Rohan Allalpatti', status: 'Present' }],
        }),
      });
      assert.equal(crossBranchAtt.status, 403);

      // Mark Neha Present on 2026-12-01, then Absent on 2026-12-02, and re-verify idempotent update
      const attDay1 = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify({
          dateKey: '2026-12-01',
          batchId: batchJson.batch.batchId,
          branchId: 'sobhan',
          records: [{ studentId: s1Create.studentId, studentName: 'Neha Sobhan', status: 'Absent' }],
        }),
      });
      assert.equal(attDay1.status, 200);

      // Re-mark same date idempotently as Present
      const attDay1Update = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify({
          dateKey: '2026-12-01',
          batchId: batchJson.batch.batchId,
          branchId: 'sobhan',
          records: [{ studentId: s1Create.studentId, studentName: 'Neha Sobhan', status: 'Present', remarks: 'On time' }],
        }),
      });
      assert.equal(attDay1Update.status, 200);

      const attDay2 = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify({
          dateKey: '2026-12-02',
          batchId: batchJson.batch.batchId,
          branchId: 'sobhan',
          records: [{ studentId: s1Create.studentId, studentName: 'Neha Sobhan', status: 'Absent' }],
        }),
      });
      assert.equal(attDay2.status, 200);

      // 6. Restrict 'labs' to Allalpatti only, then verify Student Dashboard visibility & KPIs
      const flagRestrict = await fetch(`${baseUrl}/api/admin/feature-flags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSetup.token}` },
        body: JSON.stringify({
          featureKey: 'labs',
          mode: 'free',
          enabled: true,
          visibilityRules: { classes: [], boards: [], branches: ['allalpatti'], batches: [] },
        }),
      });
      assert.equal(flagRestrict.status, 200);

      // Student 1 cannot inspect Student 2's dashboard
      assert.equal(
        (
          await fetch(`${baseUrl}/api/student/dashboard?studentId=${s2Create.studentId}`, {
            headers: { Authorization: `Bearer ${s1Token}` },
          })
        ).status,
        403
      );

      const s1Dash = (await (
        await fetch(`${baseUrl}/api/student/dashboard`, {
          headers: { Authorization: `Bearer ${s1Token}` },
        })
      ).json()) as {
        attendanceSummary: { totalMarked: number; presentCount: number; absentCount: number; attendancePct: number };
        feeSummary: { feeAmount: number; feePaid: number; feeDue: number; feeStatus: string; latestReceiptNo: string };
        effectiveFeatures: Array<{ featureKey: string; visibleToStudent: boolean; effectiveMode: string }>;
      };
      assert.equal(s1Dash.attendanceSummary.totalMarked, 2);
      assert.equal(s1Dash.attendanceSummary.presentCount, 1);
      assert.equal(s1Dash.attendanceSummary.absentCount, 1);
      assert.equal(s1Dash.attendanceSummary.attendancePct, 50);
      assert.equal(s1Dash.feeSummary.feeAmount, 4500);
      assert.equal(s1Dash.feeSummary.feePaid, 2000);
      assert.equal(s1Dash.feeSummary.feeDue, 2500);
      assert.equal(s1Dash.feeSummary.feeStatus, 'Partial');
      assert.ok(s1Dash.feeSummary.latestReceiptNo.startsWith('#ERI-'));

      const s1Labs = s1Dash.effectiveFeatures.find((f) => f.featureKey === 'labs');
      assert.equal(s1Labs?.visibleToStudent, false);
      assert.equal(s1Labs?.effectiveMode, 'locked');

      const s2Dash = (await (
        await fetch(`${baseUrl}/api/student/dashboard`, {
          headers: { Authorization: `Bearer ${s2Token}` },
        })
      ).json()) as {
        effectiveFeatures: Array<{ featureKey: string; visibleToStudent: boolean; effectiveMode: string }>;
      };
      const s2Labs = s2Dash.effectiveFeatures.find((f) => f.featureKey === 'labs');
      assert.equal(s2Labs?.visibleToStudent, true);
      assert.equal(s2Labs?.effectiveMode, 'free');
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Master Upgrade Phase 4 — 6-Type Question Bank, CSV/TSV Bulk Importer, Dual-Mode CBT & Grading', () => {
  it('supports all 6 question types, bulk TSV import, Practice check vs Live Test 403 lock, negative marking, hidden keys, and teacher grading', async () => {
    const tmpDbPath = path.join(os.tmpdir(), `eri-phase4-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      const adminRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Phase4 Admin',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(adminRes.status, 201);
      const adminToken = ((await adminRes.json()) as { token: string }).token;

      // Pre-register & activate Teacher & Student
      const tCreateRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          role: 'teacher',
          fullName: 'Phase4 Teacher',
          phoneNumber: '9876500044',
          email: 'p4.teacher@eri.edu.in',
          subject: 'Science',
          branchId: 'sobhan',
        }),
      });
      assert.equal(tCreateRes.status, 201);
      const tLogin = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9876500044',
        password: 'P4TeacherPass@2026',
      });

      const stuReg = await createAndActivateStudentExpress(baseUrl, adminToken, resendMock.emails, {
        fullName: 'Phase4 Scholar',
        phoneNumber: '9876509988',
        email: 'phase4.scholar@gmail.com',
        guardianName: 'Guardian',
        classId: 'Class 12',
        branchId: 'sobhan',
        password: 'StudentPass@2026',
      });

      // Student forbidden from Question Bank management
      assert.equal(
        (await fetch(`${baseUrl}/api/question-bank`, { headers: { Authorization: `Bearer ${stuReg.token}` } })).status,
        403
      );

      // 1. Bulk TSV Import across all 6 question types
      const tsvPayload = [
        'questionType\tsubject\tclassLevel\tboard\ttopic\tdifficulty\tmarks\tnegativeMarks\tprompt\toptions\tmatchPairs\tcorrectAnswer\texplanation\trubric',
        'mcq\tPhysics\tClass 12\tCBSE\tOptics\tEasy\t2\t0.5\tSpeed of light in vacuum is?\t3e8 m/s|3e6 m/s|1.5e8 m/s|340 m/s\t\t0\tc ≈ 3×10^8 m/s\t',
        'true_false\tBiology\tClass 10\tCBSE\tCells\tEasy\t1\t0.25\tMitochondria have their own circular DNA.\t\t\ttrue\tSemi-autonomous organelle.\t',
        'fill_blank\tChemistry\tClass 10\tCBSE\tpH\tMedium\t2\t0.5\tNeutral water pH at 298K is ____.\t\t\t7|7.0\tpH = -log[H+] = 7\t',
        'short_answer\tPhysics\tClass 12\tCBSE\tWaves\tMedium\t2\t0\tSI unit of frequency?\t\t\thertz|hz\t1 Hz = 1 s^-1\t',
        'long_answer\tBiology\tClass 12\tCBSE\tGenetics\tHard\t5\t0\tDescribe Hershey-Chase experiment.\t\t\tP32 DNA vs S35 protein trace.\tAward 3M isotope labeling + 2M conclusion',
        'matching\tChemistry\tClass 11\tCBSE\tElements\tMedium\t4\t0.5\tMatch symbol.\t\tSodium=Na|Potassium=K\tSodium=Na|Potassium=K\tLatin names.\t',
      ].join('\n');

      const importRes = await fetch(`${baseUrl}/api/question-bank/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({ csvText: tsvPayload }),
      });
      assert.equal(importRes.status, 201);
      const importJson = (await importRes.json()) as {
        importedCount: number;
        errors: Array<unknown>;
        questions: Array<{ questionId: string; questionType: string }>;
      };
      assert.equal(importJson.importedCount, 6);
      assert.equal(importJson.errors.length, 0);
      const qIds = importJson.questions.map((q) => q.questionId);
      const longQId = importJson.questions.find((q) => q.questionType === 'long_answer')!.questionId;
      const mcqQId = importJson.questions.find((q) => q.questionType === 'mcq')!.questionId;
      const tfQId = importJson.questions.find((q) => q.questionType === 'true_false')!.questionId;
      const fillQId = importJson.questions.find((q) => q.questionType === 'fill_blank')!.questionId;
      const shortQId = importJson.questions.find((q) => q.questionType === 'short_answer')!.questionId;
      const matchQId = importJson.questions.find((q) => q.questionType === 'matching')!.questionId;

      // 2. Create Practice Exam & Live Test Exam
      const practiceCreate = await fetch(`${baseUrl}/api/exams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Phase4 Practice Set',
          mode: 'practice',
          branchId: 'sobhan',
          classLevel: 'Class 12',
          board: 'CBSE',
          subject: 'Science',
          durationMinutes: 20,
          negativeMarking: false,
          randomizeQuestions: false,
          questionIds: qIds,
          publishStatus: 'published',
        }),
      });
      assert.equal(practiceCreate.status, 201);
      const practiceExamId = ((await practiceCreate.json()) as { exam: { examId: string } }).exam.examId;

      const liveCreate = await fetch(`${baseUrl}/api/exams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Phase4 Live Scholarship Exam',
          mode: 'live_test',
          branchId: 'sobhan',
          classLevel: 'Class 12',
          board: 'CBSE',
          subject: 'Science',
          durationMinutes: 30,
          negativeMarking: true,
          randomizeQuestions: true,
          showAnswersAfterClose: false,
          questionIds: qIds,
          publishStatus: 'published',
        }),
      });
      assert.equal(liveCreate.status, 201);
      const liveExamId = ((await liveCreate.json()) as { exam: { examId: string } }).exam.examId;

      // 3. Start Practice Exam: must NOT return correctAnswer before check
      const startPracticeRes = await fetch(`${baseUrl}/api/exams/${practiceExamId}/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(startPracticeRes.status, 200);
      const startPracticeRaw = await startPracticeRes.text();
      assert.ok(!startPracticeRaw.includes('correctAnswer'), 'Exam start must never leak correctAnswer');
      const startPractice = JSON.parse(startPracticeRaw) as { attempt: { attemptId: string } };

      // Check answer in Practice mode works & returns explanation
      const checkRes = await fetch(`${baseUrl}/api/exams/attempts/${startPractice.attempt.attemptId}/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ questionId: mcqQId, answer: 0 }),
      });
      assert.equal(checkRes.status, 200);
      const checkJson = (await checkRes.json()) as { isCorrect: boolean; explanation: string };
      assert.equal(checkJson.isCorrect, true);
      assert.ok(checkJson.explanation.includes('3×10^8'));

      // 4. Start Live Test -> checkPracticeQuestion must fail 403!
      const startLiveRes = await fetch(`${baseUrl}/api/exams/${liveExamId}/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(startLiveRes.status, 200);
      const startLive = (await startLiveRes.json()) as { attempt: { attemptId: string }; answerKeyHidden: boolean };
      assert.equal(startLive.answerKeyHidden, true);

      const liveCheckBlocked = await fetch(`${baseUrl}/api/exams/attempts/${startLive.attempt.attemptId}/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ questionId: mcqQId, answer: 0 }),
      });
      assert.equal(liveCheckBlocked.status, 403);

      // Submit Live Test: mcq wrong (1 => -0.5), true_false right (+1), fill right (+2), short right (+2), match right (+4), long_answer pending
      // Expected autoScore = -0.5 + 1 + 2 + 2 + 4 = 8.5, maxScore = 16, evaluationStatus = 'pending_review', answerKeyHidden = true
      const submitLiveRes = await fetch(`${baseUrl}/api/exams/attempts/${startLive.attempt.attemptId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({
          answers: {
            [mcqQId]: 1,
            [tfQId]: 'true',
            [fillQId]: '7.0',
            [shortQId]: 'Hz',
            [matchQId]: { Sodium: 'Na', Potassium: 'K' },
            [longQId]: 'Hershey and Chase used radioactive 32P for DNA and 35S for protein.',
          },
        }),
      });
      assert.equal(submitLiveRes.status, 200);
      const submitLiveRaw = await submitLiveRes.text();
      assert.ok(!submitLiveRaw.includes('correctAnswer'), 'Live test with showAnswersAfterClose=false must hide keys');
      const submitLive = JSON.parse(submitLiveRaw) as {
        answerKeyHidden: boolean;
        attempt: { autoScore: number; totalScore: number; maxScore: number; evaluationStatus: string; topicBreakdown: unknown[] };
      };
      assert.equal(submitLive.answerKeyHidden, true);
      assert.equal(submitLive.attempt.autoScore, 8.5);
      assert.equal(submitLive.attempt.totalScore, 8.5);
      assert.equal(submitLive.attempt.maxScore, 16);
      assert.equal(submitLive.attempt.evaluationStatus, 'pending_review');
      assert.ok(submitLive.attempt.topicBreakdown.length >= 5);

      // Re-attempting same submitted Live Test returns 409
      const reStartLive = await fetch(`${baseUrl}/api/exams/${liveExamId}/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(reStartLive.status, 409);

      // 5. Teacher subjectively grades long_answer (awards 4.5 marks -> totalScore 13)
      const gradeRes = await fetch(`${baseUrl}/api/exams/attempts/${startLive.attempt.attemptId}/grade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          grades: {
            [longQId]: { marks: 4.5, feedback: 'Clear bacteriophage isotope justification.' },
          },
        }),
      });
      assert.equal(gradeRes.status, 200);
      const gradeJson = (await gradeRes.json()) as {
        graded: boolean;
        attempt: { manualScore: number; totalScore: number; evaluationStatus: string };
      };
      assert.equal(gradeJson.graded, true);
      assert.equal(gradeJson.attempt.manualScore, 4.5);
      assert.equal(gradeJson.attempt.totalScore, 13);
      assert.equal(gradeJson.attempt.evaluationStatus, 'graded');

      // 6. Master Upgrade Phase 5: Live Classes, Multi-Page Whiteboard, Timetable, LMS & Assignments
      const lcRes = await fetch(`${baseUrl}/api/live-classes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Phase5 Live Thermodynamics',
          subject: 'Physics',
          classLevel: 'Class 12',
          branchId: 'sobhan',
          batchId: 'Class 12 Bio-A',
          status: 'live',
          mode: 'livekit',
        }),
      });
      assert.equal(lcRes.status, 201);
      const lcSessionId = ((await lcRes.json()) as { session: { sessionId: string } }).session.sessionId;

      // Student cannot overwrite whiteboard (403), teacher saves 2-page vector whiteboard
      const stuWbDenied = await fetch(`${baseUrl}/api/live-classes/${lcSessionId}/whiteboard`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ pages: [], currentPage: 0 }),
      });
      assert.equal(stuWbDenied.status, 403);

      const wbSave = await fetch(`${baseUrl}/api/live-classes/${lcSessionId}/whiteboard`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          currentPage: 1,
          pages: [
            {
              pageId: 'p1',
              title: 'Page 1',
              background: 'graph',
              strokes: [{ id: 's1', tool: 'pen', color: '#1D4ED8', width: 4, points: [{ x: 10, y: 10 }, { x: 40, y: 40 }] }],
            },
            {
              pageId: 'p2',
              title: 'Page 2',
              background: 'black',
              strokes: [{ id: 's2', tool: 'text', color: '#FFFFFF', width: 4, points: [{ x: 25, y: 25 }], text: 'PV = nRT' }],
            },
          ],
        }),
      });
      assert.equal(wbSave.status, 200);
      const wbGet = (await (
        await fetch(`${baseUrl}/api/live-classes/${lcSessionId}/whiteboard`, {
          headers: { Authorization: `Bearer ${stuReg.token}` },
        })
      ).json()) as { whiteboard: { currentPage: number; pages: Array<{ pageId: string; background: string }> } };
      assert.equal(wbGet.whiteboard.currentPage, 1);
      assert.equal(wbGet.whiteboard.pages.length, 2);
      assert.equal(wbGet.whiteboard.pages[1].background, 'black');

      // Live chat + attendance recording
      const msgRes = await fetch(`${baseUrl}/api/live-classes/${lcSessionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ messageType: 'hand_raise', body: 'Need clarification on adiabatic expansion' }),
      });
      assert.equal(msgRes.status, 201);
      const attJoinRes = await fetch(`${baseUrl}/api/live-classes/${lcSessionId}/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ status: 'Present' }),
      });
      assert.equal(attJoinRes.status, 201);
      const attList = (await (
        await fetch(`${baseUrl}/api/live-classes/${lcSessionId}/attendance`, {
          headers: { Authorization: `Bearer ${tLogin.token}` },
        })
      ).json()) as { attendance: Array<{ userUid: string }> };
      assert.ok(attList.attendance.some((a) => a.userUid === stuReg.user.uid));

      // Timetable, Study Materials, Video Progress
      const ttRes = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          branchId: 'sobhan',
          batchId: 'Class 12 Bio-A',
          classLevel: 'Class 12',
          subject: 'Physics',
          dayOfWeek: 'Tue / Thu',
          startTimeIst: '05:00 PM',
          endTimeIst: '06:30 PM',
        }),
      });
      assert.equal(ttRes.status, 201);

      const matBadUrl = await fetch(`${baseUrl}/api/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'XSS Link Check',
          classLevel: 'Class 12',
          subject: 'Physics',
          materialType: 'PDF Notes',
          fileUrl: 'javascript:alert(1)',
        }),
      });
      assert.equal(matBadUrl.status, 400);

      const matRes = await fetch(`${baseUrl}/api/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Phase5 Thermodynamics Sheet',
          classLevel: 'Class 12',
          subject: 'Physics',
          materialType: 'PDF Notes',
          previewText: 'First law of thermodynamics problems.',
        }),
      });
      assert.equal(matRes.status, 201);

      const vidRes = await fetch(`${baseUrl}/api/videos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Carnot Engine Lecture',
          classLevel: 'Class 12',
          subject: 'Physics',
          chapter: 'Thermodynamics',
        }),
      });
      assert.equal(vidRes.status, 201);
      const vidId = ((await vidRes.json()) as { video: { videoId: string } }).video.videoId;
      const vpRes = await fetch(`${baseUrl}/api/videos/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ videoId: vidId, progressPct: 90, bookmarked: true, notes: 'Review efficiency formula' }),
      });
      assert.equal(vpRes.status, 200);

      // Assignment create -> student submit -> teacher grade -> student reads marks
      const asgRes = await fetch(`${baseUrl}/api/assignments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Thermodynamics Problem Set 1',
          classLevel: 'Class 12',
          batchId: 'Class 12 Bio-A',
          subject: 'Physics',
          dueDate: '2026-12-20',
          maxMarks: 25,
        }),
      });
      assert.equal(asgRes.status, 201);
      const asgId = ((await asgRes.json()) as { assignment: { assignmentId: string } }).assignment.assignmentId;

      const subRes = await fetch(`${baseUrl}/api/assignments/${asgId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ submissionText: 'Work done W = nRT ln(V2/V1).' }),
      });
      assert.equal(subRes.status, 201);
      const subId = ((await subRes.json()) as { submission: { submissionId: string } }).submission.submissionId;

      const gradeAsgRes = await fetch(`${baseUrl}/api/assignments/submissions/${subId}/grade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({ marksAwarded: 23, teacherFeedback: 'Clear isothermal derivation!' }),
      });
      assert.equal(gradeAsgRes.status, 200);

      const stuAsgList = (await (
        await fetch(`${baseUrl}/api/assignments`, {
          headers: { Authorization: `Bearer ${stuReg.token}` },
        })
      ).json()) as { assignments: Array<{ assignmentId: string; mySubmission?: { marksAwarded: number; teacherFeedback: string } }> };
      const gradedItem = stuAsgList.assignments.find((a) => a.assignmentId === asgId);
      assert.equal(gradedItem?.mySubmission?.marksAwarded, 23);
      assert.equal(gradedItem?.mySubmission?.teacherFeedback, 'Clear isothermal derivation!');

      // 7. Master Upgrade Phase 6: 56 Virtual Science & Mathematics Lab Simulations
      const simsRes = await fetch(`${baseUrl}/api/simulations`, {
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(simsRes.status, 200);
      const simsJson = (await simsRes.json()) as {
        simulations: Array<{ simulationId: string; subject: string }>;
        stats: { total: number; physics: number; chemistry: number; biology: number; mathematics: number };
        myObservedModulesCount: number;
      };
      assert.equal(simsJson.stats.total, 56);
      assert.equal(simsJson.stats.physics, 14);
      assert.equal(simsJson.stats.chemistry, 12);
      assert.equal(simsJson.stats.biology, 17);
      assert.equal(simsJson.stats.mathematics, 13);
      assert.equal(simsJson.simulations.length, 56);

      const mathSimsRes = await fetch(`${baseUrl}/api/simulations?subject=Mathematics`, {
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(mathSimsRes.status, 200);
      const mathSimsJson = (await mathSimsRes.json()) as { simulations: Array<{ subject: string }> };
      assert.equal(mathSimsJson.simulations.length, 13);
      assert.ok(mathSimsJson.simulations.every((s) => s.subject === 'Mathematics'));

      // Student cannot create or modify simulations (403)
      const stuSimCreateBlocked = await fetch(`${baseUrl}/api/simulations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ title: 'Unauthorized Lab', subject: 'Physics', classRange: 'Class 12' }),
      });
      assert.equal(stuSimCreateBlocked.status, 403);

      const stuSimToggleBlocked = await fetch(`${baseUrl}/api/simulations/sim-phy-01`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ published: false }),
      });
      assert.equal(stuSimToggleBlocked.status, 403);

      // Staff can create & toggle simulation availability
      const staffSimCreate = await fetch(`${baseUrl}/api/simulations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({
          title: 'Custom Phase 6 Harmonic Pendulum',
          subject: 'Physics',
          classRange: 'Class 11',
          board: 'CBSE',
          mode: '2D',
          formula: 'T = 2π √(L/g)',
        }),
      });
      assert.equal(staffSimCreate.status, 201);
      const customSimId = ((await staffSimCreate.json()) as { simulation: { simulationId: string } }).simulation
        .simulationId;

      const staffSimToggle = await fetch(`${baseUrl}/api/simulations/${customSimId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tLogin.token}` },
        body: JSON.stringify({ published: false }),
      });
      assert.equal(staffSimToggle.status, 200);

      // Draft simulation is hidden from student detail view (403/404)
      const hiddenSimFetch = await fetch(`${baseUrl}/api/simulations/${customSimId}`, {
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.ok(hiddenSimFetch.status === 403 || hiddenSimFetch.status === 404);

      // Student saves observation on sim-che-01 and reloads via detail & observations endpoints
      const saveObsRes = await fetch(`${baseUrl}/api/simulations/observations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({
          simulationId: 'sim-che-01',
          observationText: 'Verified bent sp3 angle at 104.5 degrees.',
          parameters: { angle: 104.5 },
        }),
      });
      assert.equal(saveObsRes.status, 201);

      const simDetailRes = await fetch(`${baseUrl}/api/simulations/sim-che-01`, {
        headers: { Authorization: `Bearer ${stuReg.token}` },
      });
      assert.equal(simDetailRes.status, 200);
      const simDetailJson = (await simDetailRes.json()) as {
        simulation: { simulationId: string; controls: unknown[]; instructions: string[] };
        observations: Array<{ observationText: string }>;
      };
      assert.equal(simDetailJson.simulation.simulationId, 'sim-che-01');
      assert.ok(simDetailJson.simulation.instructions.length >= 2);
      assert.ok(simDetailJson.observations.some((o) => o.observationText.includes('104.5 degrees')));

      const simsAfterObs = (await (
        await fetch(`${baseUrl}/api/simulations`, {
          headers: { Authorization: `Bearer ${stuReg.token}` },
        })
      ).json()) as { myObservedModulesCount: number };
      assert.equal(simsAfterObs.myObservedModulesCount, 1);

      // 8. Master Upgrade Phase 7: Scheduled Announcements, In-App Notifications, Homepage CMS & Visibility
      const futureIso = new Date(Date.now() + 7 * 86400000).toISOString();
      const pastIso = new Date(Date.now() - 2 * 86400000).toISOString();

      // Immediate published notice -> triggers in-app notification for active student
      const annNowRes = await fetch(`${baseUrl}/api/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          title: 'Phase 7 Live Parent-Teacher Meet',
          category: 'Academic Event',
          body: 'Join at Sobhan Campus auditorium at 10 AM.',
          branchId: 'sobhan',
          audience: 'all',
          pinned: true,
          publishStatus: 'published',
          eventDate: '2026-12-22',
        }),
      });
      assert.equal(annNowRes.status, 201);
      const annNowJson = (await annNowRes.json()) as { notifiedCount: number; whatsappShareText: string };
      assert.ok(annNowJson.notifiedCount >= 1);
      assert.ok(annNowJson.whatsappShareText.includes('Phase 7 Live Parent-Teacher Meet'));

      // Future scheduled notice -> hidden from student and public site-data until publishAt
      const annFutureRes = await fetch(`${baseUrl}/api/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          title: 'Phase 7 Future Republic Day Camp',
          category: 'Event',
          body: 'Scheduled for future release.',
          audience: 'all',
          publishStatus: 'published',
          publishAt: futureIso,
        }),
      });
      assert.equal(annFutureRes.status, 201);

      // Expired notice -> hidden from student and public site-data
      const annExpiredRes = await fetch(`${baseUrl}/api/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          title: 'Phase 7 Expired Notice',
          category: 'Notice',
          body: 'Already expired notice.',
          audience: 'all',
          publishStatus: 'published',
          expiresAt: pastIso,
        }),
      });
      assert.equal(annExpiredRes.status, 201);

      const stuAnnList = (await (
        await fetch(`${baseUrl}/api/announcements`, {
          headers: { Authorization: `Bearer ${stuReg.token}` },
        })
      ).json()) as { announcements: Array<{ title: string }> };
      assert.ok(stuAnnList.announcements.some((a) => a.title === 'Phase 7 Live Parent-Teacher Meet'));
      assert.ok(!stuAnnList.announcements.some((a) => a.title === 'Phase 7 Future Republic Day Camp'));
      assert.ok(!stuAnnList.announcements.some((a) => a.title === 'Phase 7 Expired Notice'));

      const adminSchedList = (await (
        await fetch(`${baseUrl}/api/announcements?includeScheduled=1`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { announcements: Array<{ title: string; scheduleState: string }> };
      assert.equal(
        adminSchedList.announcements.find((a) => a.title === 'Phase 7 Future Republic Day Camp')?.scheduleState,
        'scheduled'
      );

      // Student receives unread in-app notification & marks it read
      const notifBefore = (await (
        await fetch(`${baseUrl}/api/in-app-notifications`, {
          headers: { Authorization: `Bearer ${stuReg.token}` },
        })
      ).json()) as { notifications: Array<{ title: string; isRead: boolean }>; unreadCount: number };
      assert.ok(notifBefore.unreadCount >= 1);
      assert.ok(notifBefore.notifications.some((n) => n.title === 'Phase 7 Live Parent-Teacher Meet'));

      const markReadRes = await fetch(`${baseUrl}/api/in-app-notifications/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
        body: JSON.stringify({ notifIds: 'all' }),
      });
      assert.equal(markReadRes.status, 200);
      const markReadJson = (await markReadRes.json()) as { unreadCount: number };
      assert.equal(markReadJson.unreadCount, 0);

      // Student cannot modify CMS items or site visibility (403)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/cms/items`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuReg.token}` },
            body: JSON.stringify({ sectionType: 'faq', title: 'Blocked FAQ' }),
          })
        ).status,
        403
      );

      // Admin adds CMS FAQ + toggles section visibility -> reflected on public site-data
      const cmsCreateRes = await fetch(`${baseUrl}/api/cms/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          sectionType: 'event',
          title: 'Darbhanga Annual Science Exhibition',
          subtitle: 'Sobhan Campus',
          body: 'Live student science models & Olympiad orientation.',
          published: true,
        }),
      });
      assert.equal(cmsCreateRes.status, 201);

      const visUpdateRes = await fetch(`${baseUrl}/api/site/visibility`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ sections: [{ sectionKey: 'testimonials', visible: false }] }),
      });
      assert.equal(visUpdateRes.status, 200);

      const siteAfterCms = (await (await fetch(`${baseUrl}/api/public/site-data`)).json()) as {
        scheduledNotices: Array<{ title: string }>;
        cmsItems: Array<{ title: string }>;
        sectionVisibility: Array<{ sectionKey: string; visible: boolean }>;
      };
      assert.ok(siteAfterCms.scheduledNotices.some((n) => n.title === 'Phase 7 Live Parent-Teacher Meet'));
      assert.ok(!siteAfterCms.scheduledNotices.some((n) => n.title === 'Phase 7 Future Republic Day Camp'));
      assert.ok(siteAfterCms.cmsItems.some((i) => i.title === 'Darbhanga Annual Science Exhibition'));
      assert.equal(
        siteAfterCms.sectionVisibility.find((s) => s.sectionKey === 'testimonials')?.visible,
        false
      );
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});

describe('ERP Stage 2 — Extended Admissions, Admin-Only Teacher Salary & Strict Teacher Class/Batch Scoping', () => {
  it('persists student admission details, restricts teacher salary to admin APIs, and scopes teacher roster by assigned class/batch', async () => {
    const tmpDbPath = path.join(os.tmpdir(), `eri-stage2-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      const adminRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Stage 2 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'Stage2Admin#Password!',
          confirmPassword: 'Stage2Admin#Password!',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(adminRes.status, 201);
      const { token: adminToken } = (await adminRes.json()) as { token: string };

      // 1. Admin creates teacher with qualification, joiningDate, salary, and scoped class/batch
      const createTeacherRes = await fetch(`${baseUrl}/api/admin/teachers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Dr. Kavita Biology',
          email: 'kavita@eri.edu.in',
          phoneNumber: '9835200911',
          countryCode: '+91',
          subject: 'Biology',
          qualification: 'M.Sc. Botany, B.Ed',
          joiningDate: '2026-04-01',
          salary: 48000,
          assignedClasses: ['Class 12'],
          assignedBatches: ['Bio-A'],
          branchId: 'sobhan',
        }),
      });
      assert.equal(createTeacherRes.status, 201);
      const tCreated = (await createTeacherRes.json()) as {
        teacher: {
          uid: string;
          qualification: string;
          joiningDate: string;
          salary: number;
          assignedClasses: string[];
          assignedBatches: string[];
        };
      };
      assert.equal(tCreated.teacher.qualification, 'M.Sc. Botany, B.Ed');
      assert.equal(tCreated.teacher.joiningDate, '2026-04-01');
      assert.equal(tCreated.teacher.salary, 48000);
      assert.deepEqual(tCreated.teacher.assignedClasses, ['Class 12']);
      assert.deepEqual(tCreated.teacher.assignedBatches, ['Bio-A']);

      // Activate teacher via Gmail OTP
      const { token: teacherToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835200911',
        email: 'kavita@eri.edu.in',
        password: 'Teacher#Password99',
      });

      // Verify /api/admin/teachers includes salary
      const adminTeachersRes = await fetch(`${baseUrl}/api/admin/teachers`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminTeachersRes.status, 200);
      const adminTeachersJson = (await adminTeachersRes.json()) as {
        teachers: Array<{ uid: string; salary: number | null; qualification: string }>;
      };
      const foundT = adminTeachersJson.teachers.find((t) => t.uid === tCreated.teacher.uid);
      assert.equal(foundT?.salary, 48000);
      assert.equal(foundT?.qualification, 'M.Sc. Botany, B.Ed');

      // 2. Enroll two students in same branch ('sobhan'):
      //    Student A matches teacher scope (Class 12 / Bio-A), Student B does NOT (Class 10 / Found-A)
      const sARes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Ananya Class12',
          guardianName: 'Rajesh Sharma',
          motherName: 'Sunita Sharma',
          dob: '2009-05-14',
          gender: 'Female',
          address: 'Laheriasarai, Darbhanga',
          admissionDate: '2026-04-10',
          assignedTeacherUid: tCreated.teacher.uid,
          email: 'ananya12@eri.edu.in',
          phoneNumber: '9835200921',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 3500,
        }),
      });
      assert.equal(sARes.status, 201);
      const sA = (await sARes.json()) as { studentId: string; student: Record<string, unknown> };
      assert.equal(sA.student.mother_name, 'Sunita Sharma');
      assert.equal(sA.student.dob, '2009-05-14');
      assert.equal(sA.student.gender, 'Female');
      assert.equal(sA.student.address, 'Laheriasarai, Darbhanga');
      assert.equal(sA.student.admission_date, '2026-04-10');
      assert.equal(sA.student.assigned_teacher_uid, tCreated.teacher.uid);

      const sBRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Vikram Class10',
          guardianName: 'Manoj Verma',
          email: 'vikram10@eri.edu.in',
          phoneNumber: '9835200922',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 10',
          batchId: 'Found-A',
          feeAmount: 2500,
        }),
      });
      assert.equal(sBRes.status, 201);

      // Update Student A address via PATCH and verify
      const sAPatch = await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(sA.studentId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ address: 'Donar Chowk, Darbhanga', motherName: 'Sunita Devi Sharma' }),
      });
      assert.equal(sAPatch.status, 200);

      // 3. Teacher session/dashboard/students MUST NOT expose salary, and MUST scope to Class 12 / Bio-A only
      const sessRaw = await (
        await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Authorization: `Bearer ${teacherToken}` },
        })
      ).text();
      assert.ok(!sessRaw.includes('salary') && !sessRaw.includes('48000'), 'Teacher session must never include salary');

      const tDashRes = await fetch(`${baseUrl}/api/teacher/dashboard`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
      assert.equal(tDashRes.status, 200);
      const tDashRaw = await tDashRes.text();
      assert.ok(!tDashRaw.includes('salary') && !tDashRaw.includes('48000'), 'Teacher dashboard must never include salary');
      const tDashJson = JSON.parse(tDashRaw) as {
        profile: { qualification: string; joiningDate: string; assignedClasses: string[]; assignedBatches: string[] };
        students: Array<{ studentId: string; fullName: string }>;
      };
      assert.equal(tDashJson.profile.qualification, 'M.Sc. Botany, B.Ed');
      assert.equal(tDashJson.profile.joiningDate, '2026-04-01');
      assert.deepEqual(tDashJson.students.map((s) => s.studentId), [sA.studentId]);

      const tStuRes = await fetch(`${baseUrl}/api/teacher/students`, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
      assert.equal(tStuRes.status, 200);
      const tStuJson = (await tStuRes.json()) as { students: Array<{ studentId: string }> };
      assert.deepEqual(tStuJson.students.map((s) => s.studentId), [sA.studentId]);
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});

describe('Express ERP Stage 4 — Streaming Media Uploads, Byte-Range Serving & Hierarchical LMS Visibility', () => {
  it('streams binary/multipart media uploads to disk, enforces mime/extension checks & Range requests, filters by chapter/topic, and gates draft/paid LMS items', async () => {
    const tmpDbPath = `/tmp/eri_stage4_${Date.now()}_${Math.random().toString(16).slice(2)}.sqlite`;
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();
    const uploadedDiskFiles: string[] = [];

    try {
      const adminRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Stage 4 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'Stage4Admin#Password',
          confirmPassword: 'Stage4Admin#Password',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(adminRes.status, 201);
      const { token: adminToken } = (await adminRes.json()) as { token: string };

      // Admitted unpaid student in Sobhan Class 12 Bio-A
      const stuUnpaidRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Unpaid Stage4 Scholar',
          email: 'unpaid4@eri.edu.in',
          phoneNumber: '9835204001',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 3000,
          paidAmount: 0,
        }),
      });
      assert.equal(stuUnpaidRes.status, 201);
      const stuUnpaid = (await stuUnpaidRes.json()) as { studentId: string };
      const { token: stuToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835204001',
        email: 'unpaid4@eri.edu.in',
        password: 'StuStage4#Password1',
      });

      // 1. Student blocked from uploading media (403)
      const stuUploadDenied = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stuToken}`,
          'Content-Type': 'video/mp4',
          'X-File-Name': 'hack.mp4',
        },
        body: new Uint8Array([0, 1, 2, 3]),
      });
      assert.equal(stuUploadDenied.status, 403);

      // 2. Disallowed file types & mismatched MIME/extensions rejected (400)
      for (const bad of [
        { mime: 'image/svg+xml', name: 'evil.svg' },
        { mime: 'text/html', name: 'page.html' },
        { mime: 'video/mp4', name: 'spoof.png' },
      ]) {
        const badRes = await fetch(`${baseUrl}/api/media/upload`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': bad.mime,
            'X-File-Name': bad.name,
          },
          body: new Uint8Array([1, 2, 3, 4]),
        });
        assert.equal(badRes.status, 400, `Expected 400 for ${bad.mime}/${bad.name}`);
      }

      // 3. Valid raw binary video upload + PNG thumbnail upload + multipart PDF upload
      const sampleVideoBytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_MP4_STREAM_PAYLOAD');
      const vidUpRes = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'video/mp4',
          'X-File-Name': 'vsepr_lecture.mp4',
          'X-Media-Folder': 'videos',
        },
        body: sampleVideoBytes,
      });
      assert.equal(vidUpRes.status, 201);
      const vidUp = (await vidUpRes.json()) as { uploaded: boolean; key: string; url: string; size: number };
      assert.equal(vidUp.uploaded, true);
      assert.ok(vidUp.url.startsWith('/api/media/videos/'));
      assert.equal(vidUp.size, sampleVideoBytes.byteLength);
      uploadedDiskFiles.push(path.resolve(process.cwd(), 'uploads', 'media', vidUp.key));

      const pngUpRes = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'image/png',
          'X-File-Name': 'thumb.png',
          'X-Media-Folder': 'thumbnails',
        },
        body: Buffer.from('PNG_THUMBNAIL_BYTES'),
      });
      assert.equal(pngUpRes.status, 201);
      const pngUp = (await pngUpRes.json()) as { key: string; url: string };
      assert.ok(pngUp.url.startsWith('/api/media/thumbnails/'));
      uploadedDiskFiles.push(path.resolve(process.cwd(), 'uploads', 'media', pngUp.key));

      const pdfForm = new FormData();
      pdfForm.append('folder', 'materials');
      pdfForm.append('file', new Blob([Buffer.from('%PDF-1.4 TEST NOTES BODY')], { type: 'application/pdf' }), 'notes.pdf');
      const pdfUpRes = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: pdfForm,
      });
      assert.equal(pdfUpRes.status, 201);
      const pdfUp = (await pdfUpRes.json()) as { key: string; url: string };
      assert.ok(pdfUp.url.startsWith('/api/media/materials/'));
      uploadedDiskFiles.push(path.resolve(process.cwd(), 'uploads', 'media', pdfUp.key));

      // 4. Unauthenticated media GET -> 401; Range GET -> 206 Partial Content; Invalid range -> 416
      assert.equal((await fetch(`${baseUrl}${vidUp.url}`)).status, 401);

      const rangeRes = await fetch(`${baseUrl}${vidUp.url}`, {
        headers: { Authorization: `Bearer ${stuToken}`, Range: 'bytes=0-9' },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
      assert.equal(rangeRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(rangeRes.headers.get('content-range'), `bytes 0-9/${sampleVideoBytes.byteLength}`);
      const sliceBuf = Buffer.from(await rangeRes.arrayBuffer());
      assert.equal(sliceBuf.toString('utf8'), '0123456789');

      const badRangeRes = await fetch(`${baseUrl}${vidUp.url}`, {
        headers: { Authorization: `Bearer ${stuToken}`, Range: 'bytes=99999-100000' },
      });
      assert.equal(badRangeRes.status, 416);

      // 5. Hierarchical LMS items & Draft / Free / Enrolled / Paid access control
      const createVid = async (payload: Record<string, unknown>) => {
        const res = await fetch(`${baseUrl}/api/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 201);
        return ((await res.json()) as { video: { videoId: string } }).video;
      };

      const draftVid = await createVid({
        title: 'Stage4 Draft Video',
        classLevel: 'Class 12',
        subject: 'Chemistry',
        chapter: 'Ch. 4 Bonding',
        topic: 'VSEPR',
        videoUrl: vidUp.url,
        thumbnailUrl: pngUp.url,
        publishStatus: 'draft',
        accessMode: 'free',
      });
      await createVid({
        title: 'Stage4 Free Video',
        classLevel: 'Class 12',
        subject: 'Chemistry',
        chapter: 'Ch. 4 Bonding',
        topic: 'VSEPR',
        videoUrl: vidUp.url,
        publishStatus: 'published',
        accessMode: 'free',
      });
      await createVid({
        title: 'Stage4 Paid Video',
        classLevel: 'Class 12',
        subject: 'Chemistry',
        chapter: 'Ch. 4 Bonding',
        topic: 'Hybridization',
        videoUrl: vidUp.url,
        publishStatus: 'published',
        accessMode: 'paid',
      });

      const matRes = await fetch(`${baseUrl}/api/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          title: 'Stage4 Paid Notes',
          classLevel: 'Class 12',
          subject: 'Chemistry',
          chapter: 'Ch. 4 Bonding',
          topic: 'Hybridization',
          materialType: 'PDF Notes',
          fileUrl: pdfUp.url,
          publishStatus: 'published',
          accessMode: 'paid',
        }),
      });
      assert.equal(matRes.status, 201);

      // Unpaid student sees ONLY published free/enrolled, NOT draft or paid
      const stuVid1 = (await (
        await fetch(`${baseUrl}/api/videos?chapter=${encodeURIComponent('Ch. 4 Bonding')}`, {
          headers: { Authorization: `Bearer ${stuToken}` },
        })
      ).json()) as { videos: Array<{ title: string }> };
      assert.ok(stuVid1.videos.some((v) => v.title === 'Stage4 Free Video'));
      assert.ok(!stuVid1.videos.some((v) => v.title === 'Stage4 Draft Video'));
      assert.ok(!stuVid1.videos.some((v) => v.title === 'Stage4 Paid Video'));

      const stuMat1 = (await (
        await fetch(`${baseUrl}/api/materials?topic=Hybridization`, {
          headers: { Authorization: `Bearer ${stuToken}` },
        })
      ).json()) as { materials: Array<{ title: string }> };
      assert.ok(!stuMat1.materials.some((m) => m.title === 'Stage4 Paid Notes'));

      // Pay student's ledger in full & publish the draft video -> both Draft (now Published) and Paid items unlock!
      const ledgerRes = (await (
        await fetch(`${baseUrl}/api/fees/ledger?studentId=${encodeURIComponent(stuUnpaid.studentId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { entries: Array<{ ledgerId: string }> };
      assert.equal(ledgerRes.entries.length, 1);

      const payRes = await fetch(`${baseUrl}/api/fees/ledger/${encodeURIComponent(ledgerRes.entries[0].ledgerId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ addPaymentAmount: 3000, paymentMethod: 'Cash / Counter' }),
      });
      assert.equal(payRes.status, 200);

      const pubPatch = await fetch(`${baseUrl}/api/videos/${encodeURIComponent(draftVid.videoId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ publishStatus: 'published' }),
      });
      assert.equal(pubPatch.status, 200);

      const stuVid2 = (await (
        await fetch(`${baseUrl}/api/videos?chapter=${encodeURIComponent('Ch. 4 Bonding')}&topic=Hybridization`, {
          headers: { Authorization: `Bearer ${stuToken}` },
        })
      ).json()) as { videos: Array<{ title: string }> };
      assert.deepEqual(stuVid2.videos.map((v) => v.title), ['Stage4 Paid Video']);

      const stuVidAllTopic = (await (
        await fetch(`${baseUrl}/api/videos?chapter=${encodeURIComponent('Ch. 4 Bonding')}&topic=VSEPR`, {
          headers: { Authorization: `Bearer ${stuToken}` },
        })
      ).json()) as { videos: Array<{ title: string }> };
      assert.ok(stuVidAllTopic.videos.some((v) => v.title === 'Stage4 Draft Video'));
      assert.ok(stuVidAllTopic.videos.some((v) => v.title === 'Stage4 Free Video'));

      const stuMat2 = (await (
        await fetch(`${baseUrl}/api/materials?topic=Hybridization`, {
          headers: { Authorization: `Bearer ${stuToken}` },
        })
      ).json()) as { materials: Array<{ title: string }> };
      assert.ok(stuMat2.materials.some((m) => m.title === 'Stage4 Paid Notes'));
    } finally {
      for (const fp of uploadedDiskFiles) {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});

describe('Express ERP Stage 5 — Portals Own-Scope, Timetable Conflicts, Branch Transfer & Analytics Date Filtering', () => {
  it('enforces student own-scope across ledger/transactions/receipts, blocks timetable time/batch/teacher/room conflicts, transfers branch preserving history, and filters analytics by range preset', async () => {
    const tmpDbPath = `/tmp/eri_stage5_${Date.now()}_${Math.random().toString(16).slice(2)}.sqlite`;
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      const adminRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Stage 5 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'Stage5Admin#Password',
          confirmPassword: 'Stage5Admin#Password',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
        }),
      });
      assert.equal(adminRes.status, 201);
      const { token: adminToken } = (await adminRes.json()) as { token: string };

      // Create branch_manager (allalpatti) + teacher (sobhan) + two students (stuA sobhan, stuB allalpatti)
      const mgrRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          role: 'branch_manager',
          fullName: 'Stage 5 Allalpatti Manager',
          phoneNumber: '9835205101',
          email: 'mgr5@eri.edu.in',
          branchId: 'allalpatti',
        }),
      });
      assert.equal(mgrRes.status, 201);
      const { token: mgrToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835205101',
        email: 'mgr5@eri.edu.in',
        password: 'MgrStage5#Password1',
      });

      const tchRes = await fetch(`${baseUrl}/api/admin/teachers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Prof. Stage5 Mentor',
          email: 'tch5@eri.edu.in',
          phoneNumber: '9835205102',
          countryCode: '+91',
          subject: 'Physics',
          assignedClasses: ['Class 12'],
          assignedBatches: ['Bio-A'],
          branchId: 'sobhan',
        }),
      });
      assert.equal(tchRes.status, 201);
      const { token: tchToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835205102',
        email: 'tch5@eri.edu.in',
        password: 'TchStage5#Password1',
      });

      const stuARes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Student Alpha',
          email: 'alpha5@eri.edu.in',
          phoneNumber: '9835205103',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 3000,
          paidAmount: 1500,
          paymentMethod: 'Cash / Counter',
        }),
      });
      assert.equal(stuARes.status, 201);
      const stuA = (await stuARes.json()) as { studentId: string };
      const { token: stuAToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835205103',
        email: 'alpha5@eri.edu.in',
        password: 'StuAStage5#Password1',
      });

      const stuBRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          fullName: 'Student Beta',
          email: 'beta5@eri.edu.in',
          phoneNumber: '9835205104',
          countryCode: '+91',
          branchId: 'allalpatti',
          classId: 'Class 12',
          batchId: 'Bio-B',
          feeAmount: 4000,
          paidAmount: 2000,
          paymentMethod: 'UPI / QR',
        }),
      });
      assert.equal(stuBRes.status, 201);
      const stuB = (await stuBRes.json()) as { studentId: string };
      const { token: stuBToken } = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835205104',
        email: 'beta5@eri.edu.in',
        password: 'StuBStage5#Password1',
      });

      // Mark attendance for stuA today
      const todayKey = new Date().toISOString().slice(0, 10);
      const attMarkRes = await fetch(`${baseUrl}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tchToken}` },
        body: JSON.stringify({
          dateKey: todayKey,
          batchId: 'Bio-A',
          branchId: 'sobhan',
          records: [{ studentId: stuA.studentId, studentName: 'Student Alpha', status: 'Present', remarks: 'On time' }],
        }),
      });
      assert.equal(attMarkRes.status, 200);

      // 1. Student own-scope across dashboard, ledger, transactions, receipts & teacher 403
      const stuALedger = (await (
        await fetch(`${baseUrl}/api/fees/ledger`, { headers: { Authorization: `Bearer ${stuAToken}` } })
      ).json()) as { entries: Array<{ studentId: string; receiptNo?: string | null }> };
      assert.equal(stuALedger.entries.length, 1);
      assert.equal(stuALedger.entries[0].studentId, stuA.studentId);
      const stuAReceiptNo = stuALedger.entries[0].receiptNo!;
      assert.ok(stuAReceiptNo);

      const stuBLedger = (await (
        await fetch(`${baseUrl}/api/fees/ledger`, { headers: { Authorization: `Bearer ${stuBToken}` } })
      ).json()) as { entries: Array<{ studentId: string; receiptNo?: string | null }> };
      const stuBReceiptNo = stuBLedger.entries[0].receiptNo!;
      assert.ok(stuBReceiptNo);

      assert.equal(
        (
          await fetch(`${baseUrl}/api/fees/ledger?studentId=${encodeURIComponent(stuB.studentId)}`, {
            headers: { Authorization: `Bearer ${stuAToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/fees/transactions?studentId=${encodeURIComponent(stuB.studentId)}`, {
            headers: { Authorization: `Bearer ${stuAToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/student/dashboard?studentId=${encodeURIComponent(stuB.studentId)}`, {
            headers: { Authorization: `Bearer ${stuAToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/fees/receipts/${encodeURIComponent(stuBReceiptNo)}`, {
            headers: { Authorization: `Bearer ${stuAToken}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/fees/receipts/${encodeURIComponent(stuAReceiptNo)}`, {
            headers: { Authorization: `Bearer ${stuAToken}` },
          })
        ).status,
        200
      );
      // Teacher blocked from financial endpoints
      assert.equal((await fetch(`${baseUrl}/api/fees/ledger`, { headers: { Authorization: `Bearer ${tchToken}` } })).status, 403);
      assert.equal(
        (await fetch(`${baseUrl}/api/fees/transactions`, { headers: { Authorization: `Bearer ${tchToken}` } })).status,
        403
      );

      // 2. Timetable validation & conflict checks (teacher / batch / room)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/timetable`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tchToken}` },
            body: JSON.stringify({
              branchId: 'sobhan',
              batchId: 'Bio-A',
              classLevel: 'Class 12',
              subject: 'Physics',
              dayOfWeek: 'Mon / Wed',
              startTimeIst: '06:00 PM',
              endTimeIst: '05:00 PM',
            }),
          })
        ).status,
        400
      );

      const ttOk = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tchToken}` },
        body: JSON.stringify({
          branchId: 'sobhan',
          batchId: 'Bio-A',
          classLevel: 'Class 12',
          subject: 'Physics',
          dayOfWeek: 'Mon / Wed',
          startTimeIst: '04:00 PM',
          endTimeIst: '05:30 PM',
          roomOrLink: 'Room-101',
        }),
      });
      assert.equal(ttOk.status, 201);

      // Same teacher overlapping Wednesday 05:00-06:00 -> 409 TIMETABLE_CONFLICT
      const ttTeacherConflict = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tchToken}` },
        body: JSON.stringify({
          branchId: 'sobhan',
          batchId: 'Found-A',
          classLevel: 'Class 10',
          subject: 'Science',
          dayOfWeek: 'Wed / Fri',
          startTimeIst: '05:00 PM',
          endTimeIst: '06:00 PM',
          roomOrLink: 'Room-202',
        }),
      });
      assert.equal(ttTeacherConflict.status, 409);
      assert.equal(((await ttTeacherConflict.json()) as { code: string }).code, 'TIMETABLE_CONFLICT');

      // Different teacher, same batch overlapping -> 409 TIMETABLE_CONFLICT
      const ttBatchConflict = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          branchId: 'sobhan',
          batchId: 'Bio-A',
          classLevel: 'Class 12',
          subject: 'Chemistry',
          teacherName: 'Other Faculty',
          dayOfWeek: 'Mon',
          startTimeIst: '04:30 PM',
          endTimeIst: '05:15 PM',
          roomOrLink: 'Room-303',
        }),
      });
      assert.equal(ttBatchConflict.status, 409);

      // Different teacher, different batch, SAME room overlapping -> 409 TIMETABLE_CONFLICT
      const ttRoomConflict = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          branchId: 'sobhan',
          batchId: 'Bio-Z',
          classLevel: 'Class 11',
          subject: 'Biology',
          teacherName: 'Other Faculty',
          dayOfWeek: 'Mon',
          startTimeIst: '04:30 PM',
          endTimeIst: '05:15 PM',
          roomOrLink: 'Room-101',
        }),
      });
      assert.equal(ttRoomConflict.status, 409);

      // Back-to-back non-overlapping slot at 05:30 PM succeeds
      assert.equal(
        (
          await fetch(`${baseUrl}/api/timetable`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tchToken}` },
            body: JSON.stringify({
              branchId: 'sobhan',
              batchId: 'Bio-A',
              classLevel: 'Class 12',
              subject: 'Physics Lab',
              dayOfWeek: 'Mon / Wed',
              startTimeIst: '05:30 PM',
              endTimeIst: '06:30 PM',
              roomOrLink: 'Room-101',
            }),
          })
        ).status,
        201
      );

      // 3. Super-Admin branch transfer preserves historical attendance & receipts; manager/student blocked (403)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(stuA.studentId)}/transfer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
            body: JSON.stringify({ targetBranchId: 'allalpatti' }),
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(stuA.studentId)}/transfer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuAToken}` },
            body: JSON.stringify({ targetBranchId: 'allalpatti' }),
          })
        ).status,
        403
      );

      const transferRes = await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(stuA.studentId)}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          targetBranchId: 'allalpatti',
          targetBatchId: 'Allal-Bio-1',
          targetClassId: 'Class 12',
          reason: 'Family shifted campus',
        }),
      });
      assert.equal(transferRes.status, 200);
      const transferJson = (await transferRes.json()) as {
        transferred: boolean;
        fromBranchId: string;
        toBranchId: string;
      };
      assert.equal(transferJson.transferred, true);
      assert.equal(transferJson.fromBranchId, 'sobhan');
      assert.equal(transferJson.toBranchId, 'allalpatti');

      // Re-login after token_version bump and verify historical records preserved on student dashboard
      const stuARelogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9835205103', countryCode: '+91', password: 'StuAStage5#Password1' }),
      });
      assert.equal(stuARelogin.status, 200);
      const stuANewToken = ((await stuARelogin.json()) as { token: string }).token;

      const dashAfterTransfer = (await (
        await fetch(`${baseUrl}/api/student/dashboard`, {
          headers: { Authorization: `Bearer ${stuANewToken}` },
        })
      ).json()) as {
        profile: { branchId: string; batchId: string };
        attendanceSummary: { totalMarked: number };
        feeSummary: { feePaid: number; latestReceiptNo: string };
      };
      assert.equal(dashAfterTransfer.profile.branchId, 'allalpatti');
      assert.equal(dashAfterTransfer.profile.batchId, 'Allal-Bio-1');
      assert.equal(dashAfterTransfer.attendanceSummary.totalMarked, 1);
      assert.equal(dashAfterTransfer.feeSummary.feePaid, 1500);
      assert.equal(dashAfterTransfer.feeSummary.latestReceiptNo, stuAReceiptNo);

      const auditLogsRes = (await (
        await fetch(`${baseUrl}/api/admin/audit-logs`, { headers: { Authorization: `Bearer ${adminToken}` } })
      ).json()) as { logs: Array<{ action: string; target_path: string }> };
      assert.ok(
        auditLogsRes.logs.some(
          (l) => l.action === 'STUDENT_BRANCH_TRANSFER' && l.target_path.includes(stuA.studentId)
        )
      );

      // 4. Analytics date range presets (today, week, month, custom) & invalid custom rejection (400)
      const analyticsToday = await fetch(`${baseUrl}/api/admin/analytics?range=today`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(analyticsToday.status, 200);
      const analyticsTodayJson = (await analyticsToday.json()) as {
        range: { preset: string; from: string; to: string };
        feeTotals: { totalCollected: number };
        attendanceRate: { totalMarked: number };
      };
      assert.equal(analyticsTodayJson.range.preset, 'today');
      assert.equal(analyticsTodayJson.range.from, todayKey);
      assert.equal(analyticsTodayJson.feeTotals.totalCollected, 3500);
      assert.equal(analyticsTodayJson.attendanceRate.totalMarked, 1);

      const analyticsOldCustom = await fetch(
        `${baseUrl}/api/admin/analytics?range=custom&from=2020-01-01&to=2020-01-31`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(analyticsOldCustom.status, 200);
      const analyticsOldJson = (await analyticsOldCustom.json()) as {
        feeTotals: { totalCollected: number };
        attendanceRate: { totalMarked: number };
      };
      assert.equal(analyticsOldJson.feeTotals.totalCollected, 0);
      assert.equal(analyticsOldJson.attendanceRate.totalMarked, 0);

      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/analytics?range=custom&from=2026-05-10&to=2026-05-01`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/analytics?range=today&branchId=sobhan`, {
            headers: { Authorization: `Bearer ${mgrToken}` },
          })
        ).status,
        403
      );
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});

describe('Phase 2 — Clean Path Routing, Super Admin RBAC, Emergency Recovery, Firebase Exchange, Logout-All & Login History', () => {
  it('resolves clean path routes and legacy hash routes consistently', async () => {
    const { parseRouteFromUrl, routeToPath } = await import('../src/utils/routing');

    assert.deepEqual(parseRouteFromUrl('/', '', ''), {
      route: 'home',
      loginPortalHint: undefined,
      resetToken: undefined,
    });
    assert.deepEqual(parseRouteFromUrl('/admin/login', '', ''), {
      route: 'login',
      loginPortalHint: 'admin',
      resetToken: undefined,
    });
    assert.deepEqual(parseRouteFromUrl('/teacher/login', '', ''), {
      route: 'login',
      loginPortalHint: 'teacher',
      resetToken: undefined,
    });
    assert.deepEqual(parseRouteFromUrl('/student/login', '', ''), {
      route: 'login',
      loginPortalHint: 'student',
      resetToken: undefined,
    });
    assert.equal(parseRouteFromUrl('/admin', '', '').route, 'admin');
    assert.equal(parseRouteFromUrl('/admin/students', '', '').route, 'admin-students');
    assert.equal(parseRouteFromUrl('/admin/fees', '', '').route, 'admin-fees');
    assert.equal(parseRouteFromUrl('/teacher', '', '').route, 'teacher');
    assert.equal(parseRouteFromUrl('/teacher/analytics', '', '').route, 'teacher-analytics');
    assert.equal(parseRouteFromUrl('/student', '', '').route, 'student');
    assert.equal(parseRouteFromUrl('/exam', '', '').route, 'exam');
    assert.equal(parseRouteFromUrl('/library', '', '').route, 'library');
    assert.equal(parseRouteFromUrl('/classroom', '', '').route, 'classroom');
    assert.equal(parseRouteFromUrl('/videos', '', '').route, 'videos');
    assert.equal(parseRouteFromUrl('/science-lab', '', '').route, 'science-lab');
    assert.equal(parseRouteFromUrl('/sim-player', '', '').route, 'sim-player');
    assert.equal(parseRouteFromUrl('/', '#/admin/fees', '').route, 'admin-fees');
    assert.deepEqual(parseRouteFromUrl('/login', '', '?portal=admin&resetToken=tok_abc'), {
      route: 'login',
      loginPortalHint: 'admin',
      resetToken: 'tok_abc',
    });

    assert.equal(routeToPath('login', { portal: 'admin' }), '/admin/login');
    assert.equal(routeToPath('admin-students'), '/admin/students');
    assert.equal(routeToPath('teacher-analytics'), '/teacher/analytics');
    assert.equal(routeToPath('home'), '/');
  });

  it('enforces super_admin vs delegated admin RBAC, email/mobile login, Resend recovery, emergency key recovery, firebase exchange, logout-all, and masked login history', async () => {
    const tmpDbPath = path.join(os.tmpdir(), `eri-phase2-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const mockFirebaseClaims = new Map<
      string,
      { uid: string; email?: string; email_verified?: boolean; name?: string }
    >([
      [
        'fb-super-valid',
        {
          uid: 'fb_super_uid_1',
          email: 'educationrevolution90@gmail.com',
          email_verified: true,
          name: 'Chand Sir Super',
        },
      ],
      [
        'fb-unverified',
        {
          uid: 'fb_unverified_uid',
          email: 'educationrevolution90@gmail.com',
          email_verified: false,
          name: 'Unverified User',
        },
      ],
      [
        'fb-stranger',
        {
          uid: 'fb_stranger_uid',
          email: 'outsider@example.com',
          email_verified: true,
          name: 'Outsider',
        },
      ],
      [
        'fb-suspended-stu',
        {
          uid: 'fb_suspended_uid',
          email: 'suspended.p2@eri.edu.in',
          email_verified: true,
          name: 'Suspended Student',
        },
      ],
    ]);

    const app = createServerApp({
      dbPath: tmpDbPath,
      verifyFirebaseToken: (async (tok: string) => {
        const claims = mockFirebaseClaims.get(tok);
        if (!claims) throw new Error('Invalid mock Firebase token.');
        return claims;
      }) as never,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      // 1. Setup Super Admin
      const setupOtpReq = await fetch(`${baseUrl}/api/auth/admin/setup/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '7319785754', countryCode: '+91' }),
      });
      assert.equal(setupOtpReq.status, 200);
      const { challengeId } = (await setupOtpReq.json()) as { challengeId: string };
      const setupOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;

      const setupRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir Super',
          password: 'SuperInit#Password1',
          confirmPassword: 'SuperInit#Password1',
          challengeId,
          otpCode: setupOtp,
        }),
      });
      assert.equal(setupRes.status, 201);
      const setupJson = (await setupRes.json()) as { token: string; user: { role: string } };
      assert.equal(setupJson.user.role, 'super_admin');

      // 2. Super Admin login via Email + Password & Mobile + Password; wrong password -> 401
      const emailLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'educationrevolution90@gmail.com', password: 'SuperInit#Password1', roleHint: 'admin' }),
      });
      assert.equal(emailLogin.status, 200);
      const emailLoginJson = (await emailLogin.json()) as { token: string; user: { role: string } };
      assert.equal(emailLoginJson.user.role, 'super_admin');

      const mobileLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '7319785754', countryCode: '+91', password: 'SuperInit#Password1', roleHint: 'admin' }),
      });
      assert.equal(mobileLogin.status, 403);
      assert.equal(((await mobileLogin.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');
      const superToken = emailLoginJson.token;

      const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'educationrevolution90@gmail.com', password: 'WrongPassword#99', roleHint: 'admin' }),
      });
      assert.equal(badLogin.status, 401);

      // 3. No public or staff endpoint allows creating super_admin
      const badStaffRole = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          fullName: 'Rogue Super',
          email: 'rogue@eri.edu.in',
          phoneNumber: '9835209999',
          countryCode: '+91',
          role: 'super_admin',
          branchId: 'sobhan',
        }),
      });
      assert.equal(badStaffRole.status, 403);

      // 4. Provision Delegated Admin, Branch Manager & Student (plus suspended student)
      const adminStaffRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          fullName: 'Delegated Campus Admin',
          email: 'delegated.p2@eri.edu.in',
          phoneNumber: '9835207101',
          countryCode: '+91',
          role: 'admin',
          branchId: 'sobhan',
          branchScope: 'all',
        }),
      });
      assert.equal(adminStaffRes.status, 201);
      const delegatedAuth = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835207101',
        email: 'delegated.p2@eri.edu.in',
        password: 'Delegated#Password1',
      });
      assert.equal(delegatedAuth.user.role, 'admin');

      const mgrStaffRes = await fetch(`${baseUrl}/api/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          fullName: 'Sobhan Manager',
          email: 'manager.p2@eri.edu.in',
          phoneNumber: '9835207102',
          countryCode: '+91',
          role: 'branch_manager',
          branchId: 'sobhan',
        }),
      });
      assert.equal(mgrStaffRes.status, 201);
      const mgrAuth = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835207102',
        email: 'manager.p2@eri.edu.in',
        password: 'Manager#Password1',
      });

      const stuRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          fullName: 'Student Phase2',
          email: 'student.p2@eri.edu.in',
          phoneNumber: '9835207103',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
        }),
      });
      assert.equal(stuRes.status, 201);
      const stuAuth = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835207103',
        email: 'student.p2@eri.edu.in',
        password: 'Student#Password1',
      });

      const suspStuRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          fullName: 'Suspended Student',
          email: 'suspended.p2@eri.edu.in',
          phoneNumber: '9835207104',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
        }),
      });
      assert.equal(suspStuRes.status, 201);
      const suspStu = (await suspStuRes.json()) as { studentId: string };
      await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(suspStu.studentId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({ accountStatus: 'suspended', admissionStatus: 'Inactive' }),
      });

      // Delegated admin can read operational routes, blocked from Super Admin-only endpoints
      assert.equal(
        (await fetch(`${baseUrl}/api/admin/students`, { headers: { Authorization: `Bearer ${delegatedAuth.token}` } })).status,
        200
      );
      for (const superOnlyPath of [
        '/api/admin/security/login-history',
        '/api/admin/staff',
        '/api/admin/backup',
        '/api/admin/integrations/health',
      ]) {
        assert.equal(
          (await fetch(`${baseUrl}${superOnlyPath}`, { headers: { Authorization: `Bearer ${delegatedAuth.token}` } })).status,
          403,
          `Delegated admin must get 403 on ${superOnlyPath}`
        );
        assert.equal(
          (await fetch(`${baseUrl}${superOnlyPath}`, { headers: { Authorization: `Bearer ${mgrAuth.token}` } })).status,
          403,
          `Branch manager must get 403 on ${superOnlyPath}`
        );
        assert.equal(
          (await fetch(`${baseUrl}${superOnlyPath}`, { headers: { Authorization: `Bearer ${stuAuth.token}` } })).status,
          403,
          `Student must get 403 on ${superOnlyPath}`
        );
      }
      assert.equal(
        (await fetch(`${baseUrl}/api/admin/students`, { headers: { Authorization: `Bearer ${stuAuth.token}` } })).status,
        403
      );

      // 5. Post-setup Emergency Recovery
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/admin/emergency-recover`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: 'educationrevolution90@gmail.com',
              bootstrapKey: 'wrong_bootstrap_key',
              newPassword: 'Emergency#Password2',
              confirmPassword: 'Emergency#Password2',
            }),
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/admin/emergency-recover`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: 'delegated.p2@eri.edu.in',
              bootstrapKey: 'eri_test_bootstrap_key_2026',
              newPassword: 'Emergency#Password2',
              confirmPassword: 'Emergency#Password2',
            }),
          })
        ).status,
        403
      );

      const emergOk = await fetch(`${baseUrl}/api/auth/admin/emergency-recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'educationrevolution90@gmail.com',
          bootstrapKey: 'eri_test_bootstrap_key_2026',
          newPassword: 'Emergency#Password2',
          confirmPassword: 'Emergency#Password2',
        }),
      });
      assert.equal(emergOk.status, 200);
      // Old token invalidated by token_version bump
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${superToken}` } })).status,
        401
      );

      const loginAfterEmerg = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'educationrevolution90@gmail.com', password: 'Emergency#Password2', roleHint: 'admin' }),
      });
      assert.equal(loginAfterEmerg.status, 200);
      const tokenAfterEmerg = ((await loginAfterEmerg.json()) as { token: string }).token;

      // 6. Resend Email OTP forgot-password recovery for Super Admin
      const forgotReq = await fetch(`${baseUrl}/api/auth/forgot-password/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'educationrevolution90@gmail.com', roleHint: 'admin' }),
      });
      assert.equal(forgotReq.status, 200);
      const forgotChallengeId = ((await forgotReq.json()) as { challengeId: string }).challengeId;
      const forgotOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;
      const verifyForgot = await fetch(`${baseUrl}/api/auth/forgot-password/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: forgotChallengeId,
          email: 'educationrevolution90@gmail.com',
          otpCode: forgotOtp,
        }),
      });
      assert.equal(verifyForgot.status, 200);
      const { resetToken } = (await verifyForgot.json()) as { resetToken: string };
      const resetOk = await fetch(`${baseUrl}/api/auth/forgot-password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken,
          email: 'educationrevolution90@gmail.com',
          newPassword: 'SuperReset#Password3',
          confirmPassword: 'SuperReset#Password3',
        }),
      });
      assert.equal(resetOk.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${tokenAfterEmerg}` } })).status,
        401
      );

      // 7. Firebase-to-Worker Session Exchange
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/firebase-exchange`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken: 'fb-unverified' }),
          })
        ).status,
        403
      );
      const fbStranger = await fetch(`${baseUrl}/api/auth/firebase-exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'fb-stranger', role: 'super_admin' }),
      });
      assert.equal(fbStranger.status, 403);
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/firebase-exchange`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken: 'fb-suspended-stu' }),
          })
        ).status,
        403
      );

      const fbSuperRes = await fetch(`${baseUrl}/api/auth/firebase-exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'fb-super-valid' }),
      });
      assert.equal(fbSuperRes.status, 200);
      const fbCookies = fbSuperRes.headers.getSetCookie?.() || [fbSuperRes.headers.get('set-cookie') || ''];
      assert.ok(fbCookies.join('; ').includes('eri_session='));
      const fbSuperJson = (await fbSuperRes.json()) as { token: string; user: { role: string } };
      assert.equal(fbSuperJson.user.role, 'super_admin');

      // 8. Logout All Devices bumps token_version and invalidates sessions
      const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout-all`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${fbSuperJson.token}` },
      });
      assert.equal(logoutAllRes.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${fbSuperJson.token}` } })).status,
        401
      );

      // Re-login and inspect login_history
      const finalLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'educationrevolution90@gmail.com', password: 'SuperReset#Password3', roleHint: 'admin' }),
      });
      assert.equal(finalLogin.status, 200);
      const finalSuperToken = ((await finalLogin.json()) as { token: string }).token;

      const historyRes = await fetch(`${baseUrl}/api/admin/security/login-history?limit=100`, {
        headers: { Authorization: `Bearer ${finalSuperToken}` },
      });
      assert.equal(historyRes.status, 200);
      const historyRaw = await historyRes.text();
      assert.ok(!historyRaw.includes('SuperReset#Password3'));
      assert.ok(!historyRaw.includes('Emergency#Password2'));
      assert.ok(!historyRaw.includes('eri_test_bootstrap_key_2026'));
      assert.ok(!historyRaw.includes('$pbkdf2-sha256$'));
      assert.ok(!historyRaw.includes('$2a$'));

      const historyJson = JSON.parse(historyRaw) as {
        history: Array<{ eventType: string; success: boolean; identifierMasked: string | null }>;
        total: number;
      };
      assert.equal(historyJson.total, historyJson.history.length);
      assert.ok(historyJson.history.some((r) => r.success && r.eventType === 'LOGIN_SUCCESS'));
      assert.ok(historyJson.history.some((r) => !r.success && r.eventType === 'LOGIN_FAILED'));
      assert.ok(historyJson.history.some((r) => r.success && r.eventType === 'EMERGENCY_RECOVERY_SUCCESS'));
      assert.ok(historyJson.history.some((r) => !r.success && r.eventType === 'EMERGENCY_RECOVERY_FAILED'));
      assert.ok(historyJson.history.some((r) => r.eventType === 'FIREBASE_EXCHANGE_SUCCESS'));
      assert.ok(historyJson.history.some((r) => r.eventType === 'SESSION_REVOKED_ALL'));
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});

describe('Phase 3 — Complete Student Authentication, Unified Identifiers, Activation Tokens, Real DB Dashboard & Isolation', () => {
  it('supports student login via mobile/email/studentId/unambiguous rollNo, custom IDs, single-use activation links, password recovery/change revocation, real DB dashboard, and strict isolation', async () => {
    const tmpDbPath = path.join(os.tmpdir(), `eri-phase3-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const app = createServerApp({ dbPath: tmpDbPath });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const resendMock = installResendOtpMock();

    try {
      // 1. Initialize Super Admin & preserve compatibility
      const setupOtpReq = await fetch(`${baseUrl}/api/auth/admin/setup/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '7319785754', countryCode: '+91' }),
      });
      assert.equal(setupOtpReq.status, 200);
      const { challengeId: adminChal } = (await setupOtpReq.json()) as { challengeId: string };
      const adminOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;
      const adminSetupRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Super Admin P3',
          password: 'SuperAdminP3#Password',
          confirmPassword: 'SuperAdminP3#Password',
          challengeId: adminChal,
          otpCode: adminOtp,
        }),
      });
      assert.equal(adminSetupRes.status, 201);
      const adminJson = (await adminSetupRes.json()) as { token: string; user: { role: string } };
      assert.equal(adminJson.user.role, 'super_admin');
      const superToken = adminJson.token;

      // 2. Super Admin creates Student A with custom Student ID & unique Roll No, plus Student B & C sharing an ambiguous rollNo
      const createStuA = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          studentId: 'ERI-2026-P301',
          rollNo: 'ROLL-12A-01',
          admissionNumber: 'ADM-2026-P301',
          fullName: 'Aarav Phase Three',
          phoneNumber: '9835208301',
          countryCode: '+91',
          email: 'aarav.p3@eri.edu.in',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          board: 'CBSE',
          subjects: ['Biology', 'Chemistry'],
          feeAmount: 5000,
          paidAmount: 2000,
        }),
      });
      assert.equal(createStuA.status, 201);
      const stuAJson = (await createStuA.json()) as { studentId: string; activationStatus: string; receiptNo?: string | null };
      assert.equal(stuAJson.studentId, 'ERI-2026-P301');
      assert.equal(stuAJson.activationStatus, 'pending_activation');

      // Duplicate custom studentId -> 409
      const dupIdRes = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          studentId: 'ERI-2026-P301',
          fullName: 'Duplicate Student ID',
          phoneNumber: '9835208399',
          email: 'dup.p3@eri.edu.in',
          branchId: 'sobhan',
        }),
      });
      assert.equal(dupIdRes.status, 409);

      // Student B & C share same rollNo 'SHARED-ROLL-99' on different records -> ambiguous roll login must fail cleanly
      const createStuB = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          studentId: 'ERI-2026-P302',
          rollNo: 'SHARED-ROLL-99',
          fullName: 'Bina Allalpatti',
          phoneNumber: '9835208302',
          email: 'bina.p3@eri.edu.in',
          branchId: 'allalpatti',
          classId: 'Class 10',
          batchId: 'Found-A',
          feeAmount: 3000,
          paidAmount: 1000,
        }),
      });
      assert.equal(createStuB.status, 201);
      const stuBJson = (await createStuB.json()) as { studentId: string; receiptNo?: string | null };

      const createStuC = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          studentId: 'ERI-2026-P303',
          rollNo: 'SHARED-ROLL-99',
          fullName: 'Chirag Allalpatti',
          phoneNumber: '9835208303',
          email: 'chirag.p3@eri.edu.in',
          branchId: 'allalpatti',
          classId: 'Class 10',
          batchId: 'Found-A',
        }),
      });
      assert.equal(createStuC.status, 201);

      // 3. Admin issues single-use activation token for Student A (works even if Resend OTP isn't used!)
      const issueActRes = await fetch(`${baseUrl}/api/admin/students/ERI-2026-P301/activation-token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${superToken}` },
      });
      assert.equal(issueActRes.status, 200);
      const issueActJson = (await issueActRes.json()) as {
        issued: boolean;
        studentId: string;
        resetToken: string;
        activationPath: string;
      };
      assert.equal(issueActJson.issued, true);
      assert.equal(issueActJson.studentId, 'ERI-2026-P301');
      assert.ok(issueActJson.activationPath.includes(issueActJson.resetToken));

      const completeActRes = await fetch(`${baseUrl}/api/auth/password-reset/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken: issueActJson.resetToken,
          newPassword: 'AaravP3#Password1',
          confirmPassword: 'AaravP3#Password1',
        }),
      });
      assert.equal(completeActRes.status, 200);

      // Single-use token cannot be reused -> 400
      const reuseTokenRes = await fetch(`${baseUrl}/api/auth/password-reset/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken: issueActJson.resetToken,
          newPassword: 'AaravP3#Password2',
          confirmPassword: 'AaravP3#Password2',
        }),
      });
      assert.equal(reuseTokenRes.status, 400);

      // Activate Student B via Resend Email OTP using Student ID as identifier
      const stuBAuth = await activateExpressViaEmailOtp(baseUrl, resendMock.emails, {
        phoneNumber: '9835208302',
        email: 'bina.p3@eri.edu.in',
        password: 'BinaP3#Password1',
      });

      // 4. Unified Login Options for Student A: Mobile, Email, Student ID, Unique Roll No -> ALL resolve to SAME uid & studentId
      const loginMobile = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '9835208301', countryCode: '+91', password: 'AaravP3#Password1' }),
      });
      assert.equal(loginMobile.status, 200);
      const mobileData = (await loginMobile.json()) as { token: string; user: { uid: string; studentId: string } };

      const loginEmail = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'aarav.p3@eri.edu.in', password: 'AaravP3#Password1' }),
      });
      assert.equal(loginEmail.status, 200);
      const emailData = (await loginEmail.json()) as { token: string; user: { uid: string; studentId: string } };

      const loginStudentId = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'ERI-2026-P301', password: 'AaravP3#Password1', roleHint: 'student' }),
      });
      assert.equal(loginStudentId.status, 200);
      const idData = (await loginStudentId.json()) as { token: string; user: { uid: string; studentId: string } };

      const loginRollNo = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'ROLL-12A-01', password: 'AaravP3#Password1' }),
      });
      assert.equal(loginRollNo.status, 200);
      const rollData = (await loginRollNo.json()) as { token: string; user: { uid: string; studentId: string } };

      assert.equal(emailData.user.uid, mobileData.user.uid);
      assert.equal(idData.user.uid, mobileData.user.uid);
      assert.equal(rollData.user.uid, mobileData.user.uid);
      assert.equal(rollData.user.studentId, 'ERI-2026-P301');

      // Ambiguous Roll No login is safely rejected (401)
      const ambigRoll = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'SHARED-ROLL-99', password: 'BinaP3#Password1' }),
      });
      assert.equal(ambigRoll.status, 401);

      // Bad password & unknown identifier -> 401
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/student/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: 'ERI-2026-P301', password: 'WrongPassword@9' }),
          })
        ).status,
        401
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/student/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: 'ERI-9999-MISSING', password: 'AaravP3#Password1' }),
          })
        ).status,
        401
      );

      // 5. Forgot password using Student ID -> Resend Email OTP -> Old token revoked
      const forgotById = await fetch(`${baseUrl}/api/auth/forgot-password/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'ERI-2026-P301' }),
      });
      assert.equal(forgotById.status, 200);
      const { challengeId: fChal } = (await forgotById.json()) as { challengeId: string };
      const fOtp = resendMock.emails[resendMock.emails.length - 1].otpCode!;
      const fVerify = await fetch(`${baseUrl}/api/auth/forgot-password/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: fChal, identifier: 'ERI-2026-P301', otpCode: fOtp }),
      });
      assert.equal(fVerify.status, 200);
      const { resetToken: fTok } = (await fVerify.json()) as { resetToken: string };
      const fDone = await fetch(`${baseUrl}/api/auth/forgot-password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken: fTok,
          identifier: 'ERI-2026-P301',
          newPassword: 'AaravP3#Recovered2',
          confirmPassword: 'AaravP3#Recovered2',
        }),
      });
      assert.equal(fDone.status, 200);

      // Prior JWT revoked
      assert.equal(
        (await fetch(`${baseUrl}/api/student/dashboard`, { headers: { Authorization: `Bearer ${mobileData.token}` } })).status,
        401
      );

      const reloginRes = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'ERI-2026-P301', password: 'AaravP3#Recovered2' }),
      });
      assert.equal(reloginRes.status, 200);
      let stuAToken = ((await reloginRes.json()) as { token: string }).token;

      // Self change password also revokes previous token
      const chgRes = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stuAToken}` },
        body: JSON.stringify({
          currentPassword: 'AaravP3#Recovered2',
          newPassword: 'AaravP3#FinalPass3',
          confirmPassword: 'AaravP3#FinalPass3',
        }),
      });
      assert.equal(chgRes.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/student/me`, { headers: { Authorization: `Bearer ${stuAToken}` } })).status,
        401
      );

      stuAToken = ((await (
        await fetch(`${baseUrl}/api/auth/student/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: 'aarav.p3@eri.edu.in', password: 'AaravP3#FinalPass3' }),
        })
      ).json()) as { token: string }).token;

      // 6. Seed real DB records for Sobhan Class 12 Biology vs Allalpatti Class 10, verify Student A Dashboard isolation
      await fetch(`${baseUrl}/api/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          title: 'Sobhan Bio Genetics Notes',
          subject: 'Biology',
          classLevel: 'Class 12',
          branchId: 'sobhan',
          board: 'CBSE',
          materialType: 'PDF Notes',
        }),
      });
      await fetch(`${baseUrl}/api/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          title: 'Allalpatti Class 10 Only Notes',
          subject: 'Science',
          classLevel: 'Class 10',
          branchId: 'allalpatti',
          board: 'CBSE',
          materialType: 'PDF Notes',
        }),
      });
      await fetch(`${baseUrl}/api/videos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          title: 'Sobhan Genetics Masterclass',
          subject: 'Biology',
          classLevel: 'Class 12',
          branchId: 'sobhan',
          board: 'CBSE',
        }),
      });

      const dashARes = await fetch(`${baseUrl}/api/student/dashboard`, {
        headers: { Authorization: `Bearer ${stuAToken}` },
      });
      assert.equal(dashARes.status, 200);
      const dashA = (await dashARes.json()) as {
        profile: { studentId: string; rollNo: string; subjects: string[]; branchId: string; classId: string; board: string };
        videoLectures: Array<{ title: string }>;
        studyNotes: Array<{ title: string }>;
        notifications: { unreadCount: number; items: unknown[] };
      };
      assert.equal(dashA.profile.studentId, 'ERI-2026-P301');
      assert.equal(dashA.profile.rollNo, 'ROLL-12A-01');
      assert.deepEqual(dashA.profile.subjects, ['Biology', 'Chemistry']);
      assert.equal(dashA.profile.branchId, 'sobhan');
      assert.ok(dashA.videoLectures.some((v) => v.title === 'Sobhan Genetics Masterclass'));
      assert.ok(dashA.studyNotes.some((n) => n.title === 'Sobhan Bio Genetics Notes'));
      assert.ok(!dashA.studyNotes.some((n) => n.title === 'Allalpatti Class 10 Only Notes'));
      assert.ok(Array.isArray(dashA.notifications.items));

      // 7. Strict RBAC & Cross-Student Isolation (403)
      for (const forbidden of [
        { method: 'GET', path: '/api/admin/students' },
        { method: 'GET', path: '/api/admin/analytics' },
        { method: 'GET', path: '/api/teacher/students' },
        { method: 'GET', path: '/api/student/dashboard?studentId=ERI-2026-P302' },
        { method: 'GET', path: '/api/fees/ledger?studentId=ERI-2026-P302' },
      ]) {
        assert.equal(
          (
            await fetch(`${baseUrl}${forbidden.path}`, {
              method: forbidden.method,
              headers: { Authorization: `Bearer ${stuAToken}` },
            })
          ).status,
          403,
          `Student A must get 403 on ${forbidden.path}`
        );
      }
      if (stuBJson.receiptNo) {
        assert.equal(
          (
            await fetch(`${baseUrl}/api/fees/receipts/${encodeURIComponent(stuBJson.receiptNo)}`, {
              headers: { Authorization: `Bearer ${stuAToken}` },
            })
          ).status,
          403
        );
      }

      // Admin deactivates Student B -> Student B login immediately returns 403
      await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(stuBJson.studentId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({ accountStatus: 'suspended', admissionStatus: 'Inactive' }),
      });
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/student/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: 'bina.p3@eri.edu.in', password: 'BinaP3#Password1' }),
          })
        ).status,
        403
      );
      // Confirm Student B activation check token cannot still access protected data after deactivation
      assert.equal(
        (
          await fetch(`${baseUrl}/api/student/dashboard`, {
            headers: { Authorization: `Bearer ${stuBAuth.token}` },
          })
        ).status,
        401
      );
    } finally {
      resendMock.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
    }
  });
});





