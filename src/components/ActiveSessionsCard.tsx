import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { fetchMySessionsApi, revokeMySessionApi } from '../services/apiService';
import { ActiveSessionItem } from '../types';

function deviceIcon(type: ActiveSessionItem['deviceType']): string {
  if (type === 'mobile') return 'smartphone';
  if (type === 'tablet') return 'tablet';
  return 'laptop_mac';
}

export const ActiveSessionsCard: React.FC = () => {
  const { signOut, logoutAllDevices, showToast } = useApp();
  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchMySessionsApi(false);
      setSessions(res.sessions || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load active devices.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleRevokeOne = async (session: ActiveSessionItem) => {
    setBusyId(session.sessionId);
    try {
      const res = await revokeMySessionApi(session.sessionId);
      if (res.isCurrent) {
        showToast('Signed out of this device.');
        await signOut();
        return;
      }
      showToast(`Signed out ${session.deviceLabel}.`);
      await loadSessions();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to revoke session.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeAll = async () => {
    setRevokingAll(true);
    try {
      await logoutAllDevices();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to sign out all devices.');
      setRevokingAll(false);
    }
  };

  return (
    <section
      id="active-device-sessions-card"
      className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-light-secondary">devices</span>
            <h3 className="font-title text-sm font-bold text-light-primary">Active Devices &amp; Sessions</h3>
          </div>
          <p className="text-xs text-light-on-surface-variant mt-0.5">
            Each device signs in independently. Revoke any device you no longer recognize.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSessions()}
            className="px-3 min-h-[36px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer inline-flex items-center gap-1"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            <span>{loading ? 'Loading...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            disabled={revokingAll}
            onClick={() => void handleRevokeAll()}
            className="px-3 min-h-[36px] rounded-lg bg-light-error text-light-on-error text-xs font-label font-semibold hover:opacity-90 cursor-pointer inline-flex items-center gap-1 disabled:opacity-60"
          >
            <span className="material-symbols-outlined text-base">devices_off</span>
            <span>{revokingAll ? 'Signing out...' : 'Logout All Devices'}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg bg-light-error-container text-light-on-error-container px-3.5 py-2.5 text-xs font-semibold">
          {errorMsg}
        </div>
      )}

      {sessions.length === 0 ? (
        <div className="rounded-lg border border-dashed border-light-outline-variant p-4 text-center text-xs text-light-on-surface-variant">
          {loading ? 'Checking active sessions...' : 'No active tracked device sessions found.'}
        </div>
      ) : (
        <div className="divide-y divide-light-outline-variant/40 border border-light-outline-variant/50 rounded-xl overflow-hidden bg-light-surface">
          {sessions.map((s) => (
            <div key={s.sessionId} className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-light-surface-container text-light-primary flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-lg">{deviceIcon(s.deviceType)}</span>
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-light-primary">{s.deviceLabel}</span>
                    {s.isCurrent && (
                      <span className="px-2 py-0.5 rounded bg-success-container text-on-success-container font-label text-[10px] font-bold uppercase">
                        This Device
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-light-on-surface-variant mt-0.5">
                    {s.ipAddressMasked ? `${s.ipAddressMasked} • ` : ''}
                    Last active {new Date(s.lastSeenAt).toLocaleString()} • Expires{' '}
                    {new Date(s.expiresAt).toLocaleDateString()}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === s.sessionId}
                onClick={() => void handleRevokeOne(s)}
                className="px-3 min-h-[34px] rounded-lg border border-light-error/40 text-light-error hover:bg-light-error-container/50 text-xs font-label font-semibold cursor-pointer disabled:opacity-60"
              >
                {busyId === s.sessionId ? 'Revoking...' : s.isCurrent ? 'Sign Out' : 'Revoke'}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
