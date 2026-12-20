import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { ChangePasswordCard } from '../components/ChangePasswordCard';
import { ActiveSessionsCard } from '../components/ActiveSessionsCard';
import { isAdminOrManagerRole } from '../services/authService';
import {
  createAnnouncementV2Api,
  createAssignmentApi,
  createTimetableSlotApi,
  deleteAssignmentApi,
  deleteTimetableSlotApi,
  fetchAssignmentsApi,
  fetchAssignmentSubmissionsApi,
  fetchAttendanceApi,
  fetchAttendanceReportApi,
  fetchTeacherDashboardApi,
  fetchTimetableApi,
  generateQuestionsWithAI,
  gradeAssignmentSubmissionApi,
  saveAttendanceApi,
} from '../services/apiService';
import {
  AssignmentSubmissionRecord,
  AssignmentV2Record,
  AttendanceReportPayload,
  QuestionBankItem,
  TeacherDashboardPayload,
  TimetableSlotRecord,
} from '../types';
import { downloadCsvFile } from '../utils/csvExport';

type AttStatus = 'Present' | 'Absent' | 'Late' | 'Excused';

interface RosterAttendanceRow {
  studentId: string;
  studentUid?: string | null;
  studentName: string;
  rollNo: string;
  batchId: string;
  status: AttStatus;
}

