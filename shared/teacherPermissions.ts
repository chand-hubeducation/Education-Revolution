/**
 * Single source of truth for real, backend-enforced Teacher Admin permissions.
 * Pure TypeScript with zero Node.js or browser-specific imports so it runs safely
 * on Express, Cloudflare Workers, and the React frontend.
 */

export type AccountLifecycleStatus = 'active' | 'suspended' | 'deactivated' | 'archived';

export type TeacherLifecycleAction =
  | 'activate'
  | 'suspend'
  | 'reactivate'
  | 'deactivate'
  | 'archive';

export interface TeacherPermissionMeta {
  id: string;
  label: string;
  description: string;
  group: 'academics' | 'classroom' | 'content' | 'account';
  defaultEnabled: boolean;
}

export const TEACHER_PERMISSION_CATALOG: readonly TeacherPermissionMeta[] = [
  {
    id: 'view_assigned_students',
    label: 'View Branch Roster',
    description: 'View assigned students and teacher dashboard roster',
    group: 'academics',
    defaultEnabled: true,
  },
  {
    id: 'mark_attendance',
    label: 'Mark Attendance',
    description: 'View and mark student attendance and reports',
    group: 'academics',
    defaultEnabled: true,
  },
  {
    id: 'publish_announcements',
    label: 'Publish Notices',
    description: 'Create and update batch or branch announcements',
    group: 'classroom',
    defaultEnabled: true,
  },
  {
    id: 'manage_materials',
    label: 'Study Materials & Videos',
    description: 'Upload and edit study library materials and recorded lectures',
    group: 'content',
    defaultEnabled: true,
  },
  {
    id: 'manage_assignments',
    label: 'Assignments & Grading',
    description: 'Create homework assignments and grade student submissions',
    group: 'academics',
    defaultEnabled: true,
  },
  {
    id: 'manage_exams',
    label: 'CBT Exams & Grading',
    description: 'Create or update exams and grade student attempts',
    group: 'academics',
    defaultEnabled: true,
  },
  {
    id: 'host_live_class',
    label: 'Host Live Class',
    description: 'Schedule live classes and edit session whiteboards',
    group: 'classroom',
    defaultEnabled: true,
  },
  {
    id: 'generate_questions',
    label: 'AI Question Bank',
    description: 'Generate practice questions via the question bank tool',
    group: 'content',
    defaultEnabled: true,
  },
  {
    id: 'change_own_password',
    label: 'Change Own Password',
    description: 'Update their own account password securely',
    group: 'account',
    defaultEnabled: true,
  },
] as const;

export const ALLOWED_TEACHER_PERMISSION_IDS: readonly string[] = TEACHER_PERMISSION_CATALOG.map((p) => p.id);

export const ALLOWED_TEACHER_PERMISSION_SET = new Set<string>(ALLOWED_TEACHER_PERMISSION_IDS);

export const DEFAULT_TEACHER_PERMISSIONS: readonly string[] = TEACHER_PERMISSION_CATALOG.filter(
  (p) => p.defaultEnabled
).map((p) => p.id);

export function sanitizeTeacherPermissions(
  raw: unknown,
  options?: { fallbackToDefaults?: boolean }
): string[] {
  const cleaned = Array.isArray(raw)
    ? Array.from(
        new Set(
          raw
            .map((p) => String(p ?? '').trim())
            .filter((p) => p.length > 0 && p !== '*' && ALLOWED_TEACHER_PERMISSION_SET.has(p))
        )
      )
    : [];
  if (cleaned.length === 0 && options?.fallbackToDefaults) {
    return [...DEFAULT_TEACHER_PERMISSIONS];
  }
  return cleaned;
}

export function isBlockedAccountStatus(status: string | null | undefined): boolean {
  const normalized = String(status || '').trim().toLowerCase();
  return (
    normalized === 'suspended' ||
    normalized === 'deactivated' ||
    normalized === 'archived' ||
    normalized === 'inactive'
  );
}

export function getAccountStatusLabel(status: string | null | undefined): string {
  switch (String(status || '').trim().toLowerCase()) {
    case 'active':
      return 'Active';
    case 'suspended':
      return 'Suspended';
    case 'deactivated':
      return 'Deactivated';
    case 'archived':
      return 'Archived';
    default:
      return String(status || 'Unknown');
  }
}

export function resolveTeacherLifecycleAction(action: string | null | undefined): {
  nextStatus: AccountLifecycleStatus;
  revokeSessions: boolean;
  clearArchivedAt: boolean;
  setDeactivatedAt: boolean;
  setArchivedAt: boolean;
  auditAction: string;
} | null {
  switch (String(action || '').trim().toLowerCase()) {
    case 'activate':
      return {
        nextStatus: 'active',
        revokeSessions: false,
        clearArchivedAt: true,
        setDeactivatedAt: false,
        setArchivedAt: false,
        auditAction: 'TEACHER_ACTIVATED',
      };
    case 'reactivate':
      return {
        nextStatus: 'active',
        revokeSessions: false,
        clearArchivedAt: true,
        setDeactivatedAt: false,
        setArchivedAt: false,
        auditAction: 'TEACHER_REACTIVATED',
      };
    case 'suspend':
      return {
        nextStatus: 'suspended',
        revokeSessions: true,
        clearArchivedAt: false,
        setDeactivatedAt: false,
        setArchivedAt: false,
        auditAction: 'TEACHER_SUSPENDED',
      };
    case 'deactivate':
      return {
        nextStatus: 'deactivated',
        revokeSessions: true,
        clearArchivedAt: false,
        setDeactivatedAt: true,
        setArchivedAt: false,
        auditAction: 'TEACHER_DEACTIVATED',
      };
    case 'archive':
      return {
        nextStatus: 'archived',
        revokeSessions: true,
        clearArchivedAt: false,
        setDeactivatedAt: false,
        setArchivedAt: true,
        auditAction: 'TEACHER_ARCHIVED',
      };
    default:
      return null;
  }
}
