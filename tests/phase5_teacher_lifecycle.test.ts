import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { createServerApp } from '../server';
import { onRequest } from '../functions/api/[[route]]';
import { hashPassword } from '../server/security';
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

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function seedActivatedStaff(
  sqlite: DatabaseSync,
  params: {
    uid: string;
    role: 'admin' | 'branch_manager' | 'teacher';
    email: string;
    phone: string;
    password: string;
    branchId: string;
    phoneVerified?: number;
    permissions?: string[];
  }
) {
  const pwHash = await hashPassword(params.password);
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO auth_accounts (
        uid, student_id, full_name, phone_e164, country_code, email, password_hash,
        role, permissions_json, branch_id, branch_scope, curriculum, subject,
        registration_method, phone_verified, email_verified, admission_status, account_status,
        activation_status, activated_at, token_version, must_change_password, created_at, updated_at
      ) VALUES (?, NULL, ?, ?, '+91', ?, ?, ?, ?, ?, ?, 'cbse', 'Biology', 'seed', ?, 1, 'Admitted', 'active', 'active', ?, 1, 0, ?, ?)`
    )
    .run(
      params.uid,
      `Seed ${params.role}`,
      params.phone,
      params.email,
      pwHash,
      params.role,
      JSON.stringify(params.permissions || []),
      params.branchId,
      params.role === 'admin' ? 'all' : params.branchId,
      params.phoneVerified ?? 0,
      now,
      now,
      now
    );
}

describe('Phase 5: Teacher Admin Lifecycle Management', () => {
  it('Express SQLite: complete lifecycle, Super Admin exclusivity, real permissions, password reset, session revocation, and archive history preservation', async () => {
    const tmpDb = path.join(os.tmpdir(), `eri-p5-express-${Date.now()}.sqlite`);
    const origBootstrap = process.env.ADMIN_BOOTSTRAP_KEY;
    process.env.ADMIN_BOOTSTRAP_KEY = 'eri_p5_bootstrap_2026';

    const app = createServerApp({ dbPath: tmpDb });
    const sqlite = new DatabaseSync(tmpDb);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    const api = async (
      method: string,
      route: string,
      token?: string,
      body?: unknown,
      ua = UA_DESKTOP
    ) => {
      const headers: Record<string, string> = { 'User-Agent': ua };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${route}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, any>;
      return { status: res.status, json };
    };

    try {
      // 1. Setup Super Admin via bootstrap
      const setupRes = await api('POST', '/api/auth/admin/setup', undefined, {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'Chand Sir',
        bootstrapKey: 'eri_p5_bootstrap_2026',
        password: 'SuperOwner@2026!Strong',
        confirmPassword: 'SuperOwner@2026!Strong',
      });
      assert.equal(setupRes.status, 201);
      const superToken = setupRes.json.token as string;
      assert.ok(superToken);

      // Seed delegated admin & branch manager
      await seedActivatedStaff(sqlite, {
        uid: 'mgr_p5_1',
        role: 'branch_manager',
        email: 'mgr.p5@eri.test',
        phone: '+919111111101',
        password: 'Manager@2026!Strong',
        branchId: 'sobhan',
        phoneVerified: 1,
      });
      await seedActivatedStaff(sqlite, {
        uid: 'adm_p5_1',
        role: 'admin',
        email: 'delegated.p5@eri.test',
        phone: '+919111111102',
        password: 'Delegated@2026!Strong',
        branchId: 'sobhan',
        phoneVerified: 1,
      });

      const mgrLogin = await api('POST', '/api/auth/admin/login', undefined, {
        identifier: 'mgr.p5@eri.test',
        password: 'Manager@2026!Strong',
      });
      assert.equal(mgrLogin.status, 200);
      const mgrToken = mgrLogin.json.token as string;

      const admLogin = await api('POST', '/api/auth/admin/login', undefined, {
        identifier: 'delegated.p5@eri.test',
        password: 'Delegated@2026!Strong',
      });
      assert.equal(admLogin.status, 200);
      const admToken = admLogin.json.token as string;

      // 2. Super Admin rejects direct password on create and role escalation
      const badPwCreate = await api('POST', '/api/admin/teachers', superToken, {
        fullName: 'Bad Teacher',
        email: 'bad.t@eri.test',
        phoneNumber: '9222222201',
        branchId: 'sobhan',
        password: 'AdminChosenPassword@123',
      });
      assert.equal(badPwCreate.status, 400);

      const badRoleCreate = await api('POST', '/api/admin/teachers', superToken, {
        fullName: 'Escalated Teacher',
        email: 'esc.t@eri.test',
        phoneNumber: '9222222202',
        branchId: 'sobhan',
        role: 'super_admin',
      });
      assert.equal(badRoleCreate.status, 403);

      // 3. Branch manager & delegated admin blocked from creating teachers
      assert.equal(
        (
          await api('POST', '/api/admin/teachers', mgrToken, {
            fullName: 'Mgr Teacher',
            email: 'mgrt@eri.test',
            phoneNumber: '9222222203',
            branchId: 'sobhan',
          })
        ).status,
        403
      );
      assert.equal(
        (
          await api('POST', '/api/admin/teachers', admToken, {
            fullName: 'Adm Teacher',
            email: 'admt@eri.test',
            phoneNumber: '9222222204',
            branchId: 'sobhan',
          })
        ).status,
        403
      );

      // 4. Super Admin creates teacher cleanly (strips '*' & decorative 'manage_library')
      const createRes = await api('POST', '/api/admin/teachers', superToken, {
        fullName: 'Dr. Kavita Sharma',
        email: 'kavita.p5@eri.test',
        phoneNumber: '9333333301',
        branchId: 'sobhan',
        subject: 'Biology',
        qualification: 'M.Sc., Ph.D.',
        permissions: [
          'view_assigned_students',
          'mark_attendance',
          'manage_materials',
          'manage_assignments',
          'manage_exams',
          'publish_announcements',
          'host_live_class',
          'generate_questions',
          '*',
          'manage_library',
          'manage_admins',
        ],
      });
      assert.equal(createRes.status, 201);
      const teacherUid = createRes.json.teacher.uid as string;
      const teacherPerms = createRes.json.teacher.permissions as string[];
      assert.ok(teacherPerms.includes('manage_materials'));
      assert.ok(teacherPerms.includes('manage_assignments'));
      assert.ok(!teacherPerms.includes('*'));
      assert.ok(!teacherPerms.includes('manage_library'));
      assert.ok(!teacherPerms.includes('manage_admins'));
      assert.equal(createRes.json.teacher.phoneVerified, false);
      assert.equal(createRes.json.teacher.password_hash, undefined);

      // 5. Issue single-use password reset token to set teacher's password securely (no direct admin password)
      const directPwPatch = await api('PATCH', `/api/admin/teachers/${teacherUid}`, superToken, {
        password: 'NopePassword@123',
      });
      assert.equal(directPwPatch.status, 400);

      const resetIssue = await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {
        reason: 'Initial onboarding test',
      });
      assert.equal(resetIssue.status, 201);
      assert.ok(resetIssue.json.resetToken);
      const resetComplete = await api('POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: resetIssue.json.resetToken,
        newPassword: 'Kavita@2026!Strong',
        confirmPassword: 'Kavita@2026!Strong',
      });
      assert.equal(resetComplete.status, 200);
      assert.equal(resetComplete.json.sessionsRevoked, true);

      // Replay of same single-use reset token MUST fail
      const replayReset = await api('POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: resetIssue.json.resetToken,
        newPassword: 'Kavita@2026!Other',
        confirmPassword: 'Kavita@2026!Other',
      });
      assert.equal(replayReset.status, 400);

      // Unverified mobile login MUST stay blocked (403 PHONE_NOT_VERIFIED)
      const unverifiedMobileLogin = await api('POST', '/api/auth/teacher/login', undefined, {
        identifier: '+919333333301',
        password: 'Kavita@2026!Strong',
      });
      assert.equal(unverifiedMobileLogin.status, 403);
      assert.equal(unverifiedMobileLogin.json.code, 'PHONE_NOT_VERIFIED');

      // 6. Teacher logs in on 2 separate devices via registered email
      const dev1 = await api(
        'POST',
        '/api/auth/teacher/login',
        undefined,
        { identifier: 'kavita.p5@eri.test', password: 'Kavita@2026!Strong' },
        UA_DESKTOP
      );
      const dev2 = await api(
        'POST',
        '/api/auth/teacher/login',
        undefined,
        { identifier: 'kavita.p5@eri.test', password: 'Kavita@2026!Strong' },
        UA_MOBILE
      );
      assert.equal(dev1.status, 200);
      assert.equal(dev2.status, 200);
      const tToken1 = dev1.json.token as string;
      const tToken2 = dev2.json.token as string;
      const initialSessions = await api('GET', `/api/admin/teachers/${teacherUid}/sessions`, superToken);
      assert.equal(initialSessions.status, 200);
      assert.equal(initialSessions.json.sessions.length, 2);
      const desktopSess = initialSessions.json.sessions.find((s: any) => s.deviceType === 'desktop');
      const mobileSess = initialSessions.json.sessions.find((s: any) => s.deviceType === 'mobile');
      assert.ok(desktopSess && mobileSess);
      const tSid1 = desktopSess.sessionId as string;
      const tSid2 = mobileSess.sessionId as string;
      assert.notEqual(tSid1, tSid2);

      // 7. Branch manager, delegated admin, and teacher blocked from ALL lifecycle endpoints
      for (const blockedToken of [mgrToken, admToken, tToken1]) {
        assert.equal((await api('GET', `/api/admin/teachers/${teacherUid}`, blockedToken)).status, 403);
        assert.equal(
          (await api('PATCH', `/api/admin/teachers/${teacherUid}`, blockedToken, { subject: 'Hack' })).status,
          403
        );
        assert.equal(
          (await api('POST', `/api/admin/teachers/${teacherUid}/status`, blockedToken, { action: 'suspend' }))
            .status,
          403
        );
        assert.equal(
          (await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, blockedToken, {})).status,
          403
        );
        assert.equal((await api('GET', `/api/admin/teachers/${teacherUid}/sessions`, blockedToken)).status, 403);
        assert.equal(
          (await api('POST', `/api/admin/teachers/${teacherUid}/sessions/${tSid1}/revoke`, blockedToken)).status,
          403
        );
        assert.equal((await api('GET', `/api/admin/teachers/${teacherUid}/login-history`, blockedToken)).status, 403);
      }

      // Teacher role escalation blocked even by Super Admin on PATCH
      assert.equal(
        (await api('PATCH', `/api/admin/teachers/${teacherUid}`, superToken, { role: 'super_admin' })).status,
        403
      );

      // 8. Seed historical records tied to this teacher
      const now = new Date().toISOString();
      sqlite
        .prepare(
          `INSERT INTO students (
            student_id, roll_no, full_name, class_id, branch_id, batch_id, academic_session,
            curriculum, admission_status, account_status, fee_status, fee_amount, fee_paid, fee_due,
            assigned_teacher_uid, created_at, updated_at
          ) VALUES ('stu_p5_1', 'R-P5-1', 'Aarav Kumar', 'Class 12', 'sobhan', 'Bio-A', '2026-27', 'cbse', 'Admitted', 'active', 'Paid', 10000, 10000, 0, ?, ?, ?)`
        )
        .run(teacherUid, now, now);

      const attRes = await api('POST', '/api/attendance', tToken1, {
        dateKey: '2026-12-19',
        branchId: 'sobhan',
        batchId: 'Bio-A',
        records: [{ studentId: 'stu_p5_1', studentName: 'Aarav Kumar', status: 'Present' }],
      });
      assert.equal(attRes.status, 200);

      const matRes = await api('POST', '/api/materials', tToken1, {
        title: 'Genetics Notes',
        classLevel: 'Class 12',
        subject: 'Biology',
        branchId: 'sobhan',
        fileUrl: 'https://example.com/genetics.pdf',
      });
      assert.equal(matRes.status, 201);

      const asgRes = await api('POST', '/api/assignments', tToken1, {
        title: 'Cell Division Homework',
        classLevel: 'Class 12',
        subject: 'Biology',
        branchId: 'sobhan',
        totalMarks: 20,
      });
      assert.equal(asgRes.status, 201);

      // 9. Granular permission enforcement: remove mark_attendance, manage_materials, manage_assignments
      const shrinkRes = await api('PATCH', `/api/admin/teachers/${teacherUid}`, superToken, {
        permissions: ['view_assigned_students', 'change_own_password'],
      });
      assert.equal(shrinkRes.status, 200);
      assert.equal((await api('GET', '/api/attendance', tToken1)).status, 403);
      assert.equal(
        (
          await api('POST', '/api/materials', tToken1, {
            title: 'Denied Note',
            classLevel: 'Class 12',
            fileUrl: 'https://example.com/denied.pdf',
          })
        ).status,
        403
      );
      assert.equal(
        (
          await api('POST', '/api/assignments', tToken1, {
            title: 'Denied HW',
            classLevel: 'Class 12',
          })
        ).status,
        403
      );
      assert.equal(
        (await api('POST', '/api/exams', tToken1, { title: 'Denied Exam', classLevel: 'Class 12' })).status,
        403
      );
      assert.equal(
        (await api('POST', '/api/announcements', tToken1, { title: 'Denied Notice', body: 'No' })).status,
        403
      );
      assert.equal(
        (await api('POST', '/api/live-classes', tToken1, { title: 'Denied Live', classLevel: 'Class 12' })).status,
        403
      );
      assert.equal(
        (await api('POST', '/api/ai/generate-questions', tToken1, { topic: 'DNA' })).status,
        403
      );

      // 10. Revoke ONE specific teacher session; device 2 stays active!
      const sessList = await api('GET', `/api/admin/teachers/${teacherUid}/sessions`, superToken);
      assert.equal(sessList.status, 200);
      assert.equal(sessList.json.sessions.filter((s: any) => s.status === 'active').length, 2);

      const revOne = await api('POST', `/api/admin/teachers/${teacherUid}/sessions/${tSid1}/revoke`, superToken);
      assert.equal(revOne.status, 200);
      assert.equal(revOne.json.revoked, true);
      assert.equal((await api('GET', '/api/teacher/students', tToken1)).status, 401);
      assert.equal((await api('GET', '/api/teacher/students', tToken2)).status, 200);

      // 11. Suspend immediately revokes remaining session and blocks login
      const suspendRes = await api('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, {
        action: 'suspend',
        reason: 'Policy review',
      });
      assert.equal(suspendRes.status, 200);
      assert.equal(suspendRes.json.status, 'suspended');
      assert.ok(suspendRes.json.sessionsRevoked >= 1);
      assert.equal((await api('GET', '/api/teacher/students', tToken2)).status, 401);
      assert.equal(
        (
          await api('POST', '/api/auth/teacher/login', undefined, {
            identifier: 'kavita.p5@eri.test',
            password: 'Kavita@2026!Strong',
          })
        ).status,
        403
      );
      // Password reset blocked while suspended
      assert.equal(
        (await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {})).status,
        409
      );

      // 12. Reactivate restores login
      const reactivateRes = await api('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, {
        action: 'reactivate',
        reason: 'Review complete',
      });
      assert.equal(reactivateRes.status, 200);
      assert.equal(reactivateRes.json.status, 'active');
      const relogin = await api('POST', '/api/auth/teacher/login', undefined, {
        identifier: 'kavita.p5@eri.test',
        password: 'Kavita@2026!Strong',
      });
      assert.equal(relogin.status, 200);
      const tToken3 = relogin.json.token as string;

      // 13. Deactivate immediately revokes session and blocks login
      const deactRes = await api('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, {
        action: 'deactivate',
        reason: 'Semester leave',
      });
      assert.equal(deactRes.status, 200);
      assert.equal(deactRes.json.status, 'deactivated');
      assert.equal((await api('GET', '/api/teacher/students', tToken3)).status, 401);
      assert.equal(
        (
          await api('POST', '/api/auth/teacher/login', undefined, {
            identifier: 'kavita.p5@eri.test',
            password: 'Kavita@2026!Strong',
          })
        ).status,
        403
      );

      // 14. Archive soft-deletes while preserving ALL historical records
      const archiveRes = await api('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, {
        action: 'archive',
        reason: 'Left institute cleanly',
      });
      assert.equal(archiveRes.status, 200);
      assert.equal(archiveRes.json.status, 'archived');
      assert.equal(archiveRes.json.historyPreserved, true);
      assert.ok(archiveRes.json.teacher.archivedAt);

      // Excluded when includeArchived=false, included by default for Super Admin
      const noArch = await api('GET', '/api/admin/teachers?includeArchived=false', superToken);
      assert.equal(noArch.json.teachers.some((t: any) => t.uid === teacherUid), false);
      const withArch = await api('GET', '/api/admin/teachers', superToken);
      assert.equal(withArch.json.teachers.some((t: any) => t.uid === teacherUid), true);

      // Detail endpoint confirms all historical records remain preserved
      const detailRes = await api('GET', `/api/admin/teachers/${teacherUid}`, superToken);
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.json.activity.assignedStudents, 1);
      assert.equal(detailRes.json.activity.attendanceMarked, 1);
      assert.equal(detailRes.json.activity.materialsUploaded, 1);
      assert.equal(detailRes.json.activity.assignmentsCreated, 1);
      assert.equal(detailRes.json.activity.activeSessions, 0);

      // Per-teacher login history & global ?uid= filter match
      const histRes = await api('GET', `/api/admin/teachers/${teacherUid}/login-history`, superToken);
      assert.equal(histRes.status, 200);
      assert.ok(histRes.json.history.length >= 3);
      assert.ok(histRes.json.history.every((h: any) => h.uid === teacherUid));

      const filteredGlobalHist = await api(
        'GET',
        `/api/admin/security/login-history?uid=${encodeURIComponent(teacherUid)}`,
        superToken
      );
      assert.equal(filteredGlobalHist.status, 200);
      assert.ok(filteredGlobalHist.json.history.length >= 3);
      assert.ok(filteredGlobalHist.json.history.every((h: any) => h.uid === teacherUid));

      // Verify password reset link completion revokes existing sessions on active teacher
      await api('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, { action: 'reactivate' });
      const activeRelogin = await api('POST', '/api/auth/teacher/login', undefined, {
        identifier: 'kavita.p5@eri.test',
        password: 'Kavita@2026!Strong',
      });
      assert.equal(activeRelogin.status, 200);
      const preResetToken = activeRelogin.json.token as string;
      const reset2 = await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {});
      assert.equal(reset2.status, 201);
      const complete2 = await api('POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: reset2.json.resetToken,
        newPassword: 'Kavita@2026!NewStrong',
        confirmPassword: 'Kavita@2026!NewStrong',
      });
      assert.equal(complete2.status, 200);
      assert.equal((await api('GET', '/api/teacher/students', preResetToken)).status, 401);
    } finally {
      server.close();
      sqlite.close();
      try {
        fs.unlinkSync(tmpDb);
      } catch {
        // ignore cleanup error
      }
      if (origBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrap;
    }
  });

  it('Cloudflare Worker D1: full parity for Super Admin-exclusive teacher lifecycle, permissions, password reset, and archive preservation', async () => {
    const { d1, sqlite } = createInMemoryD1WithHandle();
    const env: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'eri_p5_cf_secret_key_for_tests_2026',
      ADMIN_BOOTSTRAP_KEY: 'eri_p5_cf_bootstrap_2026',
      APP_URL: 'https://eri-darbhanga.pages.dev',
    };

    const callJson = async (method: string, route: string, token?: string, body?: unknown) => {
      const headers: Record<string, string> = { 'User-Agent': UA_DESKTOP };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await callCf(env, method, route, { body, headers });
      const json = (await res.json().catch(() => ({}))) as Record<string, any>;
      return { status: res.status, json };
    };

    // Bootstrap Super Admin
    const setupRes = await callJson('POST', '/api/auth/admin/setup', undefined, {
      phoneNumber: '7319785754',
      countryCode: '+91',
      fullName: 'Chand Sir',
      bootstrapKey: 'eri_p5_cf_bootstrap_2026',
      password: 'SuperOwner@2026!Strong',
      confirmPassword: 'SuperOwner@2026!Strong',
    });
    assert.equal(setupRes.status, 201);
    const superToken = setupRes.json.token as string;

    // Seed branch manager
    await seedActivatedStaff(sqlite, {
      uid: 'mgr_cf_p5',
      role: 'branch_manager',
      email: 'mgr.cf.p5@eri.test',
      phone: '+919444444401',
      password: 'Manager@2026!Strong',
      branchId: 'allalpatti',
      phoneVerified: 1,
    });
    const mgrLogin = await callJson('POST', '/api/auth/admin/login', undefined, {
      identifier: 'mgr.cf.p5@eri.test',
      password: 'Manager@2026!Strong',
    });
    assert.equal(mgrLogin.status, 200);
    const mgrToken = mgrLogin.json.token as string;

    // Branch manager blocked from creating teacher
    assert.equal(
      (
        await callJson('POST', '/api/admin/teachers', mgrToken, {
          fullName: 'Blocked',
          email: 'blocked@eri.test',
          phoneNumber: '9555555501',
          branchId: 'allalpatti',
        })
      ).status,
      403
    );

    // Super Admin creates teacher
    const createRes = await callJson('POST', '/api/admin/teachers', superToken, {
      fullName: 'Prof. Rohit Verma',
      email: 'rohit.cf.p5@eri.test',
      phoneNumber: '9555555502',
      branchId: 'allalpatti',
      permissions: ['view_assigned_students', 'mark_attendance', 'manage_materials', '*'],
    });
    assert.equal(createRes.status, 201);
    const teacherUid = createRes.json.teacher.uid as string;
    assert.ok(!createRes.json.teacher.permissions.includes('*'));

    // Issue reset token & activate teacher password
    const resetRes = await callJson('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {});
    assert.equal(resetRes.status, 201);
    const completeRes = await callJson('POST', '/api/auth/password-reset/complete', undefined, {
      resetToken: resetRes.json.resetToken,
      newPassword: 'Rohit@2026!Strong',
      confirmPassword: 'Rohit@2026!Strong',
    });
    assert.equal(completeRes.status, 200);

    // Login & check permission enforcement (lacks manage_assignments)
    const tLogin = await callJson('POST', '/api/auth/teacher/login', undefined, {
      identifier: 'rohit.cf.p5@eri.test',
      password: 'Rohit@2026!Strong',
    });
    assert.equal(tLogin.status, 200);
    const tToken = tLogin.json.token as string;
    const cfSess = await callJson('GET', `/api/admin/teachers/${teacherUid}/sessions`, superToken);
    assert.equal(cfSess.status, 200);
    const tSid = cfSess.json.sessions[0]?.sessionId as string;

    // Allowed: create material
    const matOk = await callJson('POST', '/api/materials', tToken, {
      title: 'D1 Optics Notes',
      classLevel: 'Class 12',
      fileUrl: 'https://example.com/optics.pdf',
    });
    assert.equal(matOk.status, 201);

    // Denied: create assignment (missing manage_assignments)
    const asgDeny = await callJson('POST', '/api/assignments', tToken, {
      title: 'D1 Denied Assignment',
      classLevel: 'Class 12',
    });
    assert.equal(asgDeny.status, 403);

    // Branch manager blocked from teacher lifecycle endpoints
    assert.equal((await callJson('POST', `/api/admin/teachers/${teacherUid}/status`, mgrToken, { action: 'suspend' })).status, 403);
    assert.equal((await callJson('GET', `/api/admin/teachers/${teacherUid}/sessions`, mgrToken)).status, 403);

    // Super Admin suspends -> session revoked & login blocked
    const susp = await callJson('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, {
      action: 'suspend',
      reason: 'D1 audit',
    });
    assert.equal(susp.status, 200);
    assert.equal((await callJson('GET', '/api/teacher/students', tToken)).status, 401);
    assert.equal(
      (
        await callJson('POST', '/api/auth/teacher/login', undefined, {
          identifier: 'rohit.cf.p5@eri.test',
          password: 'Rohit@2026!Strong',
        })
      ).status,
      403
    );

    // Super Admin archives -> preserves material history & records login history
    const arch = await callJson('POST', `/api/admin/teachers/${teacherUid}/status`, superToken, {
      action: 'archive',
      reason: 'End of term',
    });
    assert.equal(arch.status, 200);
    assert.equal(arch.json.status, 'archived');
    const detail = await callJson('GET', `/api/admin/teachers/${teacherUid}`, superToken);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.activity.materialsUploaded, 1);

    const hist = await callJson('GET', `/api/admin/teachers/${teacherUid}/login-history`, superToken);
    assert.equal(hist.status, 200);
    assert.ok(hist.json.history.length >= 2);
    assert.ok(tSid);

    // Security check: zero node: imports or process.env in shared/teacherPermissions.ts
    const sharedSrc = fs.readFileSync(path.resolve('shared/teacherPermissions.ts'), 'utf8');
    assert.ok(!sharedSrc.includes('node:'));
    assert.ok(!sharedSrc.includes('process.env'));
  });

  it('Express SQLite: accurately reports Resend email delivery status, protects reset tokens, and restricts teacher reset approvals to Super Admin', async () => {
    const tmpDb = path.join(os.tmpdir(), `eri-auditfix-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const origBootstrap = process.env.ADMIN_BOOTSTRAP_KEY;
    const origResendKey = process.env.RESEND_API_KEY;
    const origFromEmail = process.env.NOTIFY_FROM_EMAIL;
    const origFetch = globalThis.fetch;
    process.env.ADMIN_BOOTSTRAP_KEY = 'eri_auditfix_bootstrap_2026';
    delete process.env.RESEND_API_KEY;
    delete process.env.NOTIFY_FROM_EMAIL;

    const app = createServerApp({ dbPath: tmpDb });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const sqlite = new DatabaseSync(tmpDb);

    const api = async (method: string, route: string, token?: string, body?: unknown) => {
      const headers: Record<string, string> = { 'User-Agent': UA_DESKTOP };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await origFetch(`${baseUrl}${route}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, any>;
      return { status: res.status, headers: res.headers, json };
    };

    try {
      const setup = await api('POST', '/api/auth/admin/setup', undefined, {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'Chand Sir',
        bootstrapKey: 'eri_auditfix_bootstrap_2026',
        password: 'SuperOwner@2026!Strong',
        confirmPassword: 'SuperOwner@2026!Strong',
      });
      assert.equal(setup.status, 201);
      const superToken = setup.json.token as string;

      await seedActivatedStaff(sqlite, {
        uid: 'mgr_auditfix_1',
        role: 'branch_manager',
        email: 'mgr.auditfix@eri.test',
        phone: '+919666666601',
        password: 'Manager@2026!Strong',
        branchId: 'sobhan',
        phoneVerified: 1,
      });
      const mgrLogin = await api('POST', '/api/auth/admin/login', undefined, {
        identifier: 'mgr.auditfix@eri.test',
        password: 'Manager@2026!Strong',
      });
      assert.equal(mgrLogin.status, 200);
      const mgrToken = mgrLogin.json.token as string;

      const createT = await api('POST', '/api/admin/teachers', superToken, {
        fullName: 'Prof. Neha <Script>',
        email: 'neha.auditfix@eri.test',
        phoneNumber: '9666666602',
        branchId: 'sobhan',
      });
      assert.equal(createT.status, 201);
      const teacherUid = createT.json.teacher.uid as string;

      // 1. Unconfigured Resend: emailSent=false, emailStatus='not_configured', reset link still generated
      const rNotCfg = await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {
        reason: 'No Resend test',
      });
      assert.equal(rNotCfg.status, 201);
      assert.equal(rNotCfg.json.emailSent, false);
      assert.equal(rNotCfg.json.emailStatus, 'not_configured');
      assert.ok(String(rNotCfg.json.resetPath).startsWith('/#/login?resetToken='));
      assert.ok(String(rNotCfg.headers.get('cache-control') || '').includes('no-store'));
      assert.equal(rNotCfg.headers.get('referrer-policy'), 'no-referrer');

      // 2. Branch Manager MUST NOT be able to approve a teacher reset request from queue
      const queueRes = await api('GET', '/api/admin/password-resets', superToken);
      assert.equal(queueRes.status, 200);
      assert.ok(!JSON.stringify(queueRes.json).includes('token_hash'));
      assert.ok(!JSON.stringify(queueRes.json).includes(rNotCfg.json.resetToken));
      const mgrApprove = await api('POST', `/api/admin/password-resets/${rNotCfg.json.requestId}/approve`, mgrToken);
      assert.equal(mgrApprove.status, 403);

      // 3. Resend success: emailSent=true, emailStatus='sent', HTML escapes teacher name
      process.env.RESEND_API_KEY = 're_test_mock_key';
      process.env.NOTIFY_FROM_EMAIL = 'ERI <noreply@eri.test>';
      let capturedHtml = '';
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://api.resend.com/emails') {
          const parsed = JSON.parse(String(init?.body || '{}')) as { html?: string };
          capturedHtml = parsed.html || '';
          return new Response(JSON.stringify({ id: 'em_express_ok_1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const rSent = await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {
        reason: 'Sent test',
      });
      assert.equal(rSent.status, 201);
      assert.equal(rSent.json.emailSent, true);
      assert.equal(rSent.json.emailStatus, 'sent');
      assert.ok(!capturedHtml.includes('<Script>'));
      assert.ok(capturedHtml.includes('&lt;Script&gt;'));

      // 4. Resend failure: emailSent=false, emailStatus='failed', emailError reported, reset link still works
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://api.resend.com/emails') {
          return new Response(JSON.stringify({ message: 'Domain not verified' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const rFail = await api('POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {
        reason: 'Failed test',
      });
      assert.equal(rFail.status, 201);
      assert.equal(rFail.json.emailSent, false);
      assert.equal(rFail.json.emailStatus, 'failed');
      assert.equal(rFail.json.emailError, 'Domain not verified');
      assert.ok(String(rFail.json.resetPath).startsWith('/#/login?resetToken='));

      // 5. Audit logs accurately record delivery status and NEVER leak raw reset tokens
      const auditRows = sqlite
        .prepare("SELECT details FROM audit_logs WHERE action = 'TEACHER_PASSWORD_RESET_ISSUED' ORDER BY rowid ASC")
        .all() as Array<{ details: string }>;
      assert.equal(auditRows.length, 3);
      assert.ok(auditRows[0].details.includes('emailSent=false, emailStatus=not_configured'));
      assert.ok(auditRows[1].details.includes('emailSent=true, emailStatus=sent'));
      assert.ok(auditRows[2].details.includes('emailSent=false, emailStatus=failed'));
      const allAuditText = auditRows.map((r) => r.details).join('\n');
      assert.ok(!allAuditText.includes(rNotCfg.json.resetToken));
      assert.ok(!allAuditText.includes(rSent.json.resetToken));
      assert.ok(!allAuditText.includes(rFail.json.resetToken));

      // 6. Single-use reset token consumption + replay blocked
      const completeOk = await api('POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: rFail.json.resetToken,
        newPassword: 'Neha@2026!Strong',
        confirmPassword: 'Neha@2026!Strong',
      });
      assert.equal(completeOk.status, 200);
      const replay = await api('POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: rFail.json.resetToken,
        newPassword: 'Neha@2026!Other',
        confirmPassword: 'Neha@2026!Other',
      });
      assert.equal(replay.status, 400);
    } finally {
      globalThis.fetch = origFetch;
      server.close();
      sqlite.close();
      try {
        fs.unlinkSync(tmpDb);
      } catch {
        // ignore cleanup error
      }
      if (origBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrap;
      if (origResendKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = origResendKey;
      if (origFromEmail === undefined) delete process.env.NOTIFY_FROM_EMAIL;
      else process.env.NOTIFY_FROM_EMAIL = origFromEmail;
    }
  });

  it('Cloudflare Worker D1: parity for Resend delivery status, reset-token protection, and Super Admin-only teacher reset approval', async () => {
    const { d1, sqlite } = createInMemoryD1WithHandle();
    const origFetch = globalThis.fetch;
    const baseEnv: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'eri_auditfix_cf_secret_2026',
      ADMIN_BOOTSTRAP_KEY: 'eri_auditfix_cf_bootstrap_2026',
      APP_URL: 'https://eri-darbhanga.pages.dev',
    };

    const callJson = async (env: CloudflareEnv, method: string, route: string, token?: string, body?: unknown) => {
      const headers: Record<string, string> = { 'User-Agent': UA_DESKTOP };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await callCf(env, method, route, { body, headers });
      const json = (await res.json().catch(() => ({}))) as Record<string, any>;
      return { status: res.status, headers: res.headers, json };
    };

    try {
      const setup = await callJson(baseEnv, 'POST', '/api/auth/admin/setup', undefined, {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'Chand Sir',
        bootstrapKey: 'eri_auditfix_cf_bootstrap_2026',
        password: 'SuperOwner@2026!Strong',
        confirmPassword: 'SuperOwner@2026!Strong',
      });
      assert.equal(setup.status, 201);
      const superToken = setup.json.token as string;

      await seedActivatedStaff(sqlite, {
        uid: 'mgr_cf_auditfix',
        role: 'branch_manager',
        email: 'mgr.cf.auditfix@eri.test',
        phone: '+919777777701',
        password: 'Manager@2026!Strong',
        branchId: 'sobhan',
        phoneVerified: 1,
      });
      const mgrLogin = await callJson(baseEnv, 'POST', '/api/auth/admin/login', undefined, {
        identifier: 'mgr.cf.auditfix@eri.test',
        password: 'Manager@2026!Strong',
      });
      assert.equal(mgrLogin.status, 200);
      const mgrToken = mgrLogin.json.token as string;

      const createT = await callJson(baseEnv, 'POST', '/api/admin/teachers', superToken, {
        fullName: 'Prof. Arjun <Img>',
        email: 'arjun.cf.auditfix@eri.test',
        phoneNumber: '9777777702',
        branchId: 'sobhan',
      });
      assert.equal(createT.status, 201);
      const teacherUid = createT.json.teacher.uid as string;

      // 1. Unconfigured Resend
      const rNotCfg = await callJson(baseEnv, 'POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {});
      assert.equal(rNotCfg.status, 201);
      assert.equal(rNotCfg.json.emailSent, false);
      assert.equal(rNotCfg.json.emailStatus, 'not_configured');
      assert.ok(String(rNotCfg.json.resetPath).startsWith('/#/login?resetToken='));
      assert.ok(String(rNotCfg.headers.get('cache-control') || '').includes('no-store'));
      assert.equal(rNotCfg.headers.get('referrer-policy'), 'no-referrer');

      // 2. Branch Manager blocked from approving teacher reset request
      const mgrApprove = await callJson(baseEnv, 'POST', `/api/admin/password-resets/${rNotCfg.json.requestId}/approve`, mgrToken);
      assert.equal(mgrApprove.status, 403);

      // 3. Resend success
      const resendEnv: CloudflareEnv = {
        ...baseEnv,
        RESEND_API_KEY: 're_cf_test_mock',
        NOTIFY_FROM_EMAIL: 'ERI <noreply@eri.test>',
      };
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === 'https://api.resend.com/emails') {
          return new Response(JSON.stringify({ id: 'em_cf_ok_1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const rSent = await callJson(resendEnv, 'POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {});
      assert.equal(rSent.status, 201);
      assert.equal(rSent.json.emailSent, true);
      assert.equal(rSent.json.emailStatus, 'sent');

      // 4. Resend failure
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === 'https://api.resend.com/emails') {
          return new Response(JSON.stringify({ message: 'Rate limited' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const rFail = await callJson(resendEnv, 'POST', `/api/admin/teachers/${teacherUid}/reset-password`, superToken, {});
      assert.equal(rFail.status, 201);
      assert.equal(rFail.json.emailSent, false);
      assert.equal(rFail.json.emailStatus, 'failed');
      assert.equal(rFail.json.emailError, 'Rate limited');

      // 5. Audit logs accurate & token never logged
      const auditRows = sqlite
        .prepare("SELECT details FROM audit_logs WHERE action = 'TEACHER_PASSWORD_RESET_ISSUED' ORDER BY rowid ASC")
        .all() as Array<{ details: string }>;
      assert.equal(auditRows.length, 3);
      assert.ok(auditRows[0].details.includes('emailSent=false, emailStatus=not_configured'));
      assert.ok(auditRows[1].details.includes('emailSent=true, emailStatus=sent'));
      assert.ok(auditRows[2].details.includes('emailSent=false, emailStatus=failed'));
      const allAuditText = auditRows.map((r) => r.details).join('\n');
      assert.ok(!allAuditText.includes(rNotCfg.json.resetToken));
      assert.ok(!allAuditText.includes(rSent.json.resetToken));
      assert.ok(!allAuditText.includes(rFail.json.resetToken));

      // 6. Single-use token replay blocked
      const completeOk = await callJson(baseEnv, 'POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: rFail.json.resetToken,
        newPassword: 'Arjun@2026!Strong',
        confirmPassword: 'Arjun@2026!Strong',
      });
      assert.equal(completeOk.status, 200);
      const replay = await callJson(baseEnv, 'POST', '/api/auth/password-reset/complete', undefined, {
        resetToken: rFail.json.resetToken,
        newPassword: 'Arjun@2026!Other',
        confirmPassword: 'Arjun@2026!Other',
      });
      assert.equal(replay.status, 400);
    } finally {
      globalThis.fetch = origFetch;
      sqlite.close();
    }
  });
});
