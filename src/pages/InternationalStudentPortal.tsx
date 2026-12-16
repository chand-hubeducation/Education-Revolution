import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { ChangePasswordCard } from '../components/ChangePasswordCard';
import { fetchFeeReceiptApi, fetchStudentDashboardApi } from '../services/apiService';
import { FeatureKey, FeeReceiptRecord, StudentDashboardPayload, TimezoneCode } from '../types';
import { resolveFeatureAccess } from '../services/accessService';
import { sendLiveClassroomMessage, subscribeLiveMessages } from '../services/dbService';

type IntlTab = 'dashboard' | 'notes' | 'tests' | 'live' | 'labs' | 'lectures' | 'signin';

const TZ_MAP: Record<TimezoneCode, { city: string }> = {
  GST: { city: 'Dubai / UAE' },
  GMT: { city: 'London / UK' },
  SGT: { city: 'Singapore' },
  EST: { city: 'New York / US' },
};

export const InternationalStudentPortal: React.FC = () => {
  const {
    navigate,
    currentUser,
    signOut,
    timezone,
    setTimezone,
    launchSimulation,
    featureAccess,
    accessGrants,
    videoProgress,
    showToast,
  } = useApp();
  const [activeTab, setActiveTab] = useState<IntlTab>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [dashboard, setDashboard] = useState<StudentDashboardPayload | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);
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

  // Notes & PDFs tab filters + viewer
  const [noteQuery, setNoteQuery] = useState('');
  const [noteSubject, setNoteSubject] = useState('All');
  const [selectedPdfId, setSelectedPdfId] = useState('');
  const [pdfPage, setPdfPage] = useState(1);

  // Live Classroom Q&A backed by Firestore
  const [qaMessages, setQaMessages] = useState<Array<{ id?: string; sender: string; text: string }>>([]);
  const [qaInput, setQaInput] = useState('');

  // Recorded Lectures tab
  const [selectedVideoId, setSelectedVideoId] = useState('');

  useEffect(() => {
    let active = true;
    if (!currentUser) {
      setDashboard(null);
      return;
    }
    setLoadingDashboard(true);
    fetchStudentDashboardApi()
      .then((data) => {
        if (!active) return;
        setDashboard(data);
        if (data.studyNotes && data.studyNotes.length > 0) {
          setSelectedPdfId((prev) => prev || data.studyNotes![0].materialId);
        }
        if (data.videoLectures && data.videoLectures.length > 0) {
          setSelectedVideoId((prev) => prev || data.videoLectures![0].videoId);
        }
      })
      .catch(() => {
        // Graceful fallback
      })
      .finally(() => {
        if (active) setLoadingDashboard(false);
      });
    return () => {
      active = false;
    };
  }, [currentUser?.uid, currentUser?.studentId]);

  useEffect(() => {
    if (!currentUser?.emailVerified) return;
    const unsub = subscribeLiveMessages('global-igcse-bio', (docs) => {
      if (docs.length > 0) setQaMessages(docs);
    });
    return () => unsub();
  }, [currentUser]);

  const dbStudyNotes = dashboard?.studyNotes || [];
  const filteredNotes = dbStudyNotes.filter((m) => {
    const matchQ =
      m.title.toLowerCase().includes(noteQuery.toLowerCase()) ||
      m.subject.toLowerCase().includes(noteQuery.toLowerCase());
    const matchS = noteSubject === 'All' || m.subject === noteSubject;
    return matchQ && matchS;
  });

  const selectedPdf = dbStudyNotes.find((m) => m.materialId === selectedPdfId) || filteredNotes[0] || null;
  const dbVideos = dashboard?.videoLectures || [];
  const activeIntlVideo = dbVideos.find((v) => v.videoId === selectedVideoId) || dbVideos[0] || null;
  const tzData = TZ_MAP[timezone];

  const getIntlAccess = (key: FeatureKey) => {
    const serverRule = dashboard?.effectiveFeatures?.find((f) => f.featureKey === key);
    if (serverRule && !serverRule.visibleToStudent) {
      return {
        allowed: false,
        badgeText: 'Restricted',
        badgeClass: 'bg-light-error-container text-light-on-error-container',
      };
    }
    const mergedGlobal = serverRule ? { ...featureAccess, [key]: serverRule.effectiveMode } : featureAccess;
    return resolveFeatureAccess({
      featureKey: key,
      globalConfig: mergedGlobal,
      grants: accessGrants,
      user: currentUser,
    });
  };
  const notesAccess = getIntlAccess('notes');

  const att = dashboard?.attendanceSummary;
  const attDisplay =
    att && att.attendancePct !== null ? `${att.attendancePct}%` : loadingDashboard ? '...' : '0%';
  const attSub =
    att && att.totalMarked > 0
      ? `${att.presentCount + att.lateCount} / ${att.totalMarked} Live Sessions`
      : 'No Sessions Marked';

  const attempts = dashboard?.recentAttempts || [];
  const scoredAttempts = attempts.filter((a) => a.maxScore > 0);
  const avgPct =
    scoredAttempts.length > 0
      ? Math.round(
          scoredAttempts.reduce((acc, a) => acc + (a.totalScore / a.maxScore) * 100, 0) / scoredAttempts.length
        )
      : null;

  const subjectStatsMap = new Map<string, { sumPct: number; count: number }>();
  for (const a of scoredAttempts) {
    const subj = a.subject || 'General';
    const cur = subjectStatsMap.get(subj) || { sumPct: 0, count: 0 };
    cur.sumPct += (a.totalScore / a.maxScore) * 100;
    cur.count += 1;
    subjectStatsMap.set(subj, cur);
  }
  const subjectMasteryRows = Array.from(subjectStatsMap.entries()).map(([subject, stat]) => ({
    subject,
    pct: Math.round(stat.sumPct / stat.count),
  }));

  const profile = dashboard?.profile;
  const upcomingLive = dashboard?.upcomingLiveClasses || [];
  const timetableSlots = dashboard?.timetable || [];
  const mentorName = dashboard?.batch?.teacherName || 'Assigned Faculty Mentor';
  const showChandPhoto = mentorName.toLowerCase().includes('chand');

  const handleSendQa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qaInput.trim() || !currentUser) return;
    const text = qaInput.trim();
    setQaInput('');
    try {
      await sendLiveClassroomMessage('global-igcse-bio', currentUser.uid, currentUser.displayName, text);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to send Q&A message.');
    }
  };

  return (
    <div className="min-h-screen flex bg-light-background text-light-on-background">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-light-primary text-light-on-primary flex flex-col justify-between transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="p-5 flex items-center gap-3 border-b border-light-on-primary/15">
            <SafeImage
              src={IMAGES.logo}
              alt="Education Revolution Institute Logo"
              className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <p className="font-display text-sm leading-tight">ERI Global Portal</p>
              <p className="text-[11px] text-light-primary-container/80">IGCSE • A-Level • IB</p>
            </div>
          </div>

          <nav className="p-3 space-y-1">
            {[
              { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
              { id: 'notes', label: 'Notes & PDFs', icon: 'menu_book' },
              { id: 'tests', label: 'Test Series', icon: 'quiz' },
              { id: 'live', label: 'Live Classroom', icon: 'cast_for_education' },
              { id: 'labs', label: 'Science Labs', icon: 'science' },
              { id: 'lectures', label: 'Recorded Lectures', icon: 'play_circle' },
              { id: 'signin', label: 'Global Sign In', icon: 'public' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id as IntlTab);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg font-label text-xs font-semibold transition-colors cursor-pointer ${
                  activeTab === item.id
                    ? 'bg-light-secondary text-light-on-secondary'
                    : 'text-light-primary-container hover:bg-light-on-primary/10'
                }`}
              >
                <span className="material-symbols-outlined text-lg">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-light-on-primary/15 space-y-2">
          <button
            type="button"
            onClick={() => navigate('student')}
            className="w-full py-2 px-3 rounded-lg bg-light-on-primary/10 hover:bg-light-on-primary/20 text-xs font-label font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-sm">swap_horiz</span>
            <span>Standard Portal (CBSE)</span>
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full py-2 px-3 rounded-lg text-xs font-label text-light-primary-container hover:text-light-on-primary flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-sm">logout</span>
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="lg:hidden p-2 rounded-md border border-light-outline-variant text-light-primary cursor-pointer"
              aria-label="Toggle sidebar"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-lg text-light-primary truncate">
                  Welcome, {profile?.displayName || currentUser?.displayName || 'International Scholar'}
                </h1>
                {(profile?.admissionStatus || currentUser?.admissionStatus) && (
                  <span className="px-2 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-label text-[10px] font-bold">
                    {profile?.admissionStatus || currentUser?.admissionStatus}
                  </span>
                )}
              </div>
              <p className="text-xs text-light-on-surface-variant truncate">
                {profile?.studentId || currentUser?.studentId ? `${profile?.studentId || currentUser?.studentId} • ` : ''}
                {profile?.board || (currentUser?.curriculum === 'a_level' ? 'Cambridge A-Level' : 'Cambridge IGCSE')} •{' '}
                {profile?.academicSession || currentUser?.academicSession || '2026-27'} •{' '}
                {profile?.city ? `${profile.city}, ${profile.country}` : `${tzData.city} (${timezone})`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => setParentView((v) => !v)}
              className={`h-9 px-3 rounded-md text-xs font-label font-semibold cursor-pointer ${
                parentView
                  ? 'bg-light-tertiary text-light-on-tertiary'
                  : 'border border-light-outline-variant bg-light-surface text-light-primary hover:bg-light-surface-container'
              }`}
            >
              {parentView ? 'Parent View Active' : 'Parent Summary View'}
            </button>
            <span className="font-label text-xs text-light-on-surface-variant hidden sm:inline">Time Zone:</span>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value as TimezoneCode)}
              className="h-9 px-2.5 rounded-md border border-light-outline-variant bg-light-surface font-mono text-xs text-light-primary"
            >
              <option value="GST">GST (Dubai +04:00)</option>
              <option value="GMT">GMT (London +00:00)</option>
              <option value="SGT">SGT (Singapore +08:00)</option>
              <option value="EST">EST (New York -05:00)</option>
            </select>
          </div>
        </header>

        <main className="p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-6">
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">Global Attendance</p>
                  <p className="font-display text-2xl text-light-primary tabular-nums mt-1">{attDisplay}</p>
                  <span className="text-[11px] text-success font-semibold">{attSub}</span>
                </div>
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">CBT Exam Average</p>
                  <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
                    {avgPct !== null ? `${avgPct}%` : '—'}
                  </p>
                  <span className="text-[11px] text-light-secondary font-semibold">
                    {scoredAttempts.length > 0 ? `${scoredAttempts.length} Attempt(s) Recorded` : 'No CBT Attempts Yet'}
                  </span>
                </div>
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">Notes &amp; PDFs</p>
                  <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
                    {dashboard?.resourceCounts.materialsCount ?? 0} Packs
                  </p>
                  <span className={`inline-block mt-1 px-2 py-0.5 rounded font-label text-[10px] font-semibold ${notesAccess.badgeClass}`}>
                    {notesAccess.badgeText}
                  </span>
                </div>
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">Fee Summary</p>
                  <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
                    {dashboard?.feeSummary
                      ? dashboard.feeSummary.feeDue > 0
                        ? `₹${dashboard.feeSummary.feeDue.toLocaleString('en-IN')} Due`
                        : 'Cleared'
                      : `${Object.keys(videoProgress).length} Tracked`}
                  </p>
                  <span className="text-[11px] text-light-tertiary font-semibold">
                    {dashboard?.feeSummary?.latestReceiptNo || dashboard?.feeSummary?.feeStatus || 'Synced'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-title text-base font-bold text-light-primary">
                      Live &amp; Batch Schedule ({timezone} Local View)
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('live')}
                      className="text-xs font-label font-semibold text-light-secondary hover:underline cursor-pointer"
                    >
                      Enter Live Classroom →
                    </button>
                  </div>
                  {upcomingLive.length === 0 && timetableSlots.length === 0 ? (
                    <div className="p-4 rounded-lg bg-light-surface-container-low text-xs text-light-on-surface-variant">
                      {dashboard?.batch?.scheduleSummary
                        ? `${dashboard.batch.name}: ${dashboard.batch.scheduleSummary}`
                        : 'No live sessions or timetable slots scheduled yet for your global batch.'}
                    </div>
                  ) : (
                    <div className="space-y-3 text-sm">
                      {upcomingLive.map((cls) => (
                        <div
                          key={cls.sessionId}
                          className="p-3.5 rounded-lg bg-light-primary-container/35 border border-light-primary-container flex items-center justify-between gap-3"
                        >
                          <div>
                            <p className="font-bold text-light-primary">{cls.title}</p>
                            <p className="text-xs text-light-on-surface-variant">
                              {cls.teacherName} • {cls.subject} • {cls.status}
                            </p>
                          </div>
                          <span className="font-mono text-xs font-bold text-light-secondary shrink-0">
                            {cls.scheduledAt.slice(0, 16).replace('T', ' ')}
                          </span>
                        </div>
                      ))}
                      {timetableSlots.map((slot) => (
                        <div
                          key={slot.slotId}
                          className="p-3.5 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-3"
                        >
                          <div>
                            <p className="font-bold text-light-primary">
                              {slot.subject} ({slot.dayOfWeek})
                            </p>
                            <p className="text-xs text-light-on-surface-variant">{slot.teacherName}</p>
                          </div>
                          <span className="font-mono text-xs font-semibold text-light-primary shrink-0">
                            {slot.startTimeIst}–{slot.endTimeIst} IST
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Global Mentor */}
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <span className="px-2.5 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-label text-[11px] font-semibold">
                      Assigned Global Batch
                    </span>
                    <div className="flex items-center gap-3">
                      <SafeImage
                        src={showChandPhoto ? IMAGES.chandSir : IMAGES.logo}
                        alt={mentorName}
                        className="w-11 h-11 rounded-full object-cover object-top border border-light-outline-variant shrink-0"
                        fallbackText={mentorName.slice(0, 2).toUpperCase()}
                      />
                      <div>
                        <p className="font-title text-sm font-bold text-light-primary">{mentorName}</p>
                        <p className="text-xs text-light-on-surface-variant">
                          {dashboard?.batch?.name || 'Global Online Academy'} • {profile?.board || 'IGCSE / A-Level'}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-light-on-surface-variant">
                      1-on-1 doubt resolution slot available after every live session via interactive whiteboard.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('classroom')}
                    className="w-full py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary transition-colors cursor-pointer"
                  >
                    Launch Full Live Studio
                  </button>
                </div>
              </div>

              {parentView && (
                <div className="rounded-xl bg-light-secondary-container/35 border border-light-secondary/40 p-5 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <h2 className="font-title text-base font-bold text-light-primary">
                      Parent &amp; Guardian Academic Overview
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full bg-light-secondary text-light-on-secondary font-label text-[10px] font-bold">
                      Guardian Mode
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-lg bg-light-surface-container-lowest">
                      <span className="text-[10px] text-light-on-surface-variant block">Guardian</span>
                      <span className="font-bold text-light-primary">{profile?.guardianName || 'Registered Guardian'}</span>
                    </div>
                    <div className="p-3 rounded-lg bg-light-surface-container-lowest">
                      <span className="text-[10px] text-light-on-surface-variant block">Mentor &amp; Batch</span>
                      <span className="font-bold text-light-primary">
                        {mentorName} ({dashboard?.batch?.name || profile?.batchId || 'Global'})
                      </span>
                    </div>
                    <div className="p-3 rounded-lg bg-light-surface-container-lowest">
                      <span className="text-[10px] text-light-on-surface-variant block">Session Attendance</span>
                      <span className="font-mono font-bold text-light-primary">
                        {att ? `${att.presentCount}P / ${att.lateCount}L / ${att.absentCount}A` : '0 Sessions'}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg bg-light-surface-container-lowest">
                      <span className="text-[10px] text-light-on-surface-variant block">Fee Ledger Summary</span>
                      <span className="font-mono font-bold text-light-primary">
                        Paid ₹{(dashboard?.feeSummary?.feePaid ?? 0).toLocaleString('en-IN')} • Due ₹
                        {(dashboard?.feeSummary?.feeDue ?? 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-title text-base font-bold text-light-primary">Attendance History</h2>
                    <span className="font-mono text-xs font-bold text-light-secondary">{attDisplay}</span>
                  </div>
                  {att && att.recentRecords.length > 0 ? (
                    <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
                      {att.recentRecords.map((rec) => (
                        <div
                          key={rec.recordId}
                          className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between"
                        >
                          <div>
                            <p className="font-mono font-bold text-light-primary">{rec.dateKey}</p>
                            <p className="text-[11px] text-light-on-surface-variant">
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
                    <p className="text-xs text-light-on-surface-variant">No attendance sessions marked yet.</p>
                  )}
                </div>

                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-title text-base font-bold text-light-primary">Fee Ledger &amp; Receipts</h2>
                    <span className="font-mono text-xs text-light-on-surface-variant">
                      Due ₹{(dashboard?.feeSummary?.feeDue ?? 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  {dashboard?.feeSummary && dashboard.feeSummary.entries.length > 0 ? (
                    <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
                      {dashboard.feeSummary.entries.map((entry) => (
                        <div
                          key={entry.ledgerId}
                          className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-light-primary truncate">{entry.billingLabel}</p>
                            <p className="text-[11px] text-light-on-surface-variant font-mono">
                              Paid ₹{entry.paidAmount.toLocaleString('en-IN')} / ₹{entry.netAmount.toLocaleString('en-IN')} •{' '}
                              {entry.status}
                            </p>
                          </div>
                          {entry.receiptNo ? (
                            <button
                              type="button"
                              disabled={loadingReceipt}
                              onClick={() => void openReceiptModal(entry.receiptNo!)}
                              className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary text-[11px] font-semibold shrink-0 cursor-pointer disabled:opacity-60"
                            >
                              {loadingReceipt ? '...' : 'View Receipt'}
                            </button>
                          ) : (
                            <span className="text-[11px] font-semibold text-light-outline shrink-0">
                              {entry.status}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-light-on-surface-variant">No fee invoices recorded yet.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'notes' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 space-y-4">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={noteQuery}
                    onChange={(e) => setNoteQuery(e.target.value)}
                    placeholder="Search notes & study packs..."
                    className="flex-1 h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest text-sm"
                  />
                  <select
                    value={noteSubject}
                    onChange={(e) => setNoteSubject(e.target.value)}
                    className="h-10 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest text-xs"
                  >
                    <option value="All">All Subjects</option>
                    <option value="Biology">Biology</option>
                    <option value="Chemistry">Chemistry</option>
                    <option value="Physics">Physics</option>
                    <option value="Mathematics">Mathematics</option>
                  </select>
                </div>
                <div className="space-y-2.5">
                  {filteredNotes.length === 0 ? (
                    <div className="p-4 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-xs text-light-on-surface-variant">
                      No study notes published for your curriculum yet.
                    </div>
                  ) : (
                    filteredNotes.map((m) => (
                      <button
                        key={m.materialId}
                        type="button"
                        onClick={() => {
                          setSelectedPdfId(m.materialId);
                          setPdfPage(1);
                        }}
                        className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                          selectedPdf?.materialId === m.materialId
                            ? 'bg-light-primary-container/40 border-light-secondary'
                            : 'bg-light-surface-container-lowest border-light-outline-variant/60 hover:bg-light-surface-container-low'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] font-label mb-1">
                          <span className="text-light-secondary font-semibold">{m.subject} • {m.classLevel}</span>
                          <span className="font-mono text-light-outline">{m.materialType}</span>
                        </div>
                        <p className="font-title text-sm font-bold text-light-primary">{m.title}</p>
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div className="lg:col-span-7 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/70 p-5 flex flex-col justify-between gap-4">
                {selectedPdf ? (
                  <>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between border-b border-light-outline-variant/50 pb-3">
                        <div>
                          <p className="font-title text-base font-bold text-light-primary">{selectedPdf.title}</p>
                          <p className="text-xs text-light-on-surface-variant">
                            {selectedPdf.subject} • {selectedPdf.pages ? `${selectedPdf.pages} Pages` : selectedPdf.materialType}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => navigate('library')}
                          className="px-3 py-1.5 rounded-md bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
                        >
                          Open in Library
                        </button>
                      </div>
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 p-6 min-h-64 space-y-3">
                        <div className="flex items-center justify-between font-mono text-xs text-light-outline">
                          <span>ERI DIGITAL READER • PAGE {pdfPage}</span>
                          <span>{selectedPdf.board} TRACK</span>
                        </div>
                        <p className="text-sm text-light-on-surface leading-relaxed">
                          {selectedPdf.chapter
                            ? `Chapter: ${selectedPdf.chapter}. Open the full Digital Library to read or download ${selectedPdf.title}.`
                            : `Open the Digital Library to access ${selectedPdf.title} for ${selectedPdf.subject}.`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => setPdfPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 rounded border border-light-outline-variant text-xs font-semibold cursor-pointer"
                      >
                        Prev Page
                      </button>
                      <span className="font-mono text-xs">Page {pdfPage}</span>
                      <button
                        type="button"
                        onClick={() => setPdfPage((p) => p + 1)}
                        className="px-3 py-1.5 rounded border border-light-outline-variant text-xs font-semibold cursor-pointer"
                      >
                        Next Page
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="p-6 text-center space-y-3">
                    <p className="text-sm font-semibold text-light-primary">Study Materials Library</p>
                    <p className="text-xs text-light-on-surface-variant">
                      No notes assigned yet, or open the full Digital Library to browse authorized curriculum packs.
                    </p>
                    <button
                      type="button"
                      onClick={() => navigate('library')}
                      className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
                    >
                      Open Digital Library
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'tests' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
                <h2 className="font-title text-base font-bold text-light-primary">Assigned CBT Exams &amp; Mocks</h2>
                <div className="space-y-3 text-sm">
                  {(dashboard?.exams || []).length === 0 ? (
                    <div className="p-4 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-3">
                      <div>
                        <p className="font-bold text-light-primary">Open Online Examination Portal</p>
                        <p className="text-xs text-light-on-surface-variant">
                          Practice or take scheduled CBT assessments for your curriculum.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('exam')}
                        className="px-3.5 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
                      >
                        Open CBT
                      </button>
                    </div>
                  ) : (
                    dashboard!.exams.map((ex) => (
                      <div key={ex.examId} className="p-4 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-3">
                        <div>
                          <p className="font-bold text-light-primary">{ex.title}</p>
                          <p className="text-xs text-light-on-surface-variant">
                            {ex.subject} • {ex.mode} • {ex.durationMinutes} min • {ex.totalMarks} marks
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => navigate('exam')}
                          className="px-3.5 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
                        >
                          Start Exam
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
                <h2 className="font-title text-base font-bold text-light-primary">Subject Mastery Analytics</h2>
                {subjectMasteryRows.length === 0 ? (
                  <p className="text-xs text-light-on-surface-variant">
                    No CBT exam attempts recorded yet. Complete an exam to view subject-wise mastery percentages.
                  </p>
                ) : (
                  subjectMasteryRows.map((row) => (
                    <div key={row.subject} className="space-y-1.5">
                      <div className="flex justify-between text-xs font-semibold">
                        <span>{row.subject}</span>
                        <span className="font-mono text-light-secondary">{row.pct}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-light-surface-container overflow-hidden">
                        <div className="h-full bg-light-secondary rounded-full" style={{ width: `${row.pct}%` }} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {activeTab === 'live' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-title text-base font-bold text-light-primary">
                    Interactive Biology Whiteboard Feed
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('classroom')}
                    className="px-3.5 py-1.5 rounded-md bg-light-secondary text-light-on-secondary font-label text-xs font-semibold cursor-pointer"
                  >
                    Open Full Classroom Studio
                  </button>
                </div>
                <SafeImage
                  src={IMAGES.whiteboardBio}
                  alt="Interactive Biology Whiteboard"
                  className="w-full max-h-72 object-cover rounded-lg border border-light-outline-variant/40"
                  fallbackText="Interactive Whiteboard"
                />
              </div>

              <div className="lg:col-span-4 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 flex flex-col justify-between gap-3">
                <div className="space-y-3">
                  <h3 className="font-title text-sm font-bold text-light-primary">Live Class Q&amp;A</h3>
                  <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
                    {qaMessages.map((msg, i) => (
                      <div key={i} className="p-2.5 rounded-lg bg-light-surface-container-low">
                        <p className="font-bold text-light-primary">{msg.sender}</p>
                        <p className="text-light-on-surface mt-0.5">{msg.text}</p>
                      </div>
                    ))}
                  </div>
                </div>
                <form onSubmit={handleSendQa} className="flex gap-2">
                  <input
                    type="text"
                    value={qaInput}
                    onChange={(e) => setQaInput(e.target.value)}
                    placeholder="Ask mentor..."
                    className="flex-1 h-9 px-3 rounded-md border border-light-outline-variant text-xs"
                  />
                  <button
                    type="submit"
                    className="px-3 rounded-md bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
                  >
                    Send
                  </button>
                </form>
              </div>
            </div>
          )}

          {activeTab === 'labs' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {[
                {
                  id: 'sim-1',
                  subject: 'Physics 3D Lab',
                  title: '3D Solenoid & Magnetic Field Lines',
                  desc: 'Adjust coil current and inspect axial magnetic flux vectors.',
                },
                {
                  id: 'sim-5',
                  subject: 'Chemistry 3D Lab',
                  title: 'H₂O Polar Covalent Bonding (104.5°)',
                  desc: 'Rotate sp³ oxygen orbitals and hydrogen dipole geometry.',
                },
                {
                  id: 'sim-9',
                  subject: 'Biology 3D Lab',
                  title: '3D Eukaryotic Cell & Organelles',
                  desc: 'Explore Mitochondria, Nucleus & Golgi Apparatus in 3D.',
                },
              ].map((lab) => (
                <div
                  key={lab.id}
                  className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <span className="px-2.5 py-0.5 rounded-full bg-light-tertiary-container text-light-on-tertiary-container font-label text-[11px] font-semibold">
                      {lab.subject}
                    </span>
                    <h3 className="font-title text-base font-bold text-light-primary">{lab.title}</h3>
                    <p className="text-xs text-light-on-surface-variant">{lab.desc}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => launchSimulation(lab.id)}
                    className="w-full py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary cursor-pointer"
                  >
                    Launch 3D Simulation
                  </button>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'lectures' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {activeIntlVideo ? (
                <>
                  <div className="lg:col-span-7 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 overflow-hidden">
                    <div className="relative bg-dark-surface">
                      <SafeImage
                        src={IMAGES.whiteboardBio}
                        alt={activeIntlVideo.title}
                        className="w-full h-72 object-cover opacity-85"
                        fallbackText="Lecture Video"
                      />
                      <button
                        type="button"
                        onClick={() => navigate('videos')}
                        className="absolute inset-0 m-auto w-14 h-14 rounded-full bg-light-primary/90 text-light-on-primary flex items-center justify-center shadow-lg hover:scale-105 transition-transform cursor-pointer"
                        aria-label="Open full video player"
                      >
                        <span className="material-symbols-outlined text-3xl">play_arrow</span>
                      </button>
                    </div>
                    <div className="p-5 space-y-2">
                      <span className="font-label text-xs font-semibold text-light-secondary">
                        {activeIntlVideo.subject} • {activeIntlVideo.teacherName}
                      </span>
                      <h3 className="font-title text-lg font-bold text-light-primary">{activeIntlVideo.title}</h3>
                      <p className="text-xs text-light-on-surface-variant">
                        {activeIntlVideo.duration} • {activeIntlVideo.board}
                      </p>
                    </div>
                  </div>

                  <div className="lg:col-span-5 space-y-2.5">
                    {dbVideos.map((v) => (
                      <button
                        key={v.videoId}
                        type="button"
                        onClick={() => setSelectedVideoId(v.videoId)}
                        className={`w-full text-left p-3.5 rounded-xl border cursor-pointer ${
                          activeIntlVideo.videoId === v.videoId
                            ? 'bg-light-primary-container/40 border-light-secondary'
                            : 'bg-light-surface-container-lowest border-light-outline-variant/60'
                        }`}
                      >
                        <p className="font-title text-sm font-bold text-light-primary">{v.title}</p>
                        <p className="text-xs text-light-on-surface-variant mt-1">
                          {v.subject} • {v.duration} • {v.teacherName}
                        </p>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="lg:col-span-12 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 text-center space-y-3">
                  <p className="text-sm font-semibold text-light-primary">Recorded Video Lectures</p>
                  <p className="text-xs text-light-on-surface-variant">
                    No recorded lectures published for your batch yet. Open the Video Portal to check full curriculum recordings.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate('videos')}
                    className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
                  >
                    Open Video Portal
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTab === 'signin' && (
            <div className="max-w-2xl mx-auto space-y-5">
              <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant p-6 space-y-4">
                <h2 className="font-display text-xl text-light-primary">Global Student Session &amp; Credentials</h2>
                <p className="text-xs text-light-on-surface-variant">
                  Signed in as <strong>{currentUser?.displayName || 'International Scholar'}</strong> (
                  {currentUser?.studentId ? `${currentUser.studentId} • ` : ''}
                  {currentUser?.email || currentUser?.phoneNumber || 'Verified Global Account'}). Admission status:{' '}
                  <strong>{currentUser?.admissionStatus || 'Active'}</strong> • Timezone: <strong>{timezone}</strong>.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => navigate('student')}
                    className="px-4 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
                  >
                    Switch to Standard Mobile Portal
                  </button>
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="px-4 py-2 rounded-md border border-light-outline-variant font-label text-xs font-semibold cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              </div>

              <ChangePasswordCard />
            </div>
          )}
        </main>
      </div>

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
    </div>
  );
};
