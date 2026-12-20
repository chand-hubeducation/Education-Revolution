import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { createServerApp } from '../server';
import { onRequest } from '../functions/api/[[route]]';
import { CloudflareEnv, D1Database, D1PreparedStatement, PagesEventContext } from '../functions/_lib/types';

const OWNER_EMAIL = 'educationrevolution90@gmail.com';
const OWNER_PHONE = '7319785754';
const STRONG_PASSWORD = 'Owner!Setup2026#Strong';

interface CapturedEmail {
  to: string[];
  subject: string;
  otpCode: string | null;
}

function installResendMock(configured = true) {
  const origFetch = globalThis.fetch;
  const origResendKey = process.env.RESEND_API_KEY;
  const origFromEmail = process.env.NOTIFY_FROM_EMAIL;
  const origSessionSecret = process.env.SESSION_SECRET;
  const emails: CapturedEmail[] = [];

  process.env.SESSION_SECRET = 'phase2_test_session_secret_32bytes_min';
  if (configured) {
    process.env.RESEND_API_KEY = 're_test_phase2_otp';
    process.env.NOTIFY_FROM_EMAIL = 'noreply@eri.edu.in';
  } else {
    delete process.env.RESEND_API_KEY;
    delete process.env.NOTIFY_FROM_EMAIL;
  }

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://api.resend.com/emails') {
      let payload: { to?: string[]; subject?: string; html?: string; text?: string } = {};
      if (typeof init?.body === 'string') {
        payload = JSON.parse(init.body) as typeof payload;
      }
      const match =
        (payload.text || '').match(/Verification Code:\s*(\d{6})/) ||
        (payload.subject || '').match(/OTP:\s*(\d{6})/) ||
        (payload.html || '').match(/>\s*(\d{6})\s*</);
      emails.push({
        to: Array.isArray(payload.to) ? payload.to : [],
        subject: String(payload.subject || ''),
        otpCode: match ? match[1] : null,
      });
      return new Response(JSON.stringify({ id: `re_phase2_${emails.length}` }), { status: 200 });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  return {
    emails,
    restore() {
      globalThis.fetch = origFetch;
      if (origResendKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = origResendKey;
      if (origFromEmail === undefined) delete process.env.NOTIFY_FROM_EMAIL;
      else process.env.NOTIFY_FROM_EMAIL = origFromEmail;
      if (origSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = origSessionSecret;
    },
  };
}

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

function createMigratedD1(): { d1: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  const migDir = path.join(process.cwd(), 'migrations');
  const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    sqlite.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  const d1: D1Database = {
    prepare: (q: string) => new SqliteD1Prepared(sqlite, q),
    async batch<T = unknown>(stmts: D1PreparedStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const out: Array<{ results?: T[]; success: boolean }> = [];
        for (const s of stmts) {
          const r = await s.run<T>();
          out.push({ success: r.success, results: r.results });
        }
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(q: string) {
      sqlite.exec(q);
      return { count: 1, duration: 0 };
    },
  };
  return { d1, sqlite };
}

async function callCf(
  env: CloudflareEnv,
  method: string,
  routePath: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<Response> {
  const reqHeaders = new Headers(headers || {});
  let reqBody: BodyInit | undefined;
  if (body !== undefined) {
    reqBody = JSON.stringify(body);
    if (!reqHeaders.has('Content-Type')) reqHeaders.set('Content-Type', 'application/json');
  }
  const req = new Request(`https://eri-darbhanga.pages.dev${routePath}`, {
    method,
    headers: reqHeaders,
    body: reqBody,
  });
  const ctx: PagesEventContext<CloudflareEnv> = {
    request: req,
    env,
    params: { route: routePath.replace(/^\/api\/?/, '').split('/').filter(Boolean) },
  };
  return onRequest(ctx);
}

async function startTempExpress() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eri-phase2-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const app = createServerApp({ dbPath });
  const rawDb = new DatabaseSync(dbPath);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    rawDb,
    baseUrl,
    async request(method: string, routePath: string, body?: unknown, headers?: Record<string, string>) {
      return fetch(`${baseUrl}${routePath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
          ...(headers || {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    },
    async close() {
      rawDb.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('Phase 2: Super Admin Gmail OTP Verification & Permanent Password Setup', () => {
  it('Express: rejects missing/unauthorized identity and fails closed (503) when Resend is unset', async () => {
    const mock = installResendMock(false);
    const srv = await startTempExpress();
    try {
      const noIdRes = await srv.request('POST', '/api/auth/admin/setup/request-otp', {});
      assert.equal(noIdRes.status, 400);

      const badEmailRes = await srv.request('POST', '/api/auth/admin/setup/request-otp', {
        email: 'attacker@gmail.com',
      });
      assert.equal(badEmailRes.status, 403);

      const badPhoneRes = await srv.request('POST', '/api/auth/admin/setup/request-otp', {
        email: OWNER_EMAIL,
        phoneNumber: '9876543210',
      });
      assert.equal(badPhoneRes.status, 403);

      const unsetRes = await srv.request('POST', '/api/auth/admin/setup/request-otp', {
        email: OWNER_EMAIL,
      });
      assert.equal(unsetRes.status, 503);
      assert.equal(mock.emails.length, 0);

      const badVerifyRes = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
        email: 'other@gmail.com',
        challengeId: 'otp_fake',
        otpCode: '123456',
      });
      assert.equal(badVerifyRes.status, 403);
    } finally {
      await srv.close();
      mock.restore();
    }
  });

  it('Express: completes Gmail-first 3-step setup with cooldown, re-verify block, PBKDF2 hash, and 7-day HttpOnly cookie', async () => {
    const mock = installResendMock(true);
    const srv = await startTempExpress();
    try {
      // Step 1: Request OTP with Gmail only
      const reqRes = await srv.request('POST', '/api/auth/admin/setup/request-otp', {
        email: OWNER_EMAIL.toUpperCase(),
      });
      assert.equal(reqRes.status, 200);
      const reqData = (await reqRes.json()) as { sent: boolean; challengeId: string; cooldownSeconds: number };
      assert.equal(reqData.sent, true);
      assert.equal(reqData.cooldownSeconds, 60);
      assert.equal(mock.emails.length, 1);
      assert.deepEqual(mock.emails[0].to, [OWNER_EMAIL]);
      const realOtp = mock.emails[0].otpCode!;
      assert.match(realOtp, /^\d{6}$/);

      // Cooldown enforced immediately
      const coolRes = await srv.request('POST', '/api/auth/admin/setup/request-otp', {
        email: OWNER_EMAIL,
      });
      assert.equal(coolRes.status, 429);
      assert.ok(Number(coolRes.headers.get('retry-after')) > 0);

      // Step 2a: Wrong OTP decrements attempts
      const wrongOtp = realOtp === '000000' ? '111111' : '000000';
      const wrongRes = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId: reqData.challengeId,
        otpCode: wrongOtp,
      });
      assert.equal(wrongRes.status, 400);
      const wrongData = (await wrongRes.json()) as { error: string };
      assert.match(wrongData.error, /4 attempts remaining/i);

      // Step 2b: Correct OTP returns single-use setupToken
      const okVerifyRes = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId: reqData.challengeId,
        otpCode: realOtp,
      });
      assert.equal(okVerifyRes.status, 200);
      const verData = (await okVerifyRes.json()) as { verified: boolean; setupToken: string; expiresInSeconds: number };
      assert.equal(verData.verified, true);
      assert.ok(verData.setupToken.length >= 20);
      assert.equal(verData.expiresInSeconds, 600);

      // Step 2c: Re-verifying the same OTP challenge MUST fail
      const reVerifyRes = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId: reqData.challengeId,
        otpCode: realOtp,
      });
      assert.equal(reVerifyRes.status, 400);

      // Step 3a: Bad setupToken fails cleanly (400)
      const badTokenRes = await srv.request('POST', '/api/auth/admin/setup', {
        email: OWNER_EMAIL,
        fullName: 'Chand Sir',
        password: STRONG_PASSWORD,
        confirmPassword: STRONG_PASSWORD,
        setupToken: 'invalid_setup_token_xyz',
        rememberMe: true,
      });
      assert.equal(badTokenRes.status, 400);

      // Step 3b: Valid setupToken activates Super Admin (default name Chand Sir, email only)
      const setupRes = await srv.request('POST', '/api/auth/admin/setup', {
        email: OWNER_EMAIL,
        password: STRONG_PASSWORD,
        confirmPassword: STRONG_PASSWORD,
        setupToken: verData.setupToken,
        rememberMe: true,
      });
      assert.equal(setupRes.status, 201);
      const setCookie = setupRes.headers.get('set-cookie') || '';
      assert.match(setCookie, /eri_session=.*HttpOnly/i);
      assert.match(setCookie, /Max-Age=604800/i);

      const setupData = (await setupRes.json()) as {
        token: string;
        user: { uid: string; role: string; branchScope: string; displayName: string; emailVerified: boolean };
      };
      assert.equal(setupData.user.role, 'super_admin');
      assert.equal(setupData.user.branchScope, 'all');
      assert.equal(setupData.user.displayName, 'Chand Sir');
      assert.equal(setupData.user.emailVerified, true);

      // Check stored PBKDF2-SHA256 hash & zero plaintext
      const row = srv.rawDb
        .prepare('SELECT password_hash, email_verified, phone_verified FROM auth_accounts WHERE uid = ?')
        .get('admin_super_7319785754') as { password_hash: string; email_verified: number; phone_verified: number };
      assert.ok(row.password_hash?.startsWith('$pbkdf2-sha256$100000$'));
      assert.equal(row.email_verified, 1);
      assert.equal(row.phone_verified, 0);

      // Replaying setup once initialized fails 409
      const replayRes = await srv.request('POST', '/api/auth/admin/setup', {
        email: OWNER_EMAIL,
        password: STRONG_PASSWORD,
        confirmPassword: STRONG_PASSWORD,
        setupToken: verData.setupToken,
      });
      assert.equal(replayRes.status, 409);
    } finally {
      await srv.close();
      mock.restore();
    }
  });

  it('Express: enforces max 5 OTP attempts lock (429 even with correct code afterwards)', async () => {
    const mock = installResendMock(true);
    const srv = await startTempExpress();
    try {
      const reqRes = await srv.request(
        'POST',
        '/api/auth/admin/setup/request-otp',
        { email: OWNER_EMAIL },
        { 'X-Forwarded-For': '203.0.113.20' }
      );
      // In single-process suites where Express shares global rate-limit state by socket IP,
      // insert a fresh challenge directly if rate-limited by earlier subtests so we always verify attempt lockout.
      let challengeId = '';
      let realOtp = '';
      if (reqRes.status === 200) {
        challengeId = ((await reqRes.json()) as { challengeId: string }).challengeId;
        realOtp = mock.emails[0].otpCode!;
      } else {
        assert.equal(reqRes.status, 429);
        const { hashOtpCode } = await import('../server/security');
        challengeId = 'otp_adm_locktest_1';
        realOtp = '654321';
        const now = Date.now();
        srv.rawDb
          .prepare(
            `INSERT INTO otp_challenges (
              challenge_id, phone_e164, target_uid, email, ip_hash, purpose, code_hash,
              provider, attempts, max_attempts, verified, verification_token, used,
              resend_available_at, expires_at, created_at
            ) VALUES (?, '+917319785754', 'admin_super_7319785754', ?, 'testhash', 'admin_setup', ?,
              'resend', 0, 5, 0, NULL, 0, ?, ?, ?)`
          )
          .run(challengeId, OWNER_EMAIL, hashOtpCode(challengeId, realOtp), now + 60_000, now + 300_000, now);
      }

      const wrongOtp = realOtp === '000000' ? '111111' : '000000';
      for (let i = 1; i <= 4; i++) {
        const res = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
          email: OWNER_EMAIL,
          challengeId,
          otpCode: wrongOtp,
        });
        assert.equal(res.status, 400);
      }
      const fifth = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId,
        otpCode: wrongOtp,
      });
      assert.equal(fifth.status, 429);

      // Even the correct code is rejected once locked
      const locked = await srv.request('POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId,
        otpCode: realOtp,
      });
      assert.equal(locked.status, 429);
    } finally {
      await srv.close();
      mock.restore();
    }
  });

  it('Cloudflare Worker D1: issues session-only HttpOnly cookie when rememberMe is false', async () => {
    const mock = installResendMock(true);
    const { d1 } = createMigratedD1();
    const env: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'cf_phase2_session_only_secret_32b',
      RESEND_API_KEY: 're_test_cf_phase2_so',
      NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      FIREBASE_PROJECT_ID: 'industrious-dimension-50z9n',
    };
    try {
      const reqRes = await callCf(env, 'POST', '/api/auth/admin/setup/request-otp', { email: OWNER_EMAIL });
      assert.equal(reqRes.status, 200);
      const { challengeId } = (await reqRes.json()) as { challengeId: string };
      const otp = mock.emails[0].otpCode!;
      const verRes = await callCf(env, 'POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId,
        otpCode: otp,
      });
      assert.equal(verRes.status, 200);
      const { setupToken } = (await verRes.json()) as { setupToken: string };
      const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
        email: OWNER_EMAIL,
        phoneNumber: OWNER_PHONE,
        password: STRONG_PASSWORD,
        confirmPassword: STRONG_PASSWORD,
        setupToken,
        rememberMe: false,
      });
      assert.equal(setupRes.status, 201);
      const cookie = setupRes.headers.get('set-cookie') || '';
      assert.match(cookie, /eri_session=.*HttpOnly/i);
      assert.doesNotMatch(cookie, /Max-Age=/i);
    } finally {
      mock.restore();
    }
  });

  it('Cloudflare Worker D1: full parity for Gmail-first OTP setup, verify-otp, re-verify block, and rememberMe cookie', async () => {
    const mock = installResendMock(true);
    const { d1 } = createMigratedD1();
    const env: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'cf_phase2_test_secret_32bytes_min',
      RESEND_API_KEY: 're_test_cf_phase2',
      NOTIFY_FROM_EMAIL: 'noreply@eri.edu.in',
      FIREBASE_PROJECT_ID: 'industrious-dimension-50z9n',
    };
    try {
      // Unconfigured fails closed 503
      const unsetEnv: CloudflareEnv = { DB: d1, SESSION_SECRET: env.SESSION_SECRET };
      const res503 = await callCf(unsetEnv, 'POST', '/api/auth/admin/setup/request-otp', { email: OWNER_EMAIL });
      assert.equal(res503.status, 503);

      // Unauthorized rejected 403
      const res403 = await callCf(env, 'POST', '/api/auth/admin/setup/request-otp', { email: 'fake@gmail.com' });
      assert.equal(res403.status, 403);

      // Valid request-otp with Gmail only
      const reqRes = await callCf(env, 'POST', '/api/auth/admin/setup/request-otp', { email: OWNER_EMAIL });
      assert.equal(reqRes.status, 200);
      const { challengeId } = (await reqRes.json()) as { challengeId: string };
      const realOtp = mock.emails[0].otpCode!;
      assert.match(realOtp, /^\d{6}$/);

      // Cooldown returns 429
      const coolRes = await callCf(env, 'POST', '/api/auth/admin/setup/request-otp', { email: OWNER_EMAIL });
      assert.equal(coolRes.status, 429);

      // Invalid OTP returns 400
      const badOtp = realOtp === '000000' ? '111111' : '000000';
      const badVer = await callCf(env, 'POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId,
        otpCode: badOtp,
      });
      assert.equal(badVer.status, 400);

      // Valid OTP returns setupToken
      const okVer = await callCf(env, 'POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId,
        otpCode: realOtp,
      });
      assert.equal(okVer.status, 200);
      const { setupToken } = (await okVer.json()) as { setupToken: string };
      assert.ok(setupToken.length >= 20);

      // Re-verifying same challenge fails 400
      const reVer = await callCf(env, 'POST', '/api/auth/admin/setup/verify-otp', {
        email: OWNER_EMAIL,
        challengeId,
        otpCode: realOtp,
      });
      assert.equal(reVer.status, 400);

      // Complete setup with setupToken and rememberMe: true
      const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
        email: OWNER_EMAIL,
        password: STRONG_PASSWORD,
        confirmPassword: STRONG_PASSWORD,
        setupToken,
        rememberMe: true,
      });
      assert.equal(setupRes.status, 201);
      const cookie = setupRes.headers.get('set-cookie') || '';
      assert.match(cookie, /eri_session=.*HttpOnly/i);
      assert.match(cookie, /Max-Age=604800/i);
      const data = (await setupRes.json()) as { user: { role: string; displayName: string; branchScope: string } };
      assert.equal(data.user.role, 'super_admin');
      assert.equal(data.user.branchScope, 'all');
      assert.equal(data.user.displayName, 'Chand Sir');

      // Replay fails 409
      const replay = await callCf(env, 'POST', '/api/auth/admin/setup', {
        email: OWNER_EMAIL,
        password: STRONG_PASSWORD,
        confirmPassword: STRONG_PASSWORD,
        setupToken,
      });
      assert.equal(replay.status, 409);
    } finally {
      mock.restore();
    }
  });
});
