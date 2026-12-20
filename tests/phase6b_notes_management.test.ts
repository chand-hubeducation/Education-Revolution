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
import {
  CloudflareEnv,
  D1Database,
  D1PreparedStatement,
  PagesEventContext,
} from '../functions/_lib/types';

type MockR2Bucket = NonNullable<CloudflareEnv['MEDIA_BUCKET']>;
import {
  canActorManageMaterial,
  extractMediaKeyFromMaterialUrl,
  hasValidPdfHeader,
  isSafeMaterialDataUrl,
  isSafeMaterialUrl,
  isValidPdfDataUrl,
  MAX_PDF_UPLOAD_BYTES,
  sanitizeDownloadFilename,
} from '../shared/notesUtils';

const VALID_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
  'utf8'
);
const FAKE_HTML_PDF_BYTES = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');
const VALID_PDF_DATA_URL = `data:application/pdf;base64,${VALID_PDF_BYTES.toString('base64')}`;
const FAKE_PDF_DATA_URL = `data:application/pdf;base64,${FAKE_HTML_PDF_BYTES.toString('base64')}`;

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

function createInMemoryR2(): {
  bucket: MockR2Bucket;
  store: Map<string, { data: Uint8Array; contentType?: string }>;
  deletedKeys: string[];
} {
  const store = new Map<string, { data: Uint8Array; contentType?: string }>();
  const deletedKeys: string[] = [];

  const bucket: MockR2Bucket = {
    async put(key, value, options) {
      let bytes: Uint8Array;
      if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      else if (typeof value === 'string') bytes = new TextEncoder().encode(value);
      else if (value instanceof ReadableStream) {
        const reader = value.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          chunks.push(chunk);
          total += chunk.byteLength;
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          bytes.set(c, offset);
          offset += c.byteLength;
        }
      } else {
        bytes = new Uint8Array(0);
      }
      store.set(key, { data: new Uint8Array(bytes), contentType: options?.httpMetadata?.contentType });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      const copy = new Uint8Array(entry.data);
      return {
        key,
        size: copy.byteLength,
        httpMetadata: entry.contentType ? { contentType: entry.contentType } : undefined,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
        },
        writeHttpMetadata(headers: Headers) {
          if (entry.contentType) headers.set('Content-Type', entry.contentType);
        },
      };
    },
    async delete(key) {
      deletedKeys.push(key);
      store.delete(key);
    },
  };

  return { bucket, store, deletedKeys };
}

