import {
  addDoc,
  collection,
  doc,
  DocumentReference,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, firebaseConfig } from './firebase';
import { ensureVerifiedSuperAdminSession } from './authService';
import { handleFirestoreError, OperationType } from './firestoreErrorHandler';
import {
  AccessGrantItem,
  AccessMode,
  AnnouncementItem,
  AssignmentItem,
  BranchId,
  ExamSessionRecord,
  FeatureKey,
  IntegrityEventRecord,
  PublicEnquiryRecord,
  QuestionBankItem,
  ScheduledCampaign,
  SimulationCatalogItem,
  StudentRecord,
  StudentVideoProgress,
  StudyMaterialItem,
  VideoLectureItem,
} from '../types';
import {
  INITIAL_ANNOUNCEMENTS,
  INITIAL_CAMPAIGNS,
  INITIAL_SIMULATIONS,
  INITIAL_STUDY_MATERIALS,
  INITIAL_VIDEOS,
} from '../data/instituteCatalog';

function toBranchId(branchName: string): BranchId {
  if (branchName.includes('Allalpatti')) return 'allalpatti';
  if (branchName.includes('Global')) return 'online-global';
  return 'sobhan';
}

export async function submitPublicEnquiry(payload: {
  studentName: string;
  phone: string;
  program: string;
  branchName: string;
  studyMode: 'Offline Classroom' | 'Online / International';
}): Promise<string> {
  // Public writes to Firestore are forbidden; unauthenticated enquiries enter strictly via /api/public/enquiries.
  if (!auth.currentUser) {
    return '';
  }
  const docId = `enq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    await setDoc(doc(db, 'publicEnquiries', docId), {
      studentName: payload.studentName.trim().slice(0, 120),
      phone: payload.phone.trim().slice(0, 32),
      program: payload.program.slice(0, 120),
      branchName: payload.branchName.slice(0, 120),
      studyMode: payload.studyMode,
      status: 'new',
      createdAt: serverTimestamp(),
    });
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `publicEnquiries/${docId}`);
  }
}

export async function writeAuditLog(actorUid: string, action: string, targetPath: string): Promise<void> {
  const verifiedUid = auth.currentUser?.uid;
  if (!verifiedUid) return;
  const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      actorUid: verifiedUid || actorUid,
      action: action.slice(0, 120),
      targetPath: targetPath.slice(0, 240),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Audit log write note:', err instanceof Error ? err.message : err);
  }
}

export interface SeedSyncResult {
  createdCount: number;
  skippedCount: number;
  databaseId: string;
  collectionsSynced: string[];
}

async function getExistingDocIds(colName: string): Promise<Set<string>> {
  const snap = await getDocs(query(collection(db, colName), limit(250)));
  return new Set(snap.docs.map((d) => d.id));
}

export async function seedInstituteDatabase(_adminUid?: string): Promise<SeedSyncResult> {
  const fbUid = await ensureVerifiedSuperAdminSession();
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';

  const [
    existingBranches,
    existingFeatures,
    existingPricing,
    existingSims,
    existingLectures,
    existingMaterials,
    existingAnnouncements,
    existingCampaigns,
  ] = await Promise.all([
    getExistingDocIds('branches'),
    getExistingDocIds('featureConfig'),
    getExistingDocIds('pricingPlans'),
    getExistingDocIds('simulations'),
    getExistingDocIds('lectures'),
    getExistingDocIds('studyMaterials'),
    getExistingDocIds('announcements'),
    getExistingDocIds('campaigns'),
  ]);

  const pendingWrites: Array<{ ref: DocumentReference; data: Record<string, unknown>; collection: string }> = [];
  let skippedCount = 0;

  // 1. Branches (create only if absent)
  const branches: Array<{ branchId: BranchId; name: string; address: string; hoursSummary: string }> = [
    {
      branchId: 'sobhan',
      name: 'Sobhan Branch (Headquarters)',
      address: 'Sobhan, Darbhanga, Bihar 846005 (~3-min drive from Manihas Kansi)',
      hoursSummary: 'Mon–Thu & Sat: 5:00 AM–10:00 PM; Fri: Open 24 hours',
    },
    {
      branchId: 'allalpatti',
      name: 'Allalpatti Branch',
      address: 'Allalpatti Academic Wing, Darbhanga, Bihar',
      hoursSummary: 'Mon–Sat: 6:00 AM–9:00 PM IST',
    },
    {
      branchId: 'online-global',
      name: 'Online Global Branch',
      address: 'Live Interactive Web Studio (IGCSE / A-Level / IB)',
      hoursSummary: 'UTC / GST / GMT / SGT / EST Scheduled Sessions',
    },
  ];
  for (const b of branches) {
    if (existingBranches.has(b.branchId)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'branches',
        ref: doc(db, 'branches', b.branchId),
        data: { ...b, active: true },
      });
    }
  }

  // 2. Default Feature Access Modes (never overwrite existing admin config)
  const defaultFeatures: Record<FeatureKey, AccessMode> = {
    notes: 'free',
    tests: 'paid',
    live: 'paid',
    labs: 'free',
    videos: 'paid',
    recordings: 'paid',
  };
  for (const featureKey of Object.keys(defaultFeatures) as FeatureKey[]) {
    if (existingFeatures.has(featureKey)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'featureConfig',
        ref: doc(db, 'featureConfig', featureKey),
        data: {
          featureKey,
          mode: defaultFeatures[featureKey],
          updatedBy: fbUid,
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  // 3. Pricing Plans (never overwrite existing admin pricing)
  const plans = [
    { planId: '4-8', label: 'Classes 4–8 (Foundation)', currency: 'INR', testPrice: 299, notesPrice: 199, videoPrice: 499, coursePrice: 1200 },
    { planId: '9-10', label: 'Classes 9–10 (Board Prep)', currency: 'INR', testPrice: 499, notesPrice: 299, videoPrice: 799, coursePrice: 1800 },
    { planId: '11-12', label: 'Classes 11–12 (Biology / NEET)', currency: 'INR', testPrice: 699, notesPrice: 399, videoPrice: 999, coursePrice: 2500 },
    { planId: 'igcse', label: 'International IGCSE / A-Level', currency: 'INR', testPrice: 1499, notesPrice: 999, videoPrice: 2499, coursePrice: 6500 },
  ];
  for (const p of plans) {
    if (existingPricing.has(p.planId)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'pricingPlans',
        ref: doc(db, 'pricingPlans', p.planId),
        data: { ...p, updatedAt: serverTimestamp() },
      });
    }
  }

  // Note: Students, Fee Records, Attendance, and Exam Sessions are NEVER overwritten or demo-seeded here.

  // 4. Simulations Catalog (create missing baseline modules only)
  for (const sim of INITIAL_SIMULATIONS) {
    if (existingSims.has(sim.id)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'simulations',
        ref: doc(db, 'simulations', sim.id),
        data: {
          simId: sim.id,
          title: sim.title.slice(0, 160),
          subject: sim.subject,
          classRange: sim.classRange.slice(0, 40),
          curriculum: sim.curriculum,
          difficulty: sim.difficulty,
          mode: sim.mode,
          enabled: sim.enabled,
          published: sim.published,
          duration: (sim.duration || '15 min').slice(0, 24),
          description: (sim.description || '').slice(0, 500),
          formula: (sim.formula || '').slice(0, 120),
          simPreset: sim.simPreset.slice(0, 80),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  // 5. Lectures Catalog (create missing baseline lectures only)
  for (const vid of INITIAL_VIDEOS) {
    if (existingLectures.has(vid.id)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'lectures',
        ref: doc(db, 'lectures', vid.id),
        data: {
          lectureId: vid.id,
          title: vid.title.slice(0, 200),
          subject: vid.subject.slice(0, 60),
          classLevel: vid.classLevel.slice(0, 40),
          chapter: vid.chapter.slice(0, 120),
          topic: (vid.topic || vid.title).slice(0, 120),
          curriculum: vid.curriculum.slice(0, 60),
          faculty: vid.faculty.slice(0, 120),
          duration: vid.duration.slice(0, 24),
          notesSummary: (vid.notesSummary || '').slice(0, 1500),
          thumbnail: (vid.thumbnail || '').slice(0, 500),
          objectives: (vid.objectives || []).slice(0, 20),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  // 6. Study Materials Catalog (create missing baseline notes only)
  for (const mat of INITIAL_STUDY_MATERIALS) {
    if (existingMaterials.has(mat.id)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'studyMaterials',
        ref: doc(db, 'studyMaterials', mat.id),
        data: {
          materialId: mat.id,
          title: mat.title.slice(0, 200),
          classLevel: mat.classLevel.slice(0, 40),
          subject: mat.subject.slice(0, 60),
          type: mat.type,
          author: mat.author.slice(0, 120),
          authorUid: fbUid,
          curriculum: mat.curriculum,
          size: (mat.size || '').slice(0, 32),
          pages: (mat.pages || '').slice(0, 40),
          previewText: (mat.previewText || '').slice(0, 2000),
          createdAt: serverTimestamp(),
        },
      });
    }
  }

  // 7. Announcements (create missing baseline notices only)
  for (const ann of INITIAL_ANNOUNCEMENTS) {
    if (existingAnnouncements.has(ann.id)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'announcements',
        ref: doc(db, 'announcements', ann.id),
        data: {
          announcementId: ann.id,
          title: ann.title.slice(0, 180),
          body: ann.body.slice(0, 2000),
          targetBatch: ann.target.slice(0, 120),
          branchId: ann.branchId || 'all',
          author: ann.author.slice(0, 120),
          authorUid: fbUid,
          createdAt: serverTimestamp(),
        },
      });
    }
  }

  // 8. Campaigns (create missing baseline schedules only)
  for (const camp of INITIAL_CAMPAIGNS) {
    if (existingCampaigns.has(camp.id)) {
      skippedCount += 1;
    } else {
      pendingWrites.push({
        collection: 'campaigns',
        ref: doc(db, 'campaigns', camp.id),
        data: {
          campaignId: camp.id,
          title: camp.title.slice(0, 160),
          scheduleLabel: camp.scheduleLabel.slice(0, 80),
          targetGroup: camp.targetGroup.slice(0, 120),
          status: camp.status,
          createdByUid: fbUid,
          createdAt: serverTimestamp(),
        },
      });
    }
  }

  const collectionsSynced = Array.from(new Set(pendingWrites.map((w) => w.collection)));

  if (pendingWrites.length === 0) {
    return {
      createdCount: 0,
      skippedCount,
      databaseId,
      collectionsSynced: [],
    };
  }

  try {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < pendingWrites.length; i += CHUNK_SIZE) {
      const batch = writeBatch(db);
      for (const item of pendingWrites.slice(i, i + CHUNK_SIZE)) {
        batch.set(item.ref, item.data);
      }
      await batch.commit();
    }
    await writeAuditLog(
      fbUid,
      'SYNC_BASELINE_CATALOG',
      `db:${databaseId}/collections:${collectionsSynced.join(',')}`
    );
    return {
      createdCount: pendingWrites.length,
      skippedCount,
      databaseId,
      collectionsSynced,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'batch_seed');
  }
}

function getActiveFirebaseUid(): string | null {
  const fbUser = auth.currentUser;
  if (!fbUser || (!fbUser.emailVerified && !fbUser.phoneNumber)) return null;
  return fbUser.uid;
}

export async function saveStudentToFirestore(student: StudentRecord, actorUid: string): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  const branchId = student.branchId || toBranchId(student.branch);
  try {
    await setDoc(doc(db, 'students', student.id), {
      studentId: student.id,
      uid: student.uid || `stu_${student.id.toLowerCase()}`,
      rollNo: student.rollNo,
      name: student.name.slice(0, 120),
      classLevel: student.classLevel.slice(0, 40),
      batch: student.batch.slice(0, 80),
      branch: student.branch.slice(0, 80),
      branchId,
      curriculum: student.curriculum || (student.classLevel.includes('IGCSE') ? 'igcse' : 'cbse'),
      guardian: student.guardian.slice(0, 120),
      phone: student.phone.slice(0, 32),
      attendance: student.attendance.slice(0, 16),
      enrollmentStatus: student.enrollmentStatus || 'enrolled',
      feeStatus: student.feeStatus,
      feeAmount: student.feeAmount,
      feePaid: student.feePaid,
      feeDue: student.feeDue,
      paymentMethod: (student.paymentMethod || 'UPI').slice(0, 60),
      lastPaidDate: (student.lastPaidDate || 'Today').slice(0, 40),
      receiptNo: (student.receiptNo || `#${student.id}`).slice(0, 40),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(fbUid || actorUid, 'CREATE_STUDENT', `students/${student.id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `students/${student.id}`);
  }
}

