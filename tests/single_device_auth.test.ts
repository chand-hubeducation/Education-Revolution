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
import { parseRouteFromUrl } from '../src/utils/routing';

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

describe('Single-Device Sessions, Remember-Me Cookies, Firebase Verification Sync & Action Links', () => {
  it('parses Firebase action links cleanly without breaking existing routes', () => {
    const resetLoc = parseRouteFromUrl('/', '', '?mode=resetPassword&oobCode=oob_reset_123');
    assert.deepEqual(resetLoc, {
      route: 'login',
      loginPortalHint: undefined,
      resetToken: undefined,
      actionMode: 'resetPassword',
      oobCode: 'oob_reset_123',
    });

    const verifyLoc = parseRouteFromUrl('/student/login', '#/student/login?mode=verifyEmail&oobCode=oob_ver_456', '');
    assert.deepEqual(verifyLoc, {
      route: 'login',
      loginPortalHint: 'student',
      resetToken: undefined,
      actionMode: 'verifyEmail',
      oobCode: 'oob_ver_456',
    });
  });

  it('enforces single-device SESSION_REPLACED, Max-Age cookies, and Firebase email verification sync on Express SQLite', async () => {
    const tmpDb = path.join(os.tmpdir(), `eri-single-dev-${Date.now()}.sqlite`);
    const origBootstrap = process.env.ADMIN_BOOTSTRAP_KEY;
    process.env.ADMIN_BOOTSTRAP_KEY = 'eri_sd_bootstrap_2026';

    const app = createServerApp({
      dbPath: tmpDb,
      verifyFirebaseToken: async (token: string) => {
        if (token === 'fb-stu-verified') {
          return { uid: 'fb_stu_1', email: 'priya.sd@eri.edu.in', email_verified: true, name: 'Priya SingleDev' } as never;
        }
        if (token === 'fb-stu-unverified') {
          return { uid: 'fb_stu_2', email: 'priya.sd@eri.edu.in', email_verified: false, name: 'Priya SingleDev' } as never;
        }
        throw new Error('Invalid test Firebase token');
      },
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const setupRes = await fetch(`${baseUrl}/api/auth/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Super Admin SD',
          password: 'SuperSd#Password2026',
          confirmPassword: 'SuperSd#Password2026',
          bootstrapKey: 'eri_sd_bootstrap_2026',
        }),
      });
      assert.equal(setupRes.status, 201);
      const { token: adminToken } = (await setupRes.json()) as { token: string };

      const createStu = await fetch(`${baseUrl}/api/admin/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          studentId: 'ERI-SD-001',
          fullName: 'Priya SingleDev',
          phoneNumber: '9835208801',
          email: 'priya.sd@eri.edu.in',
          branchId: 'sobhan',
          classId: 'Class 12',
        }),
      });
      assert.equal(createStu.status, 201);

      const actIssue = await fetch(`${baseUrl}/api/admin/students/ERI-SD-001/activation-token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const { resetToken } = (await actIssue.json()) as { resetToken: string };
      await fetch(`${baseUrl}/api/auth/password-reset/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resetToken,
          newPassword: 'StudentSd#Password1',
          confirmPassword: 'StudentSd#Password1',
        }),
      });

      // Device 1 login with rememberMe: true -> persistent cookie with Max-Age=604800
      const dev1Res = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '9835208801',
          password: 'StudentSd#Password1',
          rememberMe: true,
        }),
      });
      assert.equal(dev1Res.status, 200);
      const dev1Cookie = (dev1Res.headers.getSetCookie?.() || [dev1Res.headers.get('set-cookie') || '']).join('; ');
      assert.ok(dev1Cookie.includes('Max-Age=604800'));
      const dev1Data = (await dev1Res.json()) as { token: string };

      // Device 1 works right now
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${dev1Data.token}` } })).status,
        200
      );

      // Device 2 login with rememberMe: false -> session-only cookie (no Max-Age) AND supersedes Device 1
      const dev2Res = await fetch(`${baseUrl}/api/auth/student/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'priya.sd@eri.edu.in',
          password: 'StudentSd#Password1',
          rememberMe: false,
        }),
      });
      assert.equal(dev2Res.status, 200);
      const dev2Cookies = (dev2Res.headers.getSetCookie?.() || [dev2Res.headers.get('set-cookie') || '']).join('; ');
      assert.ok(!dev2Cookies.includes('Max-Age=604800'), 'rememberMe: false must omit persistent Max-Age');
      const dev2Data = (await dev2Res.json()) as { token: string };

      // Device 1 is now rejected with 401 SESSION_REPLACED
      const dev1SessionAfter = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${dev1Data.token}` },
      });
      assert.equal(dev1SessionAfter.status, 401);
      assert.equal(((await dev1SessionAfter.json()) as { code?: string }).code, 'SESSION_REPLACED');

      const dev1ProtectedAfter = await fetch(`${baseUrl}/api/student/me`, {
        headers: { Authorization: `Bearer ${dev1Data.token}` },
      });
      assert.equal(dev1ProtectedAfter.status, 401);
      assert.equal(((await dev1ProtectedAfter.json()) as { code?: string }).code, 'SESSION_REPLACED');

      // Device 2 remains active
      assert.equal(
        (await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${dev2Data.token}` } })).status,
        200
      );

      // Firebase exchange with verified email marks account verified/active and rotates Device 2 out
      const fbExRes = await fetch(`${baseUrl}/api/auth/firebase-exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'fb-stu-verified', rememberMe: true }),
      });
      assert.equal(fbExRes.status, 200);
      const fbData = (await fbExRes.json()) as { token: string; user: { emailVerified: boolean; role: string } };
      assert.equal(fbData.user.emailVerified, true);
      assert.equal(fbData.user.role, 'student');

      const dev2AfterFb = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: `Bearer ${dev2Data.token}` },
      });
      assert.equal(dev2AfterFb.status, 401);
      assert.equal(((await dev2AfterFb.json()) as { code?: string }).code, 'SESSION_REPLACED');
    } finally {
      if (origBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrap;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    }
  });

  it('enforces single-device SESSION_REPLACED and rememberMe cookie persistence on Cloudflare Worker D1', async () => {
    const db = createInMemoryD1();
    for (const mig of [
      'migrations/0001_eri_schema.sql',
      'migrations/0002_auth_hardening.sql',
      'migrations/0003_master_upgrade.sql',
      'migrations/0004_secure_email_otp_auth.sql',
    ]) {
      await db.exec(fs.readFileSync(path.resolve(process.cwd(), mig), 'utf8'));
    }

    const env: CloudflareEnv = {
      DB: db,
      SESSION_SECRET: 'cf_single_dev_secret_2026_strong',
      ADMIN_BOOTSTRAP_KEY: 'cf_sd_bootstrap_2026',
    };

    const setupRes = await callCf(env, 'POST', '/api/auth/admin/setup', {
      body: {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'CF Super SD',
        password: 'CfSuperSd#Password1',
        confirmPassword: 'CfSuperSd#Password1',
        bootstrapKey: 'cf_sd_bootstrap_2026',
      },
    });
    assert.equal(setupRes.status, 201);
    const { token: superToken } = (await setupRes.json()) as { token: string };

    await callCf(env, 'POST', '/api/admin/students', {
      headers: { Authorization: `Bearer ${superToken}` },
      body: {
        studentId: 'ERI-CFSD-001',
        fullName: 'CF SingleDev Student',
        phoneNumber: '9835207701',
        email: 'cf.sd@eri.edu.in',
        branchId: 'sobhan',
        classId: 'Class 12',
      },
    });

    const actIssue = await callCf(env, 'POST', '/api/admin/students/ERI-CFSD-001/activation-token', {
      headers: { Authorization: `Bearer ${superToken}` },
    });
    const { resetToken } = (await actIssue.json()) as { resetToken: string };

    await callCf(env, 'POST', '/api/auth/password-reset/complete', {
      body: {
        resetToken,
        newPassword: 'CfStuSd#Password1',
        confirmPassword: 'CfStuSd#Password1',
      },
    });

    const dev1 = await callCf(env, 'POST', '/api/auth/student/login', {
      body: { identifier: '9835207701', password: 'CfStuSd#Password1', rememberMe: true },
    });
    assert.equal(dev1.status, 200);
    assert.ok((dev1.headers.get('set-cookie') || '').includes('Max-Age=604800'));
    const dev1Json = (await dev1.json()) as { token: string };

    const dev2 = await callCf(env, 'POST', '/api/auth/student/login', {
      body: { identifier: 'cf.sd@eri.edu.in', password: 'CfStuSd#Password1', rememberMe: false },
    });
    assert.equal(dev2.status, 200);
    assert.ok(!(dev2.headers.get('set-cookie') || '').includes('Max-Age=604800'));
    const dev2Json = (await dev2.json()) as { token: string };

    const dev1Check = await callCf(env, 'GET', '/api/auth/session', {
      headers: { Authorization: `Bearer ${dev1Json.token}` },
    });
    assert.equal(dev1Check.status, 401);
    assert.equal(((await dev1Check.json()) as { code?: string }).code, 'SESSION_REPLACED');

    const dev2Check = await callCf(env, 'GET', '/api/auth/session', {
      headers: { Authorization: `Bearer ${dev2Json.token}` },
    });
    assert.equal(dev2Check.status, 200);
  });
});
