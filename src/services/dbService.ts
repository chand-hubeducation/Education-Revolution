import {
  addDoc,
  collection,
  doc,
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
import { db } from './firebase';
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
  INITIAL_STUDENTS,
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
  const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      actorUid,
      action: action.slice(0, 120),
      targetPath: targetPath.slice(0, 240),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Audit log write note:', err instanceof Error ? err.message : err);
  }
}

export async function seedInstituteDatabase(adminUid: string): Promise<void> {
  const batch = writeBatch(db);

  // 1. Branches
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
    batch.set(doc(db, 'branches', b.branchId), { ...b, active: true });
  }

  // 2. Default Feature Access Modes
  const defaultFeatures: Record<FeatureKey, AccessMode> = {
    notes: 'free',
    tests: 'paid',
    live: 'paid',
    labs: 'free',
    videos: 'paid',
    recordings: 'paid',
  };
  (Object.keys(defaultFeatures) as FeatureKey[]).forEach((featureKey) => {
    batch.set(doc(db, 'featureConfig', featureKey), {
      featureKey,
      mode: defaultFeatures[featureKey],
      updatedBy: adminUid,
      updatedAt: serverTimestamp(),
    });
  });

  // 3. Pricing Plans
  const plans = [
    { planId: '4-8', label: 'Classes 4–8 (Foundation)', currency: 'INR', testPrice: 299, notesPrice: 199, videoPrice: 499, coursePrice: 1200 },
    { planId: '9-10', label: 'Classes 9–10 (Board Prep)', currency: 'INR', testPrice: 499, notesPrice: 299, videoPrice: 799, coursePrice: 1800 },
    { planId: '11-12', label: 'Classes 11–12 (Biology / NEET)', currency: 'INR', testPrice: 699, notesPrice: 399, videoPrice: 999, coursePrice: 2500 },
    { planId: 'igcse', label: 'International IGCSE / A-Level', currency: 'INR', testPrice: 1499, notesPrice: 999, videoPrice: 2499, coursePrice: 6500 },
  ];
  for (const p of plans) {
    batch.set(doc(db, 'pricingPlans', p.planId), { ...p, updatedAt: serverTimestamp() });
  }

  // 4. Students
  for (const s of INITIAL_STUDENTS) {
    const branchId = toBranchId(s.branch);
    batch.set(doc(db, 'students', s.id), {
      studentId: s.id,
      uid: `stu_${s.id.toLowerCase()}`,
      rollNo: s.rollNo,
      name: s.name,
      classLevel: s.classLevel,
      batch: s.batch,
      branch: s.branch,
      branchId,
      curriculum: s.classLevel.includes('IGCSE') ? 'igcse' : 'cbse',
      guardian: s.guardian,
      phone: s.phone,
      attendance: s.attendance,
      enrollmentStatus: 'enrolled',
      feeStatus: s.feeStatus,
      feeAmount: s.feeAmount,
      feePaid: s.feePaid,
      feeDue: s.feeDue,
      paymentMethod: s.paymentMethod || 'UPI',
      lastPaidDate: s.lastPaidDate || '12 Nov 2026',
      receiptNo: s.receiptNo || `#${s.id}`,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // 5. Simulations
  for (const sim of INITIAL_SIMULATIONS) {
    batch.set(doc(db, 'simulations', sim.id), {
      simId: sim.id,
      title: sim.title,
      subject: sim.subject,
      classRange: sim.classRange,
      curriculum: sim.curriculum,
      difficulty: sim.difficulty,
      mode: sim.mode,
      enabled: sim.enabled,
      published: sim.published,
      duration: sim.duration,
      description: sim.description,
      formula: sim.formula,
      simPreset: sim.simPreset,
      updatedAt: serverTimestamp(),
    });
  }

  // 6. Lectures
  for (const vid of INITIAL_VIDEOS) {
    batch.set(doc(db, 'lectures', vid.id), {
      lectureId: vid.id,
      title: vid.title,
      subject: vid.subject,
      classLevel: vid.classLevel,
      chapter: vid.chapter,
      topic: vid.title,
      curriculum: vid.curriculum,
      faculty: vid.faculty,
      duration: vid.duration,
      notesSummary: vid.notesSummary,
      thumbnail: vid.thumbnail,
      objectives: vid.objectives,
      updatedAt: serverTimestamp(),
    });
  }

  // 7. Study Materials
  for (const mat of INITIAL_STUDY_MATERIALS) {
    batch.set(doc(db, 'studyMaterials', mat.id), {
      materialId: mat.id,
      title: mat.title,
      classLevel: mat.classLevel,
      subject: mat.subject,
      type: mat.type,
      author: mat.author,
      authorUid: adminUid,
      curriculum: mat.curriculum,
      size: mat.size,
      pages: mat.pages,
      previewText: mat.previewText,
      createdAt: serverTimestamp(),
    });
  }

  // 8. Announcements & Campaigns
  for (const ann of INITIAL_ANNOUNCEMENTS) {
    batch.set(doc(db, 'announcements', ann.id), {
      announcementId: ann.id,
      title: ann.title,
      body: ann.body,
      targetBatch: ann.target,
      branchId: 'all',
      author: ann.author,
      authorUid: adminUid,
      createdAt: serverTimestamp(),
    });
  }

  for (const camp of INITIAL_CAMPAIGNS) {
    batch.set(doc(db, 'campaigns', camp.id), {
      campaignId: camp.id,
      title: camp.title,
      scheduleLabel: camp.scheduleLabel,
      targetGroup: camp.targetGroup,
      status: camp.status,
      createdByUid: adminUid,
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
    await writeAuditLog(adminUid, 'SEED_INSTITUTE_CATALOG', 'firestore/all');
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'batch_seed');
  }
}

export async function saveStudentToFirestore(student: StudentRecord, actorUid: string): Promise<void> {
  const branchId = student.branchId || toBranchId(student.branch);
  try {
    await setDoc(doc(db, 'students', student.id), {
      studentId: student.id,
      uid: student.uid || `stu_${student.id.toLowerCase()}`,
      rollNo: student.rollNo,
      name: student.name,
      classLevel: student.classLevel,
      batch: student.batch,
      branch: student.branch,
      branchId,
      curriculum: student.curriculum || (student.classLevel.includes('IGCSE') ? 'igcse' : 'cbse'),
      guardian: student.guardian,
      phone: student.phone,
      attendance: student.attendance,
      enrollmentStatus: student.enrollmentStatus || 'enrolled',
      feeStatus: student.feeStatus,
      feeAmount: student.feeAmount,
      feePaid: student.feePaid,
      feeDue: student.feeDue,
      paymentMethod: student.paymentMethod || 'UPI',
      lastPaidDate: student.lastPaidDate || 'Today',
      receiptNo: student.receiptNo || `#${student.id}`,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(actorUid, 'CREATE_STUDENT', `students/${student.id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `students/${student.id}`);
  }
}

export async function updateStudentFeeInFirestore(
  student: StudentRecord,
  status: 'Paid' | 'Partial' | 'Unpaid',
  actorUid: string
): Promise<void> {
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
    await setDoc(doc(db, 'feeRecords', `fee_${student.id}_${Date.now()}`), {
      recordId: `fee_${student.id}_${Date.now()}`,
      studentUid: student.uid || `stu_${student.id.toLowerCase()}`,
      branchId: student.branchId || toBranchId(student.branch),
      amount: student.feeAmount,
      paidAmount: paid,
      status,
      billingMonth: 'Nov 2026',
      receiptNo: student.receiptNo || `#${student.id}`,
      method: student.paymentMethod || 'Manual Counter',
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(actorUid, `FEE_STATUS_${status.toUpperCase()}`, `students/${student.id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `students/${student.id}`);
  }
}

export async function saveFeatureConfigToFirestore(
  featureKey: FeatureKey,
  mode: AccessMode,
  adminUid: string
): Promise<void> {
  try {
    await setDoc(doc(db, 'featureConfig', featureKey), {
      featureKey,
      mode,
      updatedBy: adminUid,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(adminUid, `FEATURE_ACCESS_${mode.toUpperCase()}`, `featureConfig/${featureKey}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `featureConfig/${featureKey}`);
  }
}

export async function savePricingPlanToFirestore(
  planId: string,
  tier: { label: string; testPrice: number; notesPrice: number; videoPrice: number; coursePrice: number },
  adminUid: string
): Promise<void> {
  try {
    await setDoc(doc(db, 'pricingPlans', planId), {
      planId,
      label: tier.label,
      currency: 'INR',
      testPrice: Number(tier.testPrice),
      notesPrice: Number(tier.notesPrice),
      videoPrice: Number(tier.videoPrice),
      coursePrice: Number(tier.coursePrice),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog(adminUid, 'UPDATE_PRICING_PLAN', `pricingPlans/${planId}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `pricingPlans/${planId}`);
  }
}

export async function saveAnnouncementToFirestore(
  ann: Omit<AnnouncementItem, 'id' | 'date'>,
  authorUid: string
): Promise<string> {
  const id = `ann_${Date.now()}`;
  try {
    await setDoc(doc(db, 'announcements', id), {
      announcementId: id,
      title: ann.title.trim().slice(0, 180),
      body: ann.body.trim().slice(0, 2000),
      targetBatch: ann.target.trim().slice(0, 120),
      branchId: ann.branchId || 'all',
      author: ann.author.slice(0, 120),
      authorUid,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `announcements/${id}`);
  }
}

export async function saveStudyMaterialToFirestore(
  mat: Omit<StudyMaterialItem, 'id' | 'date'>,
  authorUid: string
): Promise<string> {
  const id = `mat_${Date.now()}`;
  try {
    await setDoc(doc(db, 'studyMaterials', id), {
      materialId: id,
      title: mat.title.trim().slice(0, 200),
      classLevel: mat.classLevel,
      subject: mat.subject,
      type: mat.type,
      author: mat.author,
      authorUid,
      curriculum: mat.curriculum,
      size: mat.size,
      pages: mat.pages,
      previewText: mat.previewText.slice(0, 2000),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `studyMaterials/${id}`);
  }
}

export async function saveAssignmentToFirestore(
  item: Omit<AssignmentItem, 'id' | 'authorUid'>,
  authorUid: string
): Promise<string> {
  const id = `asg_${Date.now()}`;
  try {
    await setDoc(doc(db, 'assignments', id), {
      assignmentId: id,
      title: item.title.trim().slice(0, 180),
      batch: item.batch.trim().slice(0, 100),
      subject: item.subject.trim().slice(0, 60),
      dueDate: item.dueDate.trim().slice(0, 40),
      authorUid,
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
  const dateKey = new Date().toISOString().slice(0, 10);
  const safeBatch = params.batch.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const attendanceId = `att_${dateKey}_${safeBatch}`;
  try {
    await setDoc(doc(db, 'attendance', attendanceId), {
      attendanceId,
      batch: params.batch,
      dateKey,
      presentCount: params.presentCount,
      absentCount: params.absentCount,
      lateCount: params.lateCount,
      records: params.records,
      markedByUid: params.markedByUid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `attendance/${attendanceId}`);
  }
}

export async function saveQuestionToBank(
  q: Omit<QuestionBankItem, 'id'>,
  authorUid: string
): Promise<string> {
  const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'questionBanks', id), {
      questionId: id,
      type: q.type,
      subject: q.subject,
      classLevel: q.classLevel,
      topic: q.topic,
      prompt: q.prompt.slice(0, 2000),
      ...(q.options ? { options: q.options } : {}),
      ...(typeof q.correctIdx === 'number' ? { correctIdx: q.correctIdx } : {}),
      ...(q.rubric ? { rubric: q.rubric.slice(0, 1000) } : {}),
      source: q.source,
      status: q.status,
      authorUid,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `questionBanks/${id}`);
  }
}

export async function saveExamSessionToFirestore(session: ExamSessionRecord): Promise<void> {
  try {
    await setDoc(doc(db, 'examSessions', session.sessionId), {
      ...session,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `examSessions/${session.sessionId}`);
  }
}

export async function logIntegrityEventToFirestore(ev: IntegrityEventRecord): Promise<void> {
  try {
    await setDoc(doc(db, 'integrityEvents', ev.eventId), {
      ...ev,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `integrityEvents/${ev.eventId}`);
  }
}

export async function saveStudentVideoProgressToFirestore(prog: StudentVideoProgress): Promise<void> {
  try {
    await setDoc(doc(db, 'studentProgress', prog.progressId), {
      ...prog,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `studentProgress/${prog.progressId}`);
  }
}

export async function saveSimulationToFirestore(sim: SimulationCatalogItem): Promise<void> {
  try {
    await setDoc(doc(db, 'simulations', sim.id), {
      simId: sim.id,
      title: sim.title,
      subject: sim.subject,
      classRange: sim.classRange,
      curriculum: sim.curriculum,
      difficulty: sim.difficulty,
      mode: sim.mode,
      enabled: sim.enabled,
      published: sim.published,
      duration: sim.duration,
      description: sim.description,
      formula: sim.formula,
      simPreset: sim.simPreset,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `simulations/${sim.id}`);
  }
}

export async function saveSimulationObservation(
  simId: string,
  studentUid: string,
  note: string
): Promise<void> {
  const obsId = `obs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'simulationObservations', obsId), {
      obsId,
      simId,
      studentUid,
      note: note.trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `simulationObservations/${obsId}`);
  }
}

export async function sendLiveClassroomMessage(
  roomId: string,
  senderUid: string,
  senderName: string,
  text: string
): Promise<void> {
  const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'liveRooms', roomId, 'messages', msgId), {
      msgId,
      roomId,
      senderUid,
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
  createdByUid: string
): Promise<string> {
  const id = `camp_${Date.now()}`;
  try {
    await setDoc(doc(db, 'campaigns', id), {
      campaignId: id,
      title: c.title,
      scheduleLabel: c.scheduleLabel,
      targetGroup: c.targetGroup,
      status: c.status,
      createdByUid,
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

export function subscribeCollectionSafe<T>(
  colName: string,
  onData: (docs: Array<Record<string, unknown> & { id: string }>) => void,
  filterField?: { field: string; value: string }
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
  const grantId = `grant_${studentUid}_${resourceId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  try {
    await setDoc(doc(db, 'accessGrants', grantId), {
      grantId,
      studentUid,
      resourceId,
      resourceType,
      status,
      grantedBy,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `accessGrants/${grantId}`);
  }
}

export type { VideoLectureItem };
export { addDoc };
