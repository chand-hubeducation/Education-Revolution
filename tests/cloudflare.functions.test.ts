import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { onRequest } from '../functions/api/[[route]]';
import worker from '../worker';
import { hashPasswordPbkdf2, verifySessionToken } from '../functions/_lib/security';
import { CloudflareEnv, D1Database, D1PreparedStatement, PagesEventContext } from '../functions/_lib/types';
import { verifyPassword as verifyExpressPassword } from '../server/security';

class SqliteD1Prepared implements D1PreparedStatement {
  private values: SQLInputValue[] = [];
  constructor(private db: DatabaseSync, private sql: string) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values.map((v) => (v === undefined ? null : (v as SQLInputValue)));
    return this;
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.values) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName) return (row[colName] as T) ?? null;
    return row as T;
  }

  async run<T = Record<string, unknown>>() {
    const info = this.db.prepare(this.sql).run(...this.values);
    return {
      success: true,
      meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) },
      results: [] as T[],
    };
  }

  async all<T = Record<string, unknown>>() {
    const rows = this.db.prepare(this.sql).all(...this.values) as T[];
    return { results: rows, success: true, meta: {} };
  }
}

function createInMemoryD1(): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  return {
    prepare(query: string) {
      return new SqliteD1Prepared(sqlite, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const out: Array<{ results?: T[]; success: boolean }> = [];
        for (const stmt of statements) {
          const res = await stmt.run<T>();
          out.push({ success: res.success, results: res.results });
        }
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string) {
      const t0 = Date.now();
      sqlite.exec(query);
      return { count: 1, duration: Date.now() - t0 };
    },
  };
}

async function callCf(
  env: CloudflareEnv,
  method: string,
  routePath: string,
  options?: {
    body?: unknown;
    headers?: Record<string, string>;
    rawBody?: string;
    binaryBody?: Uint8Array | ArrayBuffer;
    formData?: FormData;
  }
): Promise<Response> {
  const headers = new Headers(options?.headers || {});
  let body: BodyInit | undefined;
  if (options?.formData !== undefined) {
    body = options.formData;
  } else if (options?.binaryBody !== undefined) {
    body = options.binaryBody as unknown as BodyInit;
  } else if (options?.rawBody !== undefined) {
    body = options.rawBody;
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  } else if (options?.body !== undefined) {
    body = JSON.stringify(options.body);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  }

  const req = new Request(`https://eri-darbhanga.pages.dev${routePath}`, {
    method,
    headers,
    body,
  });

  const cleanPath = routePath.split('?')[0];
  const ctx: PagesEventContext<CloudflareEnv> = {
    request: req,
    env,
    params: { route: cleanPath.replace(/^\/api\/?/, '').split('/').filter(Boolean) },
  };
  return onRequest(ctx);
}

function createInMemoryR2Bucket(): NonNullable<CloudflareEnv['MEDIA_BUCKET']> {
  const objects = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    async put(key, value, options) {
      let bytes: Uint8Array;
      if (typeof value === 'string') {
        bytes = new TextEncoder().encode(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value);
      } else if (ArrayBuffer.isView(value)) {
        bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      } else {
        bytes = new Uint8Array(await new Response(value).arrayBuffer());
      }
      objects.set(key, {
        data: bytes,
        contentType: options?.httpMetadata?.contentType || 'application/octet-stream',
      });
      return { key };
    },
    async get(key, options) {
      const entry = objects.get(key);
      if (!entry) return null;
      let slice = entry.data;
      if (options?.range) {
        if (options.range.suffix !== undefined) {
          slice = entry.data.slice(Math.max(0, entry.data.byteLength - options.range.suffix));
        } else {
          const offset = options.range.offset ?? 0;
          const length = options.range.length;
          slice = length !== undefined ? entry.data.slice(offset, offset + length) : entry.data.slice(offset);
        }
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(slice);
          controller.close();
        },
      });
      return {
        body: stream,
        size: entry.data.byteLength,
        httpMetadata: { contentType: entry.contentType },
        writeHttpMetadata(headers: Headers) {
          headers.set('Content-Type', entry.contentType);
        },
      };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

interface CapturedResendEmail {
  to: string[];
  subject: string;
  html: string;
  otpCode: string | null;
}

async function activateCfAccountViaEmailOtp(
  env: CloudflareEnv,
  getEmails: () => CapturedResendEmail[],
  params: { phoneNumber: string; countryCode?: string; email?: string; password: string; rememberMe?: boolean }
) {
  const beforeCount = getEmails().length;
  const reqOtp = await callCf(env, 'POST', '/api/auth/activate/request-otp', {
    body: {
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      email: params.email,
    },
  });
  assert.equal(reqOtp.status, 200);
  const reqData = (await reqOtp.json()) as { challengeId: string; sent: boolean; maskedEmail?: string };
  assert.equal(reqData.sent, true);

  const emails = getEmails();
  assert.ok(emails.length > beforeCount, 'Expected Resend OTP email to be dispatched');
  const otpCode = emails[emails.length - 1].otpCode;
  assert.ok(otpCode && /^\d{6}$/.test(otpCode), 'Expected 6-digit OTP code in Resend email body');

  const verRes = await callCf(env, 'POST', '/api/auth/activate/verify-otp', {
    body: {
      challengeId: reqData.challengeId,
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      otpCode,
    },
  });
  assert.equal(verRes.status, 200);
  const verData = (await verRes.json()) as { verified: boolean; verificationToken: string };
  assert.equal(verData.verified, true);

  const compRes = await callCf(env, 'POST', '/api/auth/activate/complete', {
    body: {
      verificationToken: verData.verificationToken,
      phoneNumber: params.phoneNumber,
      countryCode: params.countryCode || '+91',
      password: params.password,
      confirmPassword: params.password,
      rememberMe: params.rememberMe,
    },
  });
  assert.equal(compRes.status, 200);
  const compCookie = compRes.headers.get('set-cookie') || '';
  const compData = (await compRes.json()) as {
    activated: boolean;
    token: string;
    csrfToken: string;
    user: { uid: string; role: string; activationStatus?: string };
  };
  assert.equal(compData.activated, true);
  return { ...compData, setCookie: compCookie };
}

