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
import {
  canActorManageVideo,
  extractVimeoVideoId,
  extractYouTubeVideoId,
  isSafeVideoUrl,
  parseSafeVideoSource,
} from '../shared/videoUtils';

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

async function seedAccount(
  sqlite: DatabaseSync,
  params: {
    uid: string;
    role: 'admin' | 'branch_manager' | 'teacher' | 'student';
    email: string;
    phone: string;
    password: string;
    branchId: string;
    branchScope?: string;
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
      ) VALUES (?, NULL, ?, ?, '+91', ?, ?, ?, ?, ?, ?, 'cbse', 'Physics', 'seed', 0, 1, 'Admitted', 'active', 'active', ?, 1, 0, ?, ?)`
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
      params.branchScope ?? (params.role === 'admin' ? 'all' : params.branchId),
      now,
      now,
      now
    );
}

describe('Phase 6A: Video Management (shared utils + Express SQLite + Cloudflare D1 parity)', () => {
  it('shared/videoUtils validates URLs, extracts safe privacy-enhanced embeds, and enforces branch RBAC', () => {
    assert.equal(isSafeVideoUrl(''), true);
    assert.equal(isSafeVideoUrl('/api/media/videos/lecture1.mp4'), true);
    assert.equal(isSafeVideoUrl('/uploads/demo.webm'), true);
    assert.equal(isSafeVideoUrl('/assets/sample.mp4'), true);
    assert.equal(isSafeVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
    assert.equal(isSafeVideoUrl('http://example.com/lecture.mp4'), true);

    assert.equal(isSafeVideoUrl('javascript:alert(1)'), false);
    assert.equal(isSafeVideoUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeVideoUrl('vbscript:msgbox(1)'), false);
    assert.equal(isSafeVideoUrl('file:///etc/passwd'), false);
    assert.equal(isSafeVideoUrl('/api/media/../../secret'), false);
    assert.equal(isSafeVideoUrl('/uploads/foo\\bar.mp4'), false);

    assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://youtube.com/watch?v=bad'), null);

    assert.equal(extractVimeoVideoId('https://vimeo.com/123456789'), '123456789');
    assert.equal(extractVimeoVideoId('https://player.vimeo.com/video/987654321'), '987654321');
    assert.equal(extractVimeoVideoId('https://vimeo.com/notanid'), null);

    const yt = parseSafeVideoSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(yt.kind, 'youtube');
    assert.equal(yt.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0');

    const vm = parseSafeVideoSource('https://vimeo.com/123456789');
    assert.equal(vm.kind, 'vimeo');
    assert.equal(vm.embedUrl, 'https://player.vimeo.com/video/123456789');

    const direct = parseSafeVideoSource('/api/media/videos/chem.mp4');
    assert.equal(direct.kind, 'direct');

    const unsafe = parseSafeVideoSource('javascript:alert(1)');
    assert.equal(unsafe.kind, 'none');
    assert.equal(unsafe.src, '');

    assert.equal(
      canActorManageVideo(
        { uid: 'sa1', role: 'super_admin', branchId: 'sobhan', branchScope: 'all' },
        { branchId: 'allalpatti', teacherUid: 'other' }
      ),
      true
    );
    assert.equal(
      canActorManageVideo(
        { uid: 't1', role: 'teacher', branchId: 'sobhan', branchScope: 'sobhan' },
        { branchId: 'sobhan', teacherUid: 'other' }
      ),
      true
    );
    assert.equal(
      canActorManageVideo(
        { uid: 't1', role: 'teacher', branchId: 'sobhan', branchScope: 'sobhan' },
        { branchId: 'all', teacherUid: 'sa1' }
      ),
      false
    );
    assert.equal(
      canActorManageVideo(
        { uid: 't1', role: 'teacher', branchId: 'sobhan', branchScope: 'sobhan' },
        { branchId: 'allalpatti', teacherUid: 't2' }
      ),
      false
    );
    assert.equal(
      canActorManageVideo(
        { uid: 't1', role: 'teacher', branchId: 'sobhan', branchScope: 'sobhan' },
        { branchId: 'all', teacherUid: 't1' }
      ),
      true
    );
    assert.equal(
      canActorManageVideo(
        { uid: 'bm1', role: 'branch_manager', branchId: 'allalpatti', branchScope: 'allalpatti' },
        { branchId: 'sobhan', teacherUid: 't1' }
      ),
      false
    );
    assert.equal(
      canActorManageVideo(
        { uid: 's1', role: 'student', branchId: 'sobhan', branchScope: 'none' },
        { branchId: 'sobhan', teacherUid: 's1' }
      ),
      false
    );
  });

  it('Express SQLite: enforces lifecycle, filters, progress preservation, RBAC, branch scoping, URL safety, and audit logs', async () => {
    const tmpDb = path.join(os.tmpdir(), `eri-p6a-express-${Date.now()}.sqlite`);
    const origBootstrap = process.env.ADMIN_BOOTSTRAP_KEY;
    process.env.ADMIN_BOOTSTRAP_KEY = 'eri_p6a_bootstrap_2026';
    const app = createServerApp({ dbPath: tmpDb });
    const sqlite = new DatabaseSync(tmpDb);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;
    const api = async (method: string, route: string, token?: string, body?: unknown) => {
      const headers: Record<string, string> = {};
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
      const setup = await api('POST', '/api/auth/admin/setup', undefined, {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'Chand Sir',
        bootstrapKey: 'eri_p6a_bootstrap_2026',
        password: 'StrongPassword!99',
        confirmPassword: 'StrongPassword!99',
        email: 'educationrevolution90@gmail.com',
      });
      assert.equal(setup.status, 201);
      const superToken = setup.json.token as string;

      await seedAccount(sqlite, {
        uid: 't_sobhan_ok',
        role: 'teacher',
        email: 't.ok@eri.test',
        phone: '+919900000101',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['manage_materials'],
      });
      await seedAccount(sqlite, {
        uid: 't_no_perm',
        role: 'teacher',
        email: 't.noperm@eri.test',
        phone: '+919900000102',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['view_assigned_students'],
      });
      await seedAccount(sqlite, {
        uid: 'bm_allalpatti',
        role: 'branch_manager',
        email: 'bm.alla@eri.test',
        phone: '+919900000103',
        password: 'ManagerPassword!1',
        branchId: 'allalpatti',
      });
      await seedAccount(sqlite, {
        uid: 'stu_sobhan',
        role: 'student',
        email: 'stu@eri.test',
        phone: '+919900000104',
        password: 'StudentPassword!1',
        branchId: 'sobhan',
        branchScope: 'none',
      });

      const login = async (email: string, password: string) => {
        const res = await api('POST', '/api/auth/login', undefined, { identifier: email, password });
        assert.equal(res.status, 200);
        return res.json.token as string;
      };
      const tOkToken = await login('t.ok@eri.test', 'TeacherPassword!1');
      const tNoPermToken = await login('t.noperm@eri.test', 'TeacherPassword!1');
      const bmAllaToken = await login('bm.alla@eri.test', 'ManagerPassword!1');
      const stuToken = await login('stu@eri.test', 'StudentPassword!1');

      // Unsafe video URL rejected
      const badUrl = await api('POST', '/api/videos', superToken, {
        title: 'Bad URL Video',
        videoUrl: 'javascript:alert(1)',
      });
      assert.equal(badUrl.status, 400);

      // Super Admin creates global video
      const globalRes = await api('POST', '/api/videos', superToken, {
        title: 'Global Electrostatics Lecture',
        branchId: 'all',
        classLevel: 'Class 12',
        subject: 'Physics',
        videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        publishStatus: 'published',
        accessMode: 'free',
      });
      assert.equal(globalRes.status, 201);
      const globalVidId = globalRes.json.video.videoId as string;

      // Branch teacher cannot create in another branch or global 'all'
      const crossCreate = await api('POST', '/api/videos', tOkToken, {
        title: 'Unauthorized Cross Branch',
        branchId: 'allalpatti',
      });
      assert.equal(crossCreate.status, 403);
      const globalCreateByTeacher = await api('POST', '/api/videos', tOkToken, {
        title: 'Unauthorized Global',
        branchId: 'all',
      });
      assert.equal(globalCreateByTeacher.status, 403);

      // Branch teacher creates published + draft video without branchId -> scoped to 'sobhan'
      const pubRes = await api('POST', '/api/videos', tOkToken, {
        title: 'Sobhan Optics Published',
        classLevel: 'Class 12',
        subject: 'Physics',
        chapter: 'Ray Optics',
        videoUrl: 'https://vimeo.com/123456789',
        publishStatus: 'published',
        accessMode: 'free',
      });
      assert.equal(pubRes.status, 201);
      assert.equal(pubRes.json.video.branchId, 'sobhan');
      const pubVidId = pubRes.json.video.videoId as string;

      const draftRes = await api('POST', '/api/videos', tOkToken, {
        title: 'Sobhan Optics Draft',
        classLevel: 'Class 12',
        subject: 'Physics',
        chapter: 'Ray Optics',
        publishStatus: 'draft',
        accessMode: 'free',
      });
      assert.equal(draftRes.status, 201);
      const draftVidId = draftRes.json.video.videoId as string;

      // Teacher without manage_materials is denied POST / PATCH / DELETE / restore
      assert.equal((await api('POST', '/api/videos', tNoPermToken, { title: 'Blocked' })).status, 403);
      assert.equal((await api('PATCH', `/api/videos/${pubVidId}`, tNoPermToken, { title: 'Blocked' })).status, 403);
      assert.equal((await api('DELETE', `/api/videos/${pubVidId}`, tNoPermToken)).status, 403);
      assert.equal((await api('POST', `/api/videos/${pubVidId}/restore`, tNoPermToken)).status, 403);

      // Branch teacher cannot edit/archive Super Admin global video
      assert.equal((await api('PATCH', `/api/videos/${globalVidId}`, tOkToken, { title: 'Tamper' })).status, 403);
      assert.equal((await api('DELETE', `/api/videos/${globalVidId}`, tOkToken)).status, 403);

      // Cross-branch manager cannot view/edit/archive Sobhan video
      assert.equal((await api('GET', `/api/videos/${pubVidId}`, bmAllaToken)).status, 403);
      assert.equal((await api('PATCH', `/api/videos/${pubVidId}`, bmAllaToken, { title: 'Cross' })).status, 403);
      assert.equal((await api('DELETE', `/api/videos/${pubVidId}`, bmAllaToken)).status, 403);

      // Teacher cannot move video to another branch
      assert.equal((await api('PATCH', `/api/videos/${pubVidId}`, tOkToken, { branchId: 'allalpatti' })).status, 403);

      // PATCH updates metadata safely & rejects unsafe URL
      assert.equal(
        (await api('PATCH', `/api/videos/${pubVidId}`, tOkToken, { videoUrl: 'data:text/html,xss' })).status,
        400
      );
      const patchRes = await api('PATCH', `/api/videos/${pubVidId}`, tOkToken, {
        title: 'Sobhan Optics Masterclass',
        batchId: 'batch-a',
        teacherName: 'Prof. Verma',
        objectives: ['Master Snell Law', 'Solve prism numericals'],
        archived: true, // ignored by explicit PATCH whitelist
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.json.video.title, 'Sobhan Optics Masterclass');
      assert.equal(patchRes.json.video.batchId, 'batch-a');
      assert.equal(patchRes.json.video.teacherName, 'Prof. Verma');
      assert.deepEqual(patchRes.json.video.objectives, ['Master Snell Law', 'Solve prism numericals']);
      assert.equal(patchRes.json.video.archived, false);

      // Clear batchId back to 'all' so student sees it
      await api('PATCH', `/api/videos/${pubVidId}`, tOkToken, { batchId: 'all' });

      // Student saves watch progress on published video
      const progRes = await api('POST', '/api/videos/progress', stuToken, {
        videoId: pubVidId,
        progressPct: 75,
        bookmarked: true,
        notes: 'Important mirror formula',
      });
      assert.equal(progRes.status, 200);

      // Student cannot see or save progress on draft video
      assert.equal((await api('GET', `/api/videos/${draftVidId}`, stuToken)).status, 404);
      assert.equal(
        (await api('POST', '/api/videos/progress', stuToken, { videoId: draftVidId, progressPct: 50 })).status,
        404
      );

      // Restoring an active video returns 409
      assert.equal((await api('POST', `/api/videos/${pubVidId}/restore`, tOkToken)).status, 409);

      // Archive video -> hidden from students, progress rejected while archived, visible in staff archivedOnly
      const delRes = await api('DELETE', `/api/videos/${pubVidId}`, tOkToken);
      assert.equal(delRes.status, 200);
      assert.equal(delRes.json.archived, true);

      const stuListAfterArch = await api(
        'GET',
        '/api/videos?archivedOnly=true&includeArchived=true&publishStatus=draft',
        stuToken
      );
      assert.equal(stuListAfterArch.status, 200);
      assert.ok(!stuListAfterArch.json.videos.some((v: any) => v.videoId === pubVidId));
      assert.ok(!stuListAfterArch.json.videos.some((v: any) => v.videoId === draftVidId));
      assert.equal((await api('GET', `/api/videos/${pubVidId}`, stuToken)).status, 404);
      assert.equal(
        (await api('POST', '/api/videos/progress', stuToken, { videoId: pubVidId, progressPct: 90 })).status,
        404
      );

      const staffArchList = await api('GET', '/api/videos?archivedOnly=true', tOkToken);
      assert.equal(staffArchList.status, 200);
      assert.ok(staffArchList.json.videos.some((v: any) => v.videoId === pubVidId));
      const staffDraftList = await api('GET', '/api/videos?publishStatus=draft', tOkToken);
      assert.equal(staffDraftList.status, 200);
      assert.ok(staffDraftList.json.videos.some((v: any) => v.videoId === draftVidId));

      // Cross-branch manager cannot restore
      assert.equal((await api('POST', `/api/videos/${pubVidId}/restore`, bmAllaToken)).status, 403);

      // Restore video -> student sees it again with watch progress intact
      const restoreRes = await api('POST', `/api/videos/${pubVidId}/restore`, tOkToken);
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.json.restored, true);
      assert.equal(restoreRes.json.video.archived, false);

      const stuRestoredGet = await api('GET', `/api/videos/${pubVidId}`, stuToken);
      assert.equal(stuRestoredGet.status, 200);
      assert.equal(stuRestoredGet.json.video.progressPct, 75);
      assert.equal(stuRestoredGet.json.video.bookmarked, true);
      assert.equal(stuRestoredGet.json.video.studentNotes, 'Important mirror formula');

      // Audit logs record all video lifecycle events
      const auditActions = (
        sqlite.prepare('SELECT action FROM audit_logs ORDER BY rowid ASC').all() as Array<{ action: string }>
      ).map((r) => r.action);
      assert.ok(auditActions.includes('VIDEO_LECTURE_CREATED'));
      assert.ok(auditActions.includes('VIDEO_LECTURE_UPDATED'));
      assert.ok(auditActions.includes('VIDEO_LECTURE_ARCHIVED'));
      assert.ok(auditActions.includes('VIDEO_LECTURE_RESTORED'));
    } finally {
      server.close();
      sqlite.close();
      if (origBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrap;
      fs.rmSync(tmpDb, { force: true });
    }
  });

  it('Cloudflare Worker D1: parity for lifecycle, filters, progress preservation, RBAC, branch scoping, URL safety, and audit logs', async () => {
    const { d1, sqlite } = createInMemoryD1WithHandle();
    const env: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'cf_p6a_test_secret_1234567890_abcdef',
      ADMIN_BOOTSTRAP_KEY: 'eri_p6a_cf_bootstrap_2026',
    };
    const cfApi = async (method: string, route: string, token?: string, body?: unknown) => {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await callCf(env, method, route, { headers, body });
      const json = (await res.json().catch(() => ({}))) as Record<string, any>;
      return { status: res.status, json };
    };

    try {
      const setup = await cfApi('POST', '/api/auth/admin/setup', undefined, {
        phoneNumber: '7319785754',
        countryCode: '+91',
        fullName: 'Chand Sir',
        bootstrapKey: 'eri_p6a_cf_bootstrap_2026',
        password: 'StrongPassword!99',
        confirmPassword: 'StrongPassword!99',
        email: 'educationrevolution90@gmail.com',
      });
      assert.equal(setup.status, 201);
      const superToken = setup.json.token as string;

      await seedAccount(sqlite, {
        uid: 'cf_t_ok',
        role: 'teacher',
        email: 'cf.ok@eri.test',
        phone: '+919900000201',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['manage_materials'],
      });
      await seedAccount(sqlite, {
        uid: 'cf_t_noperm',
        role: 'teacher',
        email: 'cf.noperm@eri.test',
        phone: '+919900000202',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['view_assigned_students'],
      });
      await seedAccount(sqlite, {
        uid: 'cf_bm_alla',
        role: 'branch_manager',
        email: 'cf.bm@eri.test',
        phone: '+919900000203',
        password: 'ManagerPassword!1',
        branchId: 'allalpatti',
      });
      await seedAccount(sqlite, {
        uid: 'cf_stu',
        role: 'student',
        email: 'cf.stu@eri.test',
        phone: '+919900000204',
        password: 'StudentPassword!1',
        branchId: 'sobhan',
        branchScope: 'none',
      });

      const login = async (email: string, password: string) => {
        const res = await cfApi('POST', '/api/auth/login', undefined, { identifier: email, password });
        assert.equal(res.status, 200);
        return res.json.token as string;
      };
      const tOkToken = await login('cf.ok@eri.test', 'TeacherPassword!1');
      const tNoPermToken = await login('cf.noperm@eri.test', 'TeacherPassword!1');
      const bmAllaToken = await login('cf.bm@eri.test', 'ManagerPassword!1');
      const stuToken = await login('cf.stu@eri.test', 'StudentPassword!1');

      assert.equal(
        (await cfApi('POST', '/api/videos', superToken, { title: 'XSS', videoUrl: 'javascript:alert(1)' })).status,
        400
      );

      const globalRes = await cfApi('POST', '/api/videos', superToken, {
        title: 'CF Global Lecture',
        branchId: 'all',
        publishStatus: 'published',
        accessMode: 'free',
      });
      assert.equal(globalRes.status, 201);
      const globalVidId = globalRes.json.video.videoId as string;

      assert.equal(
        (await cfApi('POST', '/api/videos', tOkToken, { title: 'Cross', branchId: 'allalpatti' })).status,
        403
      );
      assert.equal((await cfApi('POST', '/api/videos', tOkToken, { title: 'Global', branchId: 'all' })).status, 403);

      const pubRes = await cfApi('POST', '/api/videos', tOkToken, {
        title: 'CF Sobhan Lecture',
        classLevel: 'Class 12',
        subject: 'Chemistry',
        videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        publishStatus: 'published',
        accessMode: 'free',
      });
      assert.equal(pubRes.status, 201);
      assert.equal(pubRes.json.video.branchId, 'sobhan');
      const pubVidId = pubRes.json.video.videoId as string;

      const draftRes = await cfApi('POST', '/api/videos', tOkToken, {
        title: 'CF Draft Lecture',
        publishStatus: 'draft',
        accessMode: 'free',
      });
      assert.equal(draftRes.status, 201);
      const draftVidId = draftRes.json.video.videoId as string;

      assert.equal((await cfApi('DELETE', `/api/videos/${pubVidId}`, tNoPermToken)).status, 403);
      assert.equal((await cfApi('POST', `/api/videos/${pubVidId}/restore`, tNoPermToken)).status, 403);
      assert.equal((await cfApi('PATCH', `/api/videos/${globalVidId}`, tOkToken, { title: 'Tamper' })).status, 403);
      assert.equal((await cfApi('DELETE', `/api/videos/${globalVidId}`, tOkToken)).status, 403);
      assert.equal((await cfApi('GET', `/api/videos/${pubVidId}`, bmAllaToken)).status, 403);
      assert.equal((await cfApi('DELETE', `/api/videos/${pubVidId}`, bmAllaToken)).status, 403);

      const patchRes = await cfApi('PATCH', `/api/videos/${pubVidId}`, tOkToken, {
        title: 'CF Sobhan Updated',
        objectives: ['Obj 1', 'Obj 2'],
        archived: true,
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.json.video.title, 'CF Sobhan Updated');
      assert.deepEqual(patchRes.json.video.objectives, ['Obj 1', 'Obj 2']);
      assert.equal(patchRes.json.video.archived, false);

      assert.equal(
        (
          await cfApi('POST', '/api/videos/progress', stuToken, {
            videoId: pubVidId,
            progressPct: 60,
            bookmarked: true,
            notes: 'CF note',
          })
        ).status,
        200
      );
      assert.equal((await cfApi('GET', `/api/videos/${draftVidId}`, stuToken)).status, 404);
      assert.equal((await cfApi('POST', `/api/videos/${pubVidId}/restore`, tOkToken)).status, 409);

      const delRes = await cfApi('DELETE', `/api/videos/${pubVidId}`, tOkToken);
      assert.equal(delRes.status, 200);
      assert.equal(delRes.json.archived, true);

      assert.equal((await cfApi('GET', `/api/videos/${pubVidId}`, stuToken)).status, 404);
      assert.equal(
        (await cfApi('POST', '/api/videos/progress', stuToken, { videoId: pubVidId, progressPct: 100 })).status,
        404
      );
      const archList = await cfApi('GET', '/api/videos?archivedOnly=true', tOkToken);
      assert.ok(archList.json.videos.some((v: any) => v.videoId === pubVidId));

      assert.equal((await cfApi('POST', `/api/videos/${pubVidId}/restore`, bmAllaToken)).status, 403);

      const restoreRes = await cfApi('POST', `/api/videos/${pubVidId}/restore`, tOkToken);
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.json.restored, true);

      const stuGet = await cfApi('GET', `/api/videos/${pubVidId}`, stuToken);
      assert.equal(stuGet.status, 200);
      assert.equal(stuGet.json.video.progressPct, 60);
      assert.equal(stuGet.json.video.bookmarked, true);
      assert.equal(stuGet.json.video.studentNotes, 'CF note');

      const auditActions = (
        sqlite.prepare('SELECT action FROM audit_logs ORDER BY rowid ASC').all() as Array<{ action: string }>
      ).map((r) => r.action);
      assert.ok(auditActions.includes('VIDEO_LECTURE_CREATED'));
      assert.ok(auditActions.includes('VIDEO_LECTURE_UPDATED'));
      assert.ok(auditActions.includes('VIDEO_LECTURE_ARCHIVED'));
      assert.ok(auditActions.includes('VIDEO_LECTURE_RESTORED'));
    } finally {
      sqlite.close();
    }
  });
});
