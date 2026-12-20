import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  approveAdminPasswordReset,
  createAdminStaffApi,
  createAdminTeacher,
  fetchAdminPasswordResets,
  fetchAdminStaffApi,
  fetchAdminTeachers,
  issueAdminTeacherPasswordReset,
  rejectAdminPasswordReset,
  transitionAdminTeacherStatus,
  updateAdminStaffApi,
  updateAdminTeacher,
} from '../services/apiService';
import {
  BranchId,
  PasswordResetRequestItem,
  TeacherAccountSummary,
  TeacherLifecycleAction,
} from '../types';
import { isAdminOrManagerRole, isAnyAdminRole, isSuperAdminRole } from '../services/authService';
import {
  getAccountStatusLabel,
  TEACHER_PERMISSION_CATALOG,
} from '../../shared/teacherPermissions';
import {
  TeacherHistoryModal,
  TeacherLifecycleConfirmModal,
  TeacherResetPasswordModal,
  TeacherSessionsModal,
} from './TeacherLifecycleModals';

const TEACHER_PERMISSION_OPTIONS = TEACHER_PERMISSION_CATALOG;

function accountStatusBadge(status: TeacherAccountSummary['accountStatus']): string {
  switch (status) {
    case 'active':
      return 'bg-success-container text-on-success-container';
    case 'suspended':
      return 'bg-warning-container text-on-warning-container';
    case 'deactivated':
    case 'archived':
      return 'bg-light-error-container text-light-on-error-container';
    default:
      return 'bg-light-surface-container text-light-outline';
  }
}

function resetStatusBadge(status: PasswordResetRequestItem['status']): string {
  switch (status) {
    case 'completed':
      return 'bg-success-container text-on-success-container';
    case 'token_issued':
      return 'bg-light-secondary-container text-light-on-secondary-container';
    case 'rejected':
    case 'expired':
      return 'bg-light-error-container text-light-on-error-container';
    default:
      return 'bg-warning-container text-on-warning-container';
  }
}