describe('Cloudflare Pages Functions Backend Audit & Parity', () => {
  it('contains zero Node-only imports or process.env access inside /functions/', () => {
    const fnDir = path.resolve(process.cwd(), 'functions');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(fnDir);
    assert.ok(files.length >= 4);

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      assert.ok(!/from\s+['"]node:/.test(content), `Found forbidden node:* import in ${file}`);
      assert.ok(!/\bprocess\.env\b/.test(content), `Found forbidden process.env reference in ${file}`);
    }
  });

  it('fails closed when SESSION_SECRET is missing or too short and keeps PBKDF2 cross-compatible with Express', async () => {
    const db = createInMemoryD1();
    const envNoSecret: CloudflareEnv = { DB: db };

    const healthRes = await callCf(envNoSecret, 'GET', '/api/health');
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      runtime: string;
      databaseConnected: boolean;
      sessionSecretConfigured: boolean;
    };
    assert.equal(healthJson.runtime, 'cloudflare-pages-functions');
    assert.equal(healthJson.databaseConnected, true);
    assert.equal(healthJson.sessionSecretConfigured, false);

    // Token verification must fail closed without valid secret
    assert.equal(await verifySessionToken(envNoSecret, 'a.b.c'), null);
    assert.equal(await verifySessionToken({ DB: db, SESSION_SECRET: 'too_short' }, 'a.b.c'), null);

    // Admin setup must not issue a session when SESSION_SECRET is absent
    const setupFail = await callCf(envNoSecret, 'POST', '/api/auth/admin/setup', {
      body: {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'Super Admin',
        password: 'AdminPass@2026',
        confirmPassword: 'AdminPass@2026',
      },
    });
    assert.ok(setupFail.status >= 400);

    // Cross-runtime PBKDF2 compatibility: hash minted on Edge Web Crypto verifies in Express Node crypto
    const edgeHash = await hashPasswordPbkdf2('CrossRuntimePass@2026');
    assert.ok(edgeHash.startsWith('$pbkdf2-sha256$100000$'));
    assert.equal(await verifyExpressPassword('CrossRuntimePass@2026', edgeHash), true);
    assert.equal(await verifyExpressPassword('WrongPass@2026', edgeHash), false);
  });

  it('runs D1 migrations 0001-0004 and supports PBKDF2-SHA256 zero-Wasm, legacy upgrade, CSRF, Email OTP activation & recovery, mobile+password login, Resend, WhatsApp, LiveKit, health probe, and D1 rate limiting', async () => {
    const db = createInMemoryD1();
    const migrationSql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/0001_eri_schema.sql'), 'utf8');
    const hardeningSql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/0002_auth_hardening.sql'), 'utf8');
    const masterUpgradeSql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/0003_master_upgrade.sql'), 'utf8');
    const emailOtpSql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/0004_secure_email_otp_auth.sql'), 'utf8');
    await db.exec(migrationSql);
    await db.exec(hardeningSql);
    await db.exec(masterUpgradeSql);
    await db.exec(emailOtpSql);

    // Ensure PBKDF2-SHA256 on Edge WebCrypto verifies cleanly in Express Node runtime too
    const edgePbkdf2 = await hashPasswordPbkdf2('EdgePbkdf2Parity@2026');
    assert.ok(edgePbkdf2.startsWith('$pbkdf2-sha256$100000$'));
    assert.equal(await verifyExpressPassword('EdgePbkdf2Parity@2026', edgePbkdf2), true);

    const env: CloudflareEnv = {
      DB: db,
      SESSION_SECRET: 'cloudflare_edge_test_session_secret_2026',
      ADMIN_BOOTSTRAP_KEY: 'cf_edge_bootstrap_key_2026',
      FIREBASE_PROJECT_ID: 'industrious-dimension-50z9n',
      RESEND_API_KEY: 're_cf_secret_key',
      NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      ADMIN_ALERT_EMAIL: 'educationrevolution90@gmail.com',
      WHATSAPP_ACCESS_TOKEN: 'EAAG_cf_secret_wa_token',
      WHATSAPP_PHONE_NUMBER_ID: '9988776655',
      LIVEKIT_URL: 'wss://eri-edge.livekit.cloud',
      LIVEKIT_API_KEY: 'LKCFKey',
      LIVEKIT_API_SECRET: 'LKCFSecret_SuperLong_2026',
      GEMINI_API_KEY: 'AIza_cf_secret_gemini',
      RAZORPAY_KEY_ID: 'rzp_cf_key',
      RAZORPAY_KEY_SECRET: 'CF_RZP_SECRET',
      RAZORPAY_WEBHOOK_SECRET: 'CF_RZP_WEBHOOK_SECRET',
    };

    const origFetch = globalThis.fetch;
    const capturedEmails: CapturedResendEmail[] = [];

    try {
      // 1. Capabilities confirm Resend Email OTP ONLY (no SMS OTP), Admin-Assisted fallback, disabled Razorpay, and ready LiveKit & Resend
      const capsRes = await callCf(env, 'GET', '/api/auth/capabilities');
      assert.equal(capsRes.status, 200);
      const caps = (await capsRes.json()) as Record<string, unknown>;
      assert.equal(caps.emailOtpEnabled, true);
      assert.equal(caps.emailOtpConfigured, true);
      assert.deepEqual(caps.emailOtpPurposeOnly, ['activation', 'password_recovery']);
      assert.equal(caps.publicStudentSelfRegistrationDisabled, true);
      assert.equal(caps.adminAssistedResetEnabled, true);
      assert.equal(caps.razorpayEnabled, false);
      assert.equal(caps.livekitEnabled, true);
      assert.equal(caps.emailNotificationsConfigured, true);
      assert.ok(!('smsOtpConfigured' in caps));
      assert.ok(!('twilioEnabled' in caps));
      assert.ok(!('msg91Enabled' in caps));

      // Legacy SMS OTP routes permanently disabled (410 Gone)
      const otpDisabledRes = await callCf(env, 'POST', '/api/auth/student/send-otp', {
        body: { phoneNumber: '9876543210', countryCode: '+91', purpose: 'student_register' },
      });
      assert.equal(otpDisabledRes.status, 410);

      // Non-local HTTP submission rejected on password route (403)
      const insecureCf = await onRequest({
        request: new Request('http://eri-darbhanga.pages.dev/api/auth/admin/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-proto': 'http' },
          body: JSON.stringify({ phoneNumber: '7319785754', password: 'AdminPass@2026', confirmPassword: 'AdminPass@2026' }),
        }),
        env,
        params: { route: ['auth', 'admin', 'setup'] },
      });
      assert.equal(insecureCf.status, 403);

      // Install mocked outbound fetch capturing Resend Email OTP payloads before Admin setup OTP flow
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://api.resend.com/domains') {
          return new Response(JSON.stringify({ data: [{ name: 'eri.edu.in', status: 'verified' }] }), { status: 200 });
        }
        if (url === 'https://api.resend.com/emails') {
          let payload: { to?: string[]; subject?: string; html?: string; text?: string } = {};
          try {
            if (typeof init?.body === 'string') payload = JSON.parse(init.body);
          } catch {
            // ignore
          }
          const bodyStr = `${payload.text || ''}\n${payload.subject || ''}\n${payload.html || ''}`;
          const otpMatch =
            (payload.text || '').match(/Verification Code:\s*(\d{6})/) ||
            (payload.subject || '').match(/OTP:\s*(\d{6})/) ||
            (payload.html || '').match(/>\s*(\d{6})\s*</);
          capturedEmails.push({
            to: Array.isArray(payload.to) ? payload.to : [],
            subject: String(payload.subject || ''),
            html: bodyStr,
            otpCode: otpMatch ? otpMatch[1] : null,
          });
          return new Response(JSON.stringify({ id: 're_cf_msg_101' }), { status: 200 });
        }
        if (url.startsWith('https://graph.facebook.com/v21.0/9988776655?')) {
          return new Response(JSON.stringify({ id: '9988776655', verified_name: 'ERI Official' }), { status: 200 });
        }
        if (url === 'https://graph.facebook.com/v21.0/9988776655/messages') {
          return new Response(JSON.stringify({ messages: [{ id: 'wamid.cf.7788' }] }), { status: 200 });
        }
        if (url.startsWith('https://eri-edge.livekit.cloud')) {
          return new Response('', { status: 200 });
        }
        if (url.startsWith('https://generativelanguage.googleapis.com/')) {
          return new Response(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }] }), { status: 200 });
        }
        if (url.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/')) {
          return new Response(JSON.stringify({ keys: [{ kid: 'cf_k1' }] }), { status: 200 });
        }
        if (url === 'https://api.razorpay.com/v1/orders') {
          return new Response(JSON.stringify({ id: 'order_cf_555', amount: 150000, currency: 'INR' }), { status: 200 });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      // 2. Super Admin setup MUST reject unverified calls (403 ADMIN_BOOTSTRAP_VERIFICATION_REQUIRED),
      // then verify via Resend Email OTP to educationrevolution90@gmail.com -> set HttpOnly cookies & PBKDF2-SHA256 hash
      const unverifiedSetup = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir CF',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
        },
      });
      assert.equal(unverifiedSetup.status, 403);
      assert.equal(((await unverifiedSetup.json()) as { code: string }).code, 'ADMIN_BOOTSTRAP_VERIFICATION_REQUIRED');

      const setupOtpReq = await callCf(env, 'POST', '/api/auth/admin/setup/request-otp', {
        body: { phoneNumber: '7319785754', countryCode: '+91' },
      });
      assert.equal(setupOtpReq.status, 200);
      const setupOtpReqJson = (await setupOtpReq.json()) as { sent: boolean; challengeId: string };
      assert.equal(setupOtpReqJson.sent, true);
      const adminSetupOtp = capturedEmails[capturedEmails.length - 1]?.otpCode;
      assert.ok(adminSetupOtp && /^\d{6}$/.test(adminSetupOtp));

      const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir CF',
          password: 'AdminPass@2026',
          confirmPassword: 'AdminPass@2026',
          challengeId: setupOtpReqJson.challengeId,
          otpCode: adminSetupOtp,
        },
      });
      assert.equal(setupRes.status, 201);
      const setCookie = setupRes.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('eri_session='));
      assert.ok(setCookie.includes('eri_csrf='));
      assert.ok(setCookie.includes('HttpOnly'));
      const setupJson = (await setupRes.json()) as { token: string; csrfToken: string; user: { role: string } };
      assert.equal(setupJson.user.role, 'super_admin');

      const adminHashRow = await db
        .prepare('SELECT password_hash FROM auth_accounts WHERE uid = ?')
        .bind('admin_super_7319785754')
        .first<{ password_hash: string }>();
      assert.ok(adminHashRow?.password_hash.startsWith('$pbkdf2-sha256$100000$'));

      // Public self-registration is permanently closed (403 SELF_REGISTRATION_DISABLED)
      const selfRegBlocked = await callCf(env, 'POST', '/api/auth/student/register', {
        body: { fullName: 'Blocked SelfReg', phoneNumber: '9876543210', password: 'EdgePass@2026' },
      });
      assert.equal(selfRegBlocked.status, 403);
      assert.equal(((await selfRegBlocked.json()) as { code: string }).code, 'SELF_REGISTRATION_DISABLED');

      // Admin pre-registers Priya without temporary password -> First-Time Gmail OTP activation -> 7-day Remember Me session
      const priyaPreReg = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          fullName: 'Priya Edge Student',
          phoneNumber: '9876543210',
          countryCode: '+91',
          email: 'priya.edge@gmail.com',
          admissionNumber: 'ERI-ADM-EDGE1',
          guardianName: 'Ramesh Kumar',
          classId: 'Class 12',
          subject: 'Biology',
          branchId: 'sobhan',
        },
      });
      assert.equal(priyaPreReg.status, 201);
      const priyaText = await priyaPreReg.text();
      assert.ok(!priyaText.includes('password_hash'));
      assert.ok(!priyaText.includes('temporaryPassword'));
      const priyaPreJson = JSON.parse(priyaText) as {
        studentId: string;
        admissionNumber: string;
        activationStatus: string;
      };
      assert.equal(priyaPreJson.admissionNumber, 'ERI-ADM-EDGE1');
      assert.equal(priyaPreJson.activationStatus, 'pending_activation');

      // Login before first-time activation blocked 403 ACCOUNT_PENDING_ACTIVATION
      const preActLogin = await callCf(env, 'POST', '/api/auth/login', {
        body: { phoneNumber: '9876543210', countryCode: '+91', password: 'EdgePass@2026' },
      });
      assert.equal(preActLogin.status, 403);
      assert.equal(((await preActLogin.json()) as { code: string }).code, 'ACCOUNT_PENDING_ACTIVATION');

      // Complete activation via Resend Gmail OTP & verify 60s resend cooldown
      const regJson = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9876543210',
        countryCode: '+91',
        email: 'priya.edge@gmail.com',
        password: 'EdgePass@2026',
        rememberMe: true,
      });
      assert.ok(regJson.setCookie.includes('Max-Age=604800'), 'Remember me must issue 7-day cookie');
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(
        capturedEmails.some((e) => e.to.includes('priya.edge@gmail.com') && e.html.toLowerCase().includes('activated')),
        'Expected Resend security confirmation email after activation'
      );

      // Cookie-based change-password without CSRF fails 403; with CSRF succeeds 200 & revokes old token
      const stuCookieHeader = `eri_session=${encodeURIComponent(regJson.token)}; eri_csrf=${encodeURIComponent(regJson.csrfToken)}`;
      const csrfFailRes = await callCf(env, 'POST', '/api/auth/change-password', {
        headers: { Cookie: stuCookieHeader },
        body: {
          currentPassword: 'EdgePass@2026',
          newPassword: 'EdgePassNew@2026',
          confirmPassword: 'EdgePassNew@2026',
        },
      });
      assert.equal(csrfFailRes.status, 403);

      const csrfOkRes = await callCf(env, 'POST', '/api/auth/change-password', {
        headers: { Cookie: stuCookieHeader, 'X-CSRF-Token': regJson.csrfToken },
        body: {
          currentPassword: 'EdgePass@2026',
          newPassword: 'EdgePassNew@2026',
          confirmPassword: 'EdgePassNew@2026',
        },
      });
      assert.equal(csrfOkRes.status, 200);

      const postRevoke = await callCf(env, 'GET', '/api/student/me', {
        headers: { Authorization: `Bearer ${regJson.token}` },
      });
      assert.equal(postRevoke.status, 401);

      // Re-login with new password
      const stuLogin = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { phoneNumber: '9876543210', countryCode: '+91', password: 'EdgePassNew@2026' },
      });
      assert.equal(stuLogin.status, 200);
      const stuJson = (await stuLogin.json()) as { token: string };

      // Seed legacy SHA256/weak-iteration account in D1 and confirm login upgrades hash to PBKDF2-SHA256
      const legacyHash = await hashPasswordPbkdf2('EdgeLegacy@2026');
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO auth_accounts (
            uid, student_id, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum, registration_method,
            phone_verified, email_verified, admission_status, account_status, token_version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '+91', NULL, ?, 'student', '["view_self_profile"]', 'sobhan', 'none', 'cbse', 'legacy', 0, 0, 'Admitted', 'active', 1, ?, ?)`
        )
        .bind('stu_cf_legacy', 'ERI-CF-LEG', 'CF Legacy Student', '+919111122222', legacyHash, nowIso, nowIso)
        .run();

      const legacyLogin = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { phoneNumber: '9111122222', countryCode: '+91', password: 'EdgeLegacy@2026' },
      });
      assert.equal(legacyLogin.status, 200);
      const upgradedRow = await db
        .prepare('SELECT password_hash FROM auth_accounts WHERE uid = ?')
        .bind('stu_cf_legacy')
        .first<{ password_hash: string }>();
      assert.ok(upgradedRow?.password_hash.startsWith('$pbkdf2-sha256$100000$'));

      // Progressive lockout on 5 failed logins -> 429
      for (let i = 0; i < 5; i += 1) {
        const failRes = await callCf(env, 'POST', '/api/auth/student/login', {
          body: { phoneNumber: '9111122222', countryCode: '+91', password: 'WrongPassword@1' },
        });
        assert.equal(failRes.status, 401);
      }
      const lockedRes = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { phoneNumber: '9111122222', countryCode: '+91', password: 'EdgeLegacy@2026' },
      });
      assert.equal(lockedRes.status, 429);

      // Passwordless teacher pre-registration + Gmail OTP activation + branch-scoped roster
      const badTeacher = await callCf(env, 'POST', '/api/admin/teachers', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          fullName: 'Faculty Bad',
          phoneNumber: '9811199999',
          email: 'bad.faculty@eri.edu.in',
          password: 'NeverSetByAdmin@1',
        },
      });
      assert.equal(badTeacher.status, 400);

      const goodTeacher = await callCf(env, 'POST', '/api/admin/teachers', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          fullName: 'Faculty Edge',
          phoneNumber: '9811122334',
          email: 'faculty.edge@eri.edu.in',
          branchId: 'sobhan',
          subject: 'Biology',
        },
      });
      assert.equal(goodTeacher.status, 201);
      const tCreatedText = await goodTeacher.text();
      assert.ok(!tCreatedText.includes('onboardingToken'));
      assert.ok(!tCreatedText.includes('temporaryPassword'));

      await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9811122334',
        countryCode: '+91',
        password: 'FacultyEdgePass@2026',
      });

      const unverifiedTeacher = await callCf(env, 'POST', '/api/auth/teacher/login', {
        body: { phoneNumber: '9811122334', countryCode: '+91', password: 'FacultyEdgePass@2026' },
      });
      assert.equal(unverifiedTeacher.status, 403);
      assert.equal(((await unverifiedTeacher.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

      const tLogin = await callCf(env, 'POST', '/api/auth/teacher/login', {
        body: { email: 'faculty.edge@eri.edu.in', password: 'FacultyEdgePass@2026' },
      });
      assert.equal(tLogin.status, 200);
      const tToken = ((await tLogin.json()) as { token: string }).token;

      const tRoster = await callCf(env, 'GET', '/api/teacher/students', {
        headers: { Authorization: `Bearer ${tToken}` },
      });
      assert.equal(tRoster.status, 200);
      const tRosterText = await tRoster.text();
      assert.ok(!tRosterText.includes('password_hash'));
      assert.ok(!tRosterText.includes('+919876543210'));

      // Forgot Password via Resend Gmail OTP (with 60s cooldown, wrong-OTP attempt tracking & session revocation)
      const forgotReq = await callCf(env, 'POST', '/api/auth/forgot-password/request-otp', {
        body: { phoneNumber: '9876543210', countryCode: '+91' },
      });
      assert.equal(forgotReq.status, 200);
      const forgotReqJson = (await forgotReq.json()) as { challengeId: string; sent: boolean; maskedEmail?: string };
      assert.equal(forgotReqJson.sent, true);
      assert.ok(forgotReqJson.maskedEmail?.includes('@'));
      const forgotOtp = capturedEmails[capturedEmails.length - 1].otpCode!;
      assert.ok(/^\d{6}$/.test(forgotOtp));

      // Resend cooldown enforced (429 Retry-After)
      const forgotCooldown = await callCf(env, 'POST', '/api/auth/forgot-password/request-otp', {
        body: { phoneNumber: '9876543210', countryCode: '+91' },
      });
      assert.equal(forgotCooldown.status, 429);

      // Verify OTP & reset password
      const forgotVerify = await callCf(env, 'POST', '/api/auth/forgot-password/verify-otp', {
        body: { challengeId: forgotReqJson.challengeId, phoneNumber: '9876543210', countryCode: '+91', otpCode: forgotOtp },
      });
      assert.equal(forgotVerify.status, 200);
      const resetTok = ((await forgotVerify.json()) as { resetToken: string }).resetToken;

      const forgotReset = await callCf(env, 'POST', '/api/auth/forgot-password/reset', {
        body: {
          resetToken: resetTok,
          phoneNumber: '9876543210',
          countryCode: '+91',
          newPassword: 'EdgeOtpRecovered@2026',
          confirmPassword: 'EdgeOtpRecovered@2026',
        },
      });
      assert.equal(forgotReset.status, 200);

      // Also test Admin-assisted password reset queue fallback -> approve -> complete
      const reqReset = await callCf(env, 'POST', '/api/auth/password-reset/request', {
        body: { identifier: '9876543210', countryCode: '+91', note: 'Parent phone verified' },
      });
      assert.equal(reqReset.status, 200);

      const listResets = await callCf(env, 'GET', '/api/admin/password-resets', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
      });
      assert.equal(listResets.status, 200);
      const listJson = (await listResets.json()) as { requests: Array<{ request_id: string; status: string }> };
      const pending = listJson.requests.find((r) => r.status === 'pending');
      assert.ok(pending);

      const approveReset = await callCf(env, 'POST', `/api/admin/password-resets/${pending.request_id}/approve`, {
        headers: { Authorization: `Bearer ${setupJson.token}` },
      });
      assert.equal(approveReset.status, 200);
      const approvedBody = (await approveReset.json()) as { resetToken: string };

      const completeReset = await callCf(env, 'POST', '/api/auth/password-reset/complete', {
        body: {
          resetToken: approvedBody.resetToken,
          newPassword: 'EdgeStudentRecovered@2026',
          confirmPassword: 'EdgeStudentRecovered@2026',
        },
      });
      assert.equal(completeReset.status, 200);

      // Old student token revoked -> refresh login for downstream service tests
      assert.equal(
        (
          await callCf(env, 'GET', '/api/student/me', {
            headers: { Authorization: `Bearer ${stuJson.token}` },
          })
        ).status,
        401
      );
      const freshStuLogin = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { phoneNumber: '9876543210', countryCode: '+91', password: 'EdgeStudentRecovered@2026' },
      });
      assert.equal(freshStuLogin.status, 200);
      const freshStuToken = ((await freshStuLogin.json()) as { token: string }).token;

      // 4. Admin health probe verifies active integrations (without Twilio/MSG91) and zero secret leaks
      assert.equal(
        (
          await callCf(env, 'POST', '/api/admin/integrations/health/probe', {
            headers: { Authorization: `Bearer ${freshStuToken}` },
          })
        ).status,
        403
      );

      const probeRes = await callCf(env, 'POST', '/api/admin/integrations/health/probe', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
      });
      assert.equal(probeRes.status, 200);
      const probeText = await probeRes.text();
      assert.ok(!probeText.toLowerCase().includes('twilio'), 'Health response must not contain removed Twilio');
      assert.ok(!probeText.toLowerCase().includes('msg91'), 'Health response must not contain removed MSG91');
      for (const secret of [
        're_cf_secret_key',
        'EAAG_cf_secret_wa_token',
        'LKCFSecret_SuperLong_2026',
        'AIza_cf_secret_gemini',
        'CF_RZP_SECRET',
        'CF_RZP_WEBHOOK_SECRET',
      ]) {
        assert.ok(!probeText.includes(secret), `Cloudflare health probe leaked secret: ${secret}`);
      }
      const probeData = JSON.parse(probeText) as {
        runtime: string;
        services: Array<{ id: string; operational: string }>;
      };
      assert.equal(probeData.runtime, 'cloudflare-pages-functions');
      assert.equal(probeData.services.find((s) => s.id === 'database')?.operational, 'operational');
      assert.equal(probeData.services.find((s) => s.id === 'resend')?.operational, 'operational');
      assert.equal(probeData.services.find((s) => s.id === 'whatsapp')?.operational, 'operational');
      assert.equal(probeData.services.find((s) => s.id === 'livekit')?.operational, 'operational');
      assert.equal(probeData.services.find((s) => s.id === 'razorpay')?.operational, 'disabled');

      // 5. Resend admin test email & WhatsApp dispatch confirmation
      const emailTest = await callCf(env, 'POST', '/api/admin/email/test', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
      });
      assert.equal(emailTest.status, 200);
      assert.equal(((await emailTest.json()) as { messageId: string }).messageId, 're_cf_msg_101');

      const waOk = await callCf(env, 'POST', '/api/whatsapp/dispatch', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: { toPhone: '919876543210', message: 'Admission approved' },
      });
      assert.equal(waOk.status, 200);
      assert.equal(((await waOk.json()) as { messageId: string }).messageId, 'wamid.cf.7788');

      // 6. LiveKit Edge Web Crypto HS256 JWT minting
      const lkRes = await callCf(env, 'POST', '/api/livekit/token', {
        headers: { Authorization: `Bearer ${freshStuToken}` },
        body: { roomName: 'class-12-bio' },
      });
      assert.equal(lkRes.status, 200);
      const lkJson = (await lkRes.json()) as { token: string; canPublish: boolean };
      assert.equal(lkJson.canPublish, false);
      const [h, p, s] = lkJson.token.split('.');
      const checkSig = crypto
        .createHmac('sha256', env.LIVEKIT_API_SECRET!)
        .update(`${h}.${p}`)
        .digest('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
      assert.equal(s, checkSig);

      // 7. Optional Razorpay stays 503 when disabled, persists order & webhook when RAZORPAY_ENABLED='true'
      assert.equal(
        (
          await callCf(env, 'POST', '/api/payments/razorpay/create-order', {
            headers: { Authorization: `Bearer ${freshStuToken}` },
            body: { amountInr: 1500 },
          })
        ).status,
        503
      );

      env.RAZORPAY_ENABLED = 'true';
      const rzpOrderRes = await callCf(env, 'POST', '/api/payments/razorpay/create-order', {
        headers: { Authorization: `Bearer ${freshStuToken}` },
        body: { amountInr: 1500 },
      });
      assert.equal(rzpOrderRes.status, 200);
      const rzpOrder = (await rzpOrderRes.json()) as { order: { id: string } };
      assert.equal(rzpOrder.order.id, 'order_cf_555');

      const sigValid = crypto
        .createHmac('sha256', env.RAZORPAY_KEY_SECRET!)
        .update('order_cf_555|pay_cf_1')
        .digest('hex');
      const verifyPayRes = await callCf(env, 'POST', '/api/payments/razorpay/verify-signature', {
        headers: { Authorization: `Bearer ${freshStuToken}` },
        body: { razorpay_order_id: 'order_cf_555', razorpay_payment_id: 'pay_cf_1', razorpay_signature: sigValid },
      });
      assert.equal(verifyPayRes.status, 200);

      const whBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_cf_1', order_id: 'order_cf_555' } } },
      });
      const whSig = crypto.createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET!).update(whBody).digest('hex');
      const whRes = await callCf(env, 'POST', '/api/payments/razorpay/webhook', {
        headers: { 'x-razorpay-signature': whSig },
        rawBody: whBody,
      });
      assert.equal(whRes.status, 200);

      const savedOrder = await db
        .prepare('SELECT status, signature_verified, payment_id FROM payment_orders WHERE order_id = ?')
        .bind('order_cf_555')
        .first<{ status: string; signature_verified: number; payment_id: string }>();
      assert.equal(savedOrder?.status, 'paid');
      assert.equal(savedOrder?.signature_verified, 1);
      assert.equal(savedOrder?.payment_id, 'pay_cf_1');

      // 8. D1 rate limiter enforces 429 after maxRequests across password-reset requests
      let gotRateLimited = false;
      for (let i = 0; i < 6; i += 1) {
        const res = await callCf(env, 'POST', '/api/auth/password-reset/request', {
          headers: { 'cf-connecting-ip': '203.0.113.77' },
          body: { identifier: `987650000${i}`, countryCode: '+91' },
        });
        if (res.status === 429) {
          gotRateLimited = true;
          assert.ok(Number(res.headers.get('retry-after')) >= 1);
          break;
        }
      }
      assert.equal(gotRateLimited, true);
      const rateRow = await db
        .prepare('SELECT hits_json FROM rate_limits WHERE bucket_key = ?')
        .bind('pwr_request:203.0.113.77')
        .first<{ hits_json: string }>();
      assert.equal(JSON.parse(rateRow?.hits_json || '[]').length, 5);

      // 9. Master Upgrade Phase 1 D1 parity: branch_manager pre-registration + Gmail OTP activation, safe backup, 13-module feature flags
      const badMgrIssueTemp = await callCf(env, 'POST', '/api/admin/staff', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          role: 'branch_manager',
          fullName: 'Bad Temp Manager',
          phoneNumber: '9822200000',
          email: 'bad.temp.mgr@eri.edu.in',
          branchId: 'allalpatti',
          issueTemporaryPassword: true,
        },
      });
      assert.equal(badMgrIssueTemp.status, 400);

      const mgrCreateRes = await callCf(env, 'POST', '/api/admin/staff', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          role: 'branch_manager',
          fullName: 'Allalpatti CF Manager',
          phoneNumber: '9822233445',
          email: 'cf.manager@eri.edu.in',
          branchId: 'allalpatti',
        },
      });
      assert.equal(mgrCreateRes.status, 201);
      const mgrCreated = (await mgrCreateRes.json()) as {
        activationStatus: string;
        staff: { role: string; branchId: string; activationStatus?: string };
      };
      assert.ok(!('temporaryPassword' in mgrCreated));
      assert.equal(mgrCreated.activationStatus, 'pending_activation');
      assert.equal(mgrCreated.staff.role, 'branch_manager');
      assert.equal(mgrCreated.staff.branchId, 'allalpatti');

      await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9822233445',
        countryCode: '+91',
        password: 'CfManagerPass@2026',
      });

      const mgrUnverifiedMobileRes = await callCf(env, 'POST', '/api/auth/login', {
        body: { phoneNumber: '9822233445', countryCode: '+91', password: 'CfManagerPass@2026', roleHint: 'admin' },
      });
      assert.equal(mgrUnverifiedMobileRes.status, 403);
      assert.equal(((await mgrUnverifiedMobileRes.json()) as { code?: string }).code, 'PHONE_NOT_VERIFIED');

      const mgrLoginRes = await callCf(env, 'POST', '/api/auth/login', {
        body: { email: 'cf.manager@eri.edu.in', password: 'CfManagerPass@2026', roleHint: 'admin' },
      });
      assert.equal(mgrLoginRes.status, 200);
      const mgrToken = ((await mgrLoginRes.json()) as { token: string }).token;

      // Sobhan student should not be visible or editable by Allalpatti manager
      const mgrStudentsRes = await callCf(env, 'GET', '/api/admin/students', {
        headers: { Authorization: `Bearer ${mgrToken}` },
      });
      assert.equal(mgrStudentsRes.status, 200);
      const mgrStudents = (await mgrStudentsRes.json()) as { students: Array<{ branch_id: string }> };
      assert.equal(mgrStudents.students.length, 0);
      assert.equal(
        (await callCf(env, 'GET', '/api/admin/backup', { headers: { Authorization: `Bearer ${mgrToken}` } })).status,
        403
      );

      // Super Admin backup succeeds and omits password hashes & tokens
      const cfBackupRes = await callCf(env, 'GET', '/api/admin/backup', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
      });
      assert.equal(cfBackupRes.status, 200);
      const cfBackupJson = (await cfBackupRes.json()) as { tables: Record<string, unknown[]> };
      const cfTablesText = JSON.stringify(cfBackupJson.tables);
      assert.ok(!cfTablesText.includes('password_hash'));
      assert.ok(!cfTablesText.includes('$pbkdf2-sha256$'));
      assert.ok(!cfTablesText.includes('token_hash'));
      assert.ok(!cfTablesText.includes('otp_challenges'));

      // 13 Feature flags & visibility rules on D1
      const cfFlagsRes = await callCf(env, 'GET', '/api/feature-flags');
      assert.equal(cfFlagsRes.status, 200);
      const cfFlags = (await cfFlagsRes.json()) as { flags: Array<{ featureKey: string }> };
      assert.equal(cfFlags.flags.length, 13);

      const cfFlagPut = await callCf(env, 'PUT', '/api/admin/feature-flags', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          featureKey: 'virtual_labs',
          mode: 'paid',
          enabled: true,
          visibilityRules: { classes: ['Class 12'], boards: ['CBSE'], branches: ['sobhan'], batches: [] },
        },
      });
      assert.equal(cfFlagPut.status, 200);
      const cfFlagPutJson = (await cfFlagPut.json()) as {
        flags: Array<{ featureKey: string; mode: string; visibilityRules: { classes: string[] } }>;
      };
      const cfLabs = cfFlagPutJson.flags.find((f) => f.featureKey === 'virtual_labs');
      assert.equal(cfLabs?.mode, 'paid');
      assert.deepEqual(cfLabs?.visibilityRules.classes, ['Class 12']);

      // 10. Master Upgrade Phase 2 D1 parity: Extended Enquiry CRM, Batches, Manual Student Onboarding & Fee Ledger
      const cfEnq1 = await callCf(env, 'POST', '/api/enquiries', {
        body: {
          studentName: 'CF Lead One',
          guardianName: 'CF Guardian',
          phone: '9988001122',
          program: 'Class 12 Biology',
          board: 'Other',
          otherBoard: 'ICSE Board',
          district: 'Darbhanga',
          state: 'Bihar',
          subjects: ['Biology'],
          branchName: 'Sobhan Branch',
          studyMode: 'Offline Classroom',
        },
      });
      assert.equal(cfEnq1.status, 201);
      const cfEnq1Json = (await cfEnq1.json()) as { enquiryId: string };

      const cfBatchCreate = await callCf(env, 'POST', '/api/batches', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: { name: 'CF-Bio-1', branchId: 'sobhan', classLevel: 'Class 12', board: 'CBSE', capacity: 1 },
      });
      assert.equal(cfBatchCreate.status, 201);

      const cfConv = await callCf(env, 'POST', `/api/admin/enquiries/${cfEnq1Json.enquiryId}/convert`, {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: { branchId: 'sobhan', classId: 'Class 12', batchId: 'CF-Bio-1' },
      });
      assert.equal(cfConv.status, 201);

      const cfManualStu = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          fullName: 'CF Manual Scholar',
          phoneNumber: '9988003344',
          email: 'cf.manual@gmail.com',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'CF-Bio-1',
          feeAmount: 4000,
          discountAmount: 500,
          paidAmount: 1500,
        },
      });
      assert.equal(cfManualStu.status, 201);
      const cfManualData = (await cfManualStu.json()) as {
        studentId: string;
        admissionNumber: string;
        activationStatus: string;
        batchCapacityWarning: string | null;
      };
      assert.ok(cfManualData.admissionNumber.startsWith('ERI-ADM-'));
      assert.equal(cfManualData.activationStatus, 'pending_activation');
      assert.ok(!('temporaryPassword' in cfManualData));
      assert.ok(cfManualData.batchCapacityWarning?.includes('CF-Bio-1'));

      const cfLedger = (await (
        await callCf(env, 'GET', `/api/fees/ledger?studentId=${cfManualData.studentId}`, {
          headers: { Authorization: `Bearer ${setupJson.token}` },
        })
      ).json()) as { entries: Array<{ ledgerId: string; status: string; dueAmount: number }> };
      assert.equal(cfLedger.entries.length, 1);
      assert.equal(cfLedger.entries[0].status, 'Partial');
      assert.equal(cfLedger.entries[0].dueAmount, 2000);

      const cfPayFinish = await callCf(env, 'PATCH', `/api/fees/ledger/${cfLedger.entries[0].ledgerId}`, {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: { addPaymentAmount: 2000, paymentMethod: 'Cash / Counter' },
      });
      assert.equal(cfPayFinish.status, 200);
      const cfPayJson = (await cfPayFinish.json()) as { entry: { status: string; dueAmount: number } };
      assert.equal(cfPayJson.entry.status, 'Paid');
      assert.equal(cfPayJson.entry.dueAmount, 0);

      // Phase 3 Cloudflare Parity: Analytics, Teacher Zero-Financial Privacy, Attendance & Student Dashboard
      const cfAnalytics = await callCf(env, 'GET', '/api/admin/analytics', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
      });
      assert.equal(cfAnalytics.status, 200);
      const cfAnJson = (await cfAnalytics.json()) as {
        counts: { totalStudents: number };
        feeTotals: { totalCollected: number };
      };
      assert.ok(cfAnJson.counts.totalStudents >= 2);
      assert.equal(cfAnJson.feeTotals.totalCollected, 3500);

      const cfTeacherRes = await callCf(env, 'POST', '/api/admin/staff', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          role: 'teacher',
          fullName: 'CF Faculty P3',
          phoneNumber: '9833344556',
          email: 'cf.teacher.p3@eri.edu.in',
          subject: 'Biology',
          branchId: 'sobhan',
        },
      });
      assert.equal(cfTeacherRes.status, 201);
      await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9833344556',
        countryCode: '+91',
        password: 'CfTeacherP3Pass@2026',
      });

      const cfTUnverified = await callCf(env, 'POST', '/api/auth/teacher/login', {
        body: { phoneNumber: '9833344556', countryCode: '+91', password: 'CfTeacherP3Pass@2026' },
      });
      assert.equal(cfTUnverified.status, 403);
      assert.equal(((await cfTUnverified.json()) as { code?: string }).code, 'PHONE_NOT_VERIFIED');

      const cfTLoginRes = await callCf(env, 'POST', '/api/auth/teacher/login', {
        body: { email: 'cf.teacher.p3@eri.edu.in', password: 'CfTeacherP3Pass@2026' },
      });
      assert.equal(cfTLoginRes.status, 200);
      const cfTLogin = (await cfTLoginRes.json()) as { token: string };

      const cfTDash = await callCf(env, 'GET', '/api/teacher/dashboard', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
      });
      assert.equal(cfTDash.status, 200);
      const cfTDashRaw = await cfTDash.text();
      assert.ok(!cfTDashRaw.includes('feeStatus'));
      assert.ok(!cfTDashRaw.includes('feeAmount'));
      assert.ok(!cfTDashRaw.includes('feePaid'));

      const cfAttPost = await callCf(env, 'POST', '/api/attendance', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: {
          dateKey: '2026-12-01',
          batchId: 'CF-Bio-1',
          branchId: 'sobhan',
          records: [{ studentId: cfManualData.studentId, studentName: 'CF Manual Scholar', status: 'Present' }],
        },
      });
      assert.equal(cfAttPost.status, 200);

      await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9988003344',
        countryCode: '+91',
        password: 'CfManualStuPass@2026',
      });

      const cfStuLogin = (await (
        await callCf(env, 'POST', '/api/auth/student/login', {
          body: { phoneNumber: '9988003344', countryCode: '+91', password: 'CfManualStuPass@2026' },
        })
      ).json()) as { token: string };

      const cfFlagRestrictLabs = await callCf(env, 'PUT', '/api/admin/feature-flags', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          featureKey: 'labs',
          mode: 'free',
          enabled: true,
          visibilityRules: { classes: [], boards: [], branches: ['allalpatti'], batches: [] },
        },
      });
      assert.equal(cfFlagRestrictLabs.status, 200);

      const cfStuDashRes = await callCf(env, 'GET', '/api/student/dashboard', {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
      });
      assert.equal(cfStuDashRes.status, 200);
      const cfStuDash = (await cfStuDashRes.json()) as {
        attendanceSummary: { attendancePct: number };
        feeSummary: { feePaid: number; feeStatus: string };
        effectiveFeatures: Array<{ featureKey: string; visibleToStudent: boolean }>;
      };
      assert.equal(cfStuDash.attendanceSummary.attendancePct, 100);
      assert.equal(cfStuDash.feeSummary.feePaid, 3500);
      assert.equal(cfStuDash.feeSummary.feeStatus, 'Paid');
      assert.equal(cfStuDash.effectiveFeatures.find((f) => f.featureKey === 'labs')?.visibleToStudent, false);

      // 11. Master Upgrade Phase 4 D1 parity: 6-type Question Bank import, Dual-Mode Practice/Live Test, negative marking & subjective grading
      const cfCsv = [
        'questionType,subject,classLevel,board,topic,difficulty,marks,negativeMarks,prompt,options,matchPairs,correctAnswer,explanation,rubric',
        'mcq,Physics,Class 12,CBSE,Optics,Easy,2,0.5,Unit of refractive index?,Dimensionless|Meter|Second|Watt,,0,Ratio of speeds.,',
        'true_false,Biology,Class 10,CBSE,Cells,Easy,1,0.25,Ribosomes synthesize proteins.,,,true,Site of translation.,',
        'fill_blank,Chemistry,Class 10,CBSE,Acids,Medium,2,0.5,Chemical formula of water is ____.,,,H2O|h2o,Two H and one O.,',
        'short_answer,Physics,Class 12,CBSE,Current,Medium,2,0,SI unit of resistance?,,,ohm,V/I = R,',
        'long_answer,Biology,Class 12,CBSE,Genetics,Hard,5,0,Explain Central Dogma.,,,DNA -> RNA -> Protein,Award 5M for full flow',
        'matching,Chemistry,Class 11,CBSE,Elements,Medium,4,0.5,Match symbols.,,Gold=Au|Silver=Ag,Gold=Au|Silver=Ag,Latin names,',
      ].join('\n');

      const cfImportRes = await callCf(env, 'POST', '/api/question-bank/import', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { csvText: cfCsv },
      });
      assert.equal(cfImportRes.status, 201);
      const cfImport = (await cfImportRes.json()) as {
        importedCount: number;
        questions: Array<{ questionId: string; questionType: string }>;
      };
      assert.equal(cfImport.importedCount, 6);
      const cfQIds = cfImport.questions.map((q) => q.questionId);
      const cfMcqId = cfImport.questions.find((q) => q.questionType === 'mcq')!.questionId;
      const cfLongId = cfImport.questions.find((q) => q.questionType === 'long_answer')!.questionId;
      const cfMatchId = cfImport.questions.find((q) => q.questionType === 'matching')!.questionId;

      const cfLiveExamRes = await callCf(env, 'POST', '/api/exams', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: {
          title: 'CF Live Test Phase 4',
          mode: 'live_test',
          branchId: 'sobhan',
          classLevel: 'Class 12',
          board: 'CBSE',
          subject: 'Science',
          durationMinutes: 30,
          negativeMarking: true,
          showAnswersAfterClose: false,
          questionIds: cfQIds,
        },
      });
      assert.equal(cfLiveExamRes.status, 201);
      const cfLiveExamId = ((await cfLiveExamRes.json()) as { exam: { examId: string } }).exam.examId;

      const cfStartLive = await callCf(env, 'POST', `/api/exams/${cfLiveExamId}/start`, {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: {},
      });
      assert.equal(cfStartLive.status, 200);
      const cfStartRaw = await cfStartLive.text();
      assert.ok(!cfStartRaw.includes('correctAnswer'));
      const cfAttemptId = (JSON.parse(cfStartRaw) as { attempt: { attemptId: string } }).attempt.attemptId;

      // Practice check blocked 403 on Live Test
      const cfLiveCheckBlocked = await callCf(env, 'POST', `/api/exams/attempts/${cfAttemptId}/check`, {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { questionId: cfMcqId, answer: 0 },
      });
      assert.equal(cfLiveCheckBlocked.status, 403);

      // Submit Live Test (wrong MCQ = -0.5, matching correct = +4 => autoScore 3.5)
      const cfSubmitLive = await callCf(env, 'POST', `/api/exams/attempts/${cfAttemptId}/submit`, {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: {
          answers: {
            [cfMcqId]: 2,
            [cfMatchId]: { Gold: 'Au', Silver: 'Ag' },
            [cfLongId]: 'DNA transcribes to mRNA and translates into protein.',
          },
        },
      });
      assert.equal(cfSubmitLive.status, 200);
      const cfSubmitJson = (await cfSubmitLive.json()) as {
        answerKeyHidden: boolean;
        attempt: { autoScore: number; evaluationStatus: string };
      };
      assert.equal(cfSubmitJson.answerKeyHidden, true);
      assert.equal(cfSubmitJson.attempt.autoScore, 3.5);
      assert.equal(cfSubmitJson.attempt.evaluationStatus, 'pending_review');

      const cfGradeRes = await callCf(env, 'POST', `/api/exams/attempts/${cfAttemptId}/grade`, {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { grades: { [cfLongId]: { marks: 4, feedback: 'Accurate flow!' } } },
      });
      assert.equal(cfGradeRes.status, 200);
      const cfGradeJson = (await cfGradeRes.json()) as {
        attempt: { manualScore: number; totalScore: number; evaluationStatus: string };
      };
      assert.equal(cfGradeJson.attempt.manualScore, 4);
      assert.equal(cfGradeJson.attempt.totalScore, 7.5);
      assert.equal(cfGradeJson.attempt.evaluationStatus, 'graded');

      // 12. Master Upgrade Phase 5 D1 parity: Live Classes, Multi-Page Whiteboard, Timetable, Materials, Videos & Assignments
      const cfLcRes = await callCf(env, 'POST', '/api/live-classes', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { title: 'CF Live Optics', subject: 'Physics', classLevel: 'Class 12', status: 'live' },
      });
      assert.equal(cfLcRes.status, 201);
      const cfLcId = ((await cfLcRes.json()) as { session: { sessionId: string } }).session.sessionId;

      const cfWbPut = await callCf(env, 'PUT', `/api/live-classes/${cfLcId}/whiteboard`, {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: {
          currentPage: 1,
          pages: [
            { pageId: 'cf-p1', title: 'Page 1', background: 'white', strokes: [] },
            {
              pageId: 'cf-p2',
              title: 'Page 2',
              background: 'graph',
              strokes: [{ id: 'stk1', tool: 'rect', color: '#BA1A1A', width: 4, points: [{ x: 10, y: 10 }, { x: 80, y: 60 }] }],
            },
          ],
        },
      });
      assert.equal(cfWbPut.status, 200);
      const cfWbGet = (await (
        await callCf(env, 'GET', `/api/live-classes/${cfLcId}/whiteboard`, {
          headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        })
      ).json()) as { whiteboard: { currentPage: number; pages: Array<{ pageId: string }> } };
      assert.equal(cfWbGet.whiteboard.currentPage, 1);
      assert.equal(cfWbGet.whiteboard.pages.length, 2);

      const cfMsgRes = await callCf(env, 'POST', `/api/live-classes/${cfLcId}/messages`, {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { body: 'Question on Snell Law', messageType: 'chat' },
      });
      assert.equal(cfMsgRes.status, 201);

      const cfAttLcRes = await callCf(env, 'POST', `/api/live-classes/${cfLcId}/attendance`, {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { status: 'Present' },
      });
      assert.equal(cfAttLcRes.status, 201);

      const cfTtRes = await callCf(env, 'POST', '/api/timetable', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: {
          branchId: 'sobhan',
          batchId: 'CF-Bio-1',
          classLevel: 'Class 12',
          subject: 'Physics',
          dayOfWeek: 'Sat',
          startTimeIst: '10:00 AM',
          endTimeIst: '11:30 AM',
        },
      });
      assert.equal(cfTtRes.status, 201);

      const cfMatRes = await callCf(env, 'POST', '/api/materials', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { title: 'CF Optics Guide', classLevel: 'Class 12', subject: 'Physics', materialType: 'PDF Notes' },
      });
      assert.equal(cfMatRes.status, 201);

      const cfVidRes = await callCf(env, 'POST', '/api/videos', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { title: 'CF Ray Optics Video', classLevel: 'Class 12', subject: 'Physics' },
      });
      assert.equal(cfVidRes.status, 201);
      const cfVidId = ((await cfVidRes.json()) as { video: { videoId: string } }).video.videoId;
      const cfVpRes = await callCf(env, 'POST', '/api/videos/progress', {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { videoId: cfVidId, progressPct: 100, bookmarked: true, notes: 'Lensmaker formula mastered' },
      });
      assert.equal(cfVpRes.status, 200);

      const cfAsgRes = await callCf(env, 'POST', '/api/assignments', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: {
          title: 'CF Optics Numericals',
          classLevel: 'Class 12',
          batchId: 'CF-Bio-1',
          subject: 'Physics',
          dueDate: '2026-12-21',
          maxMarks: 30,
        },
      });
      assert.equal(cfAsgRes.status, 201);
      const cfAsgId = ((await cfAsgRes.json()) as { assignment: { assignmentId: string } }).assignment.assignmentId;

      const cfSubRes = await callCf(env, 'POST', `/api/assignments/${cfAsgId}/submit`, {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { submissionText: '1/f = (n - 1)(1/R1 - 1/R2)' },
      });
      assert.equal(cfSubRes.status, 201);
      const cfSubId = ((await cfSubRes.json()) as { submission: { submissionId: string } }).submission.submissionId;

      const cfGradeAsg = await callCf(env, 'POST', `/api/assignments/submissions/${cfSubId}/grade`, {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { marksAwarded: 28, teacherFeedback: 'Spot on derivation!' },
      });
      assert.equal(cfGradeAsg.status, 200);
      const cfStuAsgList = (await (
        await callCf(env, 'GET', '/api/assignments', {
          headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        })
      ).json()) as { assignments: Array<{ assignmentId: string; mySubmission?: { marksAwarded: number } }> };
      assert.equal(
        cfStuAsgList.assignments.find((a) => a.assignmentId === cfAsgId)?.mySubmission?.marksAwarded,
        28
      );

      // 13. Master Upgrade Phase 6 D1 parity: 56 Virtual Labs across 4 subjects, filtering, RBAC & observations
      const cfSimsRes = await callCf(env, 'GET', '/api/simulations', {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
      });
      assert.equal(cfSimsRes.status, 200);
      const cfSimsJson = (await cfSimsRes.json()) as {
        stats: { total: number; physics: number; chemistry: number; biology: number; mathematics: number };
      };
      assert.equal(cfSimsJson.stats.total, 56);
      assert.equal(cfSimsJson.stats.physics, 14);
      assert.equal(cfSimsJson.stats.chemistry, 12);
      assert.equal(cfSimsJson.stats.biology, 17);
      assert.equal(cfSimsJson.stats.mathematics, 13);

      const cfStuCreateBlocked = await callCf(env, 'POST', '/api/simulations', {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { title: 'Blocked Sim', subject: 'Mathematics', classRange: 'Class 10' },
      });
      assert.equal(cfStuCreateBlocked.status, 403);

      const cfStaffSim = await callCf(env, 'POST', '/api/simulations', {
        headers: { Authorization: `Bearer ${cfTLogin.token}` },
        body: { title: 'CF Conic Section Lab', subject: 'Mathematics', classRange: 'Class 11', mode: '2D' },
      });
      assert.equal(cfStaffSim.status, 201);

      const cfObsRes = await callCf(env, 'POST', '/api/simulations/observations', {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: {
          simulationId: 'sim-mat-01',
          observationText: 'Verified sin^2 + cos^2 = 1 across 4 quadrants.',
          parameters: { angleDeg: 60 },
        },
      });
      assert.equal(cfObsRes.status, 201);

      const cfSimDetail = (await (
        await callCf(env, 'GET', '/api/simulations/sim-mat-01', {
          headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        })
      ).json()) as { observations: Array<{ observationText: string }> };
      assert.ok(cfSimDetail.observations.some((o) => o.observationText.includes('quadrants')));

      // 14. Master Upgrade Phase 7 D1 parity: Scheduled Announcements, In-App Notifications, CMS & Visibility
      const cfFutureIso = new Date(Date.now() + 7 * 86400000).toISOString();
      const cfAnnLive = await callCf(env, 'POST', '/api/announcements', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          title: 'CF Phase 7 Science Olympiad Orientation',
          category: 'Academic Event',
          body: 'Live orientation for CBSE & IGCSE batches.',
          branchId: 'all',
          audience: 'all',
          pinned: true,
        },
      });
      assert.equal(cfAnnLive.status, 201);
      const cfAnnLiveJson = (await cfAnnLive.json()) as { notifiedCount: number };
      assert.ok(cfAnnLiveJson.notifiedCount >= 1);

      const cfAnnFuture = await callCf(env, 'POST', '/api/announcements', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          title: 'CF Phase 7 Future Scheduled Notice',
          category: 'Notice',
          body: 'Hidden until scheduled timestamp.',
          publishAt: cfFutureIso,
        },
      });
      assert.equal(cfAnnFuture.status, 201);

      const cfStuNotifs = (await (
        await callCf(env, 'GET', '/api/in-app-notifications', {
          headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        })
      ).json()) as { notifications: Array<{ title: string }>; unreadCount: number };
      assert.ok(cfStuNotifs.unreadCount >= 1);
      assert.ok(cfStuNotifs.notifications.some((n) => n.title === 'CF Phase 7 Science Olympiad Orientation'));

      await callCf(env, 'POST', '/api/in-app-notifications/read', {
        headers: { Authorization: `Bearer ${cfStuLogin.token}` },
        body: { notifIds: 'all' },
      });

      const cfCmsRes = await callCf(env, 'POST', '/api/cms/items', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: {
          sectionType: 'faq',
          title: 'CF Online Global Batch Schedule?',
          body: 'Classes run across IST, GST, GMT, SGT, and EST slots.',
        },
      });
      assert.equal(cfCmsRes.status, 201);

      await callCf(env, 'PUT', '/api/site/visibility', {
        headers: { Authorization: `Bearer ${setupJson.token}` },
        body: { sections: [{ sectionKey: 'faqs', visible: true }] },
      });

      const cfPublicData = (await (await callCf(env, 'GET', '/api/public/site-data')).json()) as {
        scheduledNotices: Array<{ title: string }>;
        cmsItems: Array<{ title: string }>;
      };
      assert.ok(cfPublicData.scheduledNotices.some((n) => n.title === 'CF Phase 7 Science Olympiad Orientation'));
      assert.ok(!cfPublicData.scheduledNotices.some((n) => n.title === 'CF Phase 7 Future Scheduled Notice'));
      assert.ok(cfPublicData.cmsItems.some((i) => i.title === 'CF Online Global Batch Schedule?'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Cloudflare Workers Entry & API JSON Guarantees', () => {
  it('contains zero Node-only imports or process.env access in worker.ts', () => {
    const workerSrc = fs.readFileSync(path.resolve(process.cwd(), 'worker.ts'), 'utf8');
    assert.ok(!/from\s+['"]node:/.test(workerSrc), 'worker.ts must not import node:*');
    assert.ok(!/\bprocess\.env\b/.test(workerSrc), 'worker.ts must not reference process.env');
  });

  it('routes /api/feature-flags, /api/site-data, /api/public/site-data, and /api/auth/session to JSON instead of SPA HTML', async () => {
    const db = createInMemoryD1();
    let assetsCalls = 0;
    const mockAssets = {
      async fetch(_req: Request | string) {
        assetsCalls += 1;
        return new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    };
    const env: CloudflareEnv = {
      DB: db,
      ASSETS: mockAssets,
      SESSION_SECRET: 'cloudflare_worker_test_session_secret_2026',
    };

    const flagsRes = await worker.fetch(new Request('https://education-revolution.mdc476728.workers.dev/api/feature-flags'), env);
    assert.equal(flagsRes.status, 200);
    assert.ok((flagsRes.headers.get('content-type') || '').includes('application/json'));
    const flagsJson = (await flagsRes.json()) as { flags: unknown[] };
    assert.ok(Array.isArray(flagsJson.flags) && flagsJson.flags.length === 13);

    const siteResAlias = await worker.fetch(new Request('https://education-revolution.mdc476728.workers.dev/api/site-data'), env);
    assert.equal(siteResAlias.status, 200);
    assert.ok((siteResAlias.headers.get('content-type') || '').includes('application/json'));
    const siteJsonAlias = (await siteResAlias.json()) as { branches: unknown[]; courses: unknown[] };
    assert.ok(Array.isArray(siteJsonAlias.branches));
    assert.ok(Array.isArray(siteJsonAlias.courses));

    const siteResPublic = await worker.fetch(new Request('https://education-revolution.mdc476728.workers.dev/api/public/site-data'), env);
    assert.equal(siteResPublic.status, 200);
    assert.ok((siteResPublic.headers.get('content-type') || '').includes('application/json'));

    const sessionRes = await worker.fetch(new Request('https://education-revolution.mdc476728.workers.dev/api/auth/session'), env);
    assert.equal(sessionRes.status, 401);
    assert.ok((sessionRes.headers.get('content-type') || '').includes('application/json'));
    const sessionJson = (await sessionRes.json()) as { authenticated: boolean };
    assert.equal(sessionJson.authenticated, false);

    // None of the /api/* requests may fall through to SPA ASSETS
    assert.equal(assetsCalls, 0);

    // Non-API routes delegate cleanly to Static ASSETS
    const spaRes = await worker.fetch(new Request('https://education-revolution.mdc476728.workers.dev/'), env);
    assert.equal(spaRes.status, 200);
    assert.ok((spaRes.headers.get('content-type') || '').includes('text/html'));
    assert.equal(assetsCalls, 1);
  });

  it('returns structured 503 JSON (never HTML) when D1 DB binding is missing', async () => {
    const envNoDb: CloudflareEnv = {
      ASSETS: {
        async fetch() {
          return new Response('<!doctype html><html></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        },
      },
    };
    for (const p of ['/api/feature-flags', '/api/site-data', '/api/public/site-data']) {
      const res = await worker.fetch(new Request(`https://education-revolution.mdc476728.workers.dev${p}`), envNoDb);
      assert.equal(res.status, 503);
      assert.ok((res.headers.get('content-type') || '').includes('application/json'));
      const json = (await res.json()) as { error: string; code?: string };
      assert.equal(json.code, 'D1_NOT_BOUND');
      assert.ok(json.error.length > 0);
    }
  });
});

