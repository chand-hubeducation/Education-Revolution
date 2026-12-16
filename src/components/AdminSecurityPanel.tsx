import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { fetchAdminLoginHistoryApi } from '../services/apiService';
import { isSuperAdminRole } from '../services/authService';
import { LoginHistoryItem } from '../types';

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
      return 'Logout All Devices';
    case 'password_reset':
      return 'Password Reset';
    case 'password_change':
      return 'Password Changed';
    default:
      return eventType.replace(/_/g, ' ');
  }
}

export const AdminSecurityPanel: React.FC = () => {
  const { currentUser, logoutAllDevices, showToast } = useApp();
  const isSuperAdmin = isSuperAdminRole(currentUser?.role);

  const [history, setHistory] = useState<LoginHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'true' | 'false'>('all');
  const [limit, setLimit] = useState<number>(25);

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

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  if (!isSuperAdmin) return null;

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
            disabled={loading}
            onClick={() => void loadHistory()}
            className="px-3 min-h-[38px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer inline-flex items-center gap-1"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            <span>{loading ? 'Loading...' : 'Refresh Log'}</span>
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
