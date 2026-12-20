import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  fetchAdminLoginHistoryApi,
  fetchAdminSessionsApi,
  revokeAdminSessionApi,
  revokeAllAdminSessionsApi,
} from '../services/apiService';
import { isSuperAdminRole } from '../services/authService';
import { ActiveSessionItem, LoginHistoryItem } from '../types';

function eventBadgeClass(success: boolean, eventType: string): string {
  if (!success) return 'bg-light-error-container text-light-on-error-container';
  if (eventType === 'emergency_recover' || eventType === 'logout_all') {
    return 'bg-warning-container text-on-warning-container';
  }
  return 'bg-success-container text-on-success-container';
}

function formatEventLabel(eventType: string): string {
  switch (eventType) {
    case 'login':
      return 'Login';
    case 'login_failed':
      return 'Failed Login';
    case 'emergency_recover':
      return 'Emergency Recovery';
    case 'firebase_exchange':
      return 'Google Session Sync';
    case 'logout_all':
    case 'SESSION_REVOKED_ALL':
      return 'Logout All Devices';
    case 'SESSION_LOGOUT':
      return 'Device Sign-Out';
    case 'SESSION_REVOKED':
      return 'Session Revoked';
    case 'SESSION_REVOKED_BY_ADMIN':
      return 'Admin Revoked Session';
    case 'password_reset':
      return 'Password Reset';
    case 'password_change':
      return 'Password Changed';
    default:
      return eventType.replace(/_/g, ' ');
  }
}

function sessionStatusBadge(status: ActiveSessionItem['status']): string {
  if (status === 'active') return 'bg-success-container text-on-success-container';
  if (status === 'revoked') return 'bg-light-error-container text-light-on-error-container';
  return 'bg-light-surface-container text-light-on-surface-variant';
}

function sessionDeviceIcon(type: ActiveSessionItem['deviceType']): string {
  if (type === 'mobile') return 'smartphone';
  if (type === 'tablet') return 'tablet';
  return 'laptop_mac';
}

