import React, { useEffect, useState } from 'react';
import {
  ActiveSessionItem,
  LoginHistoryItem,
  TeacherAccountSummary,
  TeacherActivitySummary,
  TeacherLifecycleAction,
} from '../types';
import {
  fetchAdminTeacherDetail,
  fetchAdminTeacherLoginHistory,
  fetchAdminTeacherSessions,
  revokeAdminTeacherSession,
  revokeAllAdminTeacherSessions,
} from '../services/apiService';

interface LifecycleConfirmModalProps {
  teacher: TeacherAccountSummary;
  action: TeacherLifecycleAction;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

const ACTION_COPY: Record<
  TeacherLifecycleAction,
  { title: string; description: string; buttonLabel: string; toneClass: string }
> = {
  activate: {
    title: 'Activate Teacher Account',
    description: 'Marks this faculty account as active and eligible to sign in.',
    buttonLabel: 'Confirm Activate',
    toneClass: 'bg-success text-on-success',
  },
  reactivate: {
    title: 'Reactivate Teacher Account',
    description: 'Restores active login access for this teacher while keeping all historical records intact.',
    buttonLabel: 'Confirm Reactivate',
    toneClass: 'bg-success text-on-success',
  },
  suspend: {
    title: 'Suspend Teacher Account',
    description:
      'Immediately signs out all active devices and blocks login until reactivated. Historical attendance, fees, assignments, and audit records are preserved.',
    buttonLabel: 'Confirm Suspend',
    toneClass: 'bg-light-error text-light-on-error',
  },
  deactivate: {
    title: 'Deactivate Teacher Account',
    description:
      'Deactivates access and immediately revokes all active sessions. No historical records are deleted, and Super Admin can reactivate later if needed.',
    buttonLabel: 'Confirm Deactivate',
    toneClass: 'bg-light-error text-light-on-error',
  },
  archive: {
    title: 'Archive Teacher Account',
    description:
      'Soft-archives this faculty account and revokes all active sessions. All linked students, attendance, assignments, materials, exams, audit logs, and login history remain preserved permanently.',
    buttonLabel: 'Confirm Archive',
    toneClass: 'bg-light-error text-light-on-error',
  },
};

export const TeacherLifecycleConfirmModal: React.FC<LifecycleConfirmModalProps> = ({
  teacher,
  action,
  busy,
  onCancel,
  onConfirm,
}) => {
  const [reason, setReason] = useState('');
  const copy = ACTION_COPY[action];

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4 shadow-xl text-xs">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-display text-base text-light-primary">{copy.title}</h3>
            <p className="text-[11px] font-semibold text-light-on-surface mt-0.5">
              {teacher.displayName} ({teacher.branchId})
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
            aria-label="Close confirmation dialog"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <p className="text-light-on-surface-variant leading-relaxed">{copy.description}</p>

        <div>
          <label className="block font-label font-semibold text-light-primary mb-1">
            Audit Note / Reason (optional)
          </label>
          <textarea
            rows={2}
            maxLength={240}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Semester break, staff transfer, or policy review"
            className="w-full p-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onConfirm(reason.trim())}
            className={`px-4 min-h-[38px] rounded-lg font-semibold cursor-pointer disabled:opacity-60 ${copy.toneClass}`}
          >
            {busy ? 'Applying...' : copy.buttonLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

interface TeacherResetConfirmModalProps {
  teacher: TeacherAccountSummary;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

export const TeacherResetPasswordModal: React.FC<TeacherResetConfirmModalProps> = ({
  teacher,
  busy,
  onCancel,
  onConfirm,
}) => {
  const [reason, setReason] = useState('Teacher requested password reset verification');

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4 shadow-xl text-xs">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-display text-base text-light-primary">Issue Secure Password Reset Link</h3>
            <p className="text-[11px] font-semibold text-light-on-surface mt-0.5">
              {teacher.displayName} • {teacher.email || teacher.phoneNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
            aria-label="Close password reset dialog"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <p className="text-light-on-surface-variant leading-relaxed">
          Generates a single-use reset link valid for 30 minutes. You never see or choose the teacher&apos;s password, and
          all active sessions for this teacher will be signed out as soon as they save their new password.
        </p>

        <div>
          <label className="block font-label font-semibold text-light-primary mb-1">Verification Note</label>
          <input
            type="text"
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onConfirm(reason.trim())}
            className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold hover:bg-light-secondary cursor-pointer disabled:opacity-60"
          >
            {busy ? 'Issuing Link...' : 'Issue 30-Min Reset Link'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface TeacherSessionsModalProps {
  teacher: TeacherAccountSummary;
  onClose: () => void;
  onChanged: () => void;
  showToast: (msg: string) => void;
}

export const TeacherSessionsModal: React.FC<TeacherSessionsModalProps> = ({
  teacher,
  onClose,
  onChanged,
  showToast,
}) => {
  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadSessions = async () => {
    setLoading(true);
    try {
      const res = await fetchAdminTeacherSessions(teacher.uid, true);
      setSessions(res.sessions);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load teacher sessions.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSessions();
  }, [teacher.uid]);

  const activeCount = sessions.filter((s) => s.status === 'active').length;

  const handleRevokeOne = async (sessionId: string) => {
    setBusyId(sessionId);
    try {
      await revokeAdminTeacherSession(teacher.uid, sessionId);
      showToast('Teacher session revoked.');
      await loadSessions();
      onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to revoke session.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeAll = async () => {
    setBusyId('all');
    try {
      const res = await revokeAllAdminTeacherSessions(teacher.uid);
      showToast(`Signed out ${res.revokedCount} active session(s) for ${teacher.displayName}.`);
      await loadSessions();
      onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to revoke sessions.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4 shadow-xl text-xs">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-display text-base text-light-primary">
              Device Sessions — {teacher.displayName}
            </h3>
            <p className="text-[11px] text-light-on-surface-variant">
              {activeCount} active session(s) • {sessions.length} total recorded
            </p>
          </div>
          <div className="flex items-center gap-2">
            {activeCount > 0 && (
              <button
                type="button"
                disabled={busyId === 'all'}
                onClick={() => void handleRevokeAll()}
                className="px-3 min-h-[34px] rounded-lg border border-light-error/50 text-light-error font-semibold hover:bg-light-error-container/25 cursor-pointer disabled:opacity-60"
              >
                {busyId === 'all' ? 'Signing Out...' : 'Revoke All Active'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              aria-label="Close sessions dialog"
            >
              <span className="material-symbols-outlined">close</span>
            </button>
          </div>
        </div>

        {loading ? (
          <p className="py-6 text-center text-light-on-surface-variant">Loading sessions...</p>
        ) : sessions.length === 0 ? (
          <p className="py-6 text-center text-light-on-surface-variant">
            No sessions recorded for this teacher yet.
          </p>
        ) : (
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {sessions.map((s) => (
              <div
                key={s.sessionId}
                className="rounded-xl border border-light-outline-variant/60 bg-light-surface p-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-bold text-light-primary">{s.deviceLabel}</p>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                        s.status === 'active'
                          ? 'bg-success-container text-on-success-container'
                          : s.status === 'revoked'
                          ? 'bg-light-error-container text-light-on-error-container'
                          : 'bg-light-surface-container text-light-outline'
                      }`}
                    >
                      {s.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-light-on-surface-variant">
                    {s.ipAddressMasked || 'IP hidden'} • Method: {s.authMethod} • Last active:{' '}
                    {new Date(s.lastSeenAt).toLocaleString()}
                  </p>
                  {s.revokedAt && (
                    <p className="text-[10px] text-light-error">
                      Revoked {new Date(s.revokedAt).toLocaleString()}
                      {s.revokeReason ? ` (${s.revokeReason})` : ''}
                    </p>
                  )}
                </div>

                {s.status === 'active' && (
                  <button
                    type="button"
                    disabled={busyId === s.sessionId}
                    onClick={() => void handleRevokeOne(s.sessionId)}
                    className="px-3 min-h-[32px] rounded-lg border border-light-error/40 text-light-error text-[11px] font-semibold hover:bg-light-error-container/25 cursor-pointer disabled:opacity-60"
                  >
                    {busyId === s.sessionId ? 'Revoking...' : 'Revoke'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

interface TeacherHistoryModalProps {
  teacher: TeacherAccountSummary;
  onClose: () => void;
  showToast: (msg: string) => void;
}

export const TeacherHistoryModal: React.FC<TeacherHistoryModalProps> = ({
  teacher,
  onClose,
  showToast,
}) => {
  const [history, setHistory] = useState<LoginHistoryItem[]>([]);
  const [activity, setActivity] = useState<TeacherActivitySummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const [histRes, detailRes] = await Promise.all([
          fetchAdminTeacherLoginHistory(teacher.uid, 60),
          fetchAdminTeacherDetail(teacher.uid),
        ]);
        if (!active) return;
        setHistory(histRes.history);
        setActivity(detailRes.activity);
      } catch (err) {
        if (active) {
          showToast(err instanceof Error ? err.message : 'Unable to load teacher history.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [teacher.uid]);

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4 shadow-xl text-xs">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-display text-base text-light-primary">
              Login History &amp; Preserved Records — {teacher.displayName}
            </h3>
            <p className="text-[11px] text-light-on-surface-variant">
              Status: <strong className="capitalize">{teacher.accountStatus}</strong>
              {teacher.archivedAt ? ` • Archived ${new Date(teacher.archivedAt).toLocaleString()}` : ''}
              {teacher.deactivatedAt ? ` • Deactivated ${new Date(teacher.deactivatedAt).toLocaleString()}` : ''}
            </p>
            {teacher.statusReason && (
              <p className="text-[11px] text-light-on-surface-variant mt-0.5">
                Last reason: {teacher.statusReason}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
            aria-label="Close history dialog"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        {activity && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { label: 'Assigned Students', value: activity.assignedStudents },
              { label: 'Attendance Marked', value: activity.attendanceMarked },
              { label: 'Assignments', value: activity.assignmentsCreated },
              { label: 'Materials / Videos', value: activity.materialsUploaded + activity.videosUploaded },
              { label: 'Exams Created', value: activity.examsCreated },
              { label: 'Live Classes', value: activity.liveClassesHosted },
              { label: 'Announcements', value: activity.announcementsPublished },
              { label: 'Active Sessions', value: activity.activeSessions },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-lg border border-light-outline-variant/50 bg-light-surface p-2 text-center"
              >
                <p className="font-mono text-sm font-bold text-light-primary">{stat.value}</p>
                <p className="text-[10px] text-light-on-surface-variant">{stat.label}</p>
              </div>
            ))}
          </div>
        )}

        {loading ? (
          <p className="py-6 text-center text-light-on-surface-variant">Loading login history...</p>
        ) : history.length === 0 ? (
          <p className="py-6 text-center text-light-on-surface-variant">
            No login or lifecycle events recorded for this teacher yet.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
            {history.map((item) => (
              <div
                key={item.eventId}
                className="rounded-lg border border-light-outline-variant/50 bg-light-surface p-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-light-primary">
                    {item.eventType.replace(/_/g, ' ')}{' '}
                    <span
                      className={`ml-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        item.success
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-light-error-container text-light-on-error-container'
                      }`}
                    >
                      {item.success ? 'Success' : 'Blocked'}
                    </span>
                  </p>
                  <p className="text-[11px] text-light-on-surface-variant truncate">
                    {item.method} • {item.ipAddress || 'IP hidden'}
                    {item.details ? ` • ${item.details}` : ''}
                  </p>
                </div>
                <span className="font-mono text-[10px] text-light-outline shrink-0">
                  {new Date(item.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