export const AdminPasswordRecoveryPanel: React.FC = () => {
  const { currentUser, batches, students, showToast } = useApp();
  const [requests, setRequests] = useState<PasswordResetRequestItem[]>([]);
  const [teachers, setTeachers] = useState<TeacherAccountSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // One-time recovery / onboarding link shown ONCE in memory after approval or invite
  const [issuedSecretLink, setIssuedSecretLink] = useState<{
    title: string;
    token: string;
    urlPath: string;
    expiresAt: number;
    emailStatus?: 'sent' | 'failed' | 'not_configured' | 'skipped_no_email';
    emailError?: string;
  } | null>(null);
  const [showIssuedLink, setShowIssuedLink] = useState(false);

  // Ephemeral notice shown after pre-registering a passwordless account
  const [preRegisteredNotice, setPreRegisteredNotice] = useState<{
    title: string;
    subtitle: string;
    instructions: string;
  } | null>(null);

  // Reject modal state
  const [rejectTarget, setRejectTarget] = useState<PasswordResetRequestItem | null>(null);
  const [rejectReason, setRejectReason] = useState('Caller identity could not be verified.');

  // Passwordless teacher creation form
  const [tFullName, setTFullName] = useState('');
  const [tEmail, setTEmail] = useState('');
  const [tPhone, setTPhone] = useState('');
  const [tSubject, setTSubject] = useState('Biology / Science');
  const [tQualification, setTQualification] = useState('');
  const [tJoiningDate, setTJoiningDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [tSalary, setTSalary] = useState('');
  const [tAssignedClasses, setTAssignedClasses] = useState<string[]>([]);
  const [tAssignedBatches, setTAssignedBatches] = useState<string[]>([]);
  const [tBranch, setTBranch] = useState<BranchId>('sobhan');
  const [tPerms, setTPerms] = useState<string[]>(TEACHER_PERMISSION_OPTIONS.map((p) => p.id));
  const [creatingTeacher, setCreatingTeacher] = useState(false);

  const [editTeacher, setEditTeacher] = useState<{
    uid: string;
    fullName: string;
    subject: string;
    qualification: string;
    joiningDate: string;
    salary: string;
    branchId: BranchId;
    assignedClasses: string[];
    assignedBatches: string[];
    permissions: string[];
  } | null>(null);
  const [savingTeacher, setSavingTeacher] = useState(false);

  // Phase 5 teacher lifecycle filters & modals (Super Admin exclusive)
  const [teacherStatusFilter, setTeacherStatusFilter] = useState<
    'all' | 'active' | 'suspended' | 'deactivated' | 'archived'
  >('all');
  const [showArchivedTeachers, setShowArchivedTeachers] = useState(true);
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    teacher: TeacherAccountSummary;
    action: TeacherLifecycleAction;
  } | null>(null);
  const [resetPasswordTarget, setResetPasswordTarget] = useState<TeacherAccountSummary | null>(null);
  const [sessionsTarget, setSessionsTarget] = useState<TeacherAccountSummary | null>(null);
  const [historyTarget, setHistoryTarget] = useState<TeacherAccountSummary | null>(null);

  const availableClassOptions = Array.from(
    new Set([
      'Class 8',
      'Class 9',
      'Class 10',
      'Class 11',
      'Class 12',
      'IGCSE 10',
      ...batches.map((b) => b.classLevel).filter(Boolean),
      ...students.map((s) => s.classLevel).filter(Boolean),
    ])
  );
  const availableBatchOptions = Array.from(
    new Set([
      'Bio-A',
      'Bio-B',
      'Found-A',
      'IGCSE-Global',
      ...batches.map((b) => b.name).filter(Boolean),
    ])
  );

  const isSuperAdmin = isSuperAdminRole(currentUser?.role);
  const isAnyAdmin = isAnyAdminRole(currentUser?.role);
  const isAdminOrManager = isAdminOrManagerRole(currentUser?.role);
  const [staffList, setStaffList] = useState<TeacherAccountSummary[]>([]);
  const [sRole, setSRole] = useState<'admin' | 'branch_manager' | 'teacher'>('branch_manager');
  const [sFullName, setSFullName] = useState('');
  const [sEmail, setSEmail] = useState('');
  const [sPhone, setSPhone] = useState('');
  const [sBranch, setSBranch] = useState<BranchId>('sobhan');
  const [sBranchScope, setSBranchScope] = useState<BranchId | 'all'>('sobhan');
  const [creatingStaff, setCreatingStaff] = useState(false);

  const loadData = async () => {
    if (!isAdminOrManager) return;
    setLoading(true);
    try {
      const [pwrRes, tchRes, stfRes] = await Promise.all([
        fetchAdminPasswordResets(),
        fetchAdminTeachers({ includeArchived: isSuperAdmin }),
        isSuperAdmin ? fetchAdminStaffApi() : Promise.resolve({ staff: [] }),
      ]);
      setRequests(pwrRes.requests);
      setTeachers(tchRes.teachers);
      setStaffList(stfRes.staff);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load security queues.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (currentUser?.role === 'branch_manager') {
      setTBranch(currentUser.branchId);
    }
    void loadData();
    return () => {
      setIssuedSecretLink(null);
      setShowIssuedLink(false);
    };
  }, [currentUser?.uid, currentUser?.role, currentUser?.branchId]);

  if (!isAdminOrManager) return null;

  const handleApproveReset = async (req: PasswordResetRequestItem) => {
    setBusyId(req.request_id);
    try {
      const res = await approveAdminPasswordReset(req.request_id);
      const fullUrl = `${window.location.origin}${res.resetPath}`;
      setShowIssuedLink(false);
      setIssuedSecretLink({
        title: `One-Time Password Reset Link for ${req.full_name || req.identifier_submitted}`,
        token: res.resetToken,
        urlPath: fullUrl,
        expiresAt: res.expiresAt,
      });
      showToast('Single-use 30-minute reset link generated.');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to approve reset request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setBusyId(rejectTarget.request_id);
    try {
      await rejectAdminPasswordReset(rejectTarget.request_id, rejectReason.trim() || 'Identity verification failed.');
      showToast(`Reset request ${rejectTarget.request_id} rejected.`);
      setRejectTarget(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reject request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tFullName.trim() || !tEmail.trim() || !tPhone.trim()) {
      showToast('Enter teacher full name, mobile number, and email address (required for Gmail OTP activation).');
      return;
    }
    setCreatingTeacher(true);
    try {
      const cleanedPhone = tPhone.replace(/\D/g, '');
      const parsedSalary = tSalary.trim() ? Number(tSalary.trim()) : null;
      const res = await createAdminTeacher({
        fullName: tFullName.trim(),
        email: tEmail.trim(),
        phoneNumber: cleanedPhone,
        countryCode: '+91',
        subject: tSubject.trim() || 'Biology / Science',
        qualification: tQualification.trim() || undefined,
        joiningDate: tJoiningDate.trim() || undefined,
        salary: parsedSalary !== null && Number.isFinite(parsedSalary) ? parsedSalary : null,
        assignedClasses: tAssignedClasses,
        assignedBatches: tAssignedBatches,
        branchId: tBranch,
        branchScope: tBranch,
        permissions: tPerms,
      });
      setPreRegisteredNotice({
        title: `Teacher Pre-Registered — ${res.teacher.displayName}`,
        subtitle: 'Pending First-Time Gmail OTP Activation (Zero-Password-Visibility Policy)',
        instructions: `Faculty Login Mobile: +91 ${cleanedPhone} | OTP Email: ${tEmail.trim()} | Instruct them to open Portal -> Teacher -> Activate Account and verify their 6-digit Gmail OTP to create their own password.`,
      });
      setTFullName('');
      setTEmail('');
      setTPhone('');
      setTQualification('');
      setTSalary('');
      setTAssignedClasses([]);
      setTAssignedBatches([]);
      showToast(`Teacher ${res.teacher.displayName} pre-registered. Ready for Gmail OTP activation.`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create teacher account.');
    } finally {
      setCreatingTeacher(false);
    }
  };

  const handleSaveEditTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTeacher) return;
    setSavingTeacher(true);
    try {
      const parsedSalary = editTeacher.salary.trim() ? Number(editTeacher.salary.trim()) : null;
      await updateAdminTeacher(editTeacher.uid, {
        fullName: editTeacher.fullName.trim() || undefined,
        subject: editTeacher.subject.trim() || undefined,
        qualification: editTeacher.qualification.trim() || undefined,
        joiningDate: editTeacher.joiningDate.trim() || undefined,
        salary: parsedSalary !== null && Number.isFinite(parsedSalary) ? parsedSalary : null,
        branchId: editTeacher.branchId,
        branchScope: editTeacher.branchId,
        assignedClasses: editTeacher.assignedClasses,
        assignedBatches: editTeacher.assignedBatches,
        permissions: editTeacher.permissions,
      });
      showToast(`Updated faculty profile for ${editTeacher.fullName}.`);
      setEditTeacher(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update teacher profile.');
    } finally {
      setSavingTeacher(false);
    }
  };

  const handleConfirmLifecycleAction = async (reason: string) => {
    if (!lifecycleTarget) return;
    const { teacher, action } = lifecycleTarget;
    setBusyId(teacher.uid);
    try {
      const res = await transitionAdminTeacherStatus(teacher.uid, action, reason || undefined);
      const revokedNote =
        res.sessionsRevoked > 0 ? ` (${res.sessionsRevoked} active session(s) signed out)` : '';
      showToast(`${teacher.displayName} is now ${getAccountStatusLabel(res.status)}${revokedNote}.`);
      setLifecycleTarget(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update teacher status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmTeacherResetPassword = async (reason: string) => {
    if (!resetPasswordTarget) return;
    const target = resetPasswordTarget;
    setBusyId(target.uid);
    try {
      const res = await issueAdminTeacherPasswordReset(target.uid, reason || undefined);
      const fullUrl = `${window.location.origin}${res.resetPath}`;
      setShowIssuedLink(false);
      setIssuedSecretLink({
        title: `One-Time Teacher Password Reset Link for ${target.displayName}`,
        token: res.resetToken,
        urlPath: fullUrl,
        expiresAt: res.expiresAt,
        emailStatus: res.emailStatus ?? (res.emailSent ? 'sent' : 'not_configured'),
        emailError: res.emailError,
      });
      const deliveryMsg =
        res.emailSent && res.emailStatus !== 'failed'
          ? 'Single-use 30-minute reset link generated and emailed to teacher.'
          : res.emailStatus === 'failed'
          ? 'Reset link generated, but email delivery failed. Share securely.'
          : 'Single-use 30-minute reset link generated (email not configured). Share securely.';
      showToast(deliveryMsg);
      setResetPasswordTarget(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to issue teacher password reset link.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleTeacherPermission = async (teacher: TeacherAccountSummary, permId: string) => {
    setBusyId(teacher.uid);
    try {
      const currentPerms = new Set(teacher.permissions || []);
      if (currentPerms.has(permId)) currentPerms.delete(permId);
      else currentPerms.add(permId);
      await updateAdminTeacher(teacher.uid, { permissions: Array.from(currentPerms) });
      showToast(`Updated permissions for ${teacher.displayName}.`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update teacher permissions.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sFullName.trim() || !sEmail.trim() || !sPhone.trim()) {
      showToast('Enter staff full name, +91 mobile number, and email address (required for Gmail OTP activation).');
      return;
    }
    setCreatingStaff(true);
    try {
      const cleanedPhone = sPhone.replace(/\D/g, '');
      const res = await createAdminStaffApi({
        role: sRole,
        fullName: sFullName.trim(),
        email: sEmail.trim(),
        phoneNumber: cleanedPhone,
        countryCode: '+91',
        branchId: sBranch,
        branchScope: sRole === 'admin' ? sBranchScope : sBranch,
      });
      setPreRegisteredNotice({
        title: `${sRole.replace('_', ' ')} Pre-Registered — ${res.staff.displayName}`,
        subtitle: 'Pending First-Time Gmail OTP Activation (Zero-Password-Visibility Policy)',
        instructions: `Login Mobile: +91 ${cleanedPhone} | OTP Email: ${sEmail.trim()} | Instruct them to open Portal -> Activate Account and verify their 6-digit Gmail OTP to create their own password.`,
      });
      setSFullName('');
      setSEmail('');
      setSPhone('');
      showToast(`Pre-registered ${sRole.replace('_', ' ')} account for ${res.staff.displayName}.`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create staff account.');
    } finally {
      setCreatingStaff(false);
    }
  };

  const handleToggleStaffStatus = async (staff: TeacherAccountSummary) => {
    setBusyId(staff.uid);
    try {
      const nextStatus = staff.accountStatus === 'active' ? 'suspended' : 'active';
      await updateAdminStaffApi(staff.uid, { accountStatus: nextStatus });
      showToast(`${staff.displayName} marked ${nextStatus}.`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update staff status.');
    } finally {
      setBusyId(null);
    }
  };

  const copyText = (value: string, label: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value);
      showToast(`${label} copied to clipboard.`);
    }
  };

  const pendingCount = requests.filter((r) => r.status === 'pending').length;

  return (
    <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="material-symbols-outlined text-light-secondary">shield_person</span>
            <h2 className="font-title text-base font-bold text-light-primary">
              Password Recovery Approvals &amp; Faculty Access Control
            </h2>
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-mono text-[11px] font-bold">
                {pendingCount} Pending
              </span>
            )}
          </div>
          <p className="text-xs text-light-on-surface-variant mt-0.5">
            Zero-password-visibility policy: administrators verify identity and issue single-use onboarding or reset
            links without ever setting, seeing, or storing user passwords.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadData()}
          className="px-3 min-h-[38px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer inline-flex items-center gap-1"
        >
          <span className="material-symbols-outlined text-base">refresh</span>
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {preRegisteredNotice && (
        <div className="rounded-xl bg-success-container/35 border border-success/40 p-4 space-y-2 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-title text-sm font-bold text-light-primary">{preRegisteredNotice.title}</p>
              <p className="text-[11px] font-semibold text-on-success-container">{preRegisteredNotice.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => setPreRegisteredNotice(null)}
              className="text-light-outline hover:text-light-primary cursor-pointer"
              aria-label="Dismiss activation instructions"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          </div>
          <p className="text-[11px] text-light-on-surface">{preRegisteredNotice.instructions}</p>
          <button
            type="button"
            onClick={() => copyText(preRegisteredNotice.instructions, 'Activation instructions')}
            className="px-3 min-h-[34px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
          >
            Copy Activation Instructions
          </button>
        </div>
      )}

      {/* Ephemeral one-time link banner shown ONLY in memory immediately after admin-assisted reset approval */}
      {issuedSecretLink && (
        <div className="rounded-xl bg-light-primary-container/35 border border-light-secondary/50 p-4 space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-title text-sm font-bold text-light-primary">{issuedSecretLink.title}</p>
                <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-[10px] font-semibold">
                  Single-use · Expires in 30 min
                </span>
              </div>
              <p className="text-[11px] text-light-on-surface-variant">
                Shown once in memory only (never stored locally, hashed via SHA-256 on the server). Valid for a single
                password reset until <strong>{new Date(issuedSecretLink.expiresAt).toLocaleString()}</strong>.
              </p>
              {issuedSecretLink.emailStatus && (
                <p
                  className={`text-[11px] font-medium ${
                    issuedSecretLink.emailStatus === 'sent'
                      ? 'text-on-success-container'
                      : issuedSecretLink.emailStatus === 'failed'
                      ? 'text-light-error'
                      : 'text-light-on-surface-variant'
                  }`}
                >
                  {issuedSecretLink.emailStatus === 'sent'
                    ? 'Email delivery: Sent to teacher email via Resend.'
                    : issuedSecretLink.emailStatus === 'failed'
                    ? `Email delivery: Failed${issuedSecretLink.emailError ? ` (${issuedSecretLink.emailError})` : ''}. Share the link securely yourself.`
                    : issuedSecretLink.emailStatus === 'skipped_no_email'
                    ? 'Email delivery: Skipped (no email on file). Share the link securely.'
                    : 'Email delivery: Not configured on server. Share the link securely.'}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setIssuedSecretLink(null);
                setShowIssuedLink(false);
              }}
              className="text-light-outline hover:text-light-primary cursor-pointer"
              aria-label="Dismiss one-time link"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type={showIssuedLink ? 'text' : 'password'}
              readOnly
              autoComplete="off"
              spellCheck={false}
              aria-label="Single-use password reset link"
              value={issuedSecretLink.urlPath}
              className="flex-1 min-w-[220px] min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-[11px]"
            />
            <button
              type="button"
              onClick={() => setShowIssuedLink((prev) => !prev)}
              className="px-3 min-h-[38px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary cursor-pointer"
            >
              {showIssuedLink ? 'Hide' : 'Reveal'}
            </button>
            <button
              type="button"
              onClick={() => copyText(issuedSecretLink.urlPath, 'One-time link')}
              className="px-3 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
            >
              Copy Link
            </button>
            <button
              type="button"
              onClick={() => copyText(issuedSecretLink.token, 'Approval token')}
              className="px-3 min-h-[38px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary cursor-pointer"
            >
              Copy Token Only
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Password Reset Request Queue */}
        <div className="lg:col-span-6 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-title text-sm font-bold text-light-primary">
              Admin-Assisted Password Reset Queue ({requests.length})
            </h3>
            <span className="text-[11px] text-light-on-surface-variant">30-min single-use tokens</span>
          </div>

          {requests.length === 0 ? (
            <div className="rounded-xl border border-dashed border-light-outline-variant p-6 text-center text-xs text-light-on-surface-variant">
              No password recovery requests submitted yet.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1 text-xs">
              {requests.map((r) => (
                <div
                  key={r.request_id}
                  className="rounded-xl border border-light-outline-variant/60 bg-light-surface p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-title text-sm font-bold text-light-primary truncate">
                        {r.full_name || r.identifier_submitted}
                      </p>
                      <p className="text-[11px] text-light-on-surface-variant">
                        Role: <strong>{r.account_role || r.requested_role}</strong>
                        {r.branch_id ? ` • ${r.branch_id}` : ''}
                        {r.student_id ? ` • ${r.student_id}` : ''}
                      </p>
                      <p className="font-mono text-[10px] text-light-outline truncate">
                        {r.phone_e164 || r.email || r.identifier_submitted}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold uppercase shrink-0 ${resetStatusBadge(
                        r.status
                      )}`}
                    >
                      {r.status.replace('_', ' ')}
                    </span>
                  </div>

                  {r.verification_note && (
                    <p className="text-[11px] bg-light-surface-container-low rounded p-2 text-light-on-surface">
                      Note: {r.verification_note}
                    </p>
                  )}

                  {r.rejection_reason && r.status === 'rejected' && (
                    <p className="text-[11px] text-light-error">Rejected: {r.rejection_reason}</p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-light-outline-variant/40">
                    <span className="font-mono text-[10px] text-light-outline">
                      {new Date(r.created_at).toLocaleString()}
                    </span>
                    {(r.status === 'pending' || r.status === 'token_issued') && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === r.request_id}
                          onClick={() => void handleApproveReset(r)}
                          className="px-3 min-h-[34px] rounded-md bg-light-primary text-light-on-primary font-label text-[11px] font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                        >
                          {r.status === 'token_issued' ? 'Re-issue Link' : 'Approve & Issue Link'}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === r.request_id}
                          onClick={() => {
                            setRejectTarget(r);
                            setRejectReason('Identity verification unsuccessful.');
                          }}
                          className="px-2.5 min-h-[34px] rounded-md border border-light-error/50 text-light-error font-label text-[11px] font-semibold hover:bg-light-error-container/30 cursor-pointer"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Passwordless Teacher Onboarding & Lifecycle Controls */}
        <div className="lg:col-span-6 space-y-4">
          {isSuperAdmin ? (
          <form
            onSubmit={handleCreateTeacher}
            className="rounded-xl border border-light-outline-variant/60 bg-light-surface p-4 space-y-3 text-xs"
          >
            <div>
              <h3 className="font-title text-sm font-bold text-light-primary">
                Pre-Register Faculty Account (Gmail OTP Activation)
              </h3>
              <p className="text-[11px] text-light-on-surface-variant">
                No password field here by design — faculty activate their own PBKDF2-SHA256 password via a 6-digit Gmail OTP.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                value={tFullName}
                onChange={(e) => setTFullName(e.target.value)}
                placeholder="Faculty full name *"
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={tSubject}
                onChange={(e) => setTSubject(e.target.value)}
                placeholder="Subject (e.g., Biology)"
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={tQualification}
                onChange={(e) => setTQualification(e.target.value)}
                placeholder="Qualification (e.g., M.Sc. Zoology, B.Ed)"
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <div className="flex gap-1.5">
                <input
                  type="date"
                  value={tJoiningDate}
                  onChange={(e) => setTJoiningDate(e.target.value)}
                  aria-label="Joining Date"
                  className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                />
                <input
                  type="number"
                  min={0}
                  value={tSalary}
                  onChange={(e) => setTSalary(e.target.value)}
                  placeholder="Salary ₹/mo (Admin)"
                  className="w-36 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                />
              </div>
              <input
                type="email"
                required
                value={tEmail}
                onChange={(e) => setTEmail(e.target.value)}
                placeholder="Faculty Gmail / Email (for OTP) *"
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <div className="flex gap-1.5">
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={tPhone}
                  onChange={(e) => setTPhone(e.target.value.replace(/\D/g, ''))}
                  placeholder="+91 mobile (Login ID) *"
                  className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest font-mono"
                />
                <select
                  value={tBranch}
                  onChange={(e) => setTBranch(e.target.value as BranchId)}
                  className="min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                >
                  <option value="sobhan">Sobhan</option>
                  <option value="allalpatti">Allalpatti</option>
                  <option value="online-global">Global</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-label text-[11px] font-semibold text-light-primary">
                Assigned Classes (Scope — leave empty for branch-wide roster)
              </p>
              <div className="flex flex-wrap gap-1.5">
                {availableClassOptions.map((cls) => {
                  const active = tAssignedClasses.includes(cls);
                  return (
                    <button
                      key={cls}
                      type="button"
                      onClick={() =>
                        setTAssignedClasses((prev) =>
                          active ? prev.filter((c) => c !== cls) : [...prev, cls]
                        )
                      }
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                        active
                          ? 'bg-light-primary text-light-on-primary border-light-primary'
                          : 'bg-light-surface-container-lowest border-light-outline-variant text-light-on-surface-variant'
                      }`}
                    >
                      {cls}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-label text-[11px] font-semibold text-light-primary">Assigned Batches (Scope)</p>
              <div className="flex flex-wrap gap-1.5">
                {availableBatchOptions.map((bName) => {
                  const active = tAssignedBatches.includes(bName);
                  return (
                    <button
                      key={bName}
                      type="button"
                      onClick={() =>
                        setTAssignedBatches((prev) =>
                          active ? prev.filter((b) => b !== bName) : [...prev, bName]
                        )
                      }
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                        active
                          ? 'bg-light-secondary text-light-on-secondary border-light-secondary'
                          : 'bg-light-surface-container-lowest border-light-outline-variant text-light-on-surface-variant'
                      }`}
                    >
                      {bName}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-label text-[11px] font-semibold text-light-primary">Individual Permissions</p>
              <div className="grid grid-cols-2 gap-1.5">
                {TEACHER_PERMISSION_OPTIONS.map((perm) => {
                  const checked = tPerms.includes(perm.id);
                  return (
                    <label
                      key={perm.id}
                      title={perm.description}
                      className="flex items-center gap-1.5 p-1.5 rounded border border-light-outline-variant/50 bg-light-surface-container-lowest cursor-pointer text-[11px]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setTPerms((prev) =>
                            checked ? prev.filter((p) => p !== perm.id) : [...prev, perm.id]
                          )
                        }
                      />
                      <span>{perm.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={creatingTeacher}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
            >
              {creatingTeacher ? 'Pre-Registering Faculty...' : 'Pre-Register Faculty (Gmail OTP Activation)'}
            </button>
          </form>
          ) : (
            <div className="rounded-xl border border-light-outline-variant/60 bg-light-surface p-3.5 text-xs text-light-on-surface-variant">
              Faculty lifecycle actions (create, edit, suspend, deactivate, archive, permissions, password reset, and
              session revocation) are restricted exclusively to the Super Admin.
            </div>
          )}

          {/* Existing Teachers Directory */}
          <div className="space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-title text-sm font-bold text-light-primary">
                Faculty Directory ({teachers.length})
              </h3>
              {isSuperAdmin && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-light-on-surface-variant cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showArchivedTeachers}
                    onChange={(e) => setShowArchivedTeachers(e.target.checked)}
                  />
                  <span>Show archived</span>
                </label>
              )}
            </div>

            {isSuperAdmin && (
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'active', 'suspended', 'deactivated', 'archived'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setTeacherStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-md border text-[10px] font-semibold capitalize cursor-pointer ${
                      teacherStatusFilter === st
                        ? 'bg-light-primary text-light-on-primary border-light-primary'
                        : 'bg-light-surface border-light-outline-variant text-light-on-surface-variant'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            )}

            {teachers.length === 0 ? (
              <p className="text-[11px] text-light-on-surface-variant">
                No backend-provisioned faculty accounts yet. Use the form above to pre-register a teacher.
              </p>
            ) : (
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {teachers
                  .filter((t) => {
                    if (!showArchivedTeachers && t.accountStatus === 'archived' && teacherStatusFilter !== 'archived') {
                      return false;
                    }
                    if (teacherStatusFilter !== 'all' && t.accountStatus !== teacherStatusFilter) {
                      return false;
                    }
                    return true;
                  })
                  .map((t) => (
                  <div
                    key={t.uid}
                    className="rounded-lg border border-light-outline-variant/60 bg-light-surface p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-bold text-light-primary">{t.displayName}</p>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${accountStatusBadge(
                              t.accountStatus
                            )}`}
                          >
                            {getAccountStatusLabel(t.accountStatus)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              t.activationStatus !== 'pending_activation' && t.hasPasswordSet
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : 'bg-warning-container text-on-warning-container'
                            }`}
                          >
                            {t.activationStatus === 'pending_activation'
                              ? 'Pending Gmail OTP'
                              : t.hasPasswordSet
                              ? 'Password Active'
                              : 'Setup Pending'}
                          </span>
                          {isSuperAdmin && typeof t.activeSessionCount === 'number' && t.activeSessionCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-light-secondary-container text-light-on-secondary-container font-mono text-[10px] font-semibold">
                              {t.activeSessionCount} active device{t.activeSessionCount === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-light-on-surface-variant mt-0.5">
                          {t.subject || 'Faculty'} • {t.branchId} • {t.phoneNumber || t.email}
                          {t.qualification ? ` • ${t.qualification}` : ''}
                          {t.joiningDate ? ` • Joined ${t.joiningDate}` : ''}
                        </p>
                        {t.statusReason && (
                          <p className="text-[10px] text-light-outline mt-0.5">
                            Status note: {t.statusReason}
                          </p>
                        )}
                        {((t.assignedClasses && t.assignedClasses.length > 0) ||
                          (t.assignedBatches && t.assignedBatches.length > 0) ||
                          (isSuperAdmin && typeof t.salary === 'number')) && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {isSuperAdmin && typeof t.salary === 'number' && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono text-[10px] font-semibold">
                                Salary ₹{t.salary.toLocaleString('en-IN')}/mo
                              </span>
                            )}
                            {t.assignedClasses?.map((cls) => (
                              <span key={cls} className="px-1.5 py-0.5 rounded bg-light-surface-container text-[10px] font-semibold">
                                {cls}
                              </span>
                            ))}
                            {t.assignedBatches?.map((b) => (
                              <span key={b} className="px-1.5 py-0.5 rounded bg-light-secondary-container text-light-on-secondary-container text-[10px] font-semibold">
                                {b}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {isSuperAdmin && (
                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setEditTeacher({
                                uid: t.uid,
                                fullName: t.displayName,
                                subject: t.subject || '',
                                qualification: t.qualification || '',
                                joiningDate: t.joiningDate || '',
                                salary: typeof t.salary === 'number' ? String(t.salary) : '',
                                branchId: t.branchId,
                                assignedClasses: t.assignedClasses || [],
                                assignedBatches: t.assignedBatches || [],
                                permissions: t.permissions || [],
                              })
                            }
                            className="px-2 py-0.5 rounded border border-light-outline-variant text-[10px] font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setSessionsTarget(t)}
                            className="px-2 py-0.5 rounded border border-light-outline-variant text-[10px] font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                          >
                            Sessions
                          </button>
                          <button
                            type="button"
                            onClick={() => setHistoryTarget(t)}
                            className="px-2 py-0.5 rounded border border-light-outline-variant text-[10px] font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                          >
                            History
                          </button>
                          {t.accountStatus === 'active' && (
                            <button
                              type="button"
                              disabled={busyId === t.uid}
                              onClick={() => setResetPasswordTarget(t)}
                              className="px-2 py-0.5 rounded border border-light-secondary/60 text-[10px] font-semibold text-light-secondary hover:bg-light-secondary-container/30 cursor-pointer disabled:opacity-60"
                            >
                              Reset Password
                            </button>
                          )}
                          {t.accountStatus === 'active' ? (
                            <>
                              <button
                                type="button"
                                disabled={busyId === t.uid}
                                onClick={() => setLifecycleTarget({ teacher: t, action: 'suspend' })}
                                className="px-2 py-0.5 rounded border border-warning/60 text-on-warning-container bg-warning-container/40 text-[10px] font-semibold cursor-pointer"
                              >
                                Suspend
                              </button>
                              <button
                                type="button"
                                disabled={busyId === t.uid}
                                onClick={() => setLifecycleTarget({ teacher: t, action: 'deactivate' })}
                                className="px-2 py-0.5 rounded border border-light-error/40 text-light-error text-[10px] font-semibold cursor-pointer"
                              >
                                Deactivate
                              </button>
                              <button
                                type="button"
                                disabled={busyId === t.uid}
                                onClick={() => setLifecycleTarget({ teacher: t, action: 'archive' })}
                                className="px-2 py-0.5 rounded border border-light-error/50 text-light-error text-[10px] font-semibold cursor-pointer"
                              >
                                Archive
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={busyId === t.uid}
                                onClick={() => setLifecycleTarget({ teacher: t, action: 'reactivate' })}
                                className="px-2 py-0.5 rounded bg-success text-on-success text-[10px] font-semibold cursor-pointer"
                              >
                                Reactivate
                              </button>
                              {t.accountStatus !== 'archived' && (
                                <button
                                  type="button"
                                  disabled={busyId === t.uid}
                                  onClick={() => setLifecycleTarget({ teacher: t, action: 'archive' })}
                                  className="px-2 py-0.5 rounded border border-light-error/50 text-light-error text-[10px] font-semibold cursor-pointer"
                                >
                                  Archive
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {TEACHER_PERMISSION_OPTIONS.map((p) => {
                        const enabled = (t.permissions || []).includes(p.id);
                        return isSuperAdmin ? (
                          <button
                            key={p.id}
                            type="button"
                            disabled={busyId === t.uid}
                            title={p.description}
                            onClick={() => void handleToggleTeacherPermission(t, p.id)}
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                              enabled
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : 'bg-light-surface-container text-light-outline'
                            }`}
                          >
                            {p.label}
                          </button>
                        ) : (
                          <span
                            key={p.id}
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              enabled
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : 'bg-light-surface-container text-light-outline'
                            }`}
                          >
                            {p.label}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Super Admin Only: Branch Manager & Staff Onboarding */}
      {isSuperAdmin && (
        <div className="pt-4 border-t border-light-outline-variant/60 grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <form
            onSubmit={handleCreateStaff}
            className="lg:col-span-6 rounded-xl border border-light-outline-variant/60 bg-light-surface p-4 space-y-3"
          >
            <div>
              <h3 className="font-title text-sm font-bold text-light-primary">
                Provision Delegated Admin, Branch Manager &amp; Scoped Staff
              </h3>
              <p className="text-[11px] text-light-on-surface-variant">
                Super Admin only: provision delegated Admins (without root security/CMS controls), Branch Managers, or Faculty.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <select
                value={sRole}
                onChange={(e) => {
                  const next = e.target.value as 'admin' | 'branch_manager' | 'teacher';
                  setSRole(next);
                  setSBranchScope(next === 'admin' ? 'all' : sBranch);
                }}
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest font-semibold"
              >
                <option value="admin">Delegated Admin</option>
                <option value="branch_manager">Branch Manager</option>
                <option value="teacher">Teacher / Faculty</option>
              </select>
              <select
                value={sBranch}
                onChange={(e) => {
                  const val = e.target.value as BranchId;
                  setSBranch(val);
                  if (sRole !== 'admin') setSBranchScope(val);
                }}
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest font-semibold"
              >
                <option value="sobhan">Sobhan Campus (HQ)</option>
                <option value="allalpatti">Allalpatti Campus</option>
                <option value="online-global">Global Online Wing</option>
              </select>
              {sRole === 'admin' && (
                <select
                  value={sBranchScope}
                  onChange={(e) => setSBranchScope(e.target.value as BranchId | 'all')}
                  aria-label="Delegated admin branch scope"
                  className="sm:col-span-2 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest font-semibold"
                >
                  <option value="all">Operational Scope: All Branches</option>
                  <option value="sobhan">Operational Scope: Sobhan Only</option>
                  <option value="allalpatti">Operational Scope: Allalpatti Only</option>
                  <option value="online-global">Operational Scope: Global Online Only</option>
                </select>
              )}
              <input
                type="text"
                required
                value={sFullName}
                onChange={(e) => setSFullName(e.target.value)}
                placeholder="Staff full name *"
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="email"
                required
                value={sEmail}
                onChange={(e) => setSEmail(e.target.value)}
                placeholder="Email / Gmail (for OTP) *"
                className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="tel"
                required
                maxLength={10}
                value={sPhone}
                onChange={(e) => setSPhone(e.target.value.replace(/\D/g, ''))}
                placeholder="+91 mobile (Login ID) *"
                className="sm:col-span-2 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest font-mono"
              />
            </div>
            <p className="text-[11px] text-light-on-surface-variant">
              Strict privacy: staff activate their own password via 6-digit Gmail OTP on first sign-in.
            </p>
            <button
              type="submit"
              disabled={creatingStaff}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
            >
              {creatingStaff ? 'Pre-Registering Staff...' : 'Pre-Register Branch Staff Account'}
            </button>
          </form>

          <div className="lg:col-span-6 space-y-2">
            <h3 className="font-title text-sm font-bold text-light-primary">
              Branch Managers &amp; Staff Directory ({staffList.length})
            </h3>
            {staffList.length === 0 ? (
              <p className="text-[11px] text-light-on-surface-variant rounded-xl border border-dashed border-light-outline-variant p-4">
                No branch managers provisioned yet.
              </p>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {staffList.map((st) => (
                  <div
                    key={st.uid}
                    className="rounded-lg border border-light-outline-variant/60 bg-light-surface p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-light-primary truncate">
                        {st.displayName}{' '}
                        <span className="ml-1 px-1.5 py-0.5 rounded bg-light-primary-container text-light-on-primary-container text-[10px] uppercase">
                          {st.role.replace('_', ' ')}
                        </span>
                      </p>
                      <p className="text-[11px] text-light-on-surface-variant truncate">
                        Branch: <strong>{st.branchId}</strong> • {st.email || st.phoneNumber}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === st.uid}
                      onClick={() => void handleToggleStaffStatus(st)}
                      className={`px-2.5 py-1 rounded text-[10px] font-semibold cursor-pointer shrink-0 ${
                        st.accountStatus === 'active'
                          ? 'border border-light-error/40 text-light-error'
                          : 'bg-success text-on-success'
                      }`}
                    >
                      {st.accountStatus === 'active' ? 'Suspend' : 'Reactivate'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl">
            <h3 className="font-display text-base text-light-primary">
              Reject Password Recovery — {rejectTarget.full_name || rejectTarget.identifier_submitted}
            </h3>
            <div>
              <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                Reason (Audit Logged)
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
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === rejectTarget.request_id}
                onClick={() => void handleConfirmReject()}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error text-xs font-semibold cursor-pointer"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Faculty Profile & Scoping Modal */}
      {editTeacher && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveEditTeacher}
            className="w-full max-w-lg rounded-2xl bg-light-surface-container-lowest p-5 space-y-3 shadow-xl text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base text-light-primary">
                Edit Faculty Profile — {editTeacher.fullName}
              </h3>
              <button
                type="button"
                onClick={() => setEditTeacher(null)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block font-semibold mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={editTeacher.fullName}
                  onChange={(e) => setEditTeacher({ ...editTeacher, fullName: e.target.value })}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Subject</label>
                <input
                  type="text"
                  value={editTeacher.subject}
                  onChange={(e) => setEditTeacher({ ...editTeacher, subject: e.target.value })}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Qualification</label>
                <input
                  type="text"
                  value={editTeacher.qualification}
                  onChange={(e) => setEditTeacher({ ...editTeacher, qualification: e.target.value })}
                  placeholder="M.Sc., B.Ed"
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Joining Date</label>
                <input
                  type="date"
                  value={editTeacher.joiningDate}
                  onChange={(e) => setEditTeacher({ ...editTeacher, joiningDate: e.target.value })}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Branch</label>
                <select
                  value={editTeacher.branchId}
                  disabled={!isAnyAdmin}
                  onChange={(e) => setEditTeacher({ ...editTeacher, branchId: e.target.value as BranchId })}
                  className="w-full min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option value="sobhan">Sobhan</option>
                  <option value="allalpatti">Allalpatti</option>
                  <option value="online-global">Global Online</option>
                </select>
              </div>
              {isSuperAdmin && (
                <div>
                  <label className="block font-semibold mb-1">Monthly Salary (₹ Admin Only)</label>
                  <input
                    type="number"
                    min={0}
                    value={editTeacher.salary}
                    onChange={(e) => setEditTeacher({ ...editTeacher, salary: e.target.value })}
                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
              )}
            </div>
            <div className="space-y-1">
              <p className="font-semibold">Assigned Classes</p>
              <div className="flex flex-wrap gap-1.5">
                {availableClassOptions.map((cls) => {
                  const active = editTeacher.assignedClasses.includes(cls);
                  return (
                    <button
                      key={cls}
                      type="button"
                      onClick={() =>
                        setEditTeacher({
                          ...editTeacher,
                          assignedClasses: active
                            ? editTeacher.assignedClasses.filter((c) => c !== cls)
                            : [...editTeacher.assignedClasses, cls],
                        })
                      }
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                        active
                          ? 'bg-light-primary text-light-on-primary border-light-primary'
                          : 'bg-light-surface border-light-outline-variant'
                      }`}
                    >
                      {cls}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-1">
              <p className="font-semibold">Assigned Batches</p>
              <div className="flex flex-wrap gap-1.5">
                {availableBatchOptions.map((bName) => {
                  const active = editTeacher.assignedBatches.includes(bName);
                  return (
                    <button
                      key={bName}
                      type="button"
                      onClick={() =>
                        setEditTeacher({
                          ...editTeacher,
                          assignedBatches: active
                            ? editTeacher.assignedBatches.filter((b) => b !== bName)
                            : [...editTeacher.assignedBatches, bName],
                        })
                      }
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                        active
                          ? 'bg-light-secondary text-light-on-secondary border-light-secondary'
                          : 'bg-light-surface border-light-outline-variant'
                      }`}
                    >
                      {bName}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-1">
              <p className="font-semibold">Granular Permissions</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {TEACHER_PERMISSION_OPTIONS.map((perm) => {
                  const checked = editTeacher.permissions.includes(perm.id);
                  return (
                    <label
                      key={perm.id}
                      title={perm.description}
                      className="flex items-center gap-1.5 p-1.5 rounded border border-light-outline-variant/50 bg-light-surface cursor-pointer text-[11px]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditTeacher({
                            ...editTeacher,
                            permissions: checked
                              ? editTeacher.permissions.filter((p) => p !== perm.id)
                              : [...editTeacher.permissions, perm.id],
                          })
                        }
                      />
                      <span>{perm.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTeacher(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingTeacher}
                className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer disabled:opacity-60"
              >
                {savingTeacher ? 'Saving...' : 'Save Faculty Profile'}
              </button>
            </div>
          </form>
        </div>
      )}

      {lifecycleTarget && (
        <TeacherLifecycleConfirmModal
          teacher={lifecycleTarget.teacher}
          action={lifecycleTarget.action}
          busy={busyId === lifecycleTarget.teacher.uid}
          onCancel={() => setLifecycleTarget(null)}
          onConfirm={(reason) => void handleConfirmLifecycleAction(reason)}
        />
      )}

      {resetPasswordTarget && (
        <TeacherResetPasswordModal
          teacher={resetPasswordTarget}
          busy={busyId === resetPasswordTarget.uid}
          onCancel={() => setResetPasswordTarget(null)}
          onConfirm={(reason) => void handleConfirmTeacherResetPassword(reason)}
        />
      )}

      {sessionsTarget && (
        <TeacherSessionsModal
          teacher={sessionsTarget}
          onClose={() => setSessionsTarget(null)}
          onChanged={() => void loadData()}
          showToast={showToast}
        />
      )}

      {historyTarget && (
        <TeacherHistoryModal
          teacher={historyTarget}
          onClose={() => setHistoryTarget(null)}
          showToast={showToast}
        />
      )}
    </section>
  );
};