async function callCf(
  env: CloudflareEnv,
  method: string,
  routePath: string,
  options?: { body?: BodyInit | null; jsonBody?: unknown; headers?: Record<string, string> }
): Promise<Response> {
  const headers = new Headers(options?.headers || {});
  let body: BodyInit | undefined;
  if (options?.jsonBody !== undefined) {
    body = JSON.stringify(options.jsonBody);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  } else if (options?.body !== undefined && options.body !== null) {
    body = options.body;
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
      ) VALUES (?, NULL, ?, ?, '+91', ?, ?, ?, ?, ?, ?, 'cbse', 'Chemistry', 'seed', 0, 1, 'Admitted', 'active', 'active', ?, 1, 0, ?, ?)`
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

function resolveUploadedDiskPath(mediaUrl: string): string | null {
  const parsed = extractMediaKeyFromMaterialUrl(mediaUrl);
  if (!parsed) return null;
  return path.join(process.cwd(), 'uploads', 'media', parsed.folder, parsed.filename);
}

describe('Phase 6B: Digital Notes Management (shared utils + Express SQLite + Cloudflare D1 parity)', () => {
  it('shared/notesUtils validates PDF headers, data URLs, safe links, filenames, and branch RBAC', () => {
    assert.equal(hasValidPdfHeader(VALID_PDF_BYTES), true);
    assert.equal(hasValidPdfHeader(Buffer.from('%PDF-2.0\n')), true);
    assert.equal(hasValidPdfHeader(FAKE_HTML_PDF_BYTES), false);
    assert.equal(hasValidPdfHeader(Buffer.from('%PDF')), false);
    assert.equal(hasValidPdfHeader(Buffer.from('%PDF-9.1\n')), false);

    assert.equal(isValidPdfDataUrl(VALID_PDF_DATA_URL), true);
    assert.equal(isValidPdfDataUrl(FAKE_PDF_DATA_URL), false);
    assert.equal(isValidPdfDataUrl('data:text/html;base64,PGh0bWw+'), false);

    assert.equal(isSafeMaterialUrl('/api/media/materials/note_1.pdf'), true);
    assert.equal(isSafeMaterialUrl('https://cdn.example.com/notes/chem.pdf'), true);
    assert.equal(isSafeMaterialUrl('javascript:alert(1)'), false);
    assert.equal(isSafeMaterialUrl('/api/media/../../etc/passwd'), false);
    assert.equal(isSafeMaterialUrl('data:text/html,<script>alert(1)</script>'), false);

    assert.equal(isSafeMaterialDataUrl(VALID_PDF_DATA_URL), true);
    assert.equal(isSafeMaterialDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false);

    const key = extractMediaKeyFromMaterialUrl('/api/media/materials/doc-123.pdf');
    assert.deepEqual(key, {
      folder: 'materials',
      filename: 'doc-123.pdf',
      key: 'materials/doc-123.pdf',
    });
    assert.equal(extractMediaKeyFromMaterialUrl('/api/media/materials/../secret.pdf'), null);

    assert.equal(sanitizeDownloadFilename('Ch 6: Electrochemistry!!', 'application/pdf', 'PDF Notes'), 'Ch_6_Electrochemistry.pdf');
    assert.equal(sanitizeDownloadFilename('Cell Diagram', 'image/png', 'JPG Diagram'), 'Cell_Diagram.png');

    assert.equal(
      canActorManageMaterial(
        { uid: 'sa', role: 'super_admin', branchId: 'sobhan', branchScope: 'all' },
        { branchId: 'allalpatti', teacherUid: 'other' }
      ),
      true
    );
    assert.equal(
      canActorManageMaterial(
        { uid: 't1', role: 'teacher', branchId: 'sobhan', branchScope: 'sobhan' },
        { branchId: 'sobhan', teacherUid: 'other' }
      ),
      true
    );
    assert.equal(
      canActorManageMaterial(
        { uid: 't1', role: 'teacher', branchId: 'sobhan', branchScope: 'sobhan' },
        { branchId: 'all', teacherUid: 'sa' }
      ),
      false
    );
    assert.equal(
      canActorManageMaterial(
        { uid: 'bm', role: 'branch_manager', branchId: 'allalpatti', branchScope: 'allalpatti' },
        { branchId: 'sobhan', teacherUid: 't1' }
      ),
      false
    );
  });

  it('Express SQLite: enforces PDF validation, storage status, RBAC, branch scope, protected download, archive/restore, permanent delete + disk cleanup, and audit logs', async () => {
    const tmpDb = path.join(os.tmpdir(), `eri-p6b-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const origBootstrap = process.env.ADMIN_BOOTSTRAP_KEY;
    process.env.ADMIN_BOOTSTRAP_KEY = 'eri_p6b_test_bootstrap_2026';

    const app = createServerApp({ dbPath: tmpDb });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const sqlite = new DatabaseSync(tmpDb);
    const uploadedDiskFiles = new Set<string>();

    const api = async (
      method: string,
      route: string,
      token?: string,
      opts?: { jsonBody?: unknown; body?: BodyInit; headers?: Record<string, string> }
    ) => {
      const headers: Record<string, string> = { ...(opts?.headers || {}) };
      if (token) headers.Authorization = `Bearer ${token}`;
      let body: BodyInit | undefined = opts?.body;
      if (opts?.jsonBody !== undefined) {
        body = JSON.stringify(opts.jsonBody);
        headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(`${baseUrl}${route}`, { method, headers, body, redirect: 'manual' });
      const contentType = res.headers.get('content-type') || '';
      const json = contentType.includes('application/json')
        ? ((await res.json().catch(() => ({}))) as Record<string, any>)
        : {};
      return { res, status: res.status, json };
    };

    try {
      const setup = await api('POST', '/api/auth/admin/setup', undefined, {
        jsonBody: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir',
          bootstrapKey: 'eri_p6b_test_bootstrap_2026',
          password: 'StrongPassword!99',
          confirmPassword: 'StrongPassword!99',
          email: 'educationrevolution90@gmail.com',
        },
      });
      assert.equal(setup.status, 201);
      const superToken = setup.json.token as string;

      await seedAccount(sqlite, {
        uid: 'p6b_t_ok',
        role: 'teacher',
        email: 't.ok@eri.test',
        phone: '+919900000301',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['manage_materials'],
      });
      await seedAccount(sqlite, {
        uid: 'p6b_t_noperm',
        role: 'teacher',
        email: 't.noperm@eri.test',
        phone: '+919900000302',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['view_assigned_students'],
      });
      await seedAccount(sqlite, {
        uid: 'p6b_bm_alla',
        role: 'branch_manager',
        email: 'bm.alla@eri.test',
        phone: '+919900000303',
        password: 'ManagerPassword!1',
        branchId: 'allalpatti',
      });
      await seedAccount(sqlite, {
        uid: 'p6b_stu_sobhan',
        role: 'student',
        email: 'stu.sobhan@eri.test',
        phone: '+919900000304',
        password: 'StudentPassword!1',
        branchId: 'sobhan',
        branchScope: 'none',
      });
      await seedAccount(sqlite, {
        uid: 'p6b_stu_alla',
        role: 'student',
        email: 'stu.alla@eri.test',
        phone: '+919900000305',
        password: 'StudentPassword!1',
        branchId: 'allalpatti',
        branchScope: 'none',
      });

      const login = async (email: string, password: string) => {
        const res = await api('POST', '/api/auth/login', undefined, { jsonBody: { identifier: email, password } });
        assert.equal(res.status, 200);
        return res.json.token as string;
      };
      const tOkToken = await login('t.ok@eri.test', 'TeacherPassword!1');
      const tNoPermToken = await login('t.noperm@eri.test', 'TeacherPassword!1');
      const bmAllaToken = await login('bm.alla@eri.test', 'ManagerPassword!1');
      const stuSobhanToken = await login('stu.sobhan@eri.test', 'StudentPassword!1');
      const stuAllaToken = await login('stu.alla@eri.test', 'StudentPassword!1');

      // Storage status endpoint exposes honest local_disk backend without filesystem paths
      const statusRes = await api('GET', '/api/materials/storage-status', tOkToken);
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.json.backend, 'local_disk');
      assert.equal(statusRes.json.configured, true);
      assert.equal(statusRes.json.maxPdfBytes, MAX_PDF_UPLOAD_BYTES);
      assert.ok(!JSON.stringify(statusRes.json).includes('/app/applet'));

      // Teacher without manage_materials is denied uploads & mutations
      const noPermUpload = await api('POST', '/api/media/upload?folder=materials&filename=note.pdf', tNoPermToken, {
        body: VALID_PDF_BYTES,
        headers: { 'Content-Type': 'application/pdf' },
      });
      assert.equal(noPermUpload.status, 403);

      // Spoofed PDF (HTML bytes with application/pdf) rejected on raw binary upload
      const spoofRaw = await api('POST', '/api/media/upload?folder=materials&filename=fake.pdf', tOkToken, {
        body: FAKE_HTML_PDF_BYTES,
        headers: { 'Content-Type': 'application/pdf' },
      });
      assert.equal(spoofRaw.status, 400);

      // Spoofed PDF rejected on multipart upload
      const spoofForm = new FormData();
      spoofForm.append('folder', 'materials');
      spoofForm.append('file', new Blob([FAKE_HTML_PDF_BYTES], { type: 'application/pdf' }), 'spoof.pdf');
      const spoofMp = await api('POST', '/api/media/upload', tOkToken, { body: spoofForm });
      assert.equal(spoofMp.status, 400);

      // Unsafe extension rejected
      const badExt = await api('POST', '/api/media/upload?folder=materials&filename=evil.svg', tOkToken, {
        body: Buffer.from('<svg onload=alert(1)/>'),
        headers: { 'Content-Type': 'image/svg+xml' },
      });
      assert.equal(badExt.status, 400);

      // Valid raw binary PDF upload succeeds
      const okRaw = await api('POST', '/api/media/upload?folder=materials&filename=electrochem.pdf', tOkToken, {
        body: VALID_PDF_BYTES,
        headers: { 'Content-Type': 'application/pdf' },
      });
      assert.equal(okRaw.status, 201);
      const uploadedPdfUrl = okRaw.json.url as string;
      assert.match(uploadedPdfUrl, /^\/api\/media\/materials\/.+\.pdf$/);
      const diskPath = resolveUploadedDiskPath(uploadedPdfUrl);
      assert.ok(diskPath && fs.existsSync(diskPath));
      uploadedDiskFiles.add(diskPath);

      // Unlinked orphan PDF cannot be accessed by students
      const orphanStu = await api('GET', uploadedPdfUrl, stuSobhanToken);
      assert.equal(orphanStu.status, 404);

      // Valid multipart PDF upload succeeds (we'll clean it up via permanent delete later)
      const mpForm = new FormData();
      mpForm.append('folder', 'materials');
      mpForm.append('file', new Blob([VALID_PDF_BYTES], { type: 'application/pdf' }), 'organic.pdf');
      const okMp = await api('POST', '/api/media/upload', tOkToken, { body: mpForm });
      assert.equal(okMp.status, 201);
      const mpPdfUrl = okMp.json.url as string;
      const mpDiskPath = resolveUploadedDiskPath(mpPdfUrl);
      assert.ok(mpDiskPath && fs.existsSync(mpDiskPath));
      uploadedDiskFiles.add(mpDiskPath);

      // Oversized PDF upload rejected cleanly (413)
      const oversizedBuf = Buffer.alloc(MAX_PDF_UPLOAD_BYTES + 1024, 0x20);
      VALID_PDF_BYTES.copy(oversizedBuf, 0);
      const oversizeRes = await api('POST', '/api/media/upload?folder=materials&filename=huge.pdf', tOkToken, {
        body: oversizedBuf,
        headers: { 'Content-Type': 'application/pdf' },
      });
      assert.equal(oversizeRes.status, 413);

      // Metadata & URL validation
      assert.equal((await api('POST', '/api/materials', tOkToken, { jsonBody: { title: '' } })).status, 400);
      assert.equal(
        (await api('POST', '/api/materials', tOkToken, { jsonBody: { title: 'XSS', fileUrl: 'javascript:alert(1)' } })).status,
        400
      );
      assert.equal(
        (
          await api('POST', '/api/materials', tOkToken, {
            jsonBody: { title: 'XSS Thumb', thumbnailUrl: 'javascript:alert(1)' },
          })
        ).status,
        400
      );
      assert.equal(
        (
          await api('POST', '/api/materials', tOkToken, {
            jsonBody: { title: 'Fake Data PDF', fileDataUrl: FAKE_PDF_DATA_URL },
          })
        ).status,
        400
      );
      assert.equal(
        (await api('POST', '/api/materials', tNoPermToken, { jsonBody: { title: 'No Perm' } })).status,
        403
      );
      assert.equal(
        (await api('POST', '/api/materials', tOkToken, { jsonBody: { title: 'Cross', branchId: 'allalpatti' } })).status,
        403
      );
      assert.equal(
        (await api('POST', '/api/materials', tOkToken, { jsonBody: { title: 'Global', branchId: 'all' } })).status,
        403
      );

      // Create published note with uploaded PDF + cover thumbnail
      const pubCreate = await api('POST', '/api/materials', tOkToken, {
        jsonBody: {
          title: 'Electrochemistry Complete Notes',
          classLevel: 'Class 12',
          board: 'CBSE',
          subject: 'Chemistry',
          chapter: 'Electrochemistry',
          topic: 'Nernst Equation',
          materialType: 'PDF Notes',
          fileUrl: uploadedPdfUrl,
          thumbnailUrl: 'https://cdn.example.com/covers/electrochem.jpg',
          mimeType: 'application/pdf',
          publishStatus: 'published',
          accessMode: 'free',
        },
      });
      assert.equal(pubCreate.status, 201);
      assert.equal(pubCreate.json.material.branchId, 'sobhan');
      assert.equal(pubCreate.json.material.thumbnailUrl, 'https://cdn.example.com/covers/electrochem.jpg');
      const pubId = pubCreate.json.material.materialId as string;

      // Create draft note
      const draftCreate = await api('POST', '/api/materials', tOkToken, {
        jsonBody: {
          title: 'Draft Organic Reaction Map',
          classLevel: 'Class 12',
          board: 'BSEB',
          subject: 'Chemistry',
          materialType: 'PDF Notes',
          fileUrl: mpPdfUrl,
          publishStatus: 'draft',
          accessMode: 'free',
        },
      });
      assert.equal(draftCreate.status, 201);
      const draftId = draftCreate.json.material.materialId as string;

      // Create global paid note (unpaid student shouldn't see it)
      const paidCreate = await api('POST', '/api/materials', superToken, {
        jsonBody: {
          title: 'Global Paid Worksheet',
          branchId: 'all',
          classLevel: 'Class 12',
          board: 'CBSE',
          subject: 'Physics',
          materialType: 'Worksheet',
          fileDataUrl: VALID_PDF_DATA_URL,
          mimeType: 'application/pdf',
          publishStatus: 'published',
          accessMode: 'paid',
        },
      });
      assert.equal(paidCreate.status, 201);
      const paidId = paidCreate.json.material.materialId as string;

      // Filtering by board and publishStatus
      const bsebList = await api('GET', '/api/materials?board=BSEB&publishStatus=draft', tOkToken);
      assert.equal(bsebList.status, 200);
      assert.ok(bsebList.json.materials.some((m: any) => m.materialId === draftId));
      assert.ok(!bsebList.json.materials.some((m: any) => m.materialId === pubId));

      // Student sees published free Sobhan note, NOT draft, NOT paid
      const stuList = await api('GET', '/api/materials', stuSobhanToken);
      assert.equal(stuList.status, 200);
      assert.ok(stuList.json.materials.some((m: any) => m.materialId === pubId));
      assert.ok(!stuList.json.materials.some((m: any) => m.materialId === draftId));
      assert.ok(!stuList.json.materials.some((m: any) => m.materialId === paidId));

      // Cross-branch student cannot view or download Sobhan note
      assert.equal((await api('GET', `/api/materials/${pubId}`, stuAllaToken)).status, 404);
      assert.equal((await api('GET', `/api/materials/${pubId}/download`, stuAllaToken)).status, 404);
      assert.equal((await api('GET', uploadedPdfUrl, stuAllaToken)).status, 404);

      // Authorized student download returns PDF bytes + strict security headers
      const dl = await api('GET', `/api/materials/${pubId}/download`, stuSobhanToken);
      assert.equal(dl.status, 200);
      assert.equal(dl.res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(dl.res.headers.get('cache-control') || '', /private/i);
      assert.match(dl.res.headers.get('content-disposition') || '', /attachment/i);
      const dlBuf = Buffer.from(await dl.res.arrayBuffer());
      assert.ok(hasValidPdfHeader(dlBuf));

      // Inline preview mode works
      const preview = await api('GET', `/api/materials/${pubId}/download?inline=true`, stuSobhanToken);
      assert.equal(preview.status, 200);
      assert.match(preview.res.headers.get('content-disposition') || '', /inline/i);

      // Direct media URL allowed for entitled student
      const directMedia = await api('GET', uploadedPdfUrl, stuSobhanToken);
      assert.equal(directMedia.status, 200);
      assert.equal(directMedia.res.headers.get('x-content-type-options'), 'nosniff');

      // Cross-branch manager blocked
      assert.equal((await api('GET', `/api/materials/${pubId}`, bmAllaToken)).status, 403);
      assert.equal((await api('PATCH', `/api/materials/${pubId}`, bmAllaToken, { jsonBody: { title: 'Nope' } })).status, 403);
      assert.equal((await api('DELETE', `/api/materials/${pubId}`, bmAllaToken)).status, 403);

      // Metadata edit works & PATCH { archived: true } is ignored
      const editRes = await api('PATCH', `/api/materials/${pubId}`, tOkToken, {
        jsonBody: {
          title: 'Electrochemistry Revised Notes',
          topic: 'Conductance & Nernst',
          thumbnailUrl: 'https://cdn.example.com/covers/electrochem-v2.jpg',
          archived: true,
        },
      });
      assert.equal(editRes.status, 200);
      assert.equal(editRes.json.material.title, 'Electrochemistry Revised Notes');
      assert.equal(editRes.json.material.thumbnailUrl, 'https://cdn.example.com/covers/electrochem-v2.jpg');
      assert.equal(editRes.json.material.archived, false);

      // Teacher cannot permanently delete
      assert.equal((await api('DELETE', `/api/materials/${pubId}?permanent=true`, tOkToken)).status, 403);
      // Teacher cannot restore active note (409)
      assert.equal((await api('POST', `/api/materials/${pubId}/restore`, tOkToken)).status, 409);

      // Soft archive hides note and blocks stale direct media & download URLs for students
      const archRes = await api('DELETE', `/api/materials/${pubId}`, tOkToken);
      assert.equal(archRes.status, 200);
      assert.equal(archRes.json.archived, true);

      assert.equal((await api('GET', `/api/materials/${pubId}`, stuSobhanToken)).status, 404);
      assert.equal((await api('GET', `/api/materials/${pubId}/download`, stuSobhanToken)).status, 404);
      assert.equal((await api('GET', uploadedPdfUrl, stuSobhanToken)).status, 404);

      const archList = await api('GET', '/api/materials?archivedOnly=true', tOkToken);
      assert.ok(archList.json.materials.some((m: any) => m.materialId === pubId));

      // Cross-branch manager cannot restore
      assert.equal((await api('POST', `/api/materials/${pubId}/restore`, bmAllaToken)).status, 403);

      // Restore brings note back to active library
      const restoreRes = await api('POST', `/api/materials/${pubId}/restore`, tOkToken);
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.json.restored, true);
      assert.equal((await api('GET', `/api/materials/${pubId}`, stuSobhanToken)).status, 200);

      // Super Admin permanent delete removes DB row + orphan disk file
      const permDel = await api('DELETE', `/api/materials/${pubId}?permanent=true`, superToken);
      assert.equal(permDel.status, 200);
      assert.equal(permDel.json.permanent, true);
      assert.equal((await api('GET', `/api/materials/${pubId}`, superToken)).status, 404);
      assert.equal(fs.existsSync(diskPath), false);

      const permDelDraft = await api('DELETE', `/api/materials/${draftId}?permanent=true`, superToken);
      assert.equal(permDelDraft.status, 200);
      assert.equal(fs.existsSync(mpDiskPath), false);

      // Audit logs record complete lifecycle
      const auditActions = (
        sqlite.prepare('SELECT action FROM audit_logs ORDER BY rowid ASC').all() as Array<{ action: string }>
      ).map((r) => r.action);
      assert.ok(auditActions.includes('STUDY_MATERIAL_CREATED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_UPDATED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_ARCHIVED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_RESTORED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_DELETED'));
    } finally {
      server.close();
      sqlite.close();
      for (const filePath of uploadedDiskFiles) {
        if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
      }
      if (origBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_KEY;
      else process.env.ADMIN_BOOTSTRAP_KEY = origBootstrap;
      fs.rmSync(tmpDb, { force: true });
    }
  });

  it('Cloudflare Worker D1: honest unconfigured R2 status + full R2 parity for PDF validation, protection, lifecycle, and cleanup', async () => {
    const { d1, sqlite } = createInMemoryD1WithHandle();

    // 1. First verify unconfigured R2 deployment honesty
    const envNoR2: CloudflareEnv = {
      DB: d1,
      SESSION_SECRET: 'cf_p6b_test_secret_1234567890_abcdef',
      ADMIN_BOOTSTRAP_KEY: 'eri_p6b_cf_bootstrap_2026',
    };

    try {
      const setupRes = await callCf(envNoR2, 'POST', '/api/auth/admin/setup', {
        jsonBody: {
          phoneNumber: '7319785754',
          countryCode: '+91',
          fullName: 'Chand Sir',
          bootstrapKey: 'eri_p6b_cf_bootstrap_2026',
          password: 'StrongPassword!99',
          confirmPassword: 'StrongPassword!99',
          email: 'educationrevolution90@gmail.com',
        },
      });
      assert.equal(setupRes.status, 201);
      const superToken = ((await setupRes.json()) as any).token as string;

      const noR2StatusRes = await callCf(envNoR2, 'GET', '/api/materials/storage-status', {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      assert.equal(noR2StatusRes.status, 200);
      const noR2Status = (await noR2StatusRes.json()) as Record<string, any>;
      assert.equal(noR2Status.backend, 'unconfigured');
      assert.equal(noR2Status.configured, false);

      const noR2Upload = await callCf(envNoR2, 'POST', '/api/media/upload?folder=materials&filename=test.pdf', {
        headers: { Authorization: `Bearer ${superToken}`, 'Content-Type': 'application/pdf' },
        body: VALID_PDF_BYTES,
      });
      assert.equal(noR2Upload.status, 503);
      assert.equal(((await noR2Upload.json()) as any).code, 'R2_NOT_BOUND');

      // 2. Now attach mock R2 bucket and verify full parity
      const r2 = createInMemoryR2();
      const env: CloudflareEnv = { ...envNoR2, MEDIA_BUCKET: r2.bucket };

      await seedAccount(sqlite, {
        uid: 'cf6b_t_ok',
        role: 'teacher',
        email: 'cf6b.ok@eri.test',
        phone: '+919900000401',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['manage_materials'],
      });
      await seedAccount(sqlite, {
        uid: 'cf6b_t_noperm',
        role: 'teacher',
        email: 'cf6b.noperm@eri.test',
        phone: '+919900000402',
        password: 'TeacherPassword!1',
        branchId: 'sobhan',
        permissions: ['view_assigned_students'],
      });
      await seedAccount(sqlite, {
        uid: 'cf6b_stu',
        role: 'student',
        email: 'cf6b.stu@eri.test',
        phone: '+919900000403',
        password: 'StudentPassword!1',
        branchId: 'sobhan',
        branchScope: 'none',
      });

      const loginCf = async (email: string, password: string) => {
        const res = await callCf(env, 'POST', '/api/auth/login', { jsonBody: { identifier: email, password } });
        assert.equal(res.status, 200);
        return ((await res.json()) as any).token as string;
      };
      const tOkToken = await loginCf('cf6b.ok@eri.test', 'TeacherPassword!1');
      const tNoPermToken = await loginCf('cf6b.noperm@eri.test', 'TeacherPassword!1');
      const stuToken = await loginCf('cf6b.stu@eri.test', 'StudentPassword!1');

      const r2StatusRes = await callCf(env, 'GET', '/api/materials/storage-status', {
        headers: { Authorization: `Bearer ${tOkToken}` },
      });
      assert.equal(r2StatusRes.status, 200);
      const r2StatusJson = (await r2StatusRes.json()) as Record<string, any>;
      assert.equal(r2StatusJson.backend, 'r2');
      assert.equal(r2StatusJson.configured, true);

      // Permission denied & spoofed PDF rejected
      const noPermRes = await callCf(env, 'POST', '/api/media/upload?folder=materials&filename=x.pdf', {
        headers: { Authorization: `Bearer ${tNoPermToken}`, 'Content-Type': 'application/pdf' },
        body: VALID_PDF_BYTES,
      });
      assert.equal(noPermRes.status, 403);

      const spoofRes = await callCf(env, 'POST', '/api/media/upload?folder=materials&filename=spoof.pdf', {
        headers: { Authorization: `Bearer ${tOkToken}`, 'Content-Type': 'application/pdf' },
        body: FAKE_HTML_PDF_BYTES,
      });
      assert.equal(spoofRes.status, 400);

      // Valid PDF upload to R2
      const upRes = await callCf(env, 'POST', '/api/media/upload?folder=materials&filename=cf_notes.pdf', {
        headers: { Authorization: `Bearer ${tOkToken}`, 'Content-Type': 'application/pdf' },
        body: VALID_PDF_BYTES,
      });
      assert.equal(upRes.status, 201);
      const uploadedUrl = ((await upRes.json()) as any).url as string;
      const parsedKey = extractMediaKeyFromMaterialUrl(uploadedUrl);
      assert.ok(parsedKey && r2.store.has(parsedKey.key));

      // Orphan R2 PDF blocked for students
      const orphanRes = await callCf(env, 'GET', uploadedUrl, {
        headers: { Authorization: `Bearer ${stuToken}` },
      });
      assert.equal(orphanRes.status, 404);

      // Create published note referencing R2 PDF
      const createRes = await callCf(env, 'POST', '/api/materials', {
        headers: { Authorization: `Bearer ${tOkToken}` },
        jsonBody: {
          title: 'CF R2 Physics Notes',
          classLevel: 'Class 12',
          board: 'CBSE',
          subject: 'Physics',
          materialType: 'PDF Notes',
          fileUrl: uploadedUrl,
          thumbnailUrl: 'https://cdn.example.com/physics.jpg',
          mimeType: 'application/pdf',
          publishStatus: 'published',
          accessMode: 'free',
        },
      });
      assert.equal(createRes.status, 201);
      const matId = ((await createRes.json()) as any).material.materialId as string;

      // Protected download succeeds with security headers
      const dlRes = await callCf(env, 'GET', `/api/materials/${matId}/download`, {
        headers: { Authorization: `Bearer ${stuToken}` },
      });
      assert.equal(dlRes.status, 200);
      assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(dlRes.headers.get('cache-control') || '', /private/i);
      assert.ok(hasValidPdfHeader(new Uint8Array(await dlRes.arrayBuffer())));

      // Archive blocks stale R2 direct URL and download endpoint
      const archRes = await callCf(env, 'DELETE', `/api/materials/${matId}`, {
        headers: { Authorization: `Bearer ${tOkToken}` },
      });
      assert.equal(archRes.status, 200);
      assert.equal(
        (await callCf(env, 'GET', `/api/materials/${matId}/download`, { headers: { Authorization: `Bearer ${stuToken}` } }))
          .status,
        404
      );
      assert.equal(
        (await callCf(env, 'GET', uploadedUrl, { headers: { Authorization: `Bearer ${stuToken}` } })).status,
        404
      );

      // Restore & permanent delete (teacher denied 403, Super Admin succeeds and deletes R2 object)
      const restoreRes = await callCf(env, 'POST', `/api/materials/${matId}/restore`, {
        headers: { Authorization: `Bearer ${tOkToken}` },
      });
      assert.equal(restoreRes.status, 200);

      assert.equal(
        (await callCf(env, 'DELETE', `/api/materials/${matId}?permanent=true`, {
          headers: { Authorization: `Bearer ${tOkToken}` },
        })).status,
        403
      );

      const permDelRes = await callCf(env, 'DELETE', `/api/materials/${matId}?permanent=true`, {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      assert.equal(permDelRes.status, 200);
      assert.equal(r2.store.has(parsedKey.key), false);
      assert.ok(r2.deletedKeys.includes(parsedKey.key));

      const auditActions = (
        sqlite.prepare('SELECT action FROM audit_logs ORDER BY rowid ASC').all() as Array<{ action: string }>
      ).map((r) => r.action);
      assert.ok(auditActions.includes('STUDY_MATERIAL_CREATED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_ARCHIVED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_RESTORED'));
      assert.ok(auditActions.includes('STUDY_MATERIAL_DELETED'));
    } finally {
      sqlite.close();
    }
  });
});
