import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  fetchAdminIntegrationHealth,
  probeAdminIntegrationHealth,
  sendAdminTestEmail,
} from '../services/apiService';
import { IntegrationHealthReport, IntegrationHealthServiceCheck } from '../types';
import { isSuperAdminRole } from '../services/authService';

function badgeClass(status: IntegrationHealthServiceCheck['operational']): string {
  if (status === 'operational') return 'bg-success-container text-on-success-container';
  if (status === 'degraded') return 'bg-light-error-container text-light-on-error-container';
  if (status === 'disabled') return 'bg-light-surface-container text-light-on-surface-variant';
  return 'bg-warning-container text-on-warning-container';
}

function statusLabel(status: IntegrationHealthServiceCheck['operational']): string {
  if (status === 'operational') return 'Operational';
  if (status === 'degraded') return 'Degraded';
  if (status === 'disabled') return 'Disabled (Optional)';
  return 'Not Configured';
}

export const AdminIntegrationHealth: React.FC = () => {
  const { currentUser, showToast } = useApp();
  const [report, setReport] = useState<IntegrationHealthReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isSuperAdminRole(currentUser?.role)) return;
    let active = true;
    setLoading(true);
    fetchAdminIntegrationHealth(false)
      .then((res) => {
        if (active) {
          setReport(res);
          setErrorMsg(null);
        }
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load integration health.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentUser?.uid, currentUser?.role]);

  if (!isSuperAdminRole(currentUser?.role)) return null;

  const handleRunLiveProbe = async () => {
    setProbing(true);
    setErrorMsg(null);
    try {
      const res = await probeAdminIntegrationHealth();
      setReport(res);
      showToast(`Live provider check complete: overall status ${res.overall.toUpperCase()}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Live provider probe failed.';
      setErrorMsg(msg);
      showToast(msg);
    } finally {
      setProbing(false);
    }
  };

  const handleSendTestEmail = async () => {
    setEmailBusy(true);
    try {
      const res = await sendAdminTestEmail();
      showToast(
        res.sent && res.messageId
          ? `Resend test email delivered (ID: ${res.messageId}).`
          : res.error || 'Resend rejected test email.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Resend test email unavailable.');
    } finally {
      setEmailBusy(false);
    }
  };

  return (
    <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-title text-base font-bold text-light-primary">
              Admin Integration Health &amp; Provider Diagnostics
            </h2>
            {report && (
              <span
                className={`px-2.5 py-0.5 rounded-full font-label text-[11px] font-bold uppercase ${
                  report.overall === 'healthy'
                    ? 'bg-success-container text-on-success-container'
                    : 'bg-light-error-container text-light-on-error-container'
                }`}
              >
                {report.overall}
              </span>
            )}
            {report && (
              <span className="px-2 py-0.5 rounded-full bg-light-surface-container font-mono text-[10px] text-light-on-surface-variant">
                Runtime: {report.runtime === 'cloudflare-pages-functions' ? 'Cloudflare Pages Functions' : 'Express Dev API'}
              </span>
            )}
          </div>
          <p className="text-xs text-light-on-surface-variant mt-0.5">
            Verifies configuration &amp; live provider connectivity using server context.env / secrets without exposing keys.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={emailBusy}
            onClick={() => void handleSendTestEmail()}
            className="px-3 min-h-[38px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container disabled:opacity-60 cursor-pointer"
          >
            {emailBusy ? 'Sending Resend Test...' : 'Send Resend Test Email'}
          </button>
          <button
            type="button"
            disabled={probing}
            onClick={() => void handleRunLiveProbe()}
            className="px-3.5 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
          >
            {probing ? 'Probing Providers...' : 'Run Live Provider Probe'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg bg-light-error-container text-light-on-error-container px-3.5 py-2.5 text-xs font-semibold">
          {errorMsg}
        </div>
      )}

      {loading && !report ? (
        <p className="text-xs text-light-on-surface-variant">Checking backend integration status...</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {(report?.services || []).map((svc) => (
            <div
              key={svc.id}
              className="rounded-lg border border-light-outline-variant/60 bg-light-surface p-3.5 flex flex-col justify-between gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-title text-xs font-bold text-light-primary">{svc.name}</p>
                  <p className="text-[11px] text-light-on-surface-variant mt-0.5">{svc.summary}</p>
                </div>
                <span className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold shrink-0 ${badgeClass(svc.operational)}`}>
                  {statusLabel(svc.operational)}
                </span>
              </div>
              {(svc.detail || typeof svc.latencyMs === 'number') && (
                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-light-outline-variant/40 text-[10px] text-light-on-surface-variant">
                  <span className="truncate">{svc.detail || 'Ready'}</span>
                  {typeof svc.latencyMs === 'number' && (
                    <span className="font-mono shrink-0">{svc.latencyMs}ms</span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