export const AdminSecurityPanel: React.FC = () => {
  const { currentUser, signOut, logoutAllDevices, showToast } = useApp();
  const isSuperAdmin = isSuperAdminRole(currentUser?.role);

  const [history, setHistory] = useState<LoginHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'true' | 'false'>('all');
  const [limit, setLimit] = useState<number>(25);

  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionRoleFilter, setSessionRoleFilter] = useState<string>('all');
  const [includeRevokedSessions, setIncludeRevokedSessions] = useState(false);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);

  const [confirmLogoutAllOpen, setConfirmLogoutAllOpen] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!isSuperAdmin) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchAdminLoginHistoryApi({
        limit,
        role: roleFilter,
        success: statusFilter,
      });
      setHistory(res.history || []);
      setTotal(res.total || 0);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load login history.');
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, limit, roleFilter, statusFilter]);

  const loadSessions = useCallback(async () => {
    if (!isSuperAdmin) return;
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const res = await fetchAdminSessionsApi({
        role: sessionRoleFilter,
        includeRevoked: includeRevokedSessions,
        limit: 100,
      });
      setSessions(res.sessions || []);
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : 'Unable to load active sessions.');
    } finally {
      setSessionsLoading(false);
    }
  }, [isSuperAdmin, sessionRoleFilter, includeRevokedSessions]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  if (!isSuperAdmin) return null;

  const handleRevokeSession = async (session: ActiveSessionItem) => {
    setBusySessionId(session.sessionId);
    try {
      const res = await revokeAdminSessionApi(session.sessionId);
      if (res.isCurrent) {
        showToast('Current session revoked. Signed out.');
        await signOut();
        return;
      }
      showToast(`Revoked session on ${session.deviceLabel}.`);
      await Promise.all([loadSessions(), loadHistory()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to revoke session.');
    } finally {
      setBusySessionId(null);
    }
  };

  const handleRevokeUserAllSessions = async (uid: string, label: string) => {
    setBusySessionId(`all:${uid}`);
    try {
      const res = await revokeAllAdminSessionsApi(uid);
      if (res.isCurrentUser) {
        await signOut();
        return;
      }
      showToast(`Revoked all active sessions for ${label} (${res.revokedCount}).`);
      await Promise.all([loadSessions(), loadHistory()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to revoke user sessions.');
    } finally {
      setBusySessionId(null);
    }
  };

  const handleConfirmLogoutAll = async () => {
    setRevokingAll(true);
    try {
      await logoutAllDevices();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to revoke all sessions.');
      setRevokingAll(false);
      setConfirmLogoutAllOpen(false);
    }
  };

  return (
    <section
      id="super-admin-security-panel"
      className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="material-symbols-outlined text-light-secondary">security</span>
            <h2 className="font-title text-base font-bold text-light-primary">
              Super Admin Security Monitoring &amp; Session Control
            </h2>
            <span className="px-2 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-label text-[10px] font-bold uppercase">
              Super Admin Only
            </span>
          </div>
          <p className="text-xs text-light-on-surface-variant mt-0.5">
            Tracks sign-in attempts, Google session exchanges, emergency recoveries, and session revocations with masked identifiers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading || sessionsLoading}
            onClick={() => {
              void loadSessions();
              void loadHistory();
            }}
            className="px-3 min-h-[38px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer inline-flex items-center gap-1"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            <span>{loading || sessionsLoading ? 'Loading...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmLogoutAllOpen(true)}
            className="px-3.5 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-label text-xs font-semibold hover:opacity-90 cursor-pointer inline-flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-base">devices_off</span>
            <span>Logout All Devices</span>
          </button>
        </div>
      </div>

      {/* Active Device Sessions */}
      <div className="rounded-xl border border-light-outline-variant/50 bg-light-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-base text-light-secondary">devices</span>
            <h3 className="font-title text-sm font-bold text-light-primary">
              Active Device Sessions
            </h3>
            <span className="font-mono text-[11px] text-light-on-surface-variant">
              ({sessions.length})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="Filter active sessions by role"
              value={sessionRoleFilter}
              onChange={(e) => setSessionRoleFilter(e.target.value)}
              className="h-8 px-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest font-semibold text-light-primary"
            >
              <option value="all">All Roles</option>
              <option value="super_admin">Super Admin</option>
              <option value="admin">Delegated Admin</option>
              <option value="branch_manager">Branch Manager</option>
              <option value="teacher">Teacher</option>
            </select>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-light-on-surface-variant cursor-pointer">
              <input
                type="checkbox"
                checked={includeRevokedSessions}
                onChange={(e) => setIncludeRevokedSessions(e.target.checked)}
                className="rounded border-light-outline-variant"
              />
              <span>Show revoked &amp; expired</span>
            </label>
          </div>
        </div>

        {sessionsError && (
          <div className="rounded-lg bg-light-error-container text-light-on-error-container px-3 py-2 text-xs font-semibold">
            {sessionsError}
          </div>
        )}

        {sessions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-light-outline-variant p-4 text-center text-xs text-light-on-surface-variant">
            {sessionsLoading ? 'Loading active device sessions...' : 'No sessions matched the selected filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-72 overflow-y-auto border border-light-outline-variant/40 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-light-surface-container-low text-light-on-surface-variant border-b border-light-outline-variant/60">
                <tr>
                  <th className="py-2 px-3">Device</th>
                  <th className="py-2 px-3">Account</th>
                  <th className="py-2 px-3">Role</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Last Active / IP</th>
                  <th className="py-2 px-3">Expires</th>
                  <th className="py-2 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant/40 bg-light-surface-container-lowest">
                {sessions.map((s) => (
                  <tr key={s.sessionId}>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span className="material-symbols-outlined text-base text-light-primary">
                          {sessionDeviceIcon(s.deviceType)}
                        </span>
                        <div>
                          <div className="font-semibold text-light-primary flex items-center gap-1.5">
                            <span>{s.deviceLabel}</span>
                            {s.isCurrent && (
                              <span className="px-1.5 py-0.5 rounded bg-success-container text-on-success-container font-label text-[9px] font-bold uppercase">
                                This Device
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-light-on-surface-variant">
                            {s.authMethod.replace(/_/g, ' ')}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="font-semibold text-light-primary">{s.fullName || s.uid}</div>
                      <div className="font-mono text-[10px] text-light-on-surface-variant">
                        {s.emailMasked || s.uid}
                      </div>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded bg-light-surface-container font-label text-[10px] font-semibold uppercase text-light-primary">
                        {s.role.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded font-label text-[10px] font-bold uppercase ${sessionStatusBadge(
                          s.status
                        )}`}
                      >
                        {s.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-[11px] text-light-on-surface-variant whitespace-nowrap">
                      <div>{new Date(s.lastSeenAt).toLocaleString()}</div>
                      <div className="font-mono text-[10px]">{s.ipAddressMasked || 'Masked IP'}</div>
                    </td>
                    <td className="py-2 px-3 font-mono text-[10px] text-light-on-surface-variant whitespace-nowrap">
                      {new Date(s.expiresAt).toLocaleString()}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {s.status === 'active' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busySessionId === s.sessionId}
                            onClick={() => void handleRevokeSession(s)}
                            className="px-2.5 min-h-[28px] rounded-md border border-light-error/40 text-light-error hover:bg-light-error-container/50 text-[11px] font-label font-semibold cursor-pointer disabled:opacity-60"
                          >
                            {busySessionId === s.sessionId ? 'Revoking...' : 'Revoke'}
                          </button>
                          {!s.isCurrent && (
                            <button
                              type="button"
                              disabled={busySessionId === `all:${s.uid}`}
                              onClick={() => void handleRevokeUserAllSessions(s.uid, s.fullName || s.role)}
                              className="px-2 min-h-[28px] rounded-md border border-light-outline-variant text-light-on-surface-variant hover:text-light-error text-[10px] font-label font-semibold cursor-pointer disabled:opacity-60"
                              title="Revoke all sessions for this user"
                            >
                              Revoke All
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10px] text-light-on-surface-variant">
                          {s.revokeReason ? s.revokeReason.replace(/_/g, ' ') : s.status}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          aria-label="Filter login history by role"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-semibold text-light-primary"
        >
          <option value="all">All Roles</option>
          <option value="super_admin">Super Admin</option>
          <option value="admin">Delegated Admin</option>
          <option value="branch_manager">Branch Manager</option>
          <option value="teacher">Teacher</option>
          <option value="student">Student</option>
          <option value="international_student">International Student</option>
        </select>

        <select
          aria-label="Filter login history by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'true' | 'false')}
          className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-semibold text-light-primary"
        >
          <option value="all">All Outcomes</option>
          <option value="true">Successful Only</option>
          <option value="false">Failed Attempts Only</option>
        </select>

        <select
          aria-label="Login history row limit"
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono font-semibold text-light-primary"
        >
          <option value={25}>Latest 25</option>
          <option value={50}>Latest 50</option>
          <option value={100}>Latest 100</option>
        </select>

        <span className="ml-auto font-mono text-[11px] text-light-on-surface-variant">
          Showing {history.length} of {total} security events
        </span>
      </div>

      {errorMsg && (
        <div className="rounded-lg bg-light-error-container text-light-on-error-container px-3.5 py-2.5 text-xs font-semibold">
          {errorMsg}
        </div>
      )}

      {history.length === 0 ? (
        <div className="rounded-xl border border-dashed border-light-outline-variant p-6 text-center text-xs text-light-on-surface-variant">
          {loading ? 'Loading security audit history...' : 'No security events matched the selected filters.'}
        </div>
      ) : (
        <div className="overflow-x-auto max-h-80 overflow-y-auto border border-light-outline-variant/50 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-light-surface-container-low text-light-on-surface-variant border-b border-light-outline-variant/60">
              <tr>
                <th className="py-2.5 px-3">Timestamp</th>
                <th className="py-2.5 px-3">Event</th>
                <th className="py-2.5 px-3">Role</th>
                <th className="py-2.5 px-3">Account (Masked)</th>
                <th className="py-2.5 px-3">Method</th>
                <th className="py-2.5 px-3">Outcome</th>
                <th className="py-2.5 px-3">Details / IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant/40 bg-light-surface">
              {history.map((item) => (
                <tr key={item.eventId}>
                  <td className="py-2 px-3 font-mono text-[11px] text-light-on-surface-variant whitespace-nowrap">
                    {new Date(item.createdAt).toLocaleString()}
                  </td>
                  <td className="py-2 px-3 font-semibold text-light-primary whitespace-nowrap">
                    {formatEventLabel(item.eventType)}
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded bg-light-surface-container font-label text-[10px] font-semibold uppercase text-light-primary">
                      {(item.role || 'unknown').replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-light-primary whitespace-nowrap">
                    {item.identifierMasked || item.uid || '—'}
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-light-on-surface-variant whitespace-nowrap">
                    {item.method || '—'}
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    <span
                      className={`px-2 py-0.5 rounded-full font-label text-[10px] font-bold uppercase ${eventBadgeClass(
                        item.success,
                        item.eventType
                      )}`}
                    >
                      {item.success ? 'Success' : 'Failed'}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-[11px] text-light-on-surface-variant max-w-xs truncate">
                    {[item.details, item.ipAddress].filter(Boolean).join(' • ') || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* In-App Confirmation Modal for Logout All Devices */}
      {confirmLogoutAllOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-all-modal-title"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl border border-light-outline-variant/60">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-light-error-container text-light-on-error-container flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined">devices_off</span>
              </div>
              <div>
                <h3 id="logout-all-modal-title" className="font-display text-base text-light-primary">
                  Logout All Devices &amp; Revoke Active Sessions?
                </h3>
                <p className="text-xs text-light-on-surface-variant mt-1 leading-relaxed">
                  This immediately increments your server <code className="font-mono">token_version</code>, invalidating
                  all signed session cookies and Bearer tokens across every browser and device — including this session.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={revokingAll}
                onClick={() => setConfirmLogoutAllOpen(false)}
                className="px-4 min-h-[40px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={revokingAll}
                onClick={() => void handleConfirmLogoutAll()}
                className="px-4 min-h-[40px] rounded-lg bg-light-error text-light-on-error text-xs font-label font-semibold cursor-pointer disabled:opacity-60"
              >
                {revokingAll ? 'Revoking Sessions...' : 'Revoke All Sessions'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