export const TeacherPortal: React.FC = () => {
  const { navigate, currentUser, signOut, addAnnouncement, assignments, addAssignment, saveQuestion, showToast } =
    useApp();
  const facultyName = currentUser?.displayName || 'Faculty Member';
  const facultySubtitle = currentUser?.subject || 'Authorized ERI Faculty';

  const [dashboard, setDashboard] = useState<TeacherDashboardPayload | null>(null);
  const [loadingDash, setLoadingDash] = useState(false);
  const [selectedBatch, setSelectedBatch] = useState<string>('all');
  const [dateKey, setDateKey] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [attendanceMap, setAttendanceMap] = useState<Record<string, AttStatus>>({});
  const [savingAtt, setSavingAtt] = useState(false);
  const [attViewMode, setAttViewMode] = useState<'mark' | 'report'>('mark');
  const [attReportMonth, setAttReportMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [attReportFrom, setAttReportFrom] = useState<string>('');
  const [attReportTo, setAttReportTo] = useState<string>('');
  const [attReport, setAttReport] = useState<AttendanceReportPayload | null>(null);
  const [loadingAttReport, setLoadingAttReport] = useState(false);

  const [annTitle, setAnnTitle] = useState('');
  const [annTarget, setAnnTarget] = useState('All Science Batches');
  const [annBody, setAnnBody] = useState('');
  const [annEventDate, setAnnEventDate] = useState('');
  const [annPinned, setAnnPinned] = useState(false);
  const [lastWhatsappShare, setLastWhatsappShare] = useState('');

  // Assignments & grading state
  const [asgList, setAsgList] = useState<AssignmentV2Record[]>([]);
  const [asgTitle, setAsgTitle] = useState('');
  const [asgDue, setAsgDue] = useState(() => new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10));
  const [asgMaxMarks, setAsgMaxMarks] = useState(20);
  const [gradingAssignment, setGradingAssignment] = useState<AssignmentV2Record | null>(null);
  const [submissions, setSubmissions] = useState<AssignmentSubmissionRecord[]>([]);
  const [gradeDrafts, setGradeDrafts] = useState<Record<string, { marks: number; feedback: string }>>({});

  // Timetable manager state
  const [timetableSlots, setTimetableSlots] = useState<TimetableSlotRecord[]>([]);
  const [ttDay, setTtDay] = useState('Mon / Wed / Fri');
  const [ttStart, setTtStart] = useState('04:30 PM');
  const [ttEnd, setTtEnd] = useState('06:00 PM');
  const [ttSubject, setTtSubject] = useState('Biology');
  const [ttRoomOrLink, setTtRoomOrLink] = useState('');
  const [ttConflictError, setTtConflictError] = useState<string | null>(null);

  // Gemini AI PDF / Topic Question Generator Modal
  const [showCreateTestModal, setShowCreateTestModal] = useState(false);
  const [newTestTitle, setNewTestTitle] = useState('Unit 4: Molecular Genetics CBT');
  const [aiSubject, setAiSubject] = useState('Biology');
  const [aiTopic, setAiTopic] = useState('DNA Replication & Lac Operon');
  const [aiNotesText, setAiNotesText] = useState('');
  const [aiFileBase64, setAiFileBase64] = useState<string | undefined>(undefined);
  const [aiFileMime, setAiFileMime] = useState<string | undefined>(undefined);
  const [aiFileName, setAiFileName] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiDrafts, setAiDrafts] = useState<Omit<QuestionBankItem, 'id' | 'source' | 'status'>[]>([]);

  const loadTeacherDashboard = useCallback(async () => {
    if (!currentUser || (currentUser.role !== 'teacher' && !isAdminOrManagerRole(currentUser.role))) {
      return;
    }
    setLoadingDash(true);
    try {
      const [data, asgRes, ttRes] = await Promise.all([
        fetchTeacherDashboardApi(),
        fetchAssignmentsApi().catch(() => ({ assignments: [] })),
        fetchTimetableApi().catch(() => ({ slots: [] })),
      ]);
      setDashboard(data);
      setAsgList(asgRes.assignments || []);
      setTimetableSlots(ttRes.slots || []);
      setSelectedBatch((prev) => {
        if (prev && prev !== 'all' && data.assignedBatches.some((b) => b.name === prev || b.batchId === prev)) {
          return prev;
        }
        return data.assignedBatches[0]?.name || 'all';
      });
      if (data.assignedBatches[0]?.name) {
        setAnnTarget(data.assignedBatches[0].name);
      }
    } catch {
      // ignore initial error if offline
    } finally {
      setLoadingDash(false);
    }
  }, [currentUser?.uid, currentUser?.role]);

  useEffect(() => {
    void loadTeacherDashboard();
  }, [loadTeacherDashboard]);

  const openSubmissionsModal = async (asg: AssignmentV2Record) => {
    setGradingAssignment(asg);
    try {
      const res = await fetchAssignmentSubmissionsApi(asg.assignmentId);
      setSubmissions(res.submissions || []);
      const drafts: Record<string, { marks: number; feedback: string }> = {};
      for (const s of res.submissions || []) {
        drafts[s.submissionId] = {
          marks: s.marksAwarded ?? Math.round(asg.maxMarks * 0.8),
          feedback: s.teacherFeedback || '',
        };
      }
      setGradeDrafts(drafts);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load submissions.');
    }
  };

  // Load saved attendance for (dateKey, selectedBatch)
  useEffect(() => {
    if (!currentUser || (currentUser.role !== 'teacher' && !isAdminOrManagerRole(currentUser.role))) {
      return;
    }
    let active = true;
    fetchAttendanceApi({
      batchId: selectedBatch === 'all' ? undefined : selectedBatch,
      dateKey,
    })
      .then((res) => {
        if (!active) return;
        const map: Record<string, AttStatus> = {};
        for (const r of res.records || []) {
          map[r.studentId] = r.status;
        }
        setAttendanceMap(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [currentUser?.uid, currentUser?.role, selectedBatch, dateKey]);

  const branchRoster = dashboard?.students || [];
  const assignedBatches = dashboard?.assignedBatches || [];

  const activeBatchStudents: RosterAttendanceRow[] = useMemo(() => {
    const filtered =
      selectedBatch === 'all'
        ? branchRoster
        : branchRoster.filter((s) => s.batchId === selectedBatch || s.classId === selectedBatch);
    const list = filtered.length > 0 ? filtered : selectedBatch === 'all' ? branchRoster : [];
    return list.map((s) => ({
      studentId: s.studentId,
      studentUid: s.uid,
      studentName: s.fullName,
      rollNo: s.rollNo || s.studentId,
      batchId: s.batchId || selectedBatch,
      status: attendanceMap[s.studentId] || 'Present',
    }));
  }, [branchRoster, selectedBatch, attendanceMap]);

  const setStudentStatus = (studentId: string, status: AttStatus) => {
    setAttendanceMap((prev) => ({ ...prev, [studentId]: status }));
  };

  const handleMarkAllPresent = () => {
    if (activeBatchStudents.length === 0) return;
    setAttendanceMap((prev) => {
      const next = { ...prev };
      for (const stu of activeBatchStudents) {
        next[stu.studentId] = 'Present';
      }
      return next;
    });
    showToast(`Marked all ${activeBatchStudents.length} scholars Present. Click Save Attendance to save.`);
  };

  const loadAttendanceReport = useCallback(async () => {
    setLoadingAttReport(true);
    try {
      const rep = await fetchAttendanceReportApi({
        batchId: selectedBatch === 'all' ? undefined : selectedBatch,
        from: attReportFrom || undefined,
        to: attReportTo || undefined,
        month: !attReportFrom && !attReportTo ? attReportMonth : undefined,
      });
      setAttReport(rep);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load attendance report.');
    } finally {
      setLoadingAttReport(false);
    }
  }, [selectedBatch, attReportFrom, attReportTo, attReportMonth, showToast]);

  useEffect(() => {
    if (attViewMode === 'report') {
      void loadAttendanceReport();
    }
  }, [attViewMode, loadAttendanceReport]);

  const presentCount = activeBatchStudents.filter((s) => s.status === 'Present').length;
  const absentCount = activeBatchStudents.filter((s) => s.status === 'Absent').length;
  const lateCount = activeBatchStudents.filter((s) => s.status === 'Late').length;
  const excusedCount = activeBatchStudents.filter((s) => s.status === 'Excused').length;

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) {
      showToast('Enter announcement title and message.');
      return;
    }
    try {
      const batchObj = assignedBatches.find((b) => b.name === annTarget || b.batchId === annTarget);
      const res = await createAnnouncementV2Api({
        title: annTitle.trim(),
        category: 'Batch Notice',
        body: annBody.trim(),
        branchId: batchObj?.branchId || currentUser?.branchId || 'sobhan',
        batchId: batchObj?.batchId || 'all',
        audience: 'student',
        pinned: annPinned,
        eventDate: annEventDate.trim() || null,
      });
      setLastWhatsappShare(res.whatsappShareText || '');
      addAnnouncement({
        title: annTitle.trim(),
        target: annTarget,
        body: annBody.trim(),
        author: facultyName,
      });
      setAnnTitle('');
      setAnnBody('');
      setAnnEventDate('');
      setAnnPinned(false);
      showToast(`Notice published (${res.notifiedCount} scholars notified in-app).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to publish announcement.');
    }
  };

  const nextLive = dashboard?.upcomingLiveClasses?.[0];
  const mergedAssignments = asgList.length > 0 ? asgList : dashboard?.assignments?.length ? dashboard.assignments : assignments;

  return (
    <div className="min-h-screen bg-light-background text-light-on-background">
      {/* Top Teacher Header */}
      <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <SafeImage
              src={IMAGES.logo}
              alt="Education Revolution Institute Logo"
              className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <p className="font-display text-base text-light-primary leading-tight">ERI Teacher Workspace</p>
              <p className="font-label text-[11px] text-light-on-surface-variant">
                Branch: {currentUser?.branchId || 'sobhan'} • Faculty Portal
              </p>
            </div>
          </div>

          <nav className="hidden lg:flex items-center gap-1 font-label text-xs font-semibold">
            <button
              type="button"
              onClick={() => navigate('teacher')}
              className="px-3 py-2 rounded-md bg-light-primary text-light-on-primary cursor-pointer"
            >
              Workspace
            </button>
            <button
              type="button"
              onClick={() => navigate('teacher-analytics')}
              className="px-3 py-2 rounded-md text-light-on-surface hover:bg-light-surface-container cursor-pointer"
            >
              Engagement Analytics
            </button>
            <button
              type="button"
              onClick={() => navigate('classroom')}
              className="px-3 py-2 rounded-md text-light-on-surface hover:bg-light-surface-container cursor-pointer"
            >
              Live Classroom
            </button>
            <button
              type="button"
              onClick={() => navigate('videos')}
              className="px-3 py-2 rounded-md text-light-on-surface hover:bg-light-surface-container cursor-pointer"
            >
              Video Lectures
            </button>
            <button
              type="button"
              onClick={() => navigate('library')}
              className="px-3 py-2 rounded-md text-light-on-surface hover:bg-light-surface-container cursor-pointer"
            >
              Study Materials
            </button>
          </nav>

          <div className="flex items-center gap-2.5">
            <SafeImage
              src={IMAGES.chandSir}
              alt={facultyName}
              className="w-9 h-9 rounded-full object-cover object-top border border-light-primary-container shrink-0"
              fallbackText={facultyName.slice(0, 2).toUpperCase()}
            />
            <div className="hidden sm:block text-left">
              <p className="font-title text-xs font-bold text-light-primary">{facultyName}</p>
              <p className="text-[11px] text-light-on-surface-variant">{facultySubtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              className="p-2 rounded-md border border-light-outline-variant text-light-on-surface-variant hover:text-light-primary cursor-pointer"
              title="Sign out"
            >
              <span className="material-symbols-outlined text-base">logout</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Quick Actions Bar */}
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-light-primary text-light-on-primary rounded-2xl p-6">
          <div>
            <span className="font-label text-xs uppercase tracking-wider text-dark-primary font-semibold">
              Faculty Control Center
            </span>
            <h1 className="font-display text-headline-md mt-1">Welcome, {facultyName}</h1>
            <p className="text-xs text-light-primary-container/90 mt-1">
              {nextLive
                ? `Next live session: ${nextLive.title} (${nextLive.batchId}) at ${nextLive.scheduledAt.slice(0, 16).replace('T', ' ')}`
                : `${branchRoster.length} assigned scholars across ${assignedBatches.length} active batches.`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => navigate('classroom')}
              className="px-4 py-2.5 rounded-lg bg-light-surface-container-lowest text-light-primary font-label text-xs font-bold hover:bg-light-primary-container transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">cast_for_education</span>
              <span>Start Live Class</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('library')}
              className="px-4 py-2.5 rounded-lg bg-light-on-primary/15 text-light-on-primary font-label text-xs font-semibold hover:bg-light-on-primary/25 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">upload_file</span>
              <span>Upload PDF Notes</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreateTestModal(true)}
              className="px-4 py-2.5 rounded-lg bg-light-secondary text-light-on-secondary font-label text-xs font-semibold hover:opacity-95 transition-opacity inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">add_task</span>
              <span>Create Online Test</span>
            </button>
          </div>
        </section>

        {/* Assigned Batches (Real Database Records) */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {loadingDash && assignedBatches.length === 0 ? (
            <div className="md:col-span-3 rounded-xl p-5 bg-light-surface-container-lowest border border-light-outline-variant/60 text-xs text-light-on-surface-variant">
              Loading assigned batches...
            </div>
          ) : assignedBatches.length === 0 ? (
            <div className="md:col-span-3 rounded-xl p-5 bg-light-surface-container-lowest border border-light-outline-variant/60 text-xs text-light-on-surface-variant">
              No batches configured for your branch yet. Ask an administrator to assign batches.
            </div>
          ) : (
            assignedBatches.map((batch) => {
              const active = selectedBatch === batch.name;
              return (
                <button
                  key={batch.batchId}
                  type="button"
                  onClick={() => setSelectedBatch(batch.name)}
                  className={`text-left rounded-xl p-5 border transition-colors cursor-pointer ${
                    active
                      ? 'bg-light-primary-container/35 border-light-secondary'
                      : 'bg-light-surface-container-lowest border-light-outline-variant/60 hover:border-light-primary'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-mono text-xs text-light-secondary font-semibold">
                      {batch.scheduleSummary || batch.classLevel}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-[11px] font-semibold tabular-nums">
                      {batch.attendanceRatePct != null ? `${batch.attendanceRatePct}% Att.` : 'New'}
                    </span>
                  </div>
                  <h2 className="font-title text-base font-bold text-light-primary">{batch.name}</h2>
                  <p className="text-xs text-light-on-surface-variant mt-1 tabular-nums">
                    {batch.enrolledCount} / {batch.capacity} Enrolled Scholars • {batch.board}
                  </p>
                </button>
              );
            })
          )}
        </section>

        {/* Attendance Marking + Publish Announcement */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-7 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-title text-base font-bold text-light-primary">
                  Interactive Attendance &amp; Reports
                </h2>
                <p className="text-xs text-light-on-surface-variant">
                  {selectedBatch === 'all' ? 'All Assigned Scholars' : selectedBatch} • {dateKey}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs print:hidden">
                <button
                  type="button"
                  onClick={() => setAttViewMode('mark')}
                  className={`px-3 py-1.5 rounded-lg font-label font-semibold cursor-pointer ${
                    attViewMode === 'mark'
                      ? 'bg-light-primary text-light-on-primary'
                      : 'border border-light-outline-variant text-light-primary'
                  }`}
                >
                  Daily Marking
                </button>
                <button
                  type="button"
                  onClick={() => setAttViewMode('report')}
                  className={`px-3 py-1.5 rounded-lg font-label font-semibold cursor-pointer ${
                    attViewMode === 'report'
                      ? 'bg-light-primary text-light-on-primary'
                      : 'border border-light-outline-variant text-light-primary'
                  }`}
                >
                  Attendance Report
                </button>
              </div>
            </div>

            {attViewMode === 'mark' ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      value={dateKey}
                      onChange={(e) => setDateKey(e.target.value)}
                      className="h-8 px-2 rounded border border-light-outline-variant bg-light-surface text-xs"
                    />
                    <button
                      type="button"
                      disabled={activeBatchStudents.length === 0}
                      onClick={handleMarkAllPresent}
                      className="px-2.5 h-8 rounded border border-success/50 bg-success-container/60 text-on-success-container font-sans text-xs font-semibold hover:bg-success-container disabled:opacity-50 cursor-pointer"
                    >
                      Mark All Present
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-success-container text-on-success-container">
                      P: {presentCount}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-light-error-container text-light-on-error-container">
                      A: {absentCount}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-warning-container text-on-warning-container">
                      L: {lateCount}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-light-surface-container text-light-primary">
                      E: {excusedCount}
                    </span>
                  </div>
                </div>

                {activeBatchStudents.length === 0 ? (
                  <div className="p-4 rounded-xl bg-light-surface-container-low text-xs text-light-on-surface-variant">
                    No students are enrolled in <strong>{selectedBatch}</strong> yet. Once admitted to this batch, you can mark Present / Absent / Late / Excused attendance here.
                  </div>
                ) : (
                  <div className="divide-y divide-light-outline-variant/40 max-h-80 overflow-y-auto">
                    {activeBatchStudents.map((stu) => (
                      <div key={stu.studentId} className="py-3 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="font-title text-sm font-bold text-light-primary">{stu.studentName}</p>
                          <p className="font-mono text-[11px] text-light-on-surface-variant">
                            {stu.rollNo} • {stu.batchId || 'Unassigned Batch'}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(['Present', 'Absent', 'Late', 'Excused'] as AttStatus[]).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => setStudentStatus(stu.studentId, st)}
                              className={`px-2.5 py-1 rounded-md font-label text-xs font-semibold border cursor-pointer ${
                                stu.status === st
                                  ? st === 'Present'
                                    ? 'bg-success text-on-success border-success'
                                    : st === 'Absent'
                                    ? 'bg-light-error text-light-on-error border-light-error'
                                    : st === 'Late'
                                    ? 'bg-warning text-on-warning border-warning'
                                    : 'bg-light-primary text-light-on-primary border-light-primary'
                                  : 'bg-light-surface border-light-outline-variant text-light-on-surface-variant'
                              }`}
                            >
                              {st}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => navigate('teacher-analytics')}
                    className="text-xs font-label font-semibold text-light-secondary hover:underline cursor-pointer"
                  >
                    View Student Risk &amp; Engagement Analytics →
                  </button>
                  <button
                    type="button"
                    disabled={savingAtt || activeBatchStudents.length === 0}
                    onClick={async () => {
                      if (!currentUser || activeBatchStudents.length === 0) return;
                      setSavingAtt(true);
                      try {
                        const batchObj = assignedBatches.find((b) => b.name === selectedBatch || b.batchId === selectedBatch);
                        const res = await saveAttendanceApi({
                          dateKey,
                          batchId: selectedBatch === 'all' ? 'All-Branch' : selectedBatch,
                          branchId: batchObj?.branchId || currentUser.branchId,
                          records: activeBatchStudents.map((stu) => ({
                            studentId: stu.studentId,
                            studentUid: stu.studentUid,
                            studentName: stu.studentName,
                            status: stu.status,
                          })),
                        });
                        showToast(
                          `Attendance saved for ${res.batchId} (${res.dateKey}): ${res.summary.present} P, ${res.summary.absent} A, ${res.summary.late} L.${
                            res.editedCount ? ` (${res.editedCount} status edit logged)` : ''
                          }`
                        );
                        await loadTeacherDashboard();
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : 'Unable to save attendance.');
                      } finally {
                        setSavingAtt(false);
                      }
                    }}
                    className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                  >
                    {savingAtt ? 'Saving...' : 'Save Attendance'}
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-end gap-2 print:hidden">
                  <div>
                    <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-0.5">Month</label>
                    <input
                      type="month"
                      value={attReportMonth}
                      onChange={(e) => {
                        setAttReportMonth(e.target.value);
                        setAttReportFrom('');
                        setAttReportTo('');
                      }}
                      className="h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-0.5">From</label>
                    <input
                      type="date"
                      value={attReportFrom}
                      onChange={(e) => setAttReportFrom(e.target.value)}
                      className="h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-0.5">To</label>
                    <input
                      type="date"
                      value={attReportTo}
                      onChange={(e) => setAttReportTo(e.target.value)}
                      className="h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadAttendanceReport()}
                    disabled={loadingAttReport}
                    className="h-8 px-3 rounded bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                  >
                    {loadingAttReport ? 'Loading...' : 'Refresh'}
                  </button>
                  <button
                    type="button"
                    disabled={!attReport || attReport.studentSummary.length === 0}
                    onClick={() => {
                      if (!attReport) return;
                      downloadCsvFile(
                        `eri-attendance-report-${selectedBatch}-${attReportFrom || attReportMonth}.csv`,
                        [
                          { key: 'studentId', label: 'Student ID' },
                          { key: 'studentName', label: 'Scholar Name' },
                          { key: 'batchId', label: 'Batch' },
                          { key: 'present', label: 'Present' },
                          { key: 'absent', label: 'Absent' },
                          { key: 'late', label: 'Late' },
                          { key: 'excused', label: 'Excused' },
                          { key: 'totalMarked', label: 'Total Sessions' },
                          { key: 'attendancePct', label: 'Attendance %' },
                        ],
                        attReport.studentSummary
                      );
                    }}
                    className="h-8 px-3 rounded border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container disabled:opacity-50 cursor-pointer"
                  >
                    Export CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="h-8 px-3 rounded border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                  >
                    Print
                  </button>
                </div>

                {attReport && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="p-2.5 rounded-lg bg-light-surface-container-low">
                      <p className="text-[10px] text-light-on-surface-variant">Marked Entries</p>
                      <p className="font-mono text-sm font-bold text-light-primary">{attReport.summary.totalRecords}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-success-container/60">
                      <p className="text-[10px] text-on-success-container">Present / Late</p>
                      <p className="font-mono text-sm font-bold text-on-success-container">
                        {attReport.summary.present} / {attReport.summary.late}
                      </p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-light-error-container/60">
                      <p className="text-[10px] text-light-on-error-container">Absent</p>
                      <p className="font-mono text-sm font-bold text-light-on-error-container">{attReport.summary.absent}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-light-primary-container/50">
                      <p className="text-[10px] text-light-on-primary-container">Overall Rate</p>
                      <p className="font-mono text-sm font-bold text-light-primary">
                        {attReport.summary.overallPct != null ? `${attReport.summary.overallPct}%` : '—'}
                      </p>
                    </div>
                  </div>
                )}

                <div className="max-h-72 overflow-y-auto overflow-x-auto border border-light-outline-variant/40 rounded-lg">
                  {!attReport || attReport.studentSummary.length === 0 ? (
                    <p className="p-4 text-center text-light-on-surface-variant">
                      No attendance records found for the selected batch and period.
                    </p>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-light-surface-container-low text-light-on-surface-variant sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Scholar</th>
                          <th className="py-2 px-2">Batch</th>
                          <th className="py-2 px-2 text-center">P</th>
                          <th className="py-2 px-2 text-center">A</th>
                          <th className="py-2 px-2 text-center">L</th>
                          <th className="py-2 px-2 text-center">Total</th>
                          <th className="py-2 px-3 text-right">Rate</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant/40">
                        {attReport.studentSummary.map((row) => (
                          <tr key={row.studentId}>
                            <td className="py-2 px-3 font-semibold text-light-primary">{row.studentName}</td>
                            <td className="py-2 px-2 text-light-on-surface-variant">{row.batchId}</td>
                            <td className="py-2 px-2 text-center font-mono text-emerald-700">{row.present}</td>
                            <td className="py-2 px-2 text-center font-mono text-light-error">{row.absent}</td>
                            <td className="py-2 px-2 text-center font-mono">{row.late}</td>
                            <td className="py-2 px-2 text-center font-mono">{row.totalMarked}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-light-primary">
                              {row.attendancePct}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
          </section>

          <section className="lg:col-span-5 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
            <h2 className="font-title text-base font-bold text-light-primary">Publish Class Announcement</h2>
            <form onSubmit={handlePublishAnnouncement} className="space-y-3">
              <div>
                <label className="block font-label text-xs font-semibold text-light-primary mb-1">Target Batch</label>
                <select
                  value={annTarget}
                  onChange={(e) => setAnnTarget(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                >
                  <option value="All Science Batches">All Assigned Batches</option>
                  {assignedBatches.map((b) => (
                    <option key={b.batchId} value={b.name}>
                      {b.name} ({b.classLevel})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                  Announcement Headline
                </label>
                <input
                  type="text"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  placeholder="e.g., Extra Doubt Session Tomorrow at 5 PM"
                  className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                />
              </div>
              <div>
                <label className="block font-label text-xs font-semibold text-light-primary mb-1">Message Details</label>
                <textarea
                  rows={3}
                  value={annBody}
                  onChange={(e) => setAnnBody(e.target.value)}
                  placeholder="Write instructions for students and parents..."
                  className="w-full p-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <input
                  type="date"
                  value={annEventDate}
                  onChange={(e) => setAnnEventDate(e.target.value)}
                  title="Optional event date"
                  className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-light-primary">
                  <input
                    type="checkbox"
                    checked={annPinned}
                    onChange={(e) => setAnnPinned(e.target.checked)}
                  />
                  <span>Pin Notice</span>
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  className="flex-1 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary transition-colors cursor-pointer"
                >
                  Publish Announcement
                </button>
                {lastWhatsappShare && (
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(lastWhatsappShare).catch(() => undefined);
                      showToast('WhatsApp formatted notice copied.');
                    }}
                    className="px-3 py-2.5 rounded-lg border border-light-outline-variant text-xs font-semibold text-light-primary cursor-pointer"
                  >
                    Copy WhatsApp
                  </button>
                )}
              </div>
            </form>

            {/* Batch Assignments & Submissions Grading */}
            <div className="pt-4 border-t border-light-outline-variant/50 space-y-2.5">
              <h3 className="font-title text-sm font-bold text-light-primary">
                Batch Assignments ({asgList.length})
              </h3>
              <div className="flex flex-wrap gap-2 text-xs">
                <input
                  type="text"
                  value={asgTitle}
                  onChange={(e) => setAsgTitle(e.target.value)}
                  placeholder="Homework / Lab Sheet title..."
                  className="flex-1 min-w-[140px] h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={asgMaxMarks}
                  onChange={(e) => setAsgMaxMarks(Number(e.target.value))}
                  title="Max Marks"
                  className="w-16 h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface text-center"
                />
                <input
                  type="date"
                  value={asgDue}
                  onChange={(e) => setAsgDue(e.target.value)}
                  className="w-32 h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (!asgTitle.trim()) return;
                    try {
                      const batchObj = assignedBatches.find((b) => b.name === selectedBatch);
                      const created = await createAssignmentApi({
                        title: asgTitle.trim(),
                        batchId: selectedBatch === 'all' ? 'all' : selectedBatch,
                        branchId: batchObj?.branchId || currentUser?.branchId || 'sobhan',
                        classLevel: batchObj?.classLevel || 'Class 12',
                        subject: aiSubject,
                        dueDate: asgDue,
                        maxMarks: asgMaxMarks,
                      });
                      await addAssignment({
                        title: asgTitle.trim(),
                        batch: selectedBatch === 'all' ? 'All Assigned Batches' : selectedBatch,
                        subject: aiSubject,
                        dueDate: asgDue,
                      });
                      setAsgList((prev) => [created.assignment, ...prev]);
                      setAsgTitle('');
                      showToast('Assignment published to Student Portal.');
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Unable to create assignment.');
                    }
                  }}
                  className="px-3 h-9 rounded-lg bg-light-secondary text-light-on-secondary font-semibold cursor-pointer"
                >
                  Assign
                </button>
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                {asgList.length === 0 ? (
                  mergedAssignments.slice(0, 3).map((a) => {
                    const key = 'assignmentId' in a ? a.assignmentId : a.id;
                    const batchLbl = 'batchId' in a ? a.batchId : a.batch;
                    return (
                      <div key={key} className="p-2 rounded bg-light-surface-container-low text-[11px] flex justify-between">
                        <span className="font-semibold text-light-primary truncate pr-2">
                          {a.title} ({batchLbl})
                        </span>
                        <span className="font-mono text-light-secondary shrink-0">Due {a.dueDate}</span>
                      </div>
                    );
                  })
                ) : (
                  asgList.map((a) => (
                    <div
                      key={a.assignmentId}
                      className="p-2 rounded-lg bg-light-surface-container-low text-[11px] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-light-primary truncate">
                          {a.title} ({a.batchId})
                        </p>
                        <p className="text-[10px] text-light-on-surface-variant">
                          Due {a.dueDate} • Max {a.maxMarks} marks • {a.submissionCount || 0} submissions ({a.gradedCount || 0} graded)
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void openSubmissionsModal(a)}
                          className="px-2 py-1 rounded bg-light-primary text-light-on-primary text-[10px] font-semibold cursor-pointer"
                        >
                          Grade ({a.submissionCount || 0})
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteAssignmentApi(a.assignmentId);
                            setAsgList((prev) => prev.filter((item) => item.assignmentId !== a.assignmentId));
                            showToast('Assignment archived.');
                          }}
                          className="p-1 text-light-error cursor-pointer"
                          title="Archive assignment"
                        >
                          <span className="material-symbols-outlined text-sm">delete</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>

        {/* Weekly Batch Timetable Manager */}
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-title text-base font-bold text-light-primary">
                Batch Timetable &amp; Schedule Slots ({timetableSlots.length})
              </h2>
              <p className="text-xs text-light-on-surface-variant">
                Synced directly to Student Portal timetables across Sobhan, Allalpatti &amp; Online batches.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <input
                type="text"
                value={ttSubject}
                onChange={(e) => setTtSubject(e.target.value)}
                placeholder="Subject"
                className="w-28 h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
              />
              <input
                type="text"
                value={ttDay}
                onChange={(e) => setTtDay(e.target.value)}
                placeholder="Days (Mon/Wed/Fri)"
                className="w-32 h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
              />
              <input
                type="text"
                value={ttStart}
                onChange={(e) => setTtStart(e.target.value)}
                placeholder="Start"
                className="w-20 h-8 px-2 rounded border border-light-outline-variant bg-light-surface font-mono"
              />
              <input
                type="text"
                value={ttEnd}
                onChange={(e) => setTtEnd(e.target.value)}
                placeholder="End"
                className="w-20 h-8 px-2 rounded border border-light-outline-variant bg-light-surface font-mono"
              />
              <input
                type="text"
                value={ttRoomOrLink}
                onChange={(e) => setTtRoomOrLink(e.target.value)}
                placeholder="Room / Meet Link (opt)"
                aria-label="Room or meeting link"
                className="w-36 h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
              />
              <button
                type="button"
                onClick={async () => {
                  const batchObj = assignedBatches.find((b) => b.name === selectedBatch);
                  setTtConflictError(null);
                  try {
                    const res = await createTimetableSlotApi({
                      branchId: batchObj?.branchId || currentUser?.branchId || 'sobhan',
                      batchId: selectedBatch === 'all' ? assignedBatches[0]?.name || 'Class 12 Bio-A' : selectedBatch,
                      classLevel: batchObj?.classLevel || 'Class 12',
                      subject: ttSubject.trim() || 'Science',
                      dayOfWeek: ttDay.trim() || 'Mon / Wed / Fri',
                      startTimeIst: ttStart.trim() || '04:30 PM',
                      endTimeIst: ttEnd.trim() || '06:00 PM',
                      roomOrLink: ttRoomOrLink.trim(),
                    });
                    setTimetableSlots((prev) => [...prev, res.slot]);
                    setTtRoomOrLink('');
                    showToast('Timetable slot added.');
                  } catch (err) {
                    const msg = err instanceof Error ? err.message : 'Unable to add slot.';
                    setTtConflictError(msg);
                    showToast(msg);
                  }
                }}
                className="px-3 h-8 rounded bg-light-primary text-light-on-primary font-semibold cursor-pointer"
              >
                + Add Slot
              </button>
            </div>
          </div>

          {ttConflictError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-light-error-container/60 border border-light-error/40 text-light-on-error-container text-xs flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-base text-light-error">schedule_send</span>
                <span>{ttConflictError}</span>
              </div>
              <button
                type="button"
                onClick={() => setTtConflictError(null)}
                className="font-semibold underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {timetableSlots.map((slot) => (
              <div
                key={slot.slotId}
                className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant/40 flex items-center justify-between gap-2"
              >
                <div>
                  <p className="font-bold text-light-primary">
                    {slot.subject} • {slot.batchId}
                  </p>
                  <p className="text-[11px] text-light-on-surface-variant">
                    {slot.dayOfWeek} • {slot.startTimeIst}–{slot.endTimeIst}
                    {slot.roomOrLink ? ` • ${slot.roomOrLink}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteTimetableSlotApi(slot.slotId);
                    setTimetableSlots((prev) => prev.filter((s) => s.slotId !== slot.slotId));
                    showToast('Timetable slot removed.');
                  }}
                  className="p-1 text-light-error cursor-pointer"
                  title="Remove slot"
                >
                  <span className="material-symbols-outlined text-base">close</span>
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Branch-Scoped Student Roster + Faculty Password Security (Zero Financial Data) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-title text-base font-bold text-light-primary">
                  Assigned Branch Academic Roster
                </h2>
                <p className="text-xs text-light-on-surface-variant">
                  Branch-scoped academic directory ({currentUser?.branchId || 'sobhan'}) • Zero fee or credential exposure
                </p>
              </div>
              <span className="px-2.5 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-mono text-[11px] font-bold">
                {branchRoster.length} Scholars
              </span>
            </div>
            {branchRoster.length === 0 ? (
              <p className="text-xs text-light-on-surface-variant">
                Students assigned to your branch will appear here once registered or admitted.
              </p>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1 text-xs">
                {branchRoster.map((stu) => (
                  <div
                    key={stu.studentId}
                    className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="font-bold text-light-primary">{stu.fullName}</p>
                      <p className="text-[11px] text-light-on-surface-variant">
                        {stu.rollNo} • {stu.classId} • {stu.batchId} • {stu.board}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-light-surface-container font-label text-[10px] font-semibold text-light-primary shrink-0">
                      {stu.admissionStatus}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="lg:col-span-6 space-y-4">
            <ChangePasswordCard />
            <ActiveSessionsCard />
          </div>
        </div>
      </main>

      {showCreateTestModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl my-8">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg text-light-primary">
                  Create CBT Test &amp; Gemini AI Question Generator
                </h3>
                <p className="text-[11px] text-light-on-surface-variant">
                  Upload a PDF/image or paste notes — review &amp; edit AI drafts before publishing to Firestore.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateTestModal(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div>
                <label className="block font-semibold mb-1">Assessment Title</label>
                <input
                  type="text"
                  value={newTestTitle}
                  onChange={(e) => setNewTestTitle(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Subject</label>
                <select
                  value={aiSubject}
                  onChange={(e) => setAiSubject(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>Biology</option>
                  <option>Chemistry</option>
                  <option>Physics</option>
                  <option>Mathematics</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Chapter / Topic</label>
                <input
                  type="text"
                  value={aiTopic}
                  onChange={(e) => setAiTopic(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Optional PDF / Diagram Upload (OCR + Parse)</label>
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setAiFileName(file.name);
                    setAiFileMime(file.type);
                    const reader = new FileReader();
                    reader.onload = () => {
                      const res = String(reader.result || '');
                      const base64 = res.includes(',') ? res.split(',')[1] : res;
                      setAiFileBase64(base64);
                    };
                    reader.readAsDataURL(file);
                  }}
                  className="w-full text-[11px]"
                />
                {aiFileName && <p className="text-[10px] text-success mt-1">Attached: {aiFileName}</p>}
              </div>
              <div>
                <label className="block font-semibold mb-1">Source Syllabus Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={aiNotesText}
                  onChange={(e) => setAiNotesText(e.target.value)}
                  placeholder="Paste key chapter excerpts..."
                  className="w-full p-2 rounded-lg border border-light-outline-variant text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={aiGenerating}
                onClick={async () => {
                  setAiGenerating(true);
                  try {
                    const generated = await generateQuestionsWithAI({
                      subject: aiSubject,
                      classLevel: 'Class 12',
                      topic: aiTopic,
                      curriculum: 'CBSE',
                      count: 4,
                      fileBase64: aiFileBase64,
                      fileMimeType: aiFileMime,
                      sourceNotes: aiNotesText,
                    });
                    setAiDrafts(generated);
                    showToast(`Gemini generated ${generated.length} draft questions for review.`);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'AI generation failed.');
                  } finally {
                    setAiGenerating(false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-light-secondary text-light-on-secondary text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {aiGenerating ? 'Generating via Gemini...' : 'Generate Draft Questions with Gemini AI'}
              </button>
              <span className="text-[11px] text-light-on-surface-variant">
                {aiDrafts.length} draft(s) ready for teacher review
              </span>
            </div>

            {aiDrafts.length > 0 && (
              <div className="max-h-56 overflow-y-auto space-y-2 border rounded-lg p-3 bg-light-surface text-xs">
                {aiDrafts.map((q, idx) => (
                  <div key={idx} className="p-2.5 rounded bg-light-surface-container-lowest border space-y-1">
                    <div className="flex justify-between font-bold text-light-primary">
                      <span>
                        Q{idx + 1} ({q.type.toUpperCase()}) • {q.topic}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAiDrafts((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-light-error text-[10px] cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                    <input
                      type="text"
                      value={q.prompt}
                      onChange={(e) =>
                        setAiDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item))
                        )
                      }
                      className="w-full px-2 py-1 border rounded text-xs"
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateTestModal(false)}
                className="px-4 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              {aiDrafts.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    for (const d of aiDrafts) {
                      await saveQuestion({
                        ...d,
                        subject: aiSubject,
                        classLevel: 'Class 12',
                        source: 'ai_generated',
                        status: 'approved',
                      });
                    }
                    setAiDrafts([]);
                    setShowCreateTestModal(false);
                    showToast(`Approved & saved ${aiDrafts.length} questions to Firestore Question Bank.`);
                    navigate('exam');
                  }}
                  className="px-4 py-2 rounded-lg bg-success text-on-success text-xs font-semibold cursor-pointer"
                >
                  Approve &amp; Publish to Question Bank
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowCreateTestModal(false);
                  showToast(`Opened "${newTestTitle}" in CBT Exam Portal.`);
                  navigate('exam');
                }}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
              >
                Preview CBT Exam
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Assignment Submissions Grading Modal */}
      {gradingAssignment && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl my-8">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg text-light-primary">
                  Submissions: {gradingAssignment.title}
                </h3>
                <p className="text-[11px] text-light-on-surface-variant">
                  {gradingAssignment.batchId} • Max Marks: {gradingAssignment.maxMarks} • Due {gradingAssignment.dueDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGradingAssignment(null)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            {submissions.length === 0 ? (
              <p className="p-4 rounded-xl bg-light-surface-container-low text-xs text-light-on-surface-variant">
                No student submissions received for this assignment yet.
              </p>
            ) : (
              <div className="space-y-3 max-h-96 overflow-y-auto text-xs pr-1">
                {submissions.map((sub) => {
                  const draft = gradeDrafts[sub.submissionId] || { marks: 0, feedback: '' };
                  return (
                    <div
                      key={sub.submissionId}
                      className="p-3.5 rounded-xl bg-light-surface-container-low border border-light-outline-variant/50 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <p className="font-bold text-light-primary">
                          {sub.studentName} {sub.studentId ? `(${sub.studentId})` : ''}
                        </p>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            sub.status === 'graded'
                              ? 'bg-success-container text-on-success-container'
                              : 'bg-warning-container text-on-warning-container'
                          }`}
                        >
                          {sub.status === 'graded' ? `Graded ${sub.marksAwarded}/${gradingAssignment.maxMarks}` : 'Pending Review'}
                        </span>
                      </div>
                      <p className="p-2 rounded bg-light-surface border border-light-outline-variant/40 text-light-on-surface whitespace-pre-wrap">
                        {sub.submissionText || 'Attachment submitted.'}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center pt-1">
                        <div className="sm:col-span-3">
                          <input
                            type="number"
                            min={0}
                            max={gradingAssignment.maxMarks}
                            value={draft.marks}
                            onChange={(e) =>
                              setGradeDrafts((prev) => ({
                                ...prev,
                                [sub.submissionId]: { ...draft, marks: Number(e.target.value) },
                              }))
                            }
                            className="w-full h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
                            placeholder="Marks"
                          />
                        </div>
                        <div className="sm:col-span-6">
                          <input
                            type="text"
                            value={draft.feedback}
                            onChange={(e) =>
                              setGradeDrafts((prev) => ({
                                ...prev,
                                [sub.submissionId]: { ...draft, feedback: e.target.value },
                              }))
                            }
                            className="w-full h-8 px-2.5 rounded border border-light-outline-variant bg-light-surface"
                            placeholder="Teacher feedback..."
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const res = await gradeAssignmentSubmissionApi(sub.submissionId, {
                                  marksAwarded: draft.marks,
                                  teacherFeedback: draft.feedback,
                                });
                                setSubmissions((prev) =>
                                  prev.map((item) =>
                                    item.submissionId === res.submission.submissionId ? res.submission : item
                                  )
                                );
                                await loadTeacherDashboard();
                                showToast(`Graded ${sub.studentName}: ${res.submission.marksAwarded}/${gradingAssignment.maxMarks}`);
                              } catch (err) {
                                showToast(err instanceof Error ? err.message : 'Unable to grade.');
                              }
                            }}
                            className="w-full h-8 rounded bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                          >
                            Save Grade
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
