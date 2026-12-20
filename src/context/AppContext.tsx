import React, { createContext, useContext, useEffect, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AccessGrantItem,
  AccessMode,
  AdminNotificationCounts,
  AdminNotificationItem,
  AdmissionApplicationItem,
  AnnouncementItem,
  AssignmentItem,
  AuditLogItem,
  AuthCapabilities,
  BatchRecordItem,
  EnquiryRecordItem,
  ExamSessionRecord,
  FeatureFlagItem,
  FeatureKey,
  FeatureVisibilityRules,
  FeeLedgerEntry,
  FeeLedgerSummary,
  FeePlanRecord,
  IntegrationStatus,
  ModuleFeatureKey,
  PublicEnquiryRecord,
  PublicSiteData,
  QuestionBankItem,
  RouteId,
  ScheduledCampaign,
  SimulationCatalogItem,
  StudentRecord,
  StudentVideoProgress,
  StudyMaterialItem,
  TimezoneCode,
  UserAccountProfile,
} from '../types';
import {
  INITIAL_ANNOUNCEMENTS,
  INITIAL_CAMPAIGNS,
  INITIAL_SIMULATIONS,
  INITIAL_STUDY_MATERIALS,
} from '../data/instituteCatalog';
import { testFirestoreConnection } from '../services/firebase';
import {
  canAccessRoute,
  isAdminOrManagerRole,
  isAnyAdminRole,
  isSuperAdminRole,
  loadOrProvisionUserProfile,
  logoutSession,
  subscribeToAuth,
} from '../services/authService';
import {
  saveAnnouncementToFirestore,
  saveAssignmentToFirestore,
  saveCampaignToFirestore,
  saveFeatureConfigToFirestore,
  savePricingPlanToFirestore,
  saveQuestionToBank,
  saveSimulationToFirestore,
  saveStudentToFirestore,
  saveStudentVideoProgressToFirestore,
  saveStudyMaterialToFirestore,
  seedInstituteDatabase,
  SeedSyncResult,
  subscribeCollectionSafe,
  subscribePublicEnquiries,
} from '../services/dbService';
import {
  createAdminStudentApi,
  createFeeLedgerEntryApi,
  exchangeFirebaseSessionApi,
  fetchAdminAdmissions,
  fetchAdminAuditLogs,
  fetchAdminEnquiriesApi,
  fetchAdminNotifications,
  fetchAdminStudents,
  fetchAuthCapabilities,
  fetchBatchesApi,
  fetchFeatureFlagsApi,
  fetchFeeLedgerApi,
  fetchFeePlansApi,
  fetchIntegrationStatus,
  fetchPublicSiteData,
  fetchServerSession,
  logoutAllDevicesApi,
  logoutServerSession,
  onSessionReplaced,
  setApiSessionToken,
  updateAdminFeatureFlagsApi,
  updateFeeLedgerEntryApi,
} from '../services/apiService';
import { LoginPortalHint, parseRouteFromUrl, routeToPath } from '../utils/routing';

export interface ClassPricingTier {
  label: string;
  testPrice: number;
  notesPrice: number;
  videoPrice: number;
  coursePrice: number;
}

interface AppContextValue {
  route: RouteId;
  navigate: (to: RouteId, options?: { portal?: LoginPortalHint; resetToken?: string; replace?: boolean }) => void;
  intendedRoute: RouteId | null;
  setIntendedRoute: (to: RouteId | null) => void;
  loginInitialMode: 'signin' | 'register';
  setLoginInitialMode: (mode: 'signin' | 'register') => void;
  openLogin: (mode?: 'signin' | 'register', targetAfterAuth?: RouteId | null, portal?: LoginPortalHint) => void;
  requestProtectedNavigation: (target: RouteId) => boolean;
  publicSiteData: PublicSiteData | null;
  refreshPublicSiteData: () => Promise<void>;
  authReady: boolean;
  firebaseUser: User | null;
  currentUser: UserAccountProfile | null;
  setCurrentUser: React.Dispatch<React.SetStateAction<UserAccountProfile | null>>;
  firestoreStatus: 'checking' | 'connected' | 'offline' | 'error';
  integrationStatus: IntegrationStatus | null;
  authCapabilities: AuthCapabilities | null;
  adminNotifications: AdminNotificationItem[];
  adminNotificationCounts: AdminNotificationCounts;
  admissionApplications: AdmissionApplicationItem[];
  enquiries: EnquiryRecordItem[];
  batches: BatchRecordItem[];
  feePlans: FeePlanRecord[];
  feeLedger: FeeLedgerEntry[];
  feeSummary: FeeLedgerSummary;
  serverAuditLogs: AuditLogItem[];
  refreshAdminInbox: (options?: { includeArchivedStudents?: boolean; includeArchivedBatches?: boolean }) => Promise<void>;
  signOut: () => Promise<void>;
  logoutAllDevices: () => Promise<void>;
  seedDatabase: () => Promise<SeedSyncResult>;
  activeBranch: string;
  setActiveBranch: (branch: string) => void;
  studentCurriculum: 'cbse' | 'igcse';
  setStudentCurriculum: (c: 'cbse' | 'igcse') => void;
  timezone: TimezoneCode;
  setTimezone: (tz: TimezoneCode) => void;
  featureAccess: Record<FeatureKey, AccessMode>;
  setFeatureAccessMode: (key: FeatureKey, mode: AccessMode) => void;
  featureFlags: FeatureFlagItem[];
  refreshFeatureFlags: () => Promise<void>;
  saveFeatureFlagRule: (input: {
    featureKey: ModuleFeatureKey;
    label?: string;
    mode: AccessMode;
    enabled: boolean;
    visibilityRules?: FeatureVisibilityRules;
  }) => Promise<FeatureFlagItem[]>;
  studentOverrides: Record<string, Record<FeatureKey, AccessMode>>;
  setStudentFeatureOverride: (studentKey: string, feature: FeatureKey, mode: AccessMode) => void;
  accessGrants: AccessGrantItem[];
  pricingTiers: Record<string, ClassPricingTier>;
  updatePricingTier: (tierKey: string, tier: ClassPricingTier) => void;
  students: StudentRecord[];
  createStudent: typeof createAdminStudentApi;
  updateStudentFeeStatus: (id: string, status: 'Paid' | 'Partial' | 'Unpaid') => Promise<void>;
  announcements: AnnouncementItem[];
  addAnnouncement: (ann: Omit<AnnouncementItem, 'id' | 'date'>) => void;
  assignments: AssignmentItem[];
  addAssignment: (a: Omit<AssignmentItem, 'id' | 'authorUid'>) => Promise<void>;
  campaigns: ScheduledCampaign[];
  addCampaign: (c: Omit<ScheduledCampaign, 'id'>) => void;
  simulations: SimulationCatalogItem[];
  addSimulation: (sim: Omit<SimulationCatalogItem, 'id'>) => void;
  toggleSimulationEnabled: (id: string) => void;
  toggleSimulationPublished: (id: string) => void;
  activeSimId: string;
  launchSimulation: (simId: string) => void;
  activeLabSubject: 'All' | 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics';
  setActiveLabSubject: (s: 'All' | 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics') => void;
  studyMaterials: StudyMaterialItem[];
  addStudyMaterial: (m: Omit<StudyMaterialItem, 'id' | 'date'>) => void;
  activeVideoId: string;
  setActiveVideoId: (id: string) => void;
  videoProgress: Record<string, StudentVideoProgress>;
  saveVideoProgress: (videoId: string, progressPct: number, bookmarked: boolean, notes?: string) => Promise<void>;
  questionBank: QuestionBankItem[];
  saveQuestion: (q: Omit<QuestionBankItem, 'id'>) => Promise<void>;
  examSessions: ExamSessionRecord[];
  publicEnquiries: PublicEnquiryRecord[];
  toast: string | null;
  showToast: (msg: string) => void;
  sessionNotice: string | null;
  clearSessionNotice: () => void;
}

function getCurrentAppRoute(): RouteId {
  if (typeof window === 'undefined') return 'home';
  return parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search).route;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [route, setRoute] = useState<RouteId>(getCurrentAppRoute);
  const [intendedRoute, setIntendedRoute] = useState<RouteId | null>(null);
  const [loginInitialMode, setLoginInitialMode] = useState<'signin' | 'register'>('signin');
  const [publicSiteData, setPublicSiteData] = useState<PublicSiteData | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccountProfile | null>(null);
  const [firestoreStatus, setFirestoreStatus] = useState<'checking' | 'connected' | 'offline' | 'error'>('checking');
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [authCapabilities, setAuthCapabilities] = useState<AuthCapabilities | null>(null);
  const [adminNotifications, setAdminNotifications] = useState<AdminNotificationItem[]>([]);
  const [adminNotificationCounts, setAdminNotificationCounts] = useState<AdminNotificationCounts>({
    unreadCount: 0,
    newEnquiriesCount: 0,
    newRegistrationsCount: 0,
    pendingApprovalsCount: 0,
  });
  const [admissionApplications, setAdmissionApplications] = useState<AdmissionApplicationItem[]>([]);
  const [serverAuditLogs, setServerAuditLogs] = useState<AuditLogItem[]>([]);

