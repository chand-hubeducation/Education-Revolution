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

function createInMemoryD1WithHandle(): { d1: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  const d1: D1Database = {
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
  return { d1, sqlite };
}

async function callCf(
  env: CloudflareEnv,
  method: string,
  routePath: string,
  options?: { body?: unknown; headers?: Record<string, string> }
): Promise<Response> {
  const headers = new Headers(options?.headers || {});
  let body: BodyInit | undefined;
  if (options?.body !== undefined) {
    body = JSON.stringify(options.body);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  }
  const req = new Request(`https://eri-darbhanga.pages.dev${routePath}`, { method, headers, body });
  const cleanPath = routePath.split('?')[0];
  const ctx: PagesEventContext<CloudflareEnv> = {
    request: req,
    env,
    params: { route: cleanPath.replace(/^\/api\/?/, '').split('/').filter(Boolean) },
  };
  return onRequest(ctx);
}

function extractCookiePair(setCookieHeaders: string[], name: string): string {
  for (const raw of setCookieHeaders) {
    const first = raw.split(';')[0].trim();
    if (first.startsWith(`${name}=`)) return first;
  }
  return '';
}

const UA_WINDOWS_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const UA_MAC_FIREFOX =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:130.0) Gecko/20100101 Firefox/130.0';

describe('Phase 4: Independent Device Sessions & Session Management', () => {
  it('Express SQLite: independent multi-device sessions, revocation, logout, expiry, and RBAC', async () => {
    const tmpDb = path.join(os.tmpdir(), `eri-p4-express-${Date.now()}.sqlite`);
    const origBootstrap = process.env.ADMIN_BOOTSTRAP_KEY;
    process.env.ADMIN_BOOTSTRAP_KEY = 'eri_p4_bootstrap_2026';

    const app = createServerApp({ dbPath: tmpDb });
    const sqlite = new DatabaseSync(tmpDb);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Setup Super Admin (Device 0)
      const setupRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_WINDOWS_CHROME },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir',
          password: 'SuperP4#Password2026',
          confirmPassword: 'SuperP4#Password2026',
          bootstrapKey: 'eri_p4_bootstrap_2026',
          rememberMe: true,
        }),
      });
      assert.equal(setupRes.status, 201);
      const { token: adminDev1Token } = (await setupRes.json()) as { token: string };

      // 2. Super Admin logs in on Device 2 (iPhone Safari) — MUST NOT invalidate Device 1
      const adminDev2Res = await fetch(`${baseUrl}/api/auth/admin/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': UA_IPHONE_SAFARI,
          'X-Forwarded-For': '203.0.113.42',
        },
        body: JSON.stringify({
          email: 'educationrevolution90@gmail.com',
          password: 'SuperP4#Password2026',
          rememberMe: true,
        }),
      });
      assert.equal(adminDev2Res.status, 200);
      const adminDev2Cookies = adminDev2Res.headers.getSetCookie?.() || [];
      const adminDev2SessCookie = extractCookiePair(adminDev2Cookies, 'eri_session');
      const adminDev2CsrfCookie = extractCookiePair(adminDev2Cookies, 'eri_csrf');
      const adminDev2CsrfVal = decodeURIComponent(adminDev2CsrfCookie.split('=')[1] || '');
      const { token: adminDev2Token } = (await adminDev2Res.json()) as { token: string };

      // 3. Both Device 1 and Device 2 are active simultaneously
      const s1 = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      const s2 = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${adminDev2Token}` },
      });
      assert.equal(s1.status, 200);
      assert.equal(s2.status, 200);
      const s1Json = (await s1.json()) as { sessionId: string };
      const s2Json = (await s2.json()) as { sessionId: string };
      assert.ok(s1Json.sessionId.startsWith('sess_'));
      assert.ok(s2Json.sessionId.startsWith('sess_'));
      assert.notEqual(s1Json.sessionId, s2Json.sessionId);

      // 4. GET /api/auth/sessions returns both independent sessions with safe metadata (no secrets/hashes/raw tokens)
      const listRes = await fetch(`${baseUrl}/api/auth/sessions`, {
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      assert.equal(listRes.status, 200);
      const listText = await listRes.text();
      assert.ok(!listText.includes('password_hash'));
      assert.ok(!listText.includes(adminDev1Token));
      assert.ok(!listText.includes(adminDev2Token));
      assert.ok(!listText.includes('203.0.113.42'), 'IP must be masked');
      const listData = JSON.parse(listText) as {
        sessions: Array<{ sessionId: string; deviceLabel: string; isCurrent: boolean; ipAddressMasked: string | null }>;
      };
      assert.equal(listData.sessions.length, 2);
      assert.equal(listData.sessions.filter((s) => s.isCurrent).length, 1);
      assert.ok(listData.sessions.some((s) => s.deviceLabel === 'Chrome on Windows'));
      assert.ok(listData.sessions.some((s) => s.deviceLabel === 'Safari on iOS'));
      assert.ok(listData.sessions.some((s) => s.ipAddressMasked === '203.0.113.***'));

      // 5. Super Admin logs in on Device 3 (Mac Firefox) and logs out Device 3 — Devices 1 & 2 stay active
      const adminDev3Res = await fetch(`${baseUrl}/api/auth/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_MAC_FIREFOX },
        body: JSON.stringify({
          email: 'educationrevolution90@gmail.com',
          password: 'SuperP4#Password2026',
          rememberMe: false,
        }),
      });
      assert.equal(adminDev3Res.status, 200);
      const adminDev3Cookies = adminDev3Res.headers.getSetCookie?.() || [];
      assert.ok(!adminDev3Cookies.join('; ').includes('Max-Age=604800'));
      const { token: adminDev3Token } = (await adminDev3Res.json()) as { token: string };

      const logout3 = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminDev3Token}` },
        body: JSON.stringify({}),
      });
      assert.equal(logout3.status, 200);
      assert.equal(((await logout3.json()) as { sessionsRevoked: boolean }).sessionsRevoked, true);

      // Reusing Device 3 token MUST fail with 401 SESSION_REVOKED
      const dev3After = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${adminDev3Token}` },
      });
      assert.equal(dev3After.status, 401);
      assert.equal(((await dev3After.json()) as { code?: string }).code, 'SESSION_REVOKED');

      // Devices 1 & 2 remain active
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${adminDev1Token}` } })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${adminDev2Token}` } })).status,
        200
      );

      // 6. Revoking Device 2 via cookie-authenticated CSRF-protected call invalidates Device 2 cookie & token
      const revokeDev2 = await fetch(`${baseUrl}/api/auth/sessions/${s2Json.sessionId}/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${adminDev2SessCookie}; ${adminDev2CsrfCookie}`,
          'x-csrf-token': adminDev2CsrfVal,
          Origin: baseUrl,
        },
        body: JSON.stringify({}),
      });
      assert.equal(revokeDev2.status, 200);
      assert.equal(((await revokeDev2.json()) as { revoked: boolean }).revoked, true);

      const dev2CookieReuse = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Cookie: adminDev2SessCookie },
      });
      assert.equal(dev2CookieReuse.status, 401);
      assert.equal(((await dev2CookieReuse.json()) as { code?: string }).code, 'SESSION_REVOKED');

      // Device 1 still works!
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${adminDev1Token}` } })).status,
        200
      );

      // 7. Create a Teacher Admin account (directly active in SQLite for test isolation) and test multi-device + RBAC
      const now = new Date().toISOString();
      const teacherUid = 'teacher_p4_001';
      sqlite
        .prepare(
          `INSERT INTO auth_accounts (
            uid, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum,
            phone_verified, email_verified, admission_status, account_status, activation_status,
            token_version, created_at, updated_at
          ) SELECT ?, 'Prof. P4 Test', '+919800001122', '+91', 'teacher.p4@eri.edu.in', password_hash,
            'teacher', '[]', 'sobhan', 'sobhan', 'CBSE',
            0, 1, 'Admitted', 'active', 'active', 1, ?, ?
          FROM auth_accounts WHERE role = 'super_admin' LIMIT 1`
        )
        .run(teacherUid, now, now);

      // Unverified teacher mobile login MUST remain disabled
      const tUnverified = await fetch(`${baseUrl}/api/auth/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '9800001122', countryCode: '+91', password: 'SuperP4#Password2026' }),
      });
      assert.equal(tUnverified.status, 403);
      assert.equal(((await tUnverified.json()) as { code?: string }).code, 'PHONE_NOT_VERIFIED');

      // Teacher signs in on 2 devices simultaneously
      const tDev1Res = await fetch(`${baseUrl}/api/auth/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_WINDOWS_CHROME },
        body: JSON.stringify({ email: 'teacher.p4@eri.edu.in', password: 'SuperP4#Password2026' }),
      });
      const tDev2Res = await fetch(`${baseUrl}/api/auth/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_IPHONE_SAFARI },
        body: JSON.stringify({ email: 'teacher.p4@eri.edu.in', password: 'SuperP4#Password2026' }),
      });
      assert.equal(tDev1Res.status, 200);
      assert.equal(tDev2Res.status, 200);
      const { token: tDev1Token } = (await tDev1Res.json()) as { token: string };
      const { token: tDev2Token } = (await tDev2Res.json()) as { token: string };

      const tSessionsRes = await fetch(`${baseUrl}/api/auth/sessions`, {
        headers: { Authorization: `Bearer ${tDev1Token}` },
      });
      assert.equal(tSessionsRes.status, 200);
      const tSessions = (await tSessionsRes.json()) as { sessions: Array<{ sessionId: string; uid: string }> };
      assert.equal(tSessions.sessions.length, 2);
      assert.ok(tSessions.sessions.every((s) => s.uid === teacherUid));

      // Teacher CANNOT view admin sessions or revoke Super Admin's session
      assert.equal(
        (await fetch(`${baseUrl}/api/admin/security/sessions`, { headers: { Authorization: `Bearer ${tDev1Token}` } }))
          .status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/auth/sessions/${s1Json.sessionId}/revoke`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${tDev1Token}` },
          })
        ).status,
        404
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/security/sessions/${s1Json.sessionId}/revoke`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${tDev1Token}` },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/security/sessions/revoke-all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tDev1Token}` },
            body: JSON.stringify({ uid: 'admin_super_7319785754' }),
          })
        ).status,
        403
      );

      // 8. Super Admin inspects all active sessions & revokes one teacher session
      const adminSessionsRes = await fetch(`${baseUrl}/api/admin/security/sessions?includeRevoked=true`, {
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      assert.equal(adminSessionsRes.status, 200);
      const adminSessionsJson = (await adminSessionsRes.json()) as {
        sessions: Array<{ sessionId: string; uid: string; role: string; status: string }>;
      };
      assert.ok(adminSessionsJson.sessions.some((s) => s.role === 'teacher' && s.status === 'active'));
      assert.ok(adminSessionsJson.sessions.some((s) => s.status === 'revoked'));

      const targetTeacherSid = tSessions.sessions[0].sessionId;
      const adminRevokeOne = await fetch(`${baseUrl}/api/admin/security/sessions/${targetTeacherSid}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      assert.equal(adminRevokeOne.status, 200);

      // Revoked teacher session fails; the other teacher session still works
      const revokedRes = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${tDev1Token}` },
      });
      const otherTeacherRes = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${tDev2Token}` },
      });
      const states = [revokedRes.status, otherTeacherRes.status].sort();
      assert.deepEqual(states, [200, 401]);

      // 9. Super Admin revokes ALL sessions for the teacher without logging out Super Admin
      const revokeAllTeacher = await fetch(`${baseUrl}/api/admin/security/sessions/revoke-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminDev1Token}` },
        body: JSON.stringify({ uid: teacherUid }),
      });
      assert.equal(revokeAllTeacher.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${tDev1Token}` } })).status,
        401
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${tDev2Token}` } })).status,
        401
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${adminDev1Token}` } })).status,
        200
      );

      // 10. Expired session rejection (401 SESSION_EXPIRED)
      sqlite
        .prepare('UPDATE user_sessions SET expires_at = ? WHERE session_id = ?')
        .run('2020-01-01T00:00:00.000Z', s1Json.sessionId);
      const expiredRes = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      assert.equal(expiredRes.status, 401);
      assert.equal(((await expiredRes.json()) as { code?: string }).code, 'SESSION_EXPIRED');

      // 11. Restore expiry & confirm login_history includes session audit events
      sqlite
        .prepare('UPDATE user_sessions SET expires_at = ? WHERE session_id = ?')
        .run('2030-01-01T00:00:00.000Z', s1Json.sessionId);
      const histRes = await fetch(`${baseUrl}/api/admin/security/login-history?limit=100`, {
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      assert.equal(histRes.status, 200);
      const hist = (await histRes.json()) as { history: Array<{ eventType: string }> };
      const types = new Set(hist.history.map((h) => h.eventType));
      assert.ok(types.has('SESSION_LOGOUT'));
      assert.ok(types.has('SESSION_REVOKED'));
      assert.ok(types.has('SESSION_REVOKED_BY_ADMIN'));
      assert.ok(types.has('SESSION_REVOKED_ALL'));

      // 12. Logout-all on Super Admin revokes current session immediately
      const la = await fetch(`${baseUrl}/api/auth/logout-all`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminDev1Token}` },
      });
      assert.equal(la.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${adminDev1Token}` } })).status,
        401
      );
    } finally {
      if (origBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrap;
      sqlite.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    }
  });

  it('Cloudflare Worker D1: migration 0008 and full parity for independent sessions, revocation, expiry & RBAC', async () => {
    const { d1, sqlite } = createInMemoryD1WithHandle();
    for (const mig of [
      'migrations/0001_eri_schema.sql',
      'migrations/0002_auth_hardening.sql',
      'migrations/0003_master_upgrade.sql',
      'migrations/0004_secure_email_otp_auth.sql',
      'migrations/0005_erp_completeness.sql',
      'migrations/0006_lms_hierarchy_and_media.sql',
      'migrations/0007_super_admin_and_login_history.sql',
      'migrations/0008_user_sessions.sql',
    ]) {
      await d1.exec(fs.readFileSync(path.resolve(process.cwd(), mig), 'utf8'));
    }

    const env: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'cf_p4_strong_session_secret_2026',
      ADMIN_BOOTSTRAP_KEY: 'cf_p4_bootstrap_2026',
    };

    try {
      // 1. Setup Super Admin
      const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
        headers: { 'User-Agent': UA_WINDOWS_CHROME },
        body: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir CF',
          password: 'CfSuperP4#Password1',
          confirmPassword: 'CfSuperP4#Password1',
          bootstrapKey: 'cf_p4_bootstrap_2026',
          rememberMe: true,
        },
      });
      assert.equal(setupRes.status, 201);
      const { token: adminDev1 } = (await setupRes.json()) as { token: string };

      // 2. Super Admin second device
      const login2 = await callCf(env, 'POST', '/api/auth/admin/login', {
        headers: { 'User-Agent': UA_IPHONE_SAFARI, 'cf-connecting-ip': '198.51.100.77' },
        body: { email: 'educationrevolution90@gmail.com', password: 'CfSuperP4#Password1', rememberMe: true },
      });
      assert.equal(login2.status, 200);
      const { token: adminDev2 } = (await login2.json()) as { token: string };

      // Both active
      const s1 = (await (
        await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${adminDev1}` } })
      ).json()) as { authenticated: boolean; sessionId: string };
      const s2 = (await (
        await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${adminDev2}` } })
      ).json()) as { authenticated: boolean; sessionId: string };
      assert.equal(s1.authenticated, true);
      assert.equal(s2.authenticated, true);
      assert.notEqual(s1.sessionId, s2.sessionId);

      // Logout Dev 2 leaves Dev 1 active
      const lo2 = await callCf(env, 'POST', '/api/auth/logout', {
        headers: { Authorization: `Bearer ${adminDev2}` },
        body: {},
      });
      assert.equal(lo2.status, 200);
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${adminDev2}` } })).status,
        401
      );
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${adminDev1}` } })).status,
        200
      );

      // Seed active teacher on D1
      const now = new Date().toISOString();
      sqlite
        .prepare(
          `INSERT INTO auth_accounts (
            uid, full_name, phone_e164, country_code, email, password_hash,
            role, permissions_json, branch_id, branch_scope, curriculum,
            phone_verified, email_verified, admission_status, account_status, activation_status,
            token_version, created_at, updated_at
          ) SELECT 'cf_teacher_p4', 'CF Teacher P4', '+919800003344', '+91', 'cf.t.p4@eri.edu.in', password_hash,
            'teacher', '[]', 'sobhan', 'sobhan', 'CBSE',
            0, 1, 'Admitted', 'active', 'active', 1, ?, ?
          FROM auth_accounts WHERE role = 'super_admin' LIMIT 1`
        )
        .run(now, now);

      const t1 = await callCf(env, 'POST', '/api/auth/teacher/login', {
        headers: { 'User-Agent': UA_MAC_FIREFOX },
        body: { email: 'cf.t.p4@eri.edu.in', password: 'CfSuperP4#Password1' },
      });
      const t2 = await callCf(env, 'POST', '/api/auth/teacher/login', {
        headers: { 'User-Agent': UA_IPHONE_SAFARI },
        body: { email: 'cf.t.p4@eri.edu.in', password: 'CfSuperP4#Password1' },
      });
      assert.equal(t1.status, 200);
      assert.equal(t2.status, 200);
      const { token: t1Tok } = (await t1.json()) as { token: string };
      const { token: t2Tok } = (await t2.json()) as { token: string };

      // Teacher RBAC enforced
      assert.equal(
        (await callCf(env, 'GET', '/api/admin/security/sessions', { headers: { Authorization: `Bearer ${t1Tok}` } }))
          .status,
        403
      );
      assert.equal(
        (
          await callCf(env, 'POST', `/api/auth/sessions/${s1.sessionId}/revoke`, {
            headers: { Authorization: `Bearer ${t1Tok}` },
          })
        ).status,
        404
      );

      // Admin revokes all teacher sessions; admin stays logged in
      const revokeTeacher = await callCf(env, 'POST', '/api/admin/security/sessions/revoke-all', {
        headers: { Authorization: `Bearer ${adminDev1}` },
        body: { uid: 'cf_teacher_p4' },
      });
      assert.equal(revokeTeacher.status, 200);
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${t1Tok}` } })).status,
        401
      );
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${t2Tok}` } })).status,
        401
      );
      assert.equal(
        (await callCf(env, 'GET', '/api/auth/session', { headers: { Authorization: `Bearer ${adminDev1}` } })).status,
        200
      );

      // Expiry check on D1
      sqlite
        .prepare('UPDATE user_sessions SET expires_at = ? WHERE session_id = ?')
        .run('2020-01-01T00:00:00.000Z', s1.sessionId);
      const expRes = await callCf(env, 'GET', '/api/auth/session', {
        headers: { Authorization: `Bearer ${adminDev1}` },
      });
      assert.equal(expRes.status, 401);
      assert.equal(((await expRes.json()) as { code?: string }).code, 'SESSION_EXPIRED');
    } finally {
      sqlite.close();
    }
  });
});
