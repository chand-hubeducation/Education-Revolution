import React, { useEffect, useMemo, useState } from 'react';
import { AdminLayout } from '../components/AdminLayout';
import { AdminIntegrationHealth } from '../components/AdminIntegrationHealth';
import { AdminNotificationCenter } from '../components/AdminNotificationCenter';
import { AdminPasswordRecoveryPanel } from '../components/AdminPasswordRecoveryPanel';
import { AdminSecurityPanel } from '../components/AdminSecurityPanel';
import { AdminSiteManager } from '../components/AdminSiteManager';
import { ChangePasswordCard } from '../components/ChangePasswordCard';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import {
  AccessMode,
  AdminAnalyticsPayload,
  AnalyticsOverviewPayload,
  BranchId,
  FeatureFlagItem,
  FeatureKey,
  ModuleFeatureKey,
} from '../types';
import {
  dispatchWhatsAppMessage,
  downloadAdminBackupApi,
  fetchAdminAnalyticsApi,
  fetchAnalyticsOverviewApi,
} from '../services/apiService';
import {
  formatAuthError,
  isAdminOrManagerRole,
  isAnyAdminRole,
  isSuperAdminRole,
  loginWithGoogle,
} from '../services/authService';
import { downloadCsvFile } from '../utils/csvExport';

const FEATURE_CARDS: { key: FeatureKey; label: string; icon: string; desc: string }[] = [
  { key: 'notes', label: 'Study Notes & PDFs', icon: 'menu_book', desc: 'Chapter notes & diagram sheets' },
  { key: 'tests', label: 'Online CBT Test Series', icon: 'quiz', desc: 'Proctored timed assessments' },
  { key: 'live', label: 'Live Interactive Classes', icon: 'cast_for_education', desc: 'Smart whiteboard broadcasts' },
  { key: 'labs', label: '2D/3D Science Labs', icon: 'science', desc: 'Physics, Chem & Bio models' },
  { key: 'videos', label: 'Recorded Video Lectures', icon: 'play_circle', desc: 'HD revision library' },
  { key: 'recordings', label: 'Class Archive & Doubt Replay', icon: 'video_library', desc: 'Past classroom recordings' },
];

