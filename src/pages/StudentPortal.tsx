import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { ChangePasswordCard } from '../components/ChangePasswordCard';
import {
  fetchAnnouncementsV2Api,
  fetchAssignmentsApi,
  fetchFeeReceiptApi,
  fetchInAppNotificationsApi,
  fetchStudentDashboardApi,
  markInAppNotificationsReadApi,
  submitAssignmentApi,
} from '../services/apiService';
import {
  AnnouncementV2Record,
  AssignmentV2Record,
  FeatureKey,
  FeeReceiptRecord,
  InAppNotificationRecord,
  StudentDashboardPayload,
  TimezoneCode,
} from '../types';
import { resolveFeatureAccess } from '../services/accessService';

export const StudentPortal: React.FC = () => {
  const {
    navigate,
    currentUser,
    signOut,
    studentCurriculum,
    setStudentCurriculum,
    timezone,
    setTimezone,
    featureAccess,
    accessGrants,
    showToast,
  } = useApp();

  const [showNotifications, setShowNotifications] = useState(false);
  const [showAssignmentsModal, setShowAssignmentsModal] = useState(false);
  const [dashboard, setDashboard] = useState<StudentDashboardPayload | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  const [dbAssignments, setDbAssignments] = useState<AssignmentV2Record[]>([]);
  const [activeAssignmentId, setActiveAssignmentId] = useState<string | null>(null);
  const [submissionText, setSubmissionText] = useState('');
  const [submissionUrl, setSubmissionUrl] = useState('');
  const [submittingAsg, setSubmittingAsg] = useState(false);
  const [inAppNotifications, setInAppNotifications] = useState<InAppNotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [scheduledAnnouncements, setScheduledAnnouncements] = useState<AnnouncementV2Record[]>([]);
  const [parentView, setParentView] = useState(false);
  const [receiptData, setReceiptData] = useState<FeeReceiptRecord | null>(null);
  const [receiptInstitute, setReceiptInstitute] = useState<{
    name: string;
    tagline: string;
    email: string;
    phone: string;
  } | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);

  const openReceiptModal = async (receiptNo: string) => {
    setLoadingReceipt(true);
    try {
      const res = await fetchFeeReceiptApi(receiptNo);
      setReceiptData(res.receipt);
      setReceiptInstitute(res.institute);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load receipt.');
    } finally {
      setLoadingReceipt(false);
    }
  };

  useEffect(() => {
    let active = true;
    if (!currentUser) {
      setDashboard(null);
      setDbAssignments([]);
      setInAppNotifications([]);
      setUnreadCount(0);
      setScheduledAnnouncements([]);
      return;
    }
    setLoadingDashboard(true);
    Promise.all([
      fetchStudentDashboardApi(),
      fetchAssignmentsApi().catch(() => ({ assignments: [] })),
      fetchInAppNotificationsApi().catch(() => ({ notifications: [], unreadCount: 0 })),
      fetchAnnouncementsV2Api().catch(() => ({ announcements: [] })),
    ])
      .then(([data, asgRes, notifRes, annRes]) => {
        if (!active) return;
        setDashboard(data);
        setDbAssignments(asgRes.assignments || []);
        setInAppNotifications(notifRes.notifications || []);
        setUnreadCount(notifRes.unreadCount || 0);
        setScheduledAnnouncements(annRes.announcements || []);
      })
      .catch(() => {
        // Fallback gracefully to AppContext profile/announcements while preserving real zeros
      })
      .finally(() => {
        if (active) setLoadingDashboard(false);
      });
    return () => {
      active = false;
    };
  }, [currentUser?.uid, currentUser?.studentId]);

  const profile = dashboard?.profile;
  const effectiveCurriculum = profile?.curriculum || currentUser?.curriculum || studentCurriculum;
  const isIGCSE = studentCurriculum === 'igcse' || effectiveCurriculum === 'igcse' || effectiveCurriculum === 'a_level';
  const studentName = profile?.displayName || currentUser?.displayName || 'Student Scholar';
  const branchId = profile?.branchId || currentUser?.branchId;
  const branchLabel =
    branchId === 'allalpatti'
      ? 'Allalpatti, Darbhanga'
      : branchId === 'online-global'
      ? 'Global Online'
      : 'Sobhan, Darbhanga';
  const classLabel =
    profile?.classId ||
    currentUser?.classId ||
    (effectiveCurriculum === 'igcse'
      ? 'IGCSE Grade 10'
      : effectiveCurriculum === 'a_level'
      ? 'Cambridge A-Level'
      : effectiveCurriculum === 'icse'
      ? 'ICSE Class 10'
      : 'Class 12');
  const batchLabel = profile?.batchName || profile?.batchId || currentUser?.batchId || 'Unassigned';
  const studentMeta = isIGCSE
    ? `${classLabel} • ${branchLabel} (${timezone})`
    : `${classLabel} • Batch: ${batchLabel} • ${branchLabel}`;

  const getAccess = (key: FeatureKey) => {
    const serverRule = dashboard?.effectiveFeatures?.find((f) => f.featureKey === key);
    if (serverRule && !serverRule.visibleToStudent) {
      return {
        text: 'Restricted',
        cls: 'bg-light-error-container text-light-on-error-container',
        allowed: false,
        reason: serverRule.reason,
      };
    }
    const mergedGlobal = serverRule
      ? { ...featureAccess, [key]: serverRule.effectiveMode }
      : featureAccess;
    const resolved = resolveFeatureAccess({
      featureKey: key,
      globalConfig: mergedGlobal,
      grants: accessGrants,
      user: currentUser,
    });
    return {
      text: resolved.badgeText,
      cls: resolved.badgeClass,
      allowed: resolved.allowed,
      reason: serverRule?.reason || '',
    };
  };

  const att = dashboard?.attendanceSummary;
  const attendanceLabel =
    att && att.attendancePct !== null ? `${att.attendancePct}%` : loadingDashboard ? '...' : '0%';
  const attendanceSub =
    att && att.totalMarked > 0
      ? `${att.presentCount + att.lateCount} / ${att.totalMarked} Present`
      : 'No Sessions Marked';

  const fee = dashboard?.feeSummary;
  const feeDisplay = fee
    ? fee.feeDue > 0
      ? `₹${fee.feeDue.toLocaleString('en-IN')} Due`
      : fee.feeAmount > 0
      ? `₹${fee.feePaid.toLocaleString('en-IN')} Paid`
      : 'No Dues'
    : loadingDashboard
    ? '...'
    : '₹0';
  const feeSub = fee
    ? fee.latestReceiptNo
      ? `Receipt ${fee.latestReceiptNo}`
      : fee.feeStatus
    : 'Pending Sync';

  const nextLive = dashboard?.upcomingLiveClasses?.[0] || null;
  const timetableSlots = dashboard?.timetable || [];
  const studentAssignments = dashboard?.assignments || [];
  const effectiveAnnouncements = dashboard?.announcements || [];
  const dbVideoLectures = dashboard?.videoLectures || [];
  const dbStudyNotes = dashboard?.studyNotes || [];
  const dbExams = dashboard?.exams || [];
  const dbRecentAttempts = dashboard?.recentAttempts || [];
  const enrolledSubjects =
    profile?.subjects && profile.subjects.length > 0
      ? profile.subjects
      : profile?.subject
      ? [profile.subject]
      : [];
  const latestAttempt = dbRecentAttempts[0] || null;

  return (
    <div className="min-h-screen bg-light-surface-container-low flex justify-center">
      <div className="w-full max-w-md min-h-screen bg-light-surface border-x border-light-outline-variant/50 pb-24 flex flex-col">
        {/* Mobile Header */}
        <header className="sticky top-0 z-30 bg-light-primary text-light-on-primary px-4 py-3.5 flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-3 min-w-0">
            <SafeImage
              src={IMAGES.studentAvatar}
              alt={studentName}
              className="w-10 h-10 rounded-full object-cover border border-light-primary-container shrink-0"
              fallbackText={studentName.slice(0, 2).toUpperCase()}
            />
            <div className="min-w-0">
              <p className="font-title text-sm font-bold leading-tight truncate">{studentName}</p>
              <p className="text-[11px] text-light-primary-container/90 truncate">{studentMeta}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 print:hidden">
            <button
              type="button"
              onClick={() => setParentView((v) => !v)}
              className={`px-2.5 h-8 rounded-lg text-[10px] font-label font-bold cursor-pointer ${
                parentView
                  ? 'bg-light-tertiary text-light-on-tertiary'
                  : 'bg-light-on-primary/15 hover:bg-light-on-primary/25 text-light-on-primary'
              }`}
              title="Toggle Parent / Guardian Summary View"
            >
              {parentView ? 'Parent View' : 'Parent Summary'}
            </button>
            <button
              type="button"
              onClick={() => setShowNotifications((v) => !v)}
              className="w-9 h-9 rounded-lg bg-light-on-primary/10 hover:bg-light-on-primary/20 flex items-center justify-center relative cursor-pointer"
              aria-label="Toggle announcements"
            >
              <span className="material-symbols-outlined text-lg">notifications</span>
              {(unreadCount > 0 || effectiveAnnouncements.length > 0) && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-light-error text-white font-mono text-[9px] font-bold flex items-center justify-center">
                  {unreadCount > 0 ? unreadCount : effectiveAnnouncements.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="w-9 h-9 rounded-lg bg-light-on-primary/10 hover:bg-light-on-primary/20 flex items-center justify-center cursor-pointer"
              title="Sign out"
            >
              <span className="material-symbols-outlined text-lg">logout</span>
            </button>
          </div>
        </header>

        {showNotifications && (
          <div className="mx-4 mt-3 p-3.5 rounded-xl bg-light-primary-container/50 border border-light-secondary/30 text-xs space-y-2.5">
            <div className="flex items-center justify-between font-semibold text-light-primary">
              <span>Notifications ({unreadCount} unread)</span>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await markInAppNotificationsReadApi('all');
                      setUnreadCount(res.unreadCount);
                      setInAppNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
                    }}
                    className="text-[11px] font-bold text-light-secondary underline cursor-pointer"
                  >
                    Mark all read
                  </button>
                )}
                <button type="button" onClick={() => setShowNotifications(false)} className="underline cursor-pointer">
                  Close
                </button>
              </div>
            </div>
              {(inAppNotifications.length > 0 || (dashboard?.notifications?.items?.length || 0) > 0) ? (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {(inAppNotifications.length > 0
                    ? inAppNotifications
                    : dashboard?.notifications?.items || []
                  )
                    .slice(0, 6)
                    .map((n) => (
                      <div
                        key={n.notifId}
                        className={`p-2 rounded-lg border text-[11px] ${
                          n.isRead
                            ? 'bg-white/70 border-light-outline-variant/40 text-light-on-surface-variant'
                            : 'bg-white border-light-secondary/50 text-light-primary font-semibold'
                        }`}
                      >
                        <p>{n.title}</p>
                        <p className="font-normal text-[10px] mt-0.5">{n.body}</p>
                      </div>
                    ))}
                </div>
              ) : (
                <p className="text-light-on-surface">
                  {effectiveAnnouncements[0]?.title || 'No notifications right now.'}
                </p>
              )}
            </div>
          )}

        <main className="p-4 space-y-5">
          {/* Verified Scholar Identity Card */}
          <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <p className="font-mono font-bold text-light-primary truncate">
                  {profile?.studentId || currentUser?.studentId || 'ERI-SCHOLAR'}
                  {profile?.rollNo ? ` • Roll ${profile.rollNo}` : ''} •{' '}
                  {profile?.academicSession || currentUser?.academicSession || '2026-27'}
                </p>
                <p className="text-[11px] text-light-on-surface-variant truncate">
                  {profile?.phoneNumber || currentUser?.phoneNumber || profile?.email || currentUser?.email || 'Verified Student Account'}
                  {profile?.board ? ` • ${profile.board}` : ''}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full font-label text-[10px] font-bold shrink-0 ${
                  (profile?.admissionStatus || currentUser?.admissionStatus) === 'Admitted'
                    ? 'bg-success-container text-on-success-container'
                    : 'bg-light-primary-container text-light-on-primary-container'
                }`}
              >
                {profile?.admissionStatus || currentUser?.admissionStatus || 'Active'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-light-outline-variant/40">
              <span className="text-[10px] font-label uppercase text-light-on-surface-variant">Subjects:</span>
              {enrolledSubjects.length > 0 ? (
                enrolledSubjects.map((subj) => (
                  <span
                    key={subj}
                    className="px-2 py-0.5 rounded bg-light-surface-container text-[10px] font-semibold text-light-primary"
                  >
                    {subj}
                  </span>
                ))
              ) : (
                <span className="text-[11px] text-light-on-surface-variant">Will appear once assigned.</span>
              )}
            </div>
          </div>

          {parentView && (
            <section className="rounded-xl bg-light-secondary-container/35 border border-light-secondary/40 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <h2 className="font-title text-sm font-bold text-light-primary">
                  Parent &amp; Guardian Progress Summary
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-light-secondary text-light-on-secondary font-label text-[10px] font-bold">
                  Guardian View
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2.5 rounded-lg bg-light-surface-container-lowest">
                  <span className="text-[10px] text-light-on-surface-variant block">Guardian On Record</span>
                  <span className="font-semibold text-light-primary">{profile?.guardianName || 'Parent / Guardian'}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-light-surface-container-lowest">
                  <span className="text-[10px] text-light-on-surface-variant block">Batch &amp; Mentor</span>
                  <span className="font-semibold text-light-primary">
                    {batchLabel} • {dashboard?.batch?.teacherName || 'Assigned Faculty'}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-light-surface-container-lowest">
                  <span className="text-[10px] text-light-on-surface-variant block">Attendance Breakdown</span>
                  <span className="font-mono font-bold text-light-primary">
                    {att ? `${att.presentCount}P / ${att.lateCount}L / ${att.absentCount}A` : '0 Sessions'}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-light-surface-container-lowest">
                  <span className="text-[10px] text-light-on-surface-variant block">Fee Ledger Balance</span>
                  <span className="font-mono font-bold text-light-primary">
                    Paid ₹{(fee?.feePaid ?? 0).toLocaleString('en-IN')} • Due ₹{(fee?.feeDue ?? 0).toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Curriculum & Timezone Switcher */}
          <div className="bg-light-surface-container-lowest rounded-xl border border-light-outline-variant/60 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-label text-[11px] font-semibold text-light-on-surface-variant uppercase tracking-wider">
                Learning Track
              </span>
              <button
                type="button"
                onClick={() => navigate('international')}
                className="font-label text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
              >
                Open Desktop IGCSE View →
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 bg-light-surface-container p-1 rounded-lg">
              <button
                type="button"
                onClick={() => setStudentCurriculum('cbse')}
                className={`py-1.5 rounded-md font-label text-xs font-semibold cursor-pointer ${
                  !isIGCSE ? 'bg-light-primary text-light-on-primary' : 'text-light-on-surface-variant'
                }`}
              >
                Standard (CBSE / BSEB)
              </button>
              <button
                type="button"
                onClick={() => setStudentCurriculum('igcse')}
                className={`py-1.5 rounded-md font-label text-xs font-semibold cursor-pointer ${
                  isIGCSE ? 'bg-light-secondary text-light-on-secondary' : 'text-light-on-surface-variant'
                }`}
              >
                International (IGCSE)
              </button>
            </div>
            {isIGCSE && (
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs text-light-on-surface-variant">Time Zone:</span>
                <div className="flex gap-1">
                  {(['GST', 'GMT', 'SGT', 'EST'] as TimezoneCode[]).map((tz) => (
                    <button
                      key={tz}
                      type="button"
                      onClick={() => setTimezone(tz)}
                      className={`px-2 py-0.5 rounded font-mono text-[11px] cursor-pointer ${
                        timezone === tz
                          ? 'bg-light-primary text-light-on-primary'
                          : 'bg-light-surface-container text-light-on-surface-variant'
                      }`}
                    >
                      {tz}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Real KPI Strip */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-3.5">
              <p className="font-label text-xs text-light-on-surface-variant">Attendance</p>
              <p className="font-display text-2xl text-light-primary tabular-nums mt-1">{attendanceLabel}</p>
              <span
                className={`inline-block mt-1 px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${
                  att && att.attendancePct !== null && att.attendancePct < 75
                    ? 'bg-warning-container text-on-warning-container'
                    : 'bg-success-container text-on-success-container'
                }`}
              >
                {attendanceSub}
              </span>
            </div>
            <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-3.5">
              <p className="font-label text-xs text-light-on-surface-variant">Fee Status</p>
              <p className="font-display text-xl text-light-primary tabular-nums mt-1 truncate">{feeDisplay}</p>
              <span
                className={`inline-block mt-1 px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${
                  fee?.feeStatus === 'Paid'
                    ? 'bg-success-container text-on-success-container'
                    : fee?.feeStatus === 'Partial'
                    ? 'bg-warning-container text-on-warning-container'
                    : 'bg-light-surface-container text-light-on-surface-variant'
                }`}
              >
                {feeSub}
              </span>
            </div>
          </div>

          {/* Live Class Banner */}
          <div className="rounded-xl bg-light-primary text-light-on-primary p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="px-2.5 py-0.5 rounded-full bg-light-error text-light-on-error font-label text-[10px] font-bold uppercase tracking-wider">
                {nextLive ? nextLive.status : 'Live Classroom'}
              </span>
              <span className="font-mono text-xs text-light-primary-container">
                {nextLive ? nextLive.scheduledAt.slice(0, 16).replace('T', ' ') : isIGCSE ? timezone : 'IST'}
              </span>
            </div>
            <div>
              <h2 className="font-title text-base font-bold">
                {nextLive ? nextLive.title : `${classLabel} Interactive Classroom`}
              </h2>
              <p className="text-xs text-light-primary-container/90 mt-0.5">
                {nextLive
                  ? `${nextLive.teacherName} • ${nextLive.subject} • ${nextLive.durationMinutes}m`
                  : dashboard?.batch?.teacherName
                  ? `Batch Mentor: ${dashboard.batch.teacherName} • Whiteboard & Live Studio`
                  : 'Check upcoming scheduled live sessions or enter the classroom studio'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const acc = getAccess('live');
                  if (!acc.allowed) {
                    showToast(
                      acc.reason
                        ? `Live Classroom: ${acc.reason}`
                        : `Live Classroom is ${acc.text}. Contact Sobhan/Allalpatti office to activate.`
                    );
                    return;
                  }
                  navigate('classroom');
                }}
                className="flex-1 py-2 rounded-lg bg-light-surface-container-lowest text-light-primary font-label text-xs font-bold hover:bg-light-primary-container transition-colors cursor-pointer"
              >
                Join Live Classroom
              </button>
              <span className={`px-2 py-1 rounded text-[10px] font-label font-semibold ${getAccess('live').cls}`}>
                {getAccess('live').text}
              </span>
            </div>
          </div>

          {/* Batch Schedule & Timetable */}
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-title text-sm font-bold text-light-primary">Batch Schedule &amp; Timetable</h3>
              <span className="font-mono text-[11px] text-light-on-surface-variant">
                {isIGCSE ? timezone : 'IST (Darbhanga)'}
              </span>
            </div>
            {timetableSlots.length > 0 ? (
              <div className="space-y-2 text-xs">
                {timetableSlots.map((slot) => (
                  <div
                    key={slot.slotId}
                    className="flex items-center justify-between p-2.5 rounded-lg bg-light-surface-container-low"
                  >
                    <div>
                      <p className="font-semibold text-light-primary">
                        {slot.subject} ({slot.dayOfWeek})
                      </p>
                      <p className="text-light-on-surface-variant">
                        {slot.teacherName} {slot.roomOrLink ? `• ${slot.roomOrLink}` : ''}
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-light-secondary">
                      {slot.startTimeIst}–{slot.endTimeIst}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-light-surface-container-low text-xs text-light-on-surface-variant space-y-1">
                {dashboard?.batch?.scheduleSummary ? (
                  <>
                    <p className="font-semibold text-light-primary">
                      {dashboard.batch.name} ({dashboard.batch.board})
                    </p>
                    <p>{dashboard.batch.scheduleSummary}</p>
                  </>
                ) : (
                  <p>No timetable slots published for your batch yet.</p>
                )}
              </div>
            )}
          </section>

          {/* Quick Actions Grid */}
          <section className="space-y-2.5">
            <h3 className="font-title text-sm font-bold text-light-primary">Quick Learning Hub</h3>
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: 'Study Notes', icon: 'menu_book', key: 'notes' as FeatureKey, action: () => navigate('library') },
                { label: 'Online Exam', icon: 'quiz', key: 'tests' as FeatureKey, action: () => navigate('exam') },
                {
                  label: 'Assignments',
                  icon: 'assignment',
                  key: 'notes' as FeatureKey,
                  action: () => setShowAssignmentsModal(true),
                },
                { label: 'Recordings', icon: 'video_library', key: 'recordings' as FeatureKey, action: () => navigate('videos') },
                { label: 'Science Lab', icon: 'science', key: 'labs' as FeatureKey, action: () => navigate('science-lab') },
                { label: 'Video Lectures', icon: 'play_circle', key: 'videos' as FeatureKey, action: () => navigate('videos') },
              ].map((item) => {
                const badge = getAccess(item.key);
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      if (!badge.allowed && item.label !== 'Assignments') {
                        showToast(
                          badge.reason
                            ? `${item.label}: ${badge.reason}`
                            : `${item.label} is currently ${badge.text}.`
                        );
                        return;
                      }
                      item.action();
                    }}
                    className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/70 p-3.5 text-left hover:border-light-secondary transition-colors space-y-2 cursor-pointer"
                  >
                    <div className="flex items-center justify-between">
                      <span className="material-symbols-outlined text-2xl text-light-secondary">{item.icon}</span>
                      <span className={`px-1.5 py-0.5 rounded font-label text-[10px] font-semibold ${badge.cls}`}>
                        {badge.text}
                      </span>
                    </div>
                    <p className="font-title text-sm font-bold text-light-primary">{item.label}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Authorized Video Lectures (Real Database Records) */}
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-title text-sm font-bold text-light-primary">Authorized Video Lectures</h3>
              <button
                type="button"
                onClick={() => navigate('videos')}
                className="font-label text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
              >
                Open Library →
              </button>
            </div>
            {dbVideoLectures.length > 0 ? (
              <div className="space-y-2 text-xs">
                {dbVideoLectures.slice(0, 4).map((vid) => (
                  <div
                    key={vid.videoId}
                    className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-light-primary truncate">{vid.title}</p>
                      <p className="text-[10px] text-light-on-surface-variant truncate">
                        {vid.subject} • {vid.teacherName} • {vid.duration}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('videos')}
                      className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary text-[10px] font-semibold shrink-0 cursor-pointer"
                    >
                      Watch
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-light-on-surface-variant">No video lectures published for your batch yet.</p>
            )}
          </section>

          {/* Study Notes & Materials (Real Database Records) */}
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-title text-sm font-bold text-light-primary">Study Notes &amp; Materials</h3>
              <button
                type="button"
                onClick={() => navigate('library')}
                className="font-label text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
              >
                All Notes →
              </button>
            </div>
            {dbStudyNotes.length > 0 ? (
              <div className="space-y-2 text-xs">
                {dbStudyNotes.slice(0, 4).map((mat) => (
                  <div
                    key={mat.materialId}
                    className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-light-primary truncate">{mat.title}</p>
                      <p className="text-[10px] text-light-on-surface-variant truncate">
                        {mat.subject} • {mat.materialType}
                        {mat.chapter ? ` • ${mat.chapter}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('library')}
                      className="px-2.5 py-1 rounded border border-light-primary text-light-primary text-[10px] font-semibold shrink-0 cursor-pointer"
                    >
                      Open
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-light-on-surface-variant">No study notes published for your batch yet.</p>
            )}
          </section>

          {/* Tests & Results (Real Database Records) */}
          <section className="rounded-xl bg-light-tertiary-container/40 border border-light-tertiary/30 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-title text-sm font-bold text-light-primary flex items-center gap-1.5">
                <span className="material-symbols-outlined text-lg text-light-tertiary">fact_check</span>
                Tests &amp; CBT Results
              </span>
              <span className="px-2 py-0.5 rounded-full bg-light-tertiary text-light-on-tertiary font-label text-[10px] font-semibold">
                {latestAttempt && latestAttempt.maxScore > 0
                  ? `${Math.round((latestAttempt.totalScore / latestAttempt.maxScore) * 100)}% Latest CBT`
                  : `${dbExams.length} Scheduled`}
              </span>
            </div>
            {dbExams.length > 0 && (
              <div className="space-y-2 text-xs">
                {dbExams.slice(0, 3).map((ex) => (
                  <div
                    key={ex.examId}
                    className="p-2.5 rounded-lg bg-light-surface-container-lowest border border-light-outline-variant/50 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-light-primary truncate">{ex.title}</p>
                      <p className="text-[10px] text-light-on-surface-variant">
                        {ex.subject} • {ex.durationMinutes}m • {ex.totalMarks} marks
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('exam')}
                      className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary text-[10px] font-semibold shrink-0 cursor-pointer"
                    >
                      Start Test
                    </button>
                  </div>
                ))}
              </div>
            )}
            {dbRecentAttempts.length > 0 ? (
              <div className="space-y-1.5 text-xs">
                {dbRecentAttempts.slice(0, 3).map((attItem) => (
                  <div
                    key={attItem.attemptId}
                    className="p-2 rounded-lg bg-light-surface-container-lowest/80 flex items-center justify-between gap-2"
                  >
                    <span className="font-medium text-light-primary truncate">{attItem.examTitle}</span>
                    <span className="font-mono font-bold text-light-secondary shrink-0">
                      {attItem.totalScore}/{attItem.maxScore}
                    </span>
                  </div>
                ))}
              </div>
            ) : dbExams.length === 0 ? (
              <p className="text-xs text-light-on-surface-variant">No tests or exam results recorded yet.</p>
            ) : null}
            <button
              type="button"
              onClick={() => navigate('science-lab')}
              className="w-full py-2 rounded-lg bg-light-tertiary text-light-on-tertiary font-label text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
            >
              Launch Virtual Science Lab
            </button>
          </section>

          {/* Attendance History */}
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-title text-sm font-bold text-light-primary">Attendance History</h3>
              <span className="font-mono text-[11px] text-light-secondary font-semibold">{attendanceLabel}</span>
            </div>
            {att && att.recentRecords.length > 0 ? (
              <div className="space-y-1.5 max-h-48 overflow-y-auto text-xs">
                {att.recentRecords.map((rec) => (
                  <div
                    key={rec.recordId}
                    className="flex items-center justify-between p-2 rounded-lg bg-light-surface-container-low"
                  >
                    <div>
                      <p className="font-mono font-semibold text-light-primary">{rec.dateKey}</p>
                      <p className="text-[10px] text-light-on-surface-variant">
                        {rec.batchId}
                        {rec.remarks ? ` • ${rec.remarks}` : ''}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full font-label text-[10px] font-bold ${
                        rec.status === 'Present'
                          ? 'bg-success-container text-on-success-container'
                          : rec.status === 'Absent'
                          ? 'bg-light-error-container text-light-on-error-container'
                          : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {rec.status}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-light-on-surface-variant">No attendance sessions recorded yet.</p>
            )}
          </section>

          {/* Fee Ledger & Official Receipts */}
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-title text-sm font-bold text-light-primary">Fee Ledger &amp; Receipts</h3>
              <span className="font-mono text-[11px] text-light-on-surface-variant">
                Due ₹{(fee?.feeDue ?? 0).toLocaleString('en-IN')}
              </span>
            </div>
            {fee && fee.entries.length > 0 ? (
              <div className="space-y-2 text-xs">
                {fee.entries.map((entry) => (
                  <div
                    key={entry.ledgerId}
                    className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-light-primary truncate">{entry.billingLabel}</p>
                      <p className="text-[10px] text-light-on-surface-variant font-mono">
                        Paid ₹{entry.paidAmount.toLocaleString('en-IN')} / ₹{entry.netAmount.toLocaleString('en-IN')} •{' '}
                        {entry.status}
                      </p>
                    </div>
                    {entry.receiptNo ? (
                      <button
                        type="button"
                        disabled={loadingReceipt}
                        onClick={() => void openReceiptModal(entry.receiptNo!)}
                        className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary text-[10px] font-semibold shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {loadingReceipt ? '...' : 'View Receipt'}
                      </button>
                    ) : (
                      <span className="text-[10px] font-semibold text-light-outline shrink-0">{entry.status}</span>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-light-on-surface-variant">No fee invoices recorded yet.</p>
            )}
          </section>

          {/* Self-Service Password Management */}
          <ChangePasswordCard compact />

          {/* Announcements */}
          <section className="space-y-2.5">
            <h3 className="font-title text-sm font-bold text-light-primary">Institute Announcements</h3>
            <div className="space-y-2.5">
              {scheduledAnnouncements.map((a) => (
                <div
                  key={a.announcementId}
                  className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-3.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-label text-[10px] font-semibold text-light-secondary">
                      {a.pinned ? '📌 Pinned • ' : ''}
                      {a.category}
                    </span>
                    <span className="font-mono text-[10px] text-light-outline">
                      {a.eventDate ? `Event ${a.eventDate}` : a.createdAt.slice(0, 10)}
                    </span>
                  </div>
                  <p className="font-title text-sm font-bold text-light-primary">{a.title}</p>
                  <p className="text-xs text-light-on-surface-variant">{a.body}</p>
                </div>
              ))}
              {scheduledAnnouncements.length === 0 && effectiveAnnouncements.length === 0 ? (
                <p className="text-xs text-light-on-surface-variant">No announcements published yet.</p>
              ) : (
                effectiveAnnouncements.map((a) => (
                  <div
                    key={a.id}
                    className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-3.5 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-label text-[10px] font-semibold text-light-secondary">{a.target}</span>
                      <span className="font-mono text-[10px] text-light-outline">{a.date}</span>
                    </div>
                    <p className="font-title text-sm font-bold text-light-primary">{a.title}</p>
                    <p className="text-xs text-light-on-surface-variant">{a.body}</p>
                  </div>
                ))
              )}
            </div>
          </section>
        </main>

        {/* Interactive Assignments & Submission Modal */}
        {showAssignmentsModal && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl max-h-[85vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg text-light-primary">Batch Assignments</h3>
                <button
                  type="button"
                  onClick={() => setShowAssignmentsModal(false)}
                  className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
                >
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>
              <div className="space-y-3 text-xs">
                {dbAssignments.length > 0 ? (
                  dbAssignments.map((asg, idx) => {
                    const isEditing = activeAssignmentId === asg.assignmentId;
                    const mySub = asg.mySubmission;
                    return (
                      <div key={asg.assignmentId} className="p-3 rounded-xl bg-light-surface-container-low border border-light-outline-variant/40 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-bold text-light-primary">
                              {idx + 1}. {asg.title}
                            </p>
                            <p className="text-[11px] text-light-on-surface-variant">
                              {asg.subject} • Due {asg.dueDate} • Max {asg.maxMarks} marks
                            </p>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                              mySub?.status === 'graded'
                                ? 'bg-success-container text-on-success-container'
                                : mySub
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : 'bg-warning-container text-on-warning-container'
                            }`}
                          >
                            {mySub?.status === 'graded'
                              ? `Graded: ${mySub.marksAwarded}/${asg.maxMarks}`
                              : mySub
                              ? 'Submitted'
                              : 'Pending'}
                          </span>
                        </div>
                        {asg.description && <p className="text-[11px] text-light-on-surface">{asg.description}</p>}
                        {mySub?.teacherFeedback && (
                          <p className="p-2 rounded bg-success-container/50 text-on-success-container text-[11px]">
                            Faculty Feedback: {mySub.teacherFeedback}
                          </p>
                        )}
                        {!isEditing ? (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveAssignmentId(asg.assignmentId);
                              setSubmissionText(mySub?.submissionText || '');
                              setSubmissionUrl(mySub?.attachmentUrl || '');
                            }}
                            className="w-full py-1.5 rounded-lg border border-light-primary text-light-primary font-semibold hover:bg-light-primary hover:text-white transition-colors cursor-pointer"
                          >
                            {mySub ? 'Update Submission' : 'Submit Answer'}
                          </button>
                        ) : (
                          <div className="space-y-2 pt-1">
                            <textarea
                              rows={3}
                              value={submissionText}
                              onChange={(e) => setSubmissionText(e.target.value)}
                              placeholder="Write your solution steps or summary..."
                              className="w-full p-2 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                            />
                            <input
                              type="url"
                              value={submissionUrl}
                              onChange={(e) => setSubmissionUrl(e.target.value)}
                              placeholder="Optional Google Drive / PDF link..."
                              className="w-full h-8 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                            />
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setActiveAssignmentId(null)}
                                className="flex-1 py-1.5 rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={submittingAsg}
                                onClick={async () => {
                                  if (!submissionText.trim() && !submissionUrl.trim()) {
                                    showToast('Enter answer text or attachment link.');
                                    return;
                                  }
                                  setSubmittingAsg(true);
                                  try {
                                    const res = await submitAssignmentApi(asg.assignmentId, {
                                      submissionText: submissionText.trim(),
                                      attachmentUrl: submissionUrl.trim(),
                                    });
                                    setDbAssignments((prev) =>
                                      prev.map((item) =>
                                        item.assignmentId === asg.assignmentId
                                          ? { ...item, mySubmission: res.submission }
                                          : item
                                      )
                                    );
                                    setActiveAssignmentId(null);
                                    showToast('Assignment submitted for faculty review.');
                                  } catch (err) {
                                    showToast(err instanceof Error ? err.message : 'Submission failed.');
                                  } finally {
                                    setSubmittingAsg(false);
                                  }
                                }}
                                className="flex-1 py-1.5 rounded-lg bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer"
                              >
                                {submittingAsg ? 'Submitting...' : 'Submit Now'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : studentAssignments.length > 0 ? (
                  studentAssignments.map((asg, idx) => (
                    <div key={asg.assignmentId} className="p-3 rounded-lg bg-light-surface-container-low space-y-1">
                      <p className="font-bold text-light-primary">
                        {idx + 1}. {asg.title}
                      </p>
                      <p className="text-light-on-surface-variant">
                        {asg.subject} • Due {asg.dueDate || 'TBD'} • Status: {asg.submissionStatus}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="text-light-on-surface-variant p-3 rounded-lg bg-light-surface-container-low">
                    No assignments published for your batch yet.
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowAssignmentsModal(false)}
                className="w-full py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}

        {/* Printable Fee Receipt Modal */}
        {receiptData && (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0">
            <div className="w-full max-w-md rounded-2xl bg-white text-slate-900 p-6 space-y-4 shadow-2xl print:shadow-none print:rounded-none">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h3 className="font-display text-base font-bold text-light-primary">
                    {receiptInstitute?.name || 'EDUCATION REVOLUTION INSTITUTE'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {receiptInstitute?.tagline || 'Shape Your Future Today'} • Official Fee Receipt
                  </p>
                </div>
                <span className="font-mono text-xs font-bold text-light-primary">{receiptData.receiptNo}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Student</span>
                  <span className="font-bold">{receiptData.studentName}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Student ID / Branch</span>
                  <span className="font-mono">
                    {receiptData.studentId} ({receiptData.branchId})
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Fee Particular</span>
                  <span className="font-semibold">{receiptData.billingLabel}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Payment Method</span>
                  <span className="font-semibold">{receiptData.paymentMethod}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Amount Paid</span>
                  <span className="font-mono font-bold text-emerald-700">
                    ₹{receiptData.amountPaid.toLocaleString('en-IN')}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Remaining Balance</span>
                  <span className="font-mono font-bold">
                    ₹{receiptData.balanceAfter.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
              <p className="text-[10px] text-slate-500 font-mono">
                Issued At: {receiptData.issuedAt.slice(0, 19).replace('T', ' ')}
              </p>
              <div className="flex justify-end gap-2 pt-2 print:hidden">
                <button
                  type="button"
                  onClick={() => setReceiptData(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 rounded-lg bg-light-primary text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-sm">print</span>
                  <span>Print Receipt</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Mobile Bottom Navigation */}
        <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-md bg-light-surface-container-lowest border-t border-light-outline-variant/70 px-2 py-1.5 grid grid-cols-5 z-30 print:hidden">
          {[
            { label: 'Home', icon: 'home', active: true, action: () => {} },
            { label: 'Classes', icon: 'cast_for_education', active: false, action: () => navigate('classroom') },
            { label: 'Tests', icon: 'quiz', active: false, action: () => navigate('exam') },
            { label: 'Notes', icon: 'menu_book', active: false, action: () => navigate('library') },
            { label: 'Lab', icon: 'science', active: false, action: () => navigate('science-lab') },
          ].map((nav) => (
            <button
              key={nav.label}
              type="button"
              onClick={nav.action}
              className={`flex flex-col items-center py-1 rounded-md cursor-pointer ${
                nav.active ? 'text-light-primary font-bold' : 'text-light-on-surface-variant'
              }`}
            >
              <span className="material-symbols-outlined text-xl">{nav.icon}</span>
              <span className="font-label text-[10px]">{nav.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
};
