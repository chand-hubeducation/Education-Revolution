import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAdminOrManagerRole } from '../services/authService';
import { AnalyticsOverviewPayload, BranchId } from '../types';
import { createAnnouncementV2Api, fetchAnalyticsOverviewApi } from '../services/apiService';
import { downloadCsvFile } from '../utils/csvExport';

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

export const EngagementAnalytics: React.FC = () => {
  const { currentUser, navigate, showToast } = useApp();
  const isRestrictedManager =
    (currentUser?.role === 'branch_manager' || currentUser?.role === 'admin') &&
    currentUser?.branchScope !== 'all';
  const defaultBranch = isRestrictedManager ? currentUser?.branchId || 'sobhan' : 'all';

  const [fromDate, setFromDate] = useState<string>(() => isoDaysAgo(30));
  const [toDate, setToDate] = useState<string>(() => isoDaysAgo(0));
  const [branchFilter, setBranchFilter] = useState<string>(defaultBranch);
  const [batchFilter, setBatchFilter] = useState<string>('ALL');
  const [riskFilter, setRiskFilter] = useState<'All' | 'Critical' | 'Moderate' | 'On Track'>('All');

  const [overview, setOverview] = useState<AnalyticsOverviewPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [intervenedIds, setIntervenedIds] = useState<string[]>([]);

  const loadAnalytics = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await fetchAnalyticsOverviewApi({
        from: fromDate,
        to: toDate,
        branchId: isRestrictedManager ? currentUser.branchId : branchFilter,
      });
      setOverview(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load engagement analytics.');
    } finally {
      setLoading(false);
    }
  }, [currentUser, fromDate, toDate, branchFilter, isRestrictedManager]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const roster = overview?.studentRiskRoster || [];
  const batchMetrics = overview?.batchMetrics || [];

  const availableBatches = useMemo(() => {
    const ids = new Set<string>();
    for (const s of roster) {
      if (s.batchId) ids.add(s.batchId);
    }
    for (const b of batchMetrics) {
      if (b.batchId) ids.add(b.batchId);
    }
    return Array.from(ids).sort();
  }, [roster, batchMetrics]);

  const filteredRoster = useMemo(() => {
    return roster.filter((stu) => {
      const matchRisk = riskFilter === 'All' || stu.riskLevel === riskFilter;
      const matchBatch = batchFilter === 'ALL' || stu.batchId === batchFilter;
      return matchRisk && matchBatch;
    });
  }, [roster, riskFilter, batchFilter]);

  const atRiskRoster = useMemo(
    () =>
      roster
        .filter((stu) => stu.riskLevel !== 'On Track')
        .sort((a, b) => b.riskScore - a.riskScore),
    [roster]
  );

  const criticalCount = roster.filter((r) => r.riskLevel === 'Critical').length;
  const moderateCount = roster.filter((r) => r.riskLevel === 'Moderate').length;

  const handleIntervene = async (stu: AnalyticsOverviewPayload['studentRiskRoster'][number]) => {
    if (busyId) return;
    setBusyId(stu.studentId);
    try {
      const attText = stu.attendancePct !== null ? `${stu.attendancePct}% attendance` : 'no attendance logs';
      const examText = stu.avgExamPct !== null ? `${stu.avgExamPct}% CBT avg` : 'no CBT attempts';
      await createAnnouncementV2Api({
        title: `Remedial Mentor Slot: ${stu.fullName}`,
        category: 'Academic Support',
        body: `Scheduled mentor check-in for ${stu.fullName} (${stu.batchId}) in window ${fromDate} to ${toDate}: ${attText}, ${examText} (Risk Score ${stu.riskScore}).`,
        branchId: (stu.branchId as BranchId) || 'sobhan',
        batchId: stu.batchId,
        audience: 'student',
        pinned: false,
      });
      setIntervenedIds((prev) => (prev.includes(stu.studentId) ? prev : [...prev, stu.studentId]));
      showToast(`Remedial intervention notification published for ${stu.fullName}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to send remedial alert.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExportAttendance = () => {
    const rows = overview?.exports.attendanceRows || [];
    if (rows.length === 0) {
      showToast('No attendance records in the selected date window.');
      return;
    }
    downloadCsvFile(
      `eri-attendance-${fromDate}-to-${toDate}.csv`,
      [
        { key: 'dateKey', label: 'Date' },
        { key: 'branchId', label: 'Branch' },
        { key: 'batchId', label: 'Batch' },
        { key: 'studentId', label: 'Student ID' },
        { key: 'studentName', label: 'Student Name' },
        { key: 'status', label: 'Status' },
      ],
      rows
    );
    showToast(`Exported ${rows.length} attendance rows.`);
  };

  const handleExportExamResults = () => {
    const rows = overview?.exports.examRows || [];
    if (rows.length === 0) {
      showToast('No CBT exam attempts in the selected date window.');
      return;
    }
    downloadCsvFile(
      `eri-cbt-results-${fromDate}-to-${toDate}.csv`,
      [
        { key: 'submittedAt', label: 'Submitted At' },
        { key: 'examId', label: 'Exam ID' },
        { key: 'attemptId', label: 'Attempt ID' },
        { key: 'studentId', label: 'Student ID' },
        { key: 'studentName', label: 'Student Name' },
        { key: 'branchId', label: 'Branch' },
        { key: 'mode', label: 'Mode' },
        { key: 'totalScore', label: 'Score' },
        { key: 'maxScore', label: 'Max Score' },
        { key: 'percentage', label: 'Percentage (%)' },
      ],
      rows
    );
    showToast(`Exported ${rows.length} CBT exam rows.`);
  };

  const backTarget =
    isAdminOrManagerRole(currentUser?.role) ? 'admin' : 'teacher';

  return (
    <div className="min-h-screen bg-light-background text-light-on-background">
      {/* Header Shell (Academic Only — Zero Financial Data) */}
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
              <p className="font-display text-base text-light-primary leading-tight">
                {backTarget === 'admin' ? 'ERI Academic Analytics' : 'ERI Teacher Workspace'}
              </p>
              <p className="font-label text-[11px] text-light-on-surface-variant">
                Date-Filtered Academic Engagement &amp; At-Risk Roster
              </p>
            </div>
          </div>

          <nav className="hidden lg:flex items-center gap-1 font-label text-xs font-semibold">
            <button
              type="button"
              onClick={() => navigate(backTarget)}
              className="px-3 py-2 rounded-md text-light-on-surface hover:bg-light-surface-container cursor-pointer"
            >
              {backTarget === 'admin' ? 'Admin Dashboard' : 'Workspace'}
            </button>
            <button
              type="button"
              onClick={() => navigate('teacher-analytics')}
              className="px-3 py-2 rounded-md bg-light-primary text-light-on-primary cursor-pointer"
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
            <span className="hidden sm:inline font-label text-xs font-semibold text-light-primary">
              {currentUser?.displayName || 'Faculty'}
            </span>
            <button
              type="button"
              onClick={() => navigate(backTarget)}
              className="px-3 py-1.5 rounded-md border border-light-outline-variant text-xs font-label font-semibold text-light-primary cursor-pointer"
            >
              ← Back
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Title, Date Filters & Academic CSV Exports */}
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <h1 className="font-display text-headline-md text-light-primary">
                Student Engagement &amp; Retention Analytics
              </h1>
              <p className="text-xs text-light-on-surface-variant">
                Live attendance, CBT scores, video progress, and lab observations from {fromDate} to {toDate}.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportAttendance}
                disabled={loading}
                className="px-3 min-h-[38px] rounded-lg border border-light-primary text-light-primary font-label text-xs font-semibold hover:bg-light-primary-container/30 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">download</span>
                <span>Attendance CSV ({overview?.exports.attendanceRows.length ?? 0})</span>
              </button>
              <button
                type="button"
                onClick={handleExportExamResults}
                disabled={loading}
                className="px-3 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">download</span>
                <span>CBT Results CSV ({overview?.exports.examRows.length ?? 0})</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3 pt-2 border-t border-light-outline-variant/40 text-xs">
            <div>
              <label className="block font-label text-[11px] font-semibold text-light-on-surface-variant mb-1">
                From Date
              </label>
              <input
                type="date"
                value={fromDate}
                max={toDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-label text-[11px] font-semibold text-light-on-surface-variant mb-1">
                To Date
              </label>
              <input
                type="date"
                value={toDate}
                min={fromDate}
                onChange={(e) => setToDate(e.target.value)}
                className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
              />
            </div>
            <div className="flex gap-1.5">
              {[
                { label: '7D', days: 7 },
                { label: '30D', days: 30 },
                { label: '90D', days: 90 },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setFromDate(isoDaysAgo(preset.days));
                    setToDate(isoDaysAgo(0));
                  }}
                  className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-mono text-[11px] font-semibold cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {!isRestrictedManager && (
              <div>
                <label className="block font-label text-[11px] font-semibold text-light-on-surface-variant mb-1">
                  Branch Scope
                </label>
                <select
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(e.target.value)}
                  className="h-9 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
                >
                  <option value="all">All Branches</option>
                  <option value="sobhan">Sobhan Branch (HQ)</option>
                  <option value="allalpatti">Allalpatti Branch</option>
                  <option value="online-global">Online Global</option>
                </select>
              </div>
            )}
            <div>
              <label className="block font-label text-[11px] font-semibold text-light-on-surface-variant mb-1">
                Batch Filter
              </label>
              <select
                value={batchFilter}
                onChange={(e) => setBatchFilter(e.target.value)}
                className="h-9 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
              >
                <option value="ALL">All Batches ({availableBatches.length})</option>
                {availableBatches.map((bid) => (
                  <option key={bid} value={bid}>
                    {bid}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl bg-light-error-container text-light-on-error-container p-4 text-xs font-semibold flex items-center justify-between gap-3">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => void loadAnalytics()}
              className="px-3 py-1 rounded bg-light-error text-light-on-error cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* 4 Academic KPIs */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
            <p className="font-label text-xs text-light-on-surface-variant">Attendance Rate</p>
            <p className="font-display text-2xl text-light-primary font-mono tabular-nums mt-1">
              {loading && !overview ? '...' : `${overview?.summary.attendanceRatePct ?? 0}%`}
            </p>
            <span className="text-[11px] text-success font-semibold font-mono tabular-nums">
              {overview?.summary.presentCount ?? 0} Present • {overview?.summary.absentCount ?? 0} Absent •{' '}
              {overview?.summary.lateCount ?? 0} Late
            </span>
          </div>
          <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
            <p className="font-label text-xs text-light-on-surface-variant">CBT Avg Score</p>
            <p className="font-display text-2xl text-light-primary font-mono tabular-nums mt-1">
              {loading && !overview ? '...' : `${overview?.summary.avgExamPct ?? 0}%`}
            </p>
            <span className="text-[11px] text-light-secondary font-semibold font-mono tabular-nums">
              {overview?.summary.examAttemptCount ?? 0} evaluated CBT attempts
            </span>
          </div>
          <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
            <p className="font-label text-xs text-light-on-surface-variant">Video &amp; Lab Activity</p>
            <p className="font-display text-2xl text-light-primary font-mono tabular-nums mt-1">
              {loading && !overview ? '...' : `${overview?.summary.avgVideoCompletionPct ?? 0}%`}
            </p>
            <span className="text-[11px] text-light-on-surface-variant font-mono tabular-nums">
              {overview?.summary.activeVideoLearners ?? 0} video learners • {overview?.summary.labObservationsCount ?? 0}{' '}
              lab notes
            </span>
          </div>
          <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
            <p className="font-label text-xs text-light-on-surface-variant">At-Risk Students Flagged</p>
            <p className="font-display text-2xl text-light-error font-mono tabular-nums mt-1">
              {loading && !overview ? '...' : criticalCount + moderateCount}
            </p>
            <span className="text-[11px] text-light-error font-semibold font-mono tabular-nums">
              {criticalCount} Critical • {moderateCount} Moderate
            </span>
          </div>
        </section>

        {/* Batch Performance Breakdown + Immediate Intervention Queue */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
            <h2 className="font-title text-base font-bold text-light-primary">
              Batch Attendance &amp; CBT Performance
            </h2>
            {loading && !overview ? (
              <p className="text-xs text-light-on-surface-variant py-6">Loading live batch metrics...</p>
            ) : batchMetrics.length === 0 ? (
              <p className="text-xs text-light-on-surface-variant py-6">
                No batch metrics recorded for {fromDate} – {toDate}. Mark attendance or publish CBT exams to populate cohort trends.
              </p>
            ) : (
              <div className="space-y-3">
                {batchMetrics.map((b) => (
                  <div key={b.batchId} className="space-y-1.5">
                    <div className="flex justify-between text-xs font-semibold gap-2">
                      <span className="text-light-primary truncate">
                        {b.batchId} <span className="text-light-on-surface-variant font-normal">({b.branchId})</span>
                      </span>
                      <span className="font-mono text-light-primary tabular-nums shrink-0">
                        Att {b.attendanceRatePct}% • CBT {b.avgExamPct}%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-light-surface-container overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          b.attendanceRatePct >= 80
                            ? 'bg-success'
                            : b.attendanceRatePct >= 60
                            ? 'bg-light-secondary'
                            : 'bg-warning'
                        }`}
                        style={{ width: `${Math.max(4, b.attendanceRatePct)}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-light-on-surface-variant font-mono tabular-nums">
                      {b.attendanceCount} attendance entries • {b.riskCount} at-risk students
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
            <h2 className="font-title text-base font-bold text-light-primary">Needs Immediate Intervention</h2>
            {loading && !overview ? (
              <p className="text-xs text-light-on-surface-variant py-6">Analyzing student risk scores...</p>
            ) : atRiskRoster.length === 0 ? (
              <div className="p-4 rounded-xl bg-light-surface-container-low text-xs text-light-on-surface-variant">
                No students flagged in Critical or Moderate risk tiers for {fromDate} – {toDate}.
              </div>
            ) : (
              <div className="space-y-2.5">
                {atRiskRoster.slice(0, 4).map((stu) => {
                  const done = intervenedIds.includes(stu.studentId);
                  const isBusy = busyId === stu.studentId;
                  return (
                    <div
                      key={stu.studentId}
                      className="p-3.5 rounded-xl bg-light-error-container/25 border border-light-error/25 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="font-title text-sm font-bold text-light-primary">{stu.fullName}</p>
                          <span className="px-2 py-0.5 rounded-full bg-light-error-container text-light-on-error-container font-mono text-[10px] font-bold tabular-nums">
                            Risk {stu.riskScore}
                          </span>
                        </div>
                        <p className="text-xs text-light-on-surface-variant mt-0.5 font-mono tabular-nums">
                          {stu.batchId} • Att: {stu.attendancePct ?? '—'}% • CBT: {stu.avgExamPct ?? '—'}%
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleIntervene(stu)}
                        className={`px-3 py-1.5 rounded-lg font-label text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                          done
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-light-error text-light-on-error hover:opacity-90'
                        }`}
                      >
                        {isBusy ? 'Sending...' : done ? 'Alert Sent' : 'Send Remedial Alert'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Filterable Roster */}
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-title text-base font-bold text-light-primary">
              Student Engagement &amp; Risk Roster ({filteredRoster.length})
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {(['All', 'Critical', 'Moderate', 'On Track'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setRiskFilter(lvl)}
                  className={`px-3 py-1 rounded-full font-label text-xs font-semibold cursor-pointer ${
                    riskFilter === lvl
                      ? 'bg-light-primary text-light-on-primary'
                      : 'bg-light-surface-container text-light-on-surface-variant'
                  }`}
                >
                  {lvl === 'All' ? `All (${roster.length})` : `${lvl} Risk`}
                </button>
              ))}
            </div>
          </div>

          {loading && !overview ? (
            <p className="text-xs text-light-on-surface-variant py-6">Loading enrolled student roster...</p>
          ) : filteredRoster.length === 0 ? (
            <p className="text-xs text-light-on-surface-variant py-6">
              No student records match the current branch, batch, and risk filters.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant font-label">
                    <th className="py-2.5 pr-4">Student</th>
                    <th className="py-2.5 pr-4">Class / Batch</th>
                    <th className="py-2.5 pr-4">Attendance</th>
                    <th className="py-2.5 pr-4">CBT Avg</th>
                    <th className="py-2.5 pr-4">Video Watch</th>
                    <th className="py-2.5 pr-4">Risk Score</th>
                    <th className="py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant/40">
                  {filteredRoster.map((stu) => (
                    <tr key={stu.studentId} className="hover:bg-light-surface-container-low/60">
                      <td className="py-3 pr-4 font-bold text-light-primary">{stu.fullName}</td>
                      <td className="py-3 pr-4 text-light-on-surface-variant">
                        {stu.classId} • {stu.batchId}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums">
                        {stu.attendancePct !== null ? `${stu.attendancePct}%` : '—'}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums">
                        {stu.avgExamPct !== null ? `${stu.avgExamPct}%` : '—'}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums">
                        {stu.videoPct !== null ? `${stu.videoPct}%` : '—'}
                      </td>
                      <td className="py-3 pr-4">
                        <span
                          className={`px-2 py-0.5 rounded-full font-mono text-[11px] font-bold tabular-nums ${
                            stu.riskLevel === 'Critical'
                              ? 'bg-light-error-container text-light-on-error-container'
                              : stu.riskLevel === 'Moderate'
                              ? 'bg-warning-container text-on-warning-container'
                              : 'bg-success-container text-on-success-container'
                          }`}
                        >
                          {stu.riskScore} • {stu.riskLevel}
                        </span>
                      </td>
                      <td className="py-3 text-right">
                        <button
                          type="button"
                          disabled={busyId === stu.studentId}
                          onClick={() => void handleIntervene(stu)}
                          className="text-light-secondary font-semibold hover:underline cursor-pointer disabled:opacity-50"
                        >
                          {busyId === stu.studentId
                            ? 'Sending...'
                            : intervenedIds.includes(stu.studentId)
                            ? 'Sent'
                            : 'Notify'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
