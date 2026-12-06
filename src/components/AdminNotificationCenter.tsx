import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  approveAdminAdmission,
  convertEnquiryToAdmitted,
  markAdminNotificationRead,
  rejectAdminAdmission,
} from '../services/apiService';
import { AdminNotificationItem, BranchId } from '../types';

type NotifFilter = 'all' | 'unread' | 'new_enquiry' | 'registrations' | 'password_resets';

function branchLabel(b: BranchId): string {
  if (b === 'allalpatti') return 'Allalpatti';
  if (b === 'online-global') return 'Online Global';
  return 'Sobhan HQ';
}

function admissionBadgeClass(status: string): string {
  switch (status) {
    case 'Admitted':
      return 'bg-success-container text-on-success-container';
    case 'Rejected':
    case 'Inactive':
      return 'bg-light-error-container text-light-on-error-container';
    case 'Pending Approval':
    case 'Registration Completed':
      return 'bg-light-primary-container text-light-on-primary-container';
    case 'OTP Verified':
      return 'bg-light-secondary-container text-light-on-secondary-container';
    default:
      return 'bg-warning-container text-on-warning-container';
  }
}

export const AdminNotificationCenter: React.FC = () => {
  const {
    adminNotifications,
    adminNotificationCounts,
    refreshAdminInbox,
    navigate,
    showToast,
  } = useApp();

  const [filter, setFilter] = useState<NotifFilter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminNotificationItem | null>(null);
  const [rejectReason, setRejectReason] = useState('Seat/document verification incomplete.');

  const filtered = adminNotifications.filter((n) => {
    if (filter === 'unread') return !n.read;
    if (filter === 'new_enquiry') return n.type === 'new_enquiry';
    if (filter === 'registrations') {
      return n.type === 'indian_registration' || n.type === 'international_registration';
    }
    if (filter === 'password_resets') {
      return n.type === 'password_reset_request' || n.type === 'teacher_onboarded';
    }
    return true;
  });

  const handleToggleRead = async (n: AdminNotificationItem) => {
    setBusyId(n.notification_id);
    try {
      await markAdminNotificationRead(n.notification_id, !n.read);
      await refreshAdminInbox();
      showToast(n.read ? 'Notification marked unread.' : 'Notification marked read.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update notification state.');
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveOrConvert = async (n: AdminNotificationItem) => {
    if (!n.application_id) {
      showToast('This verification alert has no linked admission application yet.');
      return;
    }
    setBusyId(n.notification_id);
    try {
      if (n.type === 'new_enquiry') {
        const res = await convertEnquiryToAdmitted(n.application_id, { branchId: n.branch_id });
        showToast(`Converted enquiry for ${n.student_name} → Admitted (${res.studentId}).`);
      } else {
        const res = await approveAdminAdmission(n.application_id, { branchId: n.branch_id });
        showToast(`Approved admission for ${n.student_name} (${res.studentId}).`);
      }
      await refreshAdminInbox();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Admission action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget?.application_id) return;
    setBusyId(rejectTarget.notification_id);
    try {
      await rejectAdminAdmission(rejectTarget.application_id, rejectReason.trim() || 'Rejected by administrator');
      showToast(`Application for ${rejectTarget.student_name} marked Rejected.`);
      setRejectTarget(null);
      await refreshAdminInbox();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reject application.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      id="admin-notification-center"
      className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="material-symbols-outlined text-light-secondary">notifications_active</span>
            <h2 className="font-title text-base font-bold text-light-primary">Admin Notification Center</h2>
            {adminNotificationCounts.unreadCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-light-error text-light-on-error font-mono text-[11px] font-bold">
                {adminNotificationCounts.unreadCount} Unread
              </span>
            )}
          </div>
          <p className="text-xs text-light-on-surface-variant mt-0.5">
            Real-time admissions inbox for enquiries, Indian &amp; International registrations, and password recovery
            verification alerts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshAdminInbox()}
            className="px-3 min-h-[40px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer inline-flex items-center gap-1"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('admin-students')}
            className="px-3.5 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary text-xs font-label font-semibold hover:bg-light-secondary cursor-pointer"
          >
            Manage Admissions →
          </button>
        </div>
      </div>

      {/* Live Count Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 p-3">
          <p className="font-label text-[11px] text-light-on-surface-variant">New Enquiries</p>
          <p className="font-display text-xl text-light-primary tabular-nums">
            {adminNotificationCounts.newEnquiriesCount}
          </p>
        </div>
        <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 p-3">
          <p className="font-label text-[11px] text-light-on-surface-variant">New Registrations</p>
          <p className="font-display text-xl text-light-primary tabular-nums">
            {adminNotificationCounts.newRegistrationsCount}
          </p>
        </div>
        <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 p-3">
          <p className="font-label text-[11px] text-light-on-surface-variant">Unread Alerts</p>
          <p className="font-display text-xl text-light-error tabular-nums">
            {adminNotificationCounts.unreadCount}
          </p>
        </div>
        <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 p-3">
          <p className="font-label text-[11px] text-light-on-surface-variant">Pending Approvals</p>
          <p className="font-display text-xl text-light-secondary tabular-nums">
            {adminNotificationCounts.pendingApprovalsCount}
          </p>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { id: 'all', label: `All (${adminNotifications.length})` },
            { id: 'unread', label: `Unread (${adminNotificationCounts.unreadCount})` },
            { id: 'new_enquiry', label: 'Enquiries' },
            { id: 'registrations', label: 'Student Registrations' },
            { id: 'password_resets', label: 'Password Recovery' },
          ] as { id: NotifFilter; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            className={`px-3 min-h-[36px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
              filter === tab.id
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container text-light-on-surface-variant hover:text-light-primary'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Notification Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-light-outline-variant p-6 text-center text-xs text-light-on-surface-variant">
          No notifications match this filter yet. New website enquiries, student registrations, and password recovery
          requests will appear here immediately.
        </div>
      ) : (
        <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
          {filtered.map((n) => {
            const digits = (n.phone_number || '').replace(/[^\d]/g, '');
            const waText = encodeURIComponent(
              `Hello ${n.student_name}, greetings from Education Revolution Institute (${branchLabel(
                n.branch_id
              )}). Regarding your ${n.registration_type} for ${n.selected_course}.`
            );
            const canAct = Boolean(
              n.application_id &&
                n.admission_status !== 'Admitted' &&
                n.admission_status !== 'Rejected' &&
                n.admission_status !== 'Inactive'
            );

            return (
              <article
                key={n.notification_id}
                className={`rounded-xl border p-4 transition-colors space-y-3 ${
                  n.read
                    ? 'bg-light-surface border-light-outline-variant/60'
                    : 'bg-light-primary-container/25 border-light-secondary/60 shadow-xs'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {!n.read && <span className="w-2 h-2 rounded-full bg-light-error shrink-0" />}
                      <h3 className="font-title text-sm font-bold text-light-primary truncate">{n.student_name}</h3>
                      <span className="px-2 py-0.5 rounded bg-light-surface-container font-label text-[10px] font-semibold text-light-primary">
                        {n.registration_type}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-light-secondary-container text-light-on-secondary-container font-mono text-[10px] font-semibold">
                        {branchLabel(n.branch_id)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-light-on-surface-variant">
                      {n.phone_number && (
                        <span className="font-mono text-light-primary font-medium">{n.phone_number}</span>
                      )}
                      {n.email && <span className="break-all">{n.email}</span>}
                      <span className="font-semibold text-light-secondary">{n.selected_course}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <span className="px-2 py-0.5 rounded-full bg-light-surface-container text-light-on-surface-variant font-label text-[10px] font-semibold">
                      {n.verification_status}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${admissionBadgeClass(
                        n.admission_status
                      )}`}
                    >
                      {n.admission_status}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant/40 text-xs">
                  <span className="font-mono text-[10px] text-light-outline">
                    {new Date(n.created_at).toLocaleString()}
                    {n.student_id ? ` • ID: ${n.student_id}` : ''}
                    {n.email_alert_status === 'not_configured' ? ' • Email Alert: Unconfigured' : ''}
                  </span>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {n.phone_number && (
                      <a
                        href={`tel:${n.phone_number}`}
                        className="px-2.5 min-h-[36px] inline-flex items-center gap-1 rounded-md border border-light-outline-variant bg-light-surface-container-lowest font-label text-[11px] font-semibold text-light-primary hover:bg-light-surface-container"
                      >
                        <span className="material-symbols-outlined text-sm">call</span>
                        <span>Call</span>
                      </a>
                    )}
                    {digits.length >= 7 && (
                      <a
                        href={`https://wa.me/${digits}?text=${waText}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 min-h-[36px] inline-flex items-center gap-1 rounded-md bg-success-container text-on-success-container font-label text-[11px] font-semibold hover:opacity-90"
                      >
                        <span className="material-symbols-outlined text-sm">chat</span>
                        <span>WhatsApp</span>
                      </a>
                    )}
                    <button
                      type="button"
                      disabled={busyId === n.notification_id}
                      onClick={() => void handleToggleRead(n)}
                      className="px-2.5 min-h-[36px] rounded-md border border-light-outline-variant font-label text-[11px] font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer disabled:opacity-60"
                    >
                      {n.read ? 'Mark Unread' : 'Mark Read'}
                    </button>
                    {canAct && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === n.notification_id}
                          onClick={() => void handleApproveOrConvert(n)}
                          className="px-3 min-h-[36px] rounded-md bg-light-primary text-light-on-primary font-label text-[11px] font-semibold hover:bg-light-secondary cursor-pointer disabled:opacity-60"
                        >
                          {n.type === 'new_enquiry' ? 'Convert → Admitted' : 'Approve'}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === n.notification_id}
                          onClick={() => {
                            setRejectTarget(n);
                            setRejectReason('Seat/document verification incomplete.');
                          }}
                          className="px-2.5 min-h-[36px] rounded-md border border-light-error/50 text-light-error font-label text-[11px] font-semibold hover:bg-light-error-container/40 cursor-pointer disabled:opacity-60"
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl">
            <h3 className="font-display text-base text-light-primary">
              Reject Admission Application — {rejectTarget.student_name}
            </h3>
            <div>
              <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                Reason (Recorded in Audit Log)
              </label>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full p-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="px-4 min-h-[40px] rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === rejectTarget.notification_id}
                onClick={() => void handleConfirmReject()}
                className="px-4 min-h-[40px] rounded-lg bg-light-error text-light-on-error text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