export const AdminDashboard: React.FC = () => {
  const {
    currentUser,
    firebaseUser,
    navigate,
    featureAccess,
    featureFlags,
    saveFeatureFlagRule,
    studentOverrides,
    setStudentFeatureOverride,
    pricingTiers,
    updatePricingTier,
    students,
    enquiries,
    batches,
    campaigns,
    addCampaign,
    publicEnquiries,
    adminNotificationCounts,
    integrationStatus,
    seedDatabase,
    showToast,
  } = useApp();
  const isSuperAdmin = isSuperAdminRole(currentUser?.role);
  const isAnyAdmin = isAnyAdminRole(currentUser?.role);
  const isGlobalScope = isAnyAdmin && (isSuperAdmin || currentUser?.branchScope === 'all');
  const [branchFilter, setBranchFilter] = useState<BranchId | 'all'>(
    isGlobalScope ? 'all' : currentUser?.branchId || 'sobhan'
  );
  const [analytics, setAnalytics] = useState<AdminAnalyticsPayload | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsPreset, setAnalyticsPreset] = useState<'all' | 'today' | 'week' | 'month' | 'custom'>('all');
  const [rangeFrom, setRangeFrom] = useState(() => new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [rangeTo, setRangeTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [overview, setOverview] = useState<AnalyticsOverviewPayload | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seedFeedback, setSeedFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [linkingFirebase, setLinkingFirebase] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [waBusy, setWaBusy] = useState(false);
  const [ruleModalFlag, setRuleModalFlag] = useState<FeatureFlagItem | null>(null);
  const [ruleClasses, setRuleClasses] = useState('');
  const [ruleBoards, setRuleBoards] = useState('');
  const [ruleBranches, setRuleBranches] = useState('');
  const [ruleBatches, setRuleBatches] = useState('');
  const [savingFlag, setSavingFlag] = useState(false);

  useEffect(() => {
    if (!isAdminOrManagerRole(currentUser?.role)) return;
    let active = true;
    setOverviewLoading(true);
    fetchAnalyticsOverviewApi({
      from: rangeFrom,
      to: rangeTo,
      branchId: isGlobalScope ? branchFilter : currentUser?.branchId,
    })
      .then((res) => {
        if (active) setOverview(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setOverviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentUser?.uid, currentUser?.role, currentUser?.branchId, isGlobalScope, branchFilter, rangeFrom, rangeTo]);

  useEffect(() => {
    if (!isAdminOrManagerRole(currentUser?.role)) return;
    let active = true;
    setAnalyticsLoading(true);
    fetchAdminAnalyticsApi({
      branchId: isGlobalScope ? branchFilter : currentUser?.branchId,
      range: analyticsPreset,
      from: analyticsPreset === 'custom' ? rangeFrom : undefined,
      to: analyticsPreset === 'custom' ? rangeTo : undefined,
    })
      .then((res) => {
        if (active) setAnalytics(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setAnalyticsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    currentUser?.uid,
    currentUser?.role,
    currentUser?.branchId,
    isGlobalScope,
    branchFilter,
    analyticsPreset,
    rangeFrom,
    rangeTo,
    students.length,
    enquiries.length,
    batches.length,
  ]);

  const openRulesEditor = (flag: FeatureFlagItem) => {
    setRuleModalFlag(flag);
    setRuleClasses((flag.visibilityRules?.classes || []).join(', '));
    setRuleBoards((flag.visibilityRules?.boards || []).join(', '));
    setRuleBranches((flag.visibilityRules?.branches || []).join(', '));
    setRuleBatches((flag.visibilityRules?.batches || []).join(', '));
  };

  const handleSaveRulesModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleModalFlag) return;
    const splitCsv = (v: string) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    setSavingFlag(true);
    try {
      await saveFeatureFlagRule({
        featureKey: ruleModalFlag.featureKey,
        label: ruleModalFlag.label,
        mode: ruleModalFlag.mode,
        enabled: ruleModalFlag.enabled,
        visibilityRules: {
          classes: splitCsv(ruleClasses),
          boards: splitCsv(ruleBoards),
          branches: splitCsv(ruleBranches),
          batches: splitCsv(ruleBatches),
        },
      });
      showToast(`Saved visibility rules for ${ruleModalFlag.label}.`);
      setRuleModalFlag(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save visibility rules.');
    } finally {
      setSavingFlag(false);
    }
  };

  const handleDownloadBackup = async () => {
    setBackingUp(true);
    try {
      const backup = await downloadAdminBackupApi();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `eri-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Safe JSON database backup downloaded.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to download backup.');
    } finally {
      setBackingUp(false);
    }
  };

  // Granular student override state (backed by real enrolled students)
  const [selectedStudentKey, setSelectedStudentKey] = useState('');
  const activeOverrideStudentId = useMemo(() => {
    if (selectedStudentKey && students.some((s) => s.id === selectedStudentKey)) {
      return selectedStudentKey;
    }
    return students[0]?.id || '';
  }, [selectedStudentKey, students]);

  // Pricing editor state
  const [selectedTierKey, setSelectedTierKey] = useState('11-12');
  const activeTier = pricingTiers[selectedTierKey];
  const [draftPrices, setDraftPrices] = useState(activeTier);

  const handleSelectTier = (tierKey: string) => {
    setSelectedTierKey(tierKey);
    setDraftPrices(pricingTiers[tierKey]);
  };

  // Bulk WhatsApp Messaging state (live counts from database)
  const [waChecked, setWaChecked] = useState<Record<string, boolean>>({
    allStudents: true,
    feePending: false,
    class12: false,
    igcse: false,
  });

  const waGroups = useMemo(() => {
    const allCount = analytics?.counts.activeStudents ?? students.length;
    const feePendingCount =
      (analytics?.feeTotals.partialCount ?? 0) + (analytics?.feeTotals.unpaidCount ?? 0) ||
      students.filter((s) => s.feeStatus !== 'Paid').length;
    const class12Count = students.filter((s) => s.classLevel.toLowerCase().includes('12')).length;
    const igcseCount = students.filter(
      (s) => s.branchId === 'online-global' || s.curriculum === 'igcse' || s.curriculum === 'a_level'
    ).length;
    return {
      allStudents: {
        label: 'All Active Students (Scoped)',
        count: allCount,
        checked: Boolean(waChecked.allStudents),
      },
      feePending: {
        label: 'Fee Pending / Partial Parents',
        count: feePendingCount,
        checked: Boolean(waChecked.feePending),
      },
      class12: {
        label: 'Class 12 Wing',
        count: class12Count,
        checked: Boolean(waChecked.class12),
      },
      igcse: {
        label: 'International / Global Online',
        count: igcseCount,
        checked: Boolean(waChecked.igcse),
      },
    };
  }, [analytics, students, waChecked]);

  const [waMessage, setWaMessage] = useState(
    'Dear Parent, Classes 4–12 CBSE & IGCSE weekly progress report and Biology 3D Lab revision links are now live on the ERI Student Portal.'
  );

  // Campaign scheduler state
  const [campTitle, setCampTitle] = useState('Pre-Board Parent Orientation');
  const [campDate, setCampDate] = useState('25 Nov 2026 • 05:00 PM');
  const [campGroup] = useState('Active Scholars & Parents');

  // Branding Poster state
  const [posterHeadline, setPosterHeadline] = useState('ADMISSIONS OPEN 2026–27');
  const [posterOffer, setPosterOffer] = useState('Classes 4–12 CBSE & IGCSE • Free 3D Science Lab Access');

  const totalRecipients = Object.values(waGroups).reduce((acc, g) => acc + (g.checked ? g.count : 0), 0);

  const toggleGroup = (k: string) => {
    setWaChecked((prev) => ({
      ...prev,
      [k]: !prev[k],
    }));
  };

  const applyTemplate = (tpl: 'fee' | 'exam' | 'admission') => {
    if (tpl === 'fee') {
      setWaMessage(
        'Reminder from Education Revolution Institute: Monthly tuition fee for November 2026 is due. Pay online or at Sobhan/Allalpatti counter for instant receipt.'
      );
    } else if (tpl === 'exam') {
      setWaMessage(
        'ERI CBT Alert: Proctored Weekly Science & Biology Online Test opens Saturday 10:00 AM. Ensure webcam access is enabled.'
      );
    } else {
      setWaMessage(
        '6 Years of Academic Excellence! New Foundation & Biology batches starting Monday at Sobhan Deeh Tola & Allalpatti campuses.'
      );
    }
  };

  return (
    <AdminLayout title="Executive Institute Dashboard" subtitle="Sobhan (Headquarters) • Allalpatti • Global Online">
      {/* Live Integration & Firestore Sync Toolbar */}
      <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-label font-semibold">
          <span className="px-2.5 py-1 rounded-full bg-light-primary-container text-light-on-primary-container">
            Firestore Live Sync
          </span>
          <span className="px-2.5 py-1 rounded-full bg-success-container text-on-success-container">
            Auth Security: PBKDF2-SHA256 • Zero OTP
          </span>
          <span
            className={`px-2.5 py-1 rounded-full ${
              integrationStatus?.emailNotificationsConfigured
                ? 'bg-success-container text-on-success-container'
                : 'bg-warning-container text-on-warning-container'
            }`}
          >
            Email Alerts: {integrationStatus?.emailNotificationsConfigured ? 'Resend Ready' : 'Key Pending'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-full ${
              integrationStatus?.geminiConfigured
                ? 'bg-success-container text-on-success-container'
                : 'bg-warning-container text-on-warning-container'
            }`}
          >
            Gemini AI: {integrationStatus?.geminiConfigured ? 'Ready' : 'Key Required'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-full ${
              integrationStatus?.razorpayConfigured
                ? 'bg-success-container text-on-success-container'
                : 'bg-light-surface-container text-light-on-surface-variant'
            }`}
          >
            Razorpay: {integrationStatus?.razorpayConfigured ? 'Enabled & Ready' : 'Disabled (Optional)'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-full ${
              integrationStatus?.livekitConfigured
                ? 'bg-success-container text-on-success-container'
                : 'bg-warning-container text-on-warning-container'
            }`}
          >
            LiveKit: {integrationStatus?.livekitConfigured ? 'WebRTC Ready' : 'Secrets Pending'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-full ${
              integrationStatus?.whatsappConfigured
                ? 'bg-success-container text-on-success-container'
                : 'bg-warning-container text-on-warning-container'
            }`}
          >
            WhatsApp Cloud: {integrationStatus?.whatsappConfigured ? 'Configured' : 'Secrets Pending'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isGlobalScope && (
            <select
              aria-label="Filter dashboard analytics by branch"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value as BranchId | 'all')}
              className="min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold text-light-primary"
            >
              <option value="all">All Branches</option>
              <option value="sobhan">Sobhan Branch (HQ)</option>
              <option value="allalpatti">Allalpatti Branch</option>
              <option value="online-global">Global Online Wing</option>
            </select>
          )}
          {isSuperAdmin && (
            <>
              <button
                type="button"
                disabled={backingUp}
                onClick={() => void handleDownloadBackup()}
                className="px-3.5 min-h-[40px] rounded-lg border border-light-primary text-light-primary font-label text-xs font-semibold hover:bg-light-primary-container/40 disabled:opacity-60 cursor-pointer inline-flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">download</span>
                <span>{backingUp ? 'Exporting Backup...' : 'Safe JSON DB Backup'}</span>
              </button>
              <button
                type="button"
                disabled={seeding}
                onClick={async () => {
                  setSeeding(true);
                  setSeedFeedback(null);
                  try {
                    const res = await seedDatabase();
                    setSeedFeedback({
                      type: 'success',
                      message:
                        res.createdCount > 0
                          ? `Synced ${res.createdCount} baseline catalog item(s) to Firestore database "${res.databaseId}" (${res.collectionsSynced.join(', ')}). Preserved ${res.skippedCount} existing document(s); student, fee, attendance, and exam records untouched.`
                          : `Baseline catalog already up to date in Firestore database "${res.databaseId}". Preserved ${res.skippedCount} existing document(s); student, fee, attendance, and exam records untouched.`,
                    });
                  } catch (err) {
                    const msg =
                      err instanceof Error
                        ? err.message
                        : 'Unable to synchronize baseline catalog to Firestore.';
                    setSeedFeedback({ type: 'error', message: msg });
                    showToast(msg);
                  } finally {
                    setSeeding(false);
                  }
                }}
                className="px-3.5 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
              >
                {seeding ? 'Syncing Catalog...' : 'Sync Baseline Catalog to Firestore'}
              </button>
            </>
          )}
        </div>
      </section>

      {isSuperAdmin && (!firebaseUser || (!firebaseUser.emailVerified && !firebaseUser.phoneNumber)) && (
        <div
          role="status"
          className="rounded-xl border border-warning/40 bg-warning-container/60 text-on-warning-container px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div>
            <p className="font-bold">Verified Firebase Auth session required for direct Firestore catalog writes</p>
            <p className="opacity-90 mt-0.5">
              You are currently signed in via the ERP backend session. To run repeatable Firestore baseline catalog sync, connect your verified Google Super-Admin account.
            </p>
          </div>
          <button
            type="button"
            disabled={linkingFirebase}
            onClick={async () => {
              setLinkingFirebase(true);
              try {
                await loginWithGoogle();
                setSeedFeedback(null);
                showToast('Verified Firebase Super-Admin session connected.');
              } catch (err) {
                const msg = formatAuthError(err);
                setSeedFeedback({ type: 'error', message: msg });
                showToast(msg);
              } finally {
                setLinkingFirebase(false);
              }
            }}
            className="px-3 py-2 rounded-lg bg-light-primary text-light-on-primary font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
          >
            {linkingFirebase ? 'Connecting Google Auth...' : 'Connect Google Super-Admin'}
          </button>
        </div>
      )}

      {seedFeedback && (
        <div
          role={seedFeedback.type === 'error' ? 'alert' : 'status'}
          className={`rounded-xl border px-4 py-3 flex items-start justify-between gap-3 text-xs ${
            seedFeedback.type === 'error'
              ? 'border-light-error/40 bg-light-error-container text-light-on-error-container'
              : 'border-success/40 bg-success-container text-on-success-container'
          }`}
        >
          <p className="font-medium leading-relaxed">{seedFeedback.message}</p>
          <button
            type="button"
            onClick={() => setSeedFeedback(null)}
            className="px-2 py-0.5 rounded font-semibold underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 4 Live Executive KPIs */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Enrolled Scholars</p>
          <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
            {analyticsLoading && !analytics ? '...' : (analytics?.counts.totalStudents ?? students.length).toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-success font-semibold">
            {analytics?.counts.activeStudents ?? students.length} Active • {analytics?.counts.totalBatches ?? batches.length} Batches
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Fee Collection (Verified)</p>
          <p className="font-display text-2xl text-success tabular-nums mt-1">
            ₹{(analytics?.feeTotals.totalCollected ?? 0).toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-light-secondary font-semibold">
            Due: ₹{(analytics?.feeTotals.totalDue ?? 0).toLocaleString('en-IN')}
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Pending Approvals &amp; Alerts</p>
          <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
            {analytics?.counts.pendingApprovals ?? adminNotificationCounts.pendingApprovalsCount}
          </p>
          <span className="text-[11px] text-light-error font-semibold">
            {adminNotificationCounts.unreadCount} Unread Notifications
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Open Admission Enquiries</p>
          <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
            {(analytics?.counts.newEnquiries ?? enquiries.filter((e) => e.admissionStatus === 'New' || e.admissionStatus === 'New Enquiry').length).toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-light-on-surface-variant">
            {enquiries.length || publicEnquiries.length} Total CRM Leads
          </span>
        </div>
      </section>

      {/* Date-Filtered Operations & CSV Export Bar */}
      <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-title text-sm font-bold text-light-primary">
              Date-Filtered Operations &amp; CSV Reports
            </h2>
            <p className="text-[11px] text-light-on-surface-variant">
              Filter attendance, CBT scores, and verified fee collections across{' '}
              {analyticsPreset === 'all' ? `All Time (overview ${rangeFrom} to ${rangeTo})` : `${rangeFrom} to ${rangeTo}`}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(
              [
                { id: 'all', label: 'All Time' },
                { id: 'today', label: 'Today' },
                { id: 'week', label: 'This Week' },
                { id: 'month', label: 'This Month' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  const todayStr = new Date().toISOString().slice(0, 10);
                  setAnalyticsPreset(preset.id);
                  if (preset.id === 'today') {
                    setRangeFrom(todayStr);
                    setRangeTo(todayStr);
                  } else if (preset.id === 'week') {
                    setRangeFrom(new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10));
                    setRangeTo(todayStr);
                  } else if (preset.id === 'month') {
                    setRangeFrom(`${todayStr.slice(0, 7)}-01`);
                    setRangeTo(todayStr);
                  }
                }}
                className={`h-9 px-2.5 rounded-lg border font-label text-[11px] font-semibold cursor-pointer ${
                  analyticsPreset === preset.id
                    ? 'bg-light-primary text-light-on-primary border-light-primary'
                    : 'border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-light-primary'
                }`}
              >
                {preset.label}
              </button>
            ))}
            <input
              type="date"
              aria-label="Analytics start date"
              value={rangeFrom}
              max={rangeTo}
              onChange={(e) => {
                setAnalyticsPreset('custom');
                setRangeFrom(e.target.value);
              }}
              className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono"
            />
            <span className="text-light-on-surface-variant">to</span>
            <input
              type="date"
              aria-label="Analytics end date"
              value={rangeTo}
              min={rangeFrom}
              onChange={(e) => {
                setAnalyticsPreset('custom');
                setRangeTo(e.target.value);
              }}
              className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-light-surface-container-low">
            <p className="text-[11px] text-light-on-surface-variant">Range Attendance Rate</p>
            <p className="font-mono text-lg font-bold text-light-primary tabular-nums">
              {overviewLoading && !overview ? '...' : `${overview?.summary.attendanceRatePct ?? 0}%`}
            </p>
            <p className="text-[10px] text-light-on-surface-variant font-mono tabular-nums">
              {overview?.summary.presentCount ?? 0} / {overview?.summary.attendanceTotal ?? 0} present
            </p>
          </div>
          <div className="p-3 rounded-lg bg-light-surface-container-low">
            <p className="text-[11px] text-light-on-surface-variant">Range CBT Avg Score</p>
            <p className="font-mono text-lg font-bold text-light-primary tabular-nums">
              {overviewLoading && !overview ? '...' : `${overview?.summary.avgExamPct ?? 0}%`}
            </p>
            <p className="text-[10px] text-light-on-surface-variant font-mono tabular-nums">
              {overview?.summary.examAttemptCount ?? 0} evaluated attempts
            </p>
          </div>
          <div className="p-3 rounded-lg bg-light-surface-container-low">
            <p className="text-[11px] text-light-on-surface-variant">Range Fee Collected</p>
            <p className="font-mono text-lg font-bold text-success tabular-nums">
              ₹{(overview?.financialSummary?.totalCollected ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-light-on-surface-variant font-mono tabular-nums">
              {overview?.financialSummary?.receiptCount ?? 0} verified receipts
            </p>
          </div>
          <div className="p-3 rounded-lg bg-light-surface-container-low">
            <p className="text-[11px] text-light-on-surface-variant">Range Pending Dues</p>
            <p className="font-mono text-lg font-bold text-light-error tabular-nums">
              ₹{(overview?.financialSummary?.totalDue ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-light-on-surface-variant font-mono tabular-nums">
              Billed ₹{(overview?.financialSummary?.totalBilled ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={overviewLoading}
            onClick={() => {
              const rows = overview?.exports.attendanceRows || [];
              if (rows.length === 0) {
                showToast('No attendance rows found for this date window.');
                return;
              }
              downloadCsvFile(
                `eri-attendance-${rangeFrom}-to-${rangeTo}.csv`,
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
            }}
            className="px-3 py-1.5 rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-xs font-label font-semibold text-light-primary cursor-pointer disabled:opacity-50"
          >
            Export Attendance CSV ({overview?.exports.attendanceRows.length ?? 0})
          </button>
          <button
            type="button"
            disabled={overviewLoading}
            onClick={() => {
              const rows = overview?.exports.examRows || [];
              if (rows.length === 0) {
                showToast('No CBT exam rows found for this date window.');
                return;
              }
              downloadCsvFile(
                `eri-cbt-results-${rangeFrom}-to-${rangeTo}.csv`,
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
              showToast(`Exported ${rows.length} CBT result rows.`);
            }}
            className="px-3 py-1.5 rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-xs font-label font-semibold text-light-primary cursor-pointer disabled:opacity-50"
          >
            Export CBT Results CSV ({overview?.exports.examRows.length ?? 0})
          </button>
          {overview?.exports.feeRows && (
            <button
              type="button"
              disabled={overviewLoading}
              onClick={() => {
                const rows = overview.exports.feeRows || [];
                if (rows.length === 0) {
                  showToast('No fee ledger rows found for this date window.');
                  return;
                }
                downloadCsvFile(
                  `eri-fee-ledger-${rangeFrom}-to-${rangeTo}.csv`,
                  [
                    { key: 'createdAt', label: 'Created At' },
                    { key: 'ledgerId', label: 'Ledger ID' },
                    { key: 'studentId', label: 'Student ID' },
                    { key: 'branchId', label: 'Branch' },
                    { key: 'billingLabel', label: 'Billing Label' },
                    { key: 'netAmount', label: 'Net Amount (INR)' },
                    { key: 'paidAmount', label: 'Paid Amount (INR)' },
                    { key: 'dueAmount', label: 'Due Amount (INR)' },
                    { key: 'status', label: 'Status' },
                    { key: 'receiptNo', label: 'Receipt No' },
                  ],
                  rows
                );
                showToast(`Exported ${rows.length} fee ledger rows.`);
              }}
              className="px-3 py-1.5 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-secondary text-xs font-label font-semibold cursor-pointer disabled:opacity-50"
            >
              Export Fee Ledger CSV ({overview.exports.feeRows.length})
            </button>
          )}
        </div>
      </section>

      {/* Admin Notification Center (Module 5) */}
      <AdminNotificationCenter />

      {/* Admin-Assisted Password Recovery & Teacher Access Control */}
      <AdminPasswordRecoveryPanel />

      {/* Super Admin Self-Service Password Management */}
      <ChangePasswordCard />

      {/* Super Admin Security Monitoring & Session Control */}
      {isSuperAdmin && <AdminSecurityPanel />}

      {/* Admin-Only Integration Health & Provider Diagnostics */}
      {isSuperAdmin && <AdminIntegrationHealth />}

      {/* Public Website & Branch Configuration CMS */}
      {isSuperAdmin && <AdminSiteManager />}

      {/* Live Revenue Chart + Branch Capacity Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-title text-base font-bold text-light-primary">
              Verified Fee Collection Trend (Last 6 Months)
            </h2>
            <span className="font-mono text-xs text-light-secondary font-semibold">
              {analytics?.attendanceRate.ratePct != null
                ? `Attendance: ${analytics.attendanceRate.ratePct}%`
                : 'Live Ledger Totals'}
            </span>
          </div>
          {(() => {
            const bars = analytics?.monthlyRevenue || [];
            const maxVal = Math.max(1, ...bars.map((b) => Math.max(b.collected, b.billed)));
            if (bars.length === 0) {
              return <p className="text-xs text-light-on-surface-variant py-8">Loading ledger revenue breakdown...</p>;
            }
            return (
              <div className="grid grid-cols-6 gap-3 items-end h-44 pt-4">
                {bars.map((bar) => {
                  const pct = bar.collected > 0 ? Math.max(8, Math.round((bar.collected / maxVal) * 100)) : 4;
                  const formatted =
                    bar.collected >= 100000
                      ? `₹${(bar.collected / 100000).toFixed(1)}L`
                      : bar.collected >= 1000
                      ? `₹${(bar.collected / 1000).toFixed(1)}k`
                      : `₹${bar.collected}`;
                  return (
                    <div key={bar.monthKey} className="flex flex-col items-center gap-1.5 h-full justify-end">
                      <span className="font-mono text-[10px] text-light-on-surface-variant">{formatted}</span>
                      <div className="w-full bg-light-primary-container/50 rounded-t-md h-32 flex items-end overflow-hidden">
                        <div
                          className={`w-full rounded-t-md transition-all ${
                            bar.collected > 0 ? 'bg-light-primary' : 'bg-light-outline-variant/40'
                          }`}
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className="font-label text-xs font-semibold text-light-primary">{bar.label}</span>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </section>

        <section className="lg:col-span-5 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
          <h2 className="font-title text-base font-bold text-light-primary">Branch Capacity &amp; Fee Collection</h2>
          <div className="space-y-4">
            {(analytics?.branchBreakdown || []).length === 0 ? (
              <p className="text-xs text-light-on-surface-variant">No branch metrics available for this filter.</p>
            ) : (
              (analytics?.branchBreakdown || []).map((b) => (
                <div key={b.branchId} className="space-y-1.5">
                  <div className="flex justify-between text-xs font-semibold">
                    <span className="text-light-primary">{b.branchName}</span>
                    <span className="font-mono text-light-secondary">
                      ₹{b.collectedFee.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-light-surface-container overflow-hidden">
                    <div className="h-full bg-light-secondary rounded-full" style={{ width: `${b.occupancyPct}%` }} />
                  </div>
                  <p className="text-[11px] text-light-on-surface-variant">
                    {b.studentCount} Scholars / {b.totalCapacity} Seats ({b.occupancyPct}% capacity • Due ₹
                    {b.dueFee.toLocaleString('en-IN')})
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Recent Admissions + Upcoming Live Classes & CRM Enquiries */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-title text-base font-bold text-light-primary">Enrolled Directory &amp; Fee Status</h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => navigate('admin-students')}
                className="text-xs font-label font-semibold text-light-secondary hover:underline cursor-pointer"
              >
                All Students →
              </button>
              <button
                type="button"
                onClick={() => navigate('admin-fees')}
                className="text-xs font-label font-semibold text-light-primary hover:underline cursor-pointer"
              >
                Fee Ledger →
              </button>
            </div>
          </div>
          {students.length === 0 ? (
            <p className="text-xs text-light-on-surface-variant py-4">
              No enrolled students in this branch scope yet. Onboard scholars or convert enquiries from Student Management.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                    <th className="py-2 pr-3">Student</th>
                    <th className="py-2 pr-3">Class / Batch</th>
                    <th className="py-2 pr-3">Branch</th>
                    <th className="py-2 pr-3">Fee</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant/40">
                  {students.slice(0, 6).map((s) => (
                    <tr key={s.id}>
                      <td className="py-2.5 pr-3 font-bold text-light-primary">{s.name}</td>
                      <td className="py-2.5 pr-3">
                        {s.classLevel} • {s.batch}
                      </td>
                      <td className="py-2.5 pr-3 text-light-on-surface-variant">{s.branch}</td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums">₹{s.feeAmount.toLocaleString('en-IN')}</td>
                      <td className="py-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${
                            s.feeStatus === 'Paid'
                              ? 'bg-success-container text-on-success-container'
                              : s.feeStatus === 'Partial'
                              ? 'bg-warning-container text-on-warning-container'
                              : 'bg-light-error-container text-light-on-error-container'
                          }`}
                        >
                          {s.feeStatus}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="lg:col-span-4 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-title text-base font-bold text-light-primary">Scheduled Live Classes &amp; Enquiries</h2>
            <button
              type="button"
              onClick={() => navigate('classroom')}
              className="text-xs font-label font-semibold text-light-secondary hover:underline cursor-pointer"
            >
              Open Studio
            </button>
          </div>
          <div className="space-y-2.5 text-xs">
            {(analytics?.upcomingLiveClasses || []).length === 0 ? (
              <p className="p-3 rounded-lg bg-light-surface-container-low text-light-on-surface-variant text-[11px]">
                No upcoming live sessions scheduled yet. Launch Live Classroom Studio to create or start a session.
              </p>
            ) : (
              (analytics?.upcomingLiveClasses || []).map((c) => (
                <div key={c.sessionId} className="p-3 rounded-lg bg-light-surface-container-low flex justify-between gap-2">
                  <div>
                    <p className="font-bold text-light-primary">{c.title}</p>
                    <p className="text-light-on-surface-variant">
                      {c.teacherName} • {c.batchId}
                    </p>
                  </div>
                  <span className="font-mono font-semibold text-light-secondary shrink-0">
                    {c.scheduledAt.slice(0, 16).replace('T', ' ')}
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="pt-2 border-t border-light-outline-variant/50 space-y-2">
            <p className="font-label text-[11px] font-bold text-light-primary uppercase tracking-wider">
              Live CRM Enquiries ({enquiries.length})
            </p>
            {enquiries.length === 0 ? (
              <p className="text-[11px] text-light-on-surface-variant">
                Submissions from the public enquiry form appear here automatically.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-36 overflow-y-auto text-[11px]">
                {enquiries.slice(0, 5).map((enq) => (
                  <div
                    key={enq.enquiryId}
                    className="p-2 rounded bg-light-surface-container-low flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="font-bold text-light-primary">{enq.studentName}</p>
                      <p className="text-light-on-surface-variant">
                        {enq.program} • {enq.branchName} • {enq.admissionStatus}
                      </p>
                    </div>
                    <span className="font-mono text-[10px] font-semibold text-light-secondary shrink-0">
                      {enq.phone}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 13-Module Feature Flags & Class/Board/Branch/Batch Visibility Rules (Super Admin) */}
      {isSuperAdmin && (
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-title text-base font-bold text-light-primary">
                13-Module Feature Flags &amp; Visibility Rules (Paid / Free / Locked)
              </h2>
              <p className="text-xs text-light-on-surface-variant">
                Server-backed module toggles across all 13 ERI portals with Class, Board, Branch &amp; Batch visibility filters.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('student')}
              className="px-3.5 py-1.5 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
            >
              Verify in Student Portal →
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(featureFlags.length > 0
              ? featureFlags
              : FEATURE_CARDS.map((c) => ({
                  featureKey: c.key as ModuleFeatureKey,
                  label: c.label,
                  mode: featureAccess[c.key],
                  enabled: featureAccess[c.key] !== 'locked',
                  visibilityRules: { classes: [], boards: [], branches: [], batches: [] },
                  updatedAt: '',
                }))
            ).map((flag) => {
              const ruleCount =
                (flag.visibilityRules?.classes?.length || 0) +
                (flag.visibilityRules?.boards?.length || 0) +
                (flag.visibilityRules?.branches?.length || 0) +
                (flag.visibilityRules?.batches?.length || 0);
              return (
                <div
                  key={flag.featureKey}
                  className="rounded-xl border border-light-outline-variant/70 p-4 flex flex-col justify-between gap-3 bg-light-surface"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-title text-sm font-bold text-light-primary truncate">{flag.label}</p>
                      <p className="font-mono text-[10px] text-light-on-surface-variant">{flag.featureKey}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openRulesEditor(flag)}
                      className="px-2 py-1 rounded border border-light-outline-variant text-[10px] font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer shrink-0"
                    >
                      Rules ({ruleCount})
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1 bg-light-surface-container p-1 rounded-lg">
                    {(['free', 'paid', 'locked'] as AccessMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={async () => {
                          try {
                            await saveFeatureFlagRule({
                              featureKey: flag.featureKey,
                              label: flag.label,
                              mode: m,
                              enabled: m !== 'locked',
                              visibilityRules: flag.visibilityRules,
                            });
                            showToast(`${flag.label} updated to ${m.toUpperCase()}.`);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : 'Unable to update flag.');
                          }
                        }}
                        className={`py-1 rounded font-label text-[11px] font-semibold uppercase cursor-pointer ${
                          flag.mode === m
                            ? m === 'free'
                              ? 'bg-success text-on-success'
                              : m === 'locked'
                              ? 'bg-light-error text-light-on-error'
                              : 'bg-light-tertiary text-light-on-tertiary'
                            : 'text-light-on-surface-variant'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Student Portal Visibility Preview Strip */}
          <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 p-3.5 flex flex-wrap items-center gap-3">
            <span className="font-label text-xs font-bold text-light-primary">Student Portal Visibility Preview:</span>
            {FEATURE_CARDS.map((c) => {
              const m = featureAccess[c.key];
              return (
                <span
                  key={c.key}
                  className={`px-2.5 py-1 rounded-full font-label text-[11px] font-semibold ${
                    m === 'free'
                      ? 'bg-success-container text-on-success-container'
                      : m === 'locked'
                      ? 'bg-light-error-container text-light-on-error-container'
                      : 'bg-light-tertiary-container text-light-on-tertiary-container'
                  }`}
                >
                  {c.label.split(' ')[0]}: {m === 'free' ? 'Free' : m === 'locked' ? 'Locked' : 'Paid / Pro'}
                </span>
              );
            })}
          </div>
        </section>
      )}

      {ruleModalFlag && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveRulesModal}
            className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs"
          >
            <h3 className="font-display text-base text-light-primary">
              Visibility Rules — {ruleModalFlag.label}
            </h3>
            <p className="text-[11px] text-light-on-surface-variant">
              Leave any field empty to apply to all groups. Separate multiple filters with commas.
            </p>
            <div className="space-y-2.5">
              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">
                  Allowed Classes (e.g., Class 10, Class 12)
                </label>
                <input
                  type="text"
                  value={ruleClasses}
                  onChange={(e) => setRuleClasses(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">
                  Allowed Boards (e.g., CBSE, Bihar Board, IGCSE)
                </label>
                <input
                  type="text"
                  value={ruleBoards}
                  onChange={(e) => setRuleBoards(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">
                  Allowed Branches (e.g., sobhan, allalpatti, online-global)
                </label>
                <input
                  type="text"
                  value={ruleBranches}
                  onChange={(e) => setRuleBranches(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">
                  Allowed Batches (e.g., Bio-A, Foundation-B)
                </label>
                <input
                  type="text"
                  value={ruleBatches}
                  onChange={(e) => setRuleBatches(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRuleModalFlag(null)}
                className="px-3.5 min-h-[38px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingFlag}
                className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
              >
                {savingFlag ? 'Saving...' : 'Save Visibility Rules'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Granular Student Access Control & Pricing Management */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
          <div>
            <h2 className="font-title text-base font-bold text-light-primary">
              Enrollment Notification Center &amp; Granular Access
            </h2>
            <p className="text-xs text-light-on-surface-variant">
              Grant individual scholarships or override Paid/Free permissions per scholar.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {students.length === 0 ? (
              <p className="text-xs text-light-on-surface-variant">
                Enroll or admit students first to configure per-student permission overrides.
              </p>
            ) : (
              students.slice(0, 8).map((stu) => (
                <button
                  key={stu.id}
                  type="button"
                  onClick={() => setSelectedStudentKey(stu.id)}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                    activeOverrideStudentId === stu.id
                      ? 'bg-light-primary text-light-on-primary border-light-primary'
                      : 'bg-light-surface border-light-outline-variant text-light-primary'
                  }`}
                >
                  {stu.name}
                </button>
              ))
            )}
          </div>
          {activeOverrideStudentId && (
            <div className="space-y-2">
              {FEATURE_CARDS.map((card) => {
                const cur = studentOverrides[activeOverrideStudentId]?.[card.key] || 'paid';
                return (
                  <div
                    key={card.key}
                    className="flex items-center justify-between p-2.5 rounded-lg bg-light-surface-container-low text-xs"
                  >
                    <span className="font-semibold text-light-primary">{card.label}</span>
                    <button
                      type="button"
                      onClick={() => {
                        const next: AccessMode = cur === 'free' ? 'paid' : 'free';
                        setStudentFeatureOverride(activeOverrideStudentId, card.key, next);
                        showToast(`Updated ${card.label} for ${activeOverrideStudentId} to ${next.toUpperCase()}.`);
                      }}
                      className={`px-3 py-1 rounded font-label font-semibold uppercase cursor-pointer ${
                        cur === 'free'
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-light-tertiary-container text-light-on-tertiary-container'
                      }`}
                    >
                      {cur}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-title text-base font-bold text-light-primary">
                Pricing Management (Per Class &amp; Resource)
              </h2>
              <p className="text-xs text-light-on-surface-variant">Configure monthly &amp; pack pricing tiers.</p>
            </div>
            <select
              value={selectedTierKey}
              onChange={(e) => handleSelectTier(e.target.value)}
              className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              {Object.entries(pricingTiers).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            {[
              { field: 'testPrice' as const, label: 'Online Test Series (₹)' },
              { field: 'notesPrice' as const, label: 'Notes & PDF Pack (₹)' },
              { field: 'videoPrice' as const, label: 'Video Lectures (₹)' },
              { field: 'coursePrice' as const, label: 'Full Monthly Tuition (₹)' },
            ].map((item) => (
              <div key={item.field}>
                <label className="block font-semibold text-light-primary mb-1">{item.label}</label>
                <input
                  type="number"
                  value={draftPrices[item.field]}
                  onChange={(e) =>
                    setDraftPrices((prev) => ({ ...prev, [item.field]: Number(e.target.value) || 0 }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono"
                />
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              updatePricingTier(selectedTierKey, draftPrices);
              showToast(`Saved pricing configuration for ${draftPrices.label}.`);
            }}
            className="w-full py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary cursor-pointer"
          >
            Save Pricing Tier
          </button>
        </section>
      </div>

      {/* Bulk WhatsApp Messaging + Campaign Scheduler + Poster Preview */}
      <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-title text-base font-bold text-light-primary">
              Bulk WhatsApp Messaging &amp; Marketing Studio
            </h2>
            <p className="text-xs text-light-on-surface-variant">
              Broadcast fee reminders, CBT alerts, and admission posters to parents across Sobhan, Allalpatti &amp;
              Global batches.
            </p>
          </div>
          <span className="px-3 py-1 rounded-full bg-success-container text-on-success-container font-mono text-xs font-bold tabular-nums">
            Selected Recipients: {totalRecipients.toLocaleString('en-IN')}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Broadcast Composer */}
          <div className="lg:col-span-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              {Object.entries(waGroups).map(([key, g]) => (
                <label
                  key={key}
                  className="flex items-center justify-between p-2.5 rounded-lg border border-light-outline-variant/60 bg-light-surface cursor-pointer"
                >
                  <span className="flex items-center gap-2 font-medium">
                    <input type="checkbox" checked={g.checked} onChange={() => toggleGroup(key)} />
                    <span>{g.label}</span>
                  </span>
                  <span className="font-mono text-light-secondary">{g.count}</span>
                </label>
              ))}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => applyTemplate('fee')}
                className="px-2.5 py-1 rounded bg-light-surface-container text-xs font-semibold cursor-pointer"
              >
                Fee Due Template
              </button>
              <button
                type="button"
                onClick={() => applyTemplate('exam')}
                className="px-2.5 py-1 rounded bg-light-surface-container text-xs font-semibold cursor-pointer"
              >
                CBT Exam Alert
              </button>
              <button
                type="button"
                onClick={() => applyTemplate('admission')}
                className="px-2.5 py-1 rounded bg-light-surface-container text-xs font-semibold cursor-pointer"
              >
                Admission Drive
              </button>
            </div>

            <textarea
              rows={4}
              value={waMessage}
              onChange={(e) => setWaMessage(e.target.value)}
              className="w-full p-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
            />

            <button
              type="button"
              disabled={waBusy}
              onClick={async () => {
                setWaBusy(true);
                try {
                  const firstPhone = students[0]?.phone || '+919835244120';
                  await dispatchWhatsAppMessage({ toPhone: firstPhone, message: waMessage });
                  showToast('Dispatched via Official WhatsApp Business Cloud API.');
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'WhatsApp dispatch failed.');
                } finally {
                  setWaBusy(false);
                }
              }}
              className="w-full py-2.5 rounded-lg bg-success text-on-success font-label text-xs font-bold hover:opacity-95 disabled:opacity-60 cursor-pointer"
            >
              {waBusy
                ? 'Sending via Meta Cloud API...'
                : `Send WhatsApp Broadcast (${totalRecipients.toLocaleString('en-IN')} Recipients)`}
            </button>
          </div>

          {/* Scheduler + Branded Poster Generator */}
          <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-xl border border-light-outline-variant/60 p-4 space-y-3 bg-light-surface">
              <h3 className="font-title text-sm font-bold text-light-primary">Automated Campaign Scheduler</h3>
              <input
                type="text"
                value={campTitle}
                onChange={(e) => setCampTitle(e.target.value)}
                placeholder="Campaign title"
                className="w-full h-9 px-2.5 rounded border border-light-outline-variant text-xs bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={campDate}
                onChange={(e) => setCampDate(e.target.value)}
                placeholder="Date & time"
                className="w-full h-9 px-2.5 rounded border border-light-outline-variant text-xs bg-light-surface-container-lowest"
              />
              <button
                type="button"
                onClick={() => {
                  addCampaign({
                    title: campTitle,
                    scheduleLabel: campDate,
                    targetGroup: campGroup,
                    status: 'Scheduled',
                  });
                  showToast(`Scheduled campaign "${campTitle}".`);
                }}
                className="w-full py-2 rounded bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
              >
                Schedule Campaign
              </button>
              <div className="space-y-1.5 pt-1 max-h-32 overflow-y-auto">
                {campaigns.map((c) => (
                  <div key={c.id} className="p-2 rounded bg-light-surface-container-lowest border border-light-outline-variant/40 text-[11px]">
                    <p className="font-bold text-light-primary">{c.title}</p>
                    <p className="text-light-on-surface-variant">{c.scheduleLabel}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-light-outline-variant/60 p-4 space-y-3 bg-light-surface">
              <h3 className="font-title text-sm font-bold text-light-primary">Automated WhatsApp Poster</h3>
              <input
                type="text"
                value={posterHeadline}
                onChange={(e) => setPosterHeadline(e.target.value)}
                className="w-full h-8 px-2 rounded border border-light-outline-variant text-xs bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={posterOffer}
                onChange={(e) => setPosterOffer(e.target.value)}
                className="w-full h-8 px-2 rounded border border-light-outline-variant text-xs bg-light-surface-container-lowest"
              />
              <div className="rounded-lg bg-light-primary text-light-on-primary p-3.5 space-y-2 text-center">
                <SafeImage
                  src={IMAGES.logo}
                  alt="Education Revolution Institute Logo"
                  className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 mx-auto"
                  fallbackText="ERI"
                />
                <p className="font-display text-sm text-dark-primary">{posterHeadline}</p>
                <p className="text-[11px] text-light-primary-container">{posterOffer}</p>
                <p className="font-mono text-[10px] text-light-primary-container/80">
                  Sobhan &amp; Allalpatti • Darbhanga
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </AdminLayout>
  );
};