export async function updateStudentFeeInFirestore(
  student: StudentRecord,
  status: 'Paid' | 'Partial' | 'Unpaid',
  actorUid: string
): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  const paid = status === 'Paid' ? student.feeAmount : status === 'Partial' ? Math.round(student.feeAmount / 2) : 0;
  const due = Math.max(student.feeAmount - paid, 0);
  try {
    await updateDoc(doc(db, 'students', student.id), {
      feeStatus: status,
      feePaid: paid,
      feeDue: due,
      lastPaidDate: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
      updatedAt: serverTimestamp(),
    });
    const recordId = `fee_${student.id}_${Date.now()}`;
    await setDoc(doc(db, 'feeRecords', recordId), {
      recordId,
      studentUid: student.uid || `stu_${student.id.toLowerCase()}`,
      branchId: student.branchId || toBranchId(student.branch),
      amount: student.feeAmount,
      paidAmount: paid,
      status,
      billingMonth: 'Nov 2026',
      receiptNo: (student.receiptNo || `#${student.id}`).slice(0, 40),
      method: (student.paymentMethod || 'Manual Counter').slice(0, 60),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(fbUid || actorUid, `FEE_STATUS_${status.toUpperCase()}`, `students/${student.id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `students/${student.id}`);
  }
}

export async function saveFeatureConfigToFirestore(
  featureKey: FeatureKey,
  mode: AccessMode,
  adminUid: string
): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  try {
    await setDoc(doc(db, 'featureConfig', featureKey), {
      featureKey,
      mode,
      updatedBy: fbUid || adminUid,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(fbUid || adminUid, `FEATURE_ACCESS_${mode.toUpperCase()}`, `featureConfig/${featureKey}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `featureConfig/${featureKey}`);
  }
}

export async function savePricingPlanToFirestore(
  planId: string,
  tier: { label: string; testPrice: number; notesPrice: number; videoPrice: number; coursePrice: number },
  adminUid: string
): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  try {
    await setDoc(doc(db, 'pricingPlans', planId), {
      planId,
      label: tier.label.slice(0, 80),
      currency: 'INR',
      testPrice: Number(tier.testPrice),
      notesPrice: Number(tier.notesPrice),
      videoPrice: Number(tier.videoPrice),
      coursePrice: Number(tier.coursePrice),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(fbUid || adminUid, 'UPDATE_PRICING_PLAN', `pricingPlans/${planId}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `pricingPlans/${planId}`);
  }
}

export async function saveAnnouncementToFirestore(
  ann: Omit<AnnouncementItem, 'id' | 'date'>,
  _authorUid: string
): Promise<string> {
  const id = `ann_${Date.now()}`;
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return id;
  try {
    await setDoc(doc(db, 'announcements', id), {
      announcementId: id,
      title: ann.title.trim().slice(0, 180),
      body: ann.body.trim().slice(0, 2000),
      targetBatch: ann.target.trim().slice(0, 120),
      branchId: ann.branchId || 'all',
      author: ann.author.slice(0, 120),
      authorUid: fbUid,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `announcements/${id}`);
  }
}

export async function saveStudyMaterialToFirestore(
  mat: Omit<StudyMaterialItem, 'id' | 'date'>,
  _authorUid: string
): Promise<string> {
  const id = `mat_${Date.now()}`;
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return id;
  try {
    await setDoc(doc(db, 'studyMaterials', id), {
      materialId: id,
      title: mat.title.trim().slice(0, 200),
      classLevel: mat.classLevel.slice(0, 40),
      subject: mat.subject.slice(0, 60),
      type: mat.type,
      author: mat.author.slice(0, 120),
      authorUid: fbUid,
      curriculum: mat.curriculum,
      size: (mat.size || '').slice(0, 32),
      pages: (mat.pages || '').slice(0, 40),
      previewText: (mat.previewText || '').slice(0, 2000),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `studyMaterials/${id}`);
  }
}

export async function saveAssignmentToFirestore(
  item: Omit<AssignmentItem, 'id' | 'authorUid'>,
  _authorUid: string
): Promise<string> {
  const id = `asg_${Date.now()}`;
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return id;
  try {
    await setDoc(doc(db, 'assignments', id), {
      assignmentId: id,
      title: item.title.trim().slice(0, 180),
      batch: item.batch.trim().slice(0, 100),
      subject: item.subject.trim().slice(0, 60),
      dueDate: item.dueDate.trim().slice(0, 40),
      authorUid: fbUid,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `assignments/${id}`);
  }
}

export async function saveAttendanceToFirestore(params: {
  batch: string;
  presentCount: number;
  absentCount: number;
  lateCount: number;
  records: Array<{ id: string; name: string; roll: string; status: string }>;
  markedByUid: string;
}): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  const dateKey = new Date().toISOString().slice(0, 10);
  const safeBatch = params.batch.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const attendanceId = `att_${dateKey}_${safeBatch}`;
  try {
    await setDoc(doc(db, 'attendance', attendanceId), {
      attendanceId,
      batch: params.batch.slice(0, 120),
      dateKey,
      presentCount: params.presentCount,
      absentCount: params.absentCount,
      lateCount: params.lateCount,
      records: params.records.slice(0, 300),
      markedByUid: fbUid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `attendance/${attendanceId}`);
  }
}

export async function saveQuestionToBank(
  q: Omit<QuestionBankItem, 'id'>,
  _authorUid: string
): Promise<string> {
  const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return id;
  try {
    await setDoc(doc(db, 'questionBanks', id), {
      questionId: id,
      type: q.type,
      subject: q.subject.slice(0, 60),
      classLevel: q.classLevel.slice(0, 40),
      topic: q.topic.slice(0, 120),
      prompt: q.prompt.slice(0, 2000),
      ...(q.options ? { options: q.options.slice(0, 10) } : {}),
      ...(typeof q.correctIdx === 'number' ? { correctIdx: q.correctIdx } : {}),
      ...(q.rubric ? { rubric: q.rubric.slice(0, 1000) } : {}),
      source: q.source,
      status: q.status,
      authorUid: fbUid,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `questionBanks/${id}`);
  }
}

export async function saveExamSessionToFirestore(session: ExamSessionRecord): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  try {
    await setDoc(doc(db, 'examSessions', session.sessionId), {
      ...session,
      studentUid: fbUid,
      weakTopics: (session.weakTopics || []).slice(0, 30),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `examSessions/${session.sessionId}`);
  }
}

export async function logIntegrityEventToFirestore(ev: IntegrityEventRecord): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  try {
    await setDoc(doc(db, 'integrityEvents', ev.eventId), {
      ...ev,
      studentUid: fbUid,
      note: ev.note.slice(0, 500),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `integrityEvents/${ev.eventId}`);
  }
}

export async function saveStudentVideoProgressToFirestore(prog: StudentVideoProgress): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  try {
    await setDoc(doc(db, 'studentProgress', prog.progressId), {
      ...prog,
      studentUid: fbUid,
      ...(prog.notes ? { notes: prog.notes.slice(0, 2000) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `studentProgress/${prog.progressId}`);
  }
}

export async function saveSimulationToFirestore(sim: SimulationCatalogItem): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  try {
    await setDoc(doc(db, 'simulations', sim.id), {
      simId: sim.id,
      title: sim.title.slice(0, 160),
      subject: sim.subject,
      classRange: sim.classRange.slice(0, 40),
      curriculum: sim.curriculum,
      difficulty: sim.difficulty,
      mode: sim.mode,
      enabled: sim.enabled,
      published: sim.published,
      duration: (sim.duration || '').slice(0, 24),
      description: (sim.description || '').slice(0, 500),
      formula: (sim.formula || '').slice(0, 120),
      simPreset: (sim.simPreset || 'h2o').slice(0, 80),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `simulations/${sim.id}`);
  }
}

export async function saveSimulationObservation(
  simId: string,
  _studentUid: string,
  note: string
): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  const obsId = `obs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'simulationObservations', obsId), {
      obsId,
      simId,
      studentUid: fbUid,
      note: note.trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `simulationObservations/${obsId}`);
  }
}

export async function sendLiveClassroomMessage(
  roomId: string,
  _senderUid: string,
  senderName: string,
  text: string
): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'liveRooms', roomId, 'messages', msgId), {
      msgId,
      roomId,
      senderUid: fbUid,
      senderName: senderName.slice(0, 120),
      text: text.trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `liveRooms/${roomId}/messages/${msgId}`);
  }
}