describe('Cloudflare ERP Stage 2 — Admissions, Admin-Only Salary & Teacher Scoping', () => {
  it('persists extended student/teacher fields, excludes salary and feeStatus from teacher APIs, and scopes teacher roster by class/batch', async () => {
    const origFetch = globalThis.fetch;
    const capturedEmails: CapturedResendEmail[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const match = `${body.text || ''}\n${body.subject || ''}`.match(/(\d{6})/);
        capturedEmails.push({
          to: body.to || [],
          subject: body.subject || '',
          html: body.html || '',
          otpCode: match ? match[1] : null,
        });
        return new Response(JSON.stringify({ id: 're_cf_stage2' }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const db = createInMemoryD1();
      const env: CloudflareEnv = {
        DB: db,
        SESSION_SECRET: 'cf_stage2_session_secret_2026',
        ADMIN_BOOTSTRAP_KEY: 'cf_stage2_boot_2026',
        RESEND_API_KEY: 're_cf_stage2',
        NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      };

      const adminSetup = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          fullName: 'CF Stage2 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'CfStage2Admin#Password',
          confirmPassword: 'CfStage2Admin#Password',
          bootstrapKey: 'cf_stage2_boot_2026',
        },
      });
      assert.equal(adminSetup.status, 201);
      const { token: adminToken } = (await adminSetup.json()) as { token: string };

      const tchRes = await callCf(env, 'POST', '/api/admin/teachers', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Prof. Amit Physics',
          email: 'amitcf@eri.edu.in',
          phoneNumber: '9835200961',
          countryCode: '+91',
          subject: 'Physics',
          qualification: 'M.Sc. Physics',
          joiningDate: '2026-05-01',
          salary: 52000,
          assignedClasses: ['Class 12'],
          assignedBatches: ['Bio-A'],
          branchId: 'sobhan',
        },
      });
      assert.equal(tchRes.status, 201);
      const tchJson = (await tchRes.json()) as { teacher: { uid: string; salary: number } };
      assert.equal(tchJson.teacher.salary, 52000);

      const tchAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835200961',
        email: 'amitcf@eri.edu.in',
        password: 'CfTeacher#Password1',
      });

      const stuInScopeRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Riya BioA',
          guardianName: 'Alok Kumar',
          motherName: 'Meena Devi',
          dob: '2009-02-11',
          gender: 'Female',
          address: 'Sobhan Road, Darbhanga',
          admissionDate: '2026-05-10',
          assignedTeacherUid: tchJson.teacher.uid,
          email: 'riyacf@eri.edu.in',
          phoneNumber: '9835200971',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 4000,
        },
      });
      assert.equal(stuInScopeRes.status, 201);
      const stuInScope = (await stuInScopeRes.json()) as { studentId: string; student: Record<string, unknown> };
      assert.equal(stuInScope.student.mother_name, 'Meena Devi');
      assert.equal(stuInScope.student.dob, '2009-02-11');

      const stuOutScopeRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Aman Class9',
          email: 'amancf@eri.edu.in',
          phoneNumber: '9835200972',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 9',
          batchId: 'Found-A',
        },
      });
      assert.equal(stuOutScopeRes.status, 201);

      const tStudentsRes = await callCf(env, 'GET', '/api/teacher/students', {
        headers: { Authorization: `Bearer ${tchAuth.token}` },
      });
      assert.equal(tStudentsRes.status, 200);
      const tStudentsRaw = await tStudentsRes.text();
      assert.ok(!tStudentsRaw.includes('feeStatus'), 'Cloudflare teacher students must omit feeStatus');
      assert.ok(!tStudentsRaw.includes('salary') && !tStudentsRaw.includes('52000'));
      const tStudentsJson = JSON.parse(tStudentsRaw) as { students: Array<{ studentId: string }> };
      assert.deepEqual(tStudentsJson.students.map((s) => s.studentId), [stuInScope.studentId]);

      const tDashRaw = await (
        await callCf(env, 'GET', '/api/teacher/dashboard', {
          headers: { Authorization: `Bearer ${tchAuth.token}` },
        })
      ).text();
      assert.ok(!tDashRaw.includes('salary') && !tDashRaw.includes('52000'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Cloudflare ERP Stage 3 — Attendance Audit & Immutable Fee Ledger', () => {
  it('logs attendance edits, serves attendance reports, tracks overdue invoices, creates distinct receipts per partial payment, deduplicates idempotency keys & enforces fee RBAC', async () => {
    const origFetch = globalThis.fetch;
    const capturedEmails: CapturedResendEmail[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const match = `${body.text || ''}\n${body.subject || ''}`.match(/(\d{6})/);
        capturedEmails.push({
          to: body.to || [],
          subject: body.subject || '',
          html: body.html || '',
          otpCode: match ? match[1] : null,
        });
        return new Response(JSON.stringify({ id: 're_cf_stage3' }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const db = createInMemoryD1();
      const env: CloudflareEnv = {
        DB: db,
        SESSION_SECRET: 'cf_stage3_session_secret_2026',
        ADMIN_BOOTSTRAP_KEY: 'cf_stage3_boot_2026',
        RESEND_API_KEY: 're_cf_stage3',
        NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      };

      const adminSetup = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          fullName: 'CF Stage3 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'CfStage3Admin#Password',
          confirmPassword: 'CfStage3Admin#Password',
          bootstrapKey: 'cf_stage3_boot_2026',
        },
      });
      assert.equal(adminSetup.status, 201);
      const { token: adminToken } = (await adminSetup.json()) as { token: string };

      const tchRes = await callCf(env, 'POST', '/api/admin/teachers', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Prof. CF Stage3',
          email: 't3cf@eri.edu.in',
          phoneNumber: '9835202001',
          countryCode: '+91',
          subject: 'Biology',
          branchId: 'sobhan',
        },
      });
      assert.equal(tchRes.status, 201);
      const tchAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835202001',
        email: 't3cf@eri.edu.in',
        password: 'CfTeacherStage3#Pass1',
      });

      const stu1Res = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Kiran Sobhan',
          email: 'kiran3@eri.edu.in',
          phoneNumber: '9835202002',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 3000,
          paidAmount: 0,
        },
      });
      assert.equal(stu1Res.status, 201);
      const stu1 = (await stu1Res.json()) as { studentId: string };
      const stu1Auth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835202002',
        email: 'kiran3@eri.edu.in',
        password: 'KiranStage3#Pass1',
      });

      const stu2Res = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Dev Allalpatti',
          email: 'dev3@eri.edu.in',
          phoneNumber: '9835202003',
          countryCode: '+91',
          branchId: 'allalpatti',
          classId: 'Class 12',
          batchId: 'Bio-B',
          feeAmount: 3500,
          paidAmount: 1000,
        },
      });
      assert.equal(stu2Res.status, 201);
      const stu2 = (await stu2Res.json()) as { studentId: string };

      // 1. Attendance mark & edit
      const a1 = await callCf(env, 'POST', '/api/attendance', {
        headers: { Authorization: `Bearer ${tchAuth.token}` },
        body: {
          dateKey: '2026-11-15',
          batchId: 'Bio-A',
          branchId: 'sobhan',
          records: [{ studentId: stu1.studentId, studentName: 'Kiran Sobhan', status: 'Present' }],
        },
      });
      assert.equal(a1.status, 200);
      assert.equal(((await a1.json()) as { editedCount: number }).editedCount, 0);

      const a2 = await callCf(env, 'POST', '/api/attendance', {
        headers: { Authorization: `Bearer ${tchAuth.token}` },
        body: {
          dateKey: '2026-11-15',
          batchId: 'Bio-A',
          branchId: 'sobhan',
          records: [{ studentId: stu1.studentId, studentName: 'Kiran Sobhan', status: 'Absent' }],
        },
      });
      assert.equal(a2.status, 200);
      assert.equal(((await a2.json()) as { editedCount: number }).editedCount, 1);

      const logsJson = (await (
        await callCf(env, 'GET', '/api/admin/audit-logs', {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { logs: Array<{ action: string }> };
      assert.ok(logsJson.logs.some((l) => l.action === 'ATTENDANCE_RECORD_EDITED'));

      const crossAtt = await callCf(env, 'GET', '/api/attendance/report?branchId=allalpatti', {
        headers: { Authorization: `Bearer ${tchAuth.token}` },
      });
      assert.equal(crossAtt.status, 403);

      const attRep = (await (
        await callCf(env, 'GET', '/api/attendance/report?month=2026-11&batchId=Bio-A', {
          headers: { Authorization: `Bearer ${tchAuth.token}` },
        })
      ).json()) as { summary: { absent: number; totalRecords: number } };
      assert.equal(attRep.summary.totalRecords, 1);
      assert.equal(attRep.summary.absent, 1);

      // 2. Overdue invoice & partial payments
      const invRes = await callCf(env, 'POST', '/api/fees/ledger', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          studentId: stu1.studentId,
          billingLabel: 'CF Overdue Tuition',
          baseAmount: 2500,
          paidAmount: 0,
          dueDate: '2026-01-01',
        },
      });
      assert.equal(invRes.status, 201);
      const inv = (await invRes.json()) as { entry: { ledgerId: string; status: string; isOverdue: boolean } };
      assert.equal(inv.entry.status, 'Overdue');
      assert.equal(inv.entry.isOverdue, true);

      const pay1 = (await (
        await callCf(env, 'PATCH', `/api/fees/ledger/${encodeURIComponent(inv.entry.ledgerId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
          body: { addPaymentAmount: 500, paymentMethod: 'UPI / QR', idempotencyKey: 'cf-idem-1' },
        })
      ).json()) as { entry: { paidAmount: number }; receipt: { receiptNo: string }; deduplicated: boolean };
      assert.ok(!pay1.deduplicated);
      assert.equal(pay1.entry.paidAmount, 500);

      const pay1Replay = (await (
        await callCf(env, 'PATCH', `/api/fees/ledger/${encodeURIComponent(inv.entry.ledgerId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
          body: { addPaymentAmount: 500, paymentMethod: 'UPI / QR', idempotencyKey: 'cf-idem-1' },
        })
      ).json()) as { entry: { paidAmount: number }; deduplicated: boolean };
      assert.equal(pay1Replay.deduplicated, true);
      assert.equal(pay1Replay.entry.paidAmount, 500);

      const pay2 = (await (
        await callCf(env, 'PATCH', `/api/fees/ledger/${encodeURIComponent(inv.entry.ledgerId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
          body: { addPaymentAmount: 1000, paymentMethod: 'Cash / Counter', idempotencyKey: 'cf-idem-2' },
        })
      ).json()) as { entry: { paidAmount: number; dueAmount: number }; receipt: { receiptNo: string } };
      assert.equal(pay2.entry.paidAmount, 1500);
      assert.notEqual(pay1.receipt.receiptNo, pay2.receipt.receiptNo);

      const txList = (await (
        await callCf(env, 'GET', `/api/fees/transactions?studentId=${encodeURIComponent(stu1.studentId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { transactions: unknown[] };
      assert.equal(txList.transactions.length, 2);

      // Teacher forbidden on fee endpoints
      assert.equal(
        (await callCf(env, 'GET', '/api/fees/transactions', { headers: { Authorization: `Bearer ${tchAuth.token}` } })).status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'GET', `/api/fees/receipts/${encodeURIComponent(pay1.receipt.receiptNo)}`, {
            headers: { Authorization: `Bearer ${tchAuth.token}` },
          })
        ).status,
        403
      );
      assert.equal(
        (await callCf(env, 'GET', '/api/fees/report', { headers: { Authorization: `Bearer ${tchAuth.token}` } })).status,
        403
      );

      // Student can view own receipt, forbidden on other student's receipt
      assert.equal(
        (
          await callCf(env, 'GET', `/api/fees/receipts/${encodeURIComponent(pay1.receipt.receiptNo)}`, {
            headers: { Authorization: `Bearer ${stu1Auth.token}` },
          })
        ).status,
        200
      );
      const stu2Txs = (await (
        await callCf(env, 'GET', `/api/fees/transactions?studentId=${encodeURIComponent(stu2.studentId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { transactions: Array<{ receiptNo: string }> };
      assert.equal(
        (
          await callCf(env, 'GET', `/api/fees/receipts/${encodeURIComponent(stu2Txs.transactions[0].receiptNo)}`, {
            headers: { Authorization: `Bearer ${stu1Auth.token}` },
          })
        ).status,
        403
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Cloudflare ERP Stage 4 — R2 Media Upload, Byte-Range Serving & Hierarchical LMS Visibility', () => {
  it('enforces R2 binding guard, uploads binary/multipart assets, serves Range 206/416, filters by chapter/topic, and gates draft/paid LMS items', async () => {
    const origFetch = globalThis.fetch;
    const capturedEmails: CapturedResendEmail[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const match = `${body.text || ''}\n${body.subject || ''}`.match(/(\d{6})/);
        capturedEmails.push({
          to: body.to || [],
          subject: body.subject || '',
          html: body.html || '',
          otpCode: match ? match[1] : null,
        });
        return new Response(JSON.stringify({ id: 're_cf_stage4' }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const db = createInMemoryD1();
      const envNoR2: CloudflareEnv = {
        DB: db,
        SESSION_SECRET: 'cf_stage4_session_secret_2026',
        ADMIN_BOOTSTRAP_KEY: 'cf_stage4_boot_2026',
        RESEND_API_KEY: 're_cf_stage4',
        NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      };

      const adminSetup = await callCf(envNoR2, 'POST', '/api/auth/admin/setup', {
        body: {
          fullName: 'CF Stage4 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'CfStage4Admin#Password',
          confirmPassword: 'CfStage4Admin#Password',
          bootstrapKey: 'cf_stage4_boot_2026',
        },
      });
      assert.equal(adminSetup.status, 201);
      const { token: adminToken } = (await adminSetup.json()) as { token: string };

      // 1. Unbound MEDIA_BUCKET returns 503 R2_NOT_BOUND
      const noR2Res = await callCf(envNoR2, 'POST', '/api/media/upload', {
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4', 'X-File-Name': 'v.mp4' },
        binaryBody: new Uint8Array([1, 2, 3]),
      });
      assert.equal(noR2Res.status, 503);
      assert.equal(((await noR2Res.json()) as { code: string }).code, 'R2_NOT_BOUND');

      // Attach mock R2 MEDIA_BUCKET
      const env: CloudflareEnv = {
        ...envNoR2,
        MEDIA_BUCKET: createInMemoryR2Bucket(),
      };

      const stuRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Asha Stage4',
          email: 'asha4@eri.edu.in',
          phoneNumber: '9835205001',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 2500,
          paidAmount: 0,
        },
      });
      assert.equal(stuRes.status, 201);
      const stuJson = (await stuRes.json()) as { studentId: string };
      const stuAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835205001',
        email: 'asha4@eri.edu.in',
        password: 'CfStuStage4#Pass1',
      });

      // 2. Student blocked (403); disallowed .svg / .html / mismatched ext blocked (400)
      assert.equal(
        (
          await callCf(env, 'POST', '/api/media/upload', {
            headers: { Authorization: `Bearer ${stuAuth.token}`, 'Content-Type': 'video/mp4', 'X-File-Name': 's.mp4' },
            binaryBody: new Uint8Array([1, 2]),
          })
        ).status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'POST', '/api/media/upload', {
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'image/svg+xml', 'X-File-Name': 'x.svg' },
            binaryBody: new Uint8Array([1, 2]),
          })
        ).status,
        400
      );
      assert.equal(
        (
          await callCf(env, 'POST', '/api/media/upload', {
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4', 'X-File-Name': 'bad.png' },
            binaryBody: new Uint8Array([1, 2]),
          })
        ).status,
        400
      );

      // 3. Binary MP4 & multipart PDF upload to R2
      const videoPayload = new TextEncoder().encode('CF_STREAM_0123456789_VIDEO_CONTENT');
      const vidUpRes = await callCf(env, 'POST', '/api/media/upload', {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'video/mp4',
          'X-File-Name': 'cf_lec.mp4',
          'X-Media-Folder': 'videos',
        },
        binaryBody: videoPayload,
      });
      assert.equal(vidUpRes.status, 201);
      const vidUp = (await vidUpRes.json()) as { url: string; size: number };
      assert.ok(vidUp.url.startsWith('/api/media/videos/'));
      assert.equal(vidUp.size, videoPayload.byteLength);

      const pdfForm = new FormData();
      pdfForm.append('folder', 'materials');
      pdfForm.append('file', new Blob([new TextEncoder().encode('%PDF-1.4 CF DOC')], { type: 'application/pdf' }), 'cf_notes.pdf');
      const pdfUpRes = await callCf(env, 'POST', '/api/media/upload', {
        headers: { Authorization: `Bearer ${adminToken}` },
        formData: pdfForm,
      });
      assert.equal(pdfUpRes.status, 201);
      const pdfUp = (await pdfUpRes.json()) as { url: string };
      assert.ok(pdfUp.url.startsWith('/api/media/materials/'));

      // 4. Unauthenticated GET -> 401; Range GET -> 206 Partial Content; Invalid Range -> 416
      assert.equal((await callCf(env, 'GET', vidUp.url)).status, 401);

      const r2RangeRes = await callCf(env, 'GET', vidUp.url, {
        headers: { Authorization: `Bearer ${stuAuth.token}`, Range: 'bytes=0-9' },
      });
      assert.equal(r2RangeRes.status, 206);
      assert.equal(r2RangeRes.headers.get('accept-ranges'), 'bytes');
      assert.equal(r2RangeRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r2RangeRes.headers.get('content-range'), `bytes 0-9/${videoPayload.byteLength}`);
      assert.equal(await r2RangeRes.text(), 'CF_STREAM_');

      const r2InvalidRange = await callCf(env, 'GET', vidUp.url, {
        headers: { Authorization: `Bearer ${stuAuth.token}`, Range: 'bytes=99999-100000' },
      });
      assert.equal(r2InvalidRange.status, 416);

      // 5. Hierarchical LMS & visibility checks
      const createCfVideo = async (payload: Record<string, unknown>) => {
        const res = await callCf(env, 'POST', '/api/videos', {
          headers: { Authorization: `Bearer ${adminToken}` },
          body: payload,
        });
        assert.equal(res.status, 201);
        return ((await res.json()) as { video: { videoId: string } }).video;
      };

      const cfDraft = await createCfVideo({
        title: 'CF Draft Lecture',
        classLevel: 'Class 12',
        subject: 'Biology',
        chapter: 'Genetics',
        topic: 'Mendel',
        videoUrl: vidUp.url,
        publishStatus: 'draft',
        accessMode: 'free',
      });
      await createCfVideo({
        title: 'CF Free Lecture',
        classLevel: 'Class 12',
        subject: 'Biology',
        chapter: 'Genetics',
        topic: 'Mendel',
        videoUrl: vidUp.url,
        publishStatus: 'published',
        accessMode: 'free',
      });
      await createCfVideo({
        title: 'CF Paid Lecture',
        classLevel: 'Class 12',
        subject: 'Biology',
        chapter: 'Genetics',
        topic: 'Linkage',
        videoUrl: vidUp.url,
        publishStatus: 'published',
        accessMode: 'paid',
      });

      const cfMatRes = await callCf(env, 'POST', '/api/materials', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          title: 'CF Paid Material',
          classLevel: 'Class 12',
          subject: 'Biology',
          chapter: 'Genetics',
          topic: 'Linkage',
          materialType: 'PDF Notes',
          fileUrl: pdfUp.url,
          publishStatus: 'published',
          accessMode: 'paid',
        },
      });
      assert.equal(cfMatRes.status, 201);

      const stuVidBefore = (await (
        await callCf(env, 'GET', '/api/videos?chapter=Genetics', {
          headers: { Authorization: `Bearer ${stuAuth.token}` },
        })
      ).json()) as { videos: Array<{ title: string }> };
      assert.ok(stuVidBefore.videos.some((v) => v.title === 'CF Free Lecture'));
      assert.ok(!stuVidBefore.videos.some((v) => v.title === 'CF Draft Lecture'));
      assert.ok(!stuVidBefore.videos.some((v) => v.title === 'CF Paid Lecture'));

      // Pay student fee + publish draft video -> Paid & newly published unlock
      const ledger = (await (
        await callCf(env, 'GET', `/api/fees/ledger?studentId=${encodeURIComponent(stuJson.studentId)}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { entries: Array<{ ledgerId: string }> };
      await callCf(env, 'PATCH', `/api/fees/ledger/${encodeURIComponent(ledger.entries[0].ledgerId)}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { addPaymentAmount: 2500, paymentMethod: 'UPI / QR' },
      });

      const pubRes = await callCf(env, 'PATCH', `/api/videos/${encodeURIComponent(cfDraft.videoId)}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { publishStatus: 'published' },
      });
      assert.equal(pubRes.status, 200);

      const stuVidTopic = (await (
        await callCf(env, 'GET', '/api/videos?chapter=Genetics&topic=Linkage', {
          headers: { Authorization: `Bearer ${stuAuth.token}` },
        })
      ).json()) as { videos: Array<{ title: string }> };
      assert.deepEqual(stuVidTopic.videos.map((v) => v.title), ['CF Paid Lecture']);

      const stuMatTopic = (await (
        await callCf(env, 'GET', '/api/materials?chapter=Genetics&topic=Linkage', {
          headers: { Authorization: `Bearer ${stuAuth.token}` },
        })
      ).json()) as { materials: Array<{ title: string }> };
      assert.deepEqual(stuMatTopic.materials.map((m) => m.title), ['CF Paid Material']);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Cloudflare ERP Stage 5 — Portals Own-Scope, Timetable Conflicts, Branch Transfer & Analytics Date Filtering', () => {
  it('enforces D1 student own-scope, blocks timetable overlaps with 409, transfers student branch preserving records, and filters D1 analytics by range preset', async () => {
    const origFetch = globalThis.fetch;
    const capturedEmails: CapturedResendEmail[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const match = `${body.text || ''}\n${body.subject || ''}`.match(/(\d{6})/);
        capturedEmails.push({
          to: body.to || [],
          subject: body.subject || '',
          html: body.html || '',
          otpCode: match ? match[1] : null,
        });
        return new Response(JSON.stringify({ id: 're_cf_stage5' }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const db = createInMemoryD1();
      const env: CloudflareEnv = {
        DB: db,
        SESSION_SECRET: 'cf_stage5_session_secret_2026',
        ADMIN_BOOTSTRAP_KEY: 'cf_stage5_boot_2026',
        RESEND_API_KEY: 're_cf_stage5',
        NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      };

      const adminSetup = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          fullName: 'CF Stage5 Admin',
          phoneNumber: '7319785754',
          countryCode: '+91',
          password: 'CfStage5Admin#Password',
          confirmPassword: 'CfStage5Admin#Password',
          bootstrapKey: 'cf_stage5_boot_2026',
        },
      });
      assert.equal(adminSetup.status, 201);
      const { token: adminToken } = (await adminSetup.json()) as { token: string };

      const mgrRes = await callCf(env, 'POST', '/api/admin/staff', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          role: 'branch_manager',
          fullName: 'CF Allalpatti Manager',
          phoneNumber: '9835206101',
          email: 'cfmgr5@eri.edu.in',
          branchId: 'allalpatti',
        },
      });
      assert.equal(mgrRes.status, 201);
      const mgrAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835206101',
        email: 'cfmgr5@eri.edu.in',
        password: 'CfMgrStage5#Password1',
      });

      const tchRes = await callCf(env, 'POST', '/api/admin/teachers', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'Prof. CF Stage5 Mentor',
          email: 'cftch5@eri.edu.in',
          phoneNumber: '9835206102',
          countryCode: '+91',
          subject: 'Chemistry',
          assignedClasses: ['Class 12'],
          assignedBatches: ['Bio-A'],
          branchId: 'sobhan',
        },
      });
      assert.equal(tchRes.status, 201);
      const tchAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835206102',
        email: 'cftch5@eri.edu.in',
        password: 'CfTchStage5#Password1',
      });

      const stuARes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'CF Alpha',
          email: 'cfalpha5@eri.edu.in',
          phoneNumber: '9835206103',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          feeAmount: 3000,
          paidAmount: 1500,
          paymentMethod: 'Cash / Counter',
        },
      });
      assert.equal(stuARes.status, 201);
      const stuA = (await stuARes.json()) as { studentId: string };
      const stuAAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835206103',
        email: 'cfalpha5@eri.edu.in',
        password: 'CfStuA5#Password1',
      });

      const stuBRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          fullName: 'CF Beta',
          email: 'cfbeta5@eri.edu.in',
          phoneNumber: '9835206104',
          countryCode: '+91',
          branchId: 'allalpatti',
          classId: 'Class 12',
          batchId: 'Bio-B',
          feeAmount: 4000,
          paidAmount: 2000,
          paymentMethod: 'UPI / QR',
        },
      });
      assert.equal(stuBRes.status, 201);
      const stuB = (await stuBRes.json()) as { studentId: string };
      const stuBAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835206104',
        email: 'cfbeta5@eri.edu.in',
        password: 'CfStuB5#Password1',
      });

      const todayKey = new Date().toISOString().slice(0, 10);
      assert.equal(
        (
          await callCf(env, 'POST', '/api/attendance', {
            headers: { Authorization: `Bearer ${tchAuth.token}` },
            body: {
              dateKey: todayKey,
              batchId: 'Bio-A',
              branchId: 'sobhan',
              records: [{ studentId: stuA.studentId, studentName: 'CF Alpha', status: 'Present', remarks: 'Present' }],
            },
          })
        ).status,
        200
      );

      // 1. Own-scope & RBAC on fees, receipts, dashboard
      const stuALedger = (await (
        await callCf(env, 'GET', '/api/fees/ledger', { headers: { Authorization: `Bearer ${stuAAuth.token}` } })
      ).json()) as { entries: Array<{ studentId: string; receiptNo?: string | null }> };
      const stuAReceiptNo = stuALedger.entries[0].receiptNo!;
      assert.ok(stuAReceiptNo);

      const stuBLedger = (await (
        await callCf(env, 'GET', '/api/fees/ledger', { headers: { Authorization: `Bearer ${stuBAuth.token}` } })
      ).json()) as { entries: Array<{ receiptNo?: string | null }> };
      const stuBReceiptNo = stuBLedger.entries[0].receiptNo!;
      assert.ok(stuBReceiptNo);

      assert.equal(
        (
          await callCf(env, 'GET', `/api/fees/ledger?studentId=${encodeURIComponent(stuB.studentId)}`, {
            headers: { Authorization: `Bearer ${stuAAuth.token}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'GET', `/api/fees/transactions?studentId=${encodeURIComponent(stuB.studentId)}`, {
            headers: { Authorization: `Bearer ${stuAAuth.token}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'GET', `/api/fees/receipts/${encodeURIComponent(stuBReceiptNo)}`, {
            headers: { Authorization: `Bearer ${stuAAuth.token}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'GET', '/api/fees/ledger', { headers: { Authorization: `Bearer ${tchAuth.token}` } })
        ).status,
        403
      );

      // 2. Timetable validation (400) & conflict checks (409)
      assert.equal(
        (
          await callCf(env, 'POST', '/api/timetable', {
            headers: { Authorization: `Bearer ${tchAuth.token}` },
            body: {
              branchId: 'sobhan',
              batchId: 'Bio-A',
              classLevel: 'Class 12',
              subject: 'Chemistry',
              dayOfWeek: 'Tue / Thu',
              startTimeIst: '07:00 PM',
              endTimeIst: '06:00 PM',
            },
          })
        ).status,
        400
      );

      assert.equal(
        (
          await callCf(env, 'POST', '/api/timetable', {
            headers: { Authorization: `Bearer ${tchAuth.token}` },
            body: {
              branchId: 'sobhan',
              batchId: 'Bio-A',
              classLevel: 'Class 12',
              subject: 'Chemistry',
              dayOfWeek: 'Tue / Thu',
              startTimeIst: '04:00 PM',
              endTimeIst: '05:30 PM',
              roomOrLink: 'CF-Lab-1',
            },
          })
        ).status,
        201
      );

      const cfConflictRes = await callCf(env, 'POST', '/api/timetable', {
        headers: { Authorization: `Bearer ${tchAuth.token}` },
        body: {
          branchId: 'sobhan',
          batchId: 'Bio-C',
          classLevel: 'Class 11',
          subject: 'Organic',
          dayOfWeek: 'Thu',
          startTimeIst: '05:00 PM',
          endTimeIst: '06:00 PM',
          roomOrLink: 'CF-Lab-2',
        },
      });
      assert.equal(cfConflictRes.status, 409);
      assert.equal(((await cfConflictRes.json()) as { code: string }).code, 'TIMETABLE_CONFLICT');

      const cfRoomConflict = await callCf(env, 'POST', '/api/timetable', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          branchId: 'sobhan',
          batchId: 'Bio-Z',
          classLevel: 'Class 11',
          subject: 'Biology',
          teacherName: 'Another Faculty',
          dayOfWeek: 'Tue',
          startTimeIst: '04:30 PM',
          endTimeIst: '05:15 PM',
          roomOrLink: 'CF-Lab-1',
        },
      });
      assert.equal(cfRoomConflict.status, 409);

      // 3. Super-Admin branch transfer
      assert.equal(
        (
          await callCf(env, 'POST', `/api/admin/students/${encodeURIComponent(stuA.studentId)}/transfer`, {
            headers: { Authorization: `Bearer ${mgrAuth.token}` },
            body: { targetBranchId: 'allalpatti' },
          })
        ).status,
        403
      );

      const transferRes = await callCf(env, 'POST', `/api/admin/students/${encodeURIComponent(stuA.studentId)}/transfer`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { targetBranchId: 'allalpatti', targetBatchId: 'CF-Allal-1', reason: 'Moved branch' },
      });
      assert.equal(transferRes.status, 200);

      const stuARelogin = await callCf(env, 'POST', '/api/auth/login', {
        body: { phoneNumber: '9835206103', countryCode: '+91', password: 'CfStuA5#Password1' },
      });
      assert.equal(stuARelogin.status, 200);
      const stuANewToken = ((await stuARelogin.json()) as { token: string }).token;

      const dashAfter = (await (
        await callCf(env, 'GET', '/api/student/dashboard', { headers: { Authorization: `Bearer ${stuANewToken}` } })
      ).json()) as {
        profile: { branchId: string; batchId: string };
        attendanceSummary: { totalMarked: number };
        feeSummary: { feePaid: number; latestReceiptNo: string };
      };
      assert.equal(dashAfter.profile.branchId, 'allalpatti');
      assert.equal(dashAfter.profile.batchId, 'CF-Allal-1');
      assert.equal(dashAfter.attendanceSummary.totalMarked, 1);
      assert.equal(dashAfter.feeSummary.feePaid, 1500);
      assert.equal(dashAfter.feeSummary.latestReceiptNo, stuAReceiptNo);

      // 4. Analytics date-range presets
      const analyticsToday = await callCf(env, 'GET', '/api/admin/analytics?range=today', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(analyticsToday.status, 200);
      const analyticsTodayJson = (await analyticsToday.json()) as {
        range: { preset: string };
        feeTotals: { totalCollected: number };
        attendanceRate: { totalMarked: number };
      };
      assert.equal(analyticsTodayJson.range.preset, 'today');
      assert.equal(analyticsTodayJson.feeTotals.totalCollected, 3500);
      assert.equal(analyticsTodayJson.attendanceRate.totalMarked, 1);

      const analyticsOld = (await (
        await callCf(env, 'GET', '/api/admin/analytics?range=custom&from=2020-01-01&to=2020-01-31', {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { feeTotals: { totalCollected: number }; attendanceRate: { totalMarked: number } };
      assert.equal(analyticsOld.feeTotals.totalCollected, 0);
      assert.equal(analyticsOld.attendanceRate.totalMarked, 0);

      assert.equal(
        (
          await callCf(env, 'GET', '/api/admin/analytics?range=custom&from=2026-05-10&to=2026-05-01', {
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status,
        400
      );
      assert.equal(
        (
          await callCf(env, 'GET', '/api/admin/analytics?range=today&branchId=sobhan', {
            headers: { Authorization: `Bearer ${mgrAuth.token}` },
          })
        ).status,
        403
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces Phase 2 Super Admin RBAC, emergency recovery, RS256 Firebase session exchange, logout-all, and masked D1 login_history', async () => {
    const db = createInMemoryD1();
    const migrationDir = path.resolve(process.cwd(), 'migrations');
    for (const file of fs.readdirSync(migrationDir).filter((f) => f.endsWith('.sql')).sort()) {
      await db.exec(fs.readFileSync(path.join(migrationDir, file), 'utf8'));
    }

    const keyPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify']
    );
    const pubJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey & { kid?: string };
    pubJwk.kid = 'cf_test_kid_phase2';

    const signMockFirebaseJwt = async (claims: Record<string, unknown>) => {
      const now = Math.floor(Date.now() / 1000);
      const b64url = (obj: unknown) =>
        Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
      const headerB64 = b64url({ alg: 'RS256', kid: 'cf_test_kid_phase2', typ: 'JWT' });
      const payloadB64 = b64url({
        aud: 'gen-lang-client-0936228543',
        iss: 'https://securetoken.google.com/gen-lang-client-0936228543',
        iat: now - 10,
        exp: now + 3600,
        ...claims,
      });
      const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, data);
      return `${headerB64}.${payloadB64}.${Buffer.from(sig).toString('base64url')}`;
    };

    const capturedEmails: CapturedResendEmail[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init?.body || '{}')) as { to?: string[]; subject?: string; text?: string; html?: string };
        const match = (body.text || '').match(/Verification Code:\s*(\d{6})/);
        capturedEmails.push({
          to: body.to || [],
          subject: body.subject || '',
          html: body.html || body.text || '',
          otpCode: match ? match[1] : null,
        });
        return new Response(JSON.stringify({ id: `cf_re_${capturedEmails.length}` }), { status: 200 });
      }
      if (url.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const env: CloudflareEnv = {
      DB: db,
      SESSION_SECRET: 'cf_phase2_super_secret_key_2026',
      ADMIN_BOOTSTRAP_KEY: 'cf_phase2_bootstrap_key_2026',
      RESEND_API_KEY: 're_cf_phase2_key',
      NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      FIREBASE_PROJECT_ID: 'gen-lang-client-0936228543',
    };

    try {
      // 1. Setup Super Admin
      const setupOtpRes = await callCf(env, 'POST', '/api/auth/admin/setup/request-otp', {
        body: { phoneNumber: '7319785754', countryCode: '+91' },
      });
      assert.equal(setupOtpRes.status, 200);
      const { challengeId } = (await setupOtpRes.json()) as { challengeId: string };
      const otp = capturedEmails[capturedEmails.length - 1].otpCode!;

      const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir CF Super',
          password: 'CfSuperInit#Password1',
          confirmPassword: 'CfSuperInit#Password1',
          challengeId,
          otpCode: otp,
        },
      });
      assert.equal(setupRes.status, 201);
      const setupJson = (await setupRes.json()) as { token: string; user: { role: string } };
      assert.equal(setupJson.user.role, 'super_admin');

      // 2. Super Admin login via Email + Password; unverified Mobile rejected (403 PHONE_NOT_VERIFIED); wrong password -> 401
      const emailLogin = await callCf(env, 'POST', '/api/auth/login', {
        body: { email: 'educationrevolution90@gmail.com', password: 'CfSuperInit#Password1', roleHint: 'admin' },
      });
      assert.equal(emailLogin.status, 200);
      const emailLoginJson = (await emailLogin.json()) as { token: string; user: { role: string } };
      assert.equal(emailLoginJson.user.role, 'super_admin');

      const mobileLogin = await callCf(env, 'POST', '/api/auth/login', {
        body: { phoneNumber: '7319785754', countryCode: '+91', password: 'CfSuperInit#Password1', roleHint: 'admin' },
      });
      assert.equal(mobileLogin.status, 403);
      assert.equal(((await mobileLogin.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');
      const superToken = emailLoginJson.token;

      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/login', {
            body: { email: 'educationrevolution90@gmail.com', password: 'WrongCfPassword#1', roleHint: 'admin' },
          })
        ).status,
        401
      );

      // 3. Cannot create super_admin via /api/admin/staff
      assert.equal(
        (
          await callCf(env, 'POST', '/api/admin/staff', {
            headers: { Authorization: `Bearer ${superToken}` },
            body: {
              fullName: 'Rogue CF Super',
              email: 'roguecf@eri.edu.in',
              phoneNumber: '9835208888',
              countryCode: '+91',
              role: 'super_admin',
              branchId: 'sobhan',
            },
          })
        ).status,
        403
      );

      // 4. Provision Delegated Admin, Branch Manager & Student (+ suspended student)
      assert.equal(
        (
          await callCf(env, 'POST', '/api/admin/staff', {
            headers: { Authorization: `Bearer ${superToken}` },
            body: {
              fullName: 'CF Delegated Admin',
              email: 'cfdelegated@eri.edu.in',
              phoneNumber: '9835208101',
              countryCode: '+91',
              role: 'admin',
              branchId: 'sobhan',
              branchScope: 'all',
            },
          })
        ).status,
        201
      );
      const delegatedAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835208101',
        email: 'cfdelegated@eri.edu.in',
        password: 'CfDelegated#Password1',
      });

      assert.equal(
        (
          await callCf(env, 'POST', '/api/admin/staff', {
            headers: { Authorization: `Bearer ${superToken}` },
            body: {
              fullName: 'CF Sobhan Manager',
              email: 'cfmanager@eri.edu.in',
              phoneNumber: '9835208102',
              countryCode: '+91',
              role: 'branch_manager',
              branchId: 'sobhan',
            },
          })
        ).status,
        201
      );
      const mgrAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835208102',
        email: 'cfmanager@eri.edu.in',
        password: 'CfManager#Password1',
      });

      const stuRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: {
          fullName: 'CF Student P2',
          email: 'cfstudent@eri.edu.in',
          phoneNumber: '9835208103',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
        },
      });
      assert.equal(stuRes.status, 201);
      const stuAuth = await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835208103',
        email: 'cfstudent@eri.edu.in',
        password: 'CfStudent#Password1',
      });

      const suspRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: {
          fullName: 'CF Suspended Student',
          email: 'cfsuspended@eri.edu.in',
          phoneNumber: '9835208104',
          countryCode: '+91',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
        },
      });
      assert.equal(suspRes.status, 201);
      const suspStu = (await suspRes.json()) as { studentId: string };
      await callCf(env, 'PATCH', `/api/admin/students/${encodeURIComponent(suspStu.studentId)}`, {
        headers: { Authorization: `Bearer ${superToken}` },
        body: { accountStatus: 'suspended', admissionStatus: 'Inactive' },
      });

      // Delegated admin allowed on operational routes, blocked (403) on Super Admin-only endpoints
      assert.equal(
        (await callCf(env, 'GET', '/api/admin/students', { headers: { Authorization: `Bearer ${delegatedAuth.token}` } })).status,
        200
      );
      for (const superPath of [
        '/api/admin/security/login-history',
        '/api/admin/staff',
        '/api/admin/backup',
        '/api/admin/integrations/health',
      ]) {
        assert.equal(
          (await callCf(env, 'GET', superPath, { headers: { Authorization: `Bearer ${delegatedAuth.token}` } })).status,
          403
        );
        assert.equal(
          (await callCf(env, 'GET', superPath, { headers: { Authorization: `Bearer ${mgrAuth.token}` } })).status,
          403
        );
        assert.equal(
          (await callCf(env, 'GET', superPath, { headers: { Authorization: `Bearer ${stuAuth.token}` } })).status,
          403
        );
      }
      assert.equal(
        (await callCf(env, 'GET', '/api/admin/students', { headers: { Authorization: `Bearer ${stuAuth.token}` } })).status,
        403
      );

      // 5. Post-setup Emergency Recovery
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/admin/emergency-recover', {
            body: {
              email: 'educationrevolution90@gmail.com',
              bootstrapKey: 'wrong_cf_bootstrap_key',
              newPassword: 'CfEmergency#Password2',
              confirmPassword: 'CfEmergency#Password2',
            },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/admin/emergency-recover', {
            body: {
              email: 'cfdelegated@eri.edu.in',
              bootstrapKey: 'cf_phase2_bootstrap_key_2026',
              newPassword: 'CfEmergency#Password2',
              confirmPassword: 'CfEmergency#Password2',
            },
          })
        ).status,
        403
      );
      const emergOk = await callCf(env, 'POST', '/api/auth/admin/emergency-recover', {
        body: {
          email: 'educationrevolution90@gmail.com',
          bootstrapKey: 'cf_phase2_bootstrap_key_2026',
          newPassword: 'CfEmergency#Password2',
          confirmPassword: 'CfEmergency#Password2',
        },
      });
      assert.equal(emergOk.status, 200);
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${superToken}` } })).status,
        401
      );

      const loginEmerg = await callCf(env, 'POST', '/api/auth/login', {
        body: { email: 'educationrevolution90@gmail.com', password: 'CfEmergency#Password2', roleHint: 'admin' },
      });
      assert.equal(loginEmerg.status, 200);
      const emergToken = ((await loginEmerg.json()) as { token: string }).token;

      // 6. Resend Email OTP forgot-password reset for Super Admin
      const forgotReq = await callCf(env, 'POST', '/api/auth/forgot-password/request-otp', {
        body: { email: 'educationrevolution90@gmail.com', roleHint: 'admin' },
      });
      assert.equal(forgotReq.status, 200);
      const forgotChallengeId = ((await forgotReq.json()) as { challengeId: string }).challengeId;
      const forgotOtp = capturedEmails[capturedEmails.length - 1].otpCode!;
      const verifyForgot = await callCf(env, 'POST', '/api/auth/forgot-password/verify-otp', {
        body: {
          challengeId: forgotChallengeId,
          email: 'educationrevolution90@gmail.com',
          otpCode: forgotOtp,
        },
      });
      assert.equal(verifyForgot.status, 200);
      const { resetToken } = (await verifyForgot.json()) as { resetToken: string };
      const resetOk = await callCf(env, 'POST', '/api/auth/forgot-password/reset', {
        body: {
          resetToken,
          email: 'educationrevolution90@gmail.com',
          newPassword: 'CfSuperReset#Password3',
          confirmPassword: 'CfSuperReset#Password3',
        },
      });
      assert.equal(resetOk.status, 200);
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${emergToken}` } })).status,
        401
      );

      // 7. RS256 Firebase-to-Worker Session Exchange
      const unverifiedToken = await signMockFirebaseJwt({
        sub: 'fb_cf_unver',
        email: 'educationrevolution90@gmail.com',
        email_verified: false,
      });
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/firebase-exchange', {
            body: { idToken: unverifiedToken },
          })
        ).status,
        403
      );

      const strangerToken = await signMockFirebaseJwt({
        sub: 'fb_cf_stranger',
        email: 'stranger@example.com',
        email_verified: true,
      });
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/firebase-exchange', {
            body: { idToken: strangerToken, role: 'super_admin' },
          })
        ).status,
        403
      );

      const suspendedToken = await signMockFirebaseJwt({
        sub: 'fb_cf_suspended',
        email: 'cfsuspended@eri.edu.in',
        email_verified: true,
      });
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/firebase-exchange', {
            body: { idToken: suspendedToken },
          })
        ).status,
        403
      );

      const superFbToken = await signMockFirebaseJwt({
        sub: 'fb_cf_super',
        email: 'educationrevolution90@gmail.com',
        email_verified: true,
        name: 'Chand Sir CF Super',
      });
      const fbExchangeOk = await callCf(env, 'POST', '/api/auth/firebase-exchange', {
        body: { idToken: superFbToken },
      });
      assert.equal(fbExchangeOk.status, 200);
      const fbCookie = fbExchangeOk.headers.get('set-cookie') || '';
      assert.ok(fbCookie.includes('eri_session='));
      assert.ok(fbCookie.includes('HttpOnly'));
      const fbExchangeJson = (await fbExchangeOk.json()) as { token: string; user: { role: string } };
      assert.equal(fbExchangeJson.user.role, 'super_admin');

      // 8. Logout All Devices
      const logoutAll = await callCf(env, 'POST', '/api/auth/logout-all', {
        headers: { Authorization: `Bearer ${fbExchangeJson.token}` },
      });
      assert.equal(logoutAll.status, 200);
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${fbExchangeJson.token}` } })).status,
        401
      );

      // Re-login and verify D1 login_history
      const finalLogin = await callCf(env, 'POST', '/api/auth/login', {
        body: { email: 'educationrevolution90@gmail.com', password: 'CfSuperReset#Password3', roleHint: 'admin' },
      });
      assert.equal(finalLogin.status, 200);
      const finalToken = ((await finalLogin.json()) as { token: string }).token;

      const histRes = await callCf(env, 'GET', '/api/admin/security/login-history?limit=100', {
        headers: { Authorization: `Bearer ${finalToken}` },
      });
      assert.equal(histRes.status, 200);
      const histRaw = await histRes.text();
      assert.ok(!histRaw.includes('CfSuperReset#Password3'));
      assert.ok(!histRaw.includes('CfEmergency#Password2'));
      assert.ok(!histRaw.includes('cf_phase2_bootstrap_key_2026'));
      assert.ok(!histRaw.includes('$pbkdf2-sha256$'));

      const histJson = JSON.parse(histRaw) as {
        history: Array<{ eventType: string; success: boolean; identifierMasked: string | null }>;
        total: number;
      };
      assert.equal(histJson.total, histJson.history.length);
      assert.ok(histJson.history.some((r) => r.success && r.eventType === 'LOGIN_SUCCESS'));
      assert.ok(histJson.history.some((r) => !r.success && r.eventType === 'LOGIN_FAILED'));
      assert.ok(histJson.history.some((r) => r.success && r.eventType === 'EMERGENCY_RECOVERY_SUCCESS'));
      assert.ok(histJson.history.some((r) => !r.success && r.eventType === 'EMERGENCY_RECOVERY_FAILED'));
      assert.ok(histJson.history.some((r) => r.eventType === 'FIREBASE_EXCHANGE_SUCCESS'));
      assert.ok(histJson.history.some((r) => r.eventType === 'SESSION_REVOKED_ALL'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Phase 3 — Cloudflare Worker D1 Student Auth, Unified Identifiers, Activation Tokens & Isolation', () => {
  it('supports student login via mobile/email/studentId/rollNo, custom IDs, single-use activation links, dashboard isolation, and RBAC on D1', async () => {
    const db = createInMemoryD1();
    const capturedEmails: Array<{ to: string[]; subject: string; html: string; otpCode: string | null }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init?.body || '{}')) as { to?: string[]; subject?: string; text?: string; html?: string };
        const match = (body.text || '').match(/Verification Code:\s*(\d{6})/);
        capturedEmails.push({
          to: body.to || [],
          subject: body.subject || '',
          html: body.html || body.text || '',
          otpCode: match ? match[1] : null,
        });
        return new Response(JSON.stringify({ id: `cf_p3_${capturedEmails.length}` }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const env: CloudflareEnv = {
      DB: db,
      SESSION_SECRET: 'cf_phase3_super_secret_key_2026',
      ADMIN_BOOTSTRAP_KEY: 'cf_phase3_bootstrap_key_2026',
      RESEND_API_KEY: 're_cf_phase3_key',
      NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
    };

    try {
      const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
        body: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Super Admin CF P3',
          password: 'CfSuperP3#Password',
          confirmPassword: 'CfSuperP3#Password',
          bootstrapKey: 'cf_phase3_bootstrap_key_2026',
        },
      });
      assert.equal(setupRes.status, 201);
      const { token: superToken, user: superUser } = (await setupRes.json()) as { token: string; user: { role: string } };
      assert.equal(superUser.role, 'super_admin');

      const stuACreate = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: {
          studentId: 'ERI-CF-P301',
          rollNo: 'CF-ROLL-01',
          fullName: 'CF Student One',
          phoneNumber: '9835209301',
          countryCode: '+91',
          email: 'cfstu1@eri.edu.in',
          branchId: 'sobhan',
          classId: 'Class 12',
          batchId: 'Bio-A',
          board: 'CBSE',
          subjects: ['Biology', 'Physics'],
          feeAmount: 4500,
          paidAmount: 1500,
        },
      });
      assert.equal(stuACreate.status, 201);

      // Duplicate studentId rejected 409
      const dupRes = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: {
          studentId: 'ERI-CF-P301',
          fullName: 'Duplicate CF',
          phoneNumber: '9835209399',
          email: 'dup@eri.edu.in',
          branchId: 'sobhan',
        },
      });
      assert.equal(dupRes.status, 409);

      // Student B & C share ambiguous rollNo 'CF-DUP-ROLL'
      const stuBCreate = await callCf(env, 'POST', '/api/admin/students', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: {
          studentId: 'ERI-CF-P302',
          rollNo: 'CF-DUP-ROLL',
          fullName: 'CF Student Two',
          phoneNumber: '9835209302',
          email: 'cfstu2@eri.edu.in',
          branchId: 'allalpatti',
          classId: 'Class 10',
          batchId: 'Found-A',
          feeAmount: 2000,
          paidAmount: 1000,
        },
      });
      assert.equal(stuBCreate.status, 201);
      const stuBCreated = (await stuBCreate.json()) as { studentId: string; receiptNo?: string | null };

      assert.equal(
        (
          await callCf(env, 'POST', '/api/admin/students', {
            headers: { Authorization: `Bearer ${superToken}` },
            body: {
              studentId: 'ERI-CF-P303',
              rollNo: 'CF-DUP-ROLL',
              fullName: 'CF Student Three',
              phoneNumber: '9835209303',
              email: 'cfstu3@eri.edu.in',
              branchId: 'allalpatti',
            },
          })
        ).status,
        201
      );

      // Single-use activation token for Student A
      const issueRes = await callCf(env, 'POST', '/api/admin/students/ERI-CF-P301/activation-token', {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      assert.equal(issueRes.status, 200);
      const { resetToken } = (await issueRes.json()) as { resetToken: string };

      const completeRes = await callCf(env, 'POST', '/api/auth/password-reset/complete', {
        body: {
          resetToken,
          newPassword: 'CfStudentOne#Password1',
          confirmPassword: 'CfStudentOne#Password1',
        },
      });
      assert.equal(completeRes.status, 200);
      // Reuse blocked
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/password-reset/complete', {
            body: { resetToken, newPassword: 'CfStudentOne#Password2', confirmPassword: 'CfStudentOne#Password2' },
          })
        ).status,
        400
      );

      // Unified logins -> same uid & studentId
      const lMobile = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { identifier: '9835209301', countryCode: '+91', password: 'CfStudentOne#Password1' },
      });
      const lEmail = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { identifier: 'cfstu1@eri.edu.in', password: 'CfStudentOne#Password1' },
      });
      const lSid = await callCf(env, 'POST', '/api/auth/login', {
        body: { identifier: 'ERI-CF-P301', password: 'CfStudentOne#Password1', roleHint: 'student' },
      });
      const lRoll = await callCf(env, 'POST', '/api/auth/student/login', {
        body: { identifier: 'CF-ROLL-01', password: 'CfStudentOne#Password1' },
      });
      assert.equal(lMobile.status, 200);
      assert.equal(lEmail.status, 200);
      assert.equal(lSid.status, 200);
      assert.equal(lRoll.status, 200);

      const dMob = (await lMobile.json()) as { token: string; user: { uid: string; studentId: string } };
      const dEmail = (await lEmail.json()) as { user: { uid: string } };
      const dSid = (await lSid.json()) as { user: { uid: string } };
      const dRoll = (await lRoll.json()) as { token: string; user: { uid: string; studentId: string } };
      assert.equal(dEmail.user.uid, dMob.user.uid);
      assert.equal(dSid.user.uid, dMob.user.uid);
      assert.equal(dRoll.user.uid, dMob.user.uid);
      assert.equal(dRoll.user.studentId, 'ERI-CF-P301');

      // Single-device enforcement: earlier login token dMob.token was superseded by later logins
      const supersededRes = await callCf(env, 'GET', '/api/auth/session', {
        headers: { Authorization: `Bearer ${dMob.token}` },
      });
      assert.equal(supersededRes.status, 401);
      assert.equal(((await supersededRes.json()) as { code?: string }).code, 'SESSION_REPLACED');

      // Activate B via Email OTP, confirm ambiguous shared roll fails
      await activateCfAccountViaEmailOtp(env, () => capturedEmails, {
        phoneNumber: '9835209302',
        email: 'cfstu2@eri.edu.in',
        password: 'CfStudentTwo#Password1',
      });
      assert.equal(
        (
          await callCf(env, 'POST', '/api/auth/student/login', {
            body: { identifier: 'CF-DUP-ROLL', password: 'CfStudentTwo#Password1' },
          })
        ).status,
        401
      );

      // Student Dashboard returns real DB videos/notes/subjects scoped cleanly
      await callCf(env, 'POST', '/api/materials', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: { title: 'CF Sobhan Bio Notes', subject: 'Biology', classLevel: 'Class 12', branchId: 'sobhan', board: 'CBSE' },
      });
      await callCf(env, 'POST', '/api/materials', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: { title: 'CF Allalpatti Notes', subject: 'Science', classLevel: 'Class 10', branchId: 'allalpatti', board: 'CBSE' },
      });
      await callCf(env, 'POST', '/api/videos', {
        headers: { Authorization: `Bearer ${superToken}` },
        body: { title: 'CF Sobhan Bio Video', subject: 'Biology', classLevel: 'Class 12', branchId: 'sobhan', board: 'CBSE' },
      });

      const dashRes = await callCf(env, 'GET', '/api/student/dashboard', {
        headers: { Authorization: `Bearer ${dRoll.token}` },
      });
      assert.equal(dashRes.status, 200);
      const dashJson = (await dashRes.json()) as {
        profile: { studentId: string; rollNo: string; subjects: string[] };
        videoLectures: Array<{ title: string }>;
        studyNotes: Array<{ title: string }>;
      };
      assert.equal(dashJson.profile.studentId, 'ERI-CF-P301');
      assert.equal(dashJson.profile.rollNo, 'CF-ROLL-01');
      assert.deepEqual(dashJson.profile.subjects, ['Biology', 'Physics']);
      assert.ok(dashJson.videoLectures.some((v) => v.title === 'CF Sobhan Bio Video'));
      assert.ok(dashJson.studyNotes.some((n) => n.title === 'CF Sobhan Bio Notes'));
      assert.ok(!dashJson.studyNotes.some((n) => n.title === 'CF Allalpatti Notes'));

      // Cross-student & privileged RBAC blocked 403
      for (const pathCheck of [
        '/api/admin/students',
        '/api/admin/analytics',
        '/api/teacher/students',
        '/api/student/dashboard?studentId=ERI-CF-P302',
        '/api/fees/ledger?studentId=ERI-CF-P302',
      ]) {
        assert.equal(
          (await callCf(env, 'GET', pathCheck, { headers: { Authorization: `Bearer ${dRoll.token}` } })).status,
          403
        );
      }
      if (stuBCreated.receiptNo) {
        assert.equal(
          (
            await callCf(env, 'GET', `/api/fees/receipts/${encodeURIComponent(stuBCreated.receiptNo)}`, {
              headers: { Authorization: `Bearer ${dRoll.token}` },
            })
          ).status,
          403
        );
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});