  const [activeBranch, setActiveBranch] = useState<string>('All Branches (Sobhan + Allalpatti)');
  const [studentCurriculum, setStudentCurriculum] = useState<'cbse' | 'igcse'>('cbse');
  const [timezone, setTimezone] = useState<TimezoneCode>('GST');

  const [featureAccess, setFeatureAccess] = useState<Record<FeatureKey, AccessMode>>({
    notes: 'free',
    tests: 'paid',
    live: 'paid',
    labs: 'free',
    videos: 'paid',
    recordings: 'paid',
  });
  const [featureFlags, setFeatureFlags] = useState<FeatureFlagItem[]>([]);

  const [studentOverrides, setStudentOverrides] = useState<Record<string, Record<FeatureKey, AccessMode>>>({
    riya: { notes: 'free', tests: 'paid', live: 'paid', labs: 'free', videos: 'paid', recordings: 'paid' },
    zara: { notes: 'free', tests: 'free', live: 'free', labs: 'free', videos: 'free', recordings: 'free' },
    kabir: { notes: 'free', tests: 'paid', live: 'free', labs: 'free', videos: 'paid', recordings: 'paid' },
  });
  const [accessGrants, setAccessGrants] = useState<AccessGrantItem[]>([]);

  const [pricingTiers, setPricingTiers] = useState<Record<string, ClassPricingTier>>({
    '4-8': { label: 'Classes 4–8 (Foundation)', testPrice: 299, notesPrice: 199, videoPrice: 499, coursePrice: 1200 },
    '9-10': { label: 'Classes 9–10 (Board Prep)', testPrice: 499, notesPrice: 299, videoPrice: 799, coursePrice: 1800 },
    '11-12': { label: 'Classes 11–12 (Biology / NEET)', testPrice: 699, notesPrice: 399, videoPrice: 999, coursePrice: 2500 },
    igcse: { label: 'International IGCSE / A-Level', testPrice: 1499, notesPrice: 999, videoPrice: 2499, coursePrice: 6500 },
  });

  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [enquiries, setEnquiries] = useState<EnquiryRecordItem[]>([]);
  const [batches, setBatches] = useState<BatchRecordItem[]>([]);
  const [feePlans, setFeePlans] = useState<FeePlanRecord[]>([]);
  const [feeLedger, setFeeLedger] = useState<FeeLedgerEntry[]>([]);
  const [feeSummary, setFeeSummary] = useState<FeeLedgerSummary>({
    totalBase: 0,
    totalDiscount: 0,
    totalNet: 0,
    totalCollected: 0,
    totalDue: 0,
  });
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>(INITIAL_ANNOUNCEMENTS);
  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [campaigns, setCampaigns] = useState<ScheduledCampaign[]>(INITIAL_CAMPAIGNS);
  const [simulations, setSimulations] = useState<SimulationCatalogItem[]>(INITIAL_SIMULATIONS);
  const [activeSimId, setActiveSimId] = useState<string>('sim-che-01');
  const [activeLabSubject, setActiveLabSubject] = useState<'All' | 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics'>('All');
  const [studyMaterials, setStudyMaterials] = useState<StudyMaterialItem[]>(INITIAL_STUDY_MATERIALS);
  const [activeVideoId, setActiveVideoId] = useState<string>('vid-1');
  const [videoProgress, setVideoProgress] = useState<Record<string, StudentVideoProgress>>({});
  const [questionBank, setQuestionBank] = useState<QuestionBankItem[]>([]);
  const [examSessions, setExamSessions] = useState<ExamSessionRecord[]>([]);
  const [publicEnquiries, setPublicEnquiries] = useState<PublicEnquiryRecord[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  useEffect(() => {
    const syncRouteFromLocation = () => setRoute(getCurrentAppRoute());
    window.addEventListener('popstate', syncRouteFromLocation);
    window.addEventListener('hashchange', syncRouteFromLocation);
    return () => {
      window.removeEventListener('popstate', syncRouteFromLocation);
      window.removeEventListener('hashchange', syncRouteFromLocation);
    };
  }, []);

  const refreshAdminInbox = async (options?: {
    includeArchivedStudents?: boolean;
    includeArchivedBatches?: boolean;
  }) => {
    try {
      const [notifRes, admRes, stuRes, logRes, enqRes, batchRes, planRes, ledgerRes] = await Promise.allSettled([
        fetchAdminNotifications(),
        fetchAdminAdmissions(),
        fetchAdminStudents(Boolean(options?.includeArchivedStudents)),
        fetchAdminAuditLogs(),
        fetchAdminEnquiriesApi(),
        fetchBatchesApi({ includeArchived: Boolean(options?.includeArchivedBatches) }),
        fetchFeePlansApi(),
        fetchFeeLedgerApi(),
      ]);

      if (notifRes.status === 'fulfilled' && Array.isArray(notifRes.value?.notifications)) {
        setAdminNotifications(notifRes.value.notifications);
        if (notifRes.value.counts) setAdminNotificationCounts(notifRes.value.counts);
      }
      if (admRes.status === 'fulfilled' && Array.isArray(admRes.value?.applications)) {
        setAdmissionApplications(admRes.value.applications);
      }
      if (logRes.status === 'fulfilled' && Array.isArray(logRes.value?.logs)) {
        setServerAuditLogs(logRes.value.logs);
      }
      if (enqRes.status === 'fulfilled' && Array.isArray(enqRes.value?.enquiries)) {
        setEnquiries(enqRes.value.enquiries);
      }
      if (batchRes.status === 'fulfilled' && Array.isArray(batchRes.value?.batches)) {
        setBatches(batchRes.value.batches);
      }
      if (planRes.status === 'fulfilled' && Array.isArray(planRes.value?.plans)) {
        setFeePlans(planRes.value.plans);
      }
      if (ledgerRes.status === 'fulfilled' && Array.isArray(ledgerRes.value?.entries)) {
        setFeeLedger(ledgerRes.value.entries);
        if (ledgerRes.value.summary) setFeeSummary(ledgerRes.value.summary);
      }

      if (stuRes.status === 'fulfilled' && Array.isArray(stuRes.value?.students)) {
        const mappedServerStudents: StudentRecord[] = stuRes.value.students.map((row) => {
          const bId = String(row.branch_id || 'sobhan');
          const branchLabel: StudentRecord['branch'] =
            bId === 'allalpatti'
              ? 'Allalpatti Branch'
              : bId === 'online-global'
              ? 'Global Online'
              : 'Sobhan Branch';
          const status = String(row.admission_status || 'Pending Approval') as StudentRecord['admissionStatus'];
          let parsedSubjects: string[] = [];
          try {
            parsedSubjects = JSON.parse(String(row.subjects_json || '[]')) as string[];
          } catch {
            parsedSubjects = [];
          }
          const feeStatusRaw = String(row.fee_status || 'Unpaid');
          const feeStatus: StudentRecord['feeStatus'] =
            feeStatusRaw === 'Paid' ? 'Paid' : feeStatusRaw === 'Partial' ? 'Partial' : 'Unpaid';
          const feeAmount = Number(row.fee_amount ?? 0);
          const feePaid = Number(row.fee_paid ?? 0);
          const feeDue = Number(row.fee_due ?? Math.max(0, feeAmount - feePaid));
          return {
            id: String(row.student_id || ''),
            uid: row.uid ? String(row.uid) : undefined,
            admissionNumber: row.admission_number ? String(row.admission_number) : null,
            rollNo: String(row.roll_no || row.student_id || ''),
            name: String(row.full_name || ''),
            classLevel: String(row.class_id || 'Class 12'),
            batch: String(row.batch_id || 'Pending Batch'),
            branch: branchLabel,
            branchId: (bId as StudentRecord['branchId']) || 'sobhan',
            curriculum: (String(row.curriculum || 'cbse') as StudentRecord['curriculum']) || 'cbse',
            enrollmentStatus:
              status === 'Admitted'
                ? 'enrolled'
                : row.account_status === 'suspended' || status === 'Inactive'
                ? 'suspended'
                : 'pending_review',
            admissionStatus: status,
            accountStatus: row.account_status === 'suspended' ? 'suspended' : 'active',
            activationStatus:
              row.activation_status === 'pending_activation'
                ? 'pending_activation'
                : row.activation_status === 'suspended'
                ? 'suspended'
                : 'active',
            activatedAt: row.activated_at ? String(row.activated_at) : null,
            academicSession: String(row.academic_session || '2026-27'),
            subject: row.subject ? String(row.subject) : undefined,
            board: row.board ? String(row.board) : undefined,
            district: row.district ? String(row.district) : undefined,
            state: row.state ? String(row.state) : undefined,
            city: row.city ? String(row.city) : undefined,
            country: row.country ? String(row.country) : undefined,
            subjects: parsedSubjects,
            feePlanId: row.fee_plan_id ? String(row.fee_plan_id) : null,
            discountAmount: Number(row.discount_amount ?? 0),
            discountReason: row.discount_reason ? String(row.discount_reason) : null,
            archived: Boolean(row.archived),
            email: row.email ? String(row.email) : undefined,
            registrationMethod: row.registration_method ? String(row.registration_method) : undefined,
            phoneVerified: Boolean(row.phone_verified),
            emailVerified: Boolean(row.email_verified),
            guardian: String(row.guardian_name || 'Parent / Guardian'),
            motherName: row.mother_name ? String(row.mother_name) : undefined,
            dob: row.dob ? String(row.dob) : undefined,
            gender: row.gender ? String(row.gender) : undefined,
            address: row.address ? String(row.address) : undefined,
            admissionDate: row.admission_date ? String(row.admission_date) : undefined,
            assignedTeacherUid: row.assigned_teacher_uid ? String(row.assigned_teacher_uid) : null,
            phone: String(row.phone_e164 || ''),
            attendance: '100%',
            feeStatus,
            feeAmount,
            feePaid,
            feeDue,
          };
        });
        setStudents(mappedServerStudents);
      }
    } catch {
      // Silently ignore when non-admin or offline
    }
  };

  const isValidPublicSiteData = (data: unknown): data is PublicSiteData => {
    if (!data || typeof data !== 'object') return false;
    const d = data as Partial<PublicSiteData>;
    return (
      Array.isArray(d.branches) &&
      Array.isArray(d.courses) &&
      Array.isArray(d.announcements) &&
      Boolean(d.contact && typeof d.contact === 'object')
    );
  };

  const refreshPublicSiteData = async () => {
    try {
      const data = await fetchPublicSiteData();
      if (isValidPublicSiteData(data)) {
        setPublicSiteData(data);
      }
    } catch {
      // Keep fallback data if offline
    }
  };

  const applyFeatureFlags = (flags: FeatureFlagItem[] | undefined | null) => {
    if (!Array.isArray(flags)) return;
    setFeatureFlags(flags);
    setFeatureAccess((prev) => {
      const next = { ...prev };
      for (const f of flags) {
        if (f && typeof f === 'object' && f.featureKey in next) {
          next[f.featureKey as FeatureKey] = f.enabled ? f.mode : 'locked';
        }
      }
      return next;
    });
  };

  const refreshFeatureFlags = async () => {
    try {
      const res = await fetchFeatureFlagsApi();
      applyFeatureFlags(res?.flags);
    } catch {
      // keep existing flags offline
    }
  };

  const saveFeatureFlagRule = async (input: {
    featureKey: ModuleFeatureKey;
    label?: string;
    mode: AccessMode;
    enabled: boolean;
    visibilityRules?: FeatureVisibilityRules;
  }): Promise<FeatureFlagItem[]> => {
    const res = await updateAdminFeatureFlagsApi(input);
    const nextFlags = Array.isArray(res?.flags) ? res.flags : [];
    applyFeatureFlags(nextFlags);
    return nextFlags;
  };

  useEffect(() => {
    let active = true;
    testFirestoreConnection().then((status) => {
      if (active) setFirestoreStatus(status);
    });
    fetchAuthCapabilities()
      .then((caps) => {
        if (active && caps && typeof caps === 'object' && 'emailOtpEnabled' in caps) {
          setAuthCapabilities(caps);
        }
      })
      .catch(() => {});
    fetchPublicSiteData()
      .then((data) => {
        if (active && isValidPublicSiteData(data)) {
          setPublicSiteData(data);
        }
      })
      .catch(() => {});
    fetchFeatureFlagsApi()
      .then((res) => {
        if (active) applyFeatureFlags(res?.flags);
      })
      .catch(() => {});

    const unsub = subscribeToAuth(async (fbUser) => {
      if (!active) return;
      setFirebaseUser(fbUser);
      if (!fbUser) {
        try {
          const srv = await fetchServerSession();
          if (!active) return;
          if (srv.authenticated && srv.user) {
            setCurrentUser({ ...srv.user, authSource: 'eri_session' });
            setStudentCurriculum(
              srv.user.curriculum === 'igcse' || srv.user.curriculum === 'a_level' ? 'igcse' : 'cbse'
            );
            if (srv.user.timezone && srv.user.timezone !== 'IST') {
              setTimezone(srv.user.timezone);
            }
            if (isAdminOrManagerRole(srv.user.role) || srv.user.role === 'teacher') {
              fetchIntegrationStatus()
                .then((s) => {
                  if (active) setIntegrationStatus(s);
                })
                .catch(() => {});
            } else {
              setIntegrationStatus(null);
            }
          } else {
            setCurrentUser((prev) => (prev?.authSource === 'eri_session' ? prev : null));
            setIntegrationStatus(null);
          }
        } catch {
          setCurrentUser((prev) => (prev?.authSource === 'eri_session' ? prev : null));
        } finally {
          if (active) setAuthReady(true);
        }
        return;
      }
      try {
        let resolvedRole: string | undefined;
        const srv = await fetchServerSession().catch(() => ({ authenticated: false, user: undefined }));
        if (srv.authenticated && srv.user && srv.user.uid === fbUser.uid) {
          if (!active) return;
          resolvedRole = srv.user.role;
          setCurrentUser({ ...srv.user, authSource: 'eri_session' });
        } else if (fbUser.emailVerified) {
          let syncedFromWorker = false;
          try {
            const idToken = await fbUser.getIdToken();
            const exchanged = await exchangeFirebaseSessionApi({ idToken, rememberMe: true });
            if (!active) return;
            syncedFromWorker = true;
            resolvedRole = exchanged.user.role;
            setCurrentUser({
              ...exchanged.user,
              emailVerified: fbUser.emailVerified,
              authSource: 'eri_session',
            });
            setStudentCurriculum(
              exchanged.user.curriculum === 'igcse' || exchanged.user.curriculum === 'a_level' ? 'igcse' : 'cbse'
            );
            if (exchanged.user.timezone && exchanged.user.timezone !== 'IST') {
              setTimezone(exchanged.user.timezone);
            }
          } catch (exchangeErr) {
            const status = (exchangeErr as { status?: number })?.status;
            if (status === 401 || status === 403) {
              syncedFromWorker = true;
              if (!active) return;
              setCurrentUser(null);
            }
          }
          if (!syncedFromWorker) {
            const profile = await loadOrProvisionUserProfile(fbUser);
            if (!active) return;
            resolvedRole = profile.role;
            setCurrentUser({ ...profile, authSource: 'firebase' });
            setStudentCurriculum(
              profile.curriculum === 'igcse' || profile.curriculum === 'a_level' ? 'igcse' : 'cbse'
            );
            if (profile.timezone !== 'IST') {
              setTimezone(profile.timezone);
            }
          }
        } else {
          const profile = await loadOrProvisionUserProfile(fbUser);
          if (!active) return;
          resolvedRole = profile.role;
          setCurrentUser({ ...profile, authSource: 'firebase' });
          setStudentCurriculum(
            profile.curriculum === 'igcse' || profile.curriculum === 'a_level' ? 'igcse' : 'cbse'
          );
          if (profile.timezone !== 'IST') {
            setTimezone(profile.timezone);
          }
        }
        if ((fbUser.emailVerified || fbUser.phoneNumber) && (isAnyAdminRole(resolvedRole) || resolvedRole === 'teacher')) {
          fetchIntegrationStatus()
            .then((s) => {
              if (active) setIntegrationStatus(s);
            })
            .catch(() => {});
        } else {
          setIntegrationStatus(null);
        }
      } catch (err) {
        console.error('Failed loading user profile:', err);
      } finally {
        if (active) setAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  // Single-device session replacement listener + focus/visibility/interval verification
  useEffect(() => {
    let handlingReplacement = false;
    const handleReplaced = async (message: string) => {
      if (handlingReplacement) return;
      handlingReplacement = true;
      setApiSessionToken(null);
      await logoutSession().catch(() => {});
      clearClientSessionState();
      const notice = message || 'Session expired or replaced by a new device. Please sign in again.';
      setSessionNotice(notice);
      showToast(notice);
      navigate('login', { replace: true });
      window.setTimeout(() => {
        handlingReplacement = false;
      }, 1500);
    };

    const unsubReplaced = onSessionReplaced((msg) => {
      void handleReplaced(msg);
    });

    if (!currentUser || currentUser.authSource !== 'eri_session') {
      return () => {
        unsubReplaced();
      };
    }

    let checkInFlight = false;
    const verifyActiveSession = async () => {
      if (checkInFlight) return;
      checkInFlight = true;
      try {
        const res = await fetchServerSession();
        if (!res.authenticated) {
          const msg =
            res.code === 'SESSION_REVOKED'
              ? res.error || 'This session has been revoked. Please sign in again.'
              : res.code === 'SESSION_EXPIRED'
              ? res.error || 'Your session has expired. Please sign in again.'
              : res.code === 'SESSION_REPLACED'
              ? res.error || 'Session expired or replaced by a new device. Please sign in again.'
              : 'Session expired. Please sign in again.';
          await handleReplaced(msg);
        }
      } catch {
        // Ignore transient network errors so offline hiccups don't forcefully log users out
      } finally {
        checkInFlight = false;
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void verifyActiveSession();
      }
    };
    const handleFocus = () => {
      void verifyActiveSession();
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    const intervalId = window.setInterval(() => {
      void verifyActiveSession();
    }, 30000);

    return () => {
      unsubReplaced();
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
    };
  }, [currentUser?.uid, currentUser?.authSource]);

  // Poll / load admin notifications, admission applications & server students when admin or branch_manager is signed in
  useEffect(() => {
    if (!isAdminOrManagerRole(currentUser?.role)) {
      setAdminNotifications([]);
      setAdmissionApplications([]);
      setServerAuditLogs([]);
      setStudents([]);
      setEnquiries([]);
      setBatches([]);
      setFeePlans([]);
      setFeeLedger([]);
      setFeeSummary({ totalBase: 0, totalDiscount: 0, totalNet: 0, totalCollected: 0, totalDue: 0 });
      return;
    }
    if (
      currentUser?.role === 'branch_manager' ||
      (currentUser?.role === 'admin' && currentUser?.branchScope !== 'all')
    ) {
      setActiveBranch(
        currentUser.branchId === 'allalpatti'
          ? 'Allalpatti Branch'
          : currentUser.branchId === 'online-global'
          ? 'Global Online Wing'
          : 'Sobhan Branch (Deeh Tola)'
      );
    }
    void refreshAdminInbox();
    void fetchIntegrationStatus().then(setIntegrationStatus).catch(() => {});
    const timer = window.setInterval(() => {
      void refreshAdminInbox();
    }, 20000);
    return () => window.clearInterval(timer);
  }, [currentUser?.uid, currentUser?.role, currentUser?.branchId]);

  // Phase 2 Real-time Firestore Subscriptions for verified Firebase users
  useEffect(() => {
    if (!currentUser || !firebaseUser || (!currentUser.emailVerified && !currentUser.phoneVerified)) return;

    const unsubs: Array<() => void> = [];

    unsubs.push(
      subscribeCollectionSafe('featureConfig', (docs) => {
        if (!docs.length) return;
        setFeatureAccess((prev) => {
          const next = { ...prev };
          for (const d of docs) {
            const k = d.id as FeatureKey;
            if (k in next && (d.mode === 'free' || d.mode === 'paid' || d.mode === 'locked')) {
              next[k] = d.mode as AccessMode;
            }
          }
          return next;
        });
      })
    );

    if (currentUser.role !== 'teacher') {
      unsubs.push(
        subscribeCollectionSafe('pricingPlans', (docs) => {
          if (!docs.length) return;
          setPricingTiers((prev) => {
            const next = { ...prev };
            for (const d of docs) {
              next[d.id] = {
                label: String(d.label || prev[d.id]?.label || d.id),
                testPrice: Number(d.testPrice ?? 0),
                notesPrice: Number(d.notesPrice ?? 0),
                videoPrice: Number(d.videoPrice ?? 0),
                coursePrice: Number(d.coursePrice ?? 0),
              };
            }
            return next;
          });
        })
      );
    }

    unsubs.push(
      subscribeCollectionSafe('announcements', (docs) => {
        if (!docs.length) return;
        setAnnouncements(
          docs.map((d) => ({
            id: d.id,
            title: String(d.title || ''),
            target: String(d.targetBatch || 'All Batches'),
            date: 'Synced',
            body: String(d.body || ''),
            author: String(d.author || 'ERI Faculty'),
            branchId: d.branchId as AnnouncementItem['branchId'],
          }))
        );
      })
    );

    unsubs.push(
      subscribeCollectionSafe(
        'simulations',
        (docs) => {
          if (!docs.length) return;
          setSimulations(
            docs.map((d) => ({
              id: d.id,
              title: String(d.title || ''),
              subject: (d.subject as SimulationCatalogItem['subject']) || 'Biology',
              classRange: String(d.classRange || 'Class 9–12'),
              curriculum: (d.curriculum as SimulationCatalogItem['curriculum']) || 'All',
              difficulty: (d.difficulty as SimulationCatalogItem['difficulty']) || 'Intermediate',
              mode: (d.mode as SimulationCatalogItem['mode']) || '3D',
              enabled: Boolean(d.enabled),
              published: Boolean(d.published),
              duration: String(d.duration || '15 min'),
              description: String(d.description || ''),
              formula: String(d.formula || ''),
              simPreset: (d.simPreset as SimulationCatalogItem['simPreset']) || 'h2o',
            }))
          );
        },
        isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher'
          ? undefined
          : { field: 'published', value: true }
      )
    );

    unsubs.push(
      subscribeCollectionSafe('studyMaterials', (docs) => {
        if (!docs.length) return;
        setStudyMaterials(
          docs.map((d) => ({
            id: d.id,
            title: String(d.title || ''),
            classLevel: String(d.classLevel || 'Class 12'),
            subject: String(d.subject || 'Biology'),
            type: (d.type as StudyMaterialItem['type']) || 'PDF Notes',
            author: String(d.author || 'ERI Faculty'),
            size: String(d.size || '2.0 MB'),
            pages: String(d.pages || 'Notes'),
            date: 'Synced',
            curriculum: (d.curriculum as StudyMaterialItem['curriculum']) || 'Both',
            previewText: String(d.previewText || ''),
          }))
        );
      })
    );

    unsubs.push(
      subscribeCollectionSafe('assignments', (docs) => {
        setAssignments(
          docs.map((d) => ({
            id: d.id,
            title: String(d.title || ''),
            batch: String(d.batch || ''),
            subject: String(d.subject || ''),
            dueDate: String(d.dueDate || ''),
            authorUid: String(d.authorUid || ''),
          }))
        );
      })
    );

    unsubs.push(
      subscribeCollectionSafe(
        'studentProgress',
        (docs) => {
          const map: Record<string, StudentVideoProgress> = {};
          for (const d of docs) {
            const vid = String(d.videoId || '');
            if (vid) {
              map[vid] = {
                progressId: d.id,
                studentUid: String(d.studentUid || ''),
                videoId: vid,
                progressPct: Number(d.progressPct || 0),
                bookmarked: Boolean(d.bookmarked),
                notes: d.notes ? String(d.notes) : undefined,
              };
            }
          }
          setVideoProgress(map);
        },
        isAnyAdminRole(currentUser.role) ? undefined : { field: 'studentUid', value: firebaseUser.uid }
      )
    );

    unsubs.push(
      subscribeCollectionSafe(
        'questionBanks',
        (docs) => {
          setQuestionBank(
            docs.map((d) => ({
              id: d.id,
              type: d.type === 'subj' ? 'subj' : 'mcq',
              subject: String(d.subject || 'Biology'),
              classLevel: String(d.classLevel || 'Class 12'),
              topic: String(d.topic || ''),
              prompt: String(d.prompt || ''),
              options: Array.isArray(d.options) ? (d.options as string[]) : undefined,
              correctIdx: typeof d.correctIdx === 'number' ? d.correctIdx : undefined,
              rubric: d.rubric ? String(d.rubric) : undefined,
              source: d.source === 'ai_generated' ? 'ai_generated' : 'manual',
              status: d.status === 'draft' ? 'draft' : 'approved',
            }))
          );
        },
        isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher' ? undefined : { field: 'status', value: 'approved' }
      )
    );

    unsubs.push(
      subscribeCollectionSafe(
        'examSessions',
        (docs) => {
          setExamSessions(
            docs.map((d) => ({
              sessionId: d.id,
              studentUid: String(d.studentUid || ''),
              examTitle: String(d.examTitle || ''),
              subject: String(d.subject || ''),
              status: (d.status as ExamSessionRecord['status']) || 'submitted',
              score: Number(d.score || 0),
              maxScore: Number(d.maxScore || 0),
              integrityCount: Number(d.integrityCount || 0),
              weakTopics: Array.isArray(d.weakTopics) ? (d.weakTopics as string[]) : [],
            }))
          );
        },
        isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher'
          ? undefined
          : { field: 'studentUid', value: firebaseUser.uid }
      )
    );

    if (currentUser.role !== 'teacher') {
      unsubs.push(
        subscribeCollectionSafe(
          'accessGrants',
          (docs) => {
            setAccessGrants(
              docs.map((d) => ({
                grantId: d.id,
                studentUid: String(d.studentUid || ''),
                resourceId: String(d.resourceId || ''),
                resourceType: (d.resourceType as AccessGrantItem['resourceType']) || 'module',
                status: (d.status as AccessGrantItem['status']) || 'free',
                grantedBy: String(d.grantedBy || ''),
                expiresAt: d.expiresAt ? String(d.expiresAt) : undefined,
              }))
            );
          },
          isAdminOrManagerRole(currentUser.role)
            ? undefined
            : { field: 'studentUid', value: firebaseUser.uid }
        )
      );
    }

    if (isAnyAdminRole(currentUser.role)) {
      unsubs.push(
        subscribeCollectionSafe('campaigns', (docs) => {
          if (!docs.length) return;
          setCampaigns(
            docs.map((d) => ({
              id: d.id,
              title: String(d.title || ''),
              scheduleLabel: String(d.scheduleLabel || ''),
              targetGroup: String(d.targetGroup || ''),
              status: (d.status as ScheduledCampaign['status']) || 'Scheduled',
            }))
          );
        })
      );

      unsubs.push(subscribePublicEnquiries(setPublicEnquiries));
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [currentUser, firebaseUser]);

  const navigate = (
    to: RouteId,
    options?: { portal?: LoginPortalHint; resetToken?: string; replace?: boolean }
  ) => {
    const nextPath = routeToPath(to, options);
    try {
      if (options?.replace) {
        window.history.replaceState(null, '', nextPath);
      } else {
        window.history.pushState(null, '', nextPath);
      }
    } catch {
      window.location.hash = `#/${to}`;
    }
    setRoute(to);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openLogin = (
    mode: 'signin' | 'register' = 'signin',
    targetAfterAuth: RouteId | null = null,
    portal?: LoginPortalHint
  ) => {
    setLoginInitialMode(mode);
    setIntendedRoute(targetAfterAuth);
    navigate('login', { portal });
  };

  const requestProtectedNavigation = (target: RouteId): boolean => {
    if (currentUser && canAccessRoute(target, currentUser).allowed) {
      setIntendedRoute(null);
      navigate(target);
      return true;
    }
    setIntendedRoute(target);
    return false;
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3600);
  };

  const clearClientSessionState = () => {
    setCurrentUser(null);
    setFirebaseUser(null);
    setIntegrationStatus(null);
    setAdminNotifications([]);
    setAdmissionApplications([]);
    setServerAuditLogs([]);
    setStudents([]);
    setEnquiries([]);
    setBatches([]);
    setFeePlans([]);
    setFeeLedger([]);
    setFeeSummary({ totalBase: 0, totalDiscount: 0, totalNet: 0, totalCollected: 0, totalDue: 0 });
  };

  const signOut = async () => {
    const wasAdmin = isAdminOrManagerRole(currentUser?.role);
    await Promise.allSettled([logoutServerSession(false), logoutSession()]);
    clearClientSessionState();
    navigate('login', { portal: wasAdmin ? 'admin' : undefined });
    showToast('Signed out securely.');
  };

  const logoutAllDevices = async () => {
    const wasAdmin = isAdminOrManagerRole(currentUser?.role);
    await Promise.allSettled([logoutAllDevicesApi(), logoutSession()]);
    clearClientSessionState();
    navigate('login', { portal: wasAdmin ? 'admin' : undefined });
    showToast('All active sessions across all devices have been revoked.');
  };

  const seedDatabase = async (): Promise<SeedSyncResult> => {
    if (!currentUser || !isSuperAdminRole(currentUser.role)) {
      const errMsg = 'Verified Super-Admin privileges are required to synchronize the baseline catalog.';
      showToast(errMsg);
      throw new Error(errMsg);
    }
    const result = await seedInstituteDatabase(firebaseUser?.uid || currentUser.uid);
    const msg =
      result.createdCount > 0
        ? `Synced ${result.createdCount} baseline item(s) to Firestore DB (${result.databaseId}); ${result.skippedCount} existing record(s) preserved.`
        : `Baseline catalog already synchronized in Firestore DB (${result.databaseId}); ${result.skippedCount} existing item(s) preserved.`;
    showToast(msg);
    return result;
  };

  const setFeatureAccessMode = (key: FeatureKey, mode: AccessMode) => {
    setFeatureAccess((prev) => ({ ...prev, [key]: mode }));
    if (isSuperAdminRole(currentUser?.role)) {
      if (firebaseUser) {
        void saveFeatureConfigToFirestore(key, mode, firebaseUser.uid);
      }
      void saveFeatureFlagRule({ featureKey: key, mode, enabled: mode !== 'locked' }).catch(() => {});
    }
  };

  const setStudentFeatureOverride = (studentKey: string, feature: FeatureKey, mode: AccessMode) => {
    setStudentOverrides((prev) => ({
      ...prev,
      [studentKey]: {
        ...(prev[studentKey] || featureAccess),
        [feature]: mode,
      },
    }));
  };

  const updatePricingTier = (tierKey: string, tier: ClassPricingTier) => {
    setPricingTiers((prev) => ({ ...prev, [tierKey]: tier }));
    if (isSuperAdminRole(currentUser?.role) && firebaseUser) {
      void savePricingPlanToFirestore(tierKey, tier, firebaseUser.uid);
    }
  };

  const createStudent: typeof createAdminStudentApi = async (payload) => {
    const res = await createAdminStudentApi(payload);
    if (firebaseUser && currentUser) {
      const branchLabel: StudentRecord['branch'] =
        payload.branchId === 'allalpatti'
          ? 'Allalpatti Branch'
          : payload.branchId === 'online-global'
          ? 'Global Online'
          : 'Sobhan Branch';
      const netAmount = Math.max(0, Number(payload.feeAmount || 0) - Number(payload.discountAmount || 0));
      const paidAmount = Math.max(0, Number(payload.paidAmount || 0));
      const dueAmount = Math.max(0, netAmount - paidAmount);
      void saveStudentToFirestore(
        {
          id: res.studentId,
          uid: res.uid,
          admissionNumber: res.admissionNumber || undefined,
          rollNo: res.studentId,
          name: payload.fullName,
          classLevel: payload.classId,
          batch: payload.batchId,
          branch: branchLabel,
          branchId: payload.branchId,
          curriculum: payload.board?.toUpperCase().includes('IGCSE') ? 'igcse' : 'cbse',
          enrollmentStatus: 'enrolled',
          guardian: payload.guardianName || 'Parent / Guardian',
          phone: payload.phoneNumber,
          attendance: '100%',
          feeStatus: dueAmount <= 0 && netAmount > 0 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Unpaid',
          feeAmount: netAmount,
          feePaid: paidAmount,
          feeDue: dueAmount,
        },
        currentUser.uid
      );
    }
    await refreshAdminInbox();
    return res;
  };

  const updateStudentFeeStatus = async (id: string, status: 'Paid' | 'Partial' | 'Unpaid') => {
    const target = students.find((s) => s.id === id);
    if (!target) return;
    const existingEntry = feeLedger.find((e) => e.studentId === id && e.dueAmount > 0) || feeLedger.find((e) => e.studentId === id);
    if (existingEntry) {
      const targetPaid =
        status === 'Paid'
          ? existingEntry.netAmount
          : status === 'Partial'
          ? Math.round(existingEntry.netAmount / 2)
          : 0;
      await updateFeeLedgerEntryApi(existingEntry.ledgerId, {
        paidAmount: targetPaid,
        paymentMethod: 'Cash / Counter',
      });
    } else {
      const baseAmount = target.feeAmount > 0 ? target.feeAmount : target.branchId === 'online-global' ? 6500 : 2500;
      const paidAmount = status === 'Paid' ? baseAmount : status === 'Partial' ? Math.round(baseAmount / 2) : 0;
      await createFeeLedgerEntryApi({
        studentId: id,
        planId: target.feePlanId || null,
        billingLabel: `${target.academicSession || '2026-27'} Tuition Fee`,
        baseAmount,
        discountAmount: target.discountAmount || 0,
        paidAmount,
        paymentMethod: paidAmount > 0 ? 'Cash / Counter' : undefined,
      });
    }
    await refreshAdminInbox();
  };

  const addAnnouncement = (ann: Omit<AnnouncementItem, 'id' | 'date'>) => {
    setAnnouncements((prev) => [
      {
        ...ann,
        id: `ann-${Date.now()}`,
        date: 'Just Now',
      },
      ...prev,
    ]);
    if (firebaseUser && currentUser && (isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher')) {
      void saveAnnouncementToFirestore(ann, firebaseUser.uid);
    }
  };

  const addAssignment = async (a: Omit<AssignmentItem, 'id' | 'authorUid'>) => {
    if (!currentUser) return;
    const actorUid = firebaseUser?.uid || currentUser.uid;
    const id = await saveAssignmentToFirestore(a, actorUid);
    setAssignments((prev) => [{ ...a, id, authorUid: actorUid }, ...prev]);
  };

  const addCampaign = (c: Omit<ScheduledCampaign, 'id'>) => {
    setCampaigns((prev) => [{ ...c, id: `camp-${Date.now()}` }, ...prev]);
    if (firebaseUser && currentUser && isAnyAdminRole(currentUser.role)) {
      void saveCampaignToFirestore(c, firebaseUser.uid);
    }
  };

  const addSimulation = (sim: Omit<SimulationCatalogItem, 'id'>) => {
    const newSim: SimulationCatalogItem = { ...sim, id: `sim-${Date.now()}` };
    setSimulations((prev) => [newSim, ...prev]);
    if (firebaseUser && currentUser && (isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher')) {
      void saveSimulationToFirestore(newSim);
    }
  };

  const toggleSimulationEnabled = (id: string) => {
    setSimulations((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const updated = { ...s, enabled: !s.enabled };
        if (firebaseUser && currentUser && (isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher')) {
          void saveSimulationToFirestore(updated);
        }
        return updated;
      })
    );
  };

  const toggleSimulationPublished = (id: string) => {
    setSimulations((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const updated = { ...s, published: !s.published };
        if (firebaseUser && currentUser && (isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher')) {
          void saveSimulationToFirestore(updated);
        }
        return updated;
      })
    );
  };

  const launchSimulation = (simId: string) => {
    const legacyMap: Record<string, string> = {
      'sim-1': 'sim-phy-01',
      'sim-2': 'sim-phy-02',
      'sim-3': 'sim-phy-03',
      'sim-4': 'sim-phy-04',
      'sim-5': 'sim-che-01',
      'sim-6': 'sim-che-02',
      'sim-7': 'sim-che-03',
      'sim-8': 'sim-bio-02',
      'sim-9': 'sim-bio-01',
      'sim-10': 'sim-bio-03',
    };
    setActiveSimId(legacyMap[simId] || simId);
    navigate('sim-player');
  };

  const addStudyMaterial = (m: Omit<StudyMaterialItem, 'id' | 'date'>) => {
    setStudyMaterials((prev) => [
      {
        ...m,
        id: `mat-${Date.now()}`,
        date: 'Today',
      },
      ...prev,
    ]);
    if (firebaseUser && currentUser && (isAnyAdminRole(currentUser.role) || currentUser.role === 'teacher')) {
      void saveStudyMaterialToFirestore(m, firebaseUser.uid);
    }
  };

  const saveVideoProgress = async (
    videoId: string,
    progressPct: number,
    bookmarked: boolean,
    notes?: string
  ) => {
    if (!currentUser) return;
    const studentUid = firebaseUser?.uid || currentUser.uid;
    const progressId = `${studentUid}_${videoId}`;
    const record: StudentVideoProgress = {
      progressId,
      studentUid,
      videoId,
      progressPct,
      bookmarked,
      notes,
    };
    setVideoProgress((prev) => ({ ...prev, [videoId]: record }));
    await saveStudentVideoProgressToFirestore(record);
  };

  const saveQuestion = async (q: Omit<QuestionBankItem, 'id'>) => {
    if (!currentUser) return;
    const actorUid = firebaseUser?.uid || currentUser.uid;
    const id = await saveQuestionToBank(q, actorUid);
    setQuestionBank((prev) => [{ ...q, id }, ...prev]);
  };

  return (
    <AppContext.Provider
      value={{
        route,
        navigate,
        intendedRoute,
        setIntendedRoute,
        loginInitialMode,
        setLoginInitialMode,
        openLogin,
        requestProtectedNavigation,
        publicSiteData,
        refreshPublicSiteData,
        authReady,
        firebaseUser,
        currentUser,
        setCurrentUser,
        firestoreStatus,
        integrationStatus,
        authCapabilities,
        adminNotifications,
        adminNotificationCounts,
        admissionApplications,
        enquiries,
        batches,
        feePlans,
        feeLedger,
        feeSummary,
        serverAuditLogs,
        refreshAdminInbox,
        signOut,
        logoutAllDevices,
        seedDatabase,
        activeBranch,
        setActiveBranch,
        studentCurriculum,
        setStudentCurriculum,
        timezone,
        setTimezone,
        featureAccess,
        setFeatureAccessMode,
        featureFlags,
        refreshFeatureFlags,
        saveFeatureFlagRule,
        studentOverrides,
        setStudentFeatureOverride,
        accessGrants,
        pricingTiers,
        updatePricingTier,
        students,
        createStudent,
        updateStudentFeeStatus,
        announcements,
        addAnnouncement,
        assignments,
        addAssignment,
        campaigns,
        addCampaign,
        simulations,
        addSimulation,
        toggleSimulationEnabled,
        toggleSimulationPublished,
        activeSimId,
        launchSimulation,
        activeLabSubject,
        setActiveLabSubject,
        studyMaterials,
        addStudyMaterial,
        activeVideoId,
        setActiveVideoId,
        videoProgress,
        saveVideoProgress,
        questionBank,
        saveQuestion,
        examSessions,
        publicEnquiries,
        toast,
        showToast,
        sessionNotice,
        clearSessionNotice: () => setSessionNotice(null),
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
