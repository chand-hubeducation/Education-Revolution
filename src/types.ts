export type RouteId =
  | 'home'
  | 'login'
  | 'student'
  | 'international'
  | 'teacher'
  | 'teacher-analytics'
  | 'admin'
  | 'admin-students'
  | 'admin-fees'
  | 'exam'
  | 'library'
  | 'classroom'
  | 'videos'
  | 'science-lab'
  | 'sim-player';

export type UserRole = 'super_admin' | 'admin' | 'branch_manager' | 'teacher' | 'student' | 'international_student';
export type CurriculumType = 'cbse' | 'icse' | 'igcse' | 'a_level';
export type BranchId = 'sobhan' | 'allalpatti' | 'online-global';
export type AccountStatus = 'active' | 'suspended' | 'deactivated' | 'archived';
export type EnrollmentStatus = 'enrolled' | 'pending_review' | 'suspended';
export type AdmissionStatus =
  | 'New Enquiry'
  | 'OTP Verified'
  | 'Registration Completed'
  | 'Pending Approval'
  | 'Admitted'
  | 'Rejected'
  | 'Inactive';

export interface UserAccountProfile {
  uid: string;
  studentId?: string | null;
  admissionNumber?: string | null;
  email: string;
  emailVerified: boolean;
  phoneNumber?: string;
  countryCode?: string;
  phoneVerified?: boolean;
  displayName: string;
  role: UserRole;
  curriculum: CurriculumType;
  branchId: BranchId;
  branchScope?: 'all' | BranchId | 'none';
  batchId?: string;
  classId?: string;
  subject?: string;
  subjects?: string[];
  academicSession?: string;
  learningMode?: string;
  guardianName?: string;
  fatherName?: string;
  motherName?: string;
  dob?: string;
  gender?: string;
  address?: string;
  admissionDate?: string;
  registrationDate?: string;
  assignedTeacherUid?: string | null;
  qualification?: string;
  joiningDate?: string;
  assignedClasses?: string[];
  assignedBatches?: string[];
  district?: string;
  state?: string;
  city?: string;
  country?: string;
  registrationMethod?: string;
  admissionStatus?: AdmissionStatus;
  accountStatus: AccountStatus;
  activationStatus?: 'pending_activation' | 'active' | 'suspended';
  activatedAt?: string | null;
  enrollmentStatus: EnrollmentStatus;
  timezone: TimezoneCode | 'IST';
  authSource?: 'firebase' | 'eri_session';
  permissions?: string[];
  mustChangePassword?: boolean;
}

export interface LoginHistoryItem {
  eventId: string;
  uid: string | null;
  identifierMasked: string | null;
  role: string | null;
  eventType: string;
  method: string;
  success: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  details: string | null;
  createdAt: string;
}

export interface ActiveSessionItem {
  sessionId: string;
  uid: string;
  fullName?: string;
  emailMasked?: string | null;
  role: string;
  branchId?: string;
  authMethod: string;
  deviceLabel: string;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'unknown';
  browser: string;
  os: string;
  ipAddressMasked: string | null;
  rememberMe: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  status: 'active' | 'revoked' | 'expired';
  isCurrent: boolean;
}

export type FeatureKey = 'notes' | 'tests' | 'live' | 'labs' | 'videos' | 'recordings';
export type AccessMode = 'paid' | 'free' | 'locked';
export type AccessStatus = 'free' | 'paid' | 'locked' | 'purchased' | 'admin_granted' | 'expired';
export type TimezoneCode = 'GST' | 'GMT' | 'SGT' | 'EST';

export interface AccessGrantItem {
  grantId: string;
  studentUid: string;
  resourceId: string;
  resourceType: 'course' | 'notes' | 'video' | 'test' | 'assignment' | 'lab' | 'module';
  status: AccessStatus;
  grantedBy: string;
  expiresAt?: string;
}

export interface StudentRecord {
  id: string;
  uid?: string;
  admissionNumber?: string | null;
  rollNo: string;
  name: string;
  classLevel: string;
  batch: string;
  branch: 'Sobhan Branch' | 'Allalpatti Branch' | 'Global Online';
  branchId?: BranchId;
  curriculum?: CurriculumType;
  enrollmentStatus?: EnrollmentStatus;
  admissionStatus?: AdmissionStatus;
  accountStatus?: AccountStatus;
  activationStatus?: 'pending_activation' | 'active' | 'suspended';
  activatedAt?: string | null;
  academicSession?: string;
  subject?: string;
  board?: string;
  district?: string;
  state?: string;
  city?: string;
  country?: string;
  subjects?: string[];
  feePlanId?: string | null;
  discountAmount?: number;
  discountReason?: string | null;
  archived?: boolean;
  email?: string;
  registrationMethod?: string;
  phoneVerified?: boolean;
  emailVerified?: boolean;
  guardian: string;
  fatherName?: string;
  motherName?: string;
  dob?: string;
  gender?: string;
  address?: string;
  admissionDate?: string;
  registrationDate?: string;
  assignedTeacherUid?: string | null;
  phone: string;
  attendance: string;
  feeStatus: 'Paid' | 'Partial' | 'Unpaid';
  feeAmount: number;
  feePaid: number;
  feeDue: number;
  paymentMethod?: string;
  lastPaidDate?: string;
  receiptNo?: string;
  avatar?: string;
}

