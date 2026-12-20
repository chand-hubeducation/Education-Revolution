/**
 * Shared pure-TypeScript digital notes & PDF security helpers (zero Node.js or browser APIs).
 * Safe to import from Express, Cloudflare Workers, and React frontend.
 */

export const MAX_PDF_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_THUMBNAIL_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_MATERIAL_DATA_URL_LENGTH = 2_800_000;

export interface MaterialAccessActor {
  uid: string;
  role: string;
  branchId: string;
  branchScope: string;
}

export interface MaterialScopeTarget {
  branchId: string;
  teacherUid?: string | null;
}

export interface MaterialStorageStatus {
  backend: 'local_disk' | 'r2' | 'unconfigured';
  configured: boolean;
  maxPdfBytes: number;
  maxThumbnailBytes: number;
  message: string;
}

const PDF_MAGIC_PREFIX = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
const SAFE_DATA_URL_RE = /^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,[A-Za-z0-9+/=\s]+$/i;
const MEDIA_KEY_RE = /^\/api\/media\/(videos|materials|thumbnails)\/([a-zA-Z0-9._-]+)$/;

/**
 * Validates that binary content actually begins with a valid PDF file header ("%PDF-1.x" / "%PDF-2.x").
 */
export function hasValidPdfHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength < 8) return false;
  for (let i = 0; i < PDF_MAGIC_PREFIX.length; i += 1) {
    if (bytes[i] !== PDF_MAGIC_PREFIX[i]) return false;
  }
  const major = bytes[5];
  // ASCII '1' (0x31) or '2' (0x32), followed by '.' (0x2e) and ASCII digit '0'-'9'
  const isMajorOk = major === 0x31 || major === 0x32;
  const isDot = bytes[6] === 0x2e;
  const minor = bytes[7];
  const isMinorOk = minor >= 0x30 && minor <= 0x39;
  return isMajorOk && isDot && isMinorOk;
}

export function isSafeMaterialUrl(raw: string | null | undefined): boolean {
  const val = String(raw || '').trim();
  if (!val) return true;
  if (val.startsWith('/assets/') || val.startsWith('/uploads/') || val.startsWith('/api/media/')) {
    return !val.includes('..') && !val.includes('\\');
  }
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeThumbnailUrl(raw: string | null | undefined): boolean {
  return isSafeMaterialUrl(raw);
}

export function isSafeMaterialDataUrl(raw: string | null | undefined): boolean {
  const val = String(raw || '').trim();
  if (!val) return true;
  if (val.length > MAX_MATERIAL_DATA_URL_LENGTH) return false;
  return SAFE_DATA_URL_RE.test(val);
}

/**
 * Decodes the leading bytes of a base64 data URL (pure JS, no Buffer/Node dependency)
 * so PDF magic-byte verification works identically in Express and Cloudflare Workers.
 */
export function decodeBase64PrefixBytes(base64Payload: string, maxBytes = 16): Uint8Array {
  const clean = base64Payload.replace(/\s+/g, '');
  const charCount = Math.min(clean.length, Math.ceil(maxBytes / 3) * 4);
  const slice = clean.slice(0, charCount);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out: number[] = [];
  for (let i = 0; i < slice.length; i += 4) {
    const c1 = alphabet.indexOf(slice[i]);
    const c2 = alphabet.indexOf(slice[i + 1]);
    const c3 = slice[i + 2] === '=' || i + 2 >= slice.length ? -1 : alphabet.indexOf(slice[i + 2]);
    const c4 = slice[i + 3] === '=' || i + 3 >= slice.length ? -1 : alphabet.indexOf(slice[i + 3]);
    if (c1 < 0 || c2 < 0) break;
    out.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out.push(((c2 & 0x0f) << 4) | (c3 >> 2));
    if (c4 >= 0) out.push(((c3 & 0x03) << 6) | c4);
    if (out.length >= maxBytes) break;
  }
  return new Uint8Array(out.slice(0, maxBytes));
}

export function isValidPdfDataUrl(dataUrl: string): boolean {
  const match = dataUrl.trim().match(/^data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return false;
  return hasValidPdfHeader(decodeBase64PrefixBytes(match[1], 12));
}

export function extractMediaKeyFromMaterialUrl(
  rawUrl: string | null | undefined
): { folder: 'videos' | 'materials' | 'thumbnails'; filename: string; key: string } | null {
  const val = String(rawUrl || '').trim();
  const match = val.match(MEDIA_KEY_RE);
  if (!match) return null;
  const folder = match[1] as 'videos' | 'materials' | 'thumbnails';
  const filename = match[2];
  if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) return null;
  return { folder, filename, key: `${folder}/${filename}` };
}

export function sanitizeDownloadFilename(
  title: string,
  mimeType?: string | null,
  materialType?: string
): string {
  const slug =
    String(title || 'ERI_Study_Note')
      .replace(/[^\w\s-]+/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 64) || 'ERI_Study_Note';
  const lowerMime = String(mimeType || '').toLowerCase();
  if (lowerMime.includes('pdf') || materialType === 'PDF Notes' || materialType === 'Worksheet') {
    return `${slug}.pdf`;
  }
  if (lowerMime.includes('png')) return `${slug}.png`;
  if (lowerMime.includes('webp')) return `${slug}.webp`;
  if (lowerMime.includes('jpeg') || lowerMime.includes('jpg') || materialType === 'JPG Diagram') {
    return `${slug}.jpg`;
  }
  return `${slug}.pdf`;
}

export function formatFileSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function canActorManageMaterial(actor: MaterialAccessActor, material: MaterialScopeTarget): boolean {
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'admin' && actor.branchScope === 'all') return true;
  if (actor.role === 'admin' || actor.role === 'branch_manager') {
    return (
      actor.branchScope === 'all' ||
      material.branchId === actor.branchId ||
      (material.teacherUid !== null && material.teacherUid !== undefined && material.teacherUid === actor.uid)
    );
  }
  if (actor.role === 'teacher') {
    return (
      material.branchId === actor.branchId ||
      (material.teacherUid !== null && material.teacherUid !== undefined && material.teacherUid === actor.uid)
    );
  }
  return false;
}