export async function saveCampaignToFirestore(
  c: Omit<ScheduledCampaign, 'id'>,
  _createdByUid: string
): Promise<string> {
  const id = `camp_${Date.now()}`;
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return id;
  try {
    await setDoc(doc(db, 'campaigns', id), {
      campaignId: id,
      title: c.title.slice(0, 160),
      scheduleLabel: c.scheduleLabel.slice(0, 80),
      targetGroup: c.targetGroup.slice(0, 120),
      status: c.status,
      createdByUid: fbUid,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `campaigns/${id}`);
  }
}

export function subscribeLiveMessages(
  roomId: string,
  onData: (msgs: Array<{ id: string; sender: string; text: string }>) => void
) {
  const q = query(collection(db, 'liveRooms', roomId, 'messages'), orderBy('createdAt', 'asc'), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs.map((d) => ({
          id: d.id,
          sender: String(d.data().senderName || 'Participant'),
          text: String(d.data().text || ''),
        }))
      );
    },
    (err) => {
      console.warn('Live messages listener note:', err.message);
    }
  );
}

export function subscribePublicEnquiries(onData: (items: PublicEnquiryRecord[]) => void) {
  const q = query(collection(db, 'publicEnquiries'), orderBy('createdAt', 'desc'), limit(30));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            studentName: String(data.studentName || ''),
            phone: String(data.phone || ''),
            program: String(data.program || ''),
            branchName: String(data.branchName || ''),
            studyMode: data.studyMode === 'Online / International' ? 'Online / International' : 'Offline Classroom',
            status: (data.status as PublicEnquiryRecord['status']) || 'new',
          };
        })
      );
    },
    (err) => {
      console.warn('Enquiries listener note:', err.message);
    }
  );
}

export function subscribeCollectionSafe(
  colName: string,
  onData: (docs: Array<Record<string, unknown> & { id: string }>) => void,
  filterField?: { field: string; value: string | boolean }
) {
  const baseRef = collection(db, colName);
  const q = filterField ? query(baseRef, where(filterField.field, '==', filterField.value)) : query(baseRef);
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) })));
    },
    (err) => {
      console.warn(`Listener note on ${colName}:`, err.message);
    }
  );
}

export async function grantStudentResourceAccess(
  studentUid: string,
  resourceId: string,
  resourceType: AccessGrantItem['resourceType'],
  status: AccessGrantItem['status'],
  grantedBy: string
): Promise<void> {
  const fbUid = getActiveFirebaseUid();
  if (!fbUid) return;
  const grantId = `grant_${studentUid}_${resourceId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  try {
    await setDoc(doc(db, 'accessGrants', grantId), {
      grantId,
      studentUid,
      resourceId,
      resourceType,
      status,
      grantedBy: fbUid || grantedBy,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `accessGrants/${grantId}`);
  }
}

export type { VideoLectureItem };
export { addDoc };