export type EnquiryCrmStatus =
  | 'New'
  | 'New Enquiry'
  | 'Contacted'
  | 'Follow-up'
  | 'Admission confirmed'
  | 'Not interested'
  | 'Rejected';

export interface EnquiryRecordItem {
  enquiryId: string;
  studentName: string;
  guardianName?: string | null;
  phone: string;
  countryCode: string;
  email?: string | null;
  program: string;
  board?: string | null;
  district?: string | null;
  state?: string | null;
  city?: string | null;
  country?: string | null;
  subjects: string[];
  message?: string | null;
  branchName: string;
  branchId: BranchId;
  studyMode: string;
  admissionStatus: string;
  followUpDate?: string | null;
  followUpNotes?: string | null;
  assignedToUid?: string | null;
  convertedStudentId?: string | null;
  duplicateDetected: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SubmitPublicEnquiryPayload {
  studentName: string;
  guardianName?: string;
  phone: string;
  countryCode?: string;
  email?: string;
  program: string;
  board?: string;
  otherBoard?: string;
  district?: string;
  state?: string;
  city?: string;
  country?: string;
  subjects?: string[];
  message?: string;
  branchName: string;
  studyMode: 'Offline Classroom' | 'Online / International';
  idempotencyKey?: string;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  target: string;
  date: string;
  body: string;
  author: string;
  branchId?: 'all' | BranchId;
}

export interface AssignmentItem {
  id: string;
  title: string;
  batch: string;
  subject: string;
  dueDate: string;
  authorUid: string;
}

export interface ScheduledCampaign {
  id: string;
  title: string;
  scheduleLabel: string;
  targetGroup: string;
  status: 'Scheduled' | 'Queued' | 'Sent';
}

export interface SimulationControlDef {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
}

export interface SimulationCatalogItem {
  id: string;
  simulationId?: string;
  title: string;
  subject: 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics';
  classRange: string;
  board?: string;
  topic?: string;
  curriculum: 'CBSE' | 'IGCSE' | 'All';
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  mode: '2D' | '3D' | 'Planned';
  enabled: boolean;
  published: boolean;
  archived?: boolean;
  duration: string;
  description: string;
  formula: string;
  instructions?: string[];
  conclusion?: string;
  simPreset: string;
  rendererKey?: string;
  engineType?: string;
  controls?: SimulationControlDef[];
  sortOrder?: number;
}

export interface SimulationObservationRecord {
  obsId: string;
  simulationId: string;
  userUid: string;
  userName: string;
  parameters: Record<string, number | string>;
  observationText: string;
  createdAt: string;
}

export interface SimulationCatalogStats {
  total: number;
  physics: number;
  chemistry: number;
  biology: number;
  mathematics: number;
}

export interface VideoLectureItem {
  id: string;
  title: string;
  subject: 'Chemistry' | 'Biology' | 'Mathematics' | 'Physics' | 'English' | 'Social Science';
  classLevel: string;
  curriculum: 'CBSE (Domestic)' | 'IGCSE (International)';
  faculty: string;
  duration: string;
  progress: number;
  watchedLabel: string;
  thumbnail: string;
  chapter: string;
  topic?: string;
  objectives: string[];
  notesSummary: string;
}

export interface StudyMaterialItem {
  id: string;
  title: string;
  classLevel: string;
  subject: string;
  type: 'PDF Notes' | 'JPG Diagram' | 'Worksheet';
  author: string;
  size: string;
  pages: string;
  date: string;
  curriculum: 'CBSE' | 'IGCSE' | 'Both';
  previewText: string;
}

export interface QuestionBankItem {
  id: string;
  type: 'mcq' | 'subj';
  subject: string;
  classLevel: string;
  topic: string;
  prompt: string;
  options?: string[];
  correctIdx?: number;
  rubric?: string;
  source: 'manual' | 'ai_generated';
  status: 'draft' | 'approved';
}

export interface ExamSessionRecord {
  sessionId: string;
  studentUid: string;
  examTitle: string;
  subject: string;
  status: 'in_progress' | 'submitted' | 'flagged_review';
  score: number;
  maxScore: number;
  integrityCount: number;
  weakTopics?: string[];
}

export interface IntegrityEventRecord {
  eventId: string;
  sessionId: string;
  studentUid: string;
  eventType: 'consent_granted' | 'tab_switch' | 'fullscreen_exit' | 'appeal_requested';
  note: string;
  reviewStatus: 'logged' | 'pending_review' | 'cleared';
}

export interface StudentVideoProgress {
  progressId: string;
  studentUid: string;
  videoId: string;
  progressPct: number;
  bookmarked: boolean;
  notes?: string;
}

export interface PublicEnquiryRecord {
  id: string;
  studentName: string;
  phone: string;
  program: string;
  branchName: string;
  studyMode: 'Offline Classroom' | 'Online / International';
  status: 'new' | 'contacted' | 'enrolled';
}

export interface IntegrationStatus {
  geminiConfigured: boolean;
  razorpayConfigured: boolean;
  razorpayEnabled?: boolean;
  razorpayWebhookConfigured: boolean;
  whatsappConfigured: boolean;
  livekitConfigured: boolean;
  emailOtpEnabled?: boolean;
  emailOtpConfigured?: boolean;
  emailNotificationsConfigured?: boolean;
}

export interface AuthCapabilities {
  emailOtpEnabled: boolean;
  emailOtpConfigured: boolean;
  emailOtpPurposeOnly?: boolean;
  publicStudentSelfRegistrationDisabled?: boolean;
  emailVerificationEnabled: boolean;
  emailNotificationsConfigured: boolean;
  razorpayEnabled: boolean;
  livekitEnabled?: boolean;
  adminAssistedResetEnabled?: boolean;
}

export interface IntegrationHealthServiceCheck {
  id:
    | 'database'
    | 'session'
    | 'firebaseAuth'
    | 'resend'
    | 'whatsapp'
    | 'livekit'
    | 'razorpay'
    | 'gemini';
  name: string;
  required: boolean;
  enabled: boolean;
  configured: boolean;
  operational: 'operational' | 'degraded' | 'disabled' | 'unconfigured';
  checkedAt: string;
  summary: string;
  detail?: string;
  latencyMs?: number;
}

export interface IntegrationHealthReport {
  overall: 'healthy' | 'degraded';
  runtime: 'cloudflare-pages-functions' | 'node-express';
  checkedAt: string;
  services: IntegrationHealthServiceCheck[];
}

export interface LiveKitTokenResponse {
  token: string;
  url: string;
  roomName: string;
  identity: string;
  canPublish: boolean;
}

export interface AdminNotificationItem {
  notification_id: string;
  idempotency_key: string;
  type:
    | 'new_enquiry'
    | 'indian_registration'
    | 'international_registration'
    | 'mobile_verified'
    | 'account_created'
    | 'password_reset_request'
    | 'teacher_onboarded';
  student_name: string;
  phone_number: string | null;
  country_code: string | null;
  email: string | null;
  registration_type: string;
  selected_course: string;
  branch_id: BranchId;
  verification_status: string;
  admission_status: AdmissionStatus;
  read: number;
  application_id: string | null;
  student_id: string | null;
  email_alert_status: string;
  created_at: string;
  updated_at: string;
}

export interface AdminNotificationCounts {
  unreadCount: number;
  newEnquiriesCount: number;
  newRegistrationsCount: number;
  pendingApprovalsCount: number;
}

export interface AdmissionApplicationItem {
  application_id: string;
  student_id: string | null;
  uid: string | null;
  full_name: string;
  phone_e164: string | null;
  country_code: string | null;
  email: string | null;
  guardian_name: string | null;
  mother_name?: string | null;
  dob?: string | null;
  gender?: string | null;
  address?: string | null;
  admission_date?: string | null;
  assigned_teacher_uid?: string | null;
  class_id: string | null;
  subject: string | null;
  branch_id: BranchId;
  batch_id: string | null;
  academic_session: string | null;
  learning_mode: string | null;
  registration_method: string;
  phone_verified: number;
  email_verified: number;
  admission_status: AdmissionStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditLogItem {
  log_id: string;
  actor_uid: string;
  actor_role: string;
  action: string;
  target_path: string;
  branch_id: string | null;
  details: string | null;
  created_at: string;
}

export interface SiteBranchItem {
  id: string;
  name: string;
  shortName: string;
  address: string;
  timings: string;
  mapsUrl: string;
  phone: string;
  badge: string;
  accessibilityNote: string;
  ratingLabel: string;
}

export interface SiteContactConfig {
  phonePrimary: string;
  whatsappNumber: string;
  email: string;
  instagramUrl: string;
  youtubeUrl: string;
  facebookUrl: string;
  telegramUrl: string;
}

export interface SitePosterItem {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  imageUrl: string;
  ctaLabel: string;
  ctaAction: string;
  ctaTarget: string;
  accent: string;
  sortOrder: number;
}

export interface SiteCourseItem {
  id: string;
  tag: string;
  tagColor: string;
  title: string;
  boards: string;
  highlights: string[];
  feeSummary: string;
  overview: string;
  scheduleNote: string;
  imageUrl: string;
  sortOrder: number;
}

export interface SiteTeacherItem {
  id: string;
  name: string;
  role: string;
  subjects: string;
  experience: string;
  bio: string;
  photoUrl: string;
  introNotes: string;
  sortOrder: number;
}

export interface SiteVideoItem {
  id: string;
  title: string;
  subject: string;
  classLevel: string;
  teacherName: string;
  duration: string;
  thumbnailUrl: string;
  description: string;
  keyTopics: string[];
  isFeaturedPreview: boolean;
  sortOrder: number;
}

export interface SiteAnnouncementItem {
  id: string;
  title: string;
  category: string;
  dateLabel: string;
  body: string;
  ctaLabel: string;
}

export interface SampleTestQuestion {
  id: string;
  subject: string;
  classLevel: string;
  prompt: string;
  options: string[];
}

export interface SampleTestResultItem {
  id: string;
  subject: string;
  prompt: string;
  options: string[];
  selectedIdx: number;
  correctIdx: number;
  isCorrect: boolean;
  explanation: string;
}

export interface SampleTestSubmitResponse {
  attemptId: string;
  score: number;
  maxScore: number;
  percentage: number;
  submittedAt: string;
  results: SampleTestResultItem[];
}

export interface PublicSiteData {
  branches: SiteBranchItem[];
  contact: SiteContactConfig;
  posters: SitePosterItem[];
  courses: SiteCourseItem[];
  teachers: SiteTeacherItem[];
  videos: SiteVideoItem[];
  announcements: SiteAnnouncementItem[];
  sampleTestQuestions: SampleTestQuestion[];
  scheduledNotices?: AnnouncementV2Record[];
  cmsItems?: SiteCmsItemRecord[];
  sectionVisibility?: SiteSectionVisibilityRecord[];
}

export interface PasswordResetRequestItem {
  request_id: string;
  target_uid: string | null;
  requested_role: string;
  identifier_submitted: string;
  verification_note: string | null;
  status: 'pending' | 'token_issued' | 'completed' | 'rejected' | 'expired';
  token_expires_at: string | null;
  rejection_reason: string | null;
  consumed_at: string | null;
  created_at: string;
  full_name: string | null;
  student_id: string | null;
  account_role: UserRole | null;
  branch_id: BranchId | null;
  class_id: string | null;
  phone_e164: string | null;
  email: string | null;
}

export type TeacherLifecycleAction = 'activate' | 'suspend' | 'reactivate' | 'deactivate' | 'archive';

export interface TeacherActivitySummary {
  assignedStudents: number;
  attendanceMarked: number;
  assignmentsCreated: number;
  materialsUploaded: number;
  videosUploaded: number;
  examsCreated: number;
  liveClassesHosted: number;
  announcementsPublished: number;
  activeSessions: number;
  totalSessions: number;
}

export interface TeacherAccountSummary extends UserAccountProfile {
  hasPasswordSet: boolean;
  passwordUpdatedAt?: string | null;
  salary?: number | null;
  archivedAt?: string | null;
  deactivatedAt?: string | null;
  statusReason?: string | null;
  statusUpdatedByUid?: string | null;
  activeSessionCount?: number;
}

export interface TeacherStudentRosterItem {
  studentId: string | null;
  uid?: string;
  fullName: string;
  classId: string;
  subject?: string;
  batchId: string;
  branchId: BranchId;
  academicSession?: string;
  curriculum: CurriculumType;
  admissionStatus: AdmissionStatus;
  accountStatus: AccountStatus;
}

export type ModuleFeatureKey =
  | 'enquiries_admissions'
  | 'student_portal'
  | 'teacher_portal'
  | 'international_portal'
  | 'fee_management'
  | 'notes'
  | 'tests'
  | 'live'
  | 'labs'
  | 'videos'
  | 'recordings'
  | 'announcements_events'
  | 'analytics_reports';

export interface FeatureVisibilityRules {
  classes: string[];
  boards: string[];
  branches: string[];
  batches: string[];
}

export interface FeatureFlagItem {
  featureKey: ModuleFeatureKey;
  label: string;
  mode: 'paid' | 'free' | 'locked';
  enabled: boolean;
  visibilityRules: FeatureVisibilityRules;
  updatedBy?: string | null;
  updatedAt?: string;
}

export interface BatchRecordItem {
  batchId: string;
  name: string;
  branchId: BranchId;
  classLevel: string;
  board: string;
  subjects: string[];
  teacherUid?: string | null;
  teacherName?: string | null;
  scheduleSummary?: string;
  capacity: number;
  enrolledCount: number;
  seatsRemaining: number;
  isFull: boolean;
  archived: boolean;
  published: boolean;
}

export interface FeePlanRecord {
  planId: string;
  name: string;
  branchId: BranchId | 'all';
  classLevel: string;
  frequency: 'Monthly' | 'Quarterly' | 'Half-yearly' | 'Annual' | 'Custom';
  amount: number;
  currency: string;
  description?: string;
  active: boolean;
}

export interface FeeLedgerEntry {
  ledgerId: string;
  studentId: string;
  studentUid?: string | null;
  studentName?: string;
  rollNo?: string;
  classLevel?: string;
  batchName?: string;
  branchId: BranchId;
  planId?: string | null;
  billingLabel: string;
  baseAmount: number;
  discountAmount: number;
  netAmount: number;
  paidAmount: number;
  dueAmount: number;
  dueDate?: string | null;
  isOverdue?: boolean;
  status: 'Paid' | 'Partial' | 'Unpaid' | 'Overdue';
  paymentMethod?: string | null;
  receiptNo?: string | null;
  verifiedByUid?: string | null;
  paidAt?: string | null;
  notes?: string | null;
  createdAt: string;
}

export interface FeeLedgerSummary {
  totalBase: number;
  totalDiscount: number;
  totalNet: number;
  totalCollected: number;
  totalDue: number;
  overdueCount?: number;
  overdueAmount?: number;
}

export interface FeeTransactionRecord {
  txId: string;
  ledgerId: string;
  studentId: string;
  studentUid?: string | null;
  studentName?: string;
  rollNo?: string;
  admissionNumber?: string | null;
  classLevel?: string;
  batchId?: string;
  branchId: BranchId;
  billingLabel?: string;
  amount: number;
  paymentMethod: string;
  referenceNo?: string | null;
  idempotencyKey?: string | null;
  receiptId: string;
  receiptNo: string;
  recordedByUid: string;
  notes?: string | null;
  paidAt: string;
  createdAt: string;
}

export interface FeeReceiptRecord {
  receiptId: string;
  receiptNo: string;
  txId: string;
  ledgerId: string;
  studentId: string;
  studentUid?: string | null;
  studentName: string;
  admissionNumber?: string | null;
  classLevel?: string;
  batchId?: string;
  branchId: BranchId;
  billingLabel: string;
  amountPaid: number;
  totalNet: number;
  balanceAfter: number;
  paymentMethod: string;
  issuedByUid: string;
  issuedAt: string;
}

export interface FeeReportPayload {
  filters: { branchId: string; from: string | null; to: string | null };
  totals: {
    totalCollectedInRange: number;
    transactionCount: number;
    totalNetBilled: number;
    totalCollectedAllTime: number;
    totalPendingDue: number;
    overdueCount: number;
    overdueAmount: number;
  };
  dailyCollections: Array<{ date: string; amount: number; count: number }>;
  monthlyCollections: Array<{ month: string; amount: number; count: number }>;
  branchBreakdown: Array<{
    branchId: BranchId;
    collected: number;
    pendingDue: number;
    overdueCount: number;
    transactionCount: number;
  }>;
  overdueInvoices: FeeLedgerEntry[];
  transactions: FeeTransactionRecord[];
}

export interface SiteCmsItem {
  itemId: string;
  sectionType: 'testimonial' | 'event' | 'gallery' | 'faq' | 'important_link';
  title: string;
  subtitle: string;
  body: string;
  meta: Record<string, string>;
  imageUrl: string;
  linkUrl: string;
  published: boolean;
  sortOrder: number;
}

export interface SiteSectionVisibilityItem {
  sectionKey: string;
  label: string;
  visible: boolean;
  sortOrder: number;
}

export interface AdminAnalyticsPayload {
  scope: BranchId | 'all';
  range?: {
    preset: string;
    from: string | null;
    to: string | null;
  };
  counts: {
    totalStudents: number;
    activeStudents: number;
    pendingApprovals: number;
    newEnquiries: number;
    totalBatches: number;
    openEnquiriesByStatus: Record<string, number>;
  };
  feeTotals: {
    totalCollected: number;
    totalDue: number;
    totalDiscount: number;
    totalNet: number;
    paidCount: number;
    partialCount: number;
    unpaidCount: number;
  };
  branchBreakdown: Array<{
    branchId: BranchId;
    branchName: string;
    studentCount: number;
    batchCount: number;
    totalCapacity: number;
    occupancyPct: number;
    collectedFee: number;
    dueFee: number;
  }>;
  monthlyRevenue: Array<{
    monthKey: string;
    label: string;
    collected: number;
    billed: number;
  }>;
  upcomingLiveClasses: Array<{
    sessionId: string;
    title: string;
    branchId: BranchId | 'all';
    batchId: string;
    classLevel: string;
    subject: string;
    teacherName: string;
    scheduledAt: string;
    durationMinutes: number;
    status: string;
    mode: string;
  }>;
  upcomingExams: Array<{
    examId: string;
    title: string;
    mode: string;
    branchId: BranchId | 'all';
    classLevel: string;
    subject: string;
    durationMinutes: number;
    totalMarks: number;
    startsAt?: string | null;
    endsAt?: string | null;
  }>;
  attendanceRate: {
    totalMarked: number;
    presentCount: number;
    lateCount: number;
    absentCount: number;
    ratePct: number | null;
  };
  recentPayments: Array<{
    ledgerId: string;
    studentId: string;
    studentName: string;
    branchId: BranchId;
    billingLabel: string;
    paidAmount: number;
    dueAmount: number;
    status: string;
    paymentMethod?: string | null;
    receiptNo?: string | null;
    paidAt: string;
  }>;
}

export interface AttendanceRecordItem {
  recordId: string;
  dateKey: string;
  branchId: BranchId;
  batchId: string;
  studentId: string;
  studentUid?: string | null;
  studentName: string;
  status: 'Present' | 'Absent' | 'Late' | 'Excused';
  remarks: string;
  markedByUid: string;
  updatedAt: string;
}

export interface AttendanceReportPayload {
  filters: {
    branchId: string;
    batchId: string;
    from: string | null;
    to: string | null;
    month: string | null;
  };
  records: AttendanceRecordItem[];
  studentSummary: Array<{
    studentId: string;
    studentName: string;
    batchId: string;
    branchId: BranchId;
    totalMarked: number;
    present: number;
    absent: number;
    late: number;
    excused: number;
    attendancePct: number;
  }>;
  summary: {
    totalRecords: number;
    totalStudents: number;
    present: number;
    absent: number;
    late: number;
    excused: number;
    overallPct: number | null;
  };
}

export interface TeacherDashboardPayload {
  profile: {
    uid: string;
    displayName: string;
    email: string;
    phoneNumber: string;
    role: string;
    branchId: BranchId;
    branchScope: string;
    subject: string;
    qualification?: string;
    joiningDate?: string;
    assignedClasses?: string[];
    assignedBatches?: string[];
  } | null;
  assignedBatches: Array<BatchRecordItem & { attendanceRatePct: number | null }>;
  students: Array<{
    studentId: string;
    uid?: string | null;
    rollNo: string;
    fullName: string;
    classId: string;
    subject?: string | null;
    subjects: string[];
    batchId: string;
    branchId: BranchId;
    academicSession: string;
    curriculum: CurriculumType;
    board: string;
    admissionStatus: AdmissionStatus;
    accountStatus: AccountStatus;
  }>;
  upcomingLiveClasses: Array<{
    sessionId: string;
    title: string;
    branchId: BranchId | 'all';
    batchId: string;
    classLevel: string;
    subject: string;
    teacherName: string;
    scheduledAt: string;
    durationMinutes: number;
    status: string;
    mode: string;
    roomName: string;
    meetingUrl: string;
  }>;
  assignments: Array<{
    assignmentId: string;
    title: string;
    description: string;
    branchId: BranchId | 'all';
    classLevel: string;
    batchId: string;
    subject: string;
    dueDate: string;
    maxMarks: number;
    authorName: string;
    publishStatus: string;
  }>;
  exams: Array<{
    examId: string;
    title: string;
    mode: string;
    branchId: BranchId | 'all';
    classLevel: string;
    batchId: string;
    subject: string;
    durationMinutes: number;
    totalMarks: number;
    publishStatus: string;
  }>;
  attendanceToday: {
    dateKey: string;
    records: AttendanceRecordItem[];
  };
  announcements: Array<{
    id: string;
    title: string;
    category: string;
    body: string;
    branchId: string;
    target: string;
    date: string;
    author: string;
    pinned: boolean;
  }>;
}

export interface EffectiveFeatureAccessItem {
  featureKey: ModuleFeatureKey | string;
  label: string;
  mode: 'free' | 'paid' | 'locked';
  enabled: boolean;
  visibleToStudent: boolean;
  effectiveMode: 'free' | 'paid' | 'locked';
  reason: string;
}

export interface StudentDashboardPayload {
  profile: {
    uid: string;
    studentId: string;
    rollNo: string;
    displayName: string;
    email: string;
    phoneNumber: string;
    branchId: BranchId;
    batchId: string;
    batchName: string;
    classId: string;
    board: string;
    curriculum: CurriculumType;
    subject: string;
    subjects: string[];
    academicSession: string;
    admissionStatus: AdmissionStatus;
    accountStatus: AccountStatus;
    guardianName: string;
    district: string;
    state: string;
    city: string;
    country: string;
  };
  batch: {
    batchId: string;
    name: string;
    teacherName?: string | null;
    scheduleSummary: string;
    classLevel: string;
    board: string;
  } | null;
  feeSummary: {
    feeAmount: number;
    feePaid: number;
    feeDue: number;
    feeStatus: 'Paid' | 'Partial' | 'Unpaid';
    latestReceiptNo?: string | null;
    lastPaidDate?: string | null;
    entries: FeeLedgerEntry[];
  };
  attendanceSummary: {
    totalMarked: number;
    presentCount: number;
    absentCount: number;
    lateCount: number;
    excusedCount: number;
    attendancePct: number | null;
    recentRecords: Array<{
      recordId: string;
      dateKey: string;
      batchId: string;
      status: 'Present' | 'Absent' | 'Late' | 'Excused';
      remarks: string;
    }>;
  };
  upcomingLiveClasses: Array<{
    sessionId: string;
    title: string;
    branchId: BranchId | 'all';
    batchId: string;
    classLevel: string;
    subject: string;
    teacherName: string;
    scheduledAt: string;
    durationMinutes: number;
    status: string;
    mode: string;
    roomName: string;
    meetingUrl: string;
  }>;
  timetable: Array<{
    slotId: string;
    batchId: string;
    classLevel: string;
    subject: string;
    teacherName: string;
    dayOfWeek: string;
    startTimeIst: string;
    endTimeIst: string;
    roomOrLink: string;
  }>;
  assignments: Array<{
    assignmentId: string;
    title: string;
    description: string;
    subject: string;
    batchId: string;
    dueDate: string;
    maxMarks: number;
    authorName: string;
    submissionStatus: string;
    marksAwarded?: number | null;
  }>;
  exams: Array<{
    examId: string;
    title: string;
    mode: string;
    subject: string;
    classLevel: string;
    durationMinutes: number;
    totalMarks: number;
    startsAt?: string | null;
    endsAt?: string | null;
  }>;
  recentAttempts: Array<{
    attemptId: string;
    examId: string;
    examTitle: string;
    subject: string;
    mode: string;
    status: string;
    totalScore: number;
    maxScore: number;
    submittedAt?: string | null;
  }>;
  announcements: Array<{
    id: string;
    title: string;
    category: string;
    body: string;
    target: string;
    date: string;
    author: string;
    pinned: boolean;
  }>;
  videoLectures?: Array<{
    videoId: string;
    title: string;
    subject: string;
    classLevel: string;
    board: string;
    duration: string;
    teacherName: string;
    batchId: string;
    videoUrl: string;
    thumbnailUrl?: string;
    publishedAt: string;
  }>;
  studyNotes?: Array<{
    materialId: string;
    title: string;
    subject: string;
    classLevel: string;
    board: string;
    materialType: string;
    chapter: string;
    pages: number;
    batchId: string;
    fileUrl: string;
    publishedAt: string;
  }>;
  notifications?: {
    unreadCount: number;
    items: InAppNotificationRecord[];
  };
  resourceCounts: {
    materialsCount: number;
    videosCount: number;
    simulationsCount: number;
    videoProgressCount: number;
  };
  effectiveFeatures: EffectiveFeatureAccessItem[];
}

export type CbtQuestionType =
  | 'mcq'
  | 'true_false'
  | 'short_answer'
  | 'long_answer'
  | 'fill_blank'
  | 'matching';

export interface QuestionBankV2Item {
  questionId: string;
  questionType: CbtQuestionType;
  subject: string;
  classLevel: string;
  board: string;
  chapter: string;
  topic: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  marks: number;
  negativeMarks: number;
  collectionTag: string;
  prompt: string;
  diagramUrl: string;
  equationLatex: string;
  options: string[];
  matchPairs: Array<{ left: string; right: string }>;
  correctAnswer?: string;
  explanation?: string;
  rubric?: string;
  source: 'manual' | 'csv_import' | 'ai_generated';
  status: 'approved' | 'draft' | 'archived';
  authorUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface CbtExamRecord {
  examId: string;
  title: string;
  mode: 'live_test' | 'practice';
  branchId: BranchId | 'all';
  classLevel: string;
  board: string;
  batchId: string;
  subject: string;
  durationMinutes: number;
  totalMarks: number;
  negativeMarking: boolean;
  randomizeQuestions: boolean;
  questionIds: string[];
  questionCount: number;
  publishStatus: 'published' | 'draft';
  startsAt?: string | null;
  endsAt?: string | null;
  showAnswersAfterClose: boolean;
  createdByUid: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExamTopicBreakdownItem {
  topic: string;
  correct: number;
  total: number;
  pendingManual: number;
  marksEarned: number;
  maxMarks: number;
  accuracyPct: number | null;
}

export interface ExamAttemptRecord {
  attemptId: string;
  examId: string;
  examTitle?: string;
  examSubject?: string;
  studentUid: string;
  studentId?: string | null;
  studentName: string;
  branchId: BranchId;
  mode: 'live_test' | 'practice';
  status: 'in_progress' | 'submitted' | 'auto_submitted';
  questionOrder: string[];
  answers: Record<string, unknown>;
  markedReview: string[];
  autoScore: number;
  manualScore: number;
  totalScore: number;
  maxScore: number;
  topicBreakdown: ExamTopicBreakdownItem[];
  integrityCount: number;
  evaluationStatus: 'auto_graded' | 'pending_review' | 'graded';
  deadlineAt?: number | null;
  startedAt: string;
  submittedAt?: string | null;
  gradedByUid?: string | null;
  gradedAt?: string | null;
}

export interface ExamStartResponse {
  attempt: ExamAttemptRecord;
  exam: CbtExamRecord;
  questions: QuestionBankV2Item[];
  answerKeyHidden: boolean;
}

export interface PracticeCheckResponse {
  questionId: string;
  answered: boolean;
  requiresManual: boolean;
  isCorrect: boolean | null;
  marksEarned: number;
  maxMarks: number;
  correctAnswer: string;
  explanation: string;
}

// ============================================================================
// PHASE 5: LIVE CLASSES, MULTI-PAGE WHITEBOARD, TIMETABLE, LMS & ASSIGNMENTS
// ============================================================================

export interface LiveClassSessionRecord {
  sessionId: string;
  title: string;
  branchId: BranchId | 'all';
  batchId: string;
  classLevel: string;
  board: string;
  subject: string;
  teacherUid?: string | null;
  teacherName: string;
  scheduledAt: string;
  durationMinutes: number;
  status: 'scheduled' | 'live' | 'ended';
  mode: 'livekit' | 'external' | 'whiteboard_only';
  meetingUrl: string;
  roomName: string;
  simulationId?: string | null;
  published: boolean;
  startedAt?: string | null;
  endedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WhiteboardStroke {
  id: string;
  tool: 'pen' | 'highlighter' | 'eraser' | 'line' | 'rect' | 'circle' | 'text';
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
  text?: string;
}

export interface WhiteboardPageData {
  pageId: string;
  title: string;
  background: 'white' | 'graph' | 'lined' | 'black';
  strokes: WhiteboardStroke[];
}

export interface LiveWhiteboardState {
  sessionId: string;
  pages: WhiteboardPageData[];
  currentPage: number;
  snapshotDataUrl?: string | null;
  updatedBy?: string | null;
  updatedAt: string;
}

export interface LiveClassMessageRecord {
  msgId: string;
  sessionId: string;
  senderUid: string;
  senderName: string;
  senderRole: string;
  messageType: 'chat' | 'hand_raise' | 'system';
  body: string;
  createdAt: string;
}

export interface LiveClassAttendanceRecord {
  attendanceId: string;
  sessionId: string;
  userUid: string;
  studentId?: string | null;
  userName: string;
  role: string;
  joinedAt: string;
  leftAt?: string | null;
  status: string;
}

export interface TimetableSlotRecord {
  slotId: string;
  branchId: BranchId | 'all';
  batchId: string;
  classLevel: string;
  subject: string;
  teacherUid?: string | null;
  teacherName: string;
  dayOfWeek: string;
  startTimeIst: string;
  endTimeIst: string;
  roomOrLink: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StudyMaterialV2Record {
  materialId: string;
  title: string;
  branchId: BranchId | 'all';
  classLevel: string;
  board: string;
  batchId: string;
  subject: string;
  chapter: string;
  topic: string;
  materialType: 'PDF Notes' | 'JPG Diagram' | 'Worksheet';
  fileUrl: string;
  thumbnailUrl?: string;
  fileDataUrl?: string | null;
  mimeType?: string | null;
  fileSizeLabel: string;
  pagesLabel: string;
  previewText: string;
  teacherUid?: string | null;
  teacherName: string;
  publishStatus: 'published' | 'draft';
  accessMode: 'free' | 'enrolled' | 'paid';
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VideoLectureV2Record {
  videoId: string;
  title: string;
  branchId: BranchId | 'all';
  classLevel: string;
  board: string;
  batchId: string;
  subject: string;
  chapter: string;
  topic: string;
  teacherName: string;
  teacherUid?: string | null;
  duration: string;
  videoUrl: string;
  thumbnailUrl: string;
  objectives: string[];
  notesSummary: string;
  publishStatus: 'published' | 'draft';
  accessMode: 'free' | 'enrolled' | 'paid';
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  progressPct: number;
  bookmarked: boolean;
  studentNotes: string;
}

export interface AssignmentSubmissionRecord {
  submissionId: string;
  assignmentId: string;
  studentUid: string;
  studentId?: string | null;
  studentName: string;
  submissionText: string;
  attachmentUrl: string;
  attachmentDataUrl?: string | null;
  status: 'submitted' | 'graded';
  marksAwarded?: number | null;
  teacherFeedback?: string | null;
  gradedByUid?: string | null;
  submittedAt: string;
  gradedAt?: string | null;
}

export interface AssignmentV2Record {
  assignmentId: string;
  title: string;
  description: string;
  branchId: BranchId | 'all';
  classLevel: string;
  board: string;
  batchId: string;
  subject: string;
  dueDate: string;
  maxMarks: number;
  attachmentUrl: string;
  authorUid: string;
  authorName: string;
  publishStatus: 'published' | 'draft';
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  submissionCount?: number;
  gradedCount?: number;
  mySubmission?: AssignmentSubmissionRecord | null;
}

export interface AnnouncementV2Record {
  announcementId: string;
  title: string;
  category: string;
  body: string;
  posterUrl: string;
  branchId: BranchId | 'all';
  classLevel: string;
  batchId: string;
  audience: 'all' | 'student' | 'teacher' | 'public';
  pinned: boolean;
  publishStatus: 'published' | 'draft';
  publishAt?: string | null;
  eventDate?: string | null;
  expiresAt?: string | null;
  ctaLabel: string;
  ctaUrl: string;
  authorUid: string;
  authorName: string;
  scheduleState: 'active' | 'scheduled' | 'expired' | 'draft';
  whatsappShareText: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InAppNotificationRecord {
  notifId: string;
  targetUid: string;
  targetRole?: string | null;
  branchId?: string | null;
  title: string;
  body: string;
  category: string;
  linkRoute?: string | null;
  isRead: boolean;
  createdAt: string;
}

export type CmsSectionType = 'testimonial' | 'event' | 'gallery' | 'faq' | 'important_link';

export interface SiteCmsItemRecord {
  itemId: string;
  sectionType: CmsSectionType;
  title: string;
  subtitle: string;
  body: string;
  meta: Record<string, string | number | boolean>;
  imageUrl: string;
  linkUrl: string;
  published: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface SiteSectionVisibilityRecord {
  sectionKey: string;
  label: string;
  visible: boolean;
  sortOrder: number;
  updatedAt: string;
}

export interface AnalyticsOverviewPayload {
  range: {
    from: string;
    to: string;
    branchId: string;
  };
  roleView: 'financial_and_academic' | 'academic_only';
  summary: {
    attendanceTotal: number;
    presentCount: number;
    absentCount: number;
    lateCount: number;
    attendanceRatePct: number;
    examAttemptCount: number;
    avgExamPct: number;
    activeVideoLearners: number;
    avgVideoCompletionPct: number;
    labObservationsCount: number;
    activeLiveSessionsCount: number;
  };
  financialSummary: {
    totalBilled: number;
    totalCollected: number;
    totalDue: number;
    receiptCount: number;
  } | null;
  batchMetrics: Array<{
    batchId: string;
    branchId: string;
    attendanceCount: number;
    attendanceRatePct: number;
    avgExamPct: number;
    riskCount: number;
  }>;
  studentRiskRoster: Array<{
    studentId: string;
    fullName: string;
    batchId: string;
    branchId: string;
    classId: string;
    attendancePct: number | null;
    avgExamPct: number | null;
    videoPct: number | null;
    riskScore: number;
    riskLevel: 'Critical' | 'Moderate' | 'On Track';
  }>;
  exports: {
    attendanceRows: Array<{
      dateKey: string;
      branchId: string;
      batchId: string;
      studentId: string;
      studentName: string;
      status: string;
    }>;
    examRows: Array<{
      attemptId: string;
      examId: string;
      studentId: string;
      studentName: string;
      branchId: string;
      mode: string;
      totalScore: number;
      maxScore: number;
      percentage: number;
      submittedAt: string;
    }>;
    feeRows?: Array<{
      ledgerId: string;
      studentId: string;
      branchId: string;
      billingLabel: string;
      netAmount: number;
      paidAmount: number;
      dueAmount: number;
      status: string;
      receiptNo: string;
      createdAt: string;
    }>;
  };
}
