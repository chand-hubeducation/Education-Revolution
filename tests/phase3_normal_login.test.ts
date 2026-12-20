import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { createServerApp } from '../server';
import { hashPassword } from '../server/security';
import { onRequest } from '../functions/api/[[route]]';
import { hashPasswordPbkdf2 } from '../functions/_lib/security';
import { CloudflareEnv, D1Database, D1PreparedStatement, PagesEventContext } from '../functions/_lib/types';

const OWNER_EMAIL = 'educationrevolution90@gmail.com';
const OWNER_PHONE = '+917319785754';
const OWNER_PASS = 'ChandSir#Owner2026!';
const TEACHER_EMAIL = 'teacher.phase3@eri.edu.in';
const TEACHER_PHONE = '+919800011122';
const TEACHER_PASS = 'Teacher#Phase32026!';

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

function seedAccounts(
  db: DatabaseSync,
  hashes: { owner: string; teacher: string; rogue: string; admin: string }
) {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO auth_accounts (
      uid, student_id, full_name, phone_e164, country_code, email, password_hash,
      role, permissions_json, branch_id, branch_scope, curriculum, registration_method,
      phone_verified, email_verified, admission_status, account_status, activation_status,
      activated_at, token_version, password_updated_at, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, '+91', ?, ?, ?, ?, 'sobhan', ?, 'cbse', 'phase3_seed', ?, 1, ?, ?, ?, ?, 1, ?, ?, ?)`
  );

  // Authorized owner (starts with unverified mobile)
  stmt.run('admin_super_7319785754', 'Chand Sir', OWNER_PHONE, OWNER_EMAIL, hashes.owner, 'super_admin', '["*"]', 'all', 0, 'Admitted', 'active', 'active', now, now, now, now);
  // Rogue super_admin row (wrong identity)
  stmt.run('admin_rogue_1', 'Rogue Admin', '+919999900001', 'rogue.super@gmail.com', hashes.rogue, 'super_admin', '["*"]', 'all', 1, 'Admitted', 'active', 'active', now, now, now, now);
  // Inactive delegated admin
  stmt.run('admin_inactive_1', 'Inactive Admin', '+919999900002', 'inactive.admin@eri.edu.in', hashes.admin, 'admin', '["view_students"]', 'sobhan', 1, 'Inactive', 'active', 'active', now, now, now, now);
  // Active teacher (starts with unverified mobile)
  stmt.run('tch_active_1', 'Active Teacher', TEACHER_PHONE, TEACHER_EMAIL, hashes.teacher, 'teacher', '["view_assigned_students"]', 'sobhan', 0, 'Admitted', 'active', 'active', now, now, now, now);
  // Suspended teacher
  stmt.run('tch_susp_1', 'Suspended Teacher', '+919800011123', 'suspended.teacher@eri.edu.in', hashes.teacher, 'teacher', '["view_assigned_students"]', 'sobhan', 1, 'Admitted', 'suspended', 'active', now, now, now, now);
  // Inactive teacher
  stmt.run('tch_inact_1', 'Inactive Teacher', '+919800011124', 'inactive.teacher@eri.edu.in', hashes.teacher, 'teacher', '["view_assigned_students"]', 'sobhan', 1, 'Inactive', 'active', 'active', now, now, now, now);
  // Pending activation teacher
  stmt.run('tch_pend_1', 'Pending Teacher', '+919800011125', 'pending.teacher@eri.edu.in', null, 'teacher', '["view_assigned_students"]', 'sobhan', 0, 'Admitted', 'active', 'pending_activation', null, now, now, now);
}

describe('Phase 3: Normal Super Admin & Teacher Admin Login + Mobile Verification Audit', () => {
  it('Express: enforces owner identity, unverified vs verified mobile, status gates, and RBAC without OTP', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eri-phase3-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'phase3_test_secret_32bytes_minimum';
    const app = createServerApp({ dbPath });
    const rawDb = new DatabaseSync(dbPath);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const req = (method: string, routePath: string, body?: unknown, headers?: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}${routePath}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', ...(headers || {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    try {
      seedAccounts(rawDb, {
        owner: await hashPassword(OWNER_PASS),
        teacher: await hashPassword(TEACHER_PASS),
        rogue: await hashPassword('RoguePass#2026!'),
        admin: await hashPassword('AdminPass#2026!'),
      });

      // 1. Authorized Super Admin email + password works (no OTP, no hash leaked)
      const ownerEmailRes = await req('POST', '/api/auth/admin/login', {
        email: OWNER_EMAIL,
        password: OWNER_PASS,
      });
      assert.equal(ownerEmailRes.status, 200);
      const ownerEmailText = await ownerEmailRes.text();
      assert.ok(!ownerEmailText.includes('password_hash'));
      assert.ok(!ownerEmailText.includes('$pbkdf2-sha256$'));
      const ownerEmailData = JSON.parse(ownerEmailText) as { token: string; user: { uid: string; role: string; branchScope: string } };
      assert.equal(ownerEmailData.user.uid, 'admin_super_7319785754');
      assert.equal(ownerEmailData.user.role, 'super_admin');
      assert.equal(ownerEmailData.user.branchScope, 'all');

      // 2. Unverified owner mobile login MUST fail closed (403 PHONE_NOT_VERIFIED)
      const unverifiedOwnerRes = await req('POST', '/api/auth/admin/login', {
        phoneNumber: '7319785754',
        countryCode: '+91',
        password: OWNER_PASS,
      });
      assert.equal(unverifiedOwnerRes.status, 403);
      assert.equal(((await unverifiedOwnerRes.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

      // 3. Once genuinely verified (phone_verified=1), owner mobile login resolves to SAME uid (zero duplicates)
      rawDb.prepare('UPDATE auth_accounts SET phone_verified = 1 WHERE uid = ?').run('admin_super_7319785754');
      const verifiedOwnerRes = await req('POST', '/api/auth/admin/login', {
        phoneNumber: '7319785754',
        countryCode: '+91',
        password: OWNER_PASS,
      });
      assert.equal(verifiedOwnerRes.status, 200);
      const verifiedOwnerData = (await verifiedOwnerRes.json()) as { user: { uid: string; role: string } };
      assert.equal(verifiedOwnerData.user.uid, 'admin_super_7319785754');
      assert.equal(verifiedOwnerData.user.role, 'super_admin');

      // 4. Wrong owner password -> generic 401
      const wrongOwnerRes = await req('POST', '/api/auth/admin/login', {
        email: OWNER_EMAIL,
        password: 'WrongPassword#123',
      });
      assert.equal(wrongOwnerRes.status, 401);
      assert.equal(((await wrongOwnerRes.json()) as { error: string }).error, 'Invalid credentials.');

      // 5. Malformed phone -> generic 401 (no format leakage)
      const badPhoneRes = await req('POST', '/api/auth/admin/login', {
        phoneNumber: 'abc',
        countryCode: '+91',
        password: OWNER_PASS,
      });
      assert.equal(badPhoneRes.status, 401);
      assert.equal(((await badPhoneRes.json()) as { error: string }).error, 'Invalid credentials.');

      // 6. Unauthorized rogue super_admin identity rejected (401)
      const rogueRes = await req('POST', '/api/auth/admin/login', {
        email: 'rogue.super@gmail.com',
        password: 'RoguePass#2026!',
      });
      assert.equal(rogueRes.status, 401);

      // 7. Inactive delegated admin rejected (403)
      const inactiveAdminRes = await req('POST', '/api/auth/admin/login', {
        email: 'inactive.admin@eri.edu.in',
        password: 'AdminPass#2026!',
      });
      assert.equal(inactiveAdminRes.status, 403);

      // 8. Valid teacher email + password works (no OTP) and ignores spoofed role='super_admin'
      const teacherEmailRes = await req('POST', '/api/auth/teacher/login', {
        email: TEACHER_EMAIL,
        password: TEACHER_PASS,
        role: 'super_admin',
      });
      assert.equal(teacherEmailRes.status, 200);
      const teacherData = (await teacherEmailRes.json()) as { token: string; user: { role: string } };
      assert.equal(teacherData.user.role, 'teacher');

      // 9. Teacher cannot access Super Admin-only routes (403)
      const teacherEscalateRes = await req(
        'POST',
        '/api/admin/staff',
        { role: 'admin', fullName: 'X', email: 'x@eri.edu.in', phoneNumber: '9111100099' },
        { Authorization: `Bearer ${teacherData.token}` }
      );
      assert.equal(teacherEscalateRes.status, 403);

      // 10. Teacher cannot sign in via /api/auth/admin/login (401)
      const teacherAdminPortalRes = await req('POST', '/api/auth/admin/login', {
        email: TEACHER_EMAIL,
        password: TEACHER_PASS,
      });
      assert.equal(teacherAdminPortalRes.status, 401);

      // 11. Unverified teacher mobile rejected (403 PHONE_NOT_VERIFIED); verified succeeds (200)
      const tchUnverRes = await req('POST', '/api/auth/teacher/login', {
        phoneNumber: '9800011122',
        countryCode: '+91',
        password: TEACHER_PASS,
      });
      assert.equal(tchUnverRes.status, 403);
      assert.equal(((await tchUnverRes.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

      rawDb.prepare('UPDATE auth_accounts SET phone_verified = 1 WHERE uid = ?').run('tch_active_1');
      const tchVerRes = await req('POST', '/api/auth/teacher/login', {
        phoneNumber: '9800011122',
        countryCode: '+91',
        password: TEACHER_PASS,
      });
      assert.equal(tchVerRes.status, 200);

      // 12. Suspended, inactive, and pending_activation teachers all rejected (403)
      assert.equal(
        (await req('POST', '/api/auth/teacher/login', { email: 'suspended.teacher@eri.edu.in', password: TEACHER_PASS })).status,
        403
      );
      assert.equal(
        (await req('POST', '/api/auth/teacher/login', { email: 'inactive.teacher@eri.edu.in', password: TEACHER_PASS })).status,
        403
      );
      const pendRes = await req('POST', '/api/auth/teacher/login', {
        email: 'pending.teacher@eri.edu.in',
        password: TEACHER_PASS,
      });
      assert.equal(pendRes.status, 403);
      assert.equal(((await pendRes.json()) as { code: string }).code, 'ACCOUNT_PENDING_ACTIVATION');

      // Confirm only 1 authorized owner row with email OWNER_EMAIL exists
      const ownerCount = rawDb
        .prepare('SELECT COUNT(*) as c FROM auth_accounts WHERE LOWER(email) = ?')
        .get(OWNER_EMAIL) as { c: number };
      assert.equal(ownerCount.c, 1);
    } finally {
      rawDb.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it('Cloudflare Worker D1: full parity for Super Admin & Teacher Admin login, phone_verified gate, status gates, and RBAC', async () => {
    const { d1, sqlite } = createMigratedD1();
    const env: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'cf_phase3_test_secret_32bytes_min',
      FIREBASE_PROJECT_ID: 'industrious-dimension-50z9n',
    };
    seedAccounts(sqlite, {
      owner: await hashPasswordPbkdf2(OWNER_PASS),
      teacher: await hashPasswordPbkdf2(TEACHER_PASS),
      rogue: await hashPasswordPbkdf2('RoguePass#2026!'),
      admin: await hashPasswordPbkdf2('AdminPass#2026!'),
    });

    // Owner email login works (no OTP)
    const ownerRes = await callCf(env, 'POST', '/api/auth/admin/login', { email: OWNER_EMAIL, password: OWNER_PASS });
    assert.equal(ownerRes.status, 200);
    assert.equal(((await ownerRes.json()) as { user: { uid: string } }).user.uid, 'admin_super_7319785754');

    // Unverified owner mobile rejected
    const ownerUnver = await callCf(env, 'POST', '/api/auth/admin/login', {
      phoneNumber: '7319785754',
      countryCode: '+91',
      password: OWNER_PASS,
    });
    assert.equal(ownerUnver.status, 403);
    assert.equal(((await ownerUnver.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

    // Verified owner mobile succeeds and resolves to same owner uid
    sqlite.prepare('UPDATE auth_accounts SET phone_verified = 1 WHERE uid = ?').run('admin_super_7319785754');
    const ownerVer = await callCf(env, 'POST', '/api/auth/admin/login', {
      phoneNumber: '7319785754',
      countryCode: '+91',
      password: OWNER_PASS,
    });
    assert.equal(ownerVer.status, 200);
    assert.equal(((await ownerVer.json()) as { user: { uid: string } }).user.uid, 'admin_super_7319785754');

    // Rogue super_admin rejected, malformed phone generic 401, inactive admin 403
    assert.equal(
      (await callCf(env, 'POST', '/api/auth/admin/login', { email: 'rogue.super@gmail.com', password: 'RoguePass#2026!' })).status,
      401
    );
    assert.equal(
      (await callCf(env, 'POST', '/api/auth/admin/login', { phoneNumber: 'not-a-phone', password: OWNER_PASS })).status,
      401
    );
    assert.equal(
      (await callCf(env, 'POST', '/api/auth/admin/login', { email: 'inactive.admin@eri.edu.in', password: 'AdminPass#2026!' })).status,
      403
    );

    // Teacher email login succeeds; spoofed role ignored; admin portal rejected; Super Admin route 403
    const tchEmail = await callCf(env, 'POST', '/api/auth/teacher/login', {
      email: TEACHER_EMAIL,
      password: TEACHER_PASS,
      role: 'super_admin',
    });
    assert.equal(tchEmail.status, 200);
    const tchData = (await tchEmail.json()) as { token: string; user: { role: string } };
    assert.equal(tchData.user.role, 'teacher');

    assert.equal(
      (await callCf(env, 'POST', '/api/auth/admin/login', { email: TEACHER_EMAIL, password: TEACHER_PASS })).status,
      401
    );
    assert.equal(
      (
        await callCf(
          env,
          'POST',
          '/api/admin/staff',
          { role: 'admin', fullName: 'X', email: 'x@eri.edu.in', phoneNumber: '9111100099' },
          { Authorization: `Bearer ${tchData.token}` }
        )
      ).status,
      403
    );

    // Unverified teacher mobile rejected; verified succeeds
    const tchUnver = await callCf(env, 'POST', '/api/auth/teacher/login', {
      phoneNumber: '9800011122',
      countryCode: '+91',
      password: TEACHER_PASS,
    });
    assert.equal(tchUnver.status, 403);
    assert.equal(((await tchUnver.json()) as { code: string }).code, 'PHONE_NOT_VERIFIED');

    sqlite.prepare('UPDATE auth_accounts SET phone_verified = 1 WHERE uid = ?').run('tch_active_1');
    assert.equal(
      (await callCf(env, 'POST', '/api/auth/teacher/login', { phoneNumber: '9800011122', countryCode: '+91', password: TEACHER_PASS })).status,
      200
    );

    // Suspended, inactive, and pending_activation teachers rejected
    assert.equal(
      (await callCf(env, 'POST', '/api/auth/teacher/login', { email: 'suspended.teacher@eri.edu.in', password: TEACHER_PASS })).status,
      403
    );
    assert.equal(
      (await callCf(env, 'POST', '/api/auth/teacher/login', { email: 'inactive.teacher@eri.edu.in', password: TEACHER_PASS })).status,
      403
    );
    const tchPend = await callCf(env, 'POST', '/api/auth/teacher/login', {
      email: 'pending.teacher@eri.edu.in',
      password: TEACHER_PASS,
    });
    assert.equal(tchPend.status, 403);
    assert.equal(((await tchPend.json()) as { code: string }).code, 'ACCOUNT_PENDING_ACTIVATION');
  });
});
