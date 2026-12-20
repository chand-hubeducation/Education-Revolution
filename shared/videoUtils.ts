/**
 * Shared pure-TypeScript video management helpers (zero Node.js or browser APIs).
 * Safe to import from Express, Cloudflare Workers, and React frontend.
 */

export type VideoSourceKind = 'direct' | 'youtube' | 'vimeo' | 'external' | 'none';

export interface ParsedVideoSource {
  kind: VideoSourceKind;
  src: string;
  embedUrl?: string;
  label: string;
}

export interface VideoAccessActor {
  uid: string;
  role: string;
  branchId: string;
  branchScope: string;
}

export interface VideoScopeTarget {
  branchId: string;
  teacherUid?: string | null;
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID_RE = /^\d{4,15}$/;
const DIRECT_VIDEO_EXT_RE = /\.(mp4|webm|mov|ogg)(\?.*)?$/i;

export function isSafeVideoUrl(raw: string | null | undefined): boolean {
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

export function extractYouTubeVideoId(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      return YOUTUBE_ID_RE.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (parsed.pathname === '/watch') {
        const id = parsed.searchParams.get('v') || '';
        return YOUTUBE_ID_RE.test(id) ? id : null;
      }
      const match = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/);
      if (match && YOUTUBE_ID_RE.test(match[1])) {
        return match[1];
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function extractVimeoVideoId(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'vimeo.com') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const id = parts[parts.length - 1] || '';
      return VIMEO_ID_RE.test(id) ? id : null;
    }
    if (host === 'player.vimeo.com') {
      const match = parsed.pathname.match(/^\/video\/(\d{4,15})(?:\/|$)/);
      return match ? match[1] : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseSafeVideoSource(raw: string | null | undefined): ParsedVideoSource {
  const val = String(raw || '').trim();
  if (!val || !isSafeVideoUrl(val)) {
    return { kind: 'none', src: '', label: 'Preview Only' };
  }
  if (val.startsWith('/api/media/') || val.startsWith('/uploads/') || DIRECT_VIDEO_EXT_RE.test(val)) {
    return { kind: 'direct', src: val, label: 'Uploaded Video' };
  }
  const ytId = extractYouTubeVideoId(val);
  if (ytId) {
    return {
      kind: 'youtube',
      src: val,
      embedUrl: `https://www.youtube-nocookie.com/embed/${ytId}?rel=0`,
      label: 'YouTube Embed',
    };
  }
  const vimeoId = extractVimeoVideoId(val);
  if (vimeoId) {
    return {
      kind: 'vimeo',
      src: val,
      embedUrl: `https://player.vimeo.com/video/${vimeoId}`,
      label: 'Vimeo Embed',
    };
  }
  return { kind: 'external', src: val, label: 'External Stream' };
}

export function canActorManageVideo(actor: VideoAccessActor, video: VideoScopeTarget): boolean {
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'admin' && actor.branchScope === 'all') return true;
  if (actor.role === 'admin' || actor.role === 'branch_manager') {
    return (
      actor.branchScope === 'all' ||
      video.branchId === actor.branchId ||
      (video.teacherUid !== null && video.teacherUid !== undefined && video.teacherUid === actor.uid)
    );
  }
  if (actor.role === 'teacher') {
    return (
      video.branchId === actor.branchId ||
      (video.teacherUid !== null && video.teacherUid !== undefined && video.teacherUid === actor.uid)
    );
  }
  return false;
}
